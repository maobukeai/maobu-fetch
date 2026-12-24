//! Admit complete files received from Telegram or selected through the system file picker.
use super::*;

mod mtproto;
mod queue;

pub(super) const SOURCE: &str = "telegram-authorized";
pub(crate) const MTPROTO_SOURCE: &str = "telegram-mtproto";
pub(super) const MTPROTO_RESUME_REQUIRED: &str = "Telegram 下载已中断，可在任务列表继续下载";

impl DownloadManager {
    pub(crate) async fn telegram_inbox(&self) -> Result<PathBuf, String> {
        let data = fs::canonicalize(self.store.data_dir())
            .await
            .map_err(|_| "无法打开猫步数据目录")?;
        let inbox = data.join("telegram-inbox");
        match fs::create_dir(&inbox).await {
            Ok(()) => (),
            Err(error) if error.kind() == std::io::ErrorKind::AlreadyExists => (),
            Err(_) => return Err("无法创建 Telegram 附件暂存目录".into()),
        }
        validate_inbox(&data)
            .await?
            .ok_or_else(|| "Telegram 暂存目录不存在".into())
    }

    pub(crate) async fn import_telegram_file(
        &self,
        staged_name: &str,
        filename: &str,
        message_url: &str,
        size: u64,
    ) -> Result<DownloadTask, String> {
        let url = crate::media_platforms::telegram::authorized_web_url(message_url)
            .ok_or("请重新打开原 Telegram 消息或频道")?;
        self.import_received_telegram_file(staged_name, filename, url, size)
            .await
    }

    #[cfg(target_os = "android")]
    pub(crate) async fn import_shared_telegram_file(
        &self,
        staged_name: &str,
        filename: &str,
        size: u64,
    ) -> Result<DownloadTask, String> {
        // Android's file share supplies bytes and metadata, but no verified message link.
        self.import_received_telegram_file(staged_name, filename, String::new(), size)
            .await
    }

    async fn import_received_telegram_file(
        &self,
        staged_name: &str,
        filename: &str,
        url: String,
        size: u64,
    ) -> Result<DownloadTask, String> {
        let id = inbox_id(staged_name).ok_or("Telegram 附件编号无效")?;
        if size == 0 || size > i64::MAX as u64 {
            return Err("无法确认 Telegram 附件的文件大小".into());
        }
        let filename = safe_name(filename);
        if !is_safe_path_component(&filename) {
            return Err("Telegram 附件文件名无效".into());
        }
        let operation = self.task_operation(id).await;
        let _guard = operation.lock().await;
        if let Some(task) = self.store.get_task(id).await? {
            if task.source != SOURCE || task.url != url || task.total_bytes != size {
                return Err("Telegram 附件与待保存任务不匹配".into());
            }
            if task.status == TaskStatus::Completed {
                return Ok(task);
            }
            if let Some(completed) = self.completed_import(&task).await? {
                return Ok(completed);
            }
            return self
                .publish_telegram_attachment(task, staged_name, true)
                .await;
        }
        self.telegram_file(staged_name, size).await?;
        let settings = self.settings().await;
        let destination = self
            .resolve_destination(None, &settings.download_dir, &url, &filename)
            .await;
        let task = received_task(
            id.to_owned(),
            url,
            filename,
            destination,
            size,
            self.store.next_queue_position().await?,
            settings.default_collision_policy,
        );
        self.publish_telegram_attachment(task, staged_name, false)
            .await
    }

    async fn telegram_file(&self, staged_name: &str, expected: u64) -> Result<PathBuf, String> {
        let path = self.telegram_inbox().await?.join(staged_name);
        let metadata = fs::symlink_metadata(&path)
            .await
            .map_err(|_| "附件暂存已失效，请重新从 Telegram 选择文件")?;
        if !metadata.is_file() || temp_layout::redirected(&metadata) || metadata.len() != expected {
            return Err("Telegram 暂存附件不完整，未添加下载记录".into());
        }
        Ok(path)
    }

    async fn publish_telegram_attachment(
        &self,
        mut task: DownloadTask,
        staged_name: &str,
        reserved: bool,
    ) -> Result<DownloadTask, String> {
        let staged = self.telegram_file(staged_name, task.total_bytes).await?;
        fs::create_dir_all(&task.destination)
            .await
            .map_err(|_| "无法创建下载目录")?;
        let target = if reserved {
            Path::new(&task.destination).join(&task.file_name)
        } else {
            self.reserve_output_path_with_intent(&mut task, Some(true))
                .await?
        };
        if !is_safe_path_component(&task.file_name) {
            return Err("Telegram 附件的目标文件名无效".into());
        }
        let cancel = CancellationToken::new();
        record_task_publication(&task, &staged, &target, &cancel).await?;
        file_publication::publish_file_atomically(
            &staged,
            &target,
            task.collision_policy == CollisionPolicy::Overwrite,
        )
        .await?;
        self.finish_telegram_import(task).await
    }

    async fn completed_import(&self, task: &DownloadTask) -> Result<Option<DownloadTask>, String> {
        let completed = task_publication::recover(task, &CancellationToken::new()).await?;
        match completed {
            Some(task) => self.finish_telegram_import(task).await.map(Some),
            None => Ok(None),
        }
    }

    pub(super) async fn recover_telegram_import(&self, task: &DownloadTask) -> Result<(), String> {
        if task.status == TaskStatus::Completed {
            if task.url.is_empty() {
                return Err("请在 Telegram 中将原附件重新分享到猫步".into());
            }
            return Err("请回到 Telegram 原消息重新保存附件".into());
        }
        if self.completed_import(task).await?.is_some() {
            return Ok(());
        }
        let staged_name = format!("{}.part", task.id);
        self.publish_telegram_attachment(task.clone(), &staged_name, true)
            .await
            .map(|_| ())
    }

    async fn finish_telegram_import(&self, mut task: DownloadTask) -> Result<DownloadTask, String> {
        task.status = TaskStatus::Completed;
        task.downloaded_bytes = task.total_bytes;
        task.completed_at = Some(now());
        task.error = None;
        task.eta_seconds = Some(0);
        self.store.upsert_task(&task).await?;
        self.cleanup_published_parts(&mut task).await;
        self.emit_task("created", &task);
        Ok(task)
    }
}

async fn validate_inbox(data: &Path) -> Result<Option<PathBuf>, String> {
    let inbox = data.join("telegram-inbox");
    let metadata = match fs::symlink_metadata(&inbox).await {
        Ok(metadata) => metadata,
        Err(error) if error.kind() == std::io::ErrorKind::NotFound => return Ok(None),
        Err(_) => return Err("无法读取 Telegram 暂存目录".into()),
    };
    let path = fs::canonicalize(&inbox)
        .await
        .map_err(|_| "无法读取 Telegram 暂存目录")?;
    if !metadata.is_dir() || temp_layout::redirected(&metadata) || path.parent() != Some(data) {
        return Err("Telegram 暂存目录已重定向，无法操作附件".into());
    }
    Ok(Some(path))
}

pub(super) async fn clear_mtproto_parts(task_id: &str, store: &Store) -> Result<(), String> {
    let id = checked_task_id(task_id)?;
    let data = fs::canonicalize(store.data_dir())
        .await
        .map_err(|_| "无法打开猫步数据目录")?;
    if let Some(inbox) = validate_inbox(&data).await? {
        for suffix in ["lumaget", "lumaget.state", "lumaget.state.tmp"] {
            file_integrity::remove_optional_file(&inbox.join(format!("{id}.{suffix}"))).await?;
        }
    }
    Ok(())
}

fn checked_task_id(task_id: &str) -> Result<Uuid, String> {
    let id = Uuid::parse_str(task_id).map_err(|_| "Telegram 附件编号无效")?;
    if id.to_string() != task_id {
        return Err("Telegram 附件编号无效".into());
    }
    Ok(id)
}

fn inbox_id(name: &str) -> Option<&str> {
    let id = name.strip_suffix(".part")?;
    let uuid = Uuid::parse_str(id).ok()?;
    (uuid.get_version_num() == 4 && uuid.to_string() == id).then_some(id)
}

fn received_task(
    id: String,
    url: String,
    file_name: String,
    destination: String,
    size: u64,
    queue_position: i64,
    collision_policy: CollisionPolicy,
) -> DownloadTask {
    let category = category(&file_name);
    DownloadTask {
        id,
        url,
        file_name,
        destination,
        total_bytes: size,
        downloaded_bytes: 0,
        speed: 0,
        eta_seconds: None,
        status: TaskStatus::Paused,
        error: None,
        created_at: now(),
        completed_at: None,
        scheduled_at: None,
        category,
        queue_position,
        priority: 0,
        retry_count: 0,
        max_retries: 0,
        checksum_sha256: None,
        expected_checksum: None,
        source: SOURCE.into(),
        etag: None,
        last_modified: None,
        final_url: None,
        response_status: None,
        content_type: None,
        accepts_ranges: None,
        headers: HashMap::new(),
        media: None,
        per_task_speed_limit: 0,
        collision_policy,
        completion_action: CompletionAction::None,
        connection_count: 1,
        active_connections: 0,
        segments: Vec::new(),
        retry_policy_override: None,
        proxy_override: None,
        proxy_auth: None,
        task_kind: TaskKind::Http,
        bt_meta: None,
        bt_runtime: None,
        cloud_refresh: None,
        method: None,
        body: None,
    }
}
