use super::super::*;
use super::{
    fixture::{Fixture, Mode, RequestedRange, ThrottlePhase},
    harness::Harness,
};

pub(super) async fn run(app: &AppHandle) {
    for phase in [
        ThrottlePhase::Probe,
        ThrottlePhase::Stream,
        ThrottlePhase::Range,
    ] {
        resumes_after_cooldown(app, phase).await;
    }
    fails_without_waiting_hours(app).await;
    cooldown_can_be_paused_or_timed_out(app).await;
    recovered_transport_respects_server_backpressure(app).await;
}

async fn queued_with_retry(harness: &Harness, fixture: &Fixture, count: u8) -> DownloadTask {
    let mut task = harness.queued_task(fixture, count).await;
    let mut policy = harness.manager.settings().await.default_retry_policy;
    policy.max_retries = 1;
    policy.initial_backoff_ms = 20;
    task.retry_policy_override = Some(policy);
    harness.manager.store.upsert_task(&task).await.unwrap();
    harness.manager.dispatch_once().await.unwrap();
    task
}

async fn resumes_after_cooldown(app: &AppHandle, phase: ThrottlePhase) {
    let range = matches!(phase, ThrottlePhase::Range);
    // Two windows per logical shard so a healthy peer can have new work while the first
    // shard is waiting. Requests already in flight when the server throttles may finish.
    let fixture = if range {
        Fixture::with_length(Mode::Backpressure(phase, "1"), 36 * 1024 * 1024).await
    } else {
        Fixture::new(Mode::Backpressure(phase, "1")).await
    };
    let harness = Harness::new(app, None).await;
    let task = queued_with_retry(&harness, &fixture, if range { 2 } else { 1 }).await;
    harness.check_output(&task.id, &fixture.expected()).await;
    {
        let requests = fixture.state.requests.lock().unwrap();
        let (at, initial) = requests
            .iter()
            .enumerate()
            .find(|(_, req)| matches!(req.status, 429 | 503))
            .expect("fixture must throttle exactly one request");
        let shard_starts: Vec<_> =
            planned_segment_ranges(&task, fixture.state.data.len() as u64, 2)
                .into_iter()
                .map(|(_, start, _)| start)
                .collect();
        let retries: Vec<_> = requests[at + 1..]
            .iter()
            .filter(|req| {
                !range || req.start == initial.start || !shard_starts.contains(&req.start)
            })
            .collect();
        assert!(!retries.is_empty());
        assert!(
            retries.iter().all(|req| req.at.duration_since(initial.at) >= Duration::from_secs(1)),
            "Retry-After must gate new data requests, including from the healthy shard: {requests:?}"
        );
        if range {
            assert_full_coverage(&requests, fixture.state.data.len() as u64);
        }
    }
    harness.manager.shutdown_bt().await.unwrap();
}

fn assert_full_coverage(requests: &[RequestedRange], total: u64) {
    let mut served: Vec<_> = requests
        .iter()
        .filter(|req| req.status == 206 && !req.probe)
        .map(|req| (req.start, req.end))
        .collect();
    assert!(served.len() > 2, "exercise multiple windows per shard");
    served.sort_unstable();
    let mut next = 0;
    for (start, end) in served {
        assert_eq!(start, next, "download ranges must cover every byte once");
        next = end + 1;
    }
    assert_eq!(next, total);
}

async fn fails_without_waiting_hours(app: &AppHandle) {
    let fixture = Fixture::new(Mode::Backpressure(ThrottlePhase::Probe, "86400")).await;
    let harness = Harness::new(app, None).await;
    let task = queued_with_retry(&harness, &fixture, 1).await;
    let row = harness.wait(&task.id, TaskStatus::Failed).await;
    let error = row.error.as_deref().unwrap();
    assert!(
        error.contains("86400") && error.contains("超过自动等待上限"),
        "{error}"
    );
    assert_eq!(fixture.state.hits.load(Ordering::Acquire), 1);
    assert_eq!(row.active_connections, 0);
    assert!(!harness.output.join(row.file_name).exists());
    harness.manager.shutdown_bt().await.unwrap();
}

async fn cooldown_can_be_paused_or_timed_out(app: &AppHandle) {
    for timeout in [None, Some(2)] {
        let fixture = Fixture::new(Mode::Backpressure(ThrottlePhase::Probe, "30")).await;
        let harness = Harness::new(app, timeout).await;
        let task = queued_with_retry(&harness, &fixture, 1).await;
        if timeout.is_some() {
            let row = harness.wait(&task.id, TaskStatus::Failed).await;
            assert!(row
                .error
                .as_deref()
                .is_some_and(|error| error.contains("任务总超时")));
        } else {
            tokio::time::timeout(Duration::from_secs(3), async {
                while harness.row(&task.id).await.retry_count == 0 {
                    tokio::time::sleep(Duration::from_millis(15)).await;
                }
            })
            .await
            .expect("worker must enter the cooldown");
            harness.pause(&task.id).await;
        }
        assert_eq!(fixture.state.hits.load(Ordering::Acquire), 1);
        assert!(!harness.output.join(task.file_name).exists());
        harness.manager.shutdown_bt().await.unwrap();
    }
}

async fn recovered_transport_respects_server_backpressure(app: &AppHandle) {
    let fixture = Fixture::new(Mode::NetworkThenBusy).await;
    let harness = Harness::new(app, Some(12)).await;
    let task = harness.task(&fixture, 1).await;
    harness.check_output(&task.id, &fixture.expected()).await;
    let at = fixture
        .state
        .backpressure_at
        .lock()
        .unwrap()
        .expect("HEAD returned a server status");
    assert!(
        fixture
            .state
            .requests
            .lock()
            .unwrap()
            .iter()
            .all(|req| req.at.duration_since(at) >= Duration::from_secs(1)),
        "a network recovery probe must observe Retry-After before allowing more GETs"
    );
    harness.manager.shutdown_bt().await.unwrap();
}
