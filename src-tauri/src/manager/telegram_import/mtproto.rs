use super::*;
use crate::telegram_mtproto::download::checkpoint;

impl DownloadManager {
    pub(crate) async fn update_mtproto_progress(
        &self,
        id: &str,
        downloaded: u64,
        total: u64,
        speed: u64,
        eta: Option<u64>,
        active_connections: u8,
    ) {
        if !self
            .controls
            .lock()
            .await
            .get(id)
            .is_some_and(|control| !control.token.is_cancelled())
        {
            return;
        }
        if let Ok(Some(mut task)) = self.store.get_task(id).await {
            if task.status != TaskStatus::Downloading {
                return;
            }
            task.downloaded_bytes = downloaded;
            if total > 0 {
                task.total_bytes = total;
            }
            task.speed = speed;
            task.eta_seconds = eta;
            task.active_connections = active_connections;
            if self.save_worker_state(&mut task).await {
                self.emit_task("updated", &task);
            }
        }
    }

    pub(crate) async fn finish_mtproto_task(
        &self,
        id: &str,
        stage_path: &Path,
        final_bytes: u64,
        cancel: &CancellationToken,
    ) -> Result<(), String> {
        let task = self
            .store
            .get_task(id)
            .await?
            .ok_or("Telegram 下载任务不存在")?;
        if task.status != TaskStatus::Downloading || cancel.is_cancelled() {
            return Ok(());
        }
        let stage_meta = fs::symlink_metadata(stage_path)
            .await
            .map_err(|_| "无法检查 Telegram 完成文件，已保留可用分片")?;
        if !stage_meta.is_file()
            || temp_layout::redirected(&stage_meta)
            || stage_meta.len() != final_bytes
            || (task.total_bytes != 0 && task.total_bytes != final_bytes)
        {
            return Err("Telegram 文件长度校验失败，未发布文件".into());
        }
        fs::create_dir_all(&task.destination)
            .await
            .map_err(|_| "无法创建下载目录")?;
        let target = Path::new(&task.destination).join(&task.file_name);
        let journal = record_task_publication(&task, stage_path, &target, cancel).await;
        if cancel.is_cancelled() {
            return Ok(());
        }
        journal?;
        // Hashing a large staged file is cancellable while the task is still
        // transferable. Serialize only the final file and database commit.
        let operation = self.task_operation(id).await;
        let _guard = tokio::select! {
            biased;
            _ = cancel.cancelled() => return Ok(()),
            guard = operation.lock() => guard,
        };
        let mut current = self
            .store
            .get_task(id)
            .await?
            .ok_or("Telegram 下载任务不存在")?;
        if current.status != TaskStatus::Downloading || cancel.is_cancelled() {
            return Ok(());
        }
        if current.destination != task.destination || current.file_name != task.file_name {
            return Err("Telegram 保存位置已变化，已保留完整暂存文件，请重试".into());
        }
        file_publication::publish_file_atomically(
            stage_path,
            &target,
            current.collision_policy == CollisionPolicy::Overwrite,
        )
        .await?;
        current.status = TaskStatus::Completed;
        current.total_bytes = final_bytes;
        current.downloaded_bytes = final_bytes;
        current.speed = 0;
        current.eta_seconds = Some(0);
        current.active_connections = 0;
        current.completed_at = Some(now());
        current.error = None;
        self.persist_mtproto_completion(current).await
    }

    pub(super) async fn published_mtproto_output(
        task: &DownloadTask,
        stage: &Path,
        cancel: &CancellationToken,
    ) -> Result<Option<DownloadTask>, String> {
        if checkpoint::stage_length(stage).await?.is_some() {
            task_publication::recover_with_retained_source(task, cancel).await
        } else {
            task_publication::recover(task, cancel).await
        }
    }

    pub(super) async fn recover_mtproto_publication(
        &self,
        id: &str,
        stage: &Path,
        cancel: &CancellationToken,
    ) -> Result<bool, String> {
        let task = self
            .store
            .get_task(id)
            .await?
            .ok_or("Telegram 下载任务不存在")?;
        let published = Self::published_mtproto_output(&task, stage, cancel).await?;
        let Some(mut finished) = published else {
            return Ok(false);
        };
        let operation = self.task_operation(id).await;
        let _guard = tokio::select! {
            biased;
            _ = cancel.cancelled() => return Ok(false),
            guard = operation.lock() => guard,
        };
        if !cancel.is_cancelled() {
            finished.completed_at = Some(now());
            self.persist_mtproto_completion(finished).await?;
            return Ok(true);
        }
        Ok(false)
    }

    async fn persist_mtproto_completion(&self, task: DownloadTask) -> Result<(), String> {
        if let Some(mut task) = self.store.update_worker_state(&task).await? {
            self.cleanup_published_parts(&mut task).await;
            self.emit_task("updated", &task);
        }
        Ok(())
    }

    pub(crate) async fn fail_mtproto_task(
        &self,
        id: &str,
        message: &str,
        cancel: &CancellationToken,
    ) {
        let operation = self.task_operation(id).await;
        let _guard = tokio::select! {
            biased;
            _ = cancel.cancelled() => return,
            guard = operation.lock() => guard,
        };
        if let Ok(Some(mut task)) = self.store.get_task(id).await {
            if task.status == TaskStatus::Downloading && !cancel.is_cancelled() {
                task.status = TaskStatus::Failed;
                task.speed = 0;
                task.eta_seconds = None;
                task.active_connections = 0;
                task.error = Some(message.to_owned());
                if self.save_worker_state(&mut task).await {
                    self.emit_task("updated", &task);
                }
            }
        }
    }
}
