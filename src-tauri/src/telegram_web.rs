//! Stages downloads explicitly started in the official Telegram Web window.
use crate::{manager::SharedManager, models::DownloadTask};
use serde::Serialize;
use std::{path::PathBuf, sync::Mutex, time::Duration};
use tauri::{webview::DownloadEvent, AppHandle, Emitter, Manager};
use url::Url;
use uuid::Uuid;

mod batch;
mod urls;
mod window;

const EVENT: &str = "telegram-web-capture";
const INVALID: &str = "请粘贴 Telegram 目标附件所在的消息链接";
const UNAVAILABLE: &str = "Telegram 授权下载已关闭，请重新打开原消息";
const START_FAILED: &str = "无法打开 Telegram 官方授权窗口，请检查系统 WebView2";
static SESSION: Mutex<Option<Session>> = Mutex::new(None);

#[derive(Clone, Serialize)]
pub(crate) struct CaptureStatus {
    session_id: String,
    phase: Phase,
    #[serde(skip_serializing_if = "Option::is_none")]
    filename: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    size: Option<u64>,
    #[serde(skip_serializing_if = "Option::is_none")]
    message: Option<&'static str>,
}

#[derive(Clone, Copy, PartialEq, Eq, Serialize)]
#[serde(rename_all = "snake_case")]
enum Phase {
    Waiting,
    Downloading,
    Ready,
    Saving,
    Saved,
    Failed,
}

struct Session {
    app: AppHandle,
    manager: SharedManager,
    status: CaptureStatus,
    message_url: Url,
    inbox: PathBuf,
    stage: PathBuf,
    request: Option<Url>,
    recoverable: bool,
    auto_save: bool,
}

impl Session {
    fn update(&mut self, phase: Phase, message: Option<&'static str>) -> CaptureStatus {
        self.status.phase = phase;
        self.status.message = message;
        self.status.clone()
    }
}

fn label(id: &str) -> String {
    format!("telegram-web-{id}")
}

fn notify(app: &AppHandle, status: CaptureStatus) {
    let _ = app.emit_to("main", EVENT, &status);
}

#[allow(dead_code)]
fn message_link(raw: &str) -> Result<Url, String> {
    let clean = crate::media_platforms::telegram::authorized_message_url(raw).ok_or(INVALID)?;
    let mut clean = Url::parse(&clean).map_err(|_| INVALID)?;
    clean.set_host(Some("t.me")).map_err(|_| INVALID)?;
    if let Some(message) = clean.path().strip_prefix("/s") {
        if message.starts_with('/') {
            let message = message.to_owned();
            clean.set_path(&message);
        }
    }
    Ok(clean)
}

fn target_link(raw: &str) -> Result<Url, String> {
    let clean = crate::media_platforms::telegram::authorized_web_url(raw).ok_or(INVALID)?;
    let mut clean = Url::parse(&clean).map_err(|_| INVALID)?;
    clean.set_host(Some("t.me")).map_err(|_| INVALID)?;
    if let Some(message) = clean.path().strip_prefix("/s") {
        if message.starts_with('/') {
            let message = message.to_owned();
            clean.set_path(&message);
        }
    }
    Ok(clean)
}

pub(crate) async fn open(
    app: &AppHandle,
    manager: &SharedManager,
    input: &str,
) -> Result<String, String> {
    let message = target_link(input)?;
    let link = urls::web_link(&message)?;
    let inbox = manager.telegram_inbox().await?;
    let profile = window::profile_directory(app).await?;
    let id = Uuid::new_v4().to_string();
    let mut stale: Option<Session> = None;
    {
        let mut active = SESSION.lock().map_err(|_| UNAVAILABLE)?;
        if let Some(existing) = active.as_ref() {
            let alive = app
                .get_webview_window(&label(&existing.status.session_id))
                .is_some();
            if alive && !matches!(existing.status.phase, Phase::Failed | Phase::Saved) {
                return Err("请先完成或关闭当前的 Telegram 授权下载".into());
            }
            stale = active.take();
        }
        *active = Some(Session {
            app: app.clone(),
            manager: manager.clone(),
            status: CaptureStatus {
                session_id: id.clone(),
                phase: Phase::Waiting,
                filename: None,
                size: None,
                message: None,
            },
            message_url: message,
            stage: inbox.join(format!("{id}.part")),
            inbox,
            request: None,
            recoverable: false,
            auto_save: true,
        });
    }
    if let Some(previous) = stale {
        if let Some(win) = app.get_webview_window(&label(&previous.status.session_id)) {
            let _ = win.destroy();
        }
        if !previous.recoverable {
            window::remove_stage_later(previous.stage);
        }
    }
    match window::build(app, &id, profile, link, handle_event, browser_closed).await {
        Ok(()) => Ok(id),
        Err(error) => {
            let _ = close(app, &id);
            Err(error)
        }
    }
}

fn spawn_progress_watcher(app: AppHandle, id: String, stage: PathBuf) {
    tauri::async_runtime::spawn(async move {
        let mut last = 0u64;
        loop {
            tokio::time::sleep(Duration::from_millis(600)).await;
            let len = tokio::fs::metadata(&stage).await.map(|m| m.len()).unwrap_or(0);
            let next = {
                let Ok(mut active) = SESSION.lock() else {
                    break;
                };
                let Some(session) = active.as_mut().filter(|s| {
                    s.status.session_id == id
                        && s.status.phase == Phase::Downloading
                        && s.stage == stage
                }) else {
                    break;
                };
                if len > last {
                    last = len;
                    session.status.size = Some(len);
                    Some(session.status.clone())
                } else {
                    None
                }
            };
            if let Some(status) = next {
                notify(&app, status);
            }
        }
    });
}

fn handle_event(app: &AppHandle, id: &str, event: DownloadEvent<'_>) -> bool {
    let Ok(mut active) = SESSION.lock() else {
        return false;
    };
    let Some(session) = active
        .as_mut()
        .filter(|session| session.status.session_id == id)
    else {
        return false;
    };
    let mut watch_stage: Option<PathBuf> = None;
    let mut cleanup_stage: Option<PathBuf> = None;
    let mut auto_accept: Option<(AppHandle, SharedManager, String)> = None;
    let mut batch_notify: Option<(&'static str, Option<String>)> = None;
    let (accepted, updated) = match event {
        DownloadEvent::Requested { url, destination } => {
            if !urls::download(&url) {
                let msg = Some("拦截到非 Telegram 官方下载源，请在官方窗口点击附件下载");
                (false, Some(session.update(session.status.phase, msg)))
            } else if session.status.phase == Phase::Ready {
                let msg = Some("已有已就绪的附件，请先保存到猫步或放弃后再下载下一个文件");
                (false, Some(session.update(Phase::Ready, msg)))
            } else if matches!(
                session.status.phase,
                Phase::Waiting | Phase::Failed | Phase::Saved
            ) {
                if matches!(session.status.phase, Phase::Failed | Phase::Saved) {
                    if !session.recoverable {
                        cleanup_stage = Some(session.stage.clone());
                    }
                    session.stage = session.inbox.join(format!("{}.part", Uuid::new_v4()));
                    session.recoverable = false;
                }
                if !matches!(session.stage.try_exists(), Ok(false)) {
                    return false;
                }
                let filename = destination
                    .file_name()
                    .and_then(|name| name.to_str())
                    .map(crate::manager::safe_name)
                    .filter(|name| !name.is_empty())
                    .unwrap_or_else(|| "telegram-attachment".into());
                session.status.filename = Some(filename.clone());
                session.status.size = None;
                session.request = Some(url);
                *destination = session.stage.clone();
                watch_stage = Some(session.stage.clone());
                batch_notify = Some(("downloading", Some(filename)));
                (true, Some(session.update(Phase::Downloading, None)))
            } else {
                (false, None)
            }
        }
        DownloadEvent::Finished { url, path, success }
            if session.status.phase == Phase::Downloading
                && session.request.as_ref() == Some(&url) =>
        {
            let size = path
                .as_deref()
                .filter(|_| success)
                .and_then(|path| window::completed_size(&session.stage, path));
            session.status.size = size;
            if size.is_some() {
                if session.auto_save {
                    auto_accept = Some((
                        session.app.clone(),
                        session.manager.clone(),
                        id.to_owned(),
                    ));
                }
                (true, Some(session.update(Phase::Ready, None)))
            } else {
                cleanup_stage = Some(session.stage.clone());
                batch_notify = Some(("failed", session.status.filename.clone()));
                let status = session.update(
                    Phase::Failed,
                    Some("Telegram 网页下载未完成，可直接在授权窗口重新点击下载"),
                );
                (true, Some(status))
            }
        }
        _ => (false, None),
    };
    drop(active);
    if let Some(old) = cleanup_stage {
        window::remove_stage_later(old);
    }
    if let Some(stage) = watch_stage {
        spawn_progress_watcher(app.clone(), id.to_owned(), stage);
    }
    if let Some((phase, fname)) = batch_notify {
        window::notify_batch_step(app, id, phase, fname.as_deref());
    }
    if let Some(status) = updated {
        notify(app, status);
    }
    if let Some((_app_handle, manager, session_id)) = auto_accept {
        tauri::async_runtime::spawn(async move {
            let _ = accept(&manager, &session_id).await;
        });
    }
    accepted
}

fn browser_closed(app: &AppHandle, id: &str) {
    let Ok(mut active) = SESSION.lock() else {
        return;
    };
    let Some(session) = active
        .as_mut()
        .filter(|session| session.status.session_id == id)
    else {
        return;
    };
    if !matches!(
        session.status.phase,
        Phase::Waiting | Phase::Downloading | Phase::Saved
    ) {
        return;
    }
    let updated = session.update(
        Phase::Failed,
        Some("Telegram 授权窗口已关闭，可以重新打开原消息"),
    );
    drop(active);
    notify(app, updated);
}

pub(crate) fn status(id: &str) -> Result<CaptureStatus, String> {
    SESSION
        .lock()
        .map_err(|_| UNAVAILABLE)?
        .as_ref()
        .filter(|session| session.status.session_id == id)
        .map(|session| session.status.clone())
        .ok_or_else(|| UNAVAILABLE.into())
}

pub(crate) async fn accept(manager: &SharedManager, id: &str) -> Result<DownloadTask, String> {
    let (app_handle, saving, stage, filename, message, size) = {
        let mut active = SESSION.lock().map_err(|_| UNAVAILABLE)?;
        let session = active
            .as_mut()
            .filter(|session| {
                session.status.session_id == id && session.status.phase == Phase::Ready
            })
            .ok_or("请等待 Telegram 官方网页完成下载")?;
        let stage = session
            .stage
            .file_name()
            .and_then(|name| name.to_str())
            .ok_or(UNAVAILABLE)?
            .to_owned();
        let filename = session.status.filename.clone().ok_or(UNAVAILABLE)?;
        let size = session.status.size.ok_or(UNAVAILABLE)?;
        let saving = session.update(Phase::Saving, None);
        (
            session.app.clone(),
            saving,
            stage,
            filename,
            session.message_url.to_string(),
            size,
        )
    };
    notify(&app_handle, saving);
    let result = manager
        .import_telegram_file(&stage, &filename, &message, size)
        .await;
    let next = if let Ok(mut active) = SESSION.lock() {
        active
            .as_mut()
            .filter(|session| session.status.session_id == id)
            .map(|session| {
                session.recoverable = result.is_err();
                session.update(
                    if result.is_ok() {
                        Phase::Saved
                    } else {
                        Phase::Ready
                    },
                    None,
                )
            })
    } else {
        None
    };
    if let Some(status) = next {
        notify(&app_handle, status);
    }
    window::notify_batch_step(
        &app_handle,
        id,
        if result.is_ok() { "saved" } else { "failed" },
        Some(&filename),
    );
    result
}

pub(crate) fn set_auto_save(id: &str, enabled: bool) -> Result<bool, String> {
    let mut active = SESSION.lock().map_err(|_| UNAVAILABLE)?;
    let session = active
        .as_mut()
        .filter(|session| session.status.session_id == id)
        .ok_or(UNAVAILABLE)?;
    session.auto_save = enabled;
    Ok(session.auto_save)
}

pub(crate) fn close(app: &AppHandle, id: &str) -> Result<(), String> {
    let session = {
        let mut active = SESSION.lock().map_err(|_| UNAVAILABLE)?;
        let Some(session) = active
            .as_ref()
            .filter(|session| session.status.session_id == id)
        else {
            return Ok(());
        };
        if session.status.phase == Phase::Saving {
            return Err("文件正在发布，请稍候".into());
        }
        active.take()
    };
    if let Some(win) = app.get_webview_window(&label(id)) {
        let _ = win.destroy();
    }
    if let Some(session) = session.filter(|session| !session.recoverable) {
        window::remove_stage_later(session.stage);
    }
    Ok(())
}

#[cfg(test)]
mod tests;
