//! Runs the native public-page extractors on a real, isolated Windows event loop.
use super::{harness::Harness, CollisionPolicy, DownloadTask, Path, Sha256, Uuid};
use crate::{media, media_platforms, models::MediaSelection};
use futures_util::FutureExt;
use sha2::Digest;
use std::{future::Future, panic::AssertUnwindSafe, time::Duration};
use tauri::{AppHandle, RunEvent};
use tokio_util::sync::CancellationToken;

mod bilibili;
mod rednote;

const XIGUA: &str = "https://m.ixigua.com/video/7153783872340099592";
const KUAISHOU: &str = "https://v.kuaishou.com/EYhNCZ";

#[test]
#[ignore = "opt-in live public sites and an installed Windows WebView2 runtime"]
fn public_xigua_and_kuaishou_download_on_isolated_webview2() {
    run_isolated(|app| async move { verify(&app).await });
}

#[test]
#[ignore = "opt-in Douyin guest audit using MAOBU_TEST_PUBLIC_SAMPLES and MAOBU_TEST_PUBLIC_MANIFEST"]
fn public_douyin_samples_download_on_isolated_webview2() {
    run_isolated(|app| async move {
        super::site_cases::public_samples(&app).await;
        Ok(())
    });
}

#[test]
#[ignore = "local audit requiring an installed Windows WebView2 runtime"]
fn isolated_guest_controllers_start_and_release_repeatedly_without_network() {
    run_isolated(|app| async move {
        let listener = tokio::net::TcpListener::bind("127.0.0.1:0")
            .await
            .map_err(|error| error.to_string())?;
        let proxy = format!(
            "http://maobu:{}@{}",
            Uuid::new_v4().simple(),
            listener.local_addr().map_err(|error| error.to_string())?,
        );
        let page = url::Url::parse("about:blank").map_err(|error| error.to_string())?;
        let cancel = CancellationToken::new();
        let sample = || {
            media_platforms::test_guest_dom(
                &app,
                &page,
                &proxy,
                &cancel,
                |url| url.as_str() == "about:blank",
                "({done:true, blank:location.href==='about:blank'})",
            )
        };
        for _ in 0..4 {
            let value = sample().await?.ok_or("WebView2 未返回本地测试文档")?;
            assert_eq!(value["blank"], true);
        }
        let (first, second) = tokio::try_join!(sample(), sample())?;
        for value in [first, second] {
            assert_eq!(
                value.ok_or("并发 WebView2 未返回本地测试文档")?["blank"],
                true,
            );
        }
        Ok(())
    });
}

#[test]
#[ignore = "opt-in live public room via MAOBU_TEST_PUBLIC_BILIBILI_ROOM and installed media tools"]
fn public_bilibili_live_records_on_windows() {
    let room =
        std::env::var("MAOBU_TEST_PUBLIC_BILIBILI_ROOM").expect("public Bilibili live room URL");
    run_isolated(|app| async move {
        let harness = Harness::new(&app, Some(100)).await;
        let proxy = public_proxy()?;
        let cancel = CancellationToken::new();
        let result = bilibili::verify(&app, &harness, &room, &proxy, &cancel).await;
        eprintln!("BILIBILI_LIVE_NATIVE {result:?}");
        harness.manager.shutdown_bt().await?;
        result
    });
}

#[test]
#[ignore = "opt-in public RedNote share and expected first-image checksum"]
fn public_rednote_gallery_downloads_first_image_on_windows() {
    run_isolated(|app| async move {
        let harness = Harness::new(&app, Some(75)).await;
        let proxy = public_proxy()?;
        let cancel = CancellationToken::new();
        let result = rednote::verify(&app, &harness, &proxy, &cancel).await;
        eprintln!("REDNOTE_NATIVE {result:?}");
        harness.manager.shutdown_bt().await?;
        result
    });
}

fn run_isolated<F, T>(audit: F)
where
    F: FnOnce(AppHandle) -> T + Send + 'static,
    T: Future<Output = Result<(), String>> + Send + 'static,
{
    let mut context = tauri::generate_context!();
    context.config_mut().app.windows.clear();
    context.config_mut().identifier = format!("app.maobu.webview.qa.{}", Uuid::new_v4().simple());
    let application = tauri::Builder::default()
        .any_thread()
        .build(context)
        .expect("isolated Wry context without user settings or single-instance plugin");
    let (sender, receiver) = std::sync::mpsc::sync_channel(1);
    let mut start = Some((sender, audit));
    let exit = application.run_return(move |app, event| match event {
        RunEvent::Ready => {
            if let Some((sender, audit)) = start.take() {
                let app = app.clone();
                tauri::async_runtime::spawn(async move {
                    let outcome = tokio::time::timeout(
                        Duration::from_secs(150),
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
        .expect("WebView2 audit reported before returning from the test event loop")
        .expect("public media audit exceeded its deadline")
        .expect("public media audit panicked")
        .expect("selected first-party public sources must pass");
}

async fn verify(app: &AppHandle) -> Result<(), String> {
    let harness = Harness::new(app, Some(100)).await;
    let cancel = CancellationToken::new();
    let refused = media_platforms::xigua_public::inspect(
        app,
        &reqwest::Client::new(),
        "https://example.invalid/video/7153783872340099592",
        "",
        &cancel,
    )
    .await?;
    assert!(
        refused.is_none(),
        "foreign navigation must stop before opening a browser"
    );
    let proxy = public_proxy()?;
    let xigua = verify_video(app, &harness, &proxy, &cancel).await;
    eprintln!("XIGUA_NATIVE {xigua:?}");
    let kuaishou = verify_gallery(app, &harness, &proxy, &cancel).await;
    eprintln!("KUAISHOU_NATIVE {kuaishou:?}");
    harness.manager.shutdown_bt().await?;
    xigua.and(kuaishou).map(|_| ())
}

fn public_proxy() -> Result<String, String> {
    if std::env::var("MAOBU_TEST_PUBLIC_WEBVIEW_PROXY").as_deref() != Ok("1") {
        return Ok(String::new());
    }
    ["HTTPS_PROXY", "HTTP_PROXY", "ALL_PROXY"]
        .into_iter()
        .find_map(|key| {
            std::env::var(key)
                .ok()
                .filter(|value| !value.trim().is_empty())
        })
        .ok_or_else(|| "未配置公开样本测试代理".to_owned())
}

fn sample_task(harness: &Harness, page: &str, filename: &str, proxy: &str) -> DownloadTask {
    let mut task =
        super::super::tests::test_task(&harness.output, filename, CollisionPolicy::Rename);
    task.id = Uuid::new_v4().to_string();
    task.url = page.to_owned();
    task.proxy_override = Some(proxy.to_owned());
    task.max_retries = 0;
    task.connection_count = 1;
    task
}

async fn verify_video(
    app: &AppHandle,
    harness: &Harness,
    proxy: &str,
    cancel: &CancellationToken,
) -> Result<(usize, String), String> {
    let mut task = sample_task(harness, XIGUA, "xigua-webview.mp4", proxy);
    let settings = harness.manager.settings().await;
    let probe = media::probe_for_task(app, &settings, &task, cancel, &harness.manager).await?;
    if probe.extractor.as_deref() != Some("XiguaPublic") {
        return Err("未使用西瓜视频官方网页解析".into());
    }
    let format = probe
        .formats
        .iter()
        .find(|format| format.id == "xigua-web")
        .ok_or("西瓜视频网页未返回原片")?;
    eprintln!(
        "XIGUA_WEBVIEW format={} height={:?} bytes={:?}",
        format.id, format.height, format.file_size
    );
    task.media = Some(MediaSelection {
        extractor: probe.extractor,
        format_id: Some(format.id.clone()),
        url: format.url.clone(),
        ..MediaSelection::default()
    });
    verify_transfer(harness, task, cancel, format.file_size, |bytes| {
        bytes.get(4..8) == Some(b"ftyp")
    })
    .await
}

async fn verify_gallery(
    app: &AppHandle,
    harness: &Harness,
    proxy: &str,
    cancel: &CancellationToken,
) -> Result<(usize, String), String> {
    let mut task = sample_task(harness, KUAISHOU, "kuaishou-webview.jpg", proxy);
    let settings = harness.manager.settings().await;
    let probe = media::probe_for_task(app, &settings, &task, cancel, &harness.manager).await?;
    if probe.extractor.as_deref() != Some("KuaishouPublic")
        || probe.media_type != crate::models::MediaType::Gallery
    {
        return Err("未取得由快手官网提供的图集".into());
    }
    let format = probe.formats.first().ok_or("快手分享未返回第一张图片")?;
    eprintln!(
        "KUAISHOU_WEBVIEW images={} first_bytes={:?}",
        probe.formats.len(),
        format.file_size
    );
    task.url = format.image_url.clone().ok_or("快手首张图片地址为空")?;
    task.headers.insert(
        "Referer".into(),
        media_platforms::kuaishou_public::REFERER.into(),
    );
    task.headers.insert(
        "User-Agent".into(),
        media_platforms::kuaishou_public::USER_AGENT.into(),
    );
    verify_transfer(harness, task, cancel, format.file_size, |bytes| {
        bytes.starts_with(&[255, 216, 255])
    })
    .await
}

async fn verify_transfer(
    harness: &Harness,
    task: DownloadTask,
    cancel: &CancellationToken,
    expected: Option<u64>,
    signature: impl FnOnce(&[u8]) -> bool,
) -> Result<(usize, String), String> {
    let id = task.id.clone();
    let outcome = harness.manager.run_public_audit_task(task, cancel).await;
    harness.manager.settle_public_audit_task(&id).await?;
    let completed = outcome?;
    let path = Path::new(&completed.destination).join(&completed.file_name);
    let bytes = tokio::fs::read(path)
        .await
        .map_err(|error| error.to_string())?;
    let length = bytes.len() as u64;
    let valid_signature = signature(&bytes);
    if !valid_signature
        || expected.is_some_and(|size| size != length)
        || completed.total_bytes != length
    {
        return Err(format!(
            "CDN 文件校验未通过，签名匹配={valid_signature}，文件={length}，任务={}，预期={expected:?}",
            completed.total_bytes
        ));
    }
    Ok((bytes.len(), hex::encode(Sha256::digest(bytes))))
}
