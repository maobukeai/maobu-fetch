//! MTProto jobs reserve their name before joining the normal dispatcher.
use super::*;
use crate::telegram_mtproto::{
    attachment_identity::AttachmentIdentity,
    download::{self, checkpoint},
};

impl DownloadManager {
    pub(crate) async fn queue_mtproto_task(
        &self,
        message_url: &str,
        filename: &str,
        total_bytes: u64,
        workers: u32,
        per_task_speed_limit: u64,
        identity: AttachmentIdentity,
    ) -> Result<DownloadTask, String> {
        let filename = safe_name(filename);
        if !is_safe_path_component(&filename) {
            return Err("Telegram 文件名无效".into());
        }
        let settings = self.settings().await;
        let id = Uuid::new_v4().to_string();
        let stage = self.telegram_inbox().await?.join(format!("{id}.lumaget"));
        let destination = self
            .resolve_destination(None, &settings.download_dir, message_url, &filename)
            .await;
        let mut task = received_task(
            id.clone(),
            message_url.to_owned(),
            filename,
            destination,
            total_bytes,
            self.store.next_queue_position().await?,
            settings.default_collision_policy,
        );
        task.source = MTPROTO_SOURCE.into();
        task.status = TaskStatus::Queued;
        task.connection_count = workers.clamp(1, 8) as u8;
        task.per_task_speed_limit = per_task_speed_limit;
        let operation = self.task_operation(&id).await;
        let _guard = operation.lock().await;
        if self.shutting_down.load(Ordering::Acquire) {
            return Err("猫步正在退出，请重新打开后再开始下载".into());
        }
        checkpoint::initialize(&stage, identity).await?;
        if let Err(error) = self
            .reserve_output_path_with_intent(&mut task, Some(true))
            .await
        {
            if let Err(cleanup) =
                file_integrity::remove_optional_file(&checkpoint::state_path(&stage)).await
            {
                tracing::warn!(task_id = %id, error = %redact_sensitive(&cleanup), "Telegram 任务创建失败后的断点记录清理失败");
            }
            return Err(error);
        }
        self.register_power_action_target(&id).await;
        self.emit_task("created", &task);
        self.wake_dispatcher();
        Ok(task)
    }

    pub(in crate::manager) async fn run_mtproto_worker(
        self: &SharedManager,
        task: &DownloadTask,
        cancel: &CancellationToken,
    ) -> Result<(), String> {
        // Legacy rows may have neither a suitable id nor an attachment identity.
        let Ok(id) = checked_task_id(&task.id) else {
            return self.pause_queued_mtproto(task.clone()).await;
        };
        #[cfg(all(test, windows))]
        tokio::select! {
            biased;
            _ = cancel.cancelled() => return Ok(()),
            _ = self.mtproto_transfer_gate.read() => {}
        }
        let stage = self.telegram_inbox().await?.join(format!("{id}.lumaget"));
        if self
            .recover_mtproto_publication(&task.id, &stage, cancel)
            .await?
            || cancel.is_cancelled()
        {
            return Ok(());
        }
        let state = match checkpoint::load_resume_state(&stage, task.total_bytes).await {
            Ok(state) => state,
            Err(checkpoint::CheckpointLoadError::Unverifiable) => {
                let mut interrupted = task.clone();
                interrupted.error = Some(checkpoint::CheckpointLoadError::Unverifiable.into());
                return self.pause_queued_mtproto(interrupted).await;
            }
            Err(error) => return Err(error.into()),
        };
        if let Some(bytes) = download::transfer(self, task, stage.clone(), state, cancel).await? {
            self.finish_mtproto_task(&task.id, &stage, bytes, cancel)
                .await?;
        }
        Ok(())
    }

    pub(in crate::manager) async fn pause_queued_mtproto(
        &self,
        mut task: DownloadTask,
    ) -> Result<(), String> {
        task.status = TaskStatus::Interrupted;
        task.speed = 0;
        task.eta_seconds = None;
        task.active_connections = 0;
        task.error
            .get_or_insert_with(|| MTPROTO_RESUME_REQUIRED.into());
        if let Some(task) = self.store.update_worker_state(&task).await? {
            self.emit_task("updated", &task);
        }
        Ok(())
    }

    pub(in crate::manager) async fn recover_telegram_mtproto(
        &self,
        task: &DownloadTask,
        action: &str,
    ) -> Result<(), String> {
        if task.status == TaskStatus::Completed {
            return if action == "redownload" {
                Err("请在 Telegram 原消息中重新选择附件添加下载任务".into())
            } else {
                Ok(())
            };
        }
        if self.shutting_down.load(Ordering::Acquire) {
            return Err("猫步正在退出，请重新打开后再继续下载".into());
        }
        let id = checked_task_id(&task.id)?;
        let stage = self.telegram_inbox().await?.join(format!("{id}.lumaget"));
        let restart = action == "redownload";
        let released_name = task.status == TaskStatus::Cancelled;
        let has_journal = task_publication::has_journal(task).await?;
        if has_journal
            && (restart || released_name || action == "clear-shards")
            && self.finish_if_published(task, &stage).await?
        {
            return Ok(());
        }
        let checkpoint = checkpoint::load_resume_state(&stage, task.total_bytes).await;
        if action == "clear-shards" {
            return self.clear_mtproto_shards(task, &stage, checkpoint).await;
        }
        let mut state = checkpoint?;
        let mut next = task.clone();
        let reservation = self.path_reservation.lock().await;
        // A cancelled task no longer reserves its name. Do not discard any
        // existing checkpoint until its name can be claimed again.
        if restart || released_name || !has_journal {
            self.select_output_path_locked(&mut next).await?;
        }
        if restart {
            temp_layout::validate_ancestors(task).await?;
            checkpoint::clear_durable_chunks(&stage, &mut state).await?;
            task_publication::remove_journal(task).await?;
            next.downloaded_bytes = 0;
        }
        next.status = TaskStatus::Queued;
        next.speed = 0;
        next.eta_seconds = None;
        next.active_connections = 0;
        next.completed_at = None;
        next.error = None;
        self.store.upsert_task(&next).await?;
        drop(reservation);
        self.emit_task("updated", &next);
        self.wake_dispatcher();
        Ok(())
    }

    // The caller already holds task_operation. Recover a completed publication
    // before a restart could erase its journal or create a duplicate download.
    async fn finish_if_published(&self, task: &DownloadTask, stage: &Path) -> Result<bool, String> {
        let cancel = CancellationToken::new();
        let published = Self::published_mtproto_output(task, stage, &cancel).await?;
        let Some(mut done) = published else {
            return Ok(false);
        };
        done.completed_at = Some(now());
        self.store.upsert_task(&done).await?;
        self.cleanup_published_parts(&mut done).await;
        self.emit_task("updated", &done);
        Ok(true)
    }

    async fn clear_mtproto_shards(
        &self,
        task: &DownloadTask,
        stage: &Path,
        checkpoint: Result<checkpoint::ResumeState, checkpoint::CheckpointLoadError>,
    ) -> Result<(), String> {
        temp_layout::validate_ancestors(task).await?;
        let error = match checkpoint {
            Ok(mut state) => {
                checkpoint::clear_durable_chunks(stage, &mut state).await?;
                None
            }
            Err(checkpoint::CheckpointLoadError::Unverifiable) => {
                checkpoint::validate_owned_files(stage).await?;
                clear_mtproto_parts(&task.id, &self.store).await?;
                Some("旧版 Telegram 分片已清除，请从原消息重新添加附件".into())
            }
            Err(error) => return Err(error.into()),
        };
        task_publication::remove_journal(task).await?;
        let mut next = task.clone();
        next.downloaded_bytes = 0;
        next.status = TaskStatus::Paused;
        next.speed = 0;
        next.eta_seconds = None;
        next.active_connections = 0;
        next.completed_at = None;
        next.error = error;
        self.store.upsert_task(&next).await?;
        self.emit_task("updated", &next);
        Ok(())
    }
}
