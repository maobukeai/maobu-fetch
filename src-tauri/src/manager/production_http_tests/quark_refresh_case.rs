use super::super::*;
use super::{
    fixture::{Fixture, FixtureState, Mode, LENGTH},
    harness::Harness,
    support::await_started,
};
use axum::{extract::State, http::HeaderMap, routing::post, Json, Router};
use serde_json::{json, Value};

const SHARE_ID: &str = "fixture-share";
const FILE_ID: &str = "fixture-file";
const PASS_CODE: &str = "fixture-code";

pub(super) fn mock_metadata_routes(router: Router<Arc<FixtureState>>) -> Router<Arc<FixtureState>> {
    router
        .route(
            "/drive.quark.cn/1/clouddrive/share/sharepage/token",
            post(issue_token),
        )
        .route(
            "/drive-pc.quark.cn/1/clouddrive/file/download",
            post(issue_link),
        )
}

async fn issue_token(headers: HeaderMap, Json(request): Json<Value>) -> Json<Value> {
    assert!(
        !headers.contains_key("cookie"),
        "the guest request must stay anonymous"
    );
    assert_eq!(request["pwd_id"], SHARE_ID);
    assert_eq!(request["passcode"], PASS_CODE);
    Json(json!({"code":0,"data":{"stoken":"fixture-token"}}))
}

async fn issue_link(
    State(state): State<Arc<FixtureState>>,
    headers: HeaderMap,
    Json(request): Json<Value>,
) -> Json<Value> {
    assert!(
        !headers.contains_key("cookie"),
        "the guest request must stay anonymous"
    );
    assert_eq!(request["pwd_id"], SHARE_ID);
    assert_eq!(request["fids"], json!([FILE_ID]));
    assert_eq!(request["stoken"], "fixture-token");
    state.link_requests.fetch_add(1, Ordering::AcqRel);
    let path = if state.link_expired.load(Ordering::Acquire) {
        "new"
    } else {
        "old"
    };
    Json(
        json!({"code":0,"data":[{"fid":FILE_ID,"download_url":format!("https://cdn.quark.invalid/{path}")}]}),
    )
}

pub(super) async fn run(app: &AppHandle) {
    recover_expired_link(app, false).await;
    recover_expired_link(app, true).await;
    unknown_probe_total_uses_one_stream(app).await;
}

async fn recover_expired_link(app: &AppHandle, changed: bool) {
    let fixture = Fixture::new(Mode::QuarkRefresh).await;
    let mut harness = Harness::new(app, None).await;
    harness
        .manager
        .store
        .media_credential_upsert(crate::models::MediaCredential {
            domain: "pan.quark.cn".into(),
            cookie:
                "# Netscape HTTP Cookie File\n.quark.cn\tTRUE\t/\tTRUE\t0\tfixture\taccount-only"
                    .into(),
            ..Default::default()
        })
        .await
        .unwrap();
    let network = cloud_request_context(
        &harness.manager.settings().await,
        None,
        CancellationToken::new(),
    )
    .unwrap()
    .with_test_endpoint(&fixture.origin);
    let direct = crate::quark::resolve_quark_file_with_refresh(
        SHARE_ID,
        FILE_ID,
        None,
        None,
        None,
        false,
        Some(crate::quark::QuarkRefreshOptions {
            pass_code: Some(PASS_CODE),
            expected_size: Some(LENGTH as u64),
        }),
        &network,
    )
    .await
    .unwrap();
    let mut task = harness.queued_task(&fixture, 4).await;
    task.url = network.endpoint(&direct.url);
    task.headers = direct.headers;
    task.cloud_refresh = direct.cloud_refresh;
    task.source = "quark".into();
    let provenance = serde_json::to_string(&task.cloud_refresh).unwrap();
    assert!(!provenance.contains(PASS_CODE) && !provenance.contains("fixture-token"));
    harness.manager.store.upsert_task(&task).await.unwrap();
    harness.manager.dispatch_once().await.unwrap();
    await_started(&fixture, 0).await;
    harness.pause(&task.id).await;
    let paused = harness.row(&task.id).await;
    let persisted: Vec<_> = paused
        .segments
        .iter()
        .filter(|segment| segment.downloaded_bytes > 0)
        .map(|segment| {
            (
                segment.start_byte,
                segment.start_byte + segment.downloaded_bytes - 1,
            )
        })
        .collect();
    assert!(!persisted.is_empty());
    let original_parts = harness.fingerprints(&task).await;
    let old_requests = fixture.state.requests.lock().unwrap().len();

    harness.reopen(app).await;
    assert_eq!(
        harness.row(&task.id).await.cloud_refresh,
        task.cloud_refresh
    );
    *harness.manager.quark_refresh_fixture.write().await = Some(fixture.origin.clone());
    if changed {
        fixture.state.version.store(2, Ordering::Release);
    }
    fixture.state.link_expired.store(true, Ordering::Release);
    harness.resume(&task.id).await;

    if changed {
        harness.wait(&task.id, TaskStatus::RemoteChanged).await;
        assert_eq!(harness.fingerprints(&task).await, original_parts);
        assert!(!harness.output.join(&task.file_name).exists());
    } else {
        harness.check_output(&task.id, &fixture.expected()).await;
        check_ranges(&fixture, old_requests, persisted);
    }
    assert_eq!(
        fixture.state.link_requests.load(Ordering::Acquire),
        2,
        "one initial link and one replacement"
    );
    harness.manager.shutdown_bt().await.unwrap();
}

fn check_ranges(fixture: &Fixture, old_requests: usize, mut persisted: Vec<(u64, u64)>) {
    let requests = fixture.state.requests.lock().unwrap();
    let resumed = requests[old_requests..]
        .iter()
        .filter(|range| !range.probe)
        .collect::<Vec<_>>();
    assert!(resumed
        .iter()
        .any(|range| persisted.iter().any(|&(_, end)| range.start == end + 1)));
    assert!(resumed.iter().all(|range| range.status == 206));
    persisted.extend(resumed.iter().map(|range| (range.start, range.end)));
    persisted.sort_unstable();
    let mut next = 0;
    for (start, end) in persisted {
        assert_eq!(
            start, next,
            "persisted and newly requested bytes must not overlap or leave gaps"
        );
        next = end + 1;
    }
    assert_eq!(next, LENGTH as u64);
}

async fn unknown_probe_total_uses_one_stream(app: &AppHandle) {
    let fixture = Fixture::new(Mode::UnknownProbeTotal).await;
    let harness = Harness::new(app, None).await;
    let mut task = harness.queued_task(&fixture, 4).await;
    task.source = "quark".into();
    task.cloud_refresh = Some(crate::models::CloudRefreshMeta {
        platform: "quark".into(),
        share_id: SHARE_ID.into(),
        file_id: FILE_ID.into(),
        quark: Some(crate::models::QuarkRefreshMeta {
            expected_size: Some(LENGTH as u64),
            ..Default::default()
        }),
        ..Default::default()
    });
    harness.manager.store.upsert_task(&task).await.unwrap();
    harness.manager.dispatch_once().await.unwrap();
    let completed = harness.check_output(&task.id, &fixture.expected()).await;
    assert_eq!(completed.accepts_ranges, Some(false));
    assert_eq!(completed.connection_count, 1);
    {
        let requests = fixture.state.requests.lock().unwrap();
        assert_eq!(requests.len(), 2);
        assert!(requests[0].probe);
        assert_eq!(
            requests[1].status, 200,
            "download via a single full response"
        );
    }
    harness.manager.shutdown_bt().await.unwrap();
}
