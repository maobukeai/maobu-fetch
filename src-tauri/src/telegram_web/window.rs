use super::{label, urls, START_FAILED};
use std::{
    os::windows::fs::MetadataExt,
    path::{Path, PathBuf},
    time::Duration,
};
use tauri::{
    webview::{DownloadEvent, NewWindowResponse},
    AppHandle, Manager, WebviewUrl, WebviewWindow, WebviewWindowBuilder, WindowEvent,
};
use url::Url;

pub(super) fn remove_stage_later(path: PathBuf) {
    tauri::async_runtime::spawn(async move {
        for delay in [0, 100, 400, 1500] {
            tokio::time::sleep(Duration::from_millis(delay)).await;
            match tokio::fs::remove_file(&path).await {
                Ok(()) => break,
                Err(error) if error.kind() == std::io::ErrorKind::NotFound => break,
                Err(_) => (),
            }
        }
    });
}

pub(super) async fn profile_directory(app: &AppHandle) -> Result<PathBuf, String> {
    let root = app.path().app_data_dir().map_err(|_| START_FAILED)?;
    tokio::fs::create_dir_all(&root).await.map_err(|_| START_FAILED)?;
    let root = tokio::fs::canonicalize(root).await.map_err(|_| START_FAILED)?;
    let path = root.join("telegram-web-profile");
    tokio::fs::create_dir_all(&path).await.map_err(|_| START_FAILED)?;
    let actual = tokio::fs::canonicalize(&path).await.map_err(|_| START_FAILED)?;
    (actual == path).then_some(actual).ok_or_else(|| START_FAILED.into())
}

pub(super) async fn build(
    app: &AppHandle,
    id: &str,
    profile: PathBuf,
    link: Url,
    on_download: impl Fn(&AppHandle, &str, DownloadEvent<'_>) -> bool + Send + Sync + 'static,
    on_closed: impl Fn(&AppHandle, &str) + Send + Sync + 'static,
) -> Result<(), String> {
    let event_id = id.to_owned();
    let window = WebviewWindowBuilder::new(
        app,
        label(id),
        WebviewUrl::External(Url::parse("about:blank").map_err(|_| START_FAILED)?),
    )
    .title("Telegram 官方授权下载")
    .inner_size(920., 740.)
    .visible(false)
    .data_directory(profile)
    .disable_drag_drop_handler()
    .devtools(false)
    .initialization_script(super::batch::BATCH_OVERLAY_JS)
    .on_navigation(urls::navigation)
    .on_new_window(|_, _| NewWindowResponse::Deny)
    .on_download(move |view, event| on_download(view.app_handle(), &event_id, event))
    .build()
    .map_err(|_| START_FAILED)?;
    let app = app.clone();
    let closed_id = id.to_owned();
    window.on_window_event(move |event| {
        if matches!(event, WindowEvent::Destroyed) {
            on_closed(&app, &closed_id);
        }
    });
    isolate_webview(&window).await?;
    window.navigate(link).map_err(|_| START_FAILED)?;
    window.show().map_err(|_| START_FAILED)?;
    window.set_focus().map_err(|_| START_FAILED)?;
    Ok(())
}

pub(super) fn notify_batch_step(
    app: &AppHandle,
    id: &str,
    phase: &str,
    filename: Option<&str>,
) {
    let Some(win) = app.get_webview_window(&label(id)) else {
        return;
    };
    let payload = serde_json::json!({
        "phase": phase,
        "filename": filename,
    });
    let script = format!(
        "window.dispatchEvent(new CustomEvent('maobu-tg-batch-step',{{detail:{payload}}}));"
    );
    let _ = win.eval(&script);
}

async fn isolate_webview(window: &WebviewWindow) -> Result<(), String> {
    let (tx, rx) = tokio::sync::oneshot::channel();
    window
        .with_webview(move |view| {
            // The dedicated remote page does not need Maobu IPC, native objects or browser tools.
            let result = unsafe {
                view.controller().CoreWebView2().and_then(|view| {
                    let settings = view.Settings()?;
                    settings.SetIsWebMessageEnabled(false)?;
                    settings.SetAreHostObjectsAllowed(false)?;
                    settings.SetAreDefaultContextMenusEnabled(false)?;
                    settings.SetAreDevToolsEnabled(false)
                })
            };
            let _ = tx.send(result.is_ok());
        })
        .map_err(|_| START_FAILED)?;
    match tokio::time::timeout(Duration::from_secs(5), rx).await {
        Ok(Ok(true)) => Ok(()),
        _ => Err(START_FAILED.into()),
    }
}

pub(super) fn completed_size(stage: &Path, reported: &Path) -> Option<u64> {
    let info = stage.symlink_metadata().ok()?;
    if !info.is_file()
        || info.file_attributes() & 0x400 != 0
        || stage.canonicalize().ok()? != reported.canonicalize().ok()?
    {
        return None;
    }
    (info.len() > 0).then_some(info.len())
}
