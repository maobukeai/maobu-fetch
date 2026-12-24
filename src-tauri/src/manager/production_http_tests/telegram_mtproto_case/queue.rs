use super::*;
use crate::telegram_mtproto::download::checkpoint::state_path;

pub(super) async fn run(app: &AppHandle) {
    for policy in [
        CollisionPolicy::Overwrite,
        CollisionPolicy::Skip,
        CollisionPolicy::Rename,
    ] {
        reclaim_cancelled_name(app, policy).await;
    }
    for action in ["redownload", "clear-shards"] {
        restart_after_publication(app, action).await;
    }
    for (limit, low_memory) in [(1, false), (2, false), (2, true)] {
        bulk_resume(app, limit, low_memory).await;
    }
    restart_queue(app).await;
    mixed_budget(app).await;
}

async fn reclaim_cancelled_name(app: &AppHandle, policy: CollisionPolicy) {
    let harness = Harness::new(app, None).await;
    let manager = &harness.manager;
    manager.settings.write().await.default_collision_policy = policy.clone();
    let first = enqueue(&harness, "shared.bin", 4).await;
    let stage = stage_path(&harness, &first).await;
    fs::write(&stage, b"data").await.unwrap();
    let target = harness.output.join(&first.file_name);
    record_task_publication(&first, &stage, &target, &CancellationToken::new())
        .await
        .unwrap();
    let state = fs::read(state_path(&stage)).await.unwrap();
    manager.action(&first.id, "cancel").await.unwrap();
    let second = enqueue(&harness, "shared.bin", 8).await;
    assert_eq!(second.file_name, first.file_name);
    let result = manager.action(&first.id, "redownload").await;
    let row = harness.row(&first.id).await;
    if policy == CollisionPolicy::Rename {
        result.unwrap();
        assert_eq!(row.file_name, "shared (1).bin");
        assert_eq!(row.status, TaskStatus::Queued);
        assert!(!stage.exists());
        assert!(!task_publication::has_journal(&first).await.unwrap());
        assert!(state_path(&stage).exists());
    } else {
        assert!(result.is_err());
        assert_eq!(row.status, TaskStatus::Cancelled);
        assert_eq!(fs::read(&stage).await.unwrap(), b"data");
        assert_eq!(fs::read(state_path(&stage)).await.unwrap(), state);
        assert!(task_publication::has_journal(&first).await.unwrap());
    }
    assert_eq!(harness.row(&second.id).await.file_name, "shared.bin");
    assert!(!target.exists());
}

async fn restart_after_publication(app: &AppHandle, action: &str) {
    let harness = Harness::new(app, None).await;
    let task = enqueue(&harness, "published.bin", 4).await;
    let stage = stage_path(&harness, &task).await;
    let target = harness.output.join(&task.file_name);
    fs::write(&stage, b"data").await.unwrap();
    record_task_publication(&task, &stage, &target, &CancellationToken::new())
        .await
        .unwrap();
    fs::rename(&stage, &target).await.unwrap();
    harness.manager.action(&task.id, action).await.unwrap();
    harness.check_output(&task.id, b"data").await;
    assert!(!task_publication::has_journal(&task).await.unwrap());
}

async fn bulk_resume(app: &AppHandle, limit: u8, low_memory: bool) {
    let harness = Harness::new(app, None).await;
    let manager = &harness.manager;
    let gate = manager.mtproto_transfer_gate.write().await;
    let mut settings = manager.settings().await;
    settings.concurrent_downloads = limit.into();
    settings.low_memory_mode = low_memory;
    manager.save_settings(settings).await.unwrap();
    let slots = if low_memory { 1 } else { limit as usize };
    let mut ids = Vec::new();
    for name in ["a.bin", "b.bin", "c.bin"] {
        ids.push(enqueue(&harness, name, 8).await.id);
    }
    manager.bulk_action(&ids, "pause").await.unwrap();
    manager.bulk_action(&ids, "resume").await.unwrap();
    assert!(manager.controls.lock().await.is_empty());
    let (a, b) = tokio::join!(manager.dispatch_once(), manager.dispatch_once());
    a.unwrap();
    b.unwrap();
    assert_eq!(manager.controls.lock().await.len(), slots);
    for (index, id) in ids.iter().enumerate() {
        let status = if index < slots {
            TaskStatus::Downloading
        } else {
            TaskStatus::Queued
        };
        assert_eq!(harness.row(id).await.status, status);
    }
    manager.action(&ids[0], "cancel").await.unwrap();
    manager.dispatch_once().await.unwrap();
    assert_eq!(harness.row(&ids[0]).await.status, TaskStatus::Cancelled);
    assert_eq!(
        harness.row(&ids[slots]).await.status,
        TaskStatus::Downloading
    );
    assert_eq!(manager.controls.lock().await.len(), slots);
    manager.bulk_action(&ids[1..], "pause").await.unwrap();
    assert!(manager.controls.lock().await.is_empty());
    drop(gate);
    manager.shutdown_bt().await.unwrap();
}

async fn restart_queue(app: &AppHandle) {
    let mut harness = Harness::new(app, None).await;
    let first = enqueue(&harness, "running.bin", 5).await;
    let queued = enqueue(&harness, "queued.bin", 5).await;
    let cancelled = enqueue(&harness, "cancelled.bin", 5).await;
    harness
        .manager
        .action(&cancelled.id, "cancel")
        .await
        .unwrap();
    let gate = harness.manager.mtproto_transfer_gate.write().await;
    harness.manager.dispatch_once().await.unwrap();
    harness.manager.shutdown_bt().await.unwrap();
    drop(gate);
    harness.reopen(app).await;
    let manager = &harness.manager;
    let _gate = manager.mtproto_transfer_gate.write().await;
    manager.dispatch_once().await.unwrap();
    assert_eq!(harness.row(&first.id).await.status, TaskStatus::Interrupted);
    assert_eq!(
        harness.row(&queued.id).await.status,
        TaskStatus::Downloading
    );
    assert_eq!(
        harness.row(&cancelled.id).await.status,
        TaskStatus::Cancelled
    );
    assert_eq!(manager.pause_tasks_for_metered_network().await.unwrap(), 1);
    harness.resume(&queued.id).await;
    assert!(manager.settings().await.user_resumed_after_metered);
    assert_eq!(
        harness.row(&queued.id).await.status,
        TaskStatus::Downloading
    );
    manager.shutdown_bt().await.unwrap();
}

async fn set_bt_active(manager: &SharedManager, active: bool) {
    if active {
        let mut control = worker_lifecycle::WorkerControl::new();
        Arc::get_mut(&mut control).unwrap().kind = TaskKind::Bt;
        manager.controls.lock().await.insert("bt".into(), control);
    } else {
        manager.controls.lock().await.remove("bt").unwrap().finish();
    }
    manager.rebalance_bandwidth().await.unwrap();
}

fn assert_shared(manager: &SharedManager, total: u64) {
    assert_eq!(manager.bandwidth_scheduler.current_limit(), total / 2);
    assert_eq!(manager.bt.current_download_budget(), total / 2);
}

async fn wait_for_bt_budget(manager: &SharedManager, expected: u64) {
    // The worker releases its registration just before the budget is restored.
    tokio::time::timeout(Duration::from_secs(2), async {
        while manager.bt.current_download_budget() != expected {
            tokio::task::yield_now().await;
        }
    })
    .await
    .expect("BT must regain the released bandwidth");
}

async fn mixed_budget(app: &AppHandle) {
    let harness = Harness::new(app, None).await;
    let manager = &harness.manager;
    let gate = manager.mtproto_transfer_gate.write().await;
    let mut settings = manager.settings().await;
    settings.speed_limit_kbps = 1024;
    manager.save_settings(settings.clone()).await.unwrap();
    set_bt_active(manager, true).await;
    let task = enqueue(&harness, "limited.bin", 4).await;
    manager.dispatch_once().await.unwrap();
    assert_eq!(manager.controls.lock().await.len(), 1);
    assert_eq!(harness.row(&task.id).await.status, TaskStatus::Queued);
    settings.concurrent_downloads = 2;
    manager.save_settings(settings.clone()).await.unwrap();
    manager.dispatch_once().await.unwrap();
    manager
        .rebalance_bandwidth_if_limit_changed()
        .await
        .unwrap();
    assert_shared(manager, 1024 * 1024);
    settings.speed_limit_kbps = 128;
    manager.save_settings(settings).await.unwrap();
    assert_shared(manager, 128 * 1024);
    harness.pause(&task.id).await;
    assert_eq!(manager.bt.current_download_budget(), 128 * 1024);
    set_bt_active(manager, false).await;
    harness.resume(&task.id).await;
    assert_eq!(manager.bandwidth_scheduler.current_limit(), 128 * 1024);
    set_bt_active(manager, true).await;
    assert_shared(manager, 128 * 1024);
    drop(gate);
    // No session in this temporary database. Failure must return the slot.
    let failed = harness.wait(&task.id, TaskStatus::Failed).await;
    assert!(failed.error.unwrap().contains("登录"));
    wait_for_bt_budget(manager, 128 * 1024).await;
    let stage = stage_path(&harness, &task).await;
    let target = harness.output.join(&task.file_name);
    fs::write(&stage, b"data").await.unwrap();
    record_task_publication(&task, &stage, &target, &CancellationToken::new())
        .await
        .unwrap();
    fs::rename(&stage, &target).await.unwrap();
    harness.resume(&task.id).await;
    harness.check_output(&task.id, b"data").await;
    wait_for_bt_budget(manager, 128 * 1024).await;
    set_bt_active(manager, false).await;
    manager.shutdown_bt().await.unwrap();
}
