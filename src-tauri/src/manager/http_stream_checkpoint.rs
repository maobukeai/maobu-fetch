//! Keep unverified stream bytes out of size-only completion recovery.
use super::{file_integrity, task_temp_dir, temp_layout, DownloadTask};
use std::{
    io::ErrorKind,
    path::{Path, PathBuf},
};
use tokio::fs;
use uuid::Uuid;

const PENDING_NAME: &str = "http-stream.pending";
const REJECTED_PREFIX: &str = "http-stream.rejected-";

fn pending_path(task: &DownloadTask) -> PathBuf {
    task_temp_dir(&task.destination, &task.id).join(PENDING_NAME)
}

pub(super) fn is_cache_sidecar(name: &str, size: u64) -> bool {
    (name == PENDING_NAME && size == 0)
        || name.strip_prefix(REJECTED_PREFIX).is_some_and(|suffix| {
            Uuid::parse_str(suffix)
                .is_ok_and(|id| id.get_version_num() == 4 && id.simple().to_string() == suffix)
        })
}

pub(super) async fn part_length(path: &Path) -> Result<u64, String> {
    match fs::symlink_metadata(path).await {
        Ok(metadata) if metadata.is_file() && !temp_layout::redirected(&metadata) => {
            Ok(metadata.len())
        }
        Ok(_) => Err("下载暂存路径不是普通文件，已停止写入并保留数据".into()),
        Err(error) if error.kind() == ErrorKind::NotFound => Ok(0),
        Err(error) => Err(format!("无法读取下载临时文件：{error}")),
    }
}

async fn pending(task: &DownloadTask) -> Result<bool, String> {
    match fs::symlink_metadata(pending_path(task)).await {
        Ok(metadata)
            if metadata.is_file() && !temp_layout::redirected(&metadata) && metadata.len() == 0 =>
        {
            Ok(true)
        }
        Ok(_) => Err("普通下载待验证标记异常，已保留暂存数据".into()),
        Err(error) if error.kind() == ErrorKind::NotFound => Ok(false),
        Err(error) => Err(format!("读取普通下载待验证标记失败：{error}")),
    }
}

pub(super) async fn begin(task: &DownloadTask) -> Result<(), String> {
    match fs::OpenOptions::new()
        .write(true)
        .create_new(true)
        .open(pending_path(task))
        .await
    {
        Ok(marker) => marker
            .sync_all()
            .await
            .map_err(|error| format!("同步普通下载待验证标记失败：{error}")),
        Err(error) if error.kind() == ErrorKind::AlreadyExists => {
            if pending(task).await? {
                Ok(())
            } else {
                Err("普通下载待验证标记消失，已停止写入".into())
            }
        }
        Err(error) => Err(format!("创建普通下载待验证标记失败：{error}")),
    }
}

pub(super) async fn clear(task: &DownloadTask) -> Result<(), String> {
    file_integrity::remove_optional_file(&pending_path(task)).await
}

pub(super) async fn recover_complete(
    task: &DownloadTask,
    source: &Path,
    total: u64,
) -> Result<bool, String> {
    if total == 0 || part_length(source).await? != total {
        return Ok(false);
    }
    if !pending(task).await? {
        return Ok(true);
    }
    // A body can reach the advertised length before a framing error or crash.
    // Keep the candidate under the task's private directory and fetch again.
    let rejected =
        pending_path(task).with_file_name(format!("{REJECTED_PREFIX}{}", Uuid::new_v4().simple()));
    fs::rename(source, rejected)
        .await
        .map_err(|error| format!("隔离未验证的完整暂存数据失败，已保留原始数据：{error}"))?;
    clear(task).await?;
    Ok(false)
}
