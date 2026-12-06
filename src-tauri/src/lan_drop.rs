//! Ephemeral, user-triggered Local-First LAN link drop server (Maobu LAN Drop v1).
//! Never touches 127.0.0.1:17433 and never runs persistently.
use aes_gcm::{
    aead::{Aead, Payload},
    Aes256Gcm, Nonce,
};
use axum::{
    body::Bytes, extract::{DefaultBodyLimit, State}, http::{HeaderMap, StatusCode},
    response::IntoResponse, routing::get, Json, Router,
};
use base64::{engine::general_purpose::URL_SAFE_NO_PAD, Engine};
use hmac::{Hmac, Mac};
use rand::RngCore;
use serde::{Deserialize, Serialize};
use sha2::{Digest, Sha256};
use std::{
    collections::{HashSet, VecDeque},
    net::{IpAddr, Ipv4Addr, SocketAddr, ToSocketAddrs, UdpSocket},
    sync::{Arc, Mutex},
    time::{Duration, SystemTime, UNIX_EPOCH},
};
use tauri::{AppHandle, Emitter, Manager};
use tokio::sync::oneshot;

const SESSION_TTL_SECS: u64 = 300;
const CLOCK_SKEW_SECS: u64 = 60;
const RATE_WINDOW_SECS: u64 = 60;
const MAX_REQUESTS_PER_WINDOW: usize = 20;
const MAX_NONCES: usize = 256;
const MAX_LINKS: usize = 30;
const MAX_LINK_LEN: usize = 4096;
const MAX_BODY_BYTES: usize = 64 * 1024;
const FORBIDDEN_BRIDGE_PORT: u16 = 17433;
const DROP_PATH: &str = "/v1/drop";
const EVENT_RECEIVED: &str = "lan-drop-received";
const SITE_CREDS_SUBKEY_SUFFIX: &[u8] = b":maobu-lan-site-creds-v1";
const SITE_CREDS_AAD: &[u8] = b"maobu-lan-site-creds-v1";
const SITE_CREDS_VERSION: &str = "v1";
const SITE_CREDS_NONCE_LEN: usize = 12;

type HmacSha256 = Hmac<Sha256>;
static ACTIVE: Mutex<Option<ActiveSession>> = Mutex::new(None);

#[derive(Clone, Serialize)]
pub(crate) struct LanDropSession {
    pub addr: String,
    pub key: String,
    pub uri: String,
    pub device: String,
    pub expires_at: u64,
    pub links: Vec<String>,
}

#[derive(Clone, Serialize)]
struct ReceivedPayload {
    links: Vec<String>,
    device: String,
    received_at: u64,
}

#[derive(Deserialize)]
struct PostBody {
    links: Vec<String>,
    #[serde(default)]
    device: Option<String>,
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
pub(crate) struct SyncedSiteCredential {
    pub domain: String,
    pub cookie: String,
    #[serde(default)]
    pub updated_at: String,
}

#[derive(Serialize)]
struct GetDropResponse {
    device: String,
    links: Vec<String>,
    expires_at: u64,
    #[serde(skip_serializing_if = "Option::is_none")]
    encrypted_credentials: Option<String>,
}

#[derive(Serialize)]
struct PostDropResponse {
    accepted: usize,
    device: String,
    #[serde(skip_serializing_if = "Option::is_none")]
    encrypted_credentials: Option<String>,
}

struct SharedState {
    key: [u8; 32],
    device: String,
    expires_at: u64,
    app: Option<AppHandle>,
    links: Mutex<Vec<String>>,
    nonces: Mutex<HashSet<String>>,
    requests: Mutex<VecDeque<u64>>,
    #[cfg(test)]
    test_credentials: Option<Vec<SyncedSiteCredential>>,
}

struct ActiveSession {
    id: String,
    shared: Arc<SharedState>,
    shutdown: Option<oneshot::Sender<()>>,
}

fn now_secs() -> u64 {
    SystemTime::now().duration_since(UNIX_EPOCH).map(|d| d.as_secs()).unwrap_or(0)
}

pub(crate) fn is_allowed_bind_ip(ip: Ipv4Addr) -> bool {
    ip.is_private() || ip == Ipv4Addr::LOCALHOST
}

fn device_name() -> String {
    std::env::var("COMPUTERNAME")
        .or_else(|_| std::env::var("HOSTNAME"))
        .ok()
        .map(|s| s.trim().to_owned())
        .filter(|s| !s.is_empty() && s.len() <= 64)
        .unwrap_or_else(|| "猫步桌面端".into())
}

pub(crate) fn list_interfaces() -> Vec<String> {
    let mut found = Vec::new();
    let mut push = |ip: Ipv4Addr| {
        if ip.is_private() {
            let text = ip.to_string();
            if !found.contains(&text) {
                found.push(text);
            }
        }
    };
    for probe in ["192.168.1.1:80", "10.0.0.1:80", "172.16.0.1:80", "8.8.8.8:80"] {
        if let Ok(sock) = UdpSocket::bind("0.0.0.0:0") {
            if sock.connect(probe).is_ok() {
                if let Ok(SocketAddr::V4(local)) = sock.local_addr() {
                    push(*local.ip());
                }
            }
        }
    }
    if let Ok(host) = std::env::var("COMPUTERNAME").or_else(|_| std::env::var("HOSTNAME")) {
        if let Ok(addrs) = (host.as_str(), 0u16).to_socket_addrs() {
            for addr in addrs {
                if let IpAddr::V4(v4) = addr.ip() {
                    push(v4);
                }
            }
        }
    }
    if found.is_empty() {
        found.push(Ipv4Addr::LOCALHOST.to_string());
    }
    found
}

fn link_extraction_regex() -> &'static regex::Regex {
    static RE: std::sync::OnceLock<regex::Regex> = std::sync::OnceLock::new();
    RE.get_or_init(|| {
        regex::Regex::new(r#"(?i)(?:https?://|magnet:\?|tg://)[^\s<>"'，。；、【】《》！？（）“”‘’]+"#)
            .expect("LAN drop link extraction regex is statically validated")
    })
}

fn trim_unmatched_closing(mut raw: &str, open: char, close: char) -> &str {
    while raw.ends_with(close) {
        let opens = raw.chars().filter(|&c| c == open).count();
        let closes = raw.chars().filter(|&c| c == close).count();
        if closes > opens {
            raw = &raw[..raw.len() - close.len_utf8()];
        } else {
            break;
        }
    }
    raw
}

fn clean_extracted_link(raw: &str) -> Option<String> {
    let mut candidate = raw.trim().trim_end_matches([
        '，', '。', '；', '、', '！', '？', '）', '】', '》', '”', '’', '：',
    ]);
    let lower = candidate.to_ascii_lowercase();
    if lower.starts_with("magnet:?") {
        candidate = candidate.trim_end_matches([',', ';', '!', '?']);
    } else {
        loop {
            let next = candidate.trim_end_matches(['.', ',', ';', '!', '?']);
            let next = trim_unmatched_closing(next, '(', ')');
            let next = trim_unmatched_closing(next, '[', ']');
            if next.len() == candidate.len() {
                break;
            }
            candidate = next;
        }
    }
    if candidate.is_empty()
        || candidate.len() > MAX_LINK_LEN
        || candidate.bytes().any(|b| b < 0x20 || b == 0x7f)
    {
        return None;
    }
    let lower = candidate.to_ascii_lowercase();
    let valid = if lower.starts_with("https://") || lower.starts_with("http://") {
        url::Url::parse(candidate)
            .ok()
            .and_then(|u| u.host_str().map(|h| !h.is_empty()))
            .unwrap_or(false)
    } else if lower.starts_with("magnet:?") {
        candidate.len() > "magnet:?".len()
    } else if lower.starts_with("tg://") {
        candidate.len() > "tg://".len()
    } else {
        false
    };
    valid.then(|| candidate.to_owned())
}

fn is_blocked_item_scheme(trimmed: &str) -> bool {
    let lower = trimmed.to_ascii_lowercase();
    ["javascript:", "data:", "file:", "vbscript:"]
        .iter()
        .any(|scheme| lower.starts_with(scheme))
}

pub(crate) fn sanitize_links(raw: &[String]) -> Vec<String> {
    let mut out = Vec::new();
    let mut seen = HashSet::new();
    let regex = link_extraction_regex();
    for item in raw {
        let trimmed = item.trim();
        if trimmed.is_empty()
            || trimmed.len() > MAX_BODY_BYTES
            || trimmed.bytes().any(|b| b < 0x20 || b == 0x7f)
            || is_blocked_item_scheme(trimmed)
        {
            continue;
        }
        for matched in regex.find_iter(trimmed) {
            if let Some(clean) = clean_extracted_link(matched.as_str()) {
                if seen.insert(clean.clone()) {
                    out.push(clean);
                    if out.len() >= MAX_LINKS {
                        return out;
                    }
                }
            }
        }
    }
    out
}

pub(crate) fn sign_request(
    key: &[u8; 32],
    method: &str,
    path: &str,
    ts: u64,
    nonce: &str,
    body: &[u8],
) -> Result<String, &'static str> {
    let body_hash = hex::encode(Sha256::digest(body));
    let payload = format!("{method}\n{path}\n{ts}\n{nonce}\n{body_hash}");
    let mut mac = HmacSha256::new_from_slice(key).map_err(|_| "签名密钥无效")?;
    mac.update(payload.as_bytes());
    Ok(hex::encode(mac.finalize().into_bytes()))
}

fn verify_request(
    state: &SharedState,
    method: &str,
    headers: &HeaderMap,
    body: &[u8],
) -> Result<(), (StatusCode, &'static str)> {
    let now = now_secs();
    if now > state.expires_at {
        return Err((StatusCode::GONE, "临时投递会话已过期，请在电脑端重新开启"));
    }
    {
        let mut reqs = state.requests.lock().map_err(|_| (StatusCode::INTERNAL_SERVER_ERROR, "会话状态异常"))?;
        while reqs.front().is_some_and(|t| now.saturating_sub(*t) >= RATE_WINDOW_SECS) {
            reqs.pop_front();
        }
        if reqs.len() >= MAX_REQUESTS_PER_WINDOW {
            return Err((StatusCode::TOO_MANY_REQUESTS, "请求过于频繁，请稍后再试"));
        }
        reqs.push_back(now);
    }
    let hdr = |name: &str| {
        headers.get(name).and_then(|v| v.to_str().ok()).map(str::trim).filter(|v| !v.is_empty())
    };
    let ts_raw = hdr("x-maobu-drop-ts").ok_or((StatusCode::UNAUTHORIZED, "缺少时间戳"))?;
    let ts: u64 = ts_raw.parse().map_err(|_| (StatusCode::UNAUTHORIZED, "时间戳格式无效"))?;
    if now.abs_diff(ts) > CLOCK_SKEW_SECS {
        return Err((StatusCode::UNAUTHORIZED, "设备时间偏差过大（需在 60 秒内）"));
    }
    let nonce = hdr("x-maobu-drop-nonce").ok_or((StatusCode::UNAUTHORIZED, "缺少防重放标识"))?;
    if !(16..=64).contains(&nonce.len())
        || !nonce.bytes().all(|b| b.is_ascii_alphanumeric() || matches!(b, b'-' | b'_'))
    {
        return Err((StatusCode::UNAUTHORIZED, "防重放标识格式无效"));
    }
    let sig_hex = hdr("x-maobu-drop-sig").ok_or((StatusCode::UNAUTHORIZED, "缺少请求签名"))?;
    if sig_hex.len() != 64 {
        return Err((StatusCode::UNAUTHORIZED, "请求签名格式无效"));
    }
    let sig_bytes = hex::decode(sig_hex).map_err(|_| (StatusCode::UNAUTHORIZED, "请求签名格式无效"))?;
    let body_hash = hex::encode(Sha256::digest(body));
    let payload = format!("{method}\n{DROP_PATH}\n{ts_raw}\n{nonce}\n{body_hash}");
    let mut mac = HmacSha256::new_from_slice(&state.key)
        .map_err(|_| (StatusCode::INTERNAL_SERVER_ERROR, "签名校验失败"))?;
    mac.update(payload.as_bytes());
    mac.verify_slice(&sig_bytes).map_err(|_| (StatusCode::UNAUTHORIZED, "口令签名验证失败，请重新扫码"))?;
    let mut nonces = state.nonces.lock().map_err(|_| (StatusCode::INTERNAL_SERVER_ERROR, "会话状态异常"))?;
    if nonces.len() >= MAX_NONCES || !nonces.insert(nonce.to_owned()) {
        return Err((StatusCode::UNAUTHORIZED, "重复请求已拦截，请重试"));
    }
    Ok(())
}

fn derive_site_creds_subkey(key: &[u8; 32]) -> [u8; 32] {
    let mut hasher = Sha256::new();
    hasher.update(key);
    hasher.update(SITE_CREDS_SUBKEY_SUFFIX);
    hasher.finalize().into()
}

fn has_control_chars(value: &str) -> bool {
    value.bytes().any(|b| matches!(b, b'\r' | b'\n' | 0))
}

pub(crate) fn encrypt_site_credentials(
    key: &[u8; 32],
    creds: &[SyncedSiteCredential],
) -> Result<Option<String>, String> {
    let filtered: Vec<SyncedSiteCredential> = creds
        .iter()
        .filter_map(|item| {
            let domain = item.domain.trim();
            let raw_cookie = item.cookie.trim();
            // Netscape 多行 Cookie Jar（如夸克手动同步的 cookies.txt）转成单行 Cookie 头，避免因换行被过滤丢弃
            let converted_cookie = if crate::media_cookies::is_netscape_format(raw_cookie) {
                crate::media_cookies::netscape_to_cookie_header(raw_cookie)
            } else {
                raw_cookie.to_owned()
            };
            let cookie = converted_cookie.trim();
            if domain.is_empty()
                || cookie.is_empty()
                || has_control_chars(domain)
                || has_control_chars(cookie)
            {
                return None;
            }
            Some(SyncedSiteCredential {
                domain: domain.to_owned(),
                cookie: cookie.to_owned(),
                updated_at: item.updated_at.trim().to_owned(),
            })
        })
        .collect();
    if filtered.is_empty() {
        return Ok(None);
    }
    let subkey = derive_site_creds_subkey(key);
    let plaintext = serde_json::to_vec(&filtered).map_err(|_| "站点凭证序列化失败".to_owned())?;
    let mut nonce_bytes = [0u8; SITE_CREDS_NONCE_LEN];
    rand::rng().fill_bytes(&mut nonce_bytes);
    let cipher = <Aes256Gcm as aes_gcm::KeyInit>::new_from_slice(&subkey)
        .map_err(|_| "站点凭证密钥派生失败".to_owned())?;
    let ciphertext = cipher
        .encrypt(
            Nonce::from_slice(&nonce_bytes),
            Payload { msg: &plaintext, aad: SITE_CREDS_AAD },
        )
        .map_err(|_| "站点凭证加密失败".to_owned())?;
    Ok(Some(format!(
        "{SITE_CREDS_VERSION}.{}.{}",
        URL_SAFE_NO_PAD.encode(nonce_bytes),
        URL_SAFE_NO_PAD.encode(ciphertext)
    )))
}

#[cfg(test)]
pub(crate) fn decrypt_site_credentials(
    key: &[u8; 32],
    token: &str,
) -> Result<Vec<SyncedSiteCredential>, String> {
    let mut parts = token.split('.');
    let version = parts.next().ok_or_else(|| "加密凭证格式无效".to_owned())?;
    let nonce_b64 = parts.next().ok_or_else(|| "加密凭证格式无效".to_owned())?;
    let ct_b64 = parts.next().ok_or_else(|| "加密凭证格式无效".to_owned())?;
    if version != SITE_CREDS_VERSION || parts.next().is_some() {
        return Err("不支持的加密凭证版本或格式".to_owned());
    }
    let nonce_bytes = URL_SAFE_NO_PAD
        .decode(nonce_b64)
        .map_err(|_| "加密凭证随机数解码失败".to_owned())?;
    if nonce_bytes.len() != SITE_CREDS_NONCE_LEN {
        return Err("加密凭证随机数长度无效".to_owned());
    }
    let ciphertext = URL_SAFE_NO_PAD
        .decode(ct_b64)
        .map_err(|_| "加密凭证密文解码失败".to_owned())?;
    if ciphertext.is_empty() {
        return Err("加密凭证密文为空".to_owned());
    }
    let subkey = derive_site_creds_subkey(key);
    let cipher = <Aes256Gcm as aes_gcm::KeyInit>::new_from_slice(&subkey)
        .map_err(|_| "站点凭证密钥派生失败".to_owned())?;
    let plaintext = cipher
        .decrypt(
            Nonce::from_slice(&nonce_bytes),
            Payload { msg: &ciphertext, aad: SITE_CREDS_AAD },
        )
        .map_err(|_| "站点凭证解密失败".to_owned())?;
    serde_json::from_slice(&plaintext).map_err(|_| "站点凭证解析失败".to_owned())
}

async fn collect_site_credentials(state: &SharedState) -> Vec<SyncedSiteCredential> {
    #[cfg(test)]
    if let Some(override_creds) = &state.test_credentials {
        return override_creds.clone();
    }
    let Some(app) = state.app.as_ref() else {
        return Vec::new();
    };
    let Some(manager) = app.try_state::<crate::manager::SharedManager>() else {
        return Vec::new();
    };
    let Ok(saved) = manager.store.media_credential_list().await else {
        return Vec::new();
    };
    saved
        .into_iter()
        .map(|item| SyncedSiteCredential {
            domain: item.domain,
            cookie: item.cookie,
            updated_at: item.updated_at,
        })
        .collect()
}

async fn load_encrypted_credentials(state: &SharedState) -> Option<String> {
    let creds = collect_site_credentials(state).await;
    encrypt_site_credentials(&state.key, &creds).ok().flatten()
}

fn err_json(code: StatusCode, msg: &str) -> axum::response::Response {
    (code, Json(serde_json::json!({ "error": msg }))).into_response()
}

async fn handle_get(State(state): State<Arc<SharedState>>, headers: HeaderMap) -> impl IntoResponse {
    if let Err((code, msg)) = verify_request(&state, "GET", &headers, &[]) {
        return err_json(code, msg);
    }
    let links = state.links.lock().map(|g| g.clone()).unwrap_or_default();
    let encrypted_credentials = load_encrypted_credentials(&state).await;
    (
        StatusCode::OK,
        Json(GetDropResponse {
            device: state.device.clone(),
            links,
            expires_at: state.expires_at,
            encrypted_credentials,
        }),
    )
        .into_response()
}

async fn handle_post(
    State(state): State<Arc<SharedState>>,
    headers: HeaderMap,
    body: Bytes,
) -> impl IntoResponse {
    if let Err((code, msg)) = verify_request(&state, "POST", &headers, &body) {
        return err_json(code, msg);
    }
    let Ok(parsed) = serde_json::from_slice::<PostBody>(&body) else {
        return err_json(StatusCode::BAD_REQUEST, "请求 JSON 格式无效");
    };
    let clean = sanitize_links(&parsed.links);
    if clean.is_empty() {
        return err_json(StatusCode::BAD_REQUEST, "未包含有效的下载链接");
    }
    let from_device = parsed.device.as_deref().map(str::trim)
        .filter(|s| !s.is_empty() && s.len() <= 64).unwrap_or("手机端").to_owned();
    let accepted = clean.len();
    if let Some(app) = &state.app {
        let _ = app.emit_to("main", EVENT_RECEIVED, &ReceivedPayload {
            links: clean, device: from_device, received_at: now_secs(),
        });
    }
    let encrypted_credentials = load_encrypted_credentials(&state).await;
    (
        StatusCode::OK,
        Json(PostDropResponse {
            accepted,
            device: state.device.clone(),
            encrypted_credentials,
        }),
    )
        .into_response()
}

fn build_router(state: Arc<SharedState>) -> Router {
    Router::new()
        .route(DROP_PATH, get(handle_get).post(handle_post))
        .layer(DefaultBodyLimit::max(MAX_BODY_BYTES))
        .with_state(state)
}

async fn bind_ephemeral(ip: Ipv4Addr) -> Result<(tokio::net::TcpListener, u16), String> {
    for _ in 0..4 {
        let listener = tokio::net::TcpListener::bind(SocketAddr::from((ip, 0)))
            .await
            .map_err(|_| "无法在所选局域网网卡启动临时服务，请检查防火墙或更换网卡".to_owned())?;
        let port = listener.local_addr().map_err(|_| "无法获取临时服务端口".to_owned())?.port();
        if port != FORBIDDEN_BRIDGE_PORT && port >= 1024 {
            return Ok((listener, port));
        }
    }
    Err("无法分配可用临时端口，请重试".into())
}

pub(crate) async fn start(app: AppHandle, bind_ip: &str, links: Vec<String>) -> Result<LanDropSession, String> {
    stop();
    let ip: Ipv4Addr = bind_ip.trim().parse().map_err(|_| "请选择有效的局域网 IPv4 地址".to_owned())?;
    if !is_allowed_bind_ip(ip) {
        return Err("仅允许绑定本机局域网私有 IPv4 地址，禁止公网或通配监听".into());
    }
    let (listener, port) = bind_ephemeral(ip).await?;
    let mut key = [0u8; 32];
    rand::rng().fill_bytes(&mut key);
    let key_b64 = URL_SAFE_NO_PAD.encode(key);
    let device = device_name();
    let clean_links = sanitize_links(&links);
    let expires_at = now_secs().saturating_add(SESSION_TTL_SECS);
    let id = uuid::Uuid::new_v4().to_string();
    let shared = Arc::new(SharedState {
        key, device: device.clone(), expires_at, app: Some(app),
        links: Mutex::new(clean_links.clone()), nonces: Mutex::new(HashSet::new()),
        requests: Mutex::new(VecDeque::new()),
        #[cfg(test)]
        test_credentials: None,
    });
    let (tx, rx) = oneshot::channel::<()>();
    {
        let mut active = ACTIVE.lock().map_err(|_| "无法初始化临时服务状态")?;
        *active = Some(ActiveSession { id: id.clone(), shared: Arc::clone(&shared), shutdown: Some(tx) });
    }
    let router = build_router(shared);
    tauri::async_runtime::spawn(async move {
        let _ = axum::serve(listener, router)
            .with_graceful_shutdown(async move {
                tokio::select! { _ = rx => {}, _ = tokio::time::sleep(Duration::from_secs(SESSION_TTL_SECS)) => {} }
            })
            .await;
        if let Ok(mut active) = ACTIVE.lock() {
            if active.as_ref().is_some_and(|s| s.id == id) {
                active.take();
            }
        }
    });
    let addr = format!("{ip}:{port}");
    let uri = format!("maobu-lan://v1?addr={addr}&k={key_b64}");
    Ok(LanDropSession { addr, key: key_b64, uri, device, expires_at, links: clean_links })
}

pub(crate) fn update_links(links: Vec<String>) -> Result<Vec<String>, String> {
    let clean = sanitize_links(&links);
    let active = ACTIVE.lock().map_err(|_| "无法读取局域网投递会话")?;
    let session = active.as_ref().ok_or("局域网投递服务尚未开启")?;
    let mut guard = session.shared.links.lock().map_err(|_| "无法更新待投递链接")?;
    *guard = clean.clone();
    Ok(clean)
}

pub(crate) fn stop() {
    if let Ok(mut active) = ACTIVE.lock() {
        if let Some(mut session) = active.take() {
            if let Some(tx) = session.shutdown.take() {
                let _ = tx.send(());
            }
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn private_ip_and_link_sanitization_enforce_boundaries() {
        assert!(is_allowed_bind_ip(Ipv4Addr::new(192, 168, 1, 20)));
        assert!(is_allowed_bind_ip(Ipv4Addr::new(10, 0, 0, 5)));
        assert!(is_allowed_bind_ip(Ipv4Addr::new(172, 16, 4, 2)));
        assert!(is_allowed_bind_ip(Ipv4Addr::LOCALHOST));
        assert!(!is_allowed_bind_ip(Ipv4Addr::UNSPECIFIED));
        assert!(!is_allowed_bind_ip(Ipv4Addr::new(8, 8, 8, 8)));
        assert!(!is_allowed_bind_ip(Ipv4Addr::new(169, 254, 1, 1)));
        let cleaned = sanitize_links(&[
            " https://example.org/a.mp4 ".into(), "https://example.org/a.mp4".into(),
            "magnet:?xt=urn:btih:1234".into(), "tg://resolve?domain=TelegramTips&post=298".into(),
            "javascript:alert(1)".into(), "file:///C:/Windows/win.ini".into(), "https://bad.example/a\r\nb".into(),
        ]);
        assert_eq!(cleaned.len(), 3);
    }

    #[test]
    fn sanitize_links_extracts_urls_from_chinese_share_copy_and_enforces_limits() {
        let extracted = sanitize_links(&[
            "7.15 复制打开抖音，看看【作者的作品】 https://v.douyin.com/abc123/，打开看视频！".into(),
            "下载直链（含括号）：https://example.org/movie_(1080p).mp4）！".into(),
            "磁力资源：magnet:?xt=urn:btih:0123456789abcdef0123456789abcdef01234567。".into(),
            "电报频道：tg://resolve?domain=TelegramTips&post=298！".into(),
            "重复链接：https://v.douyin.com/abc123/；以及 http://example.org/pkg[v2].zip。".into(),
            "javascript:alert('https://evil.example/a')".into(),
            format!("超长链接：https://example.org/{}", "a".repeat(MAX_LINK_LEN + 10)),
        ]);
        assert_eq!(
            extracted,
            vec![
                "https://v.douyin.com/abc123/",
                "https://example.org/movie_(1080p).mp4",
                "magnet:?xt=urn:btih:0123456789abcdef0123456789abcdef01234567",
                "tg://resolve?domain=TelegramTips&post=298",
                "http://example.org/pkg[v2].zip",
            ]
        );
        let many: Vec<String> = (0..50)
            .map(|i| format!("分享第{i}条：https://example.org/file-{i}.zip。"))
            .collect();
        assert_eq!(sanitize_links(&many).len(), MAX_LINKS);
    }

    #[tokio::test]
    async fn hmac_auth_replay_protection_and_get_post_work_end_to_end() {
        let key = [7u8; 32];
        let state = Arc::new(SharedState {
            key, device: "TestPC".into(), expires_at: now_secs() + 120, app: None,
            links: Mutex::new(vec!["https://example.org/demo.zip".into()]),
            nonces: Mutex::new(HashSet::new()), requests: Mutex::new(VecDeque::new()),
            test_credentials: None,
        });
        let (listener, port) = bind_ephemeral(Ipv4Addr::LOCALHOST).await.unwrap();
        let (tx, rx) = oneshot::channel::<()>();
        let router = build_router(Arc::clone(&state));
        tokio::spawn(async move {
            let _ = axum::serve(listener, router).with_graceful_shutdown(async move { let _ = rx.await; }).await;
        });
        let client = reqwest::Client::new();
        let url = format!("http://127.0.0.1:{port}{DROP_PATH}");
        let ts = now_secs();
        let nonce1 = "nonce_alpha_000001";
        let sig1 = sign_request(&key, "GET", DROP_PATH, ts, nonce1, &[]).unwrap();
        let res = client.get(&url).header("X-Maobu-Drop-Ts", ts.to_string())
            .header("X-Maobu-Drop-Nonce", nonce1).header("X-Maobu-Drop-Sig", &sig1).send().await.unwrap();
        assert_eq!(res.status(), StatusCode::OK);
        let body: serde_json::Value = res.json().await.unwrap();
        assert_eq!(body["device"], "TestPC");
        assert_eq!(body["links"][0], "https://example.org/demo.zip");
        let replay = client.get(&url).header("X-Maobu-Drop-Ts", ts.to_string())
            .header("X-Maobu-Drop-Nonce", nonce1).header("X-Maobu-Drop-Sig", &sig1).send().await.unwrap();
        assert_eq!(replay.status(), StatusCode::UNAUTHORIZED);
        let post_bytes = br#"{"links":["https://t.me/TelegramTips/298"],"device":"Pixel"}"#;
        let nonce2 = "nonce_beta_0000002";
        let sig2 = sign_request(&key, "POST", DROP_PATH, ts, nonce2, post_bytes).unwrap();
        let post_res = client.post(&url).header("Content-Type", "application/json")
            .header("X-Maobu-Drop-Ts", ts.to_string()).header("X-Maobu-Drop-Nonce", nonce2)
            .header("X-Maobu-Drop-Sig", sig2).body(post_bytes.to_vec()).send().await.unwrap();
        assert_eq!(post_res.status(), StatusCode::OK);
        let post_body = post_res.json::<serde_json::Value>().await.unwrap();
        assert_eq!(post_body["accepted"], 1);
        assert!(body.get("encrypted_credentials").is_none());
        assert!(post_body.get("encrypted_credentials").is_none());
        let _ = tx.send(());
    }

    #[test]
    fn site_credentials_encrypt_decrypt_round_trip_and_aad_integrity() {
        let key = [0x42u8; 32];
        let wrong_key = [0x24u8; 32];
        let input = vec![
            SyncedSiteCredential {
                domain: " bilibili.com ".into(),
                cookie: " SESSDATA=abc123; bili_jct=xyz ".into(),
                updated_at: "2026-12-04T08:00:00Z".into(),
            },
            SyncedSiteCredential {
                domain: "   ".into(),
                cookie: "ignored=1".into(),
                updated_at: "".into(),
            },
            SyncedSiteCredential {
                domain: "douyin.com".into(),
                cookie: "  ".into(),
                updated_at: "".into(),
            },
            SyncedSiteCredential {
                domain: "x.com".into(),
                cookie: "auth_token=tok_001".into(),
                updated_at: "2026-12-04T08:01:00Z".into(),
            },
        ];

        let token = encrypt_site_credentials(&key, &input)
            .expect("encryption succeeds")
            .expect("non-empty credentials produce token");
        assert!(token.starts_with("v1."));
        assert!(!token.contains("SESSDATA"));
        assert!(!token.contains("auth_token"));

        let decoded = decrypt_site_credentials(&key, &token).expect("decryption succeeds");
        assert_eq!(
            decoded,
            vec![
                SyncedSiteCredential {
                    domain: "bilibili.com".into(),
                    cookie: "SESSDATA=abc123; bili_jct=xyz".into(),
                    updated_at: "2026-12-04T08:00:00Z".into(),
                },
                SyncedSiteCredential {
                    domain: "x.com".into(),
                    cookie: "auth_token=tok_001".into(),
                    updated_at: "2026-12-04T08:01:00Z".into(),
                },
            ]
        );

        // Wrong key must fail decryption
        assert!(decrypt_site_credentials(&wrong_key, &token).is_err());

        // Tampered ciphertext must fail authentication
        let parts: Vec<&str> = token.split('.').collect();
        assert_eq!(parts.len(), 3);
        let mut ct = URL_SAFE_NO_PAD.decode(parts[2]).unwrap();
        ct[0] ^= 0xff;
        let tampered_ct = format!("{}.{}.{}", parts[0], parts[1], URL_SAFE_NO_PAD.encode(&ct));
        assert!(decrypt_site_credentials(&key, &tampered_ct).is_err());

        // Tampered nonce must fail authentication
        let mut nonce = URL_SAFE_NO_PAD.decode(parts[1]).unwrap();
        nonce[0] ^= 0x01;
        let tampered_nonce = format!("{}.{}.{}", parts[0], URL_SAFE_NO_PAD.encode(&nonce), parts[2]);
        assert!(decrypt_site_credentials(&key, &tampered_nonce).is_err());

        // Wrong AAD must fail authentication (explicitly verify AAD binding)
        let subkey = derive_site_creds_subkey(&key);
        let cipher = <Aes256Gcm as aes_gcm::KeyInit>::new_from_slice(&subkey).unwrap();
        let orig_nonce = URL_SAFE_NO_PAD.decode(parts[1]).unwrap();
        let orig_ct = URL_SAFE_NO_PAD.decode(parts[2]).unwrap();
        assert!(
            cipher
                .decrypt(
                    Nonce::from_slice(&orig_nonce),
                    Payload { msg: &orig_ct, aad: b"wrong-aad" },
                )
                .is_err()
        );

        // Empty or blank-only list returns None
        assert_eq!(encrypt_site_credentials(&key, &[]).unwrap(), None);
        assert_eq!(
            encrypt_site_credentials(
                &key,
                &[
                    SyncedSiteCredential {
                        domain: "  ".into(),
                        cookie: "a=1".into(),
                        updated_at: "".into(),
                    },
                    SyncedSiteCredential {
                        domain: "bilibili.com".into(),
                        cookie: "".into(),
                        updated_at: "".into(),
                    },
                ],
            )
            .unwrap(),
            None
        );
    }

    #[tokio::test]
    async fn get_and_post_attach_encrypted_credentials_when_present() {
        let key = [0x19u8; 32];
        let creds = vec![SyncedSiteCredential {
            domain: "bilibili.com".into(),
            cookie: "SESSDATA=secret_demo".into(),
            updated_at: "2026-12-04T08:05:00Z".into(),
        }];
        let state = Arc::new(SharedState {
            key,
            device: "CredPC".into(),
            expires_at: now_secs() + 120,
            app: None,
            links: Mutex::new(vec!["https://example.org/video.mp4".into()]),
            nonces: Mutex::new(HashSet::new()),
            requests: Mutex::new(VecDeque::new()),
            test_credentials: Some(creds.clone()),
        });
        let (listener, port) = bind_ephemeral(Ipv4Addr::LOCALHOST).await.unwrap();
        let (tx, rx) = oneshot::channel::<()>();
        let router = build_router(Arc::clone(&state));
        tokio::spawn(async move {
            let _ = axum::serve(listener, router)
                .with_graceful_shutdown(async move {
                    let _ = rx.await;
                })
                .await;
        });

        let client = reqwest::Client::new();
        let url = format!("http://127.0.0.1:{port}{DROP_PATH}");
        let ts = now_secs();

        let nonce1 = "nonce_creds_get_01";
        let sig1 = sign_request(&key, "GET", DROP_PATH, ts, nonce1, &[]).unwrap();
        let get_res = client
            .get(&url)
            .header("X-Maobu-Drop-Ts", ts.to_string())
            .header("X-Maobu-Drop-Nonce", nonce1)
            .header("X-Maobu-Drop-Sig", sig1)
            .send()
            .await
            .unwrap();
        assert_eq!(get_res.status(), StatusCode::OK);
        let get_body: serde_json::Value = get_res.json().await.unwrap();
        let get_token = get_body["encrypted_credentials"]
            .as_str()
            .expect("GET /v1/drop should include encrypted_credentials");
        assert_eq!(decrypt_site_credentials(&key, get_token).unwrap(), creds);

        let post_bytes = br#"{"links":["https://example.org/from-phone.mp4"],"device":"Phone"}"#;
        let nonce2 = "nonce_creds_post02";
        let sig2 = sign_request(&key, "POST", DROP_PATH, ts, nonce2, post_bytes).unwrap();
        let post_res = client
            .post(&url)
            .header("Content-Type", "application/json")
            .header("X-Maobu-Drop-Ts", ts.to_string())
            .header("X-Maobu-Drop-Nonce", nonce2)
            .header("X-Maobu-Drop-Sig", sig2)
            .body(post_bytes.to_vec())
            .send()
            .await
            .unwrap();
        assert_eq!(post_res.status(), StatusCode::OK);
        let post_body: serde_json::Value = post_res.json().await.unwrap();
        let post_token = post_body["encrypted_credentials"]
            .as_str()
            .expect("POST /v1/drop should include encrypted_credentials");
        assert_eq!(decrypt_site_credentials(&key, post_token).unwrap(), creds);
        // Each response must use a fresh random nonce.
        assert_ne!(get_token, post_token);

        let _ = tx.send(());
    }
}
