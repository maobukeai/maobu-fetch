use super::{refresh_selected_file, resolve_quark_file_with_refresh, QuarkRefreshOptions};
use crate::cloud_request::{share_with_account, CloudRequestContext};
use axum::{extract::State, http::{HeaderMap, StatusCode}, Json, Router};
use serde_json::{json, Value};
use std::sync::{Arc, Mutex};
use tokio_util::sync::CancellationToken;

const CREDENTIAL: &str = "# Netscape HTTP Cookie File\n.quark.cn\tTRUE\t/\tTRUE\t0\tsid\tsynthetic";

#[derive(Clone, Default)]
struct Fixture {
    exact_result: bool,
    http_auth_challenge: bool,
    writes: Arc<Mutex<Vec<Value>>>,
    downloads: Arc<Mutex<Vec<(bool, Value)>>>,
}

#[tokio::test]
async fn guest_precedes_account_and_transfer_requires_consent_and_exact_task_result() {
    for (allow_save, exact_result, http_auth_challenge) in [
        (false, true, true), (true, false, false), (true, true, true),
    ] {
        let fixture = Fixture {
            exact_result,
            http_auth_challenge,
            ..Fixture::default()
        };
        let api = Router::new()
            .route(
                "/drive-pc.quark.cn/1/clouddrive/file/download",
                axum::routing::post(download),
            )
            .route(
                "/drive.quark.cn/1/clouddrive/share/sharepage/save",
                axum::routing::post(save),
            )
            .route(
                "/drive.quark.cn/1/clouddrive/task",
                axum::routing::get(task),
            )
            .with_state(fixture.clone());
        let socket = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
        let endpoint = format!("http://{}", socket.local_addr().unwrap());
        let server = tokio::spawn(async move { axum::serve(socket, api).await.unwrap() });
        let client = reqwest::Client::builder()
            .redirect(reqwest::redirect::Policy::none())
            .no_proxy()
            .build()
            .unwrap();
        let network = CloudRequestContext::new(client.clone(), client, CancellationToken::new())
            .with_test_endpoint(&endpoint);
        let network = &network;
        let result = share_with_account(
            || async { Some(CREDENTIAL.into()) },
            |cookie| async move {
                resolve_quark_file_with_refresh(
                    "share",
                    "selected",
                    Some("file-token"),
                    Some("share-token"),
                    cookie.as_deref(),
                    allow_save,
                    Some(QuarkRefreshOptions { pass_code: Some("fixture-pass"), expected_size: Some(2048) }),
                    network,
                )
                .await
            },
        )
        .await;
        let writes = fixture.writes.lock().unwrap().clone();
        let downloads = fixture.downloads.lock().unwrap().clone();
        assert_eq!(
            downloads[0],
            (
                false,
                json!({"fids":["selected"],"pwd_id":"share","stoken":"share-token"})
            )
        );
        assert_eq!(downloads[1], (true, downloads[0].1.clone()));
        assert_eq!(writes.len(), usize::from(allow_save));
        if allow_save {
            assert_eq!(writes[0]["fid_list"], json!(["selected"]));
            assert_eq!(writes[0]["fid_token_list"], json!(["file-token"]));
        }
        if allow_save && exact_result {
            assert_eq!(downloads.len(), 3);
            assert_eq!(downloads[2], (true, json!({"fids":["saved-selected"]})));
            let resolved = result.unwrap();
            assert_eq!(resolved.url, "https://download.example.invalid/selection");
            assert!(!resolved.headers.contains_key("Cookie"));
            let meta = resolved.cloud_refresh.unwrap();
            assert_eq!(meta.file_id, "selected");
            let details = meta.quark.as_ref().unwrap();
            assert_eq!(details.saved_file_id.as_deref(), Some("saved-selected"));
            assert_eq!(details.expected_size, Some(2048));
            assert!(details.used_account);
            assert!(!serde_json::to_string(&meta).unwrap().contains("fixture-pass"));

            let missing_account = refresh_selected_file(&meta, None, network).await.unwrap_err();
            assert!(missing_account.contains("更新夸克凭证"));
            let refreshed = refresh_selected_file(&meta, Some(CREDENTIAL), network).await.unwrap();
            assert_eq!(refreshed.url, resolved.url);
            assert!(!refreshed.headers.contains_key("Cookie"));
            assert_eq!(fixture.writes.lock().unwrap().len(), 1);
            assert_eq!(fixture.downloads.lock().unwrap()[3], downloads[2]);
        } else {
            assert_eq!(downloads.len(), 2);
            let error = result.unwrap_err();
            assert!(error.contains(if allow_save {
                "唯一文件编号"
            } else {
                "可勾选"
            }));
        }
        server.abort();
    }
}

async fn download(
    State(state): State<Fixture>,
    headers: HeaderMap,
    Json(body): Json<Value>,
) -> (StatusCode, Json<Value>) {
    let authenticated = headers.contains_key("cookie");
    let http_challenge = !authenticated && state.http_auth_challenge;
    let reply = if !authenticated {
        json!({"code":if http_challenge { 31001 } else { 401 }})
    } else if body["fids"] == json!(["saved-selected"]) {
        json!({"code":0,"data":[{"fid":"wrong","download_url":"https://download.example.invalid/wrong"},
            {"fid":"saved-selected","download_url":"https://download.example.invalid/selection"}]})
    } else {
        json!({"code":23018})
    };
    state.downloads.lock().unwrap().push((authenticated, body));
    (if http_challenge { StatusCode::UNAUTHORIZED } else { StatusCode::OK }, Json(reply))
}

async fn save(
    State(state): State<Fixture>,
    headers: HeaderMap,
    Json(body): Json<Value>,
) -> Json<Value> {
    assert_eq!(headers.get("cookie").unwrap(), "sid=synthetic");
    state.writes.lock().unwrap().push(body);
    Json(json!({"code":0,"data":{"task_id":"save-1"}}))
}

async fn task(State(state): State<Fixture>) -> Json<Value> {
    let selected = if state.exact_result {
        json!({"save_as_top_fids":["saved-selected"]})
    } else {
        json!({"list":[{"fid":"unrelated-recent-file"}]})
    };
    Json(json!({"code":0,"data":{"status":2,"save_as":selected}}))
}
