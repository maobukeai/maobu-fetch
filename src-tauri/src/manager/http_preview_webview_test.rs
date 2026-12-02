//! Opt-in decoder fixture for a genuine fast-start MP4 with part of its media data withheld.
use super::{fs, AsyncReadExt, RangeWindow, Registry};
use crate::{
    http_preview_player::{empty, respond, PlayerPreview},
    manager::{tests::test_task, CollisionPolicy, WindowStatus},
};
use futures_util::FutureExt;
use serde_json::Value;
use std::{
    borrow::Cow,
    future::Future,
    iter,
    panic::AssertUnwindSafe,
    path::{Path, PathBuf},
    sync::{mpsc, Arc, Mutex},
    time::Duration,
};
use tauri::{
    http::StatusCode,
    utils::assets::{AssetKey, AssetsIter, CspHash},
    AppHandle, Assets, Manager, RunEvent, WebviewUrl, WebviewWindow, WebviewWindowBuilder, Wry,
};
use tokio_util::sync::CancellationToken;

const PAGE: &str = "preview-fixture.html";
const PAGE_HTML: &[u8] = include_bytes!("http_preview_webview_test.html");
const MIN_SAMPLE_SIZE: u64 = 4 * 1024 * 1024;
const WINDOW_LIMIT: u64 = 2 * 1024 * 1024;
type ResponseTrace = Arc<Mutex<Vec<(u16, usize)>>>;

struct FixtureAssets;

impl Assets<Wry> for FixtureAssets {
    fn get(&self, key: &AssetKey) -> Option<Cow<'_, [u8]>> {
        (key.as_ref().trim_start_matches('/') == PAGE).then_some(Cow::Borrowed(PAGE_HTML))
    }

    fn iter(&self) -> Box<AssetsIter<'_>> {
        Box::new(iter::once((Cow::Borrowed(PAGE), Cow::Borrowed(PAGE_HTML))))
    }

    fn csp_hashes(&self, _html_path: &AssetKey) -> Box<dyn Iterator<Item = CspHash<'_>> + '_> {
        Box::new(iter::empty())
    }
}

#[test]
#[ignore = "opt-in fast-start MP4 via MAOBU_TEST_HTTP_PREVIEW_MP4 and installed WebView2"]
fn windows_webview_decoder_reads_committed_window_before_tail_arrives() {
    let path = std::env::var_os("MAOBU_TEST_HTTP_PREVIEW_MP4")
        .map(PathBuf::from)
        .expect("MAOBU_TEST_HTTP_PREVIEW_MP4 must point to a local fast-start H.264 MP4 of at least 4 MiB");
    assert!(path.is_absolute(), "MP4 fixture path must be absolute");
    assert!(
        std::env::var_os("WEBVIEW2_USER_DATA_FOLDER").is_none(),
        "unset WEBVIEW2_USER_DATA_FOLDER for the isolated test process"
    );

    let trace = ResponseTrace::default();
    let builder = builder_with_stream(trace.clone());
    run_isolated(
        builder,
        |app| async move { verify(&app, &path, &trace).await },
    );
}

fn builder_with_stream(trace: ResponseTrace) -> tauri::Builder<Wry> {
    tauri::Builder::default()
        .any_thread()
        .manage(PlayerPreview::default())
        .register_asynchronous_uri_scheme_protocol("stream", move |ctx, request, reply| {
            let session = ctx.app_handle().state::<PlayerPreview>().authorize(
                ctx.webview_label(),
                request.uri().path().trim_start_matches('/'),
            );
            let (parts, _) = request.into_parts();
            let trace = trace.clone();
            tauri::async_runtime::spawn(async move {
                let response = match session {
                    Some(session) => respond(session, parts, None).await,
                    None => empty(StatusCode::NOT_FOUND),
                };
                if let Ok(mut trace) = trace.lock() {
                    if trace.len() < 20 {
                        trace.push((response.status().as_u16(), response.body().len()));
                    }
                }
                reply.respond(response);
            });
        })
}

fn run_isolated<F, T>(builder: tauri::Builder<Wry>, audit: F)
where
    F: FnOnce(AppHandle) -> T + Send + 'static,
    T: Future<Output = Result<(), String>> + Send + 'static,
{
    let mut context = tauri::generate_context!();
    let config = context.config_mut();
    config.app.windows.clear();
    config.app.security.asset_protocol.enable = false;
    config.build.dev_url = None;
    config.identifier = format!("app.maobu.preview.qa.{}", uuid::Uuid::new_v4().simple());
    context.set_assets(Box::new(FixtureAssets));
    let application = builder.build(context).expect("isolated Wry application");
    let (sender, receiver) = mpsc::sync_channel(1);
    let mut audit = Some((sender, audit));
    let exit = application.run_return(move |app, event| match event {
        RunEvent::Ready => {
            if let Some((sender, audit)) = audit.take() {
                let app = app.clone();
                tauri::async_runtime::spawn(async move {
                    let outcome = tokio::time::timeout(
                        Duration::from_secs(40),
                        AssertUnwindSafe(audit(app.clone())).catch_unwind(),
                    )
                    .await;
                    let _ = sender.send(outcome);
                    app.exit(0);
                });
            }
        }
        RunEvent::ExitRequested {
            code: None, api, ..
        } => api.prevent_exit(),
        _ => {}
    });
    assert_eq!(exit, 0);
    receiver
        .try_recv()
        .expect("isolated WebView2 test did not report")
        .expect("isolated WebView2 test timed out")
        .expect("isolated WebView2 test panicked")
        .expect("WebView2 must decode the local preview while real media bytes remain uncommitted");
}

async fn verify(app: &AppHandle, path: &Path, trace: &ResponseTrace) -> Result<(), String> {
    let dir = tempfile::tempdir().map_err(|_| "cannot create the isolated fixture directory")?;
    let prefix_path = dir.path().join("first.part");
    let (size, committed) = commit_prefix(path, &prefix_path).await?;
    let mut task = test_task(dir.path(), "preview.mp4", CollisionPolicy::Rename);
    task.etag = Some("\"webview-preview-fixture\"".into());
    let registry = Registry::default();
    let worker = CancellationToken::new();
    let lease = registry
        .begin(&task, &prefix_path, size, &worker, None)
        .await
        .ok_or("the HTTP worker did not register the preview")?;
    lease.reader().commit(&RangeWindow {
        id: 0,
        segment_index: 0,
        ordinal: 0,
        start_byte: 0,
        end_byte: committed - 1,
        existing_bytes: committed,
        path: prefix_path,
        status: WindowStatus::Completed,
    });
    let reader = registry
        .open(&task.id)
        .ok_or("committed prefix is unavailable")?;
    let player = app.state::<PlayerPreview>();
    let source = player.replace(reader.clone(), "video/mp4")?;
    let url = serde_json::to_string(&source).map_err(|_| "cannot encode fixture session")?;
    let window = WebviewWindowBuilder::new(app, "player", WebviewUrl::App(PAGE.into()))
        .visible(false)
        .data_directory(dir.path().join("webview-profile"))
        .initialization_script(format!("window.__maobuFixtureToken = {url};"))
        .build()
        .map_err(|error| format!("cannot start the isolated WebView2 window: {error}"))?;
    let result = decoder_snapshot(&window).await;
    player.close(Some(&source));
    window
        .close()
        .map_err(|_| "cannot close the isolated WebView2 window")?;
    let responses = trace
        .lock()
        .map_err(|_| "cannot read protocol response trace")?;
    let snapshot =
        result.map_err(|error| format!("{error}, protocol (status, bytes)={responses:?}"))?;
    if reader.source_at(committed)?.is_some()
        || !responses
            .iter()
            .any(|&(status, bytes)| status == 206 && bytes > 0)
    {
        return Err("decoder did not use a bounded response from the committed prefix".into());
    }
    println!(
        "WEBVIEW2_HTTP_PREVIEW committed={committed}/{size} {snapshot} responses={responses:?}"
    );
    Ok(())
}

async fn commit_prefix(path: &Path, output: &Path) -> Result<(u64, u64), String> {
    let metadata = fs::symlink_metadata(path)
        .await
        .map_err(|_| "cannot open the local MP4 fixture")?;
    let size = metadata.len();
    if !metadata.is_file() || size < MIN_SAMPLE_SIZE {
        return Err("use a regular fast-start H.264 MP4 of at least 4 MiB, the minimum for the ranged worker, with decodable samples in the first 2 MiB".into());
    }
    let committed = WINDOW_LIMIT;
    let mut bytes = vec![0; committed as usize];
    fs::File::open(path)
        .await
        .map_err(|_| "cannot open the local MP4 fixture")?
        .read_exact(&mut bytes)
        .await
        .map_err(|_| "cannot read the first window of the local MP4 fixture")?;
    if bytes.get(4..8) != Some(b"ftyp") || !bytes.windows(4).any(|atom| atom == b"moov") {
        return Err(
            "the MP4 fixture must have its initialization metadata in the first window".into(),
        );
    }
    fs::write(output, bytes)
        .await
        .map_err(|_| "cannot stage committed fixture data")?;
    Ok((size, committed))
}

async fn decoder_snapshot(window: &WebviewWindow) -> Result<Value, String> {
    let deadline = tokio::time::Instant::now() + Duration::from_secs(25);
    loop {
        let (send, mut recv) = tokio::sync::mpsc::channel(1);
        window
            .eval_with_callback("window.__maobuDecoderSnapshot ?? null", move |value| {
                let _ = send.try_send(value);
            })
            .map_err(|_| "cannot query the isolated page decoder")?;
        let raw = tokio::time::timeout_at(deadline, recv.recv())
            .await
            .map_err(|_| "isolated WebView2 JavaScript callback timed out")?
            .ok_or("isolated WebView2 callback closed")?;
        let snapshot: Value = serde_json::from_str(&raw).map_err(|_| "invalid decoder snapshot")?;
        if snapshot["canplay"] == true && snapshot["frame"] == true {
            return Ok(snapshot);
        }
        if snapshot["media_error"].is_number()
            || snapshot["setup_error"].is_string()
            || tokio::time::Instant::now() + Duration::from_millis(100) >= deadline
        {
            return Err(format!(
                "real media decoder did not reach canplay with a frame: {snapshot}"
            ));
        }
        tokio::time::sleep(Duration::from_millis(100)).await;
    }
}
