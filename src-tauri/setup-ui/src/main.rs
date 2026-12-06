#![windows_subsystem = "windows"]

mod worker;

use std::cell::RefCell;
use std::collections::VecDeque;
use std::env;
use std::fs;
use std::path::PathBuf;
use std::sync::{Arc, Mutex};

use webview2_com::Microsoft::Web::WebView2::Win32::{
    CreateCoreWebView2EnvironmentWithOptions, ICoreWebView2, ICoreWebView2Controller,
    ICoreWebView2Controller2, ICoreWebView2Environment, COREWEBVIEW2_COLOR,
};
use webview2_com::{
    CreateCoreWebView2ControllerCompletedHandler, CreateCoreWebView2EnvironmentCompletedHandler,
    WebMessageReceivedEventHandler,
};
use windows::core::{w, Interface, BOOL, PCWSTR, PWSTR};
use windows::Win32::Foundation::{COLORREF, HWND, LPARAM, LRESULT, RECT, WPARAM};
use windows::Win32::Graphics::Dwm::{
    DwmExtendFrameIntoClientArea, DwmSetWindowAttribute, DWMWA_USE_IMMERSIVE_DARK_MODE,
    DWMWA_WINDOW_CORNER_PREFERENCE, DWMWCP_ROUND,
};
use windows::Win32::Graphics::Gdi::{CreateSolidBrush, UpdateWindow, HBRUSH};
use windows::Win32::System::Com::{CoInitializeEx, CoUninitialize, COINIT_APARTMENTTHREADED};
use windows::Win32::System::LibraryLoader::GetModuleHandleW;
use windows::Win32::UI::Controls::MARGINS;
use windows::Win32::UI::HiDpi::{
    GetDpiForWindow, SetProcessDpiAwarenessContext, DPI_AWARENESS_CONTEXT_PER_MONITOR_AWARE_V2,
};
use windows::Win32::UI::Input::KeyboardAndMouse::ReleaseCapture;
use windows::Win32::UI::WindowsAndMessaging::{
    CreateWindowExW, DefWindowProcW, DispatchMessageW, GetClientRect, GetMessageW,
    GetSystemMetrics, LoadCursorW, LoadIconW, PostMessageW, PostQuitMessage, RegisterClassExW,
    SendMessageW, SetForegroundWindow, SetWindowPos, ShowWindow, TranslateMessage, CS_HREDRAW,
    CS_VREDRAW, HTCAPTION, IDC_ARROW, MSG, SM_CXSCREEN, SM_CYSCREEN, SWP_NOACTIVATE, SWP_NOMOVE,
    SWP_NOZORDER, SW_MINIMIZE, SW_SHOW, WM_APP, WM_CLOSE, WM_DESTROY, WM_DPICHANGED,
    WM_NCLBUTTONDOWN, WM_SIZE, WNDCLASSEXW, WS_CLIPCHILDREN, WS_MINIMIZEBOX, WS_POPUP, WS_SYSMENU,
};

use worker::{
    launch_installed_app, pick_install_folder, run_install_worker, run_uninstall_worker, to_wide,
    LaunchConfig,
};

const WIN_LOGICAL_WIDTH: i32 = 484;
const WIN_INITIAL_HEIGHT: i32 = 336;
const WM_APP_PUSH_JS: u32 = WM_APP + 10;
const WM_APP_WEB_MSG: u32 = WM_APP + 11;
const FALLBACK_EXIT_CODE: i32 = 42;
const UI_HTML: &str = include_str!("ui.html");

struct AppState {
    hwnd: HWND,
    config: LaunchConfig,
    controller: Option<ICoreWebView2Controller>,
    webview: Option<ICoreWebView2>,
    js_queue: Arc<Mutex<VecDeque<String>>>,
    web_queue: Arc<Mutex<VecDeque<String>>>,
    busy: bool,
    shown: bool,
}

thread_local! {
    static STATE: RefCell<Option<AppState>> = const { RefCell::new(None) };
}

fn scale_px(logical: i32, dpi: u32) -> i32 {
    (((logical as i64 * dpi as i64) + 48) / 96) as i32
}

fn current_dpi(hwnd: HWND) -> u32 {
    let dpi = unsafe { GetDpiForWindow(hwnd) };
    if dpi == 0 {
        96
    } else {
        dpi
    }
}

fn sync_webview_bounds(hwnd: HWND, controller: &ICoreWebView2Controller) {
    let mut rect = RECT::default();
    unsafe {
        if GetClientRect(hwnd, &mut rect).is_ok() {
            let _ = controller.SetBounds(rect);
        }
    }
}

fn resize_window_logical(hwnd: HWND, logical_h: i32) {
    let clamped = logical_h.clamp(240, 560);
    let dpi = current_dpi(hwnd);
    let w_px = scale_px(WIN_LOGICAL_WIDTH, dpi);
    let h_px = scale_px(clamped, dpi);
    unsafe {
        let _ = SetWindowPos(
            hwnd,
            None,
            0,
            0,
            w_px,
            h_px,
            SWP_NOMOVE | SWP_NOZORDER | SWP_NOACTIVATE,
        );
    }
}

fn post_js_string(webview: &ICoreWebView2, msg: &str) {
    let wide = to_wide(msg);
    unsafe {
        let _ = webview.PostWebMessageAsString(PCWSTR(wide.as_ptr()));
    }
}

fn make_emitter(hwnd: HWND, queue: Arc<Mutex<VecDeque<String>>>) -> impl Fn(String) + Send + 'static {
    let raw_hwnd = hwnd.0 as usize;
    move |msg: String| {
        if let Ok(mut q) = queue.lock() {
            q.push_back(msg);
        }
        unsafe {
            let _ = PostMessageW(
                Some(HWND(raw_hwnd as *mut std::ffi::c_void)),
                WM_APP_PUSH_JS,
                WPARAM(0),
                LPARAM(0),
            );
        }
    }
}

fn js_escape(s: &str) -> String {
    let mut out = String::with_capacity(s.len() + 8);
    for ch in s.chars() {
        match ch {
            '\\' => out.push_str("\\\\"),
            '"' => out.push_str("\\\""),
            '\n' => out.push_str("\\n"),
            '\r' => out.push_str("\\r"),
            _ => out.push(ch),
        }
    }
    out
}

fn build_bootstrap_script(cfg: &LaunchConfig) -> String {
    format!(
        "window.__MAOBU_SETUP__={{mode:\"{}\",version:\"{}\",instDir:\"{}\",autoStart:{},desktopShortcut:{},existingVersion:\"{}\",darkMode:{}}};",
        js_escape(&cfg.mode),
        js_escape(&cfg.version),
        js_escape(&cfg.inst_dir),
        if cfg.auto_start { "true" } else { "false" },
        if cfg.desktop_shortcut { "true" } else { "false" },
        js_escape(&cfg.existing_version),
        if cfg.dark_mode { "true" } else { "false" },
    )
}

fn state_hwnd() -> Option<HWND> {
    STATE.with(|cell| cell.try_borrow().ok().and_then(|g| g.as_ref().map(|s| s.hwnd)))
}

fn state_controller() -> Option<ICoreWebView2Controller> {
    STATE.with(|cell| {
        cell.try_borrow()
            .ok()
            .and_then(|g| g.as_ref().and_then(|s| s.controller.clone()))
    })
}

fn state_webview() -> Option<ICoreWebView2> {
    STATE.with(|cell| {
        cell.try_borrow()
            .ok()
            .and_then(|g| g.as_ref().and_then(|s| s.webview.clone()))
    })
}

fn state_is_busy() -> bool {
    STATE.with(|cell| {
        cell.try_borrow()
            .ok()
            .and_then(|g| g.as_ref().map(|s| s.busy))
            .unwrap_or(false)
    })
}

fn handle_web_message(raw: &str) {
    let parts: Vec<&str> = raw.split('|').collect();
    let cmd = parts.first().copied().unwrap_or("");

    match cmd {
        "ready" | "resize" => {
            let mut target_h = WIN_INITIAL_HEIGHT;
            if let Some(h_str) = parts.get(1) {
                if let Ok(h) = h_str.parse::<i32>() {
                    target_h = h;
                }
            }
            if cmd == "ready" {
                STATE.with(|cell| {
                    if let Ok(mut g) = cell.try_borrow_mut() {
                        if let Some(st) = g.as_mut() {
                            st.shown = true;
                        }
                    }
                });
            }
            if let Some(hwnd) = state_hwnd() {
                resize_window_logical(hwnd, target_h);
                if let Some(ctrl) = state_controller() {
                    sync_webview_bounds(hwnd, &ctrl);
                }
            }
        }
        "drag" => {
            if let Some(hwnd) = state_hwnd() {
                unsafe {
                    let _ = ReleaseCapture();
                    SendMessageW(
                        hwnd,
                        WM_NCLBUTTONDOWN,
                        Some(WPARAM(HTCAPTION as usize)),
                        Some(LPARAM(0)),
                    );
                }
            }
        }
        "minimize" => {
            if let Some(hwnd) = state_hwnd() {
                unsafe {
                    let _ = ShowWindow(hwnd, SW_MINIMIZE);
                }
            }
        }
        "close" => {
            if !state_is_busy() {
                if let Some(hwnd) = state_hwnd() {
                    unsafe {
                        let _ = PostMessageW(Some(hwnd), WM_CLOSE, WPARAM(0), LPARAM(0));
                    }
                }
            }
        }
        "browse" => {
            if let Some(hwnd) = state_hwnd() {
                if let Some(folder) = pick_install_folder(hwnd) {
                    if let Some(wv) = state_webview() {
                        post_js_string(&wv, &format!("dir|{folder}"));
                    }
                }
            }
        }
        "start_install" => {
            let auto_start = parts.get(1).copied().unwrap_or("1") != "0";
            let desktop = parts.get(2).copied().unwrap_or("1") != "0";
            let inst_dir = parts.get(3).copied().unwrap_or("").to_string();
            let job = STATE.with(|cell| {
                let mut g = cell.try_borrow_mut().ok()?;
                let st = g.as_mut()?;
                if st.busy {
                    return None;
                }
                st.busy = true;
                let emit = make_emitter(st.hwnd, Arc::clone(&st.js_queue));
                let worker_exe = st.config.worker_exe.clone();
                let final_dir = if inst_dir.is_empty() {
                    st.config.inst_dir.clone()
                } else {
                    inst_dir
                };
                Some((worker_exe, final_dir, emit))
            });
            if let Some((worker_exe, final_dir, emit)) = job {
                run_install_worker(worker_exe, final_dir, auto_start, desktop, emit);
            }
        }
        "start_uninstall" => {
            let delete_data = parts.get(1).copied().unwrap_or("0") == "1";
            let job = STATE.with(|cell| {
                let mut g = cell.try_borrow_mut().ok()?;
                let st = g.as_mut()?;
                if st.busy {
                    return None;
                }
                st.busy = true;
                let emit = make_emitter(st.hwnd, Arc::clone(&st.js_queue));
                let worker_exe = st.config.worker_exe.clone();
                Some((worker_exe, emit))
            });
            if let Some((worker_exe, emit)) = job {
                run_uninstall_worker(worker_exe, delete_data, emit);
            }
        }
        "launch" => {
            let dir = parts.get(1).copied().unwrap_or("").to_string();
            let fallback_dir = STATE.with(|cell| {
                cell.try_borrow()
                    .ok()
                    .and_then(|g| g.as_ref().map(|s| s.config.inst_dir.clone()))
                    .unwrap_or_default()
            });
            let target = if dir.is_empty() { fallback_dir } else { dir };
            launch_installed_app(&target);
            if let Some(hwnd) = state_hwnd() {
                unsafe {
                    let _ = PostMessageW(Some(hwnd), WM_CLOSE, WPARAM(0), LPARAM(0));
                }
            }
        }
        _ => {}
    }
}

unsafe extern "system" fn wnd_proc(
    hwnd: HWND,
    msg: u32,
    wparam: WPARAM,
    lparam: LPARAM,
) -> LRESULT {
    match msg {
        WM_SIZE => {
            if let Some(ctrl) = state_controller() {
                sync_webview_bounds(hwnd, &ctrl);
            }
            LRESULT(0)
        }
        WM_DPICHANGED => {
            let suggested = lparam.0 as *const RECT;
            if !suggested.is_null() {
                let r = *suggested;
                let _ = SetWindowPos(
                    hwnd,
                    None,
                    r.left,
                    r.top,
                    r.right - r.left,
                    r.bottom - r.top,
                    SWP_NOZORDER | SWP_NOACTIVATE,
                );
            }
            LRESULT(0)
        }
        WM_APP_WEB_MSG => {
            let pending: Vec<String> = STATE.with(|cell| {
                let mut items = Vec::new();
                if let Ok(g) = cell.try_borrow() {
                    if let Some(st) = g.as_ref() {
                        if let Ok(mut q) = st.web_queue.lock() {
                            while let Some(item) = q.pop_front() {
                                items.push(item);
                            }
                        }
                    }
                }
                items
            });
            for item in pending {
                handle_web_message(&item);
            }
            LRESULT(0)
        }
        WM_APP_PUSH_JS => {
            let (pending, wv) = STATE.with(|cell| {
                let mut items = Vec::new();
                let mut wv_clone = None;
                if let Ok(mut g) = cell.try_borrow_mut() {
                    if let Some(st) = g.as_mut() {
                        if let Ok(mut q) = st.js_queue.lock() {
                            while let Some(item) = q.pop_front() {
                                if item.starts_with("done|") || item.starts_with("error|") {
                                    st.busy = false;
                                }
                                items.push(item);
                            }
                        }
                        wv_clone = st.webview.clone();
                    }
                }
                (items, wv_clone)
            });
            if let Some(wv) = wv {
                for item in pending {
                    post_js_string(&wv, &item);
                }
            }
            LRESULT(0)
        }
        WM_CLOSE => {
            if state_is_busy() {
                return LRESULT(0);
            }
            DefWindowProcW(hwnd, msg, wparam, lparam)
        }
        WM_DESTROY => {
            PostQuitMessage(0);
            LRESULT(0)
        }
        _ => DefWindowProcW(hwnd, msg, wparam, lparam),
    }
}

fn create_window(cfg: &LaunchConfig) -> Result<HWND, i32> {
    unsafe {
        let _ = SetProcessDpiAwarenessContext(DPI_AWARENESS_CONTEXT_PER_MONITOR_AWARE_V2);
        let hinstance = GetModuleHandleW(None).map_err(|_| FALLBACK_EXIT_CODE)?;
        let class_name = w!("MaobuFetchSetupUIWindow");
        let bg_color = if cfg.dark_mode {
            COLORREF(0x001D_1918) // #18191d in BGR
        } else {
            COLORREF(0x00FB_FAFA) // #fafafb in BGR
        };
        let bg_brush: HBRUSH = CreateSolidBrush(bg_color);
        let app_icon = LoadIconW(Some(hinstance.into()), PCWSTR(1 as *const u16)).unwrap_or_default();

        let wc = WNDCLASSEXW {
            cbSize: std::mem::size_of::<WNDCLASSEXW>() as u32,
            style: CS_HREDRAW | CS_VREDRAW,
            lpfnWndProc: Some(wnd_proc),
            hInstance: hinstance.into(),
            hIcon: app_icon,
            hIconSm: app_icon,
            hCursor: LoadCursorW(None, IDC_ARROW).unwrap_or_default(),
            hbrBackground: bg_brush,
            lpszClassName: class_name,
            ..Default::default()
        };
        if RegisterClassExW(&wc) == 0 {
            return Err(FALLBACK_EXIT_CODE);
        }

        let title = if cfg.mode == "uninstall" {
            to_wide("卸载 猫步下载器")
        } else {
            to_wide("猫步下载器 安装程序")
        };

        let hwnd = CreateWindowExW(
            Default::default(),
            class_name,
            PCWSTR(title.as_ptr()),
            WS_POPUP | WS_CLIPCHILDREN | WS_MINIMIZEBOX | WS_SYSMENU,
            0,
            0,
            WIN_LOGICAL_WIDTH,
            WIN_INITIAL_HEIGHT,
            None,
            None,
            Some(hinstance.into()),
            None,
        )
        .map_err(|_| FALLBACK_EXIT_CODE)?;

        let dpi = current_dpi(hwnd);
        let w_px = scale_px(WIN_LOGICAL_WIDTH, dpi);
        let h_px = scale_px(WIN_INITIAL_HEIGHT, dpi);
        let scr_w = GetSystemMetrics(SM_CXSCREEN);
        let scr_h = GetSystemMetrics(SM_CYSCREEN);
        let pos_x = ((scr_w - w_px) / 2).max(0);
        let pos_y = ((scr_h - h_px) / 2).max(0);
        let _ = SetWindowPos(hwnd, None, pos_x, pos_y, w_px, h_px, SWP_NOZORDER);

        let dark_val: BOOL = if cfg.dark_mode { BOOL(1) } else { BOOL(0) };
        let _ = DwmSetWindowAttribute(
            hwnd,
            DWMWA_USE_IMMERSIVE_DARK_MODE,
            &dark_val as *const BOOL as *const std::ffi::c_void,
            std::mem::size_of::<BOOL>() as u32,
        );
        let corner = DWMWCP_ROUND;
        let _ = DwmSetWindowAttribute(
            hwnd,
            DWMWA_WINDOW_CORNER_PREFERENCE,
            &corner as *const _ as *const std::ffi::c_void,
            std::mem::size_of_val(&corner) as u32,
        );
        let margins = MARGINS {
            cxLeftWidth: 0,
            cxRightWidth: 0,
            cyTopHeight: 0,
            cyBottomHeight: 1,
        };
        let _ = DwmExtendFrameIntoClientArea(hwnd, &margins);

        Ok(hwnd)
    }
}

fn init_webview(
    hwnd: HWND,
    cfg: &LaunchConfig,
    user_data_dir: &PathBuf,
    web_queue: Arc<Mutex<VecDeque<String>>>,
) -> Result<(ICoreWebView2Controller, ICoreWebView2), i32> {
    let ud_wide = to_wide(&user_data_dir.to_string_lossy());
    let env_slot: Arc<Mutex<Option<ICoreWebView2Environment>>> = Arc::new(Mutex::new(None));
    let env_slot_cb = Arc::clone(&env_slot);
    CreateCoreWebView2EnvironmentCompletedHandler::wait_for_async_operation(
        Box::new(move |handler| unsafe {
            CreateCoreWebView2EnvironmentWithOptions(
                PCWSTR::null(),
                PCWSTR(ud_wide.as_ptr()),
                None,
                &handler,
            )
            .map_err(webview2_com::Error::WindowsError)
        }),
        Box::new(move |hr, env| {
            hr?;
            if let Ok(mut guard) = env_slot_cb.lock() {
                *guard = env;
            }
            Ok(())
        }),
    )
    .map_err(|_| FALLBACK_EXIT_CODE)?;

    let env_obj = env_slot
        .lock()
        .ok()
        .and_then(|mut g| g.take())
        .ok_or(FALLBACK_EXIT_CODE)?;

    let ctrl_slot: Arc<Mutex<Option<ICoreWebView2Controller>>> = Arc::new(Mutex::new(None));
    let ctrl_slot_cb = Arc::clone(&ctrl_slot);
    let env_clone = env_obj.clone();
    CreateCoreWebView2ControllerCompletedHandler::wait_for_async_operation(
        Box::new(move |handler| unsafe {
            env_clone
                .CreateCoreWebView2Controller(hwnd, &handler)
                .map_err(webview2_com::Error::WindowsError)
        }),
        Box::new(move |hr, ctrl| {
            hr?;
            if let Ok(mut guard) = ctrl_slot_cb.lock() {
                *guard = ctrl;
            }
            Ok(())
        }),
    )
    .map_err(|_| FALLBACK_EXIT_CODE)?;

    let controller = ctrl_slot
        .lock()
        .ok()
        .and_then(|mut g| g.take())
        .ok_or(FALLBACK_EXIT_CODE)?;

    let webview = unsafe { controller.CoreWebView2() }.map_err(|_| FALLBACK_EXIT_CODE)?;

    unsafe {
        if let Ok(settings) = webview.Settings() {
            let _ = settings.SetAreDefaultContextMenusEnabled(false);
            let _ = settings.SetAreDevToolsEnabled(false);
            let _ = settings.SetIsStatusBarEnabled(false);
            let _ = settings.SetIsZoomControlEnabled(false);
        }

        let mut token = 0i64;
        let raw_hwnd = hwnd.0 as usize;
        let handler = WebMessageReceivedEventHandler::create(Box::new(move |_, args| {
            if let Some(args) = args {
                let mut raw = PWSTR::null();
                if args.TryGetWebMessageAsString(&mut raw).is_ok() {
                    if let Ok(msg) = raw.to_string() {
                        if let Ok(mut q) = web_queue.lock() {
                            q.push_back(msg);
                        }
                        let _ = PostMessageW(
                            Some(HWND(raw_hwnd as *mut std::ffi::c_void)),
                            WM_APP_WEB_MSG,
                            WPARAM(0),
                            LPARAM(0),
                        );
                    }
                    windows::Win32::System::Com::CoTaskMemFree(Some(
                        raw.0 as *const std::ffi::c_void,
                    ));
                }
            }
            Ok(())
        }));
        let _ = webview.add_WebMessageReceived(&handler, &mut token);

        if let Ok(ctrl2) = controller.cast::<ICoreWebView2Controller2>() {
            let bg = if cfg.dark_mode {
                COREWEBVIEW2_COLOR {
                    A: 255,
                    R: 0x18,
                    G: 0x19,
                    B: 0x1D,
                }
            } else {
                COREWEBVIEW2_COLOR {
                    A: 255,
                    R: 0xFA,
                    G: 0xFA,
                    B: 0xFB,
                }
            };
            let _ = ctrl2.SetDefaultBackgroundColor(bg);
        }

        sync_webview_bounds(hwnd, &controller);
        let _ = controller.SetIsVisible(true);

        let bootstrap = build_bootstrap_script(cfg);
        let bootstrap_wide = to_wide(&bootstrap);
        let _ = webview.AddScriptToExecuteOnDocumentCreated(
            PCWSTR(bootstrap_wide.as_ptr()),
            None,
        );
    }

    Ok((controller, webview))
}

fn main() {
    let cfg = LaunchConfig::from_args();
    let user_data_dir = env::temp_dir().join(format!("maobu-setup-wv2-{}", std::process::id()));

    let exit_code = (|| -> Result<(), i32> {
        unsafe {
            let _ = CoInitializeEx(None, COINIT_APARTMENTTHREADED);
        }
        let hwnd = create_window(&cfg)?;
        let queue = Arc::new(Mutex::new(VecDeque::new()));
        let web_queue = Arc::new(Mutex::new(VecDeque::new()));
        STATE.with(|cell| {
            if let Ok(mut g) = cell.try_borrow_mut() {
                *g = Some(AppState {
                    hwnd,
                    config: cfg.clone(),
                    controller: None,
                    webview: None,
                    js_queue: Arc::clone(&queue),
                    web_queue: Arc::clone(&web_queue),
                    busy: false,
                    shown: true,
                });
            }
        });

        let (controller, webview) = init_webview(hwnd, &cfg, &user_data_dir, Arc::clone(&web_queue))?;
        let wv_nav = webview.clone();
        STATE.with(|cell| {
            if let Ok(mut g) = cell.try_borrow_mut() {
                if let Some(st) = g.as_mut() {
                    st.controller = Some(controller);
                    st.webview = Some(webview);
                }
            }
        });

        // 立即以匹配主题底色前置显示窗口，避免隐藏态下 Chromium 暂停 rAF 导致窗口永不显示
        unsafe {
            let _ = ShowWindow(hwnd, SW_SHOW);
            let _ = UpdateWindow(hwnd);
            let _ = SetForegroundWindow(hwnd);
            let html_wide = to_wide(UI_HTML);
            wv_nav
                .NavigateToString(PCWSTR(html_wide.as_ptr()))
                .map_err(|_| FALLBACK_EXIT_CODE)?;
        }

        let mut msg = MSG::default();
        unsafe {
            while GetMessageW(&mut msg, None, 0, 0).as_bool() {
                let _ = TranslateMessage(&msg);
                DispatchMessageW(&msg);
            }
            STATE.with(|cell| {
                if let Ok(mut g) = cell.try_borrow_mut() {
                    *g = None;
                }
            });
            CoUninitialize();
        }
        Ok(())
    })();

    let _ = fs::remove_dir_all(&user_data_dir);
    if let Err(code) = exit_code {
        std::process::exit(code);
    }
}
