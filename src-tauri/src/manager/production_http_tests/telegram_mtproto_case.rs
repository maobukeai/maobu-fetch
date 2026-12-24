use super::super::*;
use super::harness::Harness;
use crate::telegram_mtproto::{attachment_identity::fixture_item, download::queue_download_task};

mod queue;

const MESSAGE: &str = "https://t.me/TelegramTips/91";

#[test]
fn mtproto_downloads_never_reenter_http_and_pause_blocks_publication() {
    let mut context = tauri::generate_context!();
    context.config_mut().app.windows.clear();
    context.config_mut().identifier =
        format!("app.maobu.telegram.test.{}", Uuid::new_v4().simple());
    let app = tauri::Builder::default()
        .any_thread()
        .build(context)
        .unwrap();
    let runtime = tokio::runtime::Builder::new_multi_thread()
        .enable_all()
        .build()
        .unwrap();
    runtime.block_on(Box::pin(async {
        let mut harness = Harness::new(app.handle(), Some(30)).await;
        interrupted_tasks_never_use_http(app.handle(), &mut harness).await;
        pause_wins_before_publication(&harness).await;
        verify_publication_length(&harness).await;
        recover_interrupted_publication(app.handle(), &mut harness, false).await;
        recover_interrupted_publication(app.handle(), &mut harness, true).await;
        legacy_clear_is_explicit_and_keeps_the_target(&harness).await;
        harness.manager.shutdown_bt().await.unwrap();
        queue::run(app.handle()).await;
    }));
}

async fn interrupted_tasks_never_use_http(app: &AppHandle, harness: &mut Harness) {
    let mut task =
        super::super::tests::test_task(&harness.output, "attachment.pdf", CollisionPolicy::Rename);
    task.source = telegram_import::MTPROTO_SOURCE.into();
    task.url = MESSAGE.into();
    task.status = TaskStatus::WaitingNetwork;
    task.downloaded_bytes = 23;
    harness.manager.store.upsert_task(&task).await.unwrap();
    harness.reopen(app).await;
    let row = harness.row(&task.id).await;
    assert_eq!(row.status, TaskStatus::Interrupted);
    assert_eq!(row.downloaded_bytes, 23);

    task.status = TaskStatus::Queued;
    harness.manager.store.upsert_task(&task).await.unwrap();
    harness.manager.dispatch_once().await.unwrap();
    harness.wait(&task.id, TaskStatus::Interrupted).await;
    task.id = Uuid::new_v4().to_string();
    harness.manager.store.upsert_task(&task).await.unwrap();
    harness.reopen(app).await;
    harness.manager.dispatch_once().await.unwrap();
    let interrupted = harness.wait(&task.id, TaskStatus::Interrupted).await;
    assert!(interrupted.error.unwrap().contains("原附件身份"));
    assert!(!harness.output.join(&task.file_name).exists());
}

async fn enqueue(harness: &Harness, filename: &str, length: u64) -> DownloadTask {
    queue_download_task(
        &harness.manager,
        fixture_item(length),
        Some(filename),
        Some(1),
        None,
    )
    .await
    .unwrap()
}

async fn stage_path(harness: &Harness, task: &DownloadTask) -> PathBuf {
    harness
        .manager
        .telegram_inbox()
        .await
        .unwrap()
        .join(format!("{}.lumaget", task.id))
}

// Hold mtproto_transfer_gate while testing the real worker lifecycle offline.
async fn begin(
    harness: &Harness,
    filename: &str,
    length: u64,
) -> (DownloadTask, CancellationToken, PathBuf) {
    let task = enqueue(harness, filename, length).await;
    assert_eq!(task.status, TaskStatus::Queued);
    harness.manager.dispatch_once().await.unwrap();
    let cancel = harness.manager.controls.lock().await[&task.id]
        .token
        .clone();
    let staged = stage_path(harness, &task).await;
    let task = harness.row(&task.id).await;
    assert_eq!(task.status, TaskStatus::Downloading);
    (task, cancel, staged)
}

async fn pause_wins_before_publication(harness: &Harness) {
    let _gate = harness.manager.mtproto_transfer_gate.write().await;
    let (task, cancel, staged) = begin(harness, "pause.bin", 6).await;
    fs::write(&staged, b"staged").await.unwrap();

    let manager = harness.manager.clone();
    let id = task.id.clone();
    let pause = tokio::spawn(async move { manager.action(&id, "pause").await });
    tokio::time::timeout(Duration::from_secs(2), cancel.cancelled())
        .await
        .unwrap();
    tokio::time::timeout(
        Duration::from_secs(2),
        harness
            .manager
            .finish_mtproto_task(&task.id, &staged, 6, &cancel),
    )
    .await
    .unwrap()
    .unwrap();
    tokio::time::timeout(Duration::from_secs(2), pause)
        .await
        .unwrap()
        .unwrap()
        .unwrap();

    assert_eq!(harness.row(&task.id).await.status, TaskStatus::Paused);
    assert_eq!(fs::read(&staged).await.unwrap(), b"staged");
    assert!(!harness.output.join(&task.file_name).exists());
}

async fn verify_publication_length(harness: &Harness) {
    let payload = b"full attachment";
    let length = payload.len() as u64;
    let _gate = harness.manager.mtproto_transfer_gate.write().await;
    let (task, cancel, staged) = begin(harness, "complete.bin", length).await;
    fs::write(&staged, &payload[..5]).await.unwrap();
    assert!(harness
        .manager
        .finish_mtproto_task(&task.id, &staged, 5, &cancel)
        .await
        .is_err());
    assert!(!harness.output.join(&task.file_name).exists());
    fs::write(&staged, payload).await.unwrap();
    harness
        .manager
        .finish_mtproto_task(&task.id, &staged, length, &cancel)
        .await
        .unwrap();
    harness.manager.stop_worker(&task.id).await.unwrap();
    harness.check_output(&task.id, payload).await;
}

async fn recover_interrupted_publication(
    app: &AppHandle,
    harness: &mut Harness,
    retained_source: bool,
) {
    let payload = b"already verified attachment";
    let length = payload.len() as u64;
    let gate = harness.manager.mtproto_transfer_gate.write().await;
    let name = if retained_source {
        "copied.bin"
    } else {
        "published.bin"
    };
    let (task, cancel, staged) = begin(harness, name, length).await;
    fs::write(&staged, payload).await.unwrap();
    let target = harness.output.join(&task.file_name);
    record_task_publication(&task, &staged, &target, &cancel)
        .await
        .unwrap();
    if retained_source {
        // A cross-volume publication can succeed even if source cleanup is deferred.
        fs::copy(&staged, &target).await.unwrap();
    } else {
        file_publication::publish_file_atomically(&staged, &target, false)
            .await
            .unwrap();
    }
    harness.manager.stop_worker(&task.id).await.unwrap();
    drop(gate);
    harness.reopen(app).await;
    harness.wait(&task.id, TaskStatus::Interrupted).await;
    // A publication that was already verified before the crash completes locally.
    harness.resume(&task.id).await;
    harness.check_output(&task.id, payload).await;
    assert!(!task_publication::has_journal(&task).await.unwrap());
    assert!(!staged.exists());
}

async fn legacy_clear_is_explicit_and_keeps_the_target(harness: &Harness) {
    use crate::telegram_mtproto::download::checkpoint::state_path;

    let task = enqueue(harness, "legacy.bin", 4).await;
    let staged = stage_path(harness, &task).await;
    let obsolete = state_path(&staged);
    fs::write(&staged, b"data").await.unwrap();
    fs::write(
        &obsolete,
        br#"{"total_bytes":4,"chunk_size":524288,"completed_chunks":[0]}"#,
    )
    .await
    .unwrap();
    let target = harness.output.join(&task.file_name);
    fs::write(&target, b"existing user file").await.unwrap();
    harness.manager.action(&task.id, "pause").await.unwrap();
    assert!(harness.manager.action(&task.id, "resume").await.is_err());
    assert_eq!(fs::read(&staged).await.unwrap(), b"data");
    assert!(obsolete.exists());

    harness
        .manager
        .action(&task.id, "clear-shards")
        .await
        .unwrap();
    let row = harness.row(&task.id).await;
    assert_eq!(row.status, TaskStatus::Paused);
    assert_eq!(row.downloaded_bytes, 0);
    assert!(row.error.unwrap().contains("从原消息重新添加"));
    assert!(!staged.exists());
    assert!(!obsolete.exists());
    assert_eq!(fs::read(&target).await.unwrap(), b"existing user file");
}
