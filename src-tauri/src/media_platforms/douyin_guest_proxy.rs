use super::douyin_guest::NETWORK;
use std::time::Duration;
use tauri::WebviewWindow;
use url::Url;
use webview2_com::{
    take_pwstr, BasicAuthenticationRequestedEventHandler,
    Microsoft::Web::WebView2::Win32::ICoreWebView2_10,
};
use windows_core::{Interface, HSTRING, PWSTR};

fn local_challenge(uri: &str, challenge: &str, proxy: &Url) -> bool {
    challenge.eq_ignore_ascii_case("Basic realm=\"Maobu\"")
        && Url::parse(uri).is_ok_and(|u| u == *proxy)
}

pub(super) async fn attach(
    window: &WebviewWindow,
    proxy: Url,
    password: String,
) -> Result<(), String> {
    let (tx, rx) = tokio::sync::oneshot::channel();
    window
        .with_webview(move |web| {
            // Both the event and its UTF-16 allocations belong to the WebView2 UI thread.
            let result = unsafe {
                (|| -> windows_core::Result<()> {
                    let core: ICoreWebView2_10 = web.controller().CoreWebView2()?.cast()?;
                    let handler = BasicAuthenticationRequestedEventHandler::create(Box::new(
                        move |_, args| {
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
                                response.SetPassword(&HSTRING::from(&password))?;
                                args.SetCancel(false)?;
                            }
                            Ok(())
                        },
                    ));
                    let mut token = 0;
                    core.add_BasicAuthenticationRequested(&handler, &mut token)?;
                    Ok(())
                })()
            };
            let _ = tx.send(result.is_ok());
        })
        .map_err(|_| NETWORK)?;
    if tokio::time::timeout(Duration::from_secs(4), rx)
        .await
        .ok()
        .and_then(Result::ok)
        == Some(true)
    {
        Ok(())
    } else {
        Err(NETWORK.into())
    }
}
