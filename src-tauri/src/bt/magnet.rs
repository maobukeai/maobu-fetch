//! magnet: URI 解析（roadmap BT-04）。
//!
//! 纯函数、无 IO、无网络：所有输入来自用户或扩展请求，非法输入必须
//! 返回可操作的中文错误（AGENTS.md §7），不得 panic。
//!
//! 安全约束（AGENTS.md §3 BT/磁力内核）：
//! - 元数据获取前不得伪造文件名或大小：`display_name` 仅是磁力链接自带的
//!   提示名，UI 必须标注“待确认”；
//! - infohash 归一化为 40 位小写十六进制，接受 hex（40 位）与
//!   base32（32 位）两种 `xt` 编码。

use std::net::{IpAddr, SocketAddr};

pub(super) const MAX_PEER_HINTS: usize = 32;

#[derive(Clone, Debug, PartialEq, Eq)]
pub(super) enum PeerHint {
    Address(SocketAddr),
    Host { name: String, port: u16 },
}

impl PeerHint {
    fn parse(value: &str) -> Option<Self> {
        if let Ok(address) = value.parse() {
            return peer_hint_allowed(address).then_some(Self::Address(address));
        }
        let (host, port) = value.rsplit_once(':')?;
        let port = port.parse().ok().filter(|&port| port != 0)?;
        let labels = host.strip_suffix('.').unwrap_or(host);
        if labels.len() > 253 || !labels.split('.').all(valid_dns_label) {
            return None;
        }
        Some(Self::Host { name: host.to_ascii_lowercase(), port })
    }

    fn authority(&self) -> String {
        match self {
            Self::Address(address) => address.to_string(),
            Self::Host { name, port } => format!("{name}:{port}"),
        }
    }
}

fn valid_dns_label(label: &str) -> bool {
    !label.is_empty()
        && label.len() <= 63
        && !label.starts_with('-')
        && !label.ends_with('-')
        && label.bytes().all(|byte| byte == b'-' || byte.is_ascii_alphanumeric())
}

pub(super) fn peer_hint_allowed(address: SocketAddr) -> bool {
    let ip = address.ip().to_canonical();
    address.port() != 0
        && !ip.is_unspecified()
        && !ip.is_multicast()
        && ip != IpAddr::V4(std::net::Ipv4Addr::BROADCAST)
        && !(ip.is_loopback() && address.port() == 17433)
}

/// magnet URI 解析结果。
#[derive(Clone, Debug, PartialEq, Eq)]
pub struct MagnetInfo {
    /// 40 位小写十六进制 infohash v1。
    pub info_hash: String,
    /// `dn` 提示名（已百分号解码 + UTF-8 校验）。磁力未提供时为 `None`。
    pub display_name: Option<String>,
    /// `tr` tracker 列表（已百分号解码，仅保留 http/https/udp/ws）。
    pub trackers: Vec<String>,
    /// BEP 9 `x.pe` 直连节点提示，实际连接仍需通过种子身份校验。
    pub(super) peer_hints: Vec<PeerHint>,
}

/// 清理用户粘贴磁力链接时的首尾空白与末尾中文/句子标点（保留 `[javdb.com]`、中文名等合法内容）。
pub fn clean_magnet_input(input: &str) -> String {
    let trimmed = input.trim();
    trimmed
        .trim_end_matches(['。', '，', '；', '、', '！', '？', '”', '’', '》', '】', '）'])
        .trim()
        .to_string()
}

/// 规范化磁力链接：校验 `xt=urn:btih:...`、统一小写 `magnet:` scheme、安全百分号编码 `dn` 与 `tr`，
/// 兼容上游 `librqbit` 的大小写敏感匹配与特殊字符输入。
pub fn normalize_magnet_uri(input: &str) -> Result<String, String> {
    parse_magnet(input).map(|info| info.to_uri())
}

impl MagnetInfo {
    pub(crate) fn to_uri(&self) -> String {
        let mut out = format!("magnet:?xt=urn:btih:{}", self.info_hash);
        if let Some(name) = self.display_name.as_deref() {
            append_uri_parameter(&mut out, "dn", name);
        }
        for tracker in &self.trackers {
            append_uri_parameter(&mut out, "tr", tracker);
        }
        for peer in &self.peer_hints {
            append_uri_parameter(&mut out, "x.pe", &peer.authority());
        }
        out
    }
}

pub(super) fn append_uri_parameter(uri: &mut String, key: &str, value: &str) {
    uri.push('&');
    uri.push_str(key);
    uri.push('=');
    uri.extend(url::form_urlencoded::byte_serialize(value.as_bytes())
        .map(|part| if part == "+" { "%20" } else { part }));
}

/// 解析 magnet URI。`input` 前后空白及粘贴尾随中文标点会被清理。
pub fn parse_magnet(input: &str) -> Result<MagnetInfo, String> {
    let cleaned = clean_magnet_input(input);
    let trimmed = cleaned.as_str();
    let (scheme, rest) = trimmed
        .split_once(':')
        .ok_or_else(|| "磁力链接缺少 scheme，正确格式为 magnet:?xt=urn:btih:…".to_string())?;
    if !scheme.eq_ignore_ascii_case("magnet") {
        return Err("仅支持 magnet: 磁力链接".into());
    }
    // url::Url 对非特殊 scheme（magnet）可解析；去掉前导 '?' 后手工按 K=V 解析，
    // 避免依赖 query_pairs 的加号转空格语义（BT 参数不使用 application/x-www-form-urlencoded）。
    let query = rest.trim_start_matches('?');
    if query.is_empty() {
        return Err("磁力链接缺少参数，必须包含 xt=urn:btih:…".into());
    }
    let mut info_hash: Option<String> = None;
    let mut saw_btmh = false;
    let mut xt_error: Option<String> = None;
    let mut display_name: Option<String> = None;
    let mut trackers = Vec::new();
    let mut peer_hints = Vec::new();
    for pair in query.split('&') {
        if pair.is_empty() {
            continue;
        }
        let (key, raw_value) = pair.split_once('=').unwrap_or((pair, ""));
        let value = percent_decode(raw_value);
        match key.to_ascii_lowercase().as_str() {
            "xt" => {
                if info_hash.is_none() {
                    if value.to_ascii_lowercase().starts_with("urn:btmh:") {
                        saw_btmh = true;
                    } else {
                        match parse_xt(&value) {
                            Ok(hash) => info_hash = Some(hash),
                            Err(err) if xt_error.is_none() => xt_error = Some(err),
                            Err(_) => {}
                        }
                    }
                }
            }
            "dn" => {
                if display_name.is_none() {
                    let name = value.trim().trim_matches('"').to_string();
                    if !name.is_empty() && name.chars().count() <= 255 {
                        display_name = Some(name);
                    }
                }
            }
            "tr" => {
                let decoded = value;
                let scheme_ok = ["http://", "https://", "udp://", "ws://", "wss://"]
                    .iter()
                    .any(|prefix| decoded.to_ascii_lowercase().starts_with(prefix));
                if scheme_ok && decoded.len() <= 512 && trackers.len() < 32 {
                    trackers.push(decoded);
                }
            }
            "x.pe" if peer_hints.len() < MAX_PEER_HINTS => {
                if let Some(peer) = PeerHint::parse(&value).filter(|peer| !peer_hints.contains(peer)) {
                    peer_hints.push(peer);
                }
            }
            _ => {}
        }
    }
    let info_hash = match info_hash {
        Some(hash) => hash,
        None => {
            if let Some(err) = xt_error {
                return Err(err);
            }
            if saw_btmh {
                return Err("暂不支持 BitTorrent v2 磁力链接（urn:btmh:）".into());
            }
            return Err("磁力链接缺少 xt=urn:btih:… 参数，无法确定资源标识".into());
        }
    };
    Ok(MagnetInfo {
        info_hash,
        display_name,
        trackers,
        peer_hints,
    })
}

/// 解析 `xt` 参数：仅接受 v1（urn:btih:），v2（urn:btmh:）给出明确拒绝。
fn parse_xt(value: &str) -> Result<String, String> {
    let lower = value.to_ascii_lowercase();
    if let Some(hash_part) = lower.strip_prefix("urn:btmh:") {
        let _ = hash_part;
        return Err("暂不支持 BitTorrent v2 磁力链接（urn:btmh:）".into());
    }
    let hash_part = lower
        .strip_prefix("urn:btih:")
        .ok_or_else(|| "xt 参数必须为 urn:btih: 开头".to_string())?;
    if hash_part.len() == 40 {
        if hash_part.chars().all(|c| c.is_ascii_hexdigit()) {
            return Ok(hash_part.to_string());
        }
        return Err("磁力 infohash 必须为 40 位十六进制或 32 位 base32".into());
    }
    if hash_part.len() == 32 {
        return decode_base32_infohash(hash_part)
            .ok_or_else(|| "磁力 infohash base32 编码非法".to_string());
    }
    Err("磁力 infohash 长度非法（hex 应为 40 位，base32 应为 32 位）".into())
}

/// RFC 4648 base32（字母表 A–Z / 2–7）解码 32 字符 infohash 为 40 位 hex。
/// 严格小写归一：输入先转大写再校验字符集。
fn decode_base32_infohash(input: &str) -> Option<String> {
    let upper = input.to_ascii_uppercase();
    let mut accumulator: u32 = 0;
    let mut bit_count: u32 = 0;
    let mut bytes: Vec<u8> = Vec::with_capacity(20);
    for ch in upper.chars() {
        let value = match ch {
            'A'..='Z' => ch as u32 - 'A' as u32,
            '2'..='7' => ch as u32 - '2' as u32 + 26,
            _ => return None,
        };
        accumulator = (accumulator << 5) | value;
        bit_count += 5;
        if bit_count >= 8 {
            bit_count -= 8;
            bytes.push(((accumulator >> bit_count) & 0xFF) as u8);
        }
    }
    (bytes.len() == 20).then(|| hex::encode(bytes))
}

/// 百分号解码 + UTF-8 合法性校验。解码失败（非法转义或非 UTF-8）返回原文，
/// 保证恶意输入不会让解析崩溃。
fn percent_decode(input: &str) -> String {
    let bytes = input.as_bytes();
    let mut output: Vec<u8> = Vec::with_capacity(bytes.len());
    let mut index = 0;
    while index < bytes.len() {
        if bytes[index] == b'%' && index + 2 < bytes.len() {
            if let (Some(hi), Some(lo)) = (
                hex_val(Some(bytes[index + 1])),
                hex_val(Some(bytes[index + 2])),
            ) {
                output.push(hi * 16 + lo);
                index += 3;
                continue;
            }
        }
        output.push(bytes[index]);
        index += 1;
    }
    String::from_utf8(output).unwrap_or_else(|_| input.to_string())
}

fn hex_val(byte: Option<u8>) -> Option<u8> {
    match byte? {
        c @ b'0'..=b'9' => Some(c - b'0'),
        c @ b'a'..=b'f' => Some(c - b'a' + 10),
        c @ b'A'..=b'F' => Some(c - b'A' + 10),
        _ => None,
    }
}

/// tracker 列表转 aria2 addUri 的多 URI 参数（磁力 URI + tr 追加形式）。
/// aria2 原生支持在 magnet URI 后追加 &tr=，此函数保留原磁力字符串由调用方
/// 传入，tracker 仅用于展示与去重统计，故此处返回用于展示的 join 结果。
pub fn trackers_summary(info: &MagnetInfo) -> String {
    format!("{} 个 tracker", info.trackers.len())
}

#[cfg(test)]
mod tests {
    use super::*;

    const HEX_HASH: &str = "0123456789abcdef0123456789abcdef01234567";

    #[test]
    fn parses_hex_infohash_with_dn_and_trackers() {
        let magnet = format!(
            "magnet:?xt=urn:btih:{HEX_HASH}&dn=%E6%B5%8B%E8%AF%95%E7%A7%8D%E5%AD%90&tr=udp://tracker.example:6969/announce&tr=https://t2.example/ann"
        );
        let info = parse_magnet(&magnet).unwrap();
        assert_eq!(info.info_hash, HEX_HASH);
        assert_eq!(info.display_name.as_deref(), Some("测试种子"));
        assert_eq!(info.trackers.len(), 2);
    }

    #[test]
    fn parses_base32_infohash() {
        // 对应 HEX_HASH 的 base32 编码（AEBAGBAFAYDQQCIKAKBAGBAFAYDQQCIKAKBAGBAF 不存在，
        // 此处用标准测试向量：'MFRGG==='风格展开——直接用已知映射构造。
        // 32 字符 base32 "GEZDGNBVGY3TQOJQGEZDGNBVGY3TQOJQ" 解码 20 字节。
        let magnet = "magnet:?xt=urn:btih:GEZDGNBVGY3TQOJQGEZDGNBVGY3TQOJQ";
        let info = parse_magnet(&magnet).unwrap();
        assert_eq!(info.info_hash.len(), 40);
        assert!(info.info_hash.chars().all(|c| c.is_ascii_hexdigit()));
    }

    #[test]
    fn uppercases_are_normalized_to_lower() {
        let upper = HEX_HASH.to_ascii_uppercase();
        let magnet = format!("magnet:?xt=urn:btih:{upper}");
        assert_eq!(parse_magnet(&magnet).unwrap().info_hash, HEX_HASH);
    }

    #[test]
    fn rejects_missing_scheme_and_wrong_scheme() {
        assert!(parse_magnet("http://example.com/file").is_err());
        assert!(parse_magnet("magnet:").is_err());
        assert!(parse_magnet("magnet:?dn=only-name").is_err());
    }

    #[test]
    fn rejects_v2_and_bad_hashes() {
        let v2 = "magnet:?xt=urn:btmh:1220d1c46d6b3c26d43f9980cd67c3e9f6c2f0d6d1c";
        let err = parse_magnet(v2).unwrap_err();
        assert!(err.contains("v2"), "unexpected: {err}");
        assert!(parse_magnet("magnet:?xt=urn:btih:xyz").is_err());
        let short = "magnet:?xt=urn:btih:0123";
        assert!(parse_magnet(short).is_err());
        // 39 位 hex 也必须拒绝
        let bad_len = format!("magnet:?xt=urn:btih:{}", &HEX_HASH[..39]);
        assert!(parse_magnet(&bad_len).is_err());
        // base32 字符集外（含 0/1/8/9）必须拒绝
        let bad_b32 = "magnet:?xt=urn:btih:01234567890123456789012345678901";
        assert!(parse_magnet(bad_b32).is_err());
    }

    #[test]
    fn keeps_only_supported_tracker_schemes() {
        let magnet = format!(
            "magnet:?xt=urn:btih:{HEX_HASH}&tr=javascript:alert(1)&tr=udp://a.example/x&tr=wss://b.example/ws&tr=file:///C:/x"
        );
        let info = parse_magnet(&magnet).unwrap();
        assert_eq!(info.trackers, vec!["udp://a.example/x", "wss://b.example/ws"]);
    }

    #[test]
    fn normalizes_direct_peers_without_duplicates_or_invalid_authorities() {
        let magnet = format!(concat!(
            "magnet:?xt=urn:btih:{}&x.pe=127.0.0.1:5000&X.PE=127.0.0.1%3A5000",
            "&x.pe=%5B2001%3Adb8%3A%3A1%5D%3A5001&x.pe=Peer.Example.:5002",
            "&x.pe=http://peer.example:5003&x.pe=bad_host:5003&x.pe=127.0.0.1:0",
            "&x.pe=127.0.0.1:17433&x.pe=[::ffff:127.0.0.1]:17433&x.pe=0.0.0.0:1234"
        ), HEX_HASH);
        let parsed = parse_magnet(&magnet).unwrap();
        assert_eq!(
            parsed.peer_hints.iter().map(PeerHint::authority).collect::<Vec<_>>(),
            ["127.0.0.1:5000", "[2001:db8::1]:5001", "peer.example.:5002"],
        );
        assert_eq!(parse_magnet(&normalize_magnet_uri(&magnet).unwrap()).unwrap(), parsed);
    }

    #[test]
    fn normalized_display_names_keep_spaces_and_literal_plus() {
        let input = format!("magnet:?xt=urn:btih:{HEX_HASH}&dn=A+B%20C%2BD");
        let output = normalize_magnet_uri(&input).unwrap();
        assert!(output.ends_with("&dn=A%2BB%20C%2BD"));
        assert_eq!(parse_magnet(&output).unwrap().display_name.as_deref(), Some("A+B C+D"));
    }

    #[test]
    fn direct_peer_hints_are_bounded() {
        let mut magnet = format!("magnet:?xt=urn:btih:{HEX_HASH}");
        for port in 1..100 {
            magnet.push_str(&format!("&x.pe=127.0.0.1:{port}"));
        }
        let hints = parse_magnet(&magnet).unwrap().peer_hints;
        assert_eq!(hints.len(), MAX_PEER_HINTS);
    }

    #[test]
    fn hybrid_bep52_magnet_with_btmh_before_btih_uses_btih() {
        let hybrid = format!(
            "magnet:?xt=urn:btmh:1220d1c46d6b3c26d43f9980cd67c3e9f6c2f0d6d1c&xt=urn:btih:{HEX_HASH}&dn=Hybrid"
        );
        let info = parse_magnet(&hybrid).unwrap();
        assert_eq!(info.info_hash, HEX_HASH);
        assert_eq!(info.display_name.as_deref(), Some("Hybrid"));
    }

    #[test]
    fn trims_whitespace_and_tolerates_junk_params() {
        let magnet = format!("  magnet:?zz=1&xt=urn:btih:{HEX_HASH}&&&broken  ");
        let info = parse_magnet(&magnet).unwrap();
        assert_eq!(info.info_hash, HEX_HASH);
        assert!(info.display_name.is_none());
    }

    #[test]
    fn overlong_dn_is_ignored_not_fatal() {
        let long_name = "x".repeat(300);
        let magnet = format!("magnet:?xt=urn:btih:{HEX_HASH}&dn={long_name}");
        let info = parse_magnet(&magnet).unwrap();
        assert!(info.display_name.is_none());
    }

    #[test]
    fn percent_decode_falls_back_to_raw_on_invalid_escape() {
        // "%ZZ" 不是合法转义，应原样保留而非报错
        let magnet = format!("magnet:?xt=urn:btih:{HEX_HASH}&dn=%ZZok");
        let info = parse_magnet(&magnet).unwrap();
        assert_eq!(info.display_name.as_deref(), Some("%ZZok"));
    }

    #[test]
    fn normalizes_uppercase_scheme_brackets_cjk_and_trailing_punctuation() {
        let raw = "  MAGNET:?xt=urn:btih:F6F04FD0892F7F4DC4B8DFEA3B6F2B6690BF9925&dn=[javdb.com]SONE-454-UC.torrent.无码破解。 ";
        let info = parse_magnet(raw).unwrap();
        assert_eq!(info.info_hash, "f6f04fd0892f7f4dc4b8dfea3b6f2b6690bf9925");
        assert_eq!(
            info.display_name.as_deref(),
            Some("[javdb.com]SONE-454-UC.torrent.无码破解")
        );
        let normalized = normalize_magnet_uri(raw).unwrap();
        assert!(normalized.starts_with("magnet:?xt=urn:btih:f6f04fd0892f7f4dc4b8dfea3b6f2b6690bf9925"));
        let parsed = librqbit::Magnet::parse(&normalized).unwrap();
        assert_eq!(
            parsed.as_id20().unwrap().as_string(),
            "f6f04fd0892f7f4dc4b8dfea3b6f2b6690bf9925"
        );
    }
}
