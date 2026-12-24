use super::super::*;
use super::{
    fixture::{Fixture, Mode},
    harness::Harness,
    support::await_started,
};

pub(super) async fn run(app: &AppHandle) {
    Box::pin(first_stream_response_must_match_probe(app)).await;
    Box::pin(unverified_full_stream_is_fetched_again_after_restart(app)).await;
    Box::pin(recovery_reuses_the_full_probe_when_range_is_ignored(app)).await;
    late_extra_response(app).await;
    full_pending_checkpoint_is_not_a_completed_window(app).await;
    unvalidated_resume(app).await;
    for (validator, change) in [(true, false), (false, false), (true, true)] {
        reconnect_in_same_attempt(app, validator, change).await;
    }
    for (connections, zero_database_progress) in [(4, false), (1, false), (4, true)] {
        legacy_missing_validator_with_fresh_probe(app, connections, zero_database_progress).await;
    }
}

async fn first_stream_response_must_match_probe(app: &AppHandle) {
    eprintln!("native manager: reject a same-size full response with a different ETag");
    let fixture = Fixture::with_length(Mode::StreamValidatorDrift, 1024 * 1024 + 137).await;
    let harness = Harness::new(app, None).await;
    let mut task = harness.queued_task(&fixture, 1).await;
    task.expected_checksum = None;
    harness.manager.store.upsert_task(&task).await.unwrap();
    harness.manager.dispatch_once().await.unwrap();

    let row = terminal(&harness, &task.id).await;
    assert_eq!(row.status, TaskStatus::RemoteChanged, "{:?}", row.error);
    assert_eq!(row.downloaded_bytes, 0);
    assert!(!task_temp_path(&task.destination, &task.id, &task.file_name).exists());
    assert!(!harness.output.join(&task.file_name).exists());
    harness.manager.shutdown_bt().await.unwrap();
}

async fn unverified_full_stream_is_fetched_again_after_restart(app: &AppHandle) {
    eprintln!("native manager: reject and re-fetch a full stream whose last chunk exceeds its probe size");
    let fixture = Fixture::with_length(Mode::LateExtra, 1024 * 1024 + 137).await;
    let mut harness = Harness::new(app, None).await;
    let task = harness.task(&fixture, 1).await;
    let temp = task_temp_path(&task.destination, &task.id, &task.file_name);
    let advertised = fixture.expected();
    let failed = terminal(&harness, &task.id).await;
    assert_eq!(failed.status, TaskStatus::Failed, "{:?}", failed.error);
    assert!(failed.error.as_deref().unwrap_or("").contains("超出声明范围"));
    assert_eq!(fs::read(&temp).await.unwrap(), advertised);
    assert!(!harness.output.join(&task.file_name).exists());

    harness.reopen(app).await;
    assert_eq!(fs::read(&temp).await.unwrap(), advertised);
    harness.resume(&task.id).await;
    assert_eq!(terminal(&harness, &task.id).await.status, TaskStatus::Failed);
    assert!(!harness.output.join(&task.file_name).exists());
    let hash = hex::encode(Sha256::digest(&advertised));
    assert!(harness.fingerprints(&task).await.iter().any(|(name, length, digest)| {
        name.starts_with("http-stream.rejected-") && *length == advertised.len() as u64 && digest == &hash
    }));
    let full_requests = fixture.state.requests.lock().unwrap().iter()
        .filter(|request| !request.probe && request.start == 0 && request.status == 200)
        .count();
    assert_eq!(full_requests, 2, "each attempt must validate a full response");
    harness.manager.shutdown_bt().await.unwrap();
}

async fn recovery_reuses_the_full_probe_when_range_is_ignored(app: &AppHandle) {
    eprintln!("native manager: reuse the clean full probe after quarantining a pending stream");
    let fixture = Fixture::with_length(Mode::Ignore, 1024 * 1024 + 137).await;
    let mut harness = Harness::new(app, None).await;
    let mut task = harness.queued_task(&fixture, 1).await;
    let source = fixture.expected();
    let total = source.len() as u64;
    let temp = temp_layout::ensure_owned(&task, &harness.manager.store).await.unwrap();
    http_stream_checkpoint::begin(&task).await.unwrap();
    fs::write(&temp, &source).await.unwrap();
    task.status = TaskStatus::Downloading;
    task.total_bytes = total;
    task.downloaded_bytes = total;
    task.etag = Some("\"ABC\"".into());
    harness.manager.store.upsert_task(&task).await.unwrap();

    harness.reopen(app).await;
    harness.resume(&task.id).await;
    harness.check_output(&task.id, &source).await;
    assert_eq!(fixture.state.hits.load(Ordering::Acquire), 1);
    harness.manager.shutdown_bt().await.unwrap();
}

async fn reconnect_in_same_attempt(app: &AppHandle, validator: bool, change: bool) {
    eprintln!("native manager: reconnect interrupted Range, validator={validator} change={change}");
    let fixture = Fixture::new(Mode::InterruptedRange { validator, change }).await;
    let harness = Harness::new(app, None).await;
    let mut task = harness.queued_task(&fixture, 4).await;
    let mut policy = harness.manager.settings().await.default_retry_policy;
    policy.max_retries = 1;
    policy.initial_backoff_ms = 20;
    task.retry_policy_override = Some(policy);
    harness.manager.store.upsert_task(&task).await.unwrap();
    harness.manager.dispatch_once().await.unwrap();

    if validator && !change {
        let row = harness.check_output(&task.id, &fixture.expected()).await;
        assert_eq!(row.retry_count, 0, "recovery must occur within the same attempt");
    } else {
        let row = terminal(&harness, &task.id).await;
        assert_eq!(row.status, TaskStatus::RemoteChanged, "{:?}", row.error);
        assert!(!harness.output.join(&task.file_name).exists());
        let temporary = task_temp_path(&task.destination, &task.id, &task.file_name);
        let bytes = fs::read(window_part_path(&temporary, 0, 0)).await.unwrap();
        assert!(!bytes.is_empty());
        assert_eq!(bytes, fixture.state.data[..bytes.len()]);
    }
    let (_, _, end) = planned_segment_ranges(&task, super::fixture::LENGTH as u64, 4)[0];
    let requests = fixture
        .state
        .requests
        .lock()
        .unwrap()
        .iter()
        .filter(|request| !request.probe && request.start <= end)
        .cloned()
        .collect::<Vec<_>>();
    assert_eq!(requests[0].start, 0);
    assert_eq!(requests[0].if_range, None);
    if validator {
        assert_eq!(requests.len(), 2, "{requests:?}");
        assert_eq!(requests[1].start, 256 * 1024);
        assert_eq!(requests[1].end, requests[0].end);
        assert_eq!(requests[1].if_range.as_deref(), Some("\"ABC\""));
    } else {
        assert_eq!(requests.len(), 1, "must not append an unverifiable response: {requests:?}");
    }
    harness.manager.shutdown_bt().await.unwrap();
}

async fn terminal(harness: &Harness, id: &str) -> DownloadTask {
    tokio::time::timeout(Duration::from_secs(6), async {
        loop {
            let task = harness.row(id).await;
            if matches!(
                task.status,
                TaskStatus::Completed | TaskStatus::Failed | TaskStatus::RemoteChanged
            ) && !harness.manager.controls.lock().await.contains_key(id)
            {
                return task;
            }
            tokio::time::sleep(Duration::from_millis(10)).await;
        }
    })
    .await
    .expect("protocol failure must terminate within a bounded deadline")
}

async fn late_extra_response(app: &AppHandle) {
    eprintln!("native manager: reject a chunk arriving after the complete declared Range");
    let fixture = Fixture::new(Mode::LateExtra).await;
    let mut harness = Harness::new(app, None).await;
    let task = harness.task(&fixture, 4).await;
    let failed = terminal(&harness, &task.id).await;
    assert_eq!(
        failed.status,
        TaskStatus::Failed,
        "a valid prefix followed by extra chunked bytes is an invalid Range response"
    );
    assert!(!harness.output.join(&task.file_name).exists());
    let old = harness.fingerprints(&task).await;
    assert!(
        old.iter()
            .any(|(name, size, _)| name.contains(".rejected-") && *size > 0),
        "invalid full window must be retained outside the planned namespace"
    );
    let requests = fixture.state.hits.load(Ordering::Acquire);
    harness.reopen(app).await;
    harness.resume(&task.id).await;
    assert_eq!(
        terminal(&harness, &task.id).await.status,
        TaskStatus::Failed
    );
    assert!(
        fixture.state.hits.load(Ordering::Acquire) > requests,
        "restart must fetch again instead of accepting full rejected window bytes"
    );
    let after = harness.fingerprints(&task).await;
    for entry in old
        .iter()
        .filter(|(name, _, _)| name.contains(".rejected-"))
    {
        assert!(
            after.contains(entry),
            "rejected evidence must survive a retry and restart"
        );
    }
    assert!(!harness.output.join(&task.file_name).exists());
    harness.manager.shutdown_bt().await.unwrap();
}

async fn unvalidated_resume(app: &AppHandle) {
    eprintln!("native manager: missing validators cannot authorize partial shard reuse");
    let fixture = Fixture::new(Mode::NoValidatorBody).await;
    let harness = Harness::new(app, None).await;
    let task = harness.task(&fixture, 4).await;
    await_started(&fixture, 0).await;
    tokio::time::timeout(Duration::from_secs(6), async {
        while !startup_recovery::has_existing_bytes(&task, &harness.manager.store)
            .await
            .expect("inspect persisted download bytes")
        {
            tokio::time::sleep(Duration::from_millis(10)).await;
        }
    })
    .await
    .expect("the client must write a real shard before pause");
    harness.pause(&task.id).await;
    let before = harness.fingerprints(&task).await;
    fixture.state.version.store(2, Ordering::Release);
    fixture.resume();
    harness.resume(&task.id).await;
    let resumed = terminal(&harness, &task.id).await;
    assert_eq!(
        resumed.status,
        TaskStatus::RemoteChanged,
        "resuming real shards without validators should preserve them: {:?}",
        resumed.error,
    );
    assert_eq!(
        harness.fingerprints(&task).await,
        before,
        "ambiguous remote identity must preserve every old byte"
    );
    assert!(!harness.output.join(&task.file_name).exists());
    harness.manager.shutdown_bt().await.unwrap();
}

async fn legacy_missing_validator_with_fresh_probe(
    app: &AppHandle,
    connections: u8,
    zero_progress: bool,
) {
    eprintln!("native manager: reject legacy missing identity with {connections} connection(s), DB progress cleared={zero_progress}");
    let fixture = Fixture::new(Mode::SilentBody).await;
    let harness = Harness::new(app, None).await;
    let task = harness.task(&fixture, connections).await;
    await_started(&fixture, 0).await;
    harness.pause(&task.id).await;
    let before = harness.fingerprints(&task).await;
    assert!(before.iter().any(|(_, bytes, _)| *bytes > 0));
    let mut legacy = harness.row(&task.id).await;
    legacy.etag = None;
    legacy.last_modified = None;
    if zero_progress {
        legacy.downloaded_bytes = 0;
        for segment in &mut legacy.segments {
            segment.downloaded_bytes = 0;
            segment.status = "pending".into();
        }
    }
    harness.manager.store.upsert_task(&legacy).await.unwrap();
    fixture.resume();
    harness.resume(&task.id).await;
    let row = terminal(&harness, &task.id).await;
    assert_eq!(row.status,TaskStatus::RemoteChanged,"a fresh probe validator cannot identify bytes downloaded before that validator was recorded");
    assert_eq!(harness.fingerprints(&task).await, before);
    assert!(!harness.output.join(&task.file_name).exists());
    harness.manager.shutdown_bt().await.unwrap();
}

async fn full_pending_checkpoint_is_not_a_completed_window(app: &AppHandle) {
    eprintln!("native manager: a full pending-validation crash checkpoint must be fetched again");
    let fixture = Fixture::new(Mode::Good).await;
    let mut harness = Harness::new(app, None).await;
    let mut task = harness.queued_task(&fixture, 4).await;
    let total = super::fixture::LENGTH as u64;
    let ranges = planned_segment_ranges(&task, total, 4);
    let (index, start, end) = ranges[0];
    let expected = end - start + 1;
    let temporary = temp_layout::ensure(&task).await.unwrap();
    let part = window_part_path(&temporary, index, start);
    let source = fixture.expected();
    fs::write(&part, &source[start as usize..=end as usize])
        .await
        .unwrap();
    let marker = PathBuf::from(format!("{}.pending-validation", part.display()));
    fs::write(&marker,serde_json::to_vec(&serde_json::json!({"version":1,"task_id":task.id,"segment":index,"start":start,"end":end})).unwrap()).await.unwrap();
    task.status = TaskStatus::Downloading;
    task.total_bytes = total;
    task.downloaded_bytes = expected;
    task.etag = Some("\"ABC\"".into());
    task.last_modified = Some("Wed, 21 Oct 2015 07:28:00 GMT".into());
    task.segments = ranges
        .iter()
        .map(|&(index, start, end)| DownloadSegment {
            index,
            start_byte: start,
            end_byte: end,
            downloaded_bytes: if index == 0 { expected } else { 0 },
            status: "downloading".into(),
        })
        .collect();
    harness.manager.store.upsert_task(&task).await.unwrap();
    harness.reopen(app).await;
    assert_eq!(fs::metadata(&part).await.unwrap().len(), expected);
    assert!(
        marker.exists(),
        "startup must retain the incomplete response checkpoint"
    );
    harness.resume(&task.id).await;
    harness.check_output(&task.id, &source).await;
    assert!(
        fixture
            .state
            .requests
            .lock()
            .unwrap()
            .iter()
            .any(|request| !request.probe && request.start == start && request.end == end),
        "a full file with pending EOF validation cannot be reused solely by its length"
    );
    harness.manager.shutdown_bt().await.unwrap();
}
