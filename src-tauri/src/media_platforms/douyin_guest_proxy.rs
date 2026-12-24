use std::{sync::Arc, time::Duration};
use tauri::{webview::PlatformWebview, WebviewWindow};
use tokio::{sync::oneshot, time::Instant};
use tokio_util::sync::CancellationToken;
use url::Url;
use webview2_com::{
    take_pwstr, BasicAuthenticationRequestedEventHandler,
    Microsoft::Web::WebView2::Win32::ICoreWebView2_10,
};
use windows_core::{Interface, HSTRING, PWSTR};

const STARTUP_TIMEOUT: Duration = Duration::from_secs(10);
const DISPATCH_INTERVAL: Duration = Duration::from_millis(75);
const DISPATCH_FAILED: &str = "DOUYIN_NETWORK:无法向抖音官方播放器分发本地代理配置，请重新启动应用";
const NOT_READY: &str = "DOUYIN_NETWORK:抖音官方播放器初始化超时，请检查系统 WebView2 组件后重试";
const AUTH_FAILED: &str =
    "DOUYIN_NETWORK:抖音官方播放器无法启用本地代理认证，请检查系统 WebView2 组件";
type Registration = oneshot::Sender<Result<(), i32>>;

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub(super) enum AttachError {
    Cancelled,
    Dispatch,
    NotReady,
    Registration,
}

impl AttachError {
    pub(super) fn message(self) -> &'static str {
        match self {
            Self::Cancelled => "任务已暂停",
            Self::Dispatch => DISPATCH_FAILED,
            Self::NotReady => NOT_READY,
            Self::Registration => AUTH_FAILED,
        }
    }
}

fn local_challenge(uri: &str, challenge: &str, proxy: &Url) -> bool {
    challenge.eq_ignore_ascii_case("Basic realm=\"Maobu\"")
        && Url::parse(uri).is_ok_and(|u| u == *proxy)
}

pub(super) async fn attach(
    window: &WebviewWindow,
    proxy: Url,
    password: String,
    cancel: &CancellationToken,
) -> Result<(), AttachError> {
    let password = Arc::new(password);
    wait_for_registration(cancel, STARTUP_TIMEOUT, |tx| {
        let proxy = proxy.clone();
        let password = password.clone();
        let abandoned = window.clone();
        window
            .with_webview(move |web| {
                if tx.is_closed()
                    || tx
                        .send(register(web, proxy, password).map_err(|error| error.code().0))
                        .is_err()
                {
                    // The worker could already have queued destruction before Wry
                    // installed this native controller. Close the exact late window.
                    let _ = abandoned.destroy();
                }
            })
            .map_err(|_| AttachError::Dispatch)
    })
    .await
}

async fn wait_for_registration(
    cancel: &CancellationToken,
    timeout: Duration,
    mut dispatch: impl FnMut(Registration) -> Result<(), AttachError>,
) -> Result<(), AttachError> {
    let deadline = Instant::now() + timeout;
    loop {
        if cancel.is_cancelled() {
            return Err(AttachError::Cancelled);
        }
        let (tx, rx) = oneshot::channel();
        dispatch(tx)?;
        let received = tokio::select! {
            biased;
            _ = cancel.cancelled() => return Err(AttachError::Cancelled),
            received = tokio::time::timeout_at(deadline, rx) => received,
        };
        match received {
            Ok(Ok(Ok(()))) => return Ok(()),
            Ok(Ok(Err(code))) => {
                tracing::warn!(hresult = code, "WebView2 本地代理认证处理器注册失败");
                return Err(AttachError::Registration);
            }
            Err(_) => return Err(AttachError::NotReady),
            // Wry can drop the dispatch while the asynchronous CreateWindow is still
            // installing the view. Only retry when the callback has already been dropped.
            Ok(Err(_)) => {}
        }
        let wake = (Instant::now() + DISPATCH_INTERVAL).min(deadline);
        tokio::select! {
            _ = cancel.cancelled() => return Err(AttachError::Cancelled),
            _ = tokio::time::sleep_until(wake) => {}
        }
        if wake == deadline {
            return Err(AttachError::NotReady);
        }
    }
}

fn register(web: PlatformWebview, proxy: Url, password: Arc<String>) -> windows_core::Result<()> {
    // Both the event and its UTF-16 allocations belong to the WebView2 UI thread.
    unsafe {
        let core: ICoreWebView2_10 = web.controller().CoreWebView2()?.cast()?;
        let handler = BasicAuthenticationRequestedEventHandler::create(Box::new(move |_, args| {
            let Some(args) = args else { return Ok(()) };
            args.SetCancel(true)?;
            let mut uri = PWSTR::null();
            args.Uri(&mut uri)?;
            let uri = take_pwstr(uri);
            let mut challenge = PWSTR::null();
            args.Challenge(&mut challenge)?;
            let challenge = take_pwstr(challenge);
            if local_challenge(&uri, &challenge, &proxy) {
                let response = args.Response()?;
                response.SetUserName(&HSTRING::from("maobu"))?;
                response.SetPassword(&HSTRING::from(password.as_str()))?;
                args.SetCancel(false)?;
            }
            Ok(())
        }));
        let mut event_token = 0;
        core.add_BasicAuthenticationRequested(&handler, &mut event_token)
    }
}

#[cfg(test)]
mod tests;
