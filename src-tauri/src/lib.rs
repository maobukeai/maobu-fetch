mod app_shutdown;
mod autostart;
mod baidupan;
mod bridge;
mod bt;
mod cache;
pub mod cli;
mod cloud_pagination;
pub(crate) mod cloud_request;
mod deep_link;
mod desktop_completion;
pub mod file_assoc;
mod fxembed;
mod lan_drop;
mod logging;
#[path = "../../mobile/native/src/live_flv.rs"]
mod live_flv;
pub mod m3u8;
mod main_window;
mod manager;
mod media;
mod media_chapters;
mod media_cookies;
pub mod media_protocol;
mod http_preview_player;
// 纯 Rust 实现的 fragmented MP4 合并器。
// 用于 Twitter/X 等平台：yt-dlp 在没有 FFmpeg 时下载视频和音频为两个独立的 fMP4 文件，
// 本模块将其合并为单个 fMP4 文件（视频 track_id=1 + 音频 track_id=2），
// 避免强制用户安装 FFmpeg。
mod media_muxer;
// Task 37 / 39：媒体平台识别与适配（抖音 / TikTok / Twitter/X 等）。
// 提供 detect_platform / expand_short_url / classify_platform_error /
// is_twitter_space / format_twitter_filename 等函数。
pub mod landisk_zip;
mod lanzou;
mod media_platforms;
mod media_tools;
mod models;
mod network_awareness;
mod pan123;
mod pikpak;
mod quark;
// Task 31：代理配置精细化（resolve_proxy / test_proxy）与 DPAPI 安全存储。
mod proxy;
// Task 34：便携版模式。检测 EXE 同目录 maobu.portable 标记文件，
// 存在时所有数据写入 EXE_DIR/data/。
mod portable;
mod progress_window;
mod secure_storage;
mod store;
mod startup_failure;
pub mod system_dirs;
mod system_integration;
mod task_file_actions;
mod task_transfer;
mod tray_icon;
mod updater;

use bridge::PairingService;
use cli::CliCommand;
use deep_link::{parse_deep_link, DeepLinkAction};
pub use manager::RateLimiter;
use manager::{
    apply_category_rules, apply_filename_cleanup, normalize_directory, test_category_rule,
    test_task_template,
};
use manager::{DownloadManager, ErrorContext, SharedManager};
use media_tools::MediaTools;
use models::{
    AppSettings, BatchTaskRequest, CacheClearResult, CacheInspectResult, CategoryRule,
    CategoryRuleTestResult, CollisionPolicy, CompletionAction, DetectedMediaTools, DownloadPreset,
    DownloadTask, DuplicateCheckResult, ErrorDiagnosis, ExtensionCompatibilityResult,
    ExtensionUpdateResult, FilenameCleanupRule, MediaCredential, MediaCredentialCheckResult,
    MediaProbeResult, NewTaskRequest, PairingInfo, PlatformCompatibility, PlatformNamingTemplate,
    PowerAction, PowerActionState, PrecheckRequest, PrecheckResult, ProxyAuth, ProxyTestResult,
    RestorePreview, RestoreStats, RetryPolicy, SavedView, Tag, TaskTemplate,
    TaskTemplateTestResult, ToolComponent, ToolStatus, UpdateCheckResult, UpdateDownloadResult,
    UrlHistoryEntry, WaitReason, YtDlpUpdateInfo,
};
use std::{path::PathBuf, sync::Arc};
use store::Store;
use tauri::menu::{CheckMenuItem, Menu, MenuItem};
use tauri::tray::{MouseButton, MouseButtonState, TrayIconBuilder, TrayIconEvent};
use tauri::{Emitter, Listener, Manager, State};

struct TrayMenuItems {
    clipboard: CheckMenuItem<tauri::Wry>,
    low_memory: CheckMenuItem<tauri::Wry>,
    frosted_glass: CheckMenuItem<tauri::Wry>,
}

#[tauri::command]
async fn tasks_list(manager: State<'_, SharedManager>) -> Result<Vec<DownloadTask>, String> {
    manager.list().await
}

#[tauri::command]
async fn task_add(
    request: NewTaskRequest,
    manager: State<'_, SharedManager>,
) -> Result<DownloadTask, String> {
    manager.inner().add(request).await
}

#[tauri::command]
async fn tasks_add_batch(
    request: BatchTaskRequest,
    manager: State<'_, SharedManager>,
) -> Result<Vec<DownloadTask>, String> {
    manager.inner().add_batch(request).await
}

/// 新建 BT/磁力任务（2026-08-16 批准）。`source` 为 magnet: URI 或本地
/// .torrent 文件绝对路径；元数据获取前任务不携带文件名/大小（§3 BT）。
#[tauri::command]
async fn bt_task_add(
    request: crate::models::BtNewTaskRequest,
    manager: State<'_, SharedManager>,
) -> Result<DownloadTask, String> {
    manager.inner().add_bt(request).await
}

/// 列出 BT 任务种子内的文件（磁力需元数据获取完成，否则返回
/// `BT_METADATA_PENDING:` 前缀中文错误供前端提示稍后重试）。
#[tauri::command]
async fn bt_task_files(
    id: String,
    manager: State<'_, SharedManager>,
) -> Result<Vec<crate::models::BtFileEntry>, String> {
    let task = manager
        .inner()
        .store
        .get_task(&id)
        .await?
        .ok_or_else(|| "任务不存在".to_string())?;
    if task.task_kind != crate::models::TaskKind::Bt {
        return Err("该任务不是 BT 任务".into());
    }
    manager.inner().bt.files_for_task(&task).await
}

/// 勾选/取消勾选 BT 任务内文件（1 基索引，至少保留一个）。
#[tauri::command]
async fn bt_select_files(
    id: String,
    indices: Vec<u32>,
    manager: State<'_, SharedManager>,
) -> Result<(), String> {
    let task = manager
        .inner()
        .store
        .get_task(&id)
        .await?
        .ok_or_else(|| "任务不存在".to_string())?;
    if task.task_kind != crate::models::TaskKind::Bt {
        return Err("该任务不是 BT 任务".into());
    }
    manager.inner().bt.files_for_task(&task).await?;
    manager.inner().bt.select_files_for(&task, &indices).await?;
    let updated = manager
        .inner()
        .store
        .update_bt_selection(&id, indices)
        .await?;
    manager.inner().emit_task("updated", &updated);
    Ok(())
}

#[tauri::command]
async fn bt_request_seeding(
    id: String,
    requested: bool,
    manager: State<'_, SharedManager>,
) -> Result<(), String> {
    if requested && !manager.settings().await.bt_seed_enabled {
        return Err("请先在设置中开启做种策略，再选择要做种的已完成任务".into());
    }
    crate::bt::request_seeding(manager.inner(), &id, requested).await
}

/// 预解析种子文件或磁力链接（新建任务前预览文件列表与总大小）。
#[tauri::command]
async fn bt_inspect_torrent(
    source: Option<String>,
    torrent_path: Option<String>,
    torrent_base64: Option<String>,
    manager: State<'_, SharedManager>,
) -> Result<crate::models::BtTorrentInspectResult, String> {
    if let Some(base64_str) = torrent_base64.filter(|s| !s.trim().is_empty()) {
        let bytes = crate::bt::decode_torrent_base64(&base64_str)?;
        return crate::bt::inspect_torrent_bytes(&bytes);
    }
    let input = source
        .or(torrent_path)
        .unwrap_or_default()
        .trim()
        .to_string();
    if input.is_empty() {
        return Err("请提供种子文件路径、磁力链接或 Base64 数据".into());
    }
    if input.to_lowercase().starts_with("magnet:") {
        return manager.inner().bt.inspect_magnet(&input, 12).await;
    }
    crate::bt::inspect_torrent_file(std::path::Path::new(&input)).await
}

#[tauri::command]
async fn tasks_export(path: String, manager: State<'_, SharedManager>) -> Result<usize, String> {
    manager.export_tasks(&path).await
}

#[tauri::command]
async fn tasks_export_portable(path: String, manager: State<'_, SharedManager>) -> Result<task_transfer::portable_tasks::Counts, String> {
    task_transfer::export_portable_file(&path, &manager.list().await?).await
}

#[tauri::command]
async fn tasks_import(
    path: String,
    destination: String,
    manager: State<'_, SharedManager>,
) -> Result<Vec<DownloadTask>, String> {
    manager.inner().import_tasks(&path, &destination).await
}

#[tauri::command]
async fn tasks_import_report(path: String, destination: String, manager: State<'_, SharedManager>) -> Result<serde_json::Value, String> {
    let report = manager.inner().import_task_file(&path, &destination).await?;
    Ok(serde_json::json!({"task_count": report.tasks.len(), "skipped_tasks": report.skipped_tasks,
        "failed_tasks": report.failed_tasks}))
}

/// Task 27.2：导出完整备份。
///
/// `include_auth = true` 时必须提供 `password`，备份文件会以 AES-256-GCM 加密；
/// `include_auth = false` 时备份为明文 JSON，认证字段（Cookie/Authorization/代理密码）会被清空。
/// 路径必须是绝对路径且以 `.json` 结尾。
#[tauri::command]
async fn backup_export(
    path: String,
    include_auth: bool,
    password: Option<String>,
    manager: State<'_, SharedManager>,
) -> Result<(), String> {
    manager
        .backup_export(&path, include_auth, password.as_deref())
        .await
}

/// Task 27.3：读取备份文件并计算恢复预览，不修改任何状态。
///
/// 加密文件必须提供密码。返回 [`RestorePreview`] 列出本次恢复将新增、覆盖、跳过的条数。
#[tauri::command]
async fn backup_preview(
    path: String,
    password: Option<String>,
    manager: State<'_, SharedManager>,
) -> Result<RestorePreview, String> {
    manager.backup_preview(&path, password.as_deref()).await
}

/// Task 27.4：应用备份恢复。
///
/// 设置覆盖；规则/预设按 ID upsert；URL 历史去重；任务按 ID 去重（已存在的跳过，
/// 不覆盖用户进度）。返回 [`RestoreStats`] 反映实际写入数据库的条目数。
#[tauri::command]
async fn backup_restore(
    path: String,
    password: Option<String>,
    manager: State<'_, SharedManager>,
) -> Result<RestoreStats, String> {
    manager.backup_restore(&path, password.as_deref()).await
}

#[tauri::command]
async fn task_action(
    id: String,
    action: String,
    manager: State<'_, SharedManager>,
) -> Result<(), String> {
    manager.inner().action(&id, &action).await
}

#[tauri::command]
async fn task_update_options(
    id: String,
    priority: Option<i32>,
    per_task_speed_limit: Option<u64>,
    completion_action: Option<CompletionAction>,
    manager: State<'_, SharedManager>,
) -> Result<DownloadTask, String> {
    manager
        .update_task_options(&id, priority, per_task_speed_limit, completion_action)
        .await
}

/// 更新任务级重试策略覆盖（Task 14）。
/// `policy = null` 表示清除覆盖，回退到全局默认。
#[tauri::command]
async fn task_update_retry_policy(
    id: String,
    policy: Option<RetryPolicy>,
    manager: State<'_, SharedManager>,
) -> Result<DownloadTask, String> {
    manager.update_retry_policy(&id, policy).await
}

/// Task 31.5：更新任务级代理覆盖与代理认证。
///
/// - `proxy_override = null`：清除覆盖，回退到全局 `AppSettings.proxy_mode`/`proxy_url`。
/// - `proxy_override = Some("")`：显式禁用代理（即使全局是 manual）。
/// - `proxy_override = Some(url)`：使用指定代理 URL。
/// - `proxy_auth`：可选认证；密码会在保存前经 DPAPI 加密后写入数据库，
///   不在响应、日志或事件中暴露明文。
///
/// 校验：
/// - URL 非空时必须是合法 http/https/socks5/socks5h 前缀（`validate_proxy_url`）。
/// - 任务必须存在；任务不存在返回中文错误。
/// - 密码为空字符串时视为"无认证"，等价于 `proxy_auth = null`。
#[tauri::command]
async fn task_update_proxy(
    id: String,
    proxy_override: Option<String>,
    proxy_auth: Option<ProxyAuth>,
    manager: State<'_, SharedManager>,
) -> Result<DownloadTask, String> {
    manager.update_proxy(&id, proxy_override, proxy_auth).await
}

/// Task 31.4：测试代理连通性与实际出口 IP。
///
/// 通过指定代理 URL 请求 `https://api.ipify.org/format=json`，
/// 测量延迟并返回出口 IP。`auth.password` 期望为前端输入的明文（此命令不读取数据库）。
///
/// 失败时 `success = false`，`error` 为脱敏后的中文说明
/// （URL 中的 `userinfo` 段会被替换为 `***`，不暴露认证字段）。
#[tauri::command]
async fn proxy_test(proxy_url: String, auth: Option<ProxyAuth>) -> Result<ProxyTestResult, String> {
    Ok(proxy::test_proxy(&proxy_url, auth.as_ref()).await)
}

#[tauri::command]
async fn tasks_bulk_action(
    ids: Vec<String>,
    action: String,
    manager: State<'_, SharedManager>,
) -> Result<(), String> {
    manager.inner().bulk_action(&ids, &action).await
}

#[tauri::command]
async fn task_remove(
    id: String,
    delete_file: bool,
    manager: State<'_, SharedManager>,
) -> Result<(), String> {
    manager.inner().remove(&id, delete_file).await
}

#[tauri::command]
async fn task_archive(
    id: String,
    delete_file: bool,
    manager: State<'_, SharedManager>,
) -> Result<(), String> {
    manager.inner().archive(&id, delete_file).await
}

/// Task 21.2：重命名任务文件名。
///
/// 仅允许 `Queued`（等待中，即未开始）状态的任务重命名，避免与活动分片、
/// 已合并文件或外部句柄产生冲突。重命名前会校验文件名合法性和目标目录重名，
/// 失败时返回可操作的中文错误，不修改任何状态。
#[tauri::command]
async fn task_rename(
    id: String,
    new_filename: String,
    manager: State<'_, SharedManager>,
) -> Result<DownloadTask, String> {
    manager.rename(&id, &new_filename).await
}

#[tauri::command]
async fn task_refresh_url(
    id: String,
    new_url: String,
    headers: Option<std::collections::HashMap<String, String>>,
    header_updates: Option<std::collections::HashMap<String, String>>,
    manager: State<'_, SharedManager>,
) -> Result<DownloadTask, String> {
    manager
        .refresh_url_with_header_updates(&id, &new_url, headers, header_updates)
        .await
}

#[tauri::command]
async fn bt_update_trackers(
    subscribe_url: Option<String>,
    manager: State<'_, SharedManager>,
) -> Result<usize, String> {
    manager
        .fetch_and_update_trackers(subscribe_url.as_deref())
        .await
}

#[tauri::command]
async fn queue_reorder(ids: Vec<String>, manager: State<'_, SharedManager>) -> Result<(), String> {
    manager.reorder(&ids).await
}

#[tauri::command]
async fn settings_get(manager: State<'_, SharedManager>) -> Result<AppSettings, String> {
    Ok(manager.settings().await)
}

#[tauri::command]
fn system_get_download_dir() -> String {
    crate::system_dirs::system_download_dir()
        .to_string_lossy()
        .to_string()
}

#[tauri::command]
async fn settings_save(
    settings: AppSettings,
    manager: State<'_, SharedManager>,
    tray_items: State<'_, TrayMenuItems>,
) -> Result<(), String> {
    manager.save_settings(settings.clone()).await?;
    let _ = tray_items.clipboard.set_checked(settings.clipboard_monitor);
    let _ = tray_items.low_memory.set_checked(settings.low_memory_mode);
    let _ = tray_items.frosted_glass.set_checked(settings.frosted_glass);
    Ok(())
}

#[tauri::command]
async fn power_action_get(manager: State<'_, SharedManager>) -> Result<PowerActionState, String> {
    Ok(manager.power_action_state().await)
}

#[tauri::command]
async fn power_action_arm(
    action: PowerAction,
    manager: State<'_, SharedManager>,
) -> Result<PowerActionState, String> {
    manager.arm_power_action(action).await
}

#[tauri::command]
async fn power_action_cancel(
    manager: State<'_, SharedManager>,
) -> Result<PowerActionState, String> {
    manager.cancel_power_action().await
}

#[tauri::command]
fn log_to_backend(message: String) {
    println!("[FRONTEND LOG] {message}");
}

#[tauri::command]
async fn task_verify(id: String, manager: State<'_, SharedManager>) -> Result<String, String> {
    manager.verify_checksum(&id).await
}

#[tauri::command]
async fn task_precheck(
    request: PrecheckRequest,
    lookup_media: Option<bool>,
    manager: State<'_, SharedManager>,
) -> Result<PrecheckResult, String> {
    manager.precheck(request,lookup_media.unwrap_or(true)).await
}

/// 检测新任务是否与已有任务重复（Task 10）。
///
/// 比对四类冲突：`SameUrl`、`SameFinalUrl`、`SameTargetPath`、`SameChecksum`。
/// URL 比对前会先剥离跟踪参数（utm_*、fbclid、gclid 等白名单）。
/// `file_size` 和 `sha256` 来自预检结果（可选），用于 `SameChecksum` 检测。
#[tauri::command]
async fn duplicate_check(
    url: String,
    target_path: String,
    file_size: Option<u64>,
    sha256: Option<String>,
    manager: State<'_, SharedManager>,
) -> Result<DuplicateCheckResult, String> {
    manager
        .check_duplicate(&url, &target_path, file_size, sha256.as_deref())
        .await
}

/// 诊断指定任务的最近一次错误。
///
/// 从 `task.error` 读取原始错误字符串，结合 `task.response_status` 和
/// 任务上下文（URL、ETag、代理、校验值）调用 `classify_error`，
/// 返回包含分类、中文说明、建议操作和脱敏原始错误的 `ErrorDiagnosis`。
///
/// 若任务不存在或无错误记录，返回 `Ok(None)`。
#[tauri::command]
async fn task_diagnose(
    id: String,
    manager: State<'_, SharedManager>,
) -> Result<Option<ErrorDiagnosis>, String> {
    let task = manager
        .store
        .get_task(&id)
        .await?
        .ok_or_else(|| "任务不存在".to_string())?;

    let Some(error) = task.error.as_deref() else {
        return Ok(None);
    };

    let settings = manager.settings().await;
    let is_proxy_used = settings.proxy_mode != "none";

    let context = ErrorContext::from_task_fields(
        task.final_url.clone().unwrap_or_else(|| task.url.clone()),
        task.etag.as_deref(),
        is_proxy_used,
        task.expected_checksum.as_deref(),
    );

    let diagnosis = manager::classify_error(error, task.response_status, &context);
    Ok(Some(diagnosis))
}

/// 队列调度可观察性（Task 15）：查询指定任务的等待原因。
///
/// 只读操作，不修改任何状态。前端在任务详情面板调用此命令，
/// 展示"为什么这个任务还没开始"。仅在任务处于 Queued/Scheduled 时主动调用，
/// 并通过 task-updated 事件驱动刷新，不引入轮询。
#[tauri::command]
async fn task_wait_reason(
    id: String,
    manager: State<'_, SharedManager>,
) -> Result<WaitReason, String> {
    manager.explain_wait_reason(&id).await
}

#[tauri::command]
async fn task_open_file(
    id: String,
    file_path: Option<String>,
    manager: State<'_, SharedManager>,
) -> Result<(), String> {
    let task = task_file_actions::resolved_task(manager.inner(), &id).await?;
    let path = task_file_actions::content_path(&task, file_path.as_deref()).await?;
    open::that(path).map_err(|e| format!("打开任务文件失败：{e}"))
}

#[tauri::command]
async fn task_open_folder(id: String, manager: State<'_, SharedManager>) -> Result<(), String> {
    let task = task_file_actions::resolved_task(manager.inner(), &id).await?;
    let path = task_file_actions::folder_path(&task).await?;
    open::that(path).map_err(|e| format!("打开任务文件夹失败：{e}"))
}

#[tauri::command]
async fn open_external_url(url: String) -> Result<(), String> {
    if url.starts_with("http://") || url.starts_with("https://") {
        open::that(url).map_err(|e| e.to_string())
    } else {
        Err("非法 URL".into())
    }
}

#[tauri::command]
async fn history_clear(
    include_completed: bool,
    manager: State<'_, SharedManager>,
) -> Result<(), String> {
    manager.clear_history(include_completed).await
}

#[tauri::command]
async fn cache_inspect(
    app: tauri::AppHandle,
    manager: State<'_, SharedManager>,
) -> Result<CacheInspectResult, String> {
    let app_data_dir = portable::resolve_data_dir(&app);
    let download_dir = manager.settings().await.download_dir;
    cache::inspect_cache(&app_data_dir, std::path::Path::new(&download_dir), &manager.store).await
}

#[tauri::command]
async fn cache_clear(
    app: tauri::AppHandle,
    manager: State<'_, SharedManager>,
) -> Result<CacheClearResult, String> {
    let app_data_dir = portable::resolve_data_dir(&app);
    let download_dir = manager.settings().await.download_dir;
    cache::clear_cache(&app_data_dir, std::path::Path::new(&download_dir), &manager.store).await
}

#[tauri::command]
async fn pairing_info(pairing: State<'_, PairingService>) -> Result<PairingInfo, String> {
    pairing.info().await
}

#[tauri::command]
async fn pairing_rotate(pairing: State<'_, PairingService>) -> Result<PairingInfo, String> {
    Ok(pairing.rotate().await)
}

#[tauri::command]
async fn pairing_revoke(manager: State<'_, SharedManager>) -> Result<(), String> {
    manager.store.clear_pairing().await
}

/// Task 46：合并前端传入的凭证与数据库按域名存储的凭证。
///
/// 优先级：前端显式传入的非空值 > 数据库存储值 > None。
/// 任一字段在前端为 `None` 时，都会尝试从数据库按域名回填。
/// 解密失败（换机器/密文损坏）时安全降级为"无凭证"，不阻塞 probe/download；
/// 调用方不需要感知错误。
///
/// 不写日志，避免泄露 Cookie/Referer/UA 内容（AGENTS.md §3）。
pub(crate) async fn resolve_media_credentials(
    url: &str,
    cookie: Option<String>,
    referer: Option<String>,
    user_agent: Option<String>,
    store: &Arc<Store>,
) -> (Option<String>, Option<String>, Option<String>) {
    let Some(domain) = crate::media_cookies::extract_domain(url) else {
        return (cookie, referer, user_agent);
    };
    let stored = match store.media_credential_get_matching(&domain).await {
        Ok(Some(credential)) => credential,
        _ => return (cookie, referer, user_agent),
    };
    bridge::merge_probe_credentials(cookie,referer,user_agent,Some(&stored))
}

#[tauri::command]
async fn media_probe(
    url: String,
    cookie: Option<String>,
    referer: Option<String>,
    user_agent: Option<String>,
    include_collection: Option<bool>,
    app: tauri::AppHandle,
    manager: State<'_, SharedManager>,
) -> Result<MediaProbeResult, String> {
    media::guest::probe_with_store(&app, &manager.settings().await, &url, (cookie, referer, user_agent),
        include_collection.unwrap_or(false), &manager.store).await
}

#[tauri::command]
async fn telegram_scan(
    input: serde_json::Value,
    manager: State<'_, SharedManager>,
) -> Result<serde_json::Value, String> {
    let client = manager::build_client_with_redirect_policy(
        &manager.settings().await,
        reqwest::redirect::Policy::none(),
    )?;
    media_platforms::telegram::scan(&client, &input).await
}

mod telegram_mtproto;
mod telegram_web;

#[tauri::command]
async fn tg_mtproto_status(
    manager: State<'_, SharedManager>,
) -> Result<telegram_mtproto::auth::MtprotoStatus, String> {
    telegram_mtproto::status(manager.inner()).await
}

#[tauri::command]
async fn tg_mtproto_configure(
    api_id: i32,
    api_hash: String,
    manager: State<'_, SharedManager>,
) -> Result<telegram_mtproto::auth::MtprotoStatus, String> {
    telegram_mtproto::configure(manager.inner(), api_id, &api_hash).await
}

#[tauri::command]
async fn tg_mtproto_qr_start(
    manager: State<'_, SharedManager>,
) -> Result<telegram_mtproto::auth::QrLoginState, String> {
    telegram_mtproto::qr_start_or_poll(manager.inner()).await
}

#[tauri::command]
async fn tg_mtproto_qr_poll(
    manager: State<'_, SharedManager>,
) -> Result<telegram_mtproto::auth::QrLoginState, String> {
    telegram_mtproto::qr_start_or_poll(manager.inner()).await
}

#[tauri::command]
async fn tg_mtproto_send_code(
    phone: String,
    manager: State<'_, SharedManager>,
) -> Result<(), String> {
    telegram_mtproto::send_code(manager.inner(), &phone).await
}

#[tauri::command]
async fn tg_mtproto_sign_in(
    code: String,
    manager: State<'_, SharedManager>,
) -> Result<telegram_mtproto::auth::QrLoginState, String> {
    telegram_mtproto::sign_in(manager.inner(), &code).await
}

#[tauri::command]
async fn tg_mtproto_password(
    password: String,
    manager: State<'_, SharedManager>,
) -> Result<telegram_mtproto::auth::QrLoginState, String> {
    telegram_mtproto::submit_password(manager.inner(), &password).await
}

#[tauri::command]
async fn tg_mtproto_detect_tdata() -> Result<telegram_mtproto::tdata::TdataDetection, String> {
    Ok(telegram_mtproto::detect_tdata())
}

#[tauri::command]
async fn tg_mtproto_import_tdata(
    dir: Option<String>,
    passcode: Option<String>,
    manager: State<'_, SharedManager>,
) -> Result<telegram_mtproto::auth::MtprotoStatus, String> {
    telegram_mtproto::import_tdata(
        manager.inner(),
        dir.as_deref(),
        passcode.as_deref().unwrap_or(""),
    )
    .await
}

#[tauri::command]
async fn tg_mtproto_logout(
    clear_config: Option<bool>,
    manager: State<'_, SharedManager>,
) -> Result<(), String> {
    telegram_mtproto::logout(manager.inner(), clear_config.unwrap_or(false)).await
}

#[tauri::command]
async fn tg_mtproto_inspect(
    url: String,
    manager: State<'_, SharedManager>,
) -> Result<telegram_mtproto::inspect::MtprotoInspectResult, String> {
    telegram_mtproto::inspect_url(manager.inner(), &url).await
}

#[tauri::command]
async fn tg_mtproto_dialogs(
    manager: State<'_, SharedManager>,
) -> Result<Vec<telegram_mtproto::batch::MtprotoDialogView>, String> {
    telegram_mtproto::list_dialogs(manager.inner()).await
}

#[tauri::command]
async fn tg_mtproto_scan_chat(
    request: telegram_mtproto::batch::MtprotoChatScanRequest,
    manager: State<'_, SharedManager>,
) -> Result<telegram_mtproto::batch::MtprotoChatScanResult, String> {
    telegram_mtproto::scan_chat(manager.inner(), request).await
}

#[tauri::command]
async fn tg_mtproto_download(
    key: String,
    ids: Vec<usize>,
    filename: Option<String>,
    connections: Option<usize>,
    per_task_speed_limit: Option<u64>,
    manager: State<'_, SharedManager>,
) -> Result<Vec<DownloadTask>, String> {
    telegram_mtproto::download_selected(
        manager.inner(),
        &key,
        &ids,
        filename,
        connections,
        per_task_speed_limit,
    )
    .await
}

#[tauri::command]
async fn telegram_web_open(
    message_url: String,
    app: tauri::AppHandle,
    manager: State<'_, SharedManager>,
) -> Result<String, String> {
    telegram_web::open(&app, manager.inner(), &message_url).await
}

#[tauri::command]
fn telegram_web_status(session_id: String) -> Result<telegram_web::CaptureStatus, String> {
    telegram_web::status(&session_id)
}

#[tauri::command]
async fn telegram_web_accept(
    session_id: String,
    manager: State<'_, SharedManager>,
) -> Result<DownloadTask, String> {
    telegram_web::accept(manager.inner(), &session_id).await
}

#[tauri::command]
fn telegram_web_close(session_id: String, app: tauri::AppHandle) -> Result<(), String> {
    telegram_web::close(&app, &session_id)
}

#[tauri::command]
fn telegram_web_set_auto_save(session_id: String, enabled: bool) -> Result<bool, String> {
    telegram_web::set_auto_save(&session_id, enabled)
}

#[tauri::command]
fn lan_drop_interfaces() -> Vec<String> {
    lan_drop::list_interfaces()
}

#[tauri::command]
async fn lan_drop_start(
    bind_ip: String,
    links: Vec<String>,
    app: tauri::AppHandle,
) -> Result<lan_drop::LanDropSession, String> {
    lan_drop::start(app, &bind_ip, links).await
}

#[tauri::command]
fn lan_drop_update_links(links: Vec<String>) -> Result<Vec<String>, String> {
    lan_drop::update_links(links)
}

#[tauri::command]
fn lan_drop_stop() {
    lan_drop::stop();
}

/// Explicit third-party lookup from the local new-task dialog. No request credentials are accepted.
#[tauri::command]
async fn media_probe_fxembed(
    post_id: String,
    manager: State<'_, SharedManager>,
) -> Result<MediaProbeResult, String> {
    fxembed::probe(&post_id, &manager.settings().await).await
}

/// Task 37.1：识别 URL 所属媒体平台。
///
/// 返回平台名字符串（`"douyin"` / `"tiktok"` / `"twitter"` / `"youtube"` /
/// `"bilibili"` / `"weibo"` / `"unknown"`），前端用于在新建任务对话框展示
/// "检测到：抖音" 等提示，帮助用户预期下载行为。
///
/// 仅基于 URL host 模式匹配，不发起新的网络请求。`unknown` 不阻止 yt-dlp 通用流程。
#[tauri::command]
fn media_detect_platform(url: String) -> Result<String, String> {
    let platform = media_platforms::detect_platform(&url);
    Ok(platform.as_str().to_string())
}

/// Task 41：规范化用户输入的 URL（分享文本提取 + 短链跟随 + 跟踪参数剥离）。
///
/// 调用顺序与 [`media::probe`] 一致：
/// 1. [`media_platforms::extract_url_from_share_text`]：从分享文本中提取首个 URL。
///    纯 URL 输入原样返回；无 URL 返回中文错误。
/// 2. [`media_platforms::expand_short_url`]：若是已知短链域名，跟随 HTTP 302 到最终地址。
///    失败时回退到提取后的 URL，不阻断（前端预览仍可用）。
/// 3. [`media_platforms::strip_tracking_params`]：剥离 utm_* / fbclid / gclid 等跟踪参数。
///
/// 前端在新建任务对话框中调用此命令，展示"原文本 → 规范化 URL"预览，
/// 帮助用户确认分享文本已被正确解析（如抖音分享 → 抖音长链）。
///
/// 失败返回中文错误（如"未识别到有效链接"），不暴露内部异常细节（AGENTS.md §7）。
#[tauri::command]
async fn media_normalize_url(input: String) -> Result<String, String> {
    let trimmed = input.trim();
    if trimmed.is_empty() {
        return Err("链接不能为空".into());
    }
    let extracted = media_platforms::extract_url_from_share_text(trimmed)
        .ok_or_else(|| "未识别到有效链接".to_string())?;
    let parsed = url::Url::parse(&extracted).map_err(|_| "未识别到有效链接".to_string())?;
    if !matches!(parsed.scheme(), "http" | "https") {
        return Err("仅支持 HTTP/HTTPS 链接".into());
    }
    // 短链跟随失败时回退到提取后的 URL，前端预览仍可显示原短链。
    let expanded = match media_platforms::expand_short_url(&extracted).await {
        Ok(final_url) => final_url,
        Err(_) => extracted.clone(),
    };
    let normalized = media_platforms::strip_tracking_params(&expanded);
    Ok(media_platforms::normalize_media_url(&normalized))
}

#[tauri::command]
async fn media_tool_status(
    app: tauri::AppHandle,
    tools: State<'_, MediaTools>,
    manager: State<'_, SharedManager>,
) -> Result<ToolStatus, String> {
    Ok(tools.status(&app, &manager.settings().await).await)
}

#[tauri::command]
fn media_tools_detect_system() -> DetectedMediaTools {
    media_tools::detect_system_tools()
}

#[tauri::command]
async fn media_tools_install(
    app: tauri::AppHandle,
    tools: State<'_, MediaTools>,
    manager: State<'_, SharedManager>,
) -> Result<(), String> {
    let settings = manager.settings().await;
    let status = tools.status(&app, &settings).await;
    if status.yt_dlp_available && status.ffmpeg_available {
        return Ok(());
    }
    let component = if !status.yt_dlp_available {
        ToolComponent::YtDlp
    } else {
        ToolComponent::Ffmpeg
    };
    tools.start_install(app, settings, component).await
}

#[tauri::command]
async fn media_tool_install(
    component: ToolComponent,
    app: tauri::AppHandle,
    tools: State<'_, MediaTools>,
    manager: State<'_, SharedManager>,
) -> Result<(), String> {
    tools
        .start_install(app, manager.settings().await, component)
        .await
}

#[tauri::command]
async fn media_tools_cancel(tools: State<'_, MediaTools>) -> Result<(), String> {
    tools.cancel().await;
    Ok(())
}

#[tauri::command]
async fn media_tools_remove(
    app: tauri::AppHandle,
    tools: State<'_, MediaTools>,
    manager: State<'_, SharedManager>,
) -> Result<(), String> {
    let settings = manager.settings().await;
    tools
        .uninstall(&app, &settings, ToolComponent::Ffmpeg)
        .await?;
    tools.uninstall(&app, &settings, ToolComponent::YtDlp).await
}

#[tauri::command]
async fn media_tool_remove(
    component: ToolComponent,
    app: tauri::AppHandle,
    tools: State<'_, MediaTools>,
    manager: State<'_, SharedManager>,
) -> Result<(), String> {
    tools
        .uninstall(&app, &manager.settings().await, component)
        .await
}

#[tauri::command]
async fn media_tools_check_update(
    app: tauri::AppHandle,
    tools: State<'_, MediaTools>,
    manager: State<'_, SharedManager>,
) -> Result<ToolStatus, String> {
    Ok(tools.status(&app, &manager.settings().await).await)
}

/// 检查 yt-dlp 官方最新版本（仅检查，不下载，AGENTS.md §6）。
///
/// 通过 GitHub Releases API 读取 yt-dlp 官方仓库最新 release 的版本号、
/// `yt-dlp.exe` 资产大小与官方 SHA-256，并与本地已安装版本比较。
/// 失败时返回可操作的中文错误（限流、网络不可达等）。
#[tauri::command]
async fn media_tools_check_yt_dlp_update(
    app: tauri::AppHandle,
    tools: State<'_, MediaTools>,
    manager: State<'_, SharedManager>,
) -> Result<YtDlpUpdateInfo, String> {
    tools
        .check_yt_dlp_update(&app, &manager.settings().await)
        .await
}

/// 用户确认后把 yt-dlp 更新到官方最新版本。
///
/// 安装时由后端重新拉取最新规格（不信任前端参数），下载地址强制限定
/// yt-dlp 官方仓库，SHA-256 来自 GitHub 官方资产 digest，校验失败不落盘。
#[tauri::command]
async fn media_tools_update_yt_dlp(
    app: tauri::AppHandle,
    tools: State<'_, MediaTools>,
    manager: State<'_, SharedManager>,
) -> Result<(), String> {
    tools
        .update_yt_dlp_latest(app, manager.settings().await)
        .await
}

/// Task 26.2 / 26.5：检查猫步下载器应用更新。
///
/// 调用 `updater::check_app_update` 通过 GitHub Releases API 拉取最新 release
/// 的版本号、发布时间、HTML 页面 URL 和 release notes。**只检查不自动下载**
/// （AGENTS.md §6：自动更新只能检查并提醒，不得后台自动下载）。
///
/// 失败时返回的 `UpdateCheckResult.error` 为脱敏后的中文错误，不暴露内部细节。
#[tauri::command]
async fn app_check_update() -> Result<UpdateCheckResult, String> {
    Ok(updater::check_app_update().await)
}

/// Task 26.3 / 26.6：检查浏览器扩展版本与桌面端兼容性。
///
/// 调用方传入扩展自报的版本字符串（前端可从配对状态或扩展 manifest 读出），
/// 与当前桌面端编译期版本（`updater::APP_VERSION`）比较。
/// 返回中文 `message` 指导用户更新扩展或桌面端，不直接修改任何状态。
#[tauri::command]
async fn extension_check_compatibility(
    ext_version: String,
) -> Result<ExtensionCompatibilityResult, String> {
    Ok(updater::build_extension_compatibility_result(
        updater::APP_VERSION,
        &ext_version,
    ))
}

/// 一键更新（应用）：下载最新 release 的 NSIS 安装包到系统临时目录。
///
/// 仅在用户点击"一键更新"按钮时调用（AGENTS.md §6 禁止后台自动下载）。
/// 下载完成后用 GitHub 官方 digest 做 SHA-256 校验，失败立即删除文件。
/// 返回路径与版本，前端确认后再调用 `app_update_run_installer` 运行。
#[tauri::command]
async fn app_update_download(app: tauri::AppHandle) -> Result<UpdateDownloadResult, String> {
    let check = updater::check_app_update().await;
    if let Some(error) = &check.error {
        return Err(error.clone());
    }
    let latest = check.latest.ok_or("未获取到最新版本信息")?;
    // 同版本也允许下载（用于修复安装/重新安装）；仅拒绝降级到低于当前版本。
    if updater::version_compare(&latest.version, updater::APP_VERSION) == std::cmp::Ordering::Less {
        return Err(format!(
            "最新版本 v{} 不高于当前版本 v{}，无需更新",
            latest.version,
            updater::APP_VERSION
        ));
    }
    let asset = updater::select_installer_asset(&latest.assets)
        .ok_or("最新版本未提供 Windows 安装包（-setup.exe），请前往发布页手动下载")?;
    let file_name = format!("maobu-fetch-{}-setup.exe", latest.version);
    let path = updater::download_release_asset(&app, "app", asset, &file_name).await?;
    let size = std::fs::metadata(&path)
        .map(|m| m.len())
        .unwrap_or(asset.size);
    Ok(UpdateDownloadResult {
        version: latest.version,
        size,
        path: path.to_string_lossy().into_owned(),
    })
}

/// 一键更新（应用）：运行已下载并校验通过的安装包。
///
/// 安全约束：只允许运行位于系统临时目录、由 `app_update_download` 命名的
/// `maobu-fetch-*-setup.exe`，拒绝任意路径执行。
///
/// - `silent = true`（默认）：传入 NSIS 参数 `/S`（静默覆盖安装）与 `/R`（安装完成后自动重新启动），
///   并在启动安装程序后自动优雅退出当前程序释放 EXE 文件占用，实现零点击极速自动更新。
/// - `silent = false`：以普通 GUI 向导模式启动，由用户按向导手动完成。
#[tauri::command]
fn app_update_run_installer(
    app: tauri::AppHandle,
    path: String,
    silent: Option<bool>,
) -> Result<(), String> {
    let target = PathBuf::from(&path);
    let canonical = target
        .canonicalize()
        .map_err(|_| "安装包文件不存在，请重新下载".to_string())?;
    let temp_root = std::env::temp_dir()
        .canonicalize()
        .map_err(|e| format!("无法定位临时目录：{e}"))?;
    if !canonical.starts_with(&temp_root) {
        return Err("仅允许运行一键更新下载的安装包".into());
    }
    let name = canonical
        .file_name()
        .and_then(|n| n.to_str())
        .unwrap_or_default();
    if !name.starts_with("maobu-fetch-") || !name.ends_with("-setup.exe") {
        return Err("仅允许运行一键更新下载的安装包".into());
    }
    let is_silent = silent.unwrap_or(true);
    let mut cmd = std::process::Command::new(&canonical);
    if is_silent {
        cmd.args(["/S", "/R"]);
    }
    cmd.spawn().map_err(|e| format!("无法启动安装程序：{e}"))?;

    if is_silent {
        // 静默安装时，自动退出当前应用以解除文件占用，安装器完成后会通过 /R 重新拉起新版
        std::thread::spawn(move || {
            std::thread::sleep(std::time::Duration::from_millis(600));
            app.exit(0);
        });
    }
    Ok(())
}

/// 一键更新（扩展）：下载最新 release 的 extension.zip 并解压到应用数据目录
/// 的固定托管目录 `{data}/extension`。
///
/// 扩展版本必须与桌面端同步发布（updater 兼容性策略：版本全等）。
/// 最新 release 高于当前桌面端时提示先更新应用；下载同样强制 digest 校验，
/// 解压先写入暂存目录成功后原子替换，失败不破坏旧扩展。
#[tauri::command]
async fn extension_update_download(app: tauri::AppHandle) -> Result<ExtensionUpdateResult, String> {
    let check = updater::check_app_update().await;
    if let Some(error) = &check.error {
        return Err(error.clone());
    }
    let latest = check.latest.ok_or("未获取到最新版本信息")?;
    if updater::version_compare(&latest.version, updater::APP_VERSION)
        == std::cmp::Ordering::Greater
    {
        return Err(format!(
            "扩展 v{} 需要搭配桌面端 v{} 使用，请先在\"应用更新检查\"中一键更新应用",
            latest.version, latest.version
        ));
    }
    let asset = updater::select_extension_asset(&latest.assets)
        .ok_or("最新版本未提供扩展包（extension.zip），请前往发布页手动下载")?;
    let file_name = format!("maobu-fetch-extension-{}.zip", latest.version);
    let archive = updater::download_release_asset(&app, "extension", asset, &file_name).await?;

    let data_dir = app.path().app_data_dir().map_err(|e| e.to_string())?;
    let staging = data_dir.join("extension-staging");
    let managed = data_dir.join("extension");
    if staging.exists() {
        std::fs::remove_dir_all(&staging).map_err(|e| format!("清理暂存目录失败：{e}"))?;
    }
    updater::extract_extension_zip(&archive, &staging)?;
    // 可回滚替换（§7）：先把旧目录改名备份，新目录就位后再删除备份；
    // 任一步失败都恢复旧目录，保证旧扩展不被破坏。
    // 清理历史失败残留的备份目录，避免 extension-old-* 常驻占用
    if let Ok(entries) = std::fs::read_dir(&data_dir) {
        for entry in entries.filter_map(|e| e.ok()) {
            if entry
                .file_name()
                .to_string_lossy()
                .starts_with("extension-old-")
            {
                let _ = std::fs::remove_dir_all(entry.path());
            }
        }
    }
    let stamp = std::time::SystemTime::now()
        .duration_since(std::time::UNIX_EPOCH)
        .map(|d| d.as_millis())
        .unwrap_or(0);
    let backup = data_dir.join(format!("extension-old-{stamp}"));
    if managed.exists() {
        std::fs::rename(&managed, &backup).map_err(|e| format!("备份旧扩展目录失败：{e}"))?;
    }
    if let Err(e) = std::fs::rename(&staging, &managed) {
        let restored = backup.exists() && std::fs::rename(&backup, &managed).is_ok();
        if restored {
            return Err(format!("移动扩展目录失败，已保留旧扩展：{e}"));
        }
        return Err(format!(
            "移动扩展目录失败，旧扩展已备份至 {}：{e}",
            backup.to_string_lossy()
        ));
    }
    if let Err(e) = std::fs::remove_dir_all(&backup) {
        tracing::warn!(backup = %backup.to_string_lossy(), error = %e, "扩展更新完成，但清理旧目录备份失败");
    }
    let _ = std::fs::remove_file(&archive);
    Ok(ExtensionUpdateResult {
        version: latest.version,
        folder: managed.to_string_lossy().into_owned(),
    })
}

/// 打开扩展托管目录（浏览器"加载已解压的扩展程序"指向该目录）。
#[tauri::command]
async fn extension_update_open_folder(app: tauri::AppHandle) -> Result<(), String> {
    let managed = app
        .path()
        .app_data_dir()
        .map_err(|e| e.to_string())?
        .join("extension");
    if !managed.exists() {
        return Err("扩展目录不存在，请先执行一键更新扩展".into());
    }
    open::that(&managed).map_err(|e| e.to_string())
}

#[tauri::command]
async fn category_rule_add(
    rule: CategoryRule,
    manager: State<'_, SharedManager>,
) -> Result<CategoryRule, String> {
    let mut normalized = rule;
    normalized.target_directory = normalize_directory(&normalized.target_directory);
    if normalized.target_directory.is_empty() {
        return Err("目标目录不能为空".into());
    }
    if normalized.name.trim().is_empty() {
        return Err("规则名称不能为空".into());
    }
    if normalized.pattern.trim().is_empty() {
        return Err("匹配模式不能为空".into());
    }
    if normalized.id.trim().is_empty() {
        return Err("规则 ID 不能为空".into());
    }
    manager.store.category_rule_add(normalized).await
}

#[tauri::command]
async fn category_rule_update(
    rule: CategoryRule,
    manager: State<'_, SharedManager>,
) -> Result<(), String> {
    let mut normalized = rule;
    normalized.target_directory = normalize_directory(&normalized.target_directory);
    if normalized.target_directory.is_empty() {
        return Err("目标目录不能为空".into());
    }
    if normalized.name.trim().is_empty() {
        return Err("规则名称不能为空".into());
    }
    if normalized.pattern.trim().is_empty() {
        return Err("匹配模式不能为空".into());
    }
    manager.store.category_rule_update(normalized).await
}

#[tauri::command]
async fn category_rule_delete(id: String, manager: State<'_, SharedManager>) -> Result<(), String> {
    manager.store.category_rule_delete(&id).await
}

#[tauri::command]
async fn category_rule_list(
    manager: State<'_, SharedManager>,
) -> Result<Vec<CategoryRule>, String> {
    manager.store.category_rule_list().await
}

/// 测试单条规则是否命中指定 URL/文件名/Content-Type（Task 11）。
///
/// 输入完整规则对象（前端编辑中的草稿也可以测试，无需先保存）。
/// 返回 `matched` 标志与目标目录（命中时为规则中保存的目录，未命中为空字符串）。
#[tauri::command]
async fn category_rule_test(
    rule: CategoryRule,
    url: String,
    file_name: String,
    content_type: Option<String>,
) -> Result<CategoryRuleTestResult, String> {
    let matched = test_category_rule(&rule, &url, &file_name, content_type.as_deref());
    Ok(CategoryRuleTestResult {
        matched,
        target_directory: if matched {
            normalize_directory(&rule.target_directory)
        } else {
            String::new()
        },
    })
}

/// 应用全部启用的分类规则到指定 URL/文件名/Content-Type，返回首个命中规则的目标目录（Task 11）。
#[tauri::command]
async fn category_rule_apply(
    url: String,
    file_name: String,
    content_type: Option<String>,
    manager: State<'_, SharedManager>,
) -> Result<Option<String>, String> {
    let rules = manager.store.category_rule_list().await?;
    Ok(
        apply_category_rules(&rules, &url, &file_name, content_type.as_deref())
            .map(|s| normalize_directory(&s)),
    )
}

// ===== Task 36: 任务模板 CRUD 与匹配测试 =====

/// 新增任务模板（Task 36）。
///
/// 校验：
/// - `id` 不能为空（前端生成 UUID）
/// - `name` 不能为空白
/// - `domain_pattern` 不能为空白
/// - `connections`（若设置）必须为 1/2/4/8/16/32 之一（AGENTS.md §3）
/// - `priority` 会被 clamp 到 `[MIN_PRIORITY, MAX_PRIORITY]`
/// - `destination`（若设置）会被规范化（去除尾部斜杠与首尾空白）；空字符串视为未设置
#[tauri::command]
async fn task_template_add(
    template: TaskTemplate,
    manager: State<'_, SharedManager>,
) -> Result<TaskTemplate, String> {
    let mut normalized = template;
    if normalized.id.trim().is_empty() {
        return Err("模板 ID 不能为空".into());
    }
    if normalized.name.trim().is_empty() {
        return Err("模板名称不能为空".into());
    }
    if normalized.domain_pattern.trim().is_empty() {
        return Err("域名匹配模式不能为空".into());
    }
    if let Some(conn) = normalized.connections {
        if !matches!(conn, 1 | 2 | 4 | 8 | 16 | 32) {
            return Err("连接数必须为 1/2/4/8/16/32 之一".into());
        }
    }
    normalized.priority = normalized
        .priority
        .clamp(crate::models::MIN_PRIORITY, crate::models::MAX_PRIORITY);
    if let Some(dest) = normalized.destination.as_deref() {
        let cleaned = normalize_directory(dest);
        normalized.destination = if cleaned.is_empty() {
            None
        } else {
            Some(cleaned)
        };
    }
    manager.store.task_template_add(normalized).await
}

/// 更新任务模板（Task 36）。所有字段都会被覆盖。
#[tauri::command]
async fn task_template_update(
    template: TaskTemplate,
    manager: State<'_, SharedManager>,
) -> Result<(), String> {
    let mut normalized = template;
    if normalized.name.trim().is_empty() {
        return Err("模板名称不能为空".into());
    }
    if normalized.domain_pattern.trim().is_empty() {
        return Err("域名匹配模式不能为空".into());
    }
    if let Some(conn) = normalized.connections {
        if !matches!(conn, 1 | 2 | 4 | 8 | 16 | 32) {
            return Err("连接数必须为 1/2/4/8/16/32 之一".into());
        }
    }
    normalized.priority = normalized
        .priority
        .clamp(crate::models::MIN_PRIORITY, crate::models::MAX_PRIORITY);
    if let Some(dest) = normalized.destination.as_deref() {
        let cleaned = normalize_directory(dest);
        normalized.destination = if cleaned.is_empty() {
            None
        } else {
            Some(cleaned)
        };
    }
    manager.store.task_template_update(normalized).await
}

/// 删除任务模板（Task 36）。
#[tauri::command]
async fn task_template_delete(id: String, manager: State<'_, SharedManager>) -> Result<(), String> {
    manager.store.task_template_delete(&id).await
}

/// 列出全部任务模板，按 priority 升序、name 升序返回（Task 36）。
#[tauri::command]
async fn task_template_list(
    manager: State<'_, SharedManager>,
) -> Result<Vec<TaskTemplate>, String> {
    manager.store.task_template_list().await
}

/// 测试给定 URL 是否命中任意模板（Task 36）。
///
/// 供前端在新建任务对话框展示"已匹配模板：xxx"提示。
/// URL 解析失败或无模板命中时返回 `matched = false`。
#[tauri::command]
async fn task_template_test(
    url: String,
    manager: State<'_, SharedManager>,
) -> Result<TaskTemplateTestResult, String> {
    let templates = manager.store.task_template_list().await?;
    Ok(test_task_template(&url, &templates))
}

/// Task 46：保存（新增或更新）一条媒体凭证。
///
/// `credential.cookie` 为明文，后端使用 DPAPI 加密后落库。
/// `domain` 不能为空；为空时返回中文错误。
/// `updated_at` 由调用方生成（前端在保存时填入 ISO 8601 UTC 字符串）。
#[tauri::command]
async fn media_credential_save(
    credential: MediaCredential,
    manager: State<'_, SharedManager>,
) -> Result<MediaCredential, String> {
    if credential.domain.trim().is_empty() {
        return Err("域名不能为空".into());
    }
    let mut normalized = credential;
    normalized.domain = normalized.domain.trim().trim_start_matches('.').to_ascii_lowercase();
    if normalized.domain.is_empty() {
        return Err("域名不能为空".into());
    }
    normalized.referer = normalized
        .referer
        .map(|s| s.trim().to_string())
        .filter(|s| !s.is_empty());
    normalized.user_agent = normalized
        .user_agent
        .map(|s| s.trim().to_string())
        .filter(|s| !s.is_empty());
    if normalized.updated_at.is_empty() {
        normalized.updated_at = now_iso8601_utc();
    }
    manager.store.media_credential_upsert(normalized).await
}

/// Task 46：按 domain 查询单条凭证。
///
/// 返回的 `cookie` 为解密后的明文。解密失败（换机器/密文损坏）时返回中文错误。
/// 不存在时返回 `None`。
#[tauri::command]
async fn media_credential_get(
    domain: String,
    manager: State<'_, SharedManager>,
) -> Result<Option<MediaCredential>, String> {
    manager.store.media_credential_get_matching(&domain).await
}

/// Task 46：按 domain 删除单条凭证。不存在不算错误（幂等）。
#[tauri::command]
async fn media_credential_delete(
    domain: String,
    manager: State<'_, SharedManager>,
) -> Result<(), String> {
    manager.store.media_credential_delete(&domain).await
}

/// Task 46：列出全部已存储的媒体凭证，按 domain 升序返回。
///
/// 任一行解密失败时该行被跳过（不阻塞列表返回）。
#[tauri::command]
async fn media_credential_list(
    manager: State<'_, SharedManager>,
) -> Result<Vec<MediaCredential>, String> {
    manager.store.media_credential_list().await
}

/// 按域名在线检测媒体凭证有效性。
#[tauri::command]
async fn media_credential_check(
    domain: String,
    manager: State<'_, SharedManager>,
) -> Result<MediaCredentialCheckResult, String> {
    let domain = domain.trim();
    if domain.is_empty() {
        return Err("域名不能为空".into());
    }
    let stored = manager.store.media_credential_get_matching(domain).await?;
    let (cookie, referer, user_agent) = match stored {
        Some(c) => (Some(c.cookie), c.referer, c.user_agent),
        None => (None, None, None),
    };
    let target = media_platforms::media_credential_check_target(domain)?;
    let settings = manager.settings().await;
    let client = media::metadata_client(&settings, &target)?;
    media_platforms::check_media_credential_with_client(
        domain,
        cookie.as_deref(),
        referer.as_deref(),
        user_agent.as_deref(),
        client,
    )
    .await
}

/// Task 44：列出全部平台兼容性记录，按 platform 升序返回。
///
/// 用于前端在设置页"关于 > 平台兼容性"子区域展示矩阵，
/// 以及新建任务对话框在检测到平台后查询对应支持级别。
/// 内置 6 条默认记录（YouTube/哔哩哔哩=Verified，
/// 抖音/TikTok/Twitter/微博=Experimental）由 `Store::open` 自动 seed。
#[tauri::command]
async fn platform_compatibility_list(
    manager: State<'_, SharedManager>,
) -> Result<Vec<PlatformCompatibility>, String> {
    manager.store.platform_compatibility_list().await
}

/// Task 44：按 platform 查询单条兼容性记录。不存在时返回 `None`。
///
/// `platform` 应为 `MediaPlatform` 序列化值（`"douyin"` / `"tiktok"` /
/// `"twitter"` / `"youtube"` / `"bilibili"` / `"weibo"` / `"unknown"`）。
/// 前端在新建任务对话框检测到平台后调用此命令展示徽章。
#[tauri::command]
async fn platform_compatibility_get(
    platform: String,
    manager: State<'_, SharedManager>,
) -> Result<Option<PlatformCompatibility>, String> {
    manager.store.platform_compatibility_get(&platform).await
}

/// 按需单平台验证（仅用户手动点击触发，绝不后台静默扫描）。
#[tauri::command]
async fn platform_compatibility_verify(
    platform: String,
    app: tauri::AppHandle,
    manager: State<'_, SharedManager>,
) -> Result<PlatformCompatibility, String> {
    let updated = manager.store.verify_platform_on_demand(&platform).await?;
    let _ = app.emit("platform-compatibility-updated", &updated);
    Ok(updated)
}

/// Task 46：返回 ISO 8601 UTC 时间字符串（如 `2026-07-20T10:30:00Z`）。
///
/// 用于 `media_credential_save` 在调用方未提供 `updated_at` 时填充默认值。
pub(crate) fn now_iso8601_utc() -> String {
    use std::time::{SystemTime, UNIX_EPOCH};
    let secs = SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map(|d| d.as_secs())
        .unwrap_or(0);
    // 简单格式化：将 Unix 秒拆分为 Y-M-D H:M:S。
    // 不引入 chrono 依赖（AGENTS.md §8：可用标准库或现有依赖完成时不得新增依赖）。
    format_unix_seconds(secs)
}

/// Task 46：将 Unix 秒格式化为 ISO 8601 UTC 字符串。
///
/// 实现：基于公历日期算法（Howard Hinnant 的 days_from_civil），不依赖 chrono。
/// 仅用于 `updated_at` 展示，精度到秒足够。
fn format_unix_seconds(secs: u64) -> String {
    let days = (secs / 86_400) as i64;
    let seconds_of_day = (secs % 86_400) as u64;
    let hour = seconds_of_day / 3_600;
    let minute = (seconds_of_day % 3_600) / 60;
    let second = seconds_of_day % 60;
    // days_from_civil 反推：以 1970-01-01 为 days=0。
    // 算法来自 Howard Hinnant "date" 库的 civil_from_days。
    let z = days + 719_468;
    let era = if z >= 0 { z } else { z - 146_096 } / 146_097;
    let doe = (z - era * 146_097) as u64; // [0, 146097)
    let yoe = (doe - doe / 1_460 + doe / 36_524 - doe / 146_096) / 365; // [0, 399]
    let y = yoe as i64 + era * 400;
    let doy = doe - (365 * yoe + yoe / 4 - yoe / 100); // [0, 365]
    let mp = (5 * doy + 2) / 153; // [0, 11]
    let d = doy - (153 * mp + 2) / 5 + 1; // [1, 31]
    let m = if mp < 10 { mp + 3 } else { mp - 9 }; // [1, 12]
    let year = if m <= 2 { y + 1 } else { y };
    format!(
        "{:04}-{:02}-{:02}T{:02}:{:02}:{:02}Z",
        year, m, d, hour, minute, second
    )
}

/// 列出全部文件名清理规则（Task 20）。
#[tauri::command]
async fn filename_cleanup_rule_list(
    manager: State<'_, SharedManager>,
) -> Result<Vec<FilenameCleanupRule>, String> {
    manager.store.filename_cleanup_rule_list().await
}

/// 新增文件名清理规则（Task 20）。
#[tauri::command]
async fn filename_cleanup_rule_add(
    rule: FilenameCleanupRule,
    manager: State<'_, SharedManager>,
) -> Result<FilenameCleanupRule, String> {
    validate_filename_cleanup_rule(&rule)?;
    manager.store.filename_cleanup_rule_add(rule).await
}

/// 更新文件名清理规则（Task 20）。内置规则可编辑，但不可删除（由前端控制）。
#[tauri::command]
async fn filename_cleanup_rule_update(
    rule: FilenameCleanupRule,
    manager: State<'_, SharedManager>,
) -> Result<(), String> {
    validate_filename_cleanup_rule(&rule)?;
    manager.store.filename_cleanup_rule_update(rule).await
}

/// 删除文件名清理规则（Task 20）。
#[tauri::command]
async fn filename_cleanup_rule_delete(
    id: String,
    manager: State<'_, SharedManager>,
) -> Result<(), String> {
    manager.store.filename_cleanup_rule_delete(&id).await
}

/// Task 43：列出全部平台命名模板。
///
/// 排序：platform 升序、enabled 降序（启用的在前）、id 升序。
/// 前端在设置页与下载流程中均使用此命令读取模板列表。
#[tauri::command]
async fn platform_naming_template_list(
    manager: State<'_, SharedManager>,
) -> Result<Vec<PlatformNamingTemplate>, String> {
    manager.store.platform_naming_template_list().await
}

/// Task 43：新增一条平台命名模板。
///
/// 校验：
/// - `platform` 不能为空，会 trim 后转小写存储（与 `MediaPlatform::as_str()` 一致）
/// - `template` 不能为空（trim 后非空）
/// - `id` 不能为空；同 id 已存在时返回中文错误
/// - `is_builtin` 由调用方决定，自定义模板应为 `false`
#[tauri::command]
async fn platform_naming_template_add(
    mut template: PlatformNamingTemplate,
    manager: State<'_, SharedManager>,
) -> Result<PlatformNamingTemplate, String> {
    validate_platform_naming_template(&template)?;
    template.platform = template.platform.trim().to_ascii_lowercase();
    template.template = template.template.trim().to_string();
    manager.store.platform_naming_template_add(template).await
}

/// Task 43：更新一条平台命名模板。
///
/// 校验与 `platform_naming_template_add` 一致。
/// `is_builtin` 字段由数据库既有值决定，前端不应修改此字段
/// （数据库 update 语句不修改 `is_builtin`，见 `Store::platform_naming_template_update`）。
#[tauri::command]
async fn platform_naming_template_update(
    mut template: PlatformNamingTemplate,
    manager: State<'_, SharedManager>,
) -> Result<(), String> {
    validate_platform_naming_template(&template)?;
    template.platform = template.platform.trim().to_ascii_lowercase();
    template.template = template.template.trim().to_string();
    manager
        .store
        .platform_naming_template_update(template)
        .await
}

/// Task 43：按 id 删除一条平台命名模板。
///
/// 内置模板（`is_builtin = true`）的删除保护在前端实现：
/// 设置页对内置模板隐藏"删除"按钮。后端不强制校验，以便未来需要时
/// 可以由命令层显式清理内置模板（如版本迁移）。
#[tauri::command]
async fn platform_naming_template_delete(
    id: String,
    manager: State<'_, SharedManager>,
) -> Result<(), String> {
    manager.store.platform_naming_template_delete(&id).await
}

/// Task 43：校验平台命名模板字段。
///
/// - `id`：非空（trim 后）
/// - `platform`：非空（trim 后），不强制校验是否为已知平台 key，
///   以便未来扩展新平台时旧前端不会拒绝写入
/// - `template`：非空（trim 后）
fn validate_platform_naming_template(template: &PlatformNamingTemplate) -> Result<(), String> {
    if template.id.trim().is_empty() {
        return Err("模板 ID 不能为空".into());
    }
    if template.platform.trim().is_empty() {
        return Err("平台不能为空".into());
    }
    if template.template.trim().is_empty() {
        return Err("模板内容不能为空".into());
    }
    Ok(())
}

/// 预览文件名清理结果（Task 20）。
///
/// 输入原始文件名与可选规则列表（不传则使用数据库中启用的规则），
/// 返回应用清理后的文件名字符串。用于新建任务对话框的实时预览。
#[tauri::command]
async fn filename_cleanup_preview(
    file_name: String,
    rules: Option<Vec<FilenameCleanupRule>>,
    manager: State<'_, SharedManager>,
) -> Result<String, String> {
    let rules = match rules {
        Some(list) => list,
        None => manager.store.filename_cleanup_rule_list().await?,
    };
    Ok(apply_filename_cleanup(&file_name, &rules))
}

/// 校验文件名清理规则字段。失败时返回中文错误。
fn validate_filename_cleanup_rule(rule: &FilenameCleanupRule) -> Result<(), String> {
    if rule.id.trim().is_empty() {
        return Err("规则 ID 不能为空".into());
    }
    if rule.name.trim().is_empty() {
        return Err("规则名称不能为空".into());
    }
    if rule.pattern.trim().is_empty() {
        return Err("正则模式不能为空".into());
    }
    // 校验正则可编译，避免保存后运行时反复跳过。
    if regex::Regex::new(&rule.pattern).is_err() {
        return Err("正则模式不合法".into());
    }
    Ok(())
}

/// 列出全部下载预设（内置 + 自定义），Task 12。
#[tauri::command]
async fn preset_list(manager: State<'_, SharedManager>) -> Result<Vec<DownloadPreset>, String> {
    manager.preset_list().await
}

/// 新增自定义下载预设（`is_builtin` 强制为 false），Task 12。
#[tauri::command]
async fn preset_add(
    preset: DownloadPreset,
    manager: State<'_, SharedManager>,
) -> Result<DownloadPreset, String> {
    manager.preset_add(preset).await
}

/// 更新下载预设字段。内置预设可编辑字段，但 `is_builtin` 不可改（Task 12）。
#[tauri::command]
async fn preset_update(
    preset: DownloadPreset,
    manager: State<'_, SharedManager>,
) -> Result<(), String> {
    manager.preset_update(preset).await
}

/// 删除下载预设。仅允许删除 `is_builtin = false` 的自定义预设（Task 12）。
#[tauri::command]
async fn preset_delete(id: String, manager: State<'_, SharedManager>) -> Result<(), String> {
    manager.preset_delete(&id).await
}

/// 把预设配置应用到现有任务（Task 12）。
///
/// 应用字段：连接数、单任务限速、完成动作、计划时间。
/// 仅在任务处于 Queued / Paused / Scheduled / Failed / Cancelled 时允许应用。
#[tauri::command]
async fn preset_apply_to_task(
    task_id: String,
    preset_id: String,
    manager: State<'_, SharedManager>,
) -> Result<DownloadTask, String> {
    manager.preset_apply_to_task(&task_id, &preset_id).await
}

/// 新增或更新一条 URL 历史（Task 19）。
///
/// - URL 在表内唯一：重复添加时仅更新 `last_used`（LRU 语义）。
/// - 仅校验非空；协议过滤由调用方负责。
#[tauri::command]
async fn url_history_add(url: String, manager: State<'_, SharedManager>) -> Result<(), String> {
    manager.store.url_history_add(&url).await
}

/// 列出最近 20 条 URL 历史，按 last_used 降序返回（Task 19）。
#[tauri::command]
async fn url_history_list(
    manager: State<'_, SharedManager>,
) -> Result<Vec<UrlHistoryEntry>, String> {
    manager.store.url_history_list().await
}

/// 清空全部 URL 历史（Task 19）。
#[tauri::command]
async fn url_history_clear(manager: State<'_, SharedManager>) -> Result<(), String> {
    manager.store.url_history_clear().await
}

// ===== 快捷视图 CRUD 命令（Task 25，2026-08-17 从 localStorage 迁入 SQLite）=====

/// 列出全部快捷视图，按创建时间升序。
#[tauri::command]
async fn saved_view_list(manager: State<'_, SharedManager>) -> Result<Vec<SavedView>, String> {
    manager.store.saved_view_list().await
}

/// 新增或更新快捷视图（按 id upsert）。
#[tauri::command]
async fn saved_view_upsert(
    view: SavedView,
    manager: State<'_, SharedManager>,
) -> Result<(), String> {
    manager.store.saved_view_upsert(&view).await
}

/// 删除快捷视图（幂等）。
#[tauri::command]
async fn saved_view_delete(id: String, manager: State<'_, SharedManager>) -> Result<(), String> {
    manager.store.saved_view_delete(&id).await
}

/// 整体替换快捷视图列表（localStorage 一次性迁移用）。
#[tauri::command]
async fn saved_view_replace_all(
    views: Vec<SavedView>,
    manager: State<'_, SharedManager>,
) -> Result<(), String> {
    manager.store.saved_view_replace_all(&views).await
}

// ===== Task 25: 标签 CRUD 与任务-标签关联命令 =====

/// 校验标签颜色为 `#RRGGBB` 格式的十六进制字符串。
fn validate_tag_color(color: &str) -> Result<(), String> {
    let bytes = color.as_bytes();
    if bytes.len() != 7 || bytes[0] != b'#' {
        return Err("颜色格式必须为 #RRGGBB".into());
    }
    for &b in &bytes[1..] {
        if !b.is_ascii_hexdigit() {
            return Err("颜色格式必须为 #RRGGBB".into());
        }
    }
    Ok(())
}

/// 新增用户标签（Task 25）。`name` 不能为空，`color` 必须为 `#RRGGBB` 格式。
#[tauri::command]
async fn tag_add(tag: Tag, manager: State<'_, SharedManager>) -> Result<Tag, String> {
    if tag.id.trim().is_empty() {
        return Err("标签 ID 不能为空".into());
    }
    if tag.name.trim().is_empty() {
        return Err("标签名称不能为空".into());
    }
    validate_tag_color(&tag.color)?;
    manager.store.tag_add(tag).await
}

/// 更新标签（Task 25）。`name` 重复时返回中文错误。
#[tauri::command]
async fn tag_update(tag: Tag, manager: State<'_, SharedManager>) -> Result<(), String> {
    if tag.name.trim().is_empty() {
        return Err("标签名称不能为空".into());
    }
    validate_tag_color(&tag.color)?;
    manager.store.tag_update(tag).await
}

/// 删除标签（Task 25）。关联的 task_tags 由外键级联清理。
#[tauri::command]
async fn tag_delete(id: String, manager: State<'_, SharedManager>) -> Result<(), String> {
    manager.store.tag_delete(&id).await
}

/// 列出全部标签，按 name 升序排列（Task 25）。
#[tauri::command]
async fn tag_list(manager: State<'_, SharedManager>) -> Result<Vec<Tag>, String> {
    manager.store.tag_list().await
}

/// 替换任务的全部标签关联（Task 25）。
/// `tag_ids` 中不存在的 tag_id 会因外键约束失败。
#[tauri::command]
async fn task_tags_set(
    task_id: String,
    tag_ids: Vec<String>,
    manager: State<'_, SharedManager>,
) -> Result<(), String> {
    manager.store.task_tags_set(&task_id, tag_ids).await
}

/// 获取单个任务的标签列表（Task 25）。
#[tauri::command]
async fn task_tags_get(
    task_id: String,
    manager: State<'_, SharedManager>,
) -> Result<Vec<Tag>, String> {
    manager.store.task_tags_get(&task_id).await
}

/// 列出全部任务-标签关联，按 task_id 分组返回 HashMap（Task 25）。
#[tauri::command]
async fn task_tags_list_all(
    manager: State<'_, SharedManager>,
) -> Result<std::collections::HashMap<String, Vec<Tag>>, String> {
    manager.store.task_tags_list_all().await
}

/// Task 32.1 / 32.4：立即检测当前网络是否为计量网络。
///
/// 前端"立即检查"按钮调用此命令；返回 `true` 表示当前为计量网络。
/// 失败时返回 `false`（安全回退），不向上层抛错。
#[tauri::command]
async fn network_check_metered() -> Result<bool, String> {
    Ok(network_awareness::detect_metered_network()
        .await
        .unwrap_or(false))
}

#[tauri::command]
fn app_exit(app: tauri::AppHandle) {
    app.exit(0);
}

/// 打开日志目录（Task 23.3）。
///
/// 使用系统默认文件管理器打开日志目录。
/// 路径解析与 `setup` 中一致：环境变量 > 便携标记 > `app_data_dir`。
/// 路径不返回前端，避免暴露绝对路径。
#[tauri::command]
async fn open_logs_dir(app: tauri::AppHandle) -> Result<(), String> {
    let data_dir = portable::resolve_data_dir(&app);
    let logs_dir = data_dir.join("logs");
    if !logs_dir.exists() {
        std::fs::create_dir_all(&logs_dir).map_err(|e| format!("无法创建日志目录：{e}"))?;
    }
    open::that(&logs_dir).map_err(|e| format!("无法打开日志目录：{e}"))
}

/// 导出最近 24 小时日志（Task 23.4）。
///
/// 读取日志目录下最近 24 小时修改过的 `maobu.log*` 文件，
/// 对每行再次调用 `redact_sensitive`（双保险），拼接后写入 `output_path`。
///
/// 路径解析与 `setup` 中一致：优先使用 `logging::log_dir()`（已初始化的全局目录），
/// 回退到 `portable::resolve_data_dir` 推导的 logs 子目录。
///
/// 输出为纯文本（不引入 zip 依赖，保持紧凑），文件名建议使用 `.log` 后缀。
#[tauri::command]
async fn export_recent_logs(output_path: String, app: tauri::AppHandle) -> Result<usize, String> {
    let logs_dir = match logging::log_dir() {
        Some(dir) => dir.to_path_buf(),
        None => {
            // 日志系统未初始化（异常路径），回退到 portable::resolve_data_dir/logs
            let data_dir = portable::resolve_data_dir(&app);
            let logs_dir = data_dir.join("logs");
            if !logs_dir.exists() {
                return Err("日志目录不存在，请先运行应用一段时间生成日志".into());
            }
            logs_dir
        }
    };

    let files = logging::recent_log_files_in(&logs_dir, 24)?;
    if files.is_empty() {
        return Err("最近 24 小时内没有日志文件".into());
    }
    let count = files.len();
    logging::write_logs_to_file(&files, std::path::Path::new(&output_path))?;
    Ok(count)
}

// ===== Task 29：maobu:// 深链与 .maobu-task 文件关联 =====

/// `deep-link-received` 事件 payload。
///
/// - `add`：携带 `url`，前端打开新建任务对话框并预填。
/// - `import`：携带 `count`，前端显示导入成功 toast。
#[derive(Clone, serde::Serialize)]
struct DeepLinkReceivedPayload {
    action: &'static str,
    url: Option<String>,
    count: Option<usize>,
}

// ===== Task 34：便携版 / 应用信息 =====

/// 应用信息（Task 34.3）。
///
/// 由 `app_get_info` 命令返回，前端用于在设置页"关于"分组显示便携模式状态。
/// - `version`：编译期 `CARGO_PKG_VERSION`
/// - `portable_mode`：便携模式是否生效（环境变量覆盖时不视为便携）
/// - `data_dir`：当前生效的数据目录绝对路径
#[derive(Clone, serde::Serialize)]
struct AppInfo {
    version: &'static str,
    portable_mode: bool,
    data_dir: String,
}

/// 返回应用信息（Task 34.3）。
///
/// 前端在设置页"关于"分组调用此命令，便携模式启用时显示醒目提示
/// "便携模式已启用，数据存储于 EXE 同目录"。
///
/// `data_dir` 返回绝对路径字符串，仅用于在关于页展示，不用于其他用途。
#[tauri::command]
fn app_get_info(app: tauri::AppHandle) -> Result<AppInfo, String> {
    let data_dir = portable::resolve_data_dir(&app);
    Ok(AppInfo {
        version: env!("CARGO_PKG_VERSION"),
        portable_mode: portable::is_portable_mode_effective(),
        data_dir: data_dir.to_string_lossy().to_string(),
    })
}

/// 注册 `maobu://` 深链处理器。
///
/// 同时处理两种入口：
/// 1. `deep-link://new-url` 事件：程序已运行时，用户点击 `maobu://` 链接（由系统转发到运行中的实例）。
/// 2. `get_current`：程序通过 `maobu://` 链接冷启动时，URL 由安装器写入命令行。
///
/// `add` 动作只把 URL 透传到前端 `deep-link-received` 事件，由 NewTaskDialog 让用户确认；
/// `pause`/`resume` 直接调用 manager.action，失败时发 `deep-link-error`。
fn register_deep_link_handler(app: &tauri::AppHandle, manager: SharedManager) {
    use tauri_plugin_deep_link::DeepLinkExt;

    // 在 Windows/Linux 上动态注册 maobu:// 协议以支持开发/便携模式下的深链唤醒。
    if system_integration::allowed() {
        if let Err(error) = app.deep_link().register("maobu") {
            tracing::warn!(reason=%manager::redact_sensitive(&error.to_string()), "注册 maobu 深链失败，可在设置中重试");
        }
    }

    // 监听运行时 deep-link 事件（插件 emit "deep-link://new-url"，payload 为 Vec<url::Url>）。
    let event_app = app.clone();
    let event_manager = manager.clone();
    app.listen("deep-link://new-url", move |event| {
        let payload = event.payload();
        let urls: Vec<String> = match serde_json::from_str(payload) {
            Ok(urls) => urls,
            Err(_) => {
                let _ = event_app.emit("deep-link-error", "深链事件 payload 格式无效".to_string());
                return;
            }
        };
        for uri in urls {
            dispatch_deep_link(&event_app, &event_manager, &uri);
        }
    });

    // 处理冷启动时通过 maobu:// 链接启动的情况。
    let current_app = app.clone();
    let current_manager = manager.clone();
    if let Ok(Some(urls)) = app.deep_link().get_current() {
        for url in urls {
            let uri = url.to_string();
            dispatch_deep_link(&current_app, &current_manager, &uri);
        }
    }
}

/// 解析并分发单个 `maobu://` URI。
fn dispatch_deep_link(app: &tauri::AppHandle, manager: &SharedManager, uri: &str) {
    match parse_deep_link(uri) {
        Ok(DeepLinkAction::Add { url }) => {
            main_window::spawn_show_or_create(app.clone(), None, Some(url));
        }
        Ok(DeepLinkAction::Pause { id }) => {
            let app = app.clone();
            let manager = manager.clone();
            tauri::async_runtime::spawn(async move {
                if let Err(error) = manager.action(&id, "pause").await {
                    let _ = app.emit("deep-link-error", error);
                }
            });
        }
        Ok(DeepLinkAction::Resume { id }) => {
            let app = app.clone();
            let manager = manager.clone();
            tauri::async_runtime::spawn(async move {
                if let Err(error) = manager.action(&id, "resume").await {
                    let _ = app.emit("deep-link-error", error);
                }
            });
        }
        Err(error) => {
            let _ = app.emit("deep-link-error", error);
        }
    }
}

/// 处理 `.maobu-task` 文件双击。
///
/// Windows 在文件关联双击时把文件路径作为 argv 传入。仅处理第一个匹配的文件，
/// 避免一次导入多个文件造成困惑。导入使用用户当前的 `download_dir` 作为目标目录。
async fn handle_maobu_task_file(app: &tauri::AppHandle, manager: &SharedManager) {
    let target = match std::env::args().skip(1).find(|arg| {
        std::path::Path::new(arg)
            .extension()
            .and_then(|ext| ext.to_str())
            .is_some_and(|ext| ext.eq_ignore_ascii_case("maobu-task"))
    }) {
        Some(path) => path,
        None => return,
    };

    let path = std::path::PathBuf::from(&target);
    if !path.exists() {
        let _ = app.emit("deep-link-error", format!("任务文件不存在：{target}"));
        return;
    }
    if !path.is_absolute() {
        let _ = app.emit(
            "deep-link-error",
            format!("任务文件路径必须是绝对路径：{target}"),
        );
        return;
    }

    let settings = manager.settings().await;
    let destination = settings.download_dir.clone();
    if destination.trim().is_empty() {
        let _ = app.emit(
            "deep-link-error",
            "请先在设置中指定默认下载目录".to_string(),
        );
        return;
    }

    match manager.import_tasks(&target, &destination).await {
        Ok(tasks) => {
            let _ = app.emit(
                "deep-link-received",
                DeepLinkReceivedPayload {
                    action: "import",
                    url: None,
                    count: Some(tasks.len()),
                },
            );
        }
        Err(error) => {
            let _ = app.emit("deep-link-error", format!("导入任务失败：{error}"));
        }
    }
}

// ===== Task 28：系统托盘进度显示 =====
//
// 设计要点（AGENTS.md §3 §8）：
// - 事件驱动：监听 `task-updated` / `task-created` / `task-removed` 事件触发更新，
//   不引入轮询。
// - 节流：同一秒内最多触发一次即时更新；如果事件继续到来，安排一次延迟更新，
//   保证下载完成后最终状态会被刷新到托盘。
// - 真实状态：进度、ETA 与活动任务数来自 `manager.list()`，不使用模拟数据。
// - 安全：`unwrap`/`expect` 仅用于不可恢复的不变量；网络/DB 错误返回 `Result`。

use std::sync::atomic::{AtomicBool, AtomicU64, Ordering as AtomicOrdering};
use std::time::{Duration as StdDuration, SystemTime, UNIX_EPOCH};

/// 托盘进度更新的最小间隔（毫秒）。与原 `manager::update_tray_tooltip` 节流一致，
/// 避免 250ms 报告循环在多任务并发下刷屏。
const TRAY_UPDATE_THROTTLE_MS: u64 = 1_000;

static TRAY_LAST_UPDATE_MS: AtomicU64 = AtomicU64::new(0);
static TRAY_DEFERRED_PENDING: AtomicBool = AtomicBool::new(false);

fn now_millis_for_tray() -> u64 {
    SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map(|d| d.as_millis() as u64)
        .unwrap_or(0)
}

/// 异步更新托盘图标与 tooltip。
///
/// - 读取 `manager.list()` 获取全部任务（事件已先持久化到 DB）。
/// - 调用 `tray_icon::compute_tray_progress` 聚合进度。
/// - 调用 `tray_icon::format_tray_tooltip` 生成 tooltip 文本。
/// - 调用 `tray_icon::render_progress_icon` 在基础图标上叠加百分比徽章。
///
/// 错误（DB 查询失败、图标生成失败）会被吞掉并回退到默认图标，
/// 因为托盘失败不应影响下载流程（AGENTS.md §7）。
async fn update_tray_progress(app: &tauri::AppHandle, manager: &SharedManager) {
    let Some(tray) = app.tray_by_id("main-tray") else {
        // 托盘尚未构建（启动早期）或构建失败。
        return;
    };
    let rows = match manager.store.list_active_tray_rows().await {
        Ok(list) => list,
        Err(_) => return,
    };
    let progress = tray_icon::compute_tray_progress_from_rows(&rows);
    let tooltip = tray_icon::format_tray_tooltip(&progress);
    let _ = tray.set_tooltip(Some(tooltip));

    let Some(base) = app.default_window_icon() else {
        // 无基础图标，仅更新 tooltip。
        return;
    };
    if let Err(_err) = tray.set_icon(Some(base.clone())) {
        // 设置失败时静默回退，避免阻断核心下载流程
    }
}

/// 节流触发托盘更新。
///
/// - 若距离上次更新 ≥ `TRAY_UPDATE_THROTTLE_MS`：立即异步更新。
/// - 否则：安排一次延迟任务，确保事件流尾部状态最终会被刷新。
/// - 同时只允许一个延迟任务挂起（`TRAY_DEFERRED_PENDING` 去重）。
fn schedule_tray_update(app: tauri::AppHandle, manager: SharedManager) {
    let now = now_millis_for_tray();
    let last = TRAY_LAST_UPDATE_MS.load(AtomicOrdering::Relaxed);
    if now.saturating_sub(last) >= TRAY_UPDATE_THROTTLE_MS {
        TRAY_LAST_UPDATE_MS.store(now, AtomicOrdering::Relaxed);
        let app_clone = app.clone();
        let manager_clone = manager.clone();
        tauri::async_runtime::spawn(async move {
            update_tray_progress(&app_clone, &manager_clone).await;
        });
        return;
    }
    if TRAY_DEFERRED_PENDING.swap(true, AtomicOrdering::SeqCst) {
        return;
    }
    let app_clone = app.clone();
    let manager_clone = manager.clone();
    tauri::async_runtime::spawn(async move {
        let elapsed_since_last = now_millis_for_tray().saturating_sub(last);
        let delay_ms = TRAY_UPDATE_THROTTLE_MS
            .saturating_sub(elapsed_since_last)
            .max(100);
        tokio::time::sleep(StdDuration::from_millis(delay_ms)).await;
        TRAY_DEFERRED_PENDING.store(false, AtomicOrdering::SeqCst);
        update_tray_progress(&app_clone, &manager_clone).await;
        TRAY_LAST_UPDATE_MS.store(now_millis_for_tray(), AtomicOrdering::Relaxed);
    });
}

/// 注册托盘进度更新的事件监听（Task 28）。
///
/// 监听 `task-updated` / `task-created` / `task-removed` 三类事件，
/// 通过 `schedule_tray_update` 触发节流更新。监听器在 `setup` 中注册，
/// 保证任务状态变化能反映到托盘图标与 tooltip。
fn register_tray_progress_listener(app: &tauri::AppHandle, manager: SharedManager) {
    for event in ["task-updated", "task-created", "task-removed"] {
        let app_clone = app.clone();
        let manager_clone = manager.clone();
        app.listen_any(event, move |_event| {
            schedule_tray_update(app_clone.clone(), manager_clone.clone());
        });
    }
}

// ===== Task 32：网络环境感知（计量网络检测 + 自动暂停）=====

/// `metered-network-detected` 事件 payload。
///
/// 后端在 `pause_tasks_for_metered_network` 实际暂停了 ≥1 个任务时 emit。
/// 前端据此弹出 toast "当前为计量网络，已暂停 N 个任务"。
#[derive(Clone, serde::Serialize)]
struct MeteredNetworkDetectedPayload {
    /// 本次被自动暂停的任务数（仅统计从 Downloading 切到 PausedByMetered 的任务）。
    paused_count: usize,
}

/// 计量网络定时检查间隔。60 秒一次不属于高频轮询（AGENTS.md §8）。
const METERED_CHECK_INTERVAL_SECS: u64 = 60;

/// 启动计量网络定时检查（Task 32.1 / 32.2 / 32.3）。
///
/// 每 60 秒执行一次：
/// 1. 调用 `network_awareness::detect_metered_network()` 读取系统网络计费状态。
/// 2. 读取 `AppSettings::metered_auto_pause` 与 `user_resumed_after_metered`，
///    通过 `should_pause_for_metered` 决定是否应自动暂停。
/// 3. 满足条件时调用 `pause_tasks_for_metered_network`，若实际暂停任务数 > 0
///    则 emit `metered-network-detected` 事件，前端展示 toast。
/// 4. 网络从计量切换为非计量时，调用 `clear_user_resumed_after_metered`
///    清零用户标记，使下次进入计量网络时仍能触发自动暂停。
///
/// 错误处理（AGENTS.md §7）：
/// - 检测失败：安全回退到非计量（`detect_metered_network` 已封装）。
/// - 暂停失败：记录到日志但不中断定时循环。
/// - 清零标记失败：同样不中断循环，下次检查会重试。
fn spawn_metered_network_check(app: tauri::AppHandle, manager: SharedManager) {
    tauri::async_runtime::spawn(async move {
        // 上一次检查时是否处于计量网络。用于检测"计量 → 非计量"的状态转换，
        // 触发 clear_user_resumed_after_metered。
        let mut was_metered = false;
        loop {
            if manager.is_shutting_down() {
                return;
            }
            let settings = manager.settings().await;
            let has_active = manager.has_active_downloads().await;
            if !network_awareness::should_monitor_metered_network(
                settings.metered_auto_pause,
                has_active,
                was_metered,
                settings.user_resumed_after_metered,
            ) {
                // 空闲或未启用计量自动暂停时彻底休眠，不唤醒、不查网络。
                manager.wait_metered_wake().await;
                continue;
            }

            let is_metered = network_awareness::detect_metered_network()
                .await
                .unwrap_or(false);

            let settings = manager.settings().await;
            let should_pause = network_awareness::should_pause_for_metered(
                settings.metered_auto_pause,
                is_metered,
                settings.user_resumed_after_metered,
            );

            if should_pause {
                match manager.pause_tasks_for_metered_network().await {
                    Ok(count) if count > 0 => {
                        let _ = app.emit(
                            "metered-network-detected",
                            MeteredNetworkDetectedPayload {
                                paused_count: count,
                            },
                        );
                    }
                    Ok(_) => {}
                    Err(err) => {
                        tracing::warn!("计量网络自动暂停失败：{err}");
                    }
                }
            }

            // 状态转换：计量 → 非计量，清零用户标记，使下次计量时仍能自动暂停。
            if was_metered && !is_metered {
                if let Err(err) = manager.clear_user_resumed_after_metered().await {
                    tracing::warn!("清零 user_resumed_after_metered 失败：{err}");
                }
            }
            was_metered = is_metered;

            tokio::select! {
                _ = manager.wait_metered_wake() => {},
                _ = tokio::time::sleep(StdDuration::from_secs(METERED_CHECK_INTERVAL_SECS)) => {},
            }
        }
    });
}

// ===== Task 35：命令行接口执行 =====
//
// 设计要点（AGENTS.md §3 §7 §8）：
// - CLI 子命令在无 GUI 环境下执行，直接操作 Store（SQLite）。
// - 不调用 `unwrap()` / `expect()`，所有可恢复错误返回中文错误信息。
// - 认证信息（Cookie/Authorization/代理密码）不写入日志或输出。
// - `list` 输出表格（ID | 状态 | 文件名 | 进度 | 速度），进度与速度来自真实 DB 状态。
// - 当 GUI 正在运行时，CLI 写操作（pause/resume/remove）更新 DB，
//   GUI 调度器会在下次循环感知到状态变化。`add` 创建的任务会被 GUI 调度器拾取。

/// 返回当前时间的毫秒时间戳（UNIX_EPOCH）。
fn cli_now_millis() -> u64 {
    SystemTime::now()
        .duration_since(SystemTime::UNIX_EPOCH)
        .map(|d| d.as_millis() as u64)
        .unwrap_or(0)
}

/// 把文件名中的 Windows 非法字符替换为 `_`，并限制长度。
fn cli_safe_name(input: &str) -> String {
    let value: String = input
        .chars()
        .map(|c| {
            if "<>:\"/\\|?*".contains(c) || c.is_control() {
                '_'
            } else {
                c
            }
        })
        .collect();
    let value = value.trim_matches([' ', '.']);
    if value.is_empty() {
        "download".into()
    } else {
        value.chars().take(180).collect()
    }
}

/// 根据文件扩展名推断分类（与 manager::category 一致）。
fn cli_category(name: &str) -> String {
    match std::path::Path::new(name)
        .extension()
        .and_then(|x| x.to_str())
        .unwrap_or("")
        .to_ascii_lowercase()
        .as_str()
    {
        "mp4" | "mkv" | "mov" | "webm" | "m3u8" => "video",
        "mp3" | "wav" | "flac" | "aac" | "m4a" => "audio",
        "jpg" | "jpeg" | "png" | "gif" | "webp" | "svg" => "images",
        "zip" | "rar" | "7z" | "tar" | "gz" => "archives",
        "pdf" | "doc" | "docx" | "xls" | "xlsx" | "ppt" | "pptx" | "txt" => "documents",
        "exe" | "msi" | "dmg" | "pkg" | "appimage" => "apps",
        _ => "other",
    }
    .into()
}

/// 把速度（字节/秒）格式化为人类可读字符串。
fn cli_format_speed(bytes_per_sec: u64) -> String {
    if bytes_per_sec == 0 {
        return "0 B/s".into();
    }
    const UNITS: [&str; 4] = ["B/s", "KB/s", "MB/s", "GB/s"];
    let mut value = bytes_per_sec as f64;
    let mut unit_idx = 0;
    while value >= 1024.0 && unit_idx < UNITS.len() - 1 {
        value /= 1024.0;
        unit_idx += 1;
    }
    if unit_idx == 0 {
        format!("{} {}", bytes_per_sec, UNITS[0])
    } else {
        format!("{:.1} {}", value, UNITS[unit_idx])
    }
}

/// 解析 CLI 模式下的数据目录（无 AppHandle）。
///
/// 优先级与 `portable::resolve_data_dir` 一致：
/// 1. 环境变量 `MAOBU_FETCH_DATA_DIR` / `LUMAGET_DATA_DIR`
/// 2. 便携模式 `EXE_DIR/data/`
/// 3. 平台默认 `%APPDATA%/app.lumaget.desktop`（Windows）等
fn cli_resolve_data_dir() -> Result<PathBuf, String> {
    if let Some(dir) = portable::current_data_dir() {
        return Ok(dir);
    }
    // 平台默认：与 Tauri app_data_dir 行为一致。
    // 标识符 `app.lumaget.desktop` 是兼容标识，不得修改（AGENTS.md §2）。
    #[cfg(windows)]
    {
        if let Some(appdata) = std::env::var_os("APPDATA") {
            return Ok(PathBuf::from(appdata).join("app.lumaget.desktop"));
        }
        return Err("无法确定应用数据目录：APPDATA 环境变量未设置".into());
    }
    #[cfg(not(windows))]
    {
        if let Some(home) = std::env::var_os("HOME") {
            return Ok(PathBuf::from(home)
                .join(".config")
                .join("app.lumaget.desktop"));
        }
        return Err("无法确定应用数据目录：HOME 环境变量未设置".into());
    }
}

/// 打开 CLI 模式下的 Store。
fn cli_open_store() -> Result<Arc<Store>, String> {
    let data_dir = cli_resolve_data_dir()?;
    std::fs::create_dir_all(&data_dir).map_err(|e| format!("无法创建数据目录：{e}"))?;
    let store = Store::open(data_dir)?;
    Ok(Arc::new(store))
}

/// 执行 `add` 子命令：创建并插入一个新任务。
async fn cli_add(
    store: &Arc<Store>,
    url: String,
    out: Option<String>,
    connections: Option<u8>,
) -> Result<String, String> {
    let parsed =
        url::Url::parse(url.trim()).map_err(|_| "请输入有效的 HTTP/HTTPS 链接".to_string())?;
    if !matches!(parsed.scheme(), "http" | "https") {
        return Err("仅支持 HTTP/HTTPS 链接".into());
    }

    let settings = store.get_settings().await?;

    // 从 URL 推导默认文件名
    let url_filename = parsed
        .path_segments()
        .and_then(|mut s| s.next_back())
        .filter(|s| !s.is_empty())
        .unwrap_or("download");

    // 根据 --out 决定文件名与目标目录
    let (file_name, destination) = match out.as_deref() {
        Some(out_path) => {
            let path = std::path::Path::new(out_path);
            let is_dir = path.is_dir()
                || out_path.ends_with('/')
                || out_path.ends_with('\\')
                || out_path.ends_with(std::path::MAIN_SEPARATOR);
            if is_dir {
                let dir = normalize_directory(out_path);
                let fname = cli_safe_name(url_filename);
                (fname, dir)
            } else {
                let fname = path
                    .file_name()
                    .and_then(|n| n.to_str())
                    .map(cli_safe_name)
                    .unwrap_or_else(|| cli_safe_name(url_filename));
                let dir = path
                    .parent()
                    .and_then(|p| p.to_str())
                    .filter(|s| !s.is_empty())
                    .map(normalize_directory)
                    .unwrap_or_else(|| settings.download_dir.clone());
                (fname, dir)
            }
        }
        None => {
            let fname = cli_safe_name(url_filename);
            (fname, settings.download_dir.clone())
        }
    };

    let id = uuid::Uuid::new_v4().to_string();
    let connection_count = connections
        .unwrap_or(settings.connections_per_download)
        .clamp(1, 32);
    // 在 file_name move 之前计算 category，避免 E0382。
    let category = cli_category(&file_name);

    let task = DownloadTask {
        id: id.clone(),
        url: parsed.to_string(),
        file_name,
        destination,
        total_bytes: 0,
        downloaded_bytes: 0,
        speed: 0,
        eta_seconds: None,
        status: models::TaskStatus::Queued,
        error: None,
        created_at: cli_now_millis(),
        completed_at: None,
        scheduled_at: None,
        category,
        queue_position: store.next_queue_position().await?,
        priority: 0,
        retry_count: 0,
        max_retries: settings.max_retries,
        checksum_sha256: None,
        expected_checksum: None,
        source: "cli".into(),
        etag: None,
        last_modified: None,
        final_url: None,
        response_status: None,
        content_type: None,
        accepts_ranges: None,
        headers: std::collections::HashMap::new(),
        media: None,
        per_task_speed_limit: 0,
        collision_policy: CollisionPolicy::Rename,
        completion_action: CompletionAction::None,
        connection_count,
        active_connections: 0,
        segments: Vec::new(),
        retry_policy_override: None,
        proxy_override: None,
        proxy_auth: None,
        task_kind: crate::models::TaskKind::Http,
        bt_meta: None,
        bt_runtime: None,
        cloud_refresh: None,
        method: None,
        body: None,
    };

    store.upsert_task(&task).await?;
    Ok(id)
}

/// 执行 `list` 子命令：打印任务表格。
async fn cli_list(store: &Arc<Store>, status_filter: Option<String>) -> Result<(), String> {
    let tasks = store.list_tasks().await?;
    let filtered: Vec<&DownloadTask> = match status_filter.as_deref() {
        Some(filter) if !filter.is_empty() => tasks
            .iter()
            .filter(|t| t.status.as_str() == filter)
            .collect(),
        _ => tasks.iter().collect(),
    };

    if filtered.is_empty() {
        println!("没有匹配的任务");
        return Ok(());
    }

    // 表头
    println!(
        "{:<36} {:<14} {:<30} {:>8} {:>12}",
        "ID", "状态", "文件名", "进度", "速度"
    );
    println!("{}", "-".repeat(104));

    for task in filtered {
        let progress = if task.total_bytes > 0 {
            format!(
                "{:.1}%",
                (task.downloaded_bytes as f64 / task.total_bytes as f64) * 100.0
            )
        } else {
            "?".to_string()
        };
        let speed = cli_format_speed(task.speed);
        // 截断过长的文件名以保持表格对齐
        let truncated_name: String = task.file_name.chars().take(28).collect();
        println!(
            "{:<36} {:<14} {:<30} {:>8} {:>12}",
            task.id,
            task.status.as_str(),
            truncated_name,
            progress,
            speed
        );
    }
    Ok(())
}

/// 执行 `pause` / `resume` 子命令：更新任务状态。
async fn cli_action(store: &Arc<Store>, id: &str, action: &str) -> Result<(), String> {
    let mut task = store
        .get_task(id)
        .await?
        .ok_or_else(|| "任务不存在".to_string())?;

    match action {
        "pause" => {
            if task.status == models::TaskStatus::Completed {
                return Ok(());
            }
            task.status = models::TaskStatus::Paused;
            task.speed = 0;
            task.eta_seconds = None;
            task.active_connections = 0;
        }
        "resume" => {
            if task.status == models::TaskStatus::Completed {
                return Ok(());
            }
            task.status = if task.scheduled_at.is_some_and(|t| t > cli_now_millis()) {
                models::TaskStatus::Scheduled
            } else {
                models::TaskStatus::Queued
            };
            task.completed_at = None;
            task.error = None;
            task.active_connections = 0;
        }
        _ => return Err(format!("未知操作：{action}")),
    }

    store.upsert_task(&task).await?;
    Ok(())
}

/// 执行 `remove` 子命令：删除任务记录，可选删除文件。
async fn cli_remove(store: &Arc<Store>, id: &str, delete_file: bool) -> Result<(), String> {
    let task = store
        .get_task(id)
        .await?
        .ok_or_else(|| "任务不存在".to_string())?;

    if task.task_kind == models::TaskKind::Bt {
        let engine = bt::BtEngine::with_data_dir(store.data_dir().join("session"));
        // 离线维护不启动会话、DHT 或任何下载连接。
        engine.remove_task_offline(&task).await?;
        if delete_file {
            bt::delete_task_files(&task).await?;
        }
    } else if delete_file {
        manager::delete_http_task_files(&task, store).await?;
    }

    store.remove_task(id).await?;
    Ok(())
}

/// CLI 入口：执行子命令并返回退出码。
///
/// 由 `main.rs` 调用。`Run` 变体不应到达此函数（main.rs 直接启动 GUI）。
/// 其他变体打开 Store、执行操作、打印结果到 stdout/stderr，返回退出码。
pub fn run_cli(command: CliCommand) -> i32 {
    match command {
        CliCommand::Run { .. } => {
            // 不应到达此处；main.rs 会直接调用 run()。
            run()
        }
        CliCommand::Add {
            url,
            out,
            connections,
        } => {
            let store = match cli_open_store() {
                Ok(s) => s,
                Err(e) => {
                    eprintln!("{e}");
                    return 1;
                }
            };
            match tauri::async_runtime::block_on(cli_add(&store, url, out, connections)) {
                Ok(id) => {
                    println!("Task created: {id}");
                    0
                }
                Err(e) => {
                    eprintln!("{e}");
                    1
                }
            }
        }
        CliCommand::List { status } => {
            let store = match cli_open_store() {
                Ok(s) => s,
                Err(e) => {
                    eprintln!("{e}");
                    return 1;
                }
            };
            match tauri::async_runtime::block_on(cli_list(&store, status)) {
                Ok(()) => 0,
                Err(e) => {
                    eprintln!("{e}");
                    1
                }
            }
        }
        CliCommand::Pause { id } => {
            let store = match cli_open_store() {
                Ok(s) => s,
                Err(e) => {
                    eprintln!("{e}");
                    return 1;
                }
            };
            match tauri::async_runtime::block_on(cli_action(&store, &id, "pause")) {
                Ok(()) => {
                    println!("OK");
                    0
                }
                Err(e) => {
                    eprintln!("{e}");
                    1
                }
            }
        }
        CliCommand::Resume { id } => {
            let store = match cli_open_store() {
                Ok(s) => s,
                Err(e) => {
                    eprintln!("{e}");
                    return 1;
                }
            };
            match tauri::async_runtime::block_on(cli_action(&store, &id, "resume")) {
                Ok(()) => {
                    println!("OK");
                    0
                }
                Err(e) => {
                    eprintln!("{e}");
                    1
                }
            }
        }
        CliCommand::Remove { id, delete_file } => {
            let store = match cli_open_store() {
                Ok(s) => s,
                Err(e) => {
                    eprintln!("{e}");
                    return 1;
                }
            };
            match tauri::async_runtime::block_on(cli_remove(&store, &id, delete_file)) {
                Ok(()) => {
                    println!("OK");
                    0
                }
                Err(e) => {
                    eprintln!("{e}");
                    1
                }
            }
        }
        CliCommand::Play { .. } | CliCommand::ViewImage { .. } => {
            run()
        }
    }
}

/// 单实例回调：第二个实例启动时把 argv 转发到运行中的实例（Task 35.5）。
///
/// 当用户在 GUI 已运行时执行 CLI 命令（如 `maobu add <url>`），
/// `tauri-plugin-single-instance` 会把 argv 转发到首个实例并退出第二个实例。
/// 此回调解析转发的 argv 并在运行中的 manager 上执行。
///
/// 限制：CLI 输出会写入首个实例的 stdout；Windows 发布构建（GUI 子系统）
/// 检查当前是否有正在运行的 GUI 实例。
pub fn is_gui_running() -> bool {
    use std::net::{SocketAddr, TcpStream};
    use std::time::Duration;

    if let Ok(addr) = "127.0.0.1:17433".parse::<SocketAddr>() {
        TcpStream::connect_timeout(&addr, Duration::from_millis(150)).is_ok()
    } else {
        false
    }
}

/// 在 Windows 上可靠地唤醒、恢复并置顶聚焦主窗口（穿透 Windows Foreground Lockout）。
pub fn bring_window_to_front(window: &tauri::WebviewWindow) {
    let _ = window.show();
    let _ = window.unminimize();
    #[cfg(windows)]
    {
        let _ = window.set_always_on_top(true);
        let _ = window.set_always_on_top(false);
    }
    let _ = window.set_focus();
    tracing::info!("bring_window_to_front: 主窗口已唤醒并置顶聚焦");
}

fn handle_single_instance_forward(app: &tauri::AppHandle, argv: Vec<String>) {
    // 检查 argv 是否包含 deep link 或 .maobu-task 关联文件
    for arg in argv.iter().skip(1) {
        if arg.starts_with("maobu://") {
            let manager = app.state::<SharedManager>().inner().clone();
            dispatch_deep_link(app, &manager, arg);
        } else if arg.ends_with(".maobu-task") || arg.ends_with(".maobu") {
            let manager = app.state::<SharedManager>().inner().clone();
            let app_clone = app.clone();
            let file_path = arg.clone();
            tauri::async_runtime::spawn(async move {
                let default_dir = manager.settings().await.download_dir;
                match manager.import_tasks(&file_path, &default_dir).await {
                    Ok(tasks) if !tasks.is_empty() => {
                        let _ = app_clone.emit("tasks-imported", tasks.len() as u32);
                    }
                    Ok(_) => {}
                    Err(err) => {
                        eprintln!("单实例文件导入失败：{err}");
                    }
                }
            });
        }
    }

    let command = match cli::parse_args(argv) {
        Ok(cmd) => cmd,
        Err(error) => {
            eprintln!("单实例转发参数解析失败：{error}");
            return;
        }
    };

    match command {
        CliCommand::Run { autostart } => {
            // 无子命令：用户再次启动了 GUI。
            // 若不是自启标志转发，则唤醒并聚焦主窗口（若处于零窗口托盘态则按需创建）。
            if !autostart {
                main_window::spawn_show_or_create(app.clone(), None, None);
            }
        }
        CliCommand::Play { path } => {
            let _ = open_or_focus_player_window(app, &path, None);
        }
        CliCommand::ViewImage { paths } => {
            for path in paths {
                let _ = open_or_focus_image_window(app, &path, None);
            }
        }
        other => {
            // CLI 子命令：在运行中的 manager 上执行。
            // 取出 owned Arc<DownloadManager>，避免 `app` 引用逃逸到 spawn 闭包。
            let manager: SharedManager = app.state::<SharedManager>().inner().clone();
            let app_clone = app.clone();
            tauri::async_runtime::spawn(async move {
                let result = run_forwarded_command(&manager, other).await;
                if let Err(error) = result {
                    let _ = app_clone.emit("cli-forward-error", error);
                }
            });
        }
    }
}

/// 在运行中的 manager 上执行转发的 CLI 命令。
async fn run_forwarded_command(manager: &SharedManager, command: CliCommand) -> Result<(), String> {
    match command {
        CliCommand::Add {
            url,
            out,
            connections,
        } => {
            let request = NewTaskRequest {
                url,
                file_name: out.as_deref().and_then(|p| {
                    let path = std::path::Path::new(p);
                    if path.is_dir() || p.ends_with('/') || p.ends_with('\\') {
                        None
                    } else {
                        path.file_name()
                            .and_then(|n| n.to_str())
                            .map(|s| s.to_string())
                    }
                }),
                destination: out.as_deref().and_then(|p| {
                    let path = std::path::Path::new(p);
                    if path.is_dir() || p.ends_with('/') || p.ends_with('\\') {
                        Some(normalize_directory(p))
                    } else {
                        path.parent()
                            .and_then(|parent| parent.to_str())
                            .filter(|s| !s.is_empty())
                            .map(normalize_directory)
                    }
                }),
                headers: std::collections::HashMap::new(),
                scheduled_at: None,
                priority: 0,
                expected_checksum: None,
                source: Some("cli".into()),
                per_task_speed_limit: 0,
                collision_policy: CollisionPolicy::Rename,
                completion_action: CompletionAction::None,
                media: None,
                connection_count: connections,
                start_paused: false,
                user_edited_file_name: false,
                cloud_refresh: None,
                method: None,
                body: None,
            };
            let task = manager.add(request).await?;
            println!("Task created: {}", task.id);
            Ok(())
        }
        CliCommand::List { status } => {
            let tasks = manager.list().await?;
            let filtered: Vec<&DownloadTask> = match status.as_deref() {
                Some(filter) if !filter.is_empty() => tasks
                    .iter()
                    .filter(|t| t.status.as_str() == filter)
                    .collect(),
                _ => tasks.iter().collect(),
            };
            if filtered.is_empty() {
                println!("没有匹配的任务");
                return Ok(());
            }
            println!(
                "{:<36} {:<14} {:<30} {:>8} {:>12}",
                "ID", "状态", "文件名", "进度", "速度"
            );
            println!("{}", "-".repeat(104));
            for task in filtered {
                let progress = if task.total_bytes > 0 {
                    format!(
                        "{:.1}%",
                        (task.downloaded_bytes as f64 / task.total_bytes as f64) * 100.0
                    )
                } else {
                    "?".to_string()
                };
                let speed = cli_format_speed(task.speed);
                let truncated_name: String = task.file_name.chars().take(28).collect();
                println!(
                    "{:<36} {:<14} {:<30} {:>8} {:>12}",
                    task.id,
                    task.status.as_str(),
                    truncated_name,
                    progress,
                    speed
                );
            }
            Ok(())
        }
        CliCommand::Pause { id } => {
            manager.action(&id, "pause").await?;
            println!("OK");
            Ok(())
        }
        CliCommand::Resume { id } => {
            manager.action(&id, "resume").await?;
            println!("OK");
            Ok(())
        }
        CliCommand::Remove { id, delete_file } => {
            manager.remove(&id, delete_file).await?;
            println!("OK");
            Ok(())
        }
        CliCommand::Run { .. } | CliCommand::Play { .. } | CliCommand::ViewImage { .. } => Ok(()),
    }
}

async fn cloud_network(
    manager: &SharedManager,
) -> Result<crate::cloud_request::CloudRequestContext, String> {
    let settings = manager.settings().await;
    manager::cloud_request_context(&settings, None, tokio_util::sync::CancellationToken::new())
}

#[tauri::command]
#[allow(non_snake_case)]
async fn pikpak_inspect_share(
    url: String,
    pass_code: Option<String>,
    passCode: Option<String>,
    device_id: Option<String>,
    deviceId: Option<String>,
    manager: State<'_, SharedManager>,
) -> Result<pikpak::PikPakShareInfo, String> {
    let network = cloud_network(manager.inner()).await?;
    let effective_pass_code = pass_code.or(passCode);
    let effective_device_id = device_id.or(deviceId).unwrap_or_default();
    pikpak::inspect_pikpak_share_with_context(
        &url,
        effective_pass_code,
        &effective_device_id,
        &network,
    )
    .await
}

#[tauri::command]
#[allow(non_snake_case)]
async fn pikpak_resolve_file(
    share_id: Option<String>,
    shareId: Option<String>,
    file_id: Option<String>,
    fileId: Option<String>,
    pass_code_token: Option<String>,
    passCodeToken: Option<String>,
    device_id: Option<String>,
    deviceId: Option<String>,
    manager: State<'_, SharedManager>,
) -> Result<pikpak::PikPakDirectUrlResult, String> {
    let network = cloud_network(manager.inner()).await?;
    let effective_share_id = share_id.or(shareId).ok_or("缺少 share_id")?;
    let effective_file_id = file_id.or(fileId).ok_or("缺少 file_id")?;
    let effective_pass_code_token = pass_code_token.or(passCodeToken);
    let effective_device_id = device_id.or(deviceId).unwrap_or_default();
    pikpak::resolve_pikpak_file_with_context(
        &effective_share_id,
        &effective_file_id,
        effective_pass_code_token.as_deref(),
        &effective_device_id,
        &network,
    )
    .await
}

async fn cloud_share_credential(
    manager: &SharedManager,
    supplied: Option<String>,
    domain: &str,
) -> Option<String> {
    if let Some(value) = supplied.filter(|value| !value.trim().is_empty()) {
        return Some(value);
    }
    manager.store.media_credential_get_matching(domain).await.ok().flatten().map(|credential| credential.cookie)
}

#[tauri::command]
#[allow(non_snake_case)]
async fn quark_inspect_share(
    url: String,
    pass_code: Option<String>,
    passCode: Option<String>,
    cookie: Option<String>,
    allow_visible: Option<bool>,
    manager: State<'_, SharedManager>,
) -> Result<quark::QuarkShareInfo, String> {
    let network = cloud_network(manager.inner()).await?;
    let effective_pass_code = pass_code.or(passCode);
    cloud_request::share_with_account(
        || cloud_share_credential(manager.inner(), cookie, "pan.quark.cn"),
        |credential| quark::inspect_quark_share_for_selection(
            &url, effective_pass_code.clone(), credential, &network, allow_visible.unwrap_or(false),
        ),
    )
    .await
}

#[tauri::command]
#[allow(non_snake_case)]
async fn quark_resolve_file(
    pwd_id: Option<String>,
    pwdId: Option<String>,
    fid: Option<String>,
    share_fid_token: Option<String>,
    shareFidToken: Option<String>,
    stoken: Option<String>,
    cookie: Option<String>,
    allow_save: Option<bool>,
    allowSave: Option<bool>,
    track_refresh: Option<bool>,
    pass_code: Option<String>,
    expected_size: Option<u64>,
    manager: State<'_, SharedManager>,
) -> Result<quark::QuarkDirectUrlResult, String> {
    let network = cloud_network(manager.inner()).await?;
    let effective_pwd_id = pwd_id.or(pwdId).ok_or("缺少 pwd_id")?;
    let effective_fid = fid.ok_or("缺少 fid")?;
    let effective_share_fid_token = share_fid_token.or(shareFidToken);
    let allow_save = allow_save.or(allowSave).unwrap_or(false);
    let supplied_credential = cookie.as_deref().is_some_and(|value| !value.trim().is_empty());
    let refresh = track_refresh.unwrap_or(false).then_some(quark::QuarkRefreshOptions {
        pass_code: pass_code.as_deref(),
        expected_size,
    });
    let (id, file, token, share, network) = (
        effective_pwd_id.as_str(), effective_fid.as_str(),
        effective_share_fid_token.as_deref(), stoken.as_deref(), &network,
    );
    let mut direct = cloud_request::share_with_account(
        || cloud_share_credential(manager.inner(), cookie, "pan.quark.cn"),
        |credential| async move {
            quark::resolve_quark_file_with_refresh(
                id, file, token, share, credential.as_deref(), allow_save, refresh, network,
            )
            .await
        },
    )
    .await?;
    // A credential supplied only for this request cannot be replaced automatically by an unrelated vault entry.
    if supplied_credential
        && direct.cloud_refresh.as_ref().and_then(|meta| meta.quark.as_ref())
            .is_some_and(|meta| meta.used_account)
    {
        direct.cloud_refresh = None;
    }
    Ok(direct)
}

#[tauri::command]
#[allow(non_snake_case)]
async fn baidupan_inspect_share(
    url: String,
    pass_code: Option<String>,
    passCode: Option<String>,
    cookie: Option<String>,
    manager: State<'_, SharedManager>,
) -> Result<baidupan::BaiduShareInfo, String> {
    let network = cloud_network(manager.inner()).await?;
    let effective_pass_code = pass_code.or(passCode);
    let (url, pass, network) = (url.as_str(), effective_pass_code.as_deref(), &network);
    cloud_request::share_with_account(
        || cloud_share_credential(manager.inner(), cookie, "pan.baidu.com"),
        |credential| async move {
            baidupan::inspect_baidu_share_with_context(url, pass, credential.as_deref(), network).await
        },
    )
    .await
}

#[tauri::command]
#[allow(non_snake_case)]
async fn baidupan_resolve_file(
    surl: String,
    fs_id: Option<String>,
    fsId: Option<String>,
    share_id: Option<String>,
    shareId: Option<String>,
    uk: Option<String>,
    sign: Option<String>,
    timestamp: Option<i64>,
    seckey: Option<String>,
    randsk: Option<String>,
    cookie: Option<String>,
    manager: State<'_, SharedManager>,
) -> Result<baidupan::BaiduDirectUrlResult, String> {
    let network = cloud_network(manager.inner()).await?;
    let effective_fs_id = fs_id.or(fsId).ok_or("缺少 fs_id")?;
    let effective_share_id = share_id.or(shareId);
    let (surl, file, share, network) = (
        surl.as_str(), effective_fs_id.as_str(), effective_share_id.as_deref(), &network,
    );
    let (uk, sign, seckey, randsk) = (uk.as_deref(), sign.as_deref(), seckey.as_deref(), randsk.as_deref());
    cloud_request::share_with_account(
        || cloud_share_credential(manager.inner(), cookie, "pan.baidu.com"),
        |credential| async move {
            baidupan::resolve_baidu_file_with_context(
                surl, file, share, uk, sign, timestamp, seckey, randsk, credential.as_deref(), network,
            ).await
        },
    )
    .await
}

#[tauri::command]
#[allow(non_snake_case)]
async fn lanzou_inspect_share(
    url: String,
    pass_code: Option<String>,
    passCode: Option<String>,
    manager: State<'_, SharedManager>,
) -> Result<lanzou::LanzouShareInfo, String> {
    let network = cloud_network(manager.inner()).await?;
    let effective_pass_code = pass_code.or(passCode);
    let (url, pass, network) = (url.as_str(), effective_pass_code.as_deref(), &network);
    cloud_request::share_with_account(
        || lanzou_share_credential(manager.inner(), url),
        |cookie| async move {
            lanzou::inspect_lanzou_share_with_session(url, pass, cookie.as_deref(), network).await
        },
    ).await
}

#[tauri::command]
#[allow(non_snake_case)]
async fn lanzou_resolve_file(
    share_url: Option<String>,
    shareUrl: Option<String>,
    file_id: Option<String>,
    fileId: Option<String>,
    pass_code: Option<String>,
    passCode: Option<String>,
    manager: State<'_, SharedManager>,
) -> Result<lanzou::LanzouDirectUrlResult, String> {
    let network = cloud_network(manager.inner()).await?;
    let effective_url = share_url.or(shareUrl).unwrap_or_default();
    let effective_fid = file_id.or(fileId).unwrap_or_default();
    let effective_pass_code = pass_code.or(passCode);
    let (url, fid, pass, network) = (
        effective_url.as_str(), effective_fid.as_str(), effective_pass_code.as_deref(), &network,
    );
    cloud_request::share_with_account(
        || lanzou_share_credential(manager.inner(), url),
        |cookie| async move {
            lanzou::resolve_lanzou_file_with_session(url, fid, pass, cookie.as_deref(), network).await
        },
    )
    .await
}

async fn lanzou_share_credential(manager: &SharedManager, url: &str) -> Option<String> {
    let host = lanzou::share_host(url)?;
    manager
        .store
        .media_credential_get_matching(&host)
        .await
        .ok()
        .flatten()
        .map(|credential| credential.cookie)
}

#[tauri::command]
#[allow(non_snake_case)]
async fn pan123_inspect_share(
    url: String,
    pass_code: Option<String>,
    passCode: Option<String>,
    manager: State<'_, SharedManager>,
) -> Result<pan123::Pan123ShareInfo, String> {
    let network = cloud_network(manager.inner()).await?;
    let effective_pass_code = pass_code.or(passCode);
    let (url_ref, pass_ref, network_ref) = (
        url.as_str(),
        effective_pass_code.as_deref(),
        &network,
    );
    cloud_request::share_with_account(
        || cloud_share_credential(manager.inner(), None, "123pan.com"),
        |credential| async move {
            pan123::inspect_pan123_share_with_session(
                url_ref,
                pass_ref,
                credential.as_deref(),
                network_ref,
            )
            .await
        },
    )
    .await
}

#[tauri::command]
#[allow(non_snake_case)]
async fn pan123_resolve_file(
    share_key: Option<String>,
    shareKey: Option<String>,
    file_id: Option<i64>,
    fileId: Option<i64>,
    s3_key_flag: Option<String>,
    s3KeyFlag: Option<String>,
    size: u64,
    etag: String,
    pass_code: Option<String>,
    passCode: Option<String>,
    manager: State<'_, SharedManager>,
) -> Result<pan123::Pan123DirectUrlResult, String> {
    let network = cloud_network(manager.inner()).await?;
    let effective_key = share_key.or(shareKey).unwrap_or_default();
    let effective_fid = file_id.or(fileId).unwrap_or(0);
    let effective_s3 = s3_key_flag.or(s3KeyFlag).unwrap_or_default();
    let effective_pass_code = pass_code.or(passCode);

    let (key, s3, etag, pass, network) = (
        effective_key.as_str(), effective_s3.as_str(), etag.as_str(), effective_pass_code.as_deref(), &network,
    );
    cloud_request::share_with_account(
        || cloud_share_credential(manager.inner(), None, "123pan.com"),
        |credential| async move {
            pan123::resolve_pan123_file_with_context(
                key, effective_fid, s3, size, etag, pass, credential.as_deref(), network,
            ).await
        },
    )
    .await
}

fn urlencoding_encode(input: &str) -> String {
    let mut encoded = String::new();
    for b in input.bytes() {
        if b.is_ascii_alphanumeric() || b == b'-' || b == b'_' || b == b'.' || b == b'~' {
            encoded.push(b as char);
        } else {
            encoded.push_str(&format!("%{:02X}", b));
        }
    }
    encoded
}

#[derive(Default, Clone, Copy, Debug)]
pub struct StartupState {
    pub is_silent: bool,
}

#[tauri::command]
fn is_silent_startup(state: State<'_, StartupState>) -> bool {
    state.is_silent
}

#[tauri::command]
async fn window_hide_to_tray(
    app: tauri::AppHandle,
    destroyable: Option<bool>,
) -> Result<(), String> {
    main_window::hide_to_tray(&app, destroyable.unwrap_or(false)).await
}

#[tauri::command]
fn main_window_drain_pending(
    state: State<'_, Arc<main_window::MainWindowState>>,
) -> main_window::PendingMainIntent {
    state.drain_pending()
}

#[derive(Default)]
pub struct PlayerState {
    pub current_file: std::sync::Mutex<Option<(String, Option<String>)>>,
}

#[tauri::command]
async fn player_get_current_file(
    webview: tauri::WebviewWindow,
    state: State<'_, PlayerState>,
) -> Result<Option<(String, Option<String>)>, String> {
    if webview.label() != "player" { return Err("只有播放器可以读取当前来源".into()); }
    state.current_file.lock().map(|file| file.clone()).map_err(|_| "无法读取当前播放来源".into())
}

#[tauri::command]
async fn player_window_minimize(app: tauri::AppHandle) -> Result<(), String> {
    if let Some(win) = app.get_webview_window("player") {
        win.minimize().map_err(|e| e.to_string())?;
    }
    Ok(())
}

#[tauri::command]
async fn player_window_toggle_maximize(app: tauri::AppHandle) -> Result<bool, String> {
    if let Some(win) = app.get_webview_window("player") {
        let is_max = win.is_maximized().unwrap_or(false);
        if is_max {
            win.unmaximize().map_err(|e| e.to_string())?;
            Ok(false)
        } else {
            win.maximize().map_err(|e| e.to_string())?;
            Ok(true)
        }
    } else {
        Ok(false)
    }
}

#[tauri::command]
async fn player_window_toggle_fullscreen(app: tauri::AppHandle) -> Result<bool, String> {
    if let Some(win) = app.get_webview_window("player") {
        let is_full = win.is_fullscreen().unwrap_or(false);
        win.set_fullscreen(!is_full).map_err(|e| e.to_string())?;
        Ok(!is_full)
    } else {
        Ok(false)
    }
}

#[tauri::command]
async fn player_window_close(app: tauri::AppHandle) -> Result<(), String> {
    if let Some(win) = app.get_webview_window("player") {
        win.close().map_err(|e| e.to_string())?;
    }
    Ok(())
}

#[tauri::command]
async fn player_window_set_always_on_top(
    app: tauri::AppHandle,
    always_on_top: bool,
) -> Result<(), String> {
    if let Some(win) = app.get_webview_window("player") {
        win.set_always_on_top(always_on_top)
            .map_err(|e| e.to_string())?;
    }
    Ok(())
}

#[tauri::command]
async fn player_window_toggle_mini_mode(app: tauri::AppHandle, mini: bool) -> Result<bool, String> {
    if let Some(win) = app.get_webview_window("player") {
        if mini {
            let _ = win.set_min_size(Some(tauri::Size::Logical(tauri::LogicalSize {
                width: 320.0,
                height: 180.0,
            })));
            let _ = win.set_size(tauri::Size::Logical(tauri::LogicalSize {
                width: 480.0,
                height: 270.0,
            }));
            let _ = win.set_always_on_top(true);
            Ok(true)
        } else {
            let _ = win.set_min_size(Some(tauri::Size::Logical(tauri::LogicalSize {
                width: 480.0,
                height: 320.0,
            })));
            let _ = win.set_size(tauri::Size::Logical(tauri::LogicalSize {
                width: 960.0,
                height: 580.0,
            }));
            let _ = win.set_always_on_top(false);
            Ok(false)
        }
    } else {
        Ok(false)
    }
}

#[tauri::command]
async fn player_save_screenshot(
    data_base64: String,
    video_title: Option<String>,
    current_time_sec: Option<f64>,
    video_file_path: Option<String>,
    manager: State<'_, SharedManager>,
) -> Result<String, String> {
    let clean_b64 = if let Some(idx) = data_base64.find(',') {
        &data_base64[idx + 1..]
    } else {
        &data_base64
    };

    use base64::Engine;
    let bytes = base64::engine::general_purpose::STANDARD
        .decode(clean_b64)
        .map_err(|e| format!("Base64 解码失败: {e}"))?;

    let settings = manager.settings().await;
    let target_dir = if let Some(vp) = video_file_path.filter(|s| !s.trim().is_empty()) {
        let p = PathBuf::from(vp);
        if let Some(parent) = p.parent() {
            parent.to_path_buf()
        } else if !settings.download_dir.trim().is_empty() {
            PathBuf::from(settings.download_dir.trim())
        } else {
            PathBuf::from(".")
        }
    } else if !settings.download_dir.trim().is_empty() {
        PathBuf::from(settings.download_dir.trim())
    } else {
        PathBuf::from(".")
    };

    if !target_dir.exists() {
        let _ = tokio::fs::create_dir_all(&target_dir).await;
    }

    let safe_title = video_title
        .map(|s| {
            s.chars()
                .filter(|c| !matches!(*c, '\\' | '/' | ':' | '*' | '?' | '"' | '<' | '>' | '|'))
                .collect::<String>()
        })
        .unwrap_or_else(|| "截图".to_string());

    let time_str = current_time_sec
        .map(|t| {
            let total = t.max(0.0) as u64;
            let h = total / 3600;
            let m = (total % 3600) / 60;
            let s = total % 60;
            if h > 0 {
                format!("{h:02}_{m:02}_{s:02}")
            } else {
                format!("{m:02}_{s:02}")
            }
        })
        .unwrap_or_else(|| {
            format!(
                "{}",
                std::time::SystemTime::now()
                    .duration_since(std::time::UNIX_EPOCH)
                    .unwrap_or_default()
                    .as_secs()
            )
        });

    let mut file_name = format!("{safe_title}_{time_str}.png");
    let mut file_path = target_dir.join(&file_name);

    let mut counter = 1;
    while file_path.exists() {
        file_name = format!("{safe_title}_{time_str}_{counter}.png");
        file_path = target_dir.join(&file_name);
        counter += 1;
    }

    tokio::fs::write(&file_path, bytes)
        .await
        .map_err(|e| format!("保存截图文件失败: {e}"))?;

    Ok(file_path.to_string_lossy().to_string())
}

#[derive(Clone, Debug, serde::Serialize, serde::Deserialize)]
pub struct PlaylistItem {
    pub path: String,
    pub name: String,
    pub size_bytes: u64,
}

mod media_files;

#[tauri::command]
async fn player_get_folder_videos(current_file_path: String) -> Result<Vec<PlaylistItem>, String> {
    let p = PathBuf::from(&current_file_path);
    let parent = p
        .parent()
        .ok_or_else(|| "无法获取文件所在目录".to_string())?;

    if !parent.exists() {
        return Ok(vec![PlaylistItem {
            path: current_file_path.clone(),
            name: p
                .file_name()
                .unwrap_or_default()
                .to_string_lossy()
                .to_string(),
            size_bytes: 0,
        }]);
    }

    let video_exts = [
        "mp4", "mkv", "webm", "avi", "mov", "flv", "wmv", "ts", "m4v", "rmvb", "3gp", "vob", "iso",
    ];

    let mut items = Vec::new();
    if let Ok(mut entries) = tokio::fs::read_dir(parent).await {
        while let Ok(Some(entry)) = entries.next_entry().await {
            let path = entry.path();
            if path.is_file() {
                if let Some(ext) = path.extension().and_then(|s| s.to_str()) {
                    let ext_lower = ext.to_ascii_lowercase();
                    if video_exts.contains(&ext_lower.as_str()) {
                        let name = path
                            .file_name()
                            .unwrap_or_default()
                            .to_string_lossy()
                            .to_string();
                        let meta = entry.metadata().await.ok();
                        let size_bytes = meta.map(|m| m.len()).unwrap_or(0);
                        items.push(PlaylistItem {
                            path: path.to_string_lossy().to_string(),
                            name,
                            size_bytes,
                        });
                    }
                }
            }
        }
    }

    items.sort_by_cached_key(|item| media_files::natural_sort_key(&item.name));

    if !items.iter().any(|it| it.path == current_file_path) {
        items.insert(
            0,
            PlaylistItem {
                path: current_file_path.clone(),
                name: p
                    .file_name()
                    .unwrap_or_default()
                    .to_string_lossy()
                    .to_string(),
                size_bytes: 0,
            },
        );
    }

    Ok(items)
}

#[derive(Clone, Debug, serde::Serialize, serde::Deserialize)]
pub struct SubtitleItem {
    pub path: String,
    pub name: String,
    pub ext: String,
}

#[tauri::command]
async fn player_get_matched_subtitles(video_path: String) -> Result<Vec<SubtitleItem>, String> {
    let p = PathBuf::from(&video_path);
    let parent = match p.parent() {
        Some(dir) => dir,
        None => return Ok(Vec::new()),
    };
    if !parent.exists() {
        return Ok(Vec::new());
    }

    let video_stem = p
        .file_stem()
        .unwrap_or_default()
        .to_string_lossy()
        .to_string()
        .to_lowercase();
    let sub_exts = ["srt", "vtt", "ass", "ssa", "txt"];

    let mut matched = Vec::new();
    if let Ok(mut entries) = tokio::fs::read_dir(parent).await {
        while let Ok(Some(entry)) = entries.next_entry().await {
            let path = entry.path();
            if path.is_file() {
                if let Some(ext) = path.extension().and_then(|s| s.to_str()) {
                    let ext_lower = ext.to_ascii_lowercase();
                    if sub_exts.contains(&ext_lower.as_str()) {
                        let name = path
                            .file_name()
                            .unwrap_or_default()
                            .to_string_lossy()
                            .to_string();
                        let stem = path
                            .file_stem()
                            .unwrap_or_default()
                            .to_string_lossy()
                            .to_string()
                            .to_lowercase();

                        // 精确同名、包含视频文件名或同目录下字幕均纳入
                        let is_matched = stem == video_stem
                            || stem.starts_with(&video_stem)
                            || video_stem.starts_with(&stem);
                        if is_matched {
                            matched.push(SubtitleItem {
                                path: path.to_string_lossy().to_string(),
                                name,
                                ext: ext_lower,
                            });
                        }
                    }
                }
            }
        }
    }

    matched.sort_by(|a, b| {
        let a_exact = a.name.to_lowercase().starts_with(&video_stem);
        let b_exact = b.name.to_lowercase().starts_with(&video_stem);
        match (a_exact, b_exact) {
            (true, false) => std::cmp::Ordering::Less,
            (false, true) => std::cmp::Ordering::Greater,
            _ => a.name.cmp(&b.name),
        }
    });

    Ok(matched)
}

#[tauri::command]
async fn player_read_subtitle_content(subtitle_path: String) -> Result<String, String> {
    media_files::read_subtitle(std::path::Path::new(&subtitle_path)).await
}

#[tauri::command]
async fn player_get_chapters(video_path: String) -> Result<Vec<media_chapters::MediaChapter>, String> {
    let trimmed = video_path.trim().to_string();
    if trimmed.is_empty() {
        return Ok(Vec::new());
    }
    tokio::task::spawn_blocking(move || {
        media_chapters::read_chapters_from_path(std::path::Path::new(&trimmed))
    })
    .await
    .map_err(|_| "读取视频内嵌章节任务异常中断".to_string())?
}

#[tauri::command]
async fn open_path_direct(path: String) -> Result<(), String> {
    let p = PathBuf::from(&path);
    if p.exists() {
        open::that(&p).map_err(|e| format!("打开文件失败: {e}"))
    } else {
        Err("目标文件不存在".to_string())
    }
}

#[tauri::command]
async fn reveal_path_in_folder(path: String) -> Result<(), String> {
    let trimmed = path.trim();
    if trimmed.is_empty() {
        return Err("目标路径为空".to_string());
    }
    let raw = PathBuf::from(trimmed);
    if !raw.exists() {
        return Err("目标文件不存在".to_string());
    }
    let canonical = std::fs::canonicalize(&raw)
        .map_err(|e| format!("无法解析文件路径: {e}"))?;
    #[cfg(target_os = "windows")]
    {
        let display = canonical.to_string_lossy();
        let clean = display.strip_prefix(r"\\?\").unwrap_or(&display);
        if canonical.is_dir() {
            open::that(clean).map_err(|e| format!("打开文件夹失败: {e}"))
        } else {
            let mut cmd = std::process::Command::new("explorer.exe");
            cmd.arg(format!("/select,{clean}"));
            cmd.spawn()
                .map(|_| ())
                .map_err(|e| format!("定位文件失败: {e}"))
        }
    }
    #[cfg(not(target_os = "windows"))]
    {
        let target = if canonical.is_dir() {
            canonical.as_path()
        } else {
            canonical.parent().unwrap_or(canonical.as_path())
        };
        open::that(target).map_err(|e| format!("打开文件夹失败: {e}"))
    }
}

/// 打开或聚焦媒体播放器独立窗口并加载指定视频
pub fn open_or_focus_player_window(
    app: &tauri::AppHandle,
    file_path: &str,
    title: Option<&str>,
) -> Result<(), String> {
    if file_path.starts_with(http_preview_player::PREFIX) { return Err("播放器来源无效".into()); }
    if let Some(preview) = app.try_state::<http_preview_player::PlayerPreview>() {
        preview.close(None);
    }
    focus_player_source(app, file_path, title, false)
}

fn focus_player_source(
    app: &tauri::AppHandle,
    file_path: &str,
    title: Option<&str>,
    is_download_preview: bool,
) -> Result<(), String> {
    use tauri::{WebviewUrl, WebviewWindowBuilder};

    if let Some(state) = app.try_state::<PlayerState>() {
        *state.current_file.lock().map_err(|_| "无法更新播放来源")? =
            Some((file_path.to_string(), title.map(|s| s.to_string())));
    }

    let encoded_path = urlencoding_encode(file_path);
    let title_param = title.map(urlencoding_encode).unwrap_or_default();
    let query = if is_download_preview {
        "?view=player".into()
    } else if title_param.is_empty() {
        format!("?view=player&file={encoded_path}")
    } else {
        format!("?view=player&file={encoded_path}&title={title_param}")
    };

    let window_title = title.unwrap_or("猫步播放器 · Maobu Player");

    if let Some(player_win) = app.get_webview_window("player") {
        let _ = player_win.show();
        let _ = player_win.unminimize();
        let _ = player_win.set_focus();
        let payload = if is_download_preview {
            serde_json::json!({ "refresh": true })
        } else {
            serde_json::json!({
                "file": file_path,
                "title": title
            })
        };
        let _ = player_win.emit_to(
            tauri::EventTarget::webview_window("player"),
            "player-load-file",
            payload,
        );
    } else {
        let builder = WebviewWindowBuilder::new(app, "player", WebviewUrl::App(query.into()))
            .title(window_title)
            .inner_size(960.0, 580.0)
            .min_inner_size(480.0, 320.0)
            .center()
            .decorations(false)
            .transparent(true)
            .resizable(true);

        builder
            .build()
            .map_err(|e| format!("创建播放器窗口失败: {e}"))?;
    }
    Ok(())
}

#[tauri::command]
async fn open_media_player(
    app: tauri::AppHandle,
    file_path: String,
    title: Option<String>,
) -> Result<(), String> {
    open_or_focus_player_window(&app, &file_path, title.as_deref())
}

#[tauri::command]
fn http_download_preview_available(webview: tauri::WebviewWindow, manager: State<'_, SharedManager>, id: String) -> bool {
    webview.label() == "main" && manager.http_previews.open(&id).is_some()
}

#[tauri::command]
async fn open_http_download_preview(
    app: tauri::AppHandle,
    webview: tauri::WebviewWindow,
    manager: State<'_, SharedManager>,
    preview: State<'_, http_preview_player::PlayerPreview>,
    id: String,
) -> Result<(), String> {
    if webview.label() != "main" { return Err("请从主窗口的任务列表打开下载预览".into()); }
    let task = manager.store.get_task(&id).await?.ok_or("下载任务不存在")?;
    let reader = manager.http_previews.open(&id).ok_or("首段尚未下载完成，请稍后重试")?;
    let ext = std::path::Path::new(&task.file_name).extension().and_then(|value| value.to_str()).unwrap_or("");
    let source = preview.replace(reader, media_protocol::mime_type_from_ext(ext))?;
    if let Err(error) = focus_player_source(&app, &source, Some(&task.file_name), true) {
        close_player_preview(&app, Some(&source));
        return Err(error);
    }
    Ok(())
}

#[tauri::command]
fn release_http_download_preview(app: tauri::AppHandle, webview: tauri::WebviewWindow, source: String) {
    if webview.label() == "player" { close_player_preview(&app, Some(&source)); }
}

fn close_player_preview(app: &tauri::AppHandle, source: Option<&str>) {
    if let Some(preview) = app.try_state::<http_preview_player::PlayerPreview>() {
        preview.close(source);
    }
    let Some(state) = app.try_state::<PlayerState>() else { return; };
    if let Ok(mut current) = state.current_file.lock() {
        if current.as_ref().is_some_and(|(file, _)| file.starts_with(http_preview_player::PREFIX)
            && source.is_none_or(|value| file == value)) {
            *current = None;
        }
    };
}

#[derive(Default)]
pub struct ImageViewerState {
    pub current_files:
        std::sync::Mutex<std::collections::HashMap<String, (String, Option<String>)>>,
}

#[derive(Clone, Debug, serde::Serialize, serde::Deserialize)]
pub struct ImageItem {
    pub path: String,
    pub name: String,
    pub size_bytes: u64,
    pub ext: String,
}

#[derive(Clone, Debug, serde::Serialize, serde::Deserialize)]
pub struct ImageFileInfo {
    pub path: String,
    pub name: String,
    pub size_bytes: u64,
    pub ext: String,
    pub modified_ms: u64,
}

#[tauri::command]
async fn image_viewer_get_current_file(
    window: tauri::WebviewWindow,
    state: State<'_, ImageViewerState>,
) -> Result<Option<(String, Option<String>)>, String> {
    Ok(state
        .current_files
        .lock()
        .unwrap_or_else(|e| e.into_inner())
        .get(window.label())
        .cloned())
}

#[tauri::command]
async fn image_viewer_notify_file_changed(
    window: tauri::WebviewWindow,
    state: State<'_, ImageViewerState>,
    file_path: String,
    title: Option<String>,
) -> Result<(), String> {
    state
        .current_files
        .lock()
        .unwrap_or_else(|e| e.into_inner())
        .insert(window.label().to_string(), (file_path, title));
    Ok(())
}

#[tauri::command]
async fn image_viewer_window_minimize(window: tauri::WebviewWindow) -> Result<(), String> {
    window.minimize().map_err(|e| e.to_string())
}

#[tauri::command]
async fn image_viewer_window_toggle_maximize(window: tauri::WebviewWindow) -> Result<bool, String> {
    let is_max = window.is_maximized().unwrap_or(false);
    if is_max {
        window.unmaximize().map_err(|e| e.to_string())?;
        Ok(false)
    } else {
        window.maximize().map_err(|e| e.to_string())?;
        Ok(true)
    }
}

#[tauri::command]
async fn image_viewer_window_close(
    window: tauri::WebviewWindow,
    state: State<'_, ImageViewerState>,
) -> Result<(), String> {
    state
        .current_files
        .lock()
        .unwrap_or_else(|e| e.into_inner())
        .remove(window.label());
    window.close().map_err(|e| e.to_string())
}

#[tauri::command]
async fn image_viewer_window_toggle_fullscreen(
    window: tauri::WebviewWindow,
) -> Result<bool, String> {
    let is_fs = window.is_fullscreen().unwrap_or(false);
    let next_fs = !is_fs;
    window.set_fullscreen(next_fs).map_err(|e| e.to_string())?;
    Ok(next_fs)
}

#[tauri::command]
async fn image_viewer_window_toggle_always_on_top(
    window: tauri::WebviewWindow,
) -> Result<bool, String> {
    let is_top = window.is_always_on_top().unwrap_or(false);
    let next_top = !is_top;
    window
        .set_always_on_top(next_top)
        .map_err(|e| e.to_string())?;
    Ok(next_top)
}

#[tauri::command]
async fn image_viewer_window_set_size(
    window: tauri::WebviewWindow,
    width: f64,
    height: f64,
    center: Option<bool>,
) -> Result<(), String> {
    let is_max = window.is_maximized().unwrap_or(false);
    let is_fs = window.is_fullscreen().unwrap_or(false);
    if !is_max && !is_fs {
        let monitor = window.current_monitor().ok().flatten();
        let (max_w, max_h) = if let Some(m) = monitor {
            let size = m.size();
            let scale = m.scale_factor();
            (
                (size.width as f64 / scale) * 0.75,
                (size.height as f64 / scale) * 0.75,
            )
        } else {
            (1280.0, 800.0)
        };

        let target_w = width.clamp(360.0, max_w);
        let target_h = height.clamp(260.0, max_h);

        let _ = window.set_size(tauri::LogicalSize::new(target_w, target_h));
        if center.unwrap_or(false) {
            let _ = window.center();
        }
    }
    Ok(())
}

#[tauri::command]
async fn image_viewer_get_folder_images(
    current_file_path: String,
) -> Result<Vec<ImageItem>, String> {
    let p = PathBuf::from(&current_file_path);
    let parent = p
        .parent()
        .ok_or_else(|| "无法获取文件所在目录".to_string())?;

    if !parent.exists() {
        return Ok(vec![ImageItem {
            path: current_file_path.clone(),
            name: p
                .file_name()
                .unwrap_or_default()
                .to_string_lossy()
                .to_string(),
            size_bytes: 0,
            ext: p
                .extension()
                .and_then(|s| s.to_str())
                .unwrap_or("png")
                .to_ascii_lowercase(),
        }]);
    }

    let img_exts = [
        "png", "jpg", "jpeg", "webp", "gif", "bmp", "svg", "ico", "avif", "tiff", "tif", "jfif",
    ];

    let mut items = Vec::new();
    if let Ok(mut entries) = tokio::fs::read_dir(parent).await {
        while let Ok(Some(entry)) = entries.next_entry().await {
            let path = entry.path();
            if path.is_file() {
                if let Some(ext) = path.extension().and_then(|s| s.to_str()) {
                    let ext_lower = ext.to_ascii_lowercase();
                    if img_exts.contains(&ext_lower.as_str()) {
                        let name = path
                            .file_name()
                            .unwrap_or_default()
                            .to_string_lossy()
                            .to_string();
                        let meta = entry.metadata().await.ok();
                        let size_bytes = meta.map(|m| m.len()).unwrap_or(0);
                        items.push(ImageItem {
                            path: path.to_string_lossy().to_string(),
                            name,
                            size_bytes,
                            ext: ext_lower,
                        });
                    }
                }
            }
        }
    }

    items.sort_by_cached_key(|item| media_files::natural_sort_key(&item.name));

    if !items.iter().any(|it| it.path == current_file_path) {
        items.insert(
            0,
            ImageItem {
                path: current_file_path.clone(),
                name: p
                    .file_name()
                    .unwrap_or_default()
                    .to_string_lossy()
                    .to_string(),
                size_bytes: 0,
                ext: p
                    .extension()
                    .and_then(|s| s.to_str())
                    .unwrap_or("png")
                    .to_ascii_lowercase(),
            },
        );
    }

    Ok(items)
}

#[tauri::command]
async fn image_viewer_get_info(file_path: String) -> Result<ImageFileInfo, String> {
    let p = PathBuf::from(&file_path);
    let meta = tokio::fs::metadata(&p)
        .await
        .map_err(|e| format!("获取图片信息失败: {e}"))?;
    let size_bytes = meta.len();
    let name = p
        .file_name()
        .unwrap_or_default()
        .to_string_lossy()
        .to_string();
    let ext = p
        .extension()
        .and_then(|s| s.to_str())
        .unwrap_or("")
        .to_ascii_lowercase();
    let modified_ms = meta
        .modified()
        .ok()
        .and_then(|t| t.duration_since(std::time::UNIX_EPOCH).ok())
        .map(|d| d.as_millis() as u64)
        .unwrap_or(0);

    Ok(ImageFileInfo {
        path: file_path,
        name,
        size_bytes,
        ext,
        modified_ms,
    })
}

/// 轻量快速探测常见图片格式（PNG / GIF / BMP / WEBP / JPEG）的自然宽高，
/// 仅读取前 2KB 头部字节，毫秒内完成，供看图器窗口创建时一步到位自适应尺寸，
/// 杜绝窗口先以默认尺寸打开再瞬跳重绘的闪烁现象。
pub fn probe_image_dimensions(path: &std::path::Path) -> Option<(u32, u32)> {
    let mut file = std::fs::File::open(path).ok()?;
    let mut buffer = [0u8; 2048];
    use std::io::Read;
    let n = file.read(&mut buffer).ok()?;
    let data = &buffer[..n];

    // 1. PNG: 8 字节魔数 + 4 字节 chunk 长度 + 4 字节 "IHDR" + 4 字节宽 + 4 字节高
    if data.len() >= 24
        && &data[..8] == [0x89, 0x50, 0x4E, 0x47, 0x0D, 0x0A, 0x1A, 0x0A]
        && &data[12..16] == b"IHDR"
    {
        let w = u32::from_be_bytes(data[16..20].try_into().ok()?);
        let h = u32::from_be_bytes(data[20..24].try_into().ok()?);
        return Some((w, h));
    }

    // 2. GIF: GIF87a 或 GIF89a
    if data.len() >= 10 && (&data[..6] == b"GIF87a" || &data[..6] == b"GIF89a") {
        let w = u16::from_le_bytes(data[6..8].try_into().ok()?) as u32;
        let h = u16::from_le_bytes(data[8..10].try_into().ok()?) as u32;
        return Some((w, h));
    }

    // 3. BMP: BM 开头，18..26 为宽高
    if data.len() >= 26 && &data[..2] == b"BM" {
        let w = i32::from_le_bytes(data[18..22].try_into().ok()?).unsigned_abs();
        let h = i32::from_le_bytes(data[22..26].try_into().ok()?).unsigned_abs();
        return Some((w, h));
    }

    // 4. WEBP: RIFF + WEBP
    if data.len() >= 30 && &data[..4] == b"RIFF" && &data[8..12] == b"WEBP" {
        let subtype = &data[12..16];
        if subtype == b"VP8 " && data.len() >= 30 {
            let w = (u16::from_le_bytes(data[26..28].try_into().ok()?) & 0x3fff) as u32;
            let h = (u16::from_le_bytes(data[28..30].try_into().ok()?) & 0x3fff) as u32;
            return Some((w, h));
        }
        if subtype == b"VP8L" && data.len() >= 25 && data[20] == 0x2f {
            let b0 = data[21] as u32;
            let b1 = data[22] as u32;
            let b2 = data[23] as u32;
            let b3 = data[24] as u32;
            let w = 1 + (((b1 & 0x3f) << 8) | b0);
            let h = 1 + (((b3 & 0xf) << 10) | (b2 << 2) | ((b1 & 0xc0) >> 6));
            return Some((w, h));
        }
        if subtype == b"VP8X" && data.len() >= 30 {
            let w = 1 + (data[24] as u32 | ((data[25] as u32) << 8) | ((data[26] as u32) << 16));
            let h = 1 + (data[27] as u32 | ((data[28] as u32) << 8) | ((data[29] as u32) << 16));
            return Some((w, h));
        }
    }

    // 5. JPEG: 0xFF, 0xD8
    if data.len() >= 4 && data[0] == 0xFF && data[1] == 0xD8 {
        let mut idx = 2;
        while idx + 8 < data.len() {
            if data[idx] != 0xFF {
                idx += 1;
                continue;
            }
            while idx < data.len() && data[idx] == 0xFF {
                idx += 1;
            }
            if idx >= data.len() {
                break;
            }
            let marker = data[idx];
            idx += 1;
            if marker == 0xC0 || marker == 0xC1 || marker == 0xC2 {
                if idx + 7 <= data.len() {
                    let h = u16::from_be_bytes(data[idx + 3..idx + 5].try_into().ok()?) as u32;
                    let w = u16::from_be_bytes(data[idx + 5..idx + 7].try_into().ok()?) as u32;
                    return Some((w, h));
                }
                break;
            }
            if marker == 0xD9 || marker == 0xDA {
                break;
            }
            if idx + 2 <= data.len() {
                let len = u16::from_be_bytes(data[idx..idx + 2].try_into().ok()?) as usize;
                idx += len;
            } else {
                break;
            }
        }
    }

    None
}

/// 计算看图器自适应尺寸（与前端 calculateOptimalViewerSize 严格一致）
pub fn calculate_optimal_viewer_size(natural_w: u32, natural_h: u32) -> (f64, f64) {
    if natural_w == 0 || natural_h == 0 {
        return (600.0, 440.0);
    }
    let nw = natural_w as f64;
    let nh = natural_h as f64;
    let aspect = nw / nh;

    let (target_w, target_h) = if aspect >= 1.0 {
        let w = nw.min(600.0).max(420.0);
        let h = (w / aspect).round();
        (w, h)
    } else {
        let h = nh.min(560.0).max(360.0);
        let w = (h * aspect).round().max(380.0);
        (w, h)
    };

    let final_w = target_w.clamp(380.0, 800.0);
    let final_h = target_h.clamp(280.0, 640.0);
    (final_w, final_h)
}

pub fn open_or_focus_image_window(
    app: &tauri::AppHandle,
    file_path: &str,
    title: Option<&str>,
) -> Result<(), String> {
    use tauri::{WebviewUrl, WebviewWindowBuilder};

    // 1. 规范化路径，检查是否已有窗口正在展示该图片
    let norm_path = std::path::Path::new(file_path)
        .canonicalize()
        .map(|p| p.to_string_lossy().to_string())
        .unwrap_or_else(|_| file_path.to_string());

    let existing_window = {
        if let Some(state) = app.try_state::<ImageViewerState>() {
            let mut guard = state
                .current_files
                .lock()
                .unwrap_or_else(|e| e.into_inner());
            // 清理已被用户销毁的旧窗口记录
            guard.retain(|lbl, _| app.get_webview_window(lbl).is_some());
            guard
                .iter()
                .find(|(_, (p, _))| {
                    let p_norm = std::path::Path::new(p)
                        .canonicalize()
                        .map(|c| c.to_string_lossy().to_string())
                        .unwrap_or_else(|_| p.clone());
                    p_norm == norm_path
                })
                .and_then(|(lbl, _)| app.get_webview_window(lbl))
        } else {
            None
        }
    };

    if let Some(win) = existing_window {
        let _ = win.show();
        let _ = win.unminimize();
        #[cfg(windows)]
        {
            let _ = win.set_always_on_top(true);
            let _ = win.set_always_on_top(false);
        }
        let _ = win.set_focus();
        let _ = win.emit(
            "image-viewer-load-file",
            serde_json::json!({
                "file": file_path,
                "title": title
            }),
        );
        return Ok(());
    }

    // 2. 检查当前活跃的看图窗口数量（用于多图打开时的轻量级层叠偏移）
    let live_count = {
        if let Some(state) = app.try_state::<ImageViewerState>() {
            let mut guard = state
                .current_files
                .lock()
                .unwrap_or_else(|e| e.into_inner());
            guard.retain(|lbl, _| app.get_webview_window(lbl).is_some());
            guard.len()
        } else {
            0
        }
    };

    static VIEWER_COUNTER: std::sync::atomic::AtomicU64 = std::sync::atomic::AtomicU64::new(1);
    let win_id = VIEWER_COUNTER.fetch_add(1, std::sync::atomic::Ordering::Relaxed);
    let label = format!("image-viewer-{}", win_id);

    if let Some(state) = app.try_state::<ImageViewerState>() {
        state
            .current_files
            .lock()
            .unwrap_or_else(|e| e.into_inner())
            .insert(
                label.clone(),
                (file_path.to_string(), title.map(|s| s.to_string())),
            );
    }

    let encoded_path = urlencoding_encode(file_path);
    let title_param = title.map(urlencoding_encode).unwrap_or_default();
    let query = if title_param.is_empty() {
        format!("?view=image&file={encoded_path}")
    } else {
        format!("?view=image&file={encoded_path}&title={title_param}")
    };

    let window_title = title.unwrap_or("猫步看图器 · Maobu Image Viewer");

    // 3. 预先探测图片物理分辨率并一步到位计算自适应初始尺寸，杜绝窗口瞬跳闪烁
    let (initial_w, initial_h) = probe_image_dimensions(std::path::Path::new(file_path))
        .map(|(w, h)| calculate_optimal_viewer_size(w, h))
        .unwrap_or((600.0, 440.0));

    let builder = WebviewWindowBuilder::new(app, &label, WebviewUrl::App(query.into()))
        .title(window_title)
        .inner_size(initial_w, initial_h)
        .min_inner_size(360.0, 260.0)
        .center()
        .decorations(false)
        .transparent(true)
        .resizable(true);

    let win = builder
        .build()
        .map_err(|e| format!("创建看图器窗口失败: {e}"))?;

    // 4. 确保在展示窗口前已居中并在多开时平滑层叠，彻底避免右下角闪跳
    let _ = win.center();
    if live_count > 0 {
        if let Ok(pos) = win.outer_position() {
            let step = (live_count % 8) as i32;
            let _ = win.set_position(tauri::PhysicalPosition::new(
                pos.x + step * 30,
                pos.y + step * 30,
            ));
        }
    }

    #[cfg(windows)]
    {
        let _ = win.show();
        let _ = win.unminimize();
        let _ = win.set_always_on_top(true);
        let _ = win.set_always_on_top(false);
        let _ = win.set_focus();
    }

    Ok(())
}

#[tauri::command]
async fn open_image_viewer(
    app: tauri::AppHandle,
    file_path: String,
    title: Option<String>,
) -> Result<(), String> {
    open_or_focus_image_window(&app, &file_path, title.as_deref())
}

#[tauri::command]
async fn file_associations_get() -> Result<Vec<file_assoc::FileAssocInfo>, String> {
    file_assoc::get_file_associations()
}

#[tauri::command]
async fn file_associations_set(exts: Vec<String>, enable: bool) -> Result<(), String> {
    file_assoc::set_file_associations(exts, enable)
}

#[tauri::command]
async fn default_apps_settings_open() -> Result<(), String> {
    file_assoc::open_default_apps_settings()
}

pub fn run() -> i32 {
    run_with_presentation(startup_failure::Presentation::Interactive)
}

/// Existing CLI commands forward through single-instance handling without a modal error UI.
pub fn run_for_cli() -> i32 {
    run_with_presentation(startup_failure::Presentation::Console)
}

fn run_with_presentation(presentation: startup_failure::Presentation) -> i32 {
    let data_directory = Arc::new(std::sync::OnceLock::<PathBuf>::new());
    let setup_directory = data_directory.clone();
    let built = tauri::Builder::default()
        .register_asynchronous_uri_scheme_protocol("stream", |ctx, request, responder| {
            let source = request.uri().path().trim_start_matches('/');
            if source.starts_with(http_preview_player::PREFIX) {
                let session = ctx.app_handle().try_state::<http_preview_player::PlayerPreview>()
                    .and_then(|preview| preview.authorize(ctx.webview_label(), source));
                let Some(session) = session else {
                    responder.respond(http_preview_player::empty(tauri::http::StatusCode::NOT_FOUND));
                    return;
                };
                let dev_origin = ctx.app_handle().config().build.dev_url.as_ref()
                    .map(|url| url.origin().ascii_serialization());
                let (parts, _) = request.into_parts();
                tauri::async_runtime::spawn(async move {
                    responder.respond(http_preview_player::respond(session, parts, dev_origin).await);
                });
                return;
            }
            // 严格限制仅应用内置受信任窗口访问 stream:// 本地媒体，拒绝外部网页 WebView（如抖音/Telegram 授权窗）越权读取
            let label = ctx.webview_label();
            let trusted_webview = label == "main"
                || label == "player"
                || label.starts_with("image-viewer");
            if !trusted_webview {
                responder.respond(http_preview_player::empty(tauri::http::StatusCode::FORBIDDEN));
                return;
            }
            let dev_origin = ctx
                .app_handle()
                .config()
                .build
                .dev_url
                .as_ref()
                .map(|url| url.origin().ascii_serialization());
            let request_origin = request
                .headers()
                .get("origin")
                .and_then(|v| v.to_str().ok())
                .map(|s| s.to_string());
            let allowed_origin = media_protocol::trusted_app_origin(
                request_origin.as_deref(),
                dev_origin.as_deref(),
            );
            if request_origin.is_some() && allowed_origin.is_none() {
                responder.respond(http_preview_player::empty(tauri::http::StatusCode::FORBIDDEN));
                return;
            }
            tauri::async_runtime::spawn(async move {
                let path = request.uri().path().to_string();
                let full_uri = if let Some(q) = request.uri().query() {
                    format!("{path}?{q}")
                } else {
                    path
                };
                let range_header = request
                    .headers()
                    .get("range")
                    .and_then(|v| v.to_str().ok())
                    .map(|s| s.to_string());
                let response = media_protocol::handle_media_request_with_origin(
                    &full_uri,
                    range_header.as_deref(),
                    allowed_origin.as_deref(),
                )
                .await;
                responder.respond(response);
            });
        })
        .on_window_event(|window, event| {
            if window.label() == "player" && matches!(event, tauri::WindowEvent::Destroyed) {
                close_player_preview(window.app_handle(), None);
            }
        })
        .plugin(tauri_plugin_shell::init())
        .plugin(tauri_plugin_dialog::init())
        .plugin(tauri_plugin_notification::init())
        .plugin(tauri_plugin_clipboard_manager::init())
        .plugin(tauri_plugin_deep_link::init())
        .plugin(tauri_plugin_single_instance::init(|app, argv, _cwd| {
            handle_single_instance_forward(app, argv);
        }))
        .setup(move |app| {
            app.manage(Arc::new(main_window::MainWindowState::default()));
            app.manage(PlayerState::default());
            app.manage(http_preview_player::PlayerPreview::default());
            app.manage(ImageViewerState::default());

            #[cfg(windows)]
            {
                if system_integration::allowed() {
                    if let Err(error)=file_assoc::ensure_registered_applications() {
                        tracing::warn!(error=%manager::redact_sensitive(&error),"注册文件关联能力失败，可在设置中重试");
                    }
                }
            }

            // Task 34：解析数据目录，优先级：环境变量 > 便携标记 > app_data_dir。
            // 便携模式下数据写入 EXE 同目录的 data/ 文件夹，与系统安装版隔离。
            let data_dir = portable::resolve_data_dir(app.handle());
            let _ = setup_directory.set(data_dir.clone());
            // 便携模式启用时提前创建 data/ 目录及子目录，避免后续写入失败。
            // 仅在便携模式下创建，不污染 app_data_dir 路径。
            if portable::is_portable_mode_effective() {
                if let Err(error) = std::fs::create_dir_all(&data_dir) {
                    tracing::warn!("无法创建便携数据目录：{error}");
                }
                // 预创建常用子目录，与 AGENTS.md §7"使用规范化后的明确路径"一致。
                for sub in ["logs", "cookies_tmp"] {
                    let subdir = data_dir.join(sub);
                    if let Err(error) = std::fs::create_dir_all(&subdir) {
                        tracing::warn!("无法创建便携子目录 {sub}：{error}");
                    }
                }
                tracing::info!(
                    portable = true,
                    data_dir = %data_dir.display(),
                    "便携模式已启用，数据将写入 EXE 同目录的 data/"
                );
            }
            // 初始化日志系统（Task 23.1）：按天滚动 + 脱敏 writer
            // debug 模式（dev build）启用 DEBUG 级别；release 启用 INFO
            logging::init(data_dir.join("logs"), cfg!(debug_assertions));
            desktop_completion::register(app.handle());
            let manager = tauri::async_runtime::block_on(
                startup_failure::initialize_manager(data_dir, app.handle().clone()),
            )?;
            let pairing = PairingService::new(manager.clone());
            let media_tools = MediaTools::new(
                app.handle(),
                &tauri::async_runtime::block_on(manager.settings()),
            );
            app.manage(manager.clone());
            app.manage(pairing.clone());
            app.manage(media_tools);
            progress_window::register(app.handle(), manager.clone());
            let bridge_app = app.handle().clone();
            tauri::async_runtime::spawn(bridge::run(manager.clone(), pairing, bridge_app));

            // Task 29：注册 maobu:// 深链处理器与 .maobu-task 文件双击导入。
            // - deep-link://new-url 事件在程序已运行、用户点击 maobu:// 链接时触发。
            // - get_current 处理程序通过 maobu:// 链接冷启动的情况（Windows 安装器注册 scheme）。
            // - argv 中以 .maobu-task 结尾的路径视为文件关联双击，调用 import_tasks。
            register_deep_link_handler(app.handle(), manager.clone());
            let file_app = app.handle().clone();
            let file_manager = manager.clone();
            tauri::async_runtime::spawn(async move {
                handle_maobu_task_file(&file_app, &file_manager).await;
            });

            // 冷启动：检查是否通过命令行 --play / --view-image 或直接媒体/图片文件启动
            let startup_args: Vec<String> = std::env::args().collect();
            let parsed_startup_cmd = cli::parse_args(startup_args).ok();
            match &parsed_startup_cmd {
                Some(CliCommand::Play { path }) => {
                    let startup_app = app.handle().clone();
                    let path = path.clone();
                    tauri::async_runtime::spawn(async move {
                        let _ = open_or_focus_player_window(&startup_app, &path, None);
                    });
                }
                Some(CliCommand::ViewImage { paths }) => {
                    let startup_app = app.handle().clone();
                    let paths = paths.clone();
                    tauri::async_runtime::spawn(async move {
                        for path in paths {
                            let _ = open_or_focus_image_window(&startup_app, &path, None);
                        }
                    });
                }
                _ => {}
            }

            let initial_settings = tauri::async_runtime::block_on(manager.settings());
            let is_autostart = matches!(
                parsed_startup_cmd,
                Some(CliCommand::Run { autostart: true })
            );
            let is_silent = is_autostart || initial_settings.start_minimized;
            app.manage(StartupState { is_silent });

            // Task 28：注册托盘进度更新事件监听。
            // 监听 `task-updated` / `task-created` / `task-removed` 事件，节流触发
            // `update_tray_progress`（图标百分比 + tooltip "X 个任务进行中，预计 Y 完成"）。
            register_tray_progress_listener(app.handle(), manager.clone());

            // Task 32：启动计量网络定时检查（60 秒一次）。
            // 检测到计量网络且开关开启时，自动暂停 Downloading 任务并通过
            // `metered-network-detected` 事件通知前端展示 toast。
            spawn_metered_network_check(app.handle().clone(), manager.clone());

            if let Some(icon) = app.default_window_icon() {
                let show_item = MenuItem::with_id(app, "show", "显示主窗口", true, None::<&str>)?;
                let clip_item = CheckMenuItem::with_id(
                    app,
                    "clipboard",
                    "监视剪贴板",
                    true,
                    initial_settings.clipboard_monitor,
                    None::<&str>,
                )?;
                let low_memory_item = CheckMenuItem::with_id(
                    app,
                    "low-memory",
                    "低内存模式",
                    true,
                    initial_settings.low_memory_mode,
                    None::<&str>,
                )?;
                let frosted_glass_item = CheckMenuItem::with_id(
                    app,
                    "frosted-glass",
                    "磨砂玻璃",
                    true,
                    initial_settings.frosted_glass,
                    None::<&str>,
                )?;
                app.manage(TrayMenuItems {
                    clipboard: clip_item.clone(),
                    low_memory: low_memory_item.clone(),
                    frosted_glass: frosted_glass_item.clone(),
                });

                let quit_item = MenuItem::with_id(app, "quit", "退出", true, None::<&str>)?;
                let menu = Menu::with_items(
                    app,
                    &[
                        &show_item,
                        &clip_item,
                        &low_memory_item,
                        &frosted_glass_item,
                        &quit_item,
                    ],
                )?;

                let _tray = TrayIconBuilder::with_id("main-tray")
                    .icon(icon.clone())
                    .tooltip("猫步下载器 · 无活动任务")
                    .menu(&menu)
                    .on_menu_event(|app, event| {
                        if event.id.as_ref() == "show" {
                            main_window::spawn_show_or_create(app.clone(), None, None);
                        } else if event.id.as_ref() == "clipboard" {
                            let tray_items = app.state::<TrayMenuItems>();
                            if let Ok(checked) = tray_items.clipboard.is_checked() {
                                let manager = app.state::<SharedManager>();
                                let mut settings =
                                    tauri::async_runtime::block_on(manager.settings());
                                settings.clipboard_monitor = checked;
                                let _ = tauri::async_runtime::block_on(
                                    manager.save_settings(settings.clone()),
                                );
                                if checked {
                                    main_window::spawn_ensure_hidden_for_clipboard(app.clone());
                                }
                                let _ = app.emit("settings-changed", settings);
                            }
                        } else if event.id.as_ref() == "low-memory" {
                            let tray_items = app.state::<TrayMenuItems>();
                            if let Ok(checked) = tray_items.low_memory.is_checked() {
                                let manager = app.state::<SharedManager>();
                                let mut settings =
                                    tauri::async_runtime::block_on(manager.settings());
                                settings.low_memory_mode = checked;
                                let saved = tauri::async_runtime::block_on(
                                    manager.save_settings(settings.clone()),
                                );
                                if saved.is_ok() {
                                    let _ = app.emit("settings-changed", settings);
                                } else {
                                    let _ = tray_items.low_memory.set_checked(!checked);
                                }
                            }
                        } else if event.id.as_ref() == "frosted-glass" {
                            let tray_items = app.state::<TrayMenuItems>();
                            if let Ok(checked) = tray_items.frosted_glass.is_checked() {
                                let manager = app.state::<SharedManager>();
                                let mut settings =
                                    tauri::async_runtime::block_on(manager.settings());
                                settings.frosted_glass = checked;
                                let saved = tauri::async_runtime::block_on(
                                    manager.save_settings(settings.clone()),
                                );
                                if saved.is_ok() {
                                    let _ = app.emit("settings-changed", settings);
                                } else {
                                    let _ = tray_items.frosted_glass.set_checked(!checked);
                                }
                            }
                        } else if event.id.as_ref() == "quit" {
                            app.exit(0);
                        }
                    })
                    .on_tray_icon_event(|tray, event| {
                        if let TrayIconEvent::Click {
                            button: MouseButton::Left,
                            button_state: MouseButtonState::Up,
                            ..
                        } = event
                        {
                            let app = tray.app_handle();
                            main_window::spawn_show_or_create(app.clone(), None, None);
                        }
                    })
                    .build(app)?;
            }

            if main_window::should_create_on_startup(is_silent, initial_settings.clipboard_monitor)
            {
                let window = main_window::create_on_startup(app.handle(), !is_silent)
                    .map_err(|error| -> Box<dyn std::error::Error> { error.into() })?;
                if is_silent {
                    let _ = window.hide();
                    tracing::info!("启动为静默/最小化模式（剪贴板监视已开启），主窗口已隐藏至托盘");
                } else {
                    bring_window_to_front(&window);
                }
            } else {
                tracing::info!("启动为静默/最小化模式，主窗口按需懒创建（零 WebView2 后台常驻）");
            }

            Ok(())
        })
        .invoke_handler(tauri::generate_handler![
            is_silent_startup,
            window_hide_to_tray,
            main_window_drain_pending,
            tasks_list,
            task_add,
            tasks_add_batch,
            bt_task_add,
            bt_task_files,
            bt_select_files,
            bt_request_seeding,
            bt_inspect_torrent,
            tasks_export,
            tasks_export_portable,
            tasks_import,
            tasks_import_report,
            backup_export,
            backup_preview,
            backup_restore,
            task_action,
            task_update_options,
            task_update_retry_policy,
            task_update_proxy,
            proxy_test,
            tasks_bulk_action,
            task_remove,
            task_archive,
            task_rename,
            task_refresh_url,
            bt_update_trackers,
            queue_reorder,
            settings_get,
            settings_save,
            system_get_download_dir,
            power_action_get,
            power_action_arm,
            power_action_cancel,
            task_verify,
            log_to_backend,
            task_precheck,
            duplicate_check,
            task_diagnose,
            task_wait_reason,
            task_open_file,
            task_open_folder,
            open_external_url,
            history_clear,
            cache_inspect,
            cache_clear,
            pairing_info,
            pairing_rotate,
            pairing_revoke,
            media_probe,
            telegram_scan,
            telegram_web_open,
            telegram_web_status,
            telegram_web_accept,
            telegram_web_close,
            telegram_web_set_auto_save,
            tg_mtproto_status,
            tg_mtproto_configure,
            tg_mtproto_qr_start,
            tg_mtproto_qr_poll,
            tg_mtproto_send_code,
            tg_mtproto_sign_in,
            tg_mtproto_password,
            tg_mtproto_detect_tdata,
            tg_mtproto_import_tdata,
            tg_mtproto_logout,
            tg_mtproto_inspect,
            tg_mtproto_dialogs,
            tg_mtproto_scan_chat,
            tg_mtproto_download,
            lan_drop_interfaces,
            lan_drop_start,
            lan_drop_update_links,
            lan_drop_stop,
            media_probe_fxembed,
            media_detect_platform,
            media_normalize_url,
            media_tool_status,
            media_tools_detect_system,
            media_tools_install,
            media_tool_install,
            media_tools_cancel,
            media_tools_remove,
            media_tool_remove,
            media_tools_check_update,
            media_tools_check_yt_dlp_update,
            media_tools_update_yt_dlp,
            app_check_update,
            app_update_download,
            app_update_run_installer,
            extension_update_download,
            extension_update_open_folder,
            extension_check_compatibility,
            category_rule_add,
            category_rule_update,
            category_rule_delete,
            category_rule_list,
            category_rule_test,
            category_rule_apply,
            task_template_add,
            task_template_update,
            task_template_delete,
            task_template_list,
            task_template_test,
            media_credential_save,
            media_credential_get,
            media_credential_delete,
            media_credential_list,
            media_credential_check,
            platform_compatibility_list,
            platform_compatibility_get,
            platform_compatibility_verify,
            filename_cleanup_rule_add,
            filename_cleanup_rule_update,
            filename_cleanup_rule_delete,
            filename_cleanup_rule_list,
            filename_cleanup_preview,
            platform_naming_template_add,
            platform_naming_template_update,
            platform_naming_template_delete,
            platform_naming_template_list,
            preset_list,
            preset_add,
            preset_update,
            preset_delete,
            preset_apply_to_task,
            url_history_add,
            url_history_list,
            url_history_clear,
            tag_add,
            tag_update,
            tag_delete,
            tag_list,
            task_tags_set,
            task_tags_get,
            task_tags_list_all,
            open_logs_dir,
            export_recent_logs,
            app_exit,
            network_check_metered,
            app_get_info,
            saved_view_list,
            saved_view_upsert,
            saved_view_delete,
            saved_view_replace_all,
            pikpak_inspect_share,
            pikpak_resolve_file,
            quark_inspect_share,
            quark_resolve_file,
            baidupan_inspect_share,
            baidupan_resolve_file,
            lanzou_inspect_share,
            lanzou_resolve_file,
            pan123_inspect_share,
            pan123_resolve_file,
            open_media_player,
            http_download_preview_available,
            open_http_download_preview,
            release_http_download_preview,
            open_image_viewer,
            image_viewer_get_current_file,
            image_viewer_notify_file_changed,
            image_viewer_window_minimize,
            image_viewer_window_toggle_maximize,
            image_viewer_window_close,
            image_viewer_window_toggle_fullscreen,
            image_viewer_window_toggle_always_on_top,
            image_viewer_window_set_size,
            image_viewer_get_folder_images,
            image_viewer_get_info,
            file_associations_get,
            file_associations_set,
            default_apps_settings_open,
            player_get_current_file,
            player_window_minimize,
            player_window_toggle_maximize,
            player_window_toggle_fullscreen,
            player_window_close,
            player_window_set_always_on_top,
            player_window_toggle_mini_mode,
            open_path_direct,
            reveal_path_in_folder,
            player_save_screenshot,
            player_get_folder_videos,
            player_get_matched_subtitles,
            player_read_subtitle_content,
            player_get_chapters,
            desktop_completion::commands::desktop_completion_snapshot,
            desktop_completion::commands::desktop_completion_present,
            desktop_completion::commands::desktop_completion_act,
            progress_window::commands::progress_window_snapshot,
            progress_window::commands::progress_window_set_pinned,
            progress_window::commands::progress_window_set_expanded,
            progress_window::commands::progress_window_set_revealed,
            progress_window::commands::progress_window_task_action,
            progress_window::commands::progress_window_show_main,
            progress_window::commands::progress_window_dismiss,
            progress_window::commands::progress_window_restore,
            progress_window::completion_commands::progress_window_set_interacting,
            progress_window::completion_commands::progress_window_open_completed
        ])
        .build({
            let mut context = tauri::generate_context!();
            // 禁用静态预创建 main 窗口：由 setup() 按启动模式与设置按需创建，
            // 避免 --autostart / start_minimized 静默后台启动时常驻 6 个 WebView2 进程。
            for window in &mut context.config_mut().app.windows {
                if window.label == main_window::MAIN_LABEL {
                    window.create = false;
                }
            }
            context
        });
    startup_failure::finish_build(
        built,
        presentation,
        data_directory.get().map(PathBuf::as_path),
        &startup_failure::NativeSink,
        |app| app.run(app_shutdown::handler()),
    )
}

#[cfg(test)]
mod image_viewer_tests {
    use super::*;

    #[test]
    fn test_calculate_optimal_viewer_size() {
        // 横屏 1920x1080 (16:9)
        let (w, h) = calculate_optimal_viewer_size(1920, 1080);
        assert_eq!(w, 600.0);
        assert_eq!(h, 338.0);

        // 竖屏 1080x1920 (9:16)
        let (w, h) = calculate_optimal_viewer_size(1080, 1920);
        assert_eq!(w, 380.0); // 最小宽度保底
        assert_eq!(h, 560.0);

        // 正方形 800x800
        let (w, h) = calculate_optimal_viewer_size(800, 800);
        assert_eq!(w, 600.0);
        assert_eq!(h, 600.0);

        // 零输入兜底
        let (w, h) = calculate_optimal_viewer_size(0, 0);
        assert_eq!(w, 600.0);
        assert_eq!(h, 440.0);
    }

    #[test]
    fn test_probe_image_dimensions_png() {
        let mut data = vec![0x89, 0x50, 0x4E, 0x47, 0x0D, 0x0A, 0x1A, 0x0A]; // PNG 签名
        data.extend_from_slice(&13u32.to_be_bytes()); // IHDR chunk len
        data.extend_from_slice(b"IHDR");
        data.extend_from_slice(&800u32.to_be_bytes()); // width = 800
        data.extend_from_slice(&600u32.to_be_bytes()); // height = 600

        let temp_dir = std::env::temp_dir();
        let path = temp_dir.join("test_probe.png");
        std::fs::write(&path, &data).unwrap();

        let dims = probe_image_dimensions(&path);
        let _ = std::fs::remove_file(&path);

        assert_eq!(dims, Some((800, 600)));
    }

    #[test]
    fn test_probe_image_dimensions_gif() {
        let mut data = Vec::from(&b"GIF89a"[..]);
        data.extend_from_slice(&320u16.to_le_bytes()); // width = 320
        data.extend_from_slice(&240u16.to_le_bytes()); // height = 240

        let temp_dir = std::env::temp_dir();
        let path = temp_dir.join("test_probe.gif");
        std::fs::write(&path, &data).unwrap();

        let dims = probe_image_dimensions(&path);
        let _ = std::fs::remove_file(&path);

        assert_eq!(dims, Some((320, 240)));
    }

    #[test]
    fn test_probe_image_dimensions_bmp() {
        let mut data = vec![0u8; 30];
        data[0] = b'B';
        data[1] = b'M';
        data[18..22].copy_from_slice(&1024i32.to_le_bytes()); // width = 1024
        data[22..26].copy_from_slice(&768i32.to_le_bytes()); // height = 768

        let temp_dir = std::env::temp_dir();
        let path = temp_dir.join("test_probe.bmp");
        std::fs::write(&path, &data).unwrap();

        let dims = probe_image_dimensions(&path);
        let _ = std::fs::remove_file(&path);

        assert_eq!(dims, Some((1024, 768)));
    }
}

#[cfg(test)]
mod cli_remove_tests;
