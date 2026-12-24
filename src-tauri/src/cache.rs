//! 软件缓存检查与清理。
use crate::manager::orphan_cache::{self, Residue};
use crate::models::{CacheClearResult, CacheInspectResult};
use crate::store::Store;
use std::collections::HashSet;
use std::fs;
use std::path::{Path, PathBuf};
use std::time::Duration;

const LOG_RETENTION_AGE: Duration = Duration::from_secs(7 * 86_400);

struct CacheScan {
    app_files: Vec<(PathBuf, u64)>,
    download_residue: Vec<Residue>,
}

async fn scan(
    app_data_dir: &Path,
    download_dir: &Path,
    store: &Store,
) -> Result<CacheScan, String> {
    let tasks = store.list_tasks().await?;
    let registered = tasks.iter().map(|task| task.id.clone()).collect();
    let destinations: HashSet<PathBuf> = tasks
        .iter()
        .map(|task| Path::new(&task.destination))
        .chain([download_dir])
        .filter(|path| path.is_absolute())
        .filter_map(|path| fs::canonicalize(path).ok())
        .collect();
    let mut result = CacheScan {
        app_files: old_log_files(app_data_dir, &destinations)?,
        download_residue: Vec::new(),
    };
    for parent in destinations
        .into_iter()
        .chain(fs::canonicalize(app_data_dir).ok())
        .collect::<HashSet<_>>()
    {
        result
            .download_residue
            .extend(orphan_cache::inspect(&parent, &registered)?);
    }
    Ok(result)
}

fn old_log_files(
    app_data_dir: &Path,
    destinations: &HashSet<PathBuf>,
) -> Result<Vec<(PathBuf, u64)>, String> {
    let root =
        fs::canonicalize(app_data_dir).map_err(|error| format!("读取应用数据目录失败：{error}"))?;
    let directory = root.join("logs");
    let mut files = Vec::new();
    if destinations.contains(&directory) || !ordinary_directory(&directory) {
        return Ok(files);
    }
    for entry in fs::read_dir(&directory).map_err(|error| format!("读取应用日志失败：{error}"))?
    {
        let path = entry
            .map_err(|error| format!("读取应用日志失败：{error}"))?
            .path();
        if let Some(bytes) = old_log_size(&path) {
            files.push((path, bytes));
        }
    }
    Ok(files)
}

fn ordinary_directory(path: &Path) -> bool {
    fs::symlink_metadata(path).is_ok_and(|metadata| metadata.is_dir() && !redirected(&metadata))
        && fs::canonicalize(path).is_ok_and(|canonical| canonical == path)
}

fn old_log_size(path: &Path) -> Option<u64> {
    let suffix = path
        .file_name()?
        .to_str()?
        .strip_prefix("maobu.log.")?
        .as_bytes();
    if !matches!(suffix, [_, _, _, _, b'-', _, _, b'-', _, _])
        || !suffix
            .iter()
            .enumerate()
            .all(|(index, value)| matches!(index, 4 | 7) || value.is_ascii_digit())
    {
        return None;
    }
    let metadata = fs::symlink_metadata(path).ok()?;
    (metadata.is_file()
        && !redirected(&metadata)
        && metadata.modified().ok()?.elapsed().ok()? >= LOG_RETENTION_AGE)
        .then_some(metadata.len())
}

fn redirected(metadata: &fs::Metadata) -> bool {
    #[cfg(windows)]
    {
        use std::os::windows::fs::MetadataExt;
        metadata.file_attributes() & 0x400 != 0
    }
    #[cfg(not(windows))]
    {
        metadata.file_type().is_symlink()
    }
}

/// 评估缓存大小。
pub async fn inspect_cache(
    app_data_dir: &Path,
    download_dir: &Path,
    store: &Store,
) -> Result<CacheInspectResult, String> {
    let CacheScan {
        app_files,
        download_residue,
    } = scan(app_data_dir, download_dir, store).await?;
    let total_bytes = app_files
        .iter()
        .map(|(_, bytes)| *bytes)
        .chain(download_residue.iter().map(Residue::total_bytes))
        .fold(0, u64::saturating_add);
    Ok(CacheInspectResult {
        total_bytes,
        file_count: app_files.len()
            + download_residue
                .iter()
                .map(Residue::file_count)
                .sum::<usize>(),
    })
}

/// 执行缓存清理。
pub async fn clear_cache(
    app_data_dir: &Path,
    download_dir: &Path,
    store: &Store,
) -> Result<CacheClearResult, String> {
    let CacheScan {
        app_files,
        download_residue,
    } = scan(app_data_dir, download_dir, store).await?;
    let mut cleared = orphan_cache::clear(store, download_residue).await?;
    for (path, size) in app_files {
        if path.parent().is_some_and(ordinary_directory) && old_log_size(&path) == Some(size) {
            fs::remove_file(&path).map_err(|error| format!("清理应用缓存时停止：{error}"))?;
            cleared.freed_bytes = cleared.freed_bytes.saturating_add(size);
            cleared.deleted_files_count += 1;
        }
    }
    Ok(cleared)
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::models::{DownloadTask, TaskStatus};
    use tempfile::tempdir;
    use uuid::Uuid;

    fn make_test_task(
        id: &str,
        file_name: &str,
        destination: &str,
        status: TaskStatus,
    ) -> DownloadTask {
        DownloadTask {
            id: id.into(),
            url: "https://example.com/file".into(),
            file_name: file_name.into(),
            destination: destination.into(),
            total_bytes: 1024,
            downloaded_bytes: 0,
            speed: 0,
            eta_seconds: None,
            status,
            error: None,
            created_at: 1000,
            completed_at: None,
            scheduled_at: None,
            category: "default".into(),
            queue_position: 1,
            priority: 0,
            retry_count: 0,
            max_retries: 3,
            checksum_sha256: None,
            expected_checksum: None,
            source: "direct".into(),
            etag: None,
            last_modified: None,
            final_url: None,
            response_status: None,
            content_type: None,
            accepts_ranges: None,
            collision_policy: crate::models::CollisionPolicy::Rename,
            completion_action: crate::models::CompletionAction::None,
            active_connections: 0,
            connection_count: 4,
            per_task_speed_limit: 0,
            headers: std::collections::HashMap::new(),
            media: None,
            segments: Vec::new(),
            retry_policy_override: None,
            proxy_override: None,
            proxy_auth: None,
            task_kind: Default::default(),
            bt_meta: None,
            bt_runtime: None,
            cloud_refresh: None,
            method: None,
            body: None,
        }
    }

    fn owned_workspace(destination: &Path, id: &str) -> PathBuf {
        let directory = destination.join("_maobu_tmp").join(id);
        fs::create_dir_all(&directory).unwrap();
        fs::write(
            directory.join("temp-layout.json"),
            serde_json::json!({
                "version": 1, "task_id": id, "source_name": "fixture.bin", "legacy_root": false,
            })
            .to_string(),
        )
        .unwrap();
        fs::write(
            directory.join("fixture.bin.lumaget.part0.w0"),
            b"download data",
        )
        .unwrap();
        directory
    }

    #[test]
    fn inspect_and_clear_cache_deletes_old_logs_and_owned_orphaned_files() {
        let dir = tempdir().unwrap();
        let app_data_dir = dir.path().to_path_buf();

        // 1. 创建旧的日志文件和当天活动日志
        let logs_dir = app_data_dir.join("logs");
        fs::create_dir_all(&logs_dir).unwrap();
        let old_log = logs_dir.join("maobu.log.2026-07-01");
        fs::write(&old_log, "test log content").unwrap();
        fs::OpenOptions::new()
            .write(true)
            .open(&old_log)
            .unwrap()
            .set_modified(std::time::SystemTime::now() - LOG_RETENTION_AGE - Duration::from_secs(1))
            .unwrap();
        let active_log = logs_dir.join("maobu.log");
        fs::write(&active_log, "active log content").unwrap();
        let recent_log = logs_dir.join("maobu.log.2026-11-30");
        fs::write(&recent_log, "recent log").unwrap();
        let ordinary_output = app_data_dir.join("tmp").join("finished.pdf");
        fs::create_dir_all(ordinary_output.parent().unwrap()).unwrap();
        fs::write(&ordinary_output, "saved file").unwrap();

        let download_dir = app_data_dir.join("downloads");
        let owned = owned_workspace(&download_dir, &Uuid::new_v4().to_string());
        let unknown = owned_workspace(&download_dir, &Uuid::new_v4().to_string());
        fs::write(unknown.join(".publication-owner"), b"unknown journal").unwrap();
        let unowned = download_dir.join("nested").join("other-app.part");
        fs::create_dir_all(unowned.parent().unwrap()).unwrap();
        fs::write(&unowned, b"another application").unwrap();

        // 3. 打开临时 Store
        let store = Store::open(app_data_dir.clone()).unwrap();

        let rt = tokio::runtime::Runtime::new().unwrap();
        rt.block_on(async {
            // 检查缓存
            let inspect = inspect_cache(&app_data_dir, &download_dir, &store)
                .await
                .unwrap();
            assert_eq!(inspect.file_count, 2);
            assert!(inspect.total_bytes > 0);

            // 清理缓存
            let clear = clear_cache(&app_data_dir, &download_dir, &store)
                .await
                .unwrap();
            assert_eq!(clear.deleted_files_count, 2);
            assert_eq!(clear.freed_bytes, inspect.total_bytes);

            // 再次检查缓存应只保留 active_log
            let re_inspect = inspect_cache(&app_data_dir, &download_dir, &store)
                .await
                .unwrap();
            assert_eq!(re_inspect.file_count, 0);
            assert_eq!(re_inspect.total_bytes, 0);

            assert!(active_log.exists());
            assert!(recent_log.exists());
            assert!(ordinary_output.exists());
            assert!(!owned.exists());
            assert!(unknown.join("fixture.bin.lumaget.part0.w0").exists());
            assert!(unowned.exists());
        });
    }

    #[test]
    fn orphan_review_accepts_exact_stream_sidecars_in_owned_workspaces() {
        let dir = tempdir().unwrap();
        let download_dir = dir.path().join("downloads");
        let owned = owned_workspace(&download_dir, &Uuid::new_v4().to_string());
        let unknown = owned_workspace(&download_dir, &Uuid::new_v4().to_string());
        fs::write(owned.join("http-stream.pending"), b"").unwrap();
        fs::write(owned.join(format!("http-stream.rejected-{}", Uuid::new_v4().simple())), b"body").unwrap();
        fs::write(unknown.join("http-stream.pending"), b"unrecognized data").unwrap();
        let store = Store::open(dir.path().to_path_buf()).unwrap();

        let reviewed = orphan_cache::inspect(&download_dir, &HashSet::new()).unwrap();
        assert_eq!(reviewed.len(), 1);
        assert_eq!(reviewed[0].file_count(), 3);
        let expected = reviewed[0].total_bytes();
        let runtime = tokio::runtime::Runtime::new().unwrap();
        let result = runtime.block_on(orphan_cache::clear(&store, reviewed)).unwrap();
        assert_eq!((result.deleted_files_count, result.freed_bytes), (3, expected));
        assert!(!owned.exists());
        assert_eq!(fs::read(unknown.join("http-stream.pending")).unwrap(), b"unrecognized data");
    }

    #[test]
    fn inspect_cache_preserves_active_task_temp_files() {
        let dir = tempdir().unwrap();
        let app_data_dir = dir.path().to_path_buf();
        let store = Store::open(app_data_dir.clone()).unwrap();

        // 创建活动任务并记录临时分片
        let download_dir = dir.path().join("downloads");
        fs::create_dir_all(&download_dir).unwrap();
        let id = Uuid::new_v4().to_string();
        let active_workspace = owned_workspace(&download_dir, &id);

        let rt = tokio::runtime::Runtime::new().unwrap();
        rt.block_on(async {
            let task = make_test_task(
                &id,
                "fixture.bin",
                &download_dir.to_string_lossy(),
                TaskStatus::PausedByLowDisk,
            );
            let reviewed = orphan_cache::inspect(&download_dir, &HashSet::new()).unwrap();
            store.upsert_task(&task).await.unwrap();

            let inspect = inspect_cache(&app_data_dir, &download_dir, &store)
                .await
                .unwrap();
            assert_eq!(inspect.file_count, 0);
            assert_eq!(inspect.total_bytes, 0);
            let clear = orphan_cache::clear(&store, reviewed).await.unwrap();
            assert_eq!(clear.deleted_files_count, 0);
            assert!(active_workspace
                .join("fixture.bin.lumaget.part0.w0")
                .exists());
        });
    }
}
