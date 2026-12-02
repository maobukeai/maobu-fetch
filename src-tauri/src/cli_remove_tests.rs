use super::*;

async fn fixture() -> (tempfile::TempDir, Arc<Store>, DownloadTask) {
    let directory = tempfile::tempdir().unwrap();
    let data = directory.path().join("data");
    let store = Arc::new(tokio::task::spawn_blocking(move || Store::open(data)).await.unwrap().unwrap());
    let mut task = crate::bt::tests::bt_task_for_test();
    task.task_kind = models::TaskKind::Http;
    task.status = models::TaskStatus::Paused;
    task.destination = directory.path().to_string_lossy().into_owned();
    task.file_name = "incomplete.bin".into();
    store.upsert_task(&task).await.unwrap();
    (directory, store, task)
}

#[tokio::test]
async fn offline_remove_record_preserves_incomplete_output_and_recovery_data() {
    let (directory, store, task) = fixture().await;
    let target = directory.path().join(&task.file_name);
    tokio::fs::write(&target, b"existing user file").await.unwrap();
    let temp_dir = manager::ensure_task_temp_dir(&task.destination, &task.id).await.unwrap();
    let part = temp_dir.join("part");
    tokio::fs::write(&part, b"resume data").await.unwrap();
    cli_remove(&store, &task.id, false).await.unwrap();
    assert!(store.get_task(&task.id).await.unwrap().is_none());
    assert_eq!(tokio::fs::read(&target).await.unwrap(), b"existing user file");
    assert_eq!(tokio::fs::read(&part).await.unwrap(), b"resume data");
}

#[tokio::test]
async fn offline_delete_failure_keeps_the_record_and_unrelated_files() {
    let (directory, store, task) = fixture().await;
    let target = directory.path().join(&task.file_name);
    tokio::fs::create_dir(&target).await.unwrap();
    tokio::fs::write(target.join("keep"), b"unrelated").await.unwrap();
    assert!(cli_remove(&store, &task.id, true).await.is_err());
    assert!(store.get_task(&task.id).await.unwrap().is_some());
    assert_eq!(tokio::fs::read(target.join("keep")).await.unwrap(), b"unrelated");
}

#[tokio::test]
async fn offline_pause_then_resume_preserves_completed_task() {
    let (_directory, store, mut task) = fixture().await;
    task.status = models::TaskStatus::Completed;
    task.completed_at = Some(123);
    store.upsert_task(&task).await.unwrap();
    cli_action(&store, &task.id, "pause").await.unwrap();
    cli_action(&store, &task.id, "resume").await.unwrap();
    let saved = store.get_task(&task.id).await.unwrap().unwrap();
    assert_eq!(saved.status, models::TaskStatus::Completed);
    assert_eq!(saved.completed_at, Some(123));
}

#[tokio::test]
async fn deleting_interrupted_http_task_removes_only_its_parts() {
    let (directory, store, mut task) = fixture().await;
    task.collision_policy = models::CollisionPolicy::Overwrite;
    store.upsert_task(&task).await.unwrap();
    let target = directory.path().join(&task.file_name);
    tokio::fs::write(&target, b"pre-existing data").await.unwrap();
    let parts = manager::ensure_task_temp_dir(&task.destination, &task.id).await.unwrap();
    tokio::fs::write(parts.join("partial"), b"new data").await.unwrap();
    cli_remove(&store, &task.id, true).await.unwrap();
    assert_eq!(tokio::fs::read(&target).await.unwrap(), b"pre-existing data");
    assert!(!parts.exists());
    assert!(store.get_task(&task.id).await.unwrap().is_none());
}

#[tokio::test]
async fn archived_http_ownership_survives_restart_and_unknown_legacy_files_are_preserved() {
    let (directory, store, mut task) = fixture().await;
    let target = directory.path().join(&task.file_name);
    tokio::fs::write(&target, b"published").await.unwrap();
    task.total_bytes = 9;
    task.completed_at = Some(123);
    task.status = models::TaskStatus::Cancelled;
    task.checksum_sha256 = None;
    store.upsert_task(&task).await.unwrap();
    assert!(cli_remove(&store, &task.id, true).await.is_err());
    assert!(target.is_file());
    store.save_archive(&task, true).await.unwrap();
    drop(store);
    let data = directory.path().join("data");
    let reopened = Arc::new(tokio::task::spawn_blocking(move || Store::open(data)).await.unwrap().unwrap());
    cli_remove(&reopened, &task.id, true).await.unwrap();
    assert!(!target.exists());
    assert_eq!(reopened.retained_archive_output(&task).await.unwrap(), None);
}
