//! Ephemeral, user-triggered Local-First LAN link drop server (Maobu LAN Drop v1).
//! Never touches 127.0.0.1:17433 and never runs persistently.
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
use tauri::{AppHandle, Emitter};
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

struct SharedState {
    key: [u8; 32],
    device: String,
    expires_at: u64,
    app: Option<AppHandle>,
    links: Mutex<Vec<String>>,
    nonces: Mutex<HashSet<String>>,
    requests: Mutex<VecDeque<u64>>,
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

fn err_json(code: StatusCode, msg: &str) -> axum::response::Response {
    (code, Json(serde_json::json!({ "error": msg }))).into_response()
}

async fn handle_get(State(state): State<Arc<SharedState>>, headers: HeaderMap) -> impl IntoResponse {
    if let Err((code, msg)) = verify_request(&state, "GET", &headers, &[]) {
        return err_json(code, msg);
    }
    let links = state.links.lock().map(|g| g.clone()).unwrap_or_default();
    (StatusCode::OK, Json(serde_json::json!({
        "device": state.device, "links": links, "expires_at": state.expires_at,
    }))).into_response()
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
    (StatusCode::OK, Json(serde_json::json!({ "accepted": accepted, "device": state.device }))).into_response()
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
        assert_eq!(post_res.json::<serde_json::Value>().await.unwrap()["accepted"], 1);
        let _ = tx.send(());
    }
}
