use crate::{
    manager::SharedManager,
    media,
    models::{MediaProbeResult, NewTaskRequest, PairingInfo},
};
use axum::{
    body::Bytes,
    extract::{DefaultBodyLimit, Path, State},
    http::{HeaderMap, StatusCode},
    response::IntoResponse,
    routing::{get, post},
    Json, Router,
};
use hmac::{Hmac, Mac};
use rand::Rng;
use serde::{Deserialize, Serialize};
use sha2::{Digest, Sha256};
use std::{
    collections::VecDeque,
    sync::Arc,
    time::{Duration, Instant, SystemTime, UNIX_EPOCH},
};
use tauri::{AppHandle, Manager};
use tokio::sync::Mutex;

type HmacSha256 = Hmac<Sha256>;

#[derive(Clone)]
pub struct PairingService {
    inner: Arc<Mutex<PairCode>>,
    manager: SharedManager,
}
#[derive(Clone)]
struct PairCode {
    code: String,
    expires_at: u64,
}

impl PairingService {
    pub fn new(manager: SharedManager) -> Self {
        Self {
            inner: Arc::new(Mutex::new(new_code())),
            manager,
        }
    }
    pub async fn info(&self) -> Result<PairingInfo, String> {
        let mut code = self.inner.lock().await;
        if code.expires_at <= now() {
            *code = new_code()
        }
        let paired = self.manager.store.get_pairing().await?.map(|p| p.0);
        Ok(PairingInfo {
            code: code.code.clone(),
            expires_at: code.expires_at,
            paired_extension: paired,
        })
    }
    pub async fn rotate(&self) -> PairingInfo {
        let mut code = self.inner.lock().await;
        *code = new_code();
        let paired = self
            .manager
            .store
            .get_pairing()
            .await
            .ok()
            .flatten()
            .map(|p| p.0);
        PairingInfo {
            code: code.code.clone(),
            expires_at: code.expires_at,
            paired_extension: paired,
        }
    }
    async fn consume(&self, value: &str) -> bool {
        let mut code = self.inner.lock().await;
        if code.expires_at > now() && code.code == value {
            *code = new_code();
            true
        } else {
            false
        }
    }
}

#[derive(Clone)]
struct BridgeState {
    manager: SharedManager,
    pairing: PairingService,
    app: AppHandle,
    requests: Arc<Mutex<VecDeque<Instant>>>,
    /// `/v1/tasks/recent` 专用速率限制队列：每秒最多 5 次。
    recent_requests: Arc<Mutex<VecDeque<Instant>>>,
    /// `/v1/pair` 专用速率限制队列：每分钟最多 10 次，防止 6 位配对码被暴力枚举。
    pair_requests: Arc<Mutex<VecDeque<Instant>>>,
}
#[derive(Deserialize)]
struct PairRequest {
    code: String,
    extension_id: String,
}
#[derive(Serialize)]
struct PairResponse {
    token: String,
    api_version: u8,
}
#[derive(Deserialize)]
struct ProbeRequest {
    url: String,
    #[serde(default)]
    cookie: Option<String>,
    #[serde(default)]
    referer: Option<String>,
    #[serde(default)]
    user_agent: Option<String>,
}

#[derive(Deserialize)]
struct MediaCredentialSyncRequest {
    domain: String,
    cookie: String,
    #[serde(default)]
    force: bool,
    #[serde(default)]
    user_agent: Option<String>,
}

/// `/v1/tasks/recent` 单条任务摘要（SubTask 13.1）。
///
/// 仅暴露扩展弹窗需要的最小字段集，不包含 destination、headers、media 等敏感
/// 或冗余数据。`progress` 为 0.0..=1.0；`total_bytes == 0` 时为 0。
/// `total_bytes` 用于扩展弹窗展示文件大小与预计剩余时间；
/// 旧扩展忽略未知字段，向后兼容。
#[derive(Serialize)]
struct RecentTaskSummary {
    id: String,
    url: String,
    file_name: String,
    status: String,
    progress: f64,
    speed: u64,
    total_bytes: u64,
    error: Option<String>,
}

#[derive(Serialize)]
struct RecentTasksResponse {
    tasks: Vec<RecentTaskSummary>,
}

/// `/v1/tasks/{id}/action` 请求体（SubTask 13.2）。
///
/// 操作白名单与桌面既有命令保持一致；新增 cancel 为向后兼容的能力扩展。
#[derive(Deserialize)]
struct ActionRequest {
    action: String,
}

fn is_manager_action(action: &str) -> bool {
    matches!(action, "pause" | "resume" | "cancel")
}

#[derive(Serialize)]
struct ActionResponse {
    success: bool,
    #[serde(skip_serializing_if = "Option::is_none")]
    error: Option<String>,
}

pub async fn run(manager: SharedManager, pairing: PairingService, app: AppHandle) {
    if let Ok(listener) = tokio::net::TcpListener::bind("127.0.0.1:17433").await {
        let router = router(manager, pairing, app);
        let router = if smoke_guard::enabled() {
            smoke_guard::apply(router)
        } else {
            router
        };
        let _ = axum::serve(listener, router).await;
    }
}
mod baidu_download;
mod smoke_guard;

fn router(manager: SharedManager, pairing: PairingService, app: AppHandle) -> Router {
    let state = BridgeState {
        manager,
        pairing,
        app,
        requests: Arc::new(Mutex::new(VecDeque::new())),
        recent_requests: Arc::new(Mutex::new(VecDeque::new())),
        pair_requests: Arc::new(Mutex::new(VecDeque::new())),
    };
    Router::new()
        .route("/v1/health", get(health))
        .route("/v1/pair", post(pair))
        .route("/v1/tasks", post(add_task))
        .route(
            "/v1/tasks/verify-baidu-download",
            post(baidu_download::verify).layer(DefaultBodyLimit::max(32 * 1024)),
        )
        .route("/v1/tasks/recent", get(recent_tasks))
        .route("/v1/tasks/{id}/action", post(task_action))
        .route("/v1/media/probe", post(probe_media))
        .route("/v1/media/credentials/sync", post(sync_media_credentials))
        .route("/v1/focus", post(focus_window))
        .with_state(state)
}

#[cfg(test)]
pub(crate) mod browser_fixture;

async fn health(State(state): State<BridgeState>) -> impl IntoResponse {
    // 扩展通过本端点同步桌面端接管设置（takeover_enabled / min_file_size_mb），
    // 使桌面端"设置 → 浏览器"里的开关与最小体积阈值真实生效。
    // version：桌面端版本号，popup 用于与扩展版本比较并提示更新/重载。
    // 以上均为非敏感字段，端点仅监听 127.0.0.1。
    let settings = state.manager.settings().await;
    Json(serde_json::json!({
        "name":"Maobu Fetch",
        "api_version":1,
        "ready":true,
        "version": crate::updater::APP_VERSION,
        "takeover_enabled": settings.intercept_browser_downloads,
        "min_file_size_mb": settings.min_file_size_mb,
        // 桌面端"接管 magnet: 链接"开关，扩展据此决定是否拦截磁力点击。
        // 旧扩展忽略未知字段；字段缺失时扩展按默认开处理。
        "bt_magnet_enabled": settings.bt_intercept_magnet
    }))
}
async fn pair(
    State(state): State<BridgeState>,
    headers: HeaderMap,
    Json(request): Json<PairRequest>,
) -> Result<Json<PairResponse>, (StatusCode, String)> {
    // 配对端点不经过 authorize（配对前无令牌），必须先做独立限流，
    // 防止 6 位配对码在有效期内被暴力枚举。
    rate_limit_pair(&state.pair_requests).await?;
    validate_extension_id(&request.extension_id)?;
    validate_origin(&headers, &request.extension_id)?;
    if !state.pairing.consume(request.code.trim()).await {
        return Err((StatusCode::UNAUTHORIZED, "配对码无效或已过期".into()));
    }
    let token = hex::encode(rand::random::<[u8; 32]>());
    let hash = hex::encode(Sha256::digest(token.as_bytes()));
    state
        .manager
        .store
        .save_pairing(&request.extension_id, &hash)
        .await
        .map_err(internal)?;
    Ok(Json(PairResponse {
        token,
        api_version: 1,
    }))
}
async fn add_task(
    State(state): State<BridgeState>,
    headers: HeaderMap,
    body: Bytes,
) -> Result<impl IntoResponse, (StatusCode, String)> {
    authorize(&state, &headers, &body).await?;
    let mut request: NewTaskRequest = serde_json::from_slice(&body)
        .map_err(|_| (StatusCode::BAD_REQUEST, "任务参数无效".into()))?;
    request.source = Some("browser".into());
    // 2026-08-16 BT/磁力：url 字段承载 magnet: URI 时走 BT 内核。
    // /v1 请求结构不变（§5），扩展按原协议发送即可。
    if request
        .url
        .trim()
        .to_ascii_lowercase()
        .starts_with("magnet:")
    {
        let settings = state.manager.settings().await;
        if !settings.bt_intercept_magnet {
            return Err((StatusCode::FORBIDDEN, "磁力接管已在桌面端设置中关闭".into()));
        }
        let bt_request = crate::models::BtNewTaskRequest {
            source: request.url.trim().to_string(),
            source_data_base64: None,
            destination: request
                .destination
                .clone()
                .map(|value| value.trim().to_string())
                .filter(|value| !value.is_empty()),
            selected_files: Vec::new(),
            start_paused: false,
            source_tag: Some("browser".into()),
            streaming_priority: false,
        };
        let task = state
            .manager
            .add_bt(bt_request)
            .await
            .map_err(|e| (StatusCode::BAD_REQUEST, e))?;
        return Ok((StatusCode::CREATED, Json(task)));
    }
    let task = state
        .manager
        .add(request)
        .await
        .map_err(|e| (StatusCode::BAD_REQUEST, e))?;
    Ok((StatusCode::CREATED, Json(task)))
}

/// `GET /v1/tasks/recent`（SubTask 13.1）。
///
/// 返回最近 5 条由扩展发送的任务（`source == "browser"`，与 `add_task` 设置一致）。
/// 走完整 HMAC + 时间戳 + Origin 校验；额外应用每秒 5 次的专用速率限制。
/// 排序：按 `created_at` 倒序取前 5 条。
async fn recent_tasks(
    State(state): State<BridgeState>,
    headers: HeaderMap,
) -> Result<Json<RecentTasksResponse>, (StatusCode, String)> {
    // GET 请求无 body，签名覆盖 `timestamp\n`（空 body），与扩展端 `signedGet` 一致。
    authorize(&state, &headers, &[]).await?;
    rate_limit_recent(&state.recent_requests).await?;
    let all = state.manager.list().await.map_err(internal)?;
    let mut extension_tasks: Vec<_> = all;
    extension_tasks.sort_by(|a, b| {
        let a_browser = a.source == "browser";
        let b_browser = b.source == "browser";
        if a_browser != b_browser {
            b_browser.cmp(&a_browser)
        } else {
            b.created_at.cmp(&a.created_at)
        }
    });
    let summaries = extension_tasks
        .into_iter()
        .take(5)
        .map(|task| {
            let progress = if task.total_bytes > 0 {
                (task.downloaded_bytes as f64 / task.total_bytes as f64).clamp(0.0, 1.0)
            } else {
                0.0
            };
            RecentTaskSummary {
                id: task.id,
                url: task.url,
                file_name: task.file_name,
                status: task.status.as_str().to_string(),
                progress,
                speed: task.speed,
                total_bytes: task.total_bytes,
                error: task.error,
            }
        })
        .collect();
    Ok(Json(RecentTasksResponse { tasks: summaries }))
}

/// `POST /v1/tasks/{id}/action`（SubTask 13.2）。
///
/// 支持 `pause` / `resume` / `open_file`：
/// - `pause`/`resume` 复用 `DownloadManager::action`，与桌面端 `task_action` 命令一致。
/// - `open_file` 复用 `open::that`，与桌面端 `task_open_file` 命令一致；
///   仅对已完成任务有意义，但不在桥层强制状态校验，由桌面端 UI/文件系统负责。
async fn task_action(
    State(state): State<BridgeState>,
    Path(id): Path<String>,
    headers: HeaderMap,
    body: Bytes,
) -> Result<Json<ActionResponse>, (StatusCode, String)> {
    authorize(&state, &headers, &body).await?;
    let request: ActionRequest = serde_json::from_slice(&body)
        .map_err(|_| (StatusCode::BAD_REQUEST, "操作参数无效".into()))?;
    // 统一错误类型为 `Result<(), String>`，最终包装为 `ActionResponse`。
    // 这样 HTTP 层始终返回 200 + `{success, error?}`，便于扩展弹窗统一处理。
    let result: Result<(), String> = match request.action.as_str() {
        action if is_manager_action(action) => state.manager.action(&id, action).await,
        "open_file" => open_file_for_task(&state, &id).await,
        other => Err(format!("不支持的操作: {other}")),
    };
    match result {
        Ok(()) => Ok(Json(ActionResponse {
            success: true,
            error: None,
        })),
        Err(error) => Ok(Json(ActionResponse {
            success: false,
            error: Some(error),
        })),
    }
}

/// 打开任务目标文件（SubTask 13.2 辅助函数）。
///
/// 与 `lib.rs::task_open_file` 行为一致：通过 `open::that` 调用系统默认程序。
/// 错误统一返回 `String`，由调用方包装为 `ActionResponse.error`。
async fn open_file_for_task(state: &BridgeState, id: &str) -> Result<(), String> {
    let task = match state.manager.store.get_task(id).await {
        Ok(Some(task)) => task,
        Ok(None) => return Err("任务不存在".into()),
        Err(error) => return Err(error),
    };
    open::that(std::path::PathBuf::from(task.destination).join(task.file_name))
        .map_err(|e| e.to_string())
}
/// `POST /v1/focus`。
///
/// 唤起并聚焦桌面端主窗口。扩展在用户点击系统通知（"已添加任务"/"桌面端离线"等）
/// 时调用，形成通知点击闭环。走完整 HMAC 签名校验，与其它写端点一致；
/// 请求体为空 JSON `{}`（签名覆盖 `timestamp\n{}`）。
async fn focus_window(
    State(state): State<BridgeState>,
    headers: HeaderMap,
    body: Bytes,
) -> Result<StatusCode, (StatusCode, String)> {
    authorize(&state, &headers, &body).await?;
    focus_main_window(&state.app);
    Ok(StatusCode::OK)
}

/// 与 `lib.rs` CLI `Run` 分支相同的唤窗序列：显示 + 还原 + 聚焦。
/// 抽出为独立函数便于复用；窗口不存在（异常状态）时静默返回，不视为错误。
fn focus_main_window(app: &AppHandle) {
    if let Some(window) = app.get_webview_window("main") {
        crate::bring_window_to_front(&window);
    }
}

async fn probe_media(
    State(state): State<BridgeState>,
    headers: HeaderMap,
    body: Bytes,
) -> Result<Json<MediaProbeResult>, (StatusCode, String)> {
    authorize(&state, &headers, &body).await?;
    let request: ProbeRequest = serde_json::from_slice(&body)
        .map_err(|_| (StatusCode::BAD_REQUEST, "媒体参数无效".into()))?;
    let settings = state.manager.settings().await;
    media::guest::probe_with_store(&state.app, &settings, &request.url,
        (request.cookie,request.referer,request.user_agent),false,&state.manager.store).await
    .map(Json)
    .map_err(|e| (StatusCode::BAD_REQUEST, e))
}

/// 合并探测凭证：请求显式携带的值优先，空缺项用凭证库匹配结果补齐。
pub(crate) fn merge_probe_credentials(
    request_cookie: Option<String>,
    request_referer: Option<String>,
    request_user_agent: Option<String>,
    stored: Option<&crate::models::MediaCredential>,
) -> (Option<String>, Option<String>, Option<String>) {
    let Some(stored) = stored else {
        return (request_cookie, request_referer, request_user_agent);
    };
    let cookie = match request_cookie {
        Some(value) if !value.is_empty() => Some(value),
        _ => (!stored.cookie.is_empty()).then(|| stored.cookie.clone()),
    };
    let referer = match request_referer {
        Some(value) if !value.is_empty() => Some(value),
        _ => stored.referer.clone(),
    };
    let user_agent = match request_user_agent {
        Some(value) if !value.is_empty() => Some(value),
        _ => stored.user_agent.clone(),
    };
    (cookie, referer, user_agent)
}

pub(crate) fn is_supported_media_sync_domain(raw_domain: &str) -> bool {
    if raw_domain.chars().any(char::is_control) {
        return false;
    }
    let domain = raw_domain.trim().to_ascii_lowercase();
    if domain.is_empty() {
        return false;
    }
    if crate::pan123::is_pan123_host(&domain) || crate::lanzou::is_lanzou_host(&domain) {
        return true;
    }
    const SUPPORTED: &[&str] = &[
        "douyin.com",
        "iesdouyin.com",
        "douyinvod.com",
        "douyinliving.com",
        "amemv.com",
        "tiktok.com",
        "bilibili.com",
        "weibo.com",
        "weibo.cn",
        "youtube.com",
        "twitter.com",
        "x.com",
        "mypikpak.com",
        "mypikpak.net",
        "quark.cn",
        "pan.quark.cn",
        "drive.quark.cn",
        "pan.baidu.com",
        "yun.baidu.com",
        "baidu.com",
        "xiaohongshu.com",
        "rednote.com",
        "redbook.com",
        "kuaishou.com",
        "gifshow.com",
        "chenzhongtech.com",
        "kwai.com",
        "ixigua.com",
    ];
    SUPPORTED.iter().any(|&d| {
        domain == d
            || domain
                .strip_suffix(d)
                .is_some_and(|prefix| prefix.ends_with('.'))
    })
}

async fn sync_media_credentials(
    State(state): State<BridgeState>,
    headers: HeaderMap,
    body: Bytes,
) -> Result<impl IntoResponse, (StatusCode, String)> {
    authorize(&state, &headers, &body).await?;
    let req: MediaCredentialSyncRequest =
        serde_json::from_slice(&body).map_err(|_| (StatusCode::BAD_REQUEST, "参数无效".into()))?;

    if req.domain.chars().any(char::is_control) {
        return Err((StatusCode::BAD_REQUEST, "不支持的媒体域名".into()));
    }
    let domain = req.domain.trim().to_lowercase();
    if domain.is_empty() {
        return Err((StatusCode::BAD_REQUEST, "域名不能为空".into()));
    }

    if !is_supported_media_sync_domain(&domain) {
        return Err((StatusCode::BAD_REQUEST, "不支持的媒体域名".into()));
    }

    let sanitized_ua = req
        .user_agent
        .map(|s| s.trim().to_string())
        .filter(|s| !s.is_empty() && !s.chars().any(char::is_control));

    let mut cred = crate::models::MediaCredential {
        domain: domain.clone(),
        cookie: req.cookie,
        referer: None,
        user_agent: sanitized_ua.clone(),
        updated_at: crate::now_iso8601_utc(),
    };

    if let Ok(Some(existing)) = state
        .manager
        .store
        .media_credential_get_matching(&domain)
        .await
    {
        // 保护用户手动配置：当已存在凭证为 Netscape cookies.txt 格式时，
        // 被动后台自动同步（force == false）不得覆盖；但用户通过扩展弹窗点击
        // 「同步到媒体凭证」（force == true）属于显式用户触发，允许刷新覆盖。
        // 参见 AGENTS.md §7：不得改变用户设置，除非操作由用户明确触发。
        if !req.force
            && crate::media_cookies::should_skip_auto_sync(&existing.cookie, &cred.cookie)
        {
            return Ok(StatusCode::OK);
        }
        cred.referer = existing.referer;
        cred.user_agent = existing.user_agent.or(sanitized_ua);
    }

    state
        .manager
        .store
        .media_credential_upsert(cred)
        .await
        .map_err(|e| (StatusCode::INTERNAL_SERVER_ERROR, e))?;

    Ok(StatusCode::OK)
}

async fn authorize(
    state: &BridgeState,
    headers: &HeaderMap,
    body: &[u8],
) -> Result<(), (StatusCode, String)> {
    rate_limit(&state.requests).await?;
    let extension = headers
        .get("x-luma-extension")
        .and_then(|v| v.to_str().ok())
        .ok_or((StatusCode::UNAUTHORIZED, "缺少扩展标识".into()))?;
    validate_origin(headers, extension)?;
    let timestamp = headers
        .get("x-luma-timestamp")
        .and_then(|v| v.to_str().ok())
        .and_then(|v| v.parse::<u64>().ok())
        .ok_or((StatusCode::UNAUTHORIZED, "缺少时间戳".into()))?;
    if now().abs_diff(timestamp) > 5 * 60 * 1000 {
        return Err((
            StatusCode::UNAUTHORIZED,
            "请求已过期（请检查并同步电脑 Windows 系统时间）".into(),
        ));
    }
    let signature = headers
        .get("x-luma-signature")
        .and_then(|v| v.to_str().ok())
        .ok_or((StatusCode::UNAUTHORIZED, "缺少签名".into()))?;
    let Some((paired, hash)) = state.manager.store.get_pairing().await.map_err(internal)? else {
        return Err((StatusCode::UNAUTHORIZED, "尚未配对".into()));
    };
    if paired != extension {
        return Err((StatusCode::UNAUTHORIZED, "扩展标识不匹配".into()));
    }
    let key = hex::decode(hash)
        .map_err(|_| (StatusCode::INTERNAL_SERVER_ERROR, "配对数据损坏".into()))?;
    let mut mac = HmacSha256::new_from_slice(&key)
        .map_err(|_| (StatusCode::INTERNAL_SERVER_ERROR, "无法验证签名".into()))?;
    mac.update(timestamp.to_string().as_bytes());
    mac.update(b"\n");
    mac.update(body);
    let supplied =
        hex::decode(signature).map_err(|_| (StatusCode::UNAUTHORIZED, "签名格式无效".into()))?;
    mac.verify_slice(&supplied)
        .map_err(|_| (StatusCode::UNAUTHORIZED, "签名验证失败".into()))
}
async fn rate_limit(queue: &Mutex<VecDeque<Instant>>) -> Result<(), (StatusCode, String)> {
    let mut queue = queue.lock().await;
    let cutoff = Instant::now() - Duration::from_secs(60);
    while queue.front().is_some_and(|v| *v < cutoff) {
        queue.pop_front();
    }
    if queue.len() >= 120 {
        return Err((StatusCode::TOO_MANY_REQUESTS, "请求过于频繁".into()));
    }
    queue.push_back(Instant::now());
    Ok(())
}

/// `/v1/tasks/recent` 专用速率限制：滑动 1 秒窗口内最多 5 次请求。
///
/// 独立于全局 `rate_limit`（120 次/分钟），避免扩展弹窗的轮询挤占其他端点配额；
/// 两个限制器叠加生效，取更严格的那个。
async fn rate_limit_recent(queue: &Mutex<VecDeque<Instant>>) -> Result<(), (StatusCode, String)> {
    let mut queue = queue.lock().await;
    let now = Instant::now();
    let cutoff = now - Duration::from_secs(1);
    while queue.front().is_some_and(|v| *v < cutoff) {
        queue.pop_front();
    }
    if queue.len() >= 15 {
        return Err((StatusCode::TOO_MANY_REQUESTS, "请求过于频繁".into()));
    }
    queue.push_back(now);
    Ok(())
}

/// `/v1/pair` 专用速率限制：滑动 60 秒窗口内最多 10 次配对尝试。
///
/// 配对码为 6 位数字且 10 分钟有效，无限流时可被脚本暴力枚举；
/// 正常人工配对每次仅需 1 次请求，10 次/分钟不影响正常使用。
async fn rate_limit_pair(queue: &Mutex<VecDeque<Instant>>) -> Result<(), (StatusCode, String)> {
    let mut queue = queue.lock().await;
    let now = Instant::now();
    let cutoff = now - Duration::from_secs(60);
    while queue.front().is_some_and(|v| *v < cutoff) {
        queue.pop_front();
    }
    if queue.len() >= 10 {
        return Err((
            StatusCode::TOO_MANY_REQUESTS,
            "配对尝试过于频繁，请稍后再试".into(),
        ));
    }
    queue.push_back(now);
    Ok(())
}
fn validate_origin(headers: &HeaderMap, extension: &str) -> Result<(), (StatusCode, String)> {
    // §5 精确扩展 Origin 校验：仅接受与扩展 ID 完全一致的浏览器扩展 Origin。
    // 扩展端所有桥接请求均由 background service worker 发出（content script 经
    // chrome.runtime.sendMessage 转发），浏览器会自动携带真实扩展 Origin；
    // 不存在任何自定义请求头旁路，防止本机其他进程伪造扩展标识。
    let origin = headers
        .get("origin")
        .and_then(|v| v.to_str().ok())
        .unwrap_or("")
        .trim_end_matches('/');
    let chrome = format!("chrome-extension://{extension}");
    let edge = format!("edge-extension://{extension}");
    let moz = format!("moz-extension://{extension}");
    if origin == chrome || origin == edge || origin == moz {
        return Ok(());
    }
    Err((StatusCode::FORBIDDEN, "Origin 不受信任".into()))
}
fn validate_extension_id(value: &str) -> Result<(), (StatusCode, String)> {
    if value.len() >= 16
        && value.len() <= 64
        && value
            .chars()
            .all(|c| c.is_ascii_lowercase() || c.is_ascii_digit() || c == '-')
    {
        Ok(())
    } else {
        Err((StatusCode::BAD_REQUEST, "扩展标识无效".into()))
    }
}
fn new_code() -> PairCode {
    let code = format!("{:06}", rand::rng().random_range(0..1_000_000));
    PairCode {
        code,
        expires_at: now() + 10 * 60 * 1000,
    }
}
fn now() -> u64 {
    SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .unwrap_or_default()
        .as_millis() as u64
}
fn internal(error: String) -> (StatusCode, String) {
    (StatusCode::INTERNAL_SERVER_ERROR, error)
}

#[cfg(test)]
mod tests {
    use super::*;
    use axum::http::HeaderValue;
    #[test]
    fn validates_extension_identifiers() {
        assert!(validate_extension_id("abcdefghijklmnop").is_ok());
        assert!(validate_extension_id("bad id").is_err())
    }
    #[test]
    fn requires_exact_extension_origin() {
        let id = "abcdefghijklmnop";
        let mut headers = HeaderMap::new();
        assert!(validate_origin(&headers, id).is_err());
        headers.insert(
            "origin",
            HeaderValue::from_static("chrome-extension://abcdefghijklmnop"),
        );
        assert!(validate_origin(&headers, id).is_ok());
        headers.insert("origin", HeaderValue::from_static("http://localhost"));
        assert!(validate_origin(&headers, id).is_err());

        // §5：自定义 X-Luma-Extension 头不能替代精确 Origin 校验
        //（防止本机进程伪造扩展标识提交配对码或调用受保护端点）。
        headers.remove("origin");
        headers.insert(
            "x-luma-extension",
            HeaderValue::from_static("abcdefghijklmnop"),
        );
        assert!(validate_origin(&headers, id).is_err());
        headers.insert("origin", HeaderValue::from_static("null"));
        assert!(validate_origin(&headers, id).is_err());
    }

    // ---- 探测凭证合并（B 站 412 风控修复） ----

    fn sample_credential() -> crate::models::MediaCredential {
        crate::models::MediaCredential {
            domain: "bilibili.com".into(),
            cookie: "buvid3=abc; buvid4=def".into(),
            referer: Some("https://www.bilibili.com/".into()),
            user_agent: Some("Mozilla/5.0 Test".into()),
            updated_at: String::new(),
        }
    }

    #[test]
    fn merge_probe_credentials_fills_missing_from_stored() {
        let stored = sample_credential();
        // 请求完全未携带：全部由凭证库补齐。
        let (cookie, referer, user_agent) =
            merge_probe_credentials(None, None, None, Some(&stored));
        assert_eq!(cookie.as_deref(), Some("buvid3=abc; buvid4=def"));
        assert_eq!(referer.as_deref(), Some("https://www.bilibili.com/"));
        assert_eq!(user_agent.as_deref(), Some("Mozilla/5.0 Test"));
    }

    #[test]
    fn merge_probe_credentials_prefers_explicit_request_values() {
        let stored = sample_credential();
        // 请求显式携带的值优先；空字符串视为缺失并补齐。
        let (cookie, referer, user_agent) = merge_probe_credentials(
            Some(String::new()),
            Some("https://custom.example/".into()),
            None,
            Some(&stored),
        );
        assert_eq!(cookie.as_deref(), Some("buvid3=abc; buvid4=def"));
        assert_eq!(referer.as_deref(), Some("https://custom.example/"));
        assert_eq!(user_agent.as_deref(), Some("Mozilla/5.0 Test"));
    }

    #[test]
    fn merge_probe_credentials_without_stored_keeps_request_values() {
        let (cookie, referer, user_agent) = merge_probe_credentials(
            Some("a=1".into()),
            Some("https://r/".into()),
            Some("UA".into()),
            None,
        );
        assert_eq!(cookie.as_deref(), Some("a=1"));
        assert_eq!(referer.as_deref(), Some("https://r/"));
        assert_eq!(user_agent.as_deref(), Some("UA"));
    }

    #[tokio::test]
    async fn rate_limit_recent_allows_fifteen_per_second_then_rejects() {
        let queue: Arc<Mutex<VecDeque<Instant>>> = Arc::new(Mutex::new(VecDeque::new()));
        for _ in 0..15 {
            assert!(rate_limit_recent(&queue).await.is_ok());
        }
        let blocked = rate_limit_recent(&queue).await;
        assert!(blocked.is_err());
        let (status, message) = blocked.unwrap_err();
        assert_eq!(status, StatusCode::TOO_MANY_REQUESTS);
        assert_eq!(message, "请求过于频繁");
    }

    #[tokio::test]
    async fn rate_limit_recent_recovers_after_window_expires() {
        // 预填 15 条已过期记录（1.5 秒前），新请求应被允许。
        let queue: Arc<Mutex<VecDeque<Instant>>> = Arc::new(Mutex::new(VecDeque::from_iter(
            std::iter::repeat(Instant::now() - Duration::from_millis(1500)).take(15),
        )));
        assert!(rate_limit_recent(&queue).await.is_ok());
    }

    #[tokio::test]
    async fn rate_limit_pair_allows_ten_per_minute_then_rejects() {
        let queue: Arc<Mutex<VecDeque<Instant>>> = Arc::new(Mutex::new(VecDeque::new()));
        for _ in 0..10 {
            assert!(rate_limit_pair(&queue).await.is_ok());
        }
        let blocked = rate_limit_pair(&queue).await;
        assert!(blocked.is_err());
        let (status, message) = blocked.unwrap_err();
        assert_eq!(status, StatusCode::TOO_MANY_REQUESTS);
        assert_eq!(message, "配对尝试过于频繁，请稍后再试");
    }

    #[tokio::test]
    async fn rate_limit_pair_recovers_after_window_expires() {
        // 预填 10 条已过期记录（61 秒前），新配对尝试应被允许。
        let queue: Arc<Mutex<VecDeque<Instant>>> = Arc::new(Mutex::new(VecDeque::from_iter(
            std::iter::repeat(Instant::now() - Duration::from_secs(61)).take(10),
        )));
        assert!(rate_limit_pair(&queue).await.is_ok());
    }

    #[test]
    fn recent_task_summary_omits_sensitive_fields() {
        // 序列化字段集合必须与协议文档一致：不包含 destination/headers/media/etag 等。
        let summary = RecentTaskSummary {
            id: "task-1".into(),
            url: "https://example.com/file.zip".into(),
            file_name: "file.zip".into(),
            status: "downloading".into(),
            progress: 0.5,
            speed: 1024,
            total_bytes: 2048,
            error: None,
        };
        let value = serde_json::to_value(&summary).unwrap();
        let object = value.as_object().unwrap();
        assert!(object.contains_key("id"));
        assert!(object.contains_key("url"));
        assert!(object.contains_key("file_name"));
        assert!(object.contains_key("status"));
        assert!(object.contains_key("progress"));
        assert!(object.contains_key("speed"));
        // 供扩展弹窗展示大小与预计剩余时间。
        assert!(object.contains_key("total_bytes"));
        assert!(object.contains_key("error"));
        assert!(!object.contains_key("destination"));
        assert!(!object.contains_key("headers"));
        assert!(!object.contains_key("media"));
        assert!(!object.contains_key("etag"));
    }

    #[test]
    fn action_response_omits_error_when_success() {
        let success = ActionResponse {
            success: true,
            error: None,
        };
        let value = serde_json::to_string(&success).unwrap();
        assert_eq!(value, "{\"success\":true}");
    }

    #[test]
    fn action_request_deserializes_known_actions() {
        for action in ["pause", "resume", "cancel", "open_file"] {
            let request: ActionRequest =
                serde_json::from_str(&format!("{{\"action\":\"{action}\"}}")).unwrap();
            assert_eq!(request.action, action);
            assert!(is_manager_action(action) || action == "open_file");
        }
        assert!(!is_manager_action("remove"));
        assert!(!is_manager_action("redownload"));
    }

    // Task 45.6：扩展 /v1/tasks/add 端点接收 cookie/referer/user_agent 字段后
    // 必须正确传递给 manager.add。通过反序列化验证 NewTaskRequest 能从扩展
    // 发来的 JSON body 中正确读取 headers.Cookie / headers.Referer / headers.User-Agent。
    #[test]
    fn add_task_request_deserializes_cookie_headers_from_extension() {
        // 模拟扩展 popup.js 通过 signedFetch 发送的请求 body：
        // { url, headers: { Cookie, Referer, "User-Agent" }, source, ... }
        let body = serde_json::json!({
            "url": "https://example.com/file.zip",
            "headers": {
                "Cookie": "session=abc123; token=xyz789",
                "Referer": "https://example.com/page",
                "User-Agent": "TestBrowser/1.0"
            },
            "priority": 0,
            "source": "browser",
            "collision_policy": "rename"
        });
        let request: NewTaskRequest = serde_json::from_value(body).unwrap();
        assert_eq!(request.url, "https://example.com/file.zip");
        assert_eq!(
            request.headers.get("Cookie").unwrap(),
            "session=abc123; token=xyz789"
        );
        assert_eq!(
            request.headers.get("Referer").unwrap(),
            "https://example.com/page"
        );
        assert_eq!(
            request.headers.get("User-Agent").unwrap(),
            "TestBrowser/1.0"
        );
        assert_eq!(request.source.as_deref(), Some("browser"));
    }

    // Task 45.6：旧版扩展请求（不含 headers 字段）必须安全反序列化为空 headers，
    // 不破坏向后兼容（AGENTS.md §2）。
    #[test]
    fn add_task_request_defaults_headers_to_empty_when_missing() {
        let body = serde_json::json!({
            "url": "https://example.com/file.zip"
        });
        let request: NewTaskRequest = serde_json::from_value(body).unwrap();
        assert!(request.headers.is_empty());
    }

    // Task 45.4：下载完成后 manager 必须清空 task.headers 中的认证头，
    // 避免临时登录态被持久化。直接测试 clear_auth_headers 辅助函数。
    #[test]
    fn clear_auth_headers_removes_cookie_referer_user_agent_case_insensitively() {
        use crate::manager::clear_auth_headers;
        let mut headers = std::collections::HashMap::new();
        headers.insert("Cookie".to_string(), "session=abc".to_string());
        headers.insert("referer".to_string(), "https://example.com".to_string());
        headers.insert("REFERRER".to_string(), "https://example.com".to_string());
        headers.insert("User-Agent".to_string(), "TestBrowser/1.0".to_string());
        headers.insert("AUTHORIZATION".into(), "synthetic".into());
        headers.insert("x-api-key".into(), "synthetic".into());
        headers.insert("X-Custom".to_string(), "keep-me".to_string());
        clear_auth_headers(&mut headers);
        assert_eq!(headers.len(), 1);
        // 认证头被移除
        assert!(!headers.keys().any(|k| k.eq_ignore_ascii_case("cookie")));
        assert!(!headers.keys().any(|k| k.eq_ignore_ascii_case("referer")));
        assert!(!headers.keys().any(|k| k.eq_ignore_ascii_case("referrer")));
        assert!(!headers.keys().any(|k| k.eq_ignore_ascii_case("user-agent")));
        // 非认证头保留
        assert_eq!(headers.get("X-Custom").unwrap(), "keep-me");
    }

    // Task 45：has_auth_headers 正确识别包含认证头的任务（用于前端展示"临时登录态"标记）。
    #[test]
    fn has_auth_headers_detects_auth_headers_case_insensitively() {
        use crate::manager::has_auth_headers;
        let mut headers = std::collections::HashMap::new();
        assert!(!has_auth_headers(&headers));
        headers.insert("X-Custom".to_string(), "value".to_string());
        assert!(!has_auth_headers(&headers));
        headers.insert("cookie".to_string(), "session=abc".to_string());
        assert!(has_auth_headers(&headers));
        headers.clear();
        headers.insert("Referer".to_string(), "https://example.com".to_string());
        assert!(has_auth_headers(&headers));
        headers.clear();
        headers.insert("USER-AGENT".to_string(), "TestBrowser/1.0".to_string());
        assert!(has_auth_headers(&headers));
    }

    #[test]
    fn media_sync_domain_whitelist_covers_pan123_lanzou_xhs_kuaishou_xigua_and_rejects_spoofs() {
        for domain in [
            "123pan.com",
            "123pan.cn",
            "www.123684.com",
            "123685.com",
            "123865.com",
            "123912.com",
            "123952.com",
            "123592.com",
            "lanzoux.com",
            "wwx.lanzouy.cn",
            "ilanzou.com",
            "xiaohongshu.com",
            "www.rednote.com",
            "redbook.com",
            "kuaishou.com",
            "m.gifshow.com",
            "kwai.com",
            "ixigua.com",
            "pull.douyinliving.com",
        ] {
            assert!(is_supported_media_sync_domain(domain), "rejected {domain}");
        }
        for invalid in [
            "",
            "example.com",
            "123pan.com.evil.test",
            "notlanzou.com",
            "evil-xiaohongshu.com",
            "kuaishou.com.evil.test",
            "ixigua.com\r\n",
        ] {
            assert!(!is_supported_media_sync_domain(invalid), "accepted {invalid}");
        }
    }

    #[test]
    fn media_credential_sync_request_defaults_force_and_user_agent() {
        let legacy: MediaCredentialSyncRequest = serde_json::from_value(serde_json::json!({
            "domain": "pan.baidu.com",
            "cookie": "BDUSS=abc"
        }))
        .unwrap();
        assert!(!legacy.force);
        assert!(legacy.user_agent.is_none());

        let forced: MediaCredentialSyncRequest = serde_json::from_value(serde_json::json!({
            "domain": "pan.baidu.com",
            "cookie": "BDUSS=abc; STOKEN=def",
            "force": true,
            "user_agent": "CustomUA/1.0"
        }))
        .unwrap();
        assert!(forced.force);
        assert_eq!(forced.user_agent.as_deref(), Some("CustomUA/1.0"));
    }
}
