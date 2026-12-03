use base64::Engine;
use futures_util::StreamExt;
use rand::RngCore;
use serde_json::{json, Value};
use sha2::{Digest, Sha256};
use std::{
    collections::HashSet,
    net::Ipv4Addr,
    str::FromStr,
    time::{Duration, SystemTime, UNIX_EPOCH},
};

const DROP_PATH: &str = "/v1/drop";
const EXTENSION_BRIDGE_PORT: u16 = 17433;
const MIN_PORT: u16 = 1024;
const MAX_LINKS: usize = 30;
const MAX_LINK_BYTES: usize = 4096;
const MAX_PUSH_BODY_BYTES: usize = 64 * 1024;
const MAX_RESPONSE_BYTES: usize = 128 * 1024;
const MAX_DEVICE_CHARS: usize = 64;
const CONNECT_TIMEOUT: Duration = Duration::from_secs(3);
const REQUEST_TIMEOUT: Duration = Duration::from_secs(8);

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct DropTarget {
    pub host: String,
    pub port: u16,
    pub addr: String,
    pub key: String,
    pub key_bytes: [u8; 32],
    pub uri: String,
}

pub async fn dispatch(command: &str, params: &Value) -> Result<Value, String> {
    match command {
        "lan_drop_parse_uri" => {
            let raw = params["uri"]
                .as_str()
                .filter(|v| !v.trim().is_empty())
                .ok_or_else(|| "请输入电脑端局域网投递二维码链接".to_owned())?;
            let t = parse_uri(raw)?;
            Ok(json!({ "addr": t.addr, "host": t.host, "port": t.port, "key": t.key, "uri": t.uri }))
        }
        "lan_drop_pull" => pull(params).await,
        "lan_drop_push" => push(params).await,
        _ => Err("不支持该局域网投递命令".to_owned()),
    }
}

pub fn parse_uri(raw: &str) -> Result<DropTarget, String> {
    let trimmed = raw.trim();
    if trimmed.is_empty() || trimmed.len() > 2048 {
        return Err("局域网投递链接无效".to_owned());
    }
    let parsed = url::Url::parse(trimmed).map_err(|_| "局域网投递链接格式不正确".to_owned())?;
    if !parsed.scheme().eq_ignore_ascii_case("maobu-lan") {
        return Err("仅支持 maobu-lan:// 协议的局域网投递链接".to_owned());
    }
    if parsed.host_str() != Some("v1") || (!parsed.path().is_empty() && parsed.path() != "/") {
        return Err("不支持的局域网投递协议版本，请更新客户端".to_owned());
    }
    let (mut addr, mut key) = (None, None);
    for (name, value) in parsed.query_pairs() {
        match name.as_ref() {
            "addr" if addr.is_none() => addr = Some(value.into_owned()),
            "k" if key.is_none() => key = Some(value.into_owned()),
            _ => {}
        }
    }
    let addr = addr.ok_or_else(|| "投递链接缺少局域网地址 addr".to_owned())?;
    let key = key.ok_or_else(|| "投递链接缺少临时口令 k".to_owned())?;
    parse_addr_and_key(&addr, &key)
}

pub fn parse_addr_and_key(addr_raw: &str, key_raw: &str) -> Result<DropTarget, String> {
    let (ip, port) = validate_lan_addr(addr_raw)?;
    let (key, key_bytes) = decode_key(key_raw)?;
    let host = ip.to_string();
    let addr = format!("{host}:{port}");
    let uri = format!("maobu-lan://v1?addr={addr}&k={key}");
    Ok(DropTarget { host, port, addr, key, key_bytes, uri })
}

pub fn validate_lan_addr(raw: &str) -> Result<(Ipv4Addr, u16), String> {
    let trimmed = raw.trim();
    if trimmed.is_empty()
        || ["://", "/", "?", "@", "["].iter().any(|bad| trimmed.contains(bad))
    {
        return Err("局域网地址格式不正确，应为 192.168.x.x:端口".to_owned());
    }
    let (host, port_str) = trimmed
        .split_once(':')
        .ok_or_else(|| "局域网地址缺少端口号".to_owned())?;
    if port_str.contains(':') {
        return Err("仅支持 IPv4:端口 格式的局域网地址".to_owned());
    }
    let ip = Ipv4Addr::from_str(host)
        .map_err(|_| "局域网地址必须为纯 IPv4 地址，不支持域名或 IPv6".to_owned())?;
    if ip.is_loopback() {
        return Err("出于安全限制，手机端禁止连接回环地址，请使用电脑局域网 IPv4".to_owned());
    }
    if !ip.is_private() {
        return Err("仅允许连接局域网私有 IPv4 地址（10.x / 172.16-31.x / 192.168.x），已拦截非局域网目标".to_owned());
    }
    let port = port_str
        .parse::<u16>()
        .map_err(|_| "端口号无效，必须为 1024 到 65535 之间的数字".to_owned())?;
    if port == EXTENSION_BRIDGE_PORT {
        return Err("端口 17433 为本地扩展桥保留端口，不可用于局域网投递".to_owned());
    }
    if port < MIN_PORT {
        return Err("端口号必须在 1024 到 65535 之间".to_owned());
    }
    Ok((ip, port))
}

pub fn decode_key(raw: &str) -> Result<(String, [u8; 32]), String> {
    let trimmed = raw.trim();
    if trimmed.len() != 43
        || !trimmed.bytes().all(|b| b.is_ascii_alphanumeric() || b == b'-' || b == b'_')
    {
        return Err("临时口令格式无效，应为 43 位局域网密钥".to_owned());
    }
    let decoded = base64::engine::general_purpose::URL_SAFE_NO_PAD
        .decode(trimmed)
        .map_err(|_| "临时口令解码失败，请重新扫码或核对输入".to_owned())?;
    let key_bytes: [u8; 32] = decoded
        .try_into()
        .map_err(|_| "临时口令长度无效，应为 256 位密钥".to_owned())?;
    Ok((trimmed.to_owned(), key_bytes))
}

pub fn is_allowed_link(link: &str) -> bool {
    if link.is_empty()
        || link.len() > MAX_LINK_BYTES
        || link.bytes().any(|b| b < 0x20 || b == 0x7f)
        || link.chars().any(char::is_whitespace)
    {
        return false;
    }
    let lower = link.to_ascii_lowercase();
    if lower.starts_with("http://") || lower.starts_with("https://") {
        return url::Url::parse(link)
            .ok()
            .and_then(|u| u.host_str().map(|h| !h.is_empty()))
            .unwrap_or(false);
    }
    if let Some(query) = lower.strip_prefix("magnet:?") {
        return query
            .split('&')
            .any(|part| part.strip_prefix("xt=").is_some_and(|v| !v.is_empty()));
    }
    if let Some(rest) = lower.strip_prefix("tg://") {
        return !rest.is_empty();
    }
    false
}

fn is_link_delimiter(c: char) -> bool {
    c.is_whitespace()
        || matches!(
            c,
            '<' | '>' | '"' | '“' | '”' | '《' | '》' | '，' | '。' | '；' | '、' | '【' | '】'
        )
}

fn trim_trailing_punctuation(raw: &str) -> &str {
    let mut slice = raw;
    while let Some(last) = slice.chars().next_back() {
        let is_punct = matches!(
            last,
            '，' | '。' | '；' | '、' | '！' | '？' | '：' | ',' | ';' | '!' | '）' | ')' | '】'
                | '》' | '」' | '』' | '”' | '’'
        );
        if !is_punct {
            break;
        }
        if last == ')' {
            let opens = slice.bytes().filter(|&b| b == b'(').count();
            let closes = slice.bytes().filter(|&b| b == b')').count();
            if opens >= closes {
                break;
            }
        }
        slice = &slice[..slice.len() - last.len_utf8()];
    }
    slice
}

fn allowed_boundary_before(text: &str, start: usize) -> bool {
    let prefix = &text[..start];
    let Some(prev) = prefix.chars().next_back() else {
        return true;
    };
    if prev.is_ascii_alphanumeric() || matches!(prev, '+' | '-' | '.') {
        return false;
    }
    if prev == ':' {
        let before_colon = &prefix[..prefix.len() - 1];
        if before_colon
            .chars()
            .next_back()
            .is_some_and(|c| c.is_ascii_alphanumeric())
        {
            return false;
        }
    }
    true
}

fn find_next_scheme(lower: &str, from: usize) -> Option<usize> {
    let tail = &lower[from..];
    ["https://", "http://", "magnet:?", "tg://"]
        .iter()
        .filter_map(|scheme| tail.find(scheme).map(|pos| from + pos))
        .min()
}

fn extract_links_from_item(item: &str) -> Result<Vec<String>, String> {
    if item.bytes().any(|b| b < 0x20 || b == 0x7f) {
        return Err("链接包含非法控制字符".to_owned());
    }
    let trimmed = item.trim();
    if trimmed.is_empty() {
        return Ok(Vec::new());
    }
    let lower = trimmed.to_ascii_lowercase();
    let mut cursor = 0;
    let mut extracted = Vec::new();
    while let Some(start) = find_next_scheme(&lower, cursor) {
        if !allowed_boundary_before(trimmed, start) {
            cursor = start + 1;
            while cursor < trimmed.len() && !trimmed.is_char_boundary(cursor) {
                cursor += 1;
            }
            continue;
        }
        let end = trimmed[start..]
            .find(is_link_delimiter)
            .map(|rel| start + rel)
            .unwrap_or(trimmed.len());
        let candidate = trim_trailing_punctuation(&trimmed[start..end]);
        if candidate.len() > MAX_LINK_BYTES {
            return Err("存在超过 4096 字节的超长链接".to_owned());
        }
        if is_allowed_link(candidate) {
            extracted.push(candidate.to_owned());
        }
        cursor = end;
    }
    if extracted.is_empty() {
        if trimmed.len() > MAX_LINK_BYTES {
            return Err("存在超过 4096 字节的超长链接".to_owned());
        }
        return Err("仅支持投递 http/https/magnet/tg 链接".to_owned());
    }
    Ok(extracted)
}

pub fn validate_links(raw: &[String]) -> Result<Vec<String>, String> {
    let (mut seen, mut out) = (HashSet::new(), Vec::new());
    for item in raw {
        if item.trim().is_empty() {
            continue;
        }
        for link in extract_links_from_item(item)? {
            if seen.insert(link.clone()) {
                out.push(link);
                if out.len() > MAX_LINKS {
                    return Err("单次最多投递 30 条链接".to_owned());
                }
            }
        }
    }
    if out.is_empty() {
        return Err("请至少提供一条有效链接".to_owned());
    }
    Ok(out)
}

pub fn sha256_hex(bytes: &[u8]) -> String {
    hex::encode(Sha256::digest(bytes))
}

pub fn hmac_sha256_hex(key: &[u8], msg: &[u8]) -> String {
    let mut block = [0u8; 64];
    if key.len() > 64 {
        block[..32].copy_from_slice(&Sha256::digest(key));
    } else {
        block[..key.len()].copy_from_slice(key);
    }
    let (mut ipad, mut opad) = ([0x36u8; 64], [0x5cu8; 64]);
    for i in 0..64 {
        ipad[i] ^= block[i];
        opad[i] ^= block[i];
    }
    let mut inner = Sha256::new();
    inner.update(ipad);
    inner.update(msg);
    let mut outer = Sha256::new();
    outer.update(opad);
    outer.update(inner.finalize());
    hex::encode(outer.finalize())
}

pub fn sign_request(
    key_bytes: &[u8; 32],
    method: &str,
    path: &str,
    ts: u64,
    nonce: &str,
    body: &[u8],
) -> String {
    let canonical = format!("{method}\n{path}\n{ts}\n{nonce}\n{}", sha256_hex(body));
    hmac_sha256_hex(key_bytes, canonical.as_bytes())
}

fn generate_nonce() -> String {
    let mut raw = [0u8; 16];
    rand::rng().fill_bytes(&mut raw);
    hex::encode(raw)
}

fn unix_timestamp_secs() -> Result<u64, String> {
    SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map(|d| d.as_secs())
        .map_err(|_| "系统时间异常，无法生成局域网签名".to_owned())
}

fn clamp_device(raw: Option<&str>, fallback: &str) -> String {
    raw.map(str::trim)
        .filter(|s| !s.is_empty())
        .unwrap_or(fallback)
        .chars()
        .take(MAX_DEVICE_CHARS)
        .collect()
}

fn resolve_target(params: &Value) -> Result<DropTarget, String> {
    if let Some(uri) = params["uri"].as_str().map(str::trim).filter(|s| !s.is_empty()) {
        return parse_uri(uri);
    }
    let addr = params["addr"]
        .as_str()
        .filter(|s| !s.trim().is_empty())
        .ok_or_else(|| "请填写电脑局域网地址或扫码链接".to_owned())?;
    let key = params["key"]
        .as_str()
        .or_else(|| params["k"].as_str())
        .filter(|s| !s.trim().is_empty())
        .ok_or_else(|| "请填写电脑端显示的临时口令".to_owned())?;
    parse_addr_and_key(addr, key)
}

fn build_client() -> Result<reqwest::Client, String> {
    reqwest::Client::builder()
        .no_proxy()
        .redirect(reqwest::redirect::Policy::none())
        .connect_timeout(CONNECT_TIMEOUT)
        .timeout(REQUEST_TIMEOUT)
        .build()
        .map_err(|_| "无法创建局域网客户端".to_owned())
}

async fn read_bounded_body(response: reqwest::Response) -> Result<Vec<u8>, String> {
    let mut body = Vec::new();
    let mut stream = response.bytes_stream();
    while let Some(chunk) = stream.next().await {
        let bytes = chunk.map_err(|_| "读取电脑端响应失败，请确认网络稳定".to_owned())?;
        if body.len().saturating_add(bytes.len()) > MAX_RESPONSE_BYTES {
            return Err("电脑端返回数据过大，已中止接收".to_owned());
        }
        body.extend_from_slice(&bytes);
    }
    Ok(body)
}

fn map_http_error(status: reqwest::StatusCode, body: &[u8]) -> String {
    if status.is_redirection() {
        return "目标返回了重定向，出于安全限制已中止连接".to_owned();
    }
    if let Ok(parsed) = serde_json::from_slice::<Value>(body) {
        if let Some(msg) = parsed["error"].as_str().map(str::trim).filter(|s| !s.is_empty()) {
            return msg.chars().take(240).collect();
        }
    }
    match status.as_u16() {
        400 => "请求参数无效，请检查链接格式".to_owned(),
        401 => "口令校验失败或设备时间偏差超过 60 秒，请重新扫码".to_owned(),
        410 => "电脑端局域网投递会话已过期或关闭，请重新打开二维码".to_owned(),
        413 => "投递内容超出 64 KiB 大小限制".to_owned(),
        429 => "请求过于频繁，请稍后再试".to_owned(),
        code => format!("电脑端返回异常状态（HTTP {code}）"),
    }
}

fn map_transport_error(err: reqwest::Error) -> String {
    if err.is_timeout() {
        "连接电脑超时，请确认手机与电脑在同一局域网且电脑投递弹窗已打开".to_owned()
    } else if err.is_connect() {
        "无法连接到电脑，请检查局域网地址、防火墙以及电脑投递弹窗是否开启".to_owned()
    } else {
        "局域网通信失败，请稍后重试".to_owned()
    }
}

async fn signed_json_request(
    target: &DropTarget,
    method: reqwest::Method,
    payload: Option<Vec<u8>>,
) -> Result<Value, String> {
    let body_bytes = payload.as_deref().unwrap_or(b"");
    let ts = unix_timestamp_secs()?;
    let nonce = generate_nonce();
    let sig = sign_request(&target.key_bytes, method.as_str(), DROP_PATH, ts, &nonce, body_bytes);
    let url = format!("http://{}{DROP_PATH}", target.addr);
    let mut req = build_client()?
        .request(method, &url)
        .header("X-Maobu-Drop-Ts", ts.to_string())
        .header("X-Maobu-Drop-Nonce", &nonce)
        .header("X-Maobu-Drop-Sig", &sig);
    if let Some(bytes) = payload {
        req = req.header("Content-Type", "application/json").body(bytes);
    }
    let response = req.send().await.map_err(map_transport_error)?;
    let status = response.status();
    let body = read_bounded_body(response).await?;
    if !status.is_success() {
        return Err(map_http_error(status, &body));
    }
    serde_json::from_slice(&body).map_err(|_| "电脑端返回数据格式无效".to_owned())
}

pub async fn pull(params: &Value) -> Result<Value, String> {
    send_pull(&resolve_target(params)?).await
}

pub async fn push(params: &Value) -> Result<Value, String> {
    let target = resolve_target(params)?;
    let raw_links: Vec<String> = params["links"]
        .as_array()
        .ok_or_else(|| "缺少待发送的链接列表".to_owned())?
        .iter()
        .filter_map(|item| item.as_str().map(ToOwned::to_owned))
        .collect();
    let links = validate_links(&raw_links)?;
    let device = clamp_device(params["device"].as_str(), "猫步手机端");
    send_push(&target, &links, &device).await
}

pub(crate) async fn send_pull(target: &DropTarget) -> Result<Value, String> {
    let parsed = signed_json_request(target, reqwest::Method::GET, None).await?;
    let device = clamp_device(parsed["device"].as_str(), "电脑端");
    let expires_at = parsed["expires_at"].as_u64().unwrap_or(0);
    let (mut seen, mut links) = (HashSet::new(), Vec::new());
    if let Some(items) = parsed["links"].as_array() {
        for link in items.iter().filter_map(|v| v.as_str().map(str::trim)) {
            if is_allowed_link(link) && seen.insert(link.to_owned()) {
                links.push(link.to_owned());
                if links.len() >= MAX_LINKS {
                    break;
                }
            }
        }
    }
    Ok(json!({ "device": device, "links": links, "expires_at": expires_at }))
}

pub(crate) async fn send_push(
    target: &DropTarget,
    links: &[String],
    device: &str,
) -> Result<Value, String> {
    let payload = serde_json::to_vec(&json!({ "links": links, "device": device }))
        .map_err(|_| "编码投递数据失败".to_owned())?;
    if payload.len() > MAX_PUSH_BODY_BYTES {
        return Err("投递内容超出 64 KiB 大小限制".to_owned());
    }
    let parsed = signed_json_request(target, reqwest::Method::POST, Some(payload)).await?;
    let accepted = parsed["accepted"].as_u64().unwrap_or(links.len() as u64);
    let peer_device = clamp_device(parsed["device"].as_str(), "电脑端");
    Ok(json!({ "accepted": accepted, "device": peer_device }))
}

#[cfg(test)]
pub(crate) fn test_loopback_target(port: u16, key_raw: &str) -> Result<DropTarget, String> {
    let (key, key_bytes) = decode_key(key_raw)?;
    let addr = format!("127.0.0.1:{port}");
    Ok(DropTarget {
        host: "127.0.0.1".to_owned(),
        port,
        uri: format!("maobu-lan://v1?addr={addr}&k={key}"),
        addr,
        key,
        key_bytes,
    })
}
