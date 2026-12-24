//! Native pure-Rust Telegram MTProto engine powered by `grammers` 0.12.
//!
//! Shared cleanly between Windows Desktop (`src-tauri`) and Android (`mobile/native`):
//! - Encrypted local session & API config (Windows DPAPI / Android Keystore AES-256-GCM)
//! - QR code (`tg://login?token=...`) & phone + 2FA login
//! - Public/private channel/group/album message inspection with mandatory `noforwards` check
//! - Multi-DC parallel 512 KB chunk downloading with crash-safe resume & speed limiting
pub(crate) mod attachment_identity;
pub(crate) mod auth;
pub(crate) mod batch;
pub(crate) mod download;
pub(crate) mod inspect;
pub(crate) mod pool;
pub(crate) mod session_store;
#[cfg(not(target_os = "android"))]
pub(crate) mod tdata;
#[cfg(test)]
mod tests;

use self::{
    auth::{MtprotoStatus, PendingAuth, QrLoginState},
    inspect::{MtprotoAttachmentView, MtprotoInspectResult, ResolvedItem},
    session_store::{EncryptedSession, MtprotoApiConfig},
};
use crate::manager::SharedManager;
use crate::models::{AppSettings, DownloadTask};
use grammers_client::Client;
use grammers_mtsender::{AutoSleep, ConnectionParams, InvocationError, SenderPool};
use std::{
    collections::HashMap,
    path::PathBuf,
    sync::{Arc, LazyLock},
};
use tokio::sync::Mutex;
use uuid::Uuid;

pub(super) async fn connection_for_resume(
    manager: &SharedManager,
) -> Result<(Client, Arc<EncryptedSession>), String> {
    let data_dir = manager.store.data_dir().to_path_buf();
    if !session_store::has_saved_session(&data_dir) {
        return Err("请在 Telegram MTProto 面板登录有权访问原消息的账号，再继续下载".into());
    }
    let settings = manager.settings().await;
    let (client, session, _) = ensure_connected(&mut *SERVICE.lock().await, &data_dir, &settings).await?;
    if !client.is_authorized().await.map_err(redact_invocation_error)? {
        return Err("Telegram 登录已失效，请重新登录后继续原任务".into());
    }
    Ok((client, session))
}

const MAX_REVIEWS: usize = 8;

struct ActiveConnection {
    api_id: i32,
    proxy_url: Option<String>,
    session: Arc<EncryptedSession>,
    client: Client,
    runner: tokio::task::JoinHandle<()>,
}

struct ServiceState {
    conn: Option<ActiveConnection>,
    pending: PendingAuth,
    reviews: HashMap<String, Vec<ResolvedItem>>,
    review_order: Vec<String>,
}

impl Default for ServiceState {
    fn default() -> Self {
        Self {
            conn: None,
            pending: PendingAuth::default(),
            reviews: HashMap::new(),
            review_order: Vec::new(),
        }
    }
}

static SERVICE: LazyLock<Mutex<ServiceState>> = LazyLock::new(|| Mutex::new(ServiceState::default()));

/// Extracts a `socks5://` proxy URL compatible with `grammers-mtsender` from `AppSettings`.
pub(crate) fn mtproto_socks_proxy(settings: &AppSettings) -> Option<String> {
    let raw = if settings.proxy_mode == "manual" && !settings.proxy_url.trim().is_empty() {
        Some(settings.proxy_url.trim().to_owned())
    } else if settings.proxy_mode == "system" {
        crate::proxy::get_effective_system_proxy()
    } else {
        None
    }?;
    let lower = raw.to_ascii_lowercase();
    let base = if lower.starts_with("socks5h://") {
        format!("socks5://{}", &raw["socks5h://".len()..])
    } else if lower.starts_with("socks5://") {
        raw
    } else {
        // grammers-mtsender only supports SOCKS5; TUN VPN / direct routes work automatically.
        return None;
    };
    if settings.proxy_mode == "manual" && !settings.proxy_username.is_empty() {
        if let Ok(mut parsed) = url::Url::parse(&base) {
            if parsed.username().is_empty() {
                let _ = parsed.set_username(&settings.proxy_username);
                if !settings.proxy_password.is_empty() {
                    let _ = parsed.set_password(Some(&settings.proxy_password));
                }
                return Some(parsed.to_string());
            }
        }
    }
    Some(base)
}

async fn ensure_connected(
    state: &mut ServiceState,
    data_dir: &PathBuf,
    settings: &AppSettings,
) -> Result<(Client, Arc<EncryptedSession>, MtprotoApiConfig), String> {
    let cfg = session_store::load_api_config(data_dir)?
        .ok_or_else(|| "请先配置 Telegram API ID 与 API Hash（可在 my.telegram.org 免费申请）".to_owned())?;
    let proxy = mtproto_socks_proxy(settings);
    let reuse = state.conn.as_ref().is_some_and(|c| {
        c.api_id == cfg.api_id && c.proxy_url == proxy && !c.runner.is_finished()
    });
    if reuse {
        let conn = state.conn.as_ref().ok_or("MTProto 连接状态异常")?;
        return Ok((conn.client.clone(), Arc::clone(&conn.session), cfg));
    }
    if let Some(old) = state.conn.take() {
        old.client.disconnect();
        old.runner.abort();
    }
    let session = EncryptedSession::load_or_create(data_dir)?;
    let mut params = ConnectionParams::default();
    params.device_model = "Maobu Fetch".into();
    params.app_version = env!("CARGO_PKG_VERSION").into();
    params.proxy_url = proxy.clone();
    // The file worker owns the shared FLOOD_WAIT deadline. A hidden retry sleep
    // would let its outer request timeout issue another request during the wait.
    params.retry_policy = Box::new(AutoSleep {
        threshold: std::time::Duration::ZERO,
        ..AutoSleep::default()
    });
    let pool = SenderPool::with_configuration(Arc::clone(&session), cfg.api_id, params);
    let client = Client::new(pool.handle);
    let runner_handle = tokio::spawn(async move {
        let _ = pool.runner.run().await;
    });
    state.conn = Some(ActiveConnection {
        api_id: cfg.api_id,
        proxy_url: proxy,
        session: Arc::clone(&session),
        client: client.clone(),
        runner: runner_handle,
    });
    Ok((client, session, cfg))
}

pub(crate) async fn status(manager: &SharedManager) -> Result<MtprotoStatus, String> {
    let data_dir = manager.store.data_dir().to_path_buf();
    let resolved_cfg = session_store::load_api_config_with_source(&data_dir)?;
    let config_source = resolved_cfg.as_ref().map_or("none", |(_, src)| *src);
    let configured = resolved_cfg.is_some();
    let mut guard = SERVICE.lock().await;
    let needs_password = guard.pending.password_token.is_some();
    let password_hint = guard
        .pending
        .password_token
        .as_ref()
        .and_then(|t| t.hint().map(str::to_owned))
        .filter(|h| !h.trim().is_empty());
    if !configured {
        return Ok(MtprotoStatus {
            configured: false,
            config_source,
            authorized: false,
            user_display: None,
            needs_password: false,
            password_hint: None,
        });
    }
    if !session_store::has_saved_session(&data_dir) && guard.conn.is_none() {
        return Ok(MtprotoStatus {
            configured: true,
            config_source,
            authorized: false,
            user_display: None,
            needs_password,
            password_hint,
        });
    }
    let settings = manager.settings().await;
    let (client, session, _) = ensure_connected(&mut guard, &data_dir, &settings).await?;
    if !session.has_auth_key() {
        return Ok(MtprotoStatus {
            configured: true,
            config_source,
            authorized: false,
            user_display: None,
            needs_password,
            password_hint,
        });
    }
    let authorized = tokio::time::timeout(std::time::Duration::from_secs(10), client.is_authorized())
        .await
        .map_err(|_| "连接 Telegram 服务器超时，请检查网络或代理设置".to_owned())?
        .map_err(redact_invocation_error)?;
    let user_display = if authorized {
        tokio::time::timeout(
            std::time::Duration::from_secs(10),
            auth::fetch_self_display(&client),
        )
        .await
        .ok()
        .flatten()
    } else {
        None
    };
    Ok(MtprotoStatus {
        configured: true,
        config_source,
        authorized,
        user_display,
        needs_password,
        password_hint,
    })
}

pub(crate) async fn configure(
    manager: &SharedManager,
    api_id: i32,
    api_hash: &str,
) -> Result<MtprotoStatus, String> {
    let cfg = session_store::validate_api_config(api_id, api_hash)?;
    let data_dir = manager.store.data_dir().to_path_buf();
    session_store::save_api_config(&data_dir, &cfg)?;
    let mut guard = SERVICE.lock().await;
    if let Some(old) = guard.conn.take() {
        old.client.disconnect();
        old.runner.abort();
    }
    guard.pending = PendingAuth::default();
    drop(guard);
    status(manager).await
}

pub(crate) async fn qr_start_or_poll(manager: &SharedManager) -> Result<QrLoginState, String> {
    let data_dir = manager.store.data_dir().to_path_buf();
    let settings = manager.settings().await;
    let mut guard = SERVICE.lock().await;
    let (client, session, cfg) = ensure_connected(&mut guard, &data_dir, &settings).await?;
    tokio::time::timeout(
        std::time::Duration::from_secs(20),
        auth::export_qr_token(&client, &session, &cfg, &mut guard.pending),
    )
    .await
    .map_err(|_| "获取 Telegram 二维码登录令牌超时，请检查网络或代理设置".to_owned())?
}

pub(crate) async fn send_code(manager: &SharedManager, phone: &str) -> Result<(), String> {
    let data_dir = manager.store.data_dir().to_path_buf();
    let settings = manager.settings().await;
    let mut guard = SERVICE.lock().await;
    let (client, session, cfg) = ensure_connected(&mut guard, &data_dir, &settings).await?;
    tokio::time::timeout(
        std::time::Duration::from_secs(20),
        auth::request_phone_code(&client, &session, &cfg, phone, &mut guard.pending),
    )
    .await
    .map_err(|_| "发送 Telegram 验证码超时，请检查网络或代理设置".to_owned())?
}

pub(crate) async fn sign_in(manager: &SharedManager, code: &str) -> Result<QrLoginState, String> {
    let data_dir = manager.store.data_dir().to_path_buf();
    let settings = manager.settings().await;
    let mut guard = SERVICE.lock().await;
    let (client, session, _) = ensure_connected(&mut guard, &data_dir, &settings).await?;
    tokio::time::timeout(
        std::time::Duration::from_secs(20),
        auth::submit_login_code(&client, &session, code, &mut guard.pending),
    )
    .await
    .map_err(|_| "Telegram 验证码登录超时，请重试".to_owned())?
}

pub(crate) async fn submit_password(
    manager: &SharedManager,
    password: &str,
) -> Result<QrLoginState, String> {
    let data_dir = manager.store.data_dir().to_path_buf();
    let settings = manager.settings().await;
    let mut guard = SERVICE.lock().await;
    let (client, session, _) = ensure_connected(&mut guard, &data_dir, &settings).await?;
    tokio::time::timeout(
        std::time::Duration::from_secs(20),
        auth::submit_2fa_password(&client, &session, password, &mut guard.pending),
    )
    .await
    .map_err(|_| "Telegram 两步验证超时，请重试".to_owned())?
}

#[cfg(not(target_os = "android"))]
pub(crate) fn detect_tdata() -> tdata::TdataDetection {
    tdata::detect_default_tdata()
}

#[cfg(not(target_os = "android"))]
pub(crate) async fn import_tdata(
    manager: &SharedManager,
    custom_dir: Option<&str>,
    passcode: &str,
) -> Result<MtprotoStatus, String> {
    let data_dir = manager.store.data_dir().to_path_buf();
    let cfg = session_store::load_api_config(&data_dir)?.ok_or_else(|| {
        "请先填写 Telegram API ID 与 API Hash（可在 my.telegram.org 免费申请），再导入本机 Telegram Desktop 会话".to_owned()
    })?;
    let imported = tdata::read_tdata_session(custom_dir, passcode)?;

    // Reset any prior live connection before installing imported DC auth keys.
    {
        let mut guard = SERVICE.lock().await;
        if let Some(old) = guard.conn.take() {
            old.client.disconnect();
            old.runner.abort();
        }
        guard.pending = PendingAuth::default();
        guard.reviews.clear();
        guard.review_order.clear();
    }

    let session = EncryptedSession::load_or_create(&data_dir)?;
    session.import_dc_keys(imported.home_dc, &imported.dc_keys)?;

    // Verify the imported session actually connects and is authorized; roll back cleanly if not.
    let settings = manager.settings().await;
    let verified = {
        let mut guard = SERVICE.lock().await;
        let (client, _, _) = ensure_connected(&mut guard, &data_dir, &settings).await?;
        drop(guard);
        let _ = cfg;
        tokio::time::timeout(std::time::Duration::from_secs(12), client.is_authorized())
            .await
            .map_err(|_| "导入后连接 Telegram 服务器超时，请检查网络或代理设置".to_owned())?
            .map_err(redact_invocation_error)?
    };
    if !verified {
        let _ = logout(manager, false).await;
        return Err("导入的 Telegram Desktop 会话已失效或被注销，请先确认 Telegram Desktop 处于已登录状态".into());
    }
    status(manager).await
}

pub(crate) async fn logout(manager: &SharedManager, clear_config: bool) -> Result<(), String> {
    let data_dir = manager.store.data_dir().to_path_buf();
    let mut guard = SERVICE.lock().await;
    let conn = guard.conn.take();
    guard.pending = PendingAuth::default();
    guard.reviews.clear();
    guard.review_order.clear();
    drop(guard);
    // 先保持网络循环存活完成远端 auth.logOut 注销，再中止 runner 避免服务端会话残留
    let client = conn.as_ref().map(|c| c.client.clone());
    let outcome = tokio::time::timeout(
        std::time::Duration::from_secs(6),
        auth::logout_and_wipe(client, &data_dir, clear_config),
    )
    .await;
    if let Some(c) = conn {
        c.client.disconnect();
        c.runner.abort();
    }
    match outcome {
        Ok(res) => res,
        Err(_) => auth::logout_and_wipe(None, &data_dir, clear_config).await,
    }
}

pub(crate) async fn inspect_url(
    manager: &SharedManager,
    url: &str,
) -> Result<MtprotoInspectResult, String> {
    let data_dir = manager.store.data_dir().to_path_buf();
    let settings = manager.settings().await;
    let (client, session) = {
        let mut guard = SERVICE.lock().await;
        let (c, s, _) = ensure_connected(&mut guard, &data_dir, &settings).await?;
        (c, s)
    };
    let authorized = tokio::time::timeout(std::time::Duration::from_secs(10), client.is_authorized())
        .await
        .map_err(|_| "连接 Telegram 服务器超时，请检查网络或代理".to_owned())?
        .map_err(redact_invocation_error)?;
    if !authorized {
        return Err("请先登录 Telegram MTProto 账号后再解析私有群组或大文件".into());
    }
    let (canonical, title, items) = inspect::inspect_message(&client, &session, url).await?;
    let views: Vec<MtprotoAttachmentView> = items
        .iter()
        .map(|item| MtprotoAttachmentView {
            id: item.id,
            message_id: item.message_id,
            kind: item.kind,
            filename: item.filename.clone(),
            mime: item.mime.clone(),
            bytes: item.bytes,
            date: item.date.clone(),
        })
        .collect();
    let key = Uuid::new_v4().to_string();
    {
        let mut guard = SERVICE.lock().await;
        while guard.review_order.len() >= MAX_REVIEWS {
            if let Some(oldest) = guard.review_order.first().cloned() {
                guard.review_order.remove(0);
                guard.reviews.remove(&oldest);
            }
        }
        guard.review_order.push(key.clone());
        guard.reviews.insert(key.clone(), items);
    }
    Ok(MtprotoInspectResult {
        key,
        url: canonical,
        title,
        attachments: views,
    })
}

pub(crate) async fn list_dialogs(
    manager: &SharedManager,
) -> Result<Vec<batch::MtprotoDialogView>, String> {
    let data_dir = manager.store.data_dir().to_path_buf();
    let settings = manager.settings().await;
    let client = {
        let mut guard = SERVICE.lock().await;
        let (c, _, _) = ensure_connected(&mut guard, &data_dir, &settings).await?;
        c
    };
    let authorized = tokio::time::timeout(std::time::Duration::from_secs(10), client.is_authorized())
        .await
        .map_err(|_| "连接 Telegram 服务器超时，请检查网络或代理".to_owned())?
        .map_err(redact_invocation_error)?;
    if !authorized {
        return Err("请先登录 Telegram MTProto 账号后再读取群组列表".into());
    }
    tokio::time::timeout(
        std::time::Duration::from_secs(25),
        batch::list_dialogs(&client),
    )
    .await
    .map_err(|_| "读取 Telegram 群组/频道列表超时，请检查网络或代理".to_owned())?
}

pub(crate) async fn scan_chat(
    manager: &SharedManager,
    req: batch::MtprotoChatScanRequest,
) -> Result<batch::MtprotoChatScanResult, String> {
    let data_dir = manager.store.data_dir().to_path_buf();
    let settings = manager.settings().await;
    let (client, session, append_base) = {
        let mut guard = SERVICE.lock().await;
        let (c, s, _) = ensure_connected(&mut guard, &data_dir, &settings).await?;
        let base = req
            .append_key
            .as_deref()
            .and_then(|k| guard.reviews.get(k).map(|v| (k.to_owned(), v.len())));
        (c, s, base)
    };
    let authorized = tokio::time::timeout(std::time::Duration::from_secs(10), client.is_authorized())
        .await
        .map_err(|_| "连接 Telegram 服务器超时，请检查网络或代理".to_owned())?
        .map_err(redact_invocation_error)?;
    if !authorized {
        return Err("请先登录 Telegram MTProto 账号后再批量扫描群组或频道".into());
    }
    if let Some((_, existing_len)) = &append_base {
        if *existing_len >= batch::MAX_BATCH_CACHE_ITEMS {
            return Err(format!(
                "单次群组扫描最多暂存 {} 个附件，请先下载已选文件或缩小日期范围",
                batch::MAX_BATCH_CACHE_ITEMS
            ));
        }
    }
    let starting_id = append_base.as_ref().map_or(0, |(_, len)| *len);
    let result = tokio::time::timeout(
        std::time::Duration::from_secs(45),
        batch::scan_chat_history(&client, &session, &req, starting_id),
    )
    .await
    .map_err(|_| "扫描 Telegram 群组历史超时，请缩小日期范围或稍后重试".to_owned())??;

    let views: Vec<MtprotoAttachmentView> = result
        .items
        .iter()
        .map(|item| MtprotoAttachmentView {
            id: item.id,
            message_id: item.message_id,
            kind: item.kind,
            filename: item.filename.clone(),
            mime: item.mime.clone(),
            bytes: item.bytes,
            date: item.date.clone(),
        })
        .collect();

    let key = {
        let mut guard = SERVICE.lock().await;
        if let Some((existing_key, _)) = append_base {
            if let Some(pool) = guard.reviews.get_mut(&existing_key) {
                let remaining_cap = batch::MAX_BATCH_CACHE_ITEMS.saturating_sub(pool.len());
                pool.extend(result.items.into_iter().take(remaining_cap));
                existing_key
            } else {
                let new_key = Uuid::new_v4().to_string();
                guard.review_order.push(new_key.clone());
                guard.reviews.insert(new_key.clone(), result.items);
                new_key
            }
        } else {
            let new_key = Uuid::new_v4().to_string();
            while guard.review_order.len() >= MAX_REVIEWS {
                if let Some(oldest) = guard.review_order.first().cloned() {
                    guard.review_order.remove(0);
                    guard.reviews.remove(&oldest);
                }
            }
            guard.review_order.push(new_key.clone());
            guard.reviews.insert(new_key.clone(), result.items);
            new_key
        }
    };

    Ok(batch::MtprotoChatScanResult {
        key,
        target: result.canonical_target,
        title: result.title,
        attachments: views,
        next_before_id: result.next_before_id,
        scanned_messages: result.scanned_messages,
        skipped_protected: result.skipped_protected,
        has_more: result.has_more,
    })
}

pub(crate) async fn download_selected(
    manager: &SharedManager,
    key: &str,
    ids: &[usize],
    custom_filename: Option<String>,
    connections: Option<usize>,
    per_task_speed_limit: Option<u64>,
) -> Result<Vec<DownloadTask>, String> {
    if ids.is_empty() {
        return Err("请选择至少一个要下载的 Telegram 附件".into());
    }
    if ids.len() > 1 && custom_filename.as_deref().is_some_and(|s| !s.trim().is_empty()) {
        return Err("批量下载时请清空自定义文件名".into());
    }
    let data_dir = manager.store.data_dir().to_path_buf();
    let settings = manager.settings().await;
    let selected_items = {
        let mut guard = SERVICE.lock().await;
        ensure_connected(&mut guard, &data_dir, &settings).await?;
        let pool = guard
            .reviews
            .get(key)
            .ok_or_else(|| "Telegram 解析结果已过期，请重新解析消息".to_owned())?;
        let mut chosen = Vec::with_capacity(ids.len());
        for &id in ids {
            let item = pool
                .iter()
                .find(|entry| entry.id == id)
                .ok_or_else(|| "所选 Telegram 附件编号无效，请重新解析".to_owned())?;
            chosen.push(item.clone());
        }
        chosen
    };
    let mut created = Vec::with_capacity(selected_items.len());
    for item in selected_items {
        let task = download::queue_download_task(
            manager,
            item,
            custom_filename.as_deref(),
            connections,
            per_task_speed_limit,
        )
        .await?;
        created.push(task);
    }
    Ok(created)
}

/// Maps raw MTProto / transport errors to actionable, secret-free Chinese messages.
pub(crate) fn redact_invocation_error(err: InvocationError) -> String {
    match err {
        InvocationError::Rpc(rpc) => match rpc.name.as_str() {
            "FLOOD_WAIT" => format!(
                "Telegram 请求过于频繁，请等待 {} 秒后重试",
                rpc.value.unwrap_or(30)
            ),
            "CHANNEL_PRIVATE" | "CHAT_ADMIN_REQUIRED" | "CHANNEL_INVALID" => {
                "当前账号无权访问该频道或群组，请先在 Telegram 加入后再试".into()
            }
            "USERNAME_NOT_OCCUPIED" | "USERNAME_INVALID" => "未找到该 Telegram 用户名或频道".into(),
            "MSG_ID_INVALID" => "该 Telegram 消息不存在或已被删除".into(),
            "API_ID_INVALID" | "API_ID_PUBLISHED_FLOOD" => {
                "Telegram API ID / API Hash 无效，请检查 my.telegram.org 配置".into()
            }
            "PHONE_NUMBER_INVALID" => "手机号格式无效，请包含国际区号（如 +86）".into(),
            "PHONE_NUMBER_BANNED" => "该 Telegram 账号已被官方限制".into(),
            "AUTH_KEY_UNREGISTERED" | "SESSION_REVOKED" | "USER_DEACTIVATED" => {
                "Telegram 登录会话已失效，请重新登录".into()
            }
            other => format!("Telegram 接口返回错误（{}）", sanitize_rpc_code(other)),
        },
        InvocationError::Io(_) => "无法连接 Telegram 服务器，请检查网络或代理设置".into(),
        InvocationError::Deserialize(_) => "解析 Telegram 协议响应失败，请重试".into(),
        InvocationError::Dropped(_) => "Telegram 连接已断开，请重试".into(),
        InvocationError::InvalidDc => "Telegram 数据中心路由无效，请重新登录".into(),
        InvocationError::Session(_) => "读写 Telegram 加密会话失败".into(),
        InvocationError::Transport(_) | InvocationError::Authentication(_) => {
            "Telegram 加密传输握手失败，请检查网络或代理设置".into()
        }
    }
}

pub(crate) fn sanitize_rpc_code(name: &str) -> String {
    name.chars()
        .filter(|c| c.is_ascii_alphanumeric() || *c == '_')
        .take(48)
        .collect()
}
