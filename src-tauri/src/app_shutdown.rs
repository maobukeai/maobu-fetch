use crate::manager::{redact_sensitive, SharedManager};
use std::sync::{atomic::{AtomicBool, Ordering}, Arc};
use tauri::{AppHandle, Emitter, Manager, RunEvent};

pub(crate) fn handler() -> impl FnMut(&AppHandle, RunEvent) {
    let started = Arc::new(AtomicBool::new(false));
    let ready = Arc::new(AtomicBool::new(false));
    move |app, event| {
        let RunEvent::ExitRequested { api, code, .. } = event else { return; };
        if ready.load(Ordering::Acquire) { return; }
        // `code.is_none()` 表示最后一个窗口被关闭/销毁（例如托盘零窗口内存回收），
        // 并非显式调用 `app.exit(...)`；阻止退出以保持系统托盘后台常驻。
        if code.is_none() {
            api.prevent_exit();
            return;
        }
        let Some(manager) = app.try_state::<SharedManager>() else { return; };
        api.prevent_exit();
        if started.swap(true, Ordering::AcqRel) { return; }
        tauri::async_runtime::spawn(shutdown(
            app.clone(), manager.inner().clone(), started.clone(), ready.clone(), code.unwrap_or(0),
        ));
    }
}

async fn shutdown(app: AppHandle, manager: SharedManager,
    started: Arc<AtomicBool>, ready: Arc<AtomicBool>, code: i32) {
    crate::lan_drop::stop();
    match manager.shutdown_bt().await {
        Ok(()) => {
            ready.store(true, Ordering::Release);
            app.exit(code);
        }
        Err(error) => {
            started.store(false, Ordering::Release);
            let _ = crate::main_window::show_or_create(&app, None, None).await;
            let _ = app.emit("shutdown-error", format!("退出前保存下载状态失败，程序保持运行：{}", redact_sensitive(&error)));
        }
    }
}
