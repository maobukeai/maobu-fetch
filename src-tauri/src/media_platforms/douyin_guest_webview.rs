use super::douyin_guest::{ACCESS, EMPTY, NETWORK};
#[cfg(windows)]
use super::douyin_guest_proxy::{self, AttachError};
use serde_json::Value;
use std::{
    path::PathBuf,
    time::{Duration, Instant},
};
use tauri::{AppHandle, Manager, WebviewUrl, WebviewWindow, WebviewWindowBuilder};
use tokio_util::sync::CancellationToken;
use url::Url;

const PLAYER: &str = include_str!("../../../mobile/app/src/main/assets/douyin-work.js");
static SLOTS: tokio::sync::Semaphore = tokio::sync::Semaphore::const_new(2);
const NAVIGATION_FAILED: &str = "DOUYIN_NETWORK:抖音官方播放器未能打开作品，请检查网络或代理后重试";
const LOAD_TIMEOUT: &str = "DOUYIN_NETWORK:抖音官方播放器加载超时，请检查网络或代理后重试";
const PAUSED: &str = "任务已暂停";

#[derive(Debug)]
enum StartupFailure {
    Open(&'static str),
    #[cfg(windows)]
    Attach(AttachError),
}

impl From<&'static str> for StartupFailure {
    fn from(message: &'static str) -> Self {
        Self::Open(message)
    }
}

impl StartupFailure {
    fn message(self) -> &'static str {
        match self {
            Self::Open(message) => message,
            #[cfg(windows)]
            Self::Attach(error) => error.message(),
        }
    }
}

struct Guest {
    window: Option<WebviewWindow>,
    directory: PathBuf,
}

impl Drop for Guest {
    fn drop(&mut self) {
        if let Some(window) = self.window.take() {
            let _ = window.destroy();
        }
        let directory = self.directory.clone();
        // Windows releases browser files asynchronously after closing the controller.
        tauri::async_runtime::spawn(async move {
            for delay in [100, 400, 1500, 4000] {
                tokio::time::sleep(Duration::from_millis(delay)).await;
                let Ok(actual) = tokio::fs::canonicalize(&directory).await else {
                    break;
                };
                if actual != directory {
                    break;
                }
                if tokio::fs::remove_dir_all(&actual).await.is_ok() {
                    break;
                }
            }
        });
    }
}

async fn open(
    app: &AppHandle,
    url: &Url,
    proxy: &str,
    allowed: fn(&Url) -> bool,
    cancel: &CancellationToken,
) -> Result<Guest, String> {
    let start = || open_once(app, url, proxy, allowed, cancel);
    #[cfg(windows)]
    let result = retry_startup(cancel, start).await;
    #[cfg(not(windows))]
    let result = start().await;
    result.map_err(|error| error.message().to_owned())
}

#[cfg(windows)]
async fn retry_startup<T, F>(
    cancel: &CancellationToken,
    mut start: impl FnMut() -> F,
) -> Result<T, StartupFailure>
where
    F: std::future::Future<Output = Result<T, StartupFailure>>,
{
    match start().await {
        Err(StartupFailure::Attach(AttachError::NotReady)) => {
            if cancel.is_cancelled() {
                return Err(PAUSED.into());
            }
            // open_once requests disposal of the timed-out controller before we
            // queue another creation with an independent profile.
            start().await
        }
        result => result,
    }
}

async fn open_once(
    app: &AppHandle,
    url: &Url,
    proxy: &str,
    allowed: fn(&Url) -> bool,
    cancel: &CancellationToken,
) -> Result<Guest, StartupFailure> {
    if cancel.is_cancelled() {
        return Err(PAUSED.into());
    }
    let mut proxy = Url::parse(proxy).map_err(|_| NETWORK)?;
    if proxy.scheme() != "http" || proxy.host_str() != Some("127.0.0.1") || proxy.port().is_none() {
        return Err(NETWORK.into());
    }
    let password = proxy
        .password()
        .filter(|p| p.len() == 32 && p.bytes().all(|b| b.is_ascii_hexdigit()))
        .ok_or(NETWORK)?
        .to_owned();
    if proxy.username() != "maobu" {
        return Err(NETWORK.into());
    }
    proxy.set_password(None).map_err(|_| NETWORK)?;
    proxy.set_username("").map_err(|_| NETWORK)?;
    let root = app
        .path()
        .app_cache_dir()
        .map_err(|_| NETWORK)?
        .join("guest-players");
    std::fs::create_dir_all(&root).map_err(|_| NETWORK)?;
    let root = root.canonicalize().map_err(|_| NETWORK)?;
    let label = format!("douyin-guest-{}", uuid::Uuid::new_v4());
    let directory = root.join(&label);
    std::fs::create_dir(&directory).map_err(|_| NETWORK)?;
    let mut guest = Guest {
        window: None,
        directory,
    };
    let window = WebviewWindowBuilder::new(
        app,
        &label,
        WebviewUrl::External(Url::parse("about:blank").map_err(|_| NETWORK)?),
    )
    .visible(false)
    .focused(false)
    .focusable(false)
    .skip_taskbar(true)
    .incognito(true)
    .data_directory(guest.directory.clone())
    .proxy_url(proxy.clone())
    .inner_size(650., 760.)
    .disable_drag_drop_handler()
    .on_download(|_, _| false)
    .on_new_window(|_, _| tauri::webview::NewWindowResponse::Deny)
    .on_navigation(move |url| url.as_str() == "about:blank" || allowed(url))
    .build()
    .map_err(|_| super::douyin_guest::PLAYER_INIT)?;
    guest.window = Some(window.clone());
    #[cfg(windows)]
    douyin_guest_proxy::attach(&window, proxy, password, cancel)
        .await
        .map_err(StartupFailure::Attach)?;
    if cancel.is_cancelled() {
        return Err(PAUSED.into());
    }
    window
        .navigate(url.clone())
        .map_err(|_| NAVIGATION_FAILED)?;
    Ok(guest)
}

fn douyin_origin(url: &Url) -> bool {
    url.scheme() == "https"
        && url.username().is_empty()
        && url.password().is_none()
        && url.port().is_none()
        && matches!(
            url.host_str(),
            Some(
                "open.douyin.com"
                    | "www.douyin.com"
                    | "m.douyin.com"
                    | "www.iesdouyin.com"
                    | "iesdouyin.com"
            )
        )
}

pub(crate) async fn public_dom(
    app: &AppHandle,
    url: &Url,
    proxy: &str,
    cancel: &CancellationToken,
    allowed: fn(&Url) -> bool,
    script: &str,
) -> Result<Option<Value>, String> {
    if !allowed(url) {
        return Ok(None);
    }
    let paused = || "任务已暂停".to_owned();
    let _permit = tokio::select! {
        _ = cancel.cancelled() => return Err(paused()),
        permit = SLOTS.acquire() => permit.map_err(|_| "官方网页解析暂不可用")?,
    };
    let guest = open(app, url, proxy, allowed, cancel).await.map_err(|_| {
        if cancel.is_cancelled() {
            "任务已暂停"
        } else {
            "无法打开官方网页，请检查系统 WebView2 和网络设置"
        }
    })?;
    let window = guest.window.as_ref().ok_or("官方网页未能启动")?;
    let deadline = Instant::now() + Duration::from_secs(16);
    while Instant::now() < deadline {
        let value = tokio::select! {
            _ = cancel.cancelled() => return Err(paused()),
            result = sample(window, script) => result,
        };
        if let Some(result) = value.filter(|v| v["done"] == true) {
            return Ok(Some(result));
        }
        tokio::time::sleep(Duration::from_millis(400)).await;
    }
    Ok(None)
}

async fn sample(window: &WebviewWindow, script: &str) -> Option<Value> {
    let (tx, mut rx) = tokio::sync::mpsc::channel(1);
    window
        .eval_with_callback(script, move |encoded| {
            if encoded.len() < 5 * 1024 * 1024 {
                let _ = tx.try_send(encoded);
            }
        })
        .ok()?;
    let encoded = tokio::time::timeout(Duration::from_secs(2), rx.recv())
        .await
        .ok()??;
    serde_json::from_str(&encoded).ok()
}

pub(super) async fn work(
    app: &AppHandle,
    id: &str,
    gallery: bool,
    proxy: &str,
    cancel: &CancellationToken,
) -> Result<Value, String> {
    let _permit = tokio::select! {
        _ = cancel.cancelled() => return Err("任务已暂停".into()),
        permit = SLOTS.acquire() => permit.map_err(|_|NETWORK)?,
    };
    let first_url = if gallery {
        Url::parse(&format!("https://www.douyin.com/note/{id}")).map_err(|_| EMPTY)?
    } else {
        Url::parse(&format!("https://open.douyin.com/player/video?vid={id}")).map_err(|_| EMPTY)?
    };
    let guest = open(app, &first_url, proxy, douyin_origin, cancel).await?;
    let window = guest.window.as_ref().ok_or(NETWORK)?;
    let body = PLAYER
        .replace("__MAOBU_ID__", id)
        .replace("__MAOBU_GALLERY__", if gallery { "yes" } else { "no" });
    let script = format!(
        r#"(()=>{{const o={body};const cache=window.__maobuDouyinWork?.response;
    o.pageReady=document.readyState==='complete' && location.protocol==='https:';
    const v=document.querySelector('video');const raw=cache?.aweme_detail||cache;
    if(raw && String(raw.aweme_id)==='{id}') o.duration_ms=raw.video?.duration;
    if(v && Number.isFinite(v.duration)) o.duration_ms=Math.round(v.duration*1000);
    if(v && v.webkitAudioDecodedByteCount>0) for(const f of o.items) if(f.url===v.currentSrc)f.acodec='detected';
    return o;}})()"#
    );
    let mut accessible = false;
    let mut saw_access = false;
    let mut fallback = None;
    for stage in 0..2 {
        if stage == 1 {
            let url = if gallery {
                Url::parse(&format!("https://www.iesdouyin.com/share/note/{id}/"))
                    .map_err(|_| EMPTY)?
            } else {
                Url::parse(&format!("https://www.douyin.com/video/{id}")).map_err(|_| EMPTY)?
            };
            window.navigate(url).map_err(|_| NAVIGATION_FAILED)?;
        }
        let start = Instant::now();
        while start.elapsed() < Duration::from_secs(if stage == 0 { 14 } else { 9 }) {
            let item = tokio::select! {
                _ = cancel.cancelled() => return Err("任务已暂停".into()),
                item=sample(window,&script) => item,
            };
            if let Some(item) = item {
                accessible |= item["pageReady"] == true;
                if item["access"] == true {
                    saw_access = true;
                    if stage == 0 {
                        break;
                    }
                    return Err(ACCESS.into());
                }
                if item["denied"] == true || item["drm"] == true {
                    return Ok(item);
                }
                if item["items"].as_array().is_some_and(|a| !a.is_empty()) {
                    let needs_player = !gallery
                        && item["readPlayer"] != true
                        && item["items"].as_array().is_some_and(|items| {
                            items
                                .iter()
                                .any(|f| f["kind"] == "http" && f["acodec"].is_null())
                        });
                    if item["structured"] == true
                        && (!needs_player || start.elapsed() >= Duration::from_secs(4))
                    {
                        return Ok(item);
                    }
                    fallback = Some(item);
                }
            }
            tokio::time::sleep(Duration::from_millis(450)).await;
        }
        if let Some(item) = fallback.take() {
            return Ok(item);
        }
    }
    Err(if saw_access {
        ACCESS
    } else if accessible {
        EMPTY
    } else {
        LOAD_TIMEOUT
    }
    .into())
}

#[cfg(all(test, windows))]
mod tests;
