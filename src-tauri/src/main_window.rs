//! 主窗口生命周期、静默懒创建与托盘休眠/内存回收控制。
//!
//! 设计目标：
//! - 静默自启（`--autostart` / `start_minimized`）且未启用剪贴板监视时，不预创建
//!   `main` WebView2 窗口，后台仅保留 Rust 单进程（~25–45 MB），杜绝常驻 6 个
//!   `msedgewebview2.exe` 进程占用 ~280 MB 内存。
//! - 隐藏到托盘时立即释放 Acrylic 透明合成层；延迟后通过 Windows 原生
//!   `ICoreWebView2_3::TrySuspend` 挂起渲染器与 JS/GPU 定时器；若无未保存弹窗且
//!   未启用剪贴板监视，在宽限期后销毁隐藏的主窗口彻底回收 WebView2 进程树。
//! - 任何需要唤起主窗口的入口（托盘点击、单实例重开、深链、浏览器扩展 `/v1/focus`、
//!   通知“查看详情”、进度悬浮窗“打开主窗口”）统一调用本模块，自动按需重建并传递待处理意图。

use crate::manager::{redact_sensitive, SharedManager};
use serde::Serialize;
use std::sync::{
    atomic::{AtomicBool, AtomicU64, Ordering},
    Arc, Mutex as StdMutex,
};
use std::time::Duration;
use tauri::{AppHandle, Emitter, Manager, WebviewUrl, WebviewWindow, WebviewWindowBuilder};
use tokio::sync::Mutex as AsyncMutex;

pub const MAIN_LABEL: &str = "main";

/// 普通模式下隐藏到托盘后触发 `TrySuspend` 的宽限时间。
const SUSPEND_DELAY_NORMAL: Duration = Duration::from_secs(5);
/// 普通模式下隐藏到托盘且无未保存弹窗时，销毁隐藏主窗口回收 WebView2 进程树的宽限时间。
const RECLAIM_DELAY_NORMAL: Duration = Duration::from_secs(30);
/// 低内存模式下隐藏到托盘后快速回收隐藏主窗口的宽限时间。
const RECLAIM_DELAY_LOW_MEMORY: Duration = Duration::from_secs(5);

#[derive(Clone, Debug, Default, Serialize, PartialEq, Eq)]
pub struct PendingMainIntent {
    pub focus_task_id: Option<String>,
    pub deep_link_url: Option<String>,
}

/// 进程级主窗口状态：管理懒创建互斥、隐藏/休眠代际号、待投递意图与退出守卫。
pub struct MainWindowState {
    create_lock: AsyncMutex<()>,
    hide_generation: AtomicU64,
    suspended: AtomicBool,
    pending: StdMutex<PendingMainIntent>,
}

impl Default for MainWindowState {
    fn default() -> Self {
        Self {
            create_lock: AsyncMutex::new(()),
            hide_generation: AtomicU64::new(0),
            suspended: AtomicBool::new(false),
            pending: StdMutex::new(PendingMainIntent::default()),
        }
    }
}

impl MainWindowState {
    pub fn record_focus_task(&self, task_id: String) {
        if let Ok(mut guard) = self.pending.lock() {
            guard.focus_task_id = Some(task_id);
        }
    }

    pub fn record_deep_link(&self, url: String) {
        if let Ok(mut guard) = self.pending.lock() {
            guard.deep_link_url = Some(url);
        }
    }

    pub fn drain_pending(&self) -> PendingMainIntent {
        if let Ok(mut guard) = self.pending.lock() {
            std::mem::take(&mut *guard)
        } else {
            PendingMainIntent::default()
        }
    }

    fn cancel_hide_timers(&self) -> u64 {
        self.hide_generation.fetch_add(1, Ordering::AcqRel) + 1
    }

    fn current_generation(&self) -> u64 {
        self.hide_generation.load(Ordering::Acquire)
    }
}

/// 纯函数：判断冷启动时是否应立即创建 `main` WebView2 窗口。
///
/// - 正常启动（非静默）：立即创建并显示。
/// - 静默启动（`--autostart` 或 `start_minimized`）：仅当开启前端剪贴板监视时预创建隐藏窗口；
///   否则零 WebView2 懒启动，待用户主动唤起主界面时再创建。
pub fn should_create_on_startup(is_silent: bool, clipboard_monitor: bool) -> bool {
    !is_silent || clipboard_monitor
}

/// 纯函数：判定隐藏到托盘后的内存回收策略。
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum HideReclaimPolicy {
    /// 开启了前端剪贴板监视：不能挂起或销毁 WebView2，只释放磨砂特效。
    KeepAliveForClipboard,
    /// 低内存模式且无未保存弹窗：短暂宽限后直接销毁隐藏窗口以彻底释放 WebView2。
    DestroyAfter(Duration),
    /// 普通模式且无未保存弹窗：先 `TrySuspend` 停 CPU，宽限后销毁窗口彻底释放 WebView2。
    SuspendThenDestroy {
        suspend_after: Duration,
        destroy_after: Duration,
    },
    /// 存在未保存弹窗（例如新建任务/设置弹窗打开）：仅 `TrySuspend`，绝不销毁以免丢失用户输入。
    SuspendOnly(Duration),
}

pub fn compute_hide_reclaim_policy(
    clipboard_monitor: bool,
    low_memory_mode: bool,
    destroyable: bool,
) -> HideReclaimPolicy {
    if clipboard_monitor {
        return HideReclaimPolicy::KeepAliveForClipboard;
    }
    if !destroyable {
        return HideReclaimPolicy::SuspendOnly(if low_memory_mode {
            RECLAIM_DELAY_LOW_MEMORY
        } else {
            SUSPEND_DELAY_NORMAL
        });
    }
    if low_memory_mode {
        HideReclaimPolicy::DestroyAfter(RECLAIM_DELAY_LOW_MEMORY)
    } else {
        HideReclaimPolicy::SuspendThenDestroy {
            suspend_after: SUSPEND_DELAY_NORMAL,
            destroy_after: RECLAIM_DELAY_NORMAL,
        }
    }
}

/// 在 `setup()` 阶段同步创建主窗口（仅在非静默或启用剪贴板监视时调用）。
pub fn create_on_startup(app: &AppHandle, visible: bool) -> Result<WebviewWindow, String> {
    build_main_window(app, visible)
}

fn build_main_window(app: &AppHandle, visible: bool) -> Result<WebviewWindow, String> {
    if let Some(existing) = app.get_webview_window(MAIN_LABEL) {
        return Ok(existing);
    }
    let window = if let Some(cfg) = app
        .config()
        .app
        .windows
        .iter()
        .find(|w| w.label == MAIN_LABEL)
        .cloned()
    {
        let mut cfg = cfg;
        cfg.create = true;
        cfg.visible = visible;
        WebviewWindowBuilder::from_config(app, &cfg)
            .map_err(|e| format!("初始化主窗口配置失败：{e}"))?
            .build()
            .map_err(|e| format!("创建主窗口失败：{e}"))?
    } else {
        WebviewWindowBuilder::new(app, MAIN_LABEL, WebviewUrl::App("index.html".into()))
            .title("猫步下载器 · Maobu Fetch")
            .inner_size(1024.0, 720.0)
            .min_inner_size(780.0, 540.0)
            .center()
            .decorations(false)
            .transparent(true)
            .resizable(true)
            .visible(visible)
            .disable_drag_drop_handler()
            .build()
            .map_err(|e| format!("创建主窗口失败：{e}"))?
    };
    Ok(window)
}

/// 异步确保主窗口存在：若不存在则在阻塞工作线程上创建，避免在 Windows UI 事件线程上死锁 WebView2。
pub async fn ensure_main_window(
    app: &AppHandle,
    visible: bool,
) -> Result<(WebviewWindow, bool), String> {
    if let Some(existing) = app.get_webview_window(MAIN_LABEL) {
        return Ok((existing, false));
    }
    let state = app.try_state::<Arc<MainWindowState>>().map(|s| s.inner().clone());
    let _guard = match &state {
        Some(s) => Some(s.create_lock.lock().await),
        None => None,
    };
    if let Some(existing) = app.get_webview_window(MAIN_LABEL) {
        return Ok((existing, false));
    }
    let app_clone = app.clone();
    let window = tokio::task::spawn_blocking(move || build_main_window(&app_clone, visible))
        .await
        .map_err(|e| format!("创建主窗口后台任务失败：{e}"))??;
    if let Some(s) = &state {
        s.suspended.store(false, Ordering::Release);
    }
    Ok((window, true))
}

/// 唤醒并置顶显示主窗口（若主窗口尚未创建或已回收，则按需创建）。
///
/// 可附带待定位任务 ID 或深链 URL：
/// - 若主窗口已存在：恢复 WebView2、显示置顶并直接派发事件；
/// - 若主窗口为本次新建：将意图暂存到 `MainWindowState`，待前端挂载监听后通过
///   `main_window_drain_pending` 消费，避免冷启动丢事件。
pub async fn show_or_create(
    app: &AppHandle,
    focus_task_id: Option<String>,
    deep_link_url: Option<String>,
) -> Result<(), String> {
    let state = app.try_state::<Arc<MainWindowState>>().map(|s| s.inner().clone());
    if let Some(s) = &state {
        s.cancel_hide_timers();
    }

    let (window, newly_created) = ensure_main_window(app, true).await?;
    if let Some(s) = &state {
        resume_webview(&window, s);
    }
    crate::bring_window_to_front(&window);

    if newly_created {
        if let Some(s) = &state {
            if let Some(task_id) = focus_task_id {
                s.record_focus_task(task_id);
            }
            if let Some(url) = deep_link_url {
                s.record_deep_link(url);
            }
        }
    } else {
        // 通知前端重新应用磨砂/主题外观（隐藏到托盘时可能已释放 Acrylic 合成层）。
        let _ = window.emit("main-window-restored", ());
        if let Some(task_id) = focus_task_id {
            let _ = app.emit_to(MAIN_LABEL, "notification-focus-task", task_id);
        }
        if let Some(url) = deep_link_url {
            let _ = app.emit_to(
                MAIN_LABEL,
                "deep-link-received",
                serde_json::json!({
                    "action": "add",
                    "url": url,
                    "count": serde_json::Value::Null
                }),
            );
        }
    }
    Ok(())
}

/// 非阻塞唤起主窗口的便捷入口（适用于托盘回调、单实例转发、桥接请求等同步上下文）。
pub fn spawn_show_or_create(
    app: AppHandle,
    focus_task_id: Option<String>,
    deep_link_url: Option<String>,
) {
    tauri::async_runtime::spawn(async move {
        if let Err(error) = show_or_create(&app, focus_task_id, deep_link_url).await {
            tracing::warn!(reason = %redact_sensitive(&error), "唤起主窗口失败");
        }
    });
}

/// 当用户在托盘开启剪贴板监视且主窗口尚不存在时，按需创建隐藏主窗口承载剪贴板监听。
pub fn spawn_ensure_hidden_for_clipboard(app: AppHandle) {
    tauri::async_runtime::spawn(async move {
        if let Err(error) = ensure_main_window(&app, false).await {
            tracing::warn!(reason = %redact_sensitive(&error), "创建隐藏主窗口以启用剪贴板监视失败");
        }
    });
}

/// 将主窗口隐藏到托盘，并按当前策略释放 Acrylic 特效、挂起或回收 WebView2 进程树。
pub async fn hide_to_tray(app: &AppHandle, destroyable: bool) -> Result<(), String> {
    let Some(window) = app.get_webview_window(MAIN_LABEL) else {
        return Ok(());
    };
    let Some(state) = app.try_state::<Arc<MainWindowState>>().map(|s| s.inner().clone()) else {
        let _ = window.hide();
        return Ok(());
    };
    let generation = state.cancel_hide_timers();

    // 隐藏前立即清除 Acrylic 透明层，释放 DWM/GPU 合成表面内存。
    #[cfg(desktop)]
    let _ = window.set_effects(None);
    let _ = window.hide();

    let (clipboard_monitor, low_memory_mode) = if let Some(manager) = app.try_state::<SharedManager>()
    {
        let settings = manager.settings().await;
        (settings.clipboard_monitor, settings.low_memory_mode)
    } else {
        (false, false)
    };

    let policy = compute_hide_reclaim_policy(clipboard_monitor, low_memory_mode, destroyable);
    match policy {
        HideReclaimPolicy::KeepAliveForClipboard => return Ok(()),
        HideReclaimPolicy::SuspendOnly(delay) => {
            spawn_suspend_or_reclaim(app.clone(), state, generation, Some(delay), None);
        }
        HideReclaimPolicy::DestroyAfter(delay) => {
            spawn_suspend_or_reclaim(app.clone(), state, generation, None, Some(delay));
        }
        HideReclaimPolicy::SuspendThenDestroy {
            suspend_after,
            destroy_after,
        } => {
            spawn_suspend_or_reclaim(
                app.clone(),
                state,
                generation,
                Some(suspend_after),
                Some(destroy_after),
            );
        }
    }
    Ok(())
}

fn spawn_suspend_or_reclaim(
    app: AppHandle,
    state: Arc<MainWindowState>,
    generation: u64,
    suspend_after: Option<Duration>,
    destroy_after: Option<Duration>,
) {
    tauri::async_runtime::spawn(async move {
        let mut elapsed = Duration::ZERO;
        if let Some(delay) = suspend_after {
            tokio::time::sleep(delay).await;
            elapsed = delay;
            if !still_hidden_for_generation(&app, &state, generation).await {
                return;
            }
            if let Some(window) = app.get_webview_window(MAIN_LABEL) {
                suspend_webview(&window, &state);
            }
        }
        if let Some(total_delay) = destroy_after {
            let remaining = total_delay.saturating_sub(elapsed);
            if !remaining.is_zero() {
                tokio::time::sleep(remaining).await;
            }
            if !still_hidden_for_generation(&app, &state, generation).await {
                return;
            }
            if let Some(window) = app.get_webview_window(MAIN_LABEL) {
                tracing::info!("主窗口在托盘空闲超时，销毁隐藏 WebView2 以彻底释放后台内存");
                let _ = window.destroy();
                state.suspended.store(false, Ordering::Release);
            }
        }
    });
}

async fn still_hidden_for_generation(
    app: &AppHandle,
    state: &MainWindowState,
    generation: u64,
) -> bool {
    if state.current_generation() != generation {
        return false;
    }
    if let Some(manager) = app.try_state::<SharedManager>() {
        if manager.is_shutting_down() || manager.settings().await.clipboard_monitor {
            return false;
        }
    }
    app.get_webview_window(MAIN_LABEL)
        .and_then(|window| window.is_visible().ok())
        .is_some_and(|visible| !visible)
}

#[cfg(windows)]
fn suspend_webview(window: &WebviewWindow, state: &Arc<MainWindowState>) {
    use webview2_com::{Microsoft::Web::WebView2::Win32::ICoreWebView2_3, TrySuspendCompletedHandler};
    use windows_core::Interface;

    let flag = state.clone();
    let _ = window.with_webview(move |web| {
        let result: windows_core::Result<()> = (|| unsafe {
            let core = web.controller().CoreWebView2()?;
            let core3: ICoreWebView2_3 = core.cast()?;
            let handler = TrySuspendCompletedHandler::create(Box::new(move |hr, is_successful| {
                if hr.is_ok() && is_successful {
                    flag.suspended.store(true, Ordering::Release);
                    tracing::debug!("WebView2 主窗口已进入 TrySuspend 后台休眠");
                }
                Ok(())
            }));
            core3.TrySuspend(&handler)
        })();
        if let Err(error) = result {
            tracing::debug!(reason = %error, "WebView2 TrySuspend 跳过");
        }
    });
}

#[cfg(not(windows))]
fn suspend_webview(_window: &WebviewWindow, _state: &Arc<MainWindowState>) {}

#[cfg(windows)]
fn resume_webview(window: &WebviewWindow, state: &Arc<MainWindowState>) {
    use webview2_com::Microsoft::Web::WebView2::Win32::ICoreWebView2_3;
    use windows_core::Interface;

    if !state.suspended.swap(false, Ordering::AcqRel) {
        return;
    }
    let _ = window.with_webview(|web| {
        let result: windows_core::Result<()> = (|| unsafe {
            let core = web.controller().CoreWebView2()?;
            let core3: ICoreWebView2_3 = core.cast()?;
            core3.Resume()
        })();
        if let Err(error) = result {
            tracing::debug!(reason = %error, "WebView2 Resume 跳过");
        }
    });
}

#[cfg(not(windows))]
fn resume_webview(_window: &WebviewWindow, _state: &Arc<MainWindowState>) {}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn silent_startup_skips_main_webview_unless_clipboard_monitor_enabled() {
        assert!(should_create_on_startup(false, false));
        assert!(should_create_on_startup(false, true));
        assert!(!should_create_on_startup(true, false));
        assert!(should_create_on_startup(true, true));
    }

    #[test]
    fn hide_reclaim_policy_respects_clipboard_low_memory_and_unsaved_modals() {
        assert_eq!(
            compute_hide_reclaim_policy(true, false, true),
            HideReclaimPolicy::KeepAliveForClipboard
        );
        assert_eq!(
            compute_hide_reclaim_policy(true, true, true),
            HideReclaimPolicy::KeepAliveForClipboard
        );
        assert_eq!(
            compute_hide_reclaim_policy(false, true, true),
            HideReclaimPolicy::DestroyAfter(RECLAIM_DELAY_LOW_MEMORY)
        );
        assert_eq!(
            compute_hide_reclaim_policy(false, false, true),
            HideReclaimPolicy::SuspendThenDestroy {
                suspend_after: SUSPEND_DELAY_NORMAL,
                destroy_after: RECLAIM_DELAY_NORMAL,
            }
        );
        assert_eq!(
            compute_hide_reclaim_policy(false, false, false),
            HideReclaimPolicy::SuspendOnly(SUSPEND_DELAY_NORMAL)
        );
        assert_eq!(
            compute_hide_reclaim_policy(false, true, false),
            HideReclaimPolicy::SuspendOnly(RECLAIM_DELAY_LOW_MEMORY)
        );
    }

    #[test]
    fn pending_intent_records_and_drains_once() {
        let state = MainWindowState::default();
        state.record_focus_task("task-42".into());
        state.record_deep_link("https://example.com/a.zip".into());
        let first = state.drain_pending();
        assert_eq!(first.focus_task_id.as_deref(), Some("task-42"));
        assert_eq!(
            first.deep_link_url.as_deref(),
            Some("https://example.com/a.zip")
        );
        let second = state.drain_pending();
        assert_eq!(second, PendingMainIntent::default());
    }
}
