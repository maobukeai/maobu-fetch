use crate::{
    manager::SharedManager,
    models::{DownloadTask, TaskKind, TaskStatus},
    task_file_actions,
};
use serde::Serialize;
use serde_json::Value;
use std::{
    collections::HashSet,
    path::{Path, PathBuf},
};

const MAX_SUBTITLE_BYTES: u64 = 4 * 1024 * 1024;
const MAX_SUBTITLE_ATTACHMENTS: usize = 20;

pub(super) fn visible_bt_members(owned: &Value, selected: Option<&Value>) -> Vec<Value> {
    let selected = selected.and_then(Value::as_array).map(|values| {
        values.iter().filter_map(Value::as_u64).collect::<HashSet<_>>()
    }).unwrap_or_default();
    let Some(paths) = owned.as_array() else { return Vec::new() };
    paths.iter().enumerate().filter_map(|(index, path)| {
        if !(selected.is_empty() || selected.contains(&(index as u64 + 1))) {
            return None;
        }
        let relative = path.as_str()?;
        let safe = !relative.contains([':', '\\']) && relative.split('/').all(|part| {
            !part.is_empty() && !matches!(part, "." | "..")
        });
        safe.then(|| path.clone())
    }).collect()
}

pub(super) async fn path(
    m: &SharedManager,
    id: &str,
    relative: Option<&str>,
) -> Result<PathBuf, String> {
    let task = readable_task(m, id).await?;
    let relative = selected_relative(&task, relative)?;
    task_file_actions::content_path(&task, relative).await
}

async fn readable_task(m: &SharedManager, id: &str) -> Result<DownloadTask, String> {
    let task = m.store.get_task(id).await?.ok_or("任务不存在")?;
    require_readable(m, &task).await?;
    let status = task.status.clone();
    let task = task_file_actions::resolve_task_ownership(m, task).await?;
    if task.status != status {
        require_readable(m, &task).await?;
    }
    Ok(task)
}

async fn require_readable(m: &SharedManager, task: &DownloadTask) -> Result<(), String> {
    if task.status != TaskStatus::Completed
        && m.store.retained_archive_output(task).await? != Some(true)
    {
        return Err("请等待下载完成，再打开文件".into());
    }
    Ok(())
}

fn selected_relative<'a>(
    task: &'a DownloadTask,
    relative: Option<&'a str>,
) -> Result<Option<&'a str>, String> {
    if task.task_kind == TaskKind::Bt {
        selected_bt_member(task, relative).map(Some)
    } else {
        Ok(relative)
    }
}

#[derive(Serialize)]
pub(super) struct SubtitlePaths {
    media: PathBuf,
    // A torrent's directory may also contain unselected files, incomplete output or other tasks.
    // Only ordinary downloads use the existing adjacent filesystem scan.
    attachments: Option<Vec<SubtitleAttachment>>,
}

#[derive(Serialize)]
struct SubtitleAttachment {
    path: PathBuf,
    size: u64,
}

pub(super) async fn subtitle_paths(
    m: &SharedManager,
    id: &str,
    relative: Option<&str>,
) -> Result<SubtitlePaths, String> {
    let task = readable_task(m, id).await?;
    let relative = selected_relative(&task, relative)?;
    let media = task_file_actions::content_path(&task, relative).await?;
    let attachments = if task.task_kind == TaskKind::Bt {
        match relative {
            Some(relative) if task.status == TaskStatus::Completed => {
                Some(bt_attachments(m, &task, relative, &media).await?)
            }
            _ => Some(Vec::new()),
        }
    } else {
        None
    };
    Ok(SubtitlePaths { media, attachments })
}

async fn bt_attachments(
    m: &SharedManager,
    task: &DownloadTask,
    relative: &str,
    media: &Path,
) -> Result<Vec<SubtitleAttachment>, String> {
    let files = match m.bt.files_of(&task.id, &task.destination).await {
        Ok(files) => files,
        Err(_) => m.bt.files_for_task(task).await?,
    };
    let allowed = selected_bt_members(task)?.collect::<HashSet<_>>();
    let mut matching: Vec<_> = files
        .into_iter()
        .filter(|file| {
            file.selected
                && file.length_bytes > 0
                && file.length_bytes <= MAX_SUBTITLE_BYTES
                && file.downloaded_bytes == file.length_bytes
                && allowed.contains(file.path.as_str())
                && matches_subtitle(Path::new(relative), Path::new(&file.path))
        })
        .collect();
    matching.sort_by(|left, right| left.path.cmp(&right.path));
    let mut attachments = Vec::new();
    for file in matching.into_iter().take(MAX_SUBTITLE_ATTACHMENTS * 3) {
        let Ok(path) = task_file_actions::content_path(task, Some(&file.path)).await else {
            continue;
        };
        if path.parent() != media.parent() {
            continue;
        }
        let Ok(meta) = tokio::fs::symlink_metadata(&path).await else {
            continue;
        };
        if meta.is_file() && meta.len() == file.length_bytes {
            attachments.push(SubtitleAttachment {
                path,
                size: file.length_bytes,
            });
        }
        if attachments.len() == MAX_SUBTITLE_ATTACHMENTS {
            break;
        }
    }
    Ok(attachments)
}

fn matches_subtitle(media: &Path, candidate: &Path) -> bool {
    if media.parent() != candidate.parent()
        || !candidate
            .extension()
            .and_then(|value| value.to_str())
            .is_some_and(|ext| {
                matches!(
                    ext.to_ascii_lowercase().as_str(),
                    "srt" | "vtt" | "ass" | "ssa" | "txt"
                )
            })
    {
        return false;
    }
    let (Some(media_stem), Some(subtitle_stem)) = (
        media.file_stem().and_then(|value| value.to_str()),
        candidate.file_stem().and_then(|value| value.to_str()),
    ) else {
        return false;
    };
    let media_stem = media_stem.to_lowercase();
    let subtitle_stem = subtitle_stem.to_lowercase();
    subtitle_stem
        .strip_prefix(&media_stem)
        .is_some_and(|suffix| {
            suffix.is_empty() || suffix.starts_with(['.', '-', '_', ' ', '[', '(', '【', '（'])
        })
}

fn selected_bt_member<'a>(
    task: &'a DownloadTask,
    relative: Option<&str>,
) -> Result<&'a str, String> {
    let mut files = selected_bt_members(task)?;
    if let Some(relative) = relative.filter(|value| !value.is_empty()) {
        return files
            .find(|path| *path == relative)
            .ok_or_else(|| "该文件不在此 BT 任务的已选文件中".into());
    }
    let first = files
        .next()
        .ok_or("找不到此 BT 任务已下载的文件，请在任务详情检查文件列表")?;
    if files.next().is_some() {
        return Err("此 BT 任务包含多个已下载文件，请在任务详情选择要操作的文件".into());
    }
    Ok(first)
}

fn selected_bt_members(task: &DownloadTask) -> Result<impl Iterator<Item = &str>, String> {
    let meta = task.bt_meta.as_ref().ok_or("BT 任务缺少文件清单")?;
    let selected = meta.selected_files.iter().copied().collect::<HashSet<_>>();
    Ok(meta
        .owned_files
        .iter()
        .enumerate()
        .filter_map(move |(index, path)| {
            let number = u32::try_from(index + 1).ok()?;
            (selected.is_empty() || selected.contains(&number)).then_some(path.as_str())
        }))
}
