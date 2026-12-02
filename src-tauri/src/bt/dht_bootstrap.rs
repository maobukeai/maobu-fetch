//! BEP-5 Peer-Assisted DHT 引导与快速 IPv4 Kademlia `get_peers` 发现。
//! 零外部 crate、零运行时 unwrap/expect；当海外 6881 引导路由被拦截时，
//! 自动经公开活跃 Tracker 节点完成 DHT 冷启动并加速磁力节点发现。

use crate::models::AppSettings;
use std::{
    collections::HashSet,
    net::{IpAddr, Ipv4Addr, SocketAddr, ToSocketAddrs, UdpSocket},
    path::Path,
    time::{Duration, Instant},
};

/// 用于在标准 6881/25401 引导节点全部不可达时向公网活跃 Tracker 查询可达 DHT 入口的公开镜像标识（Ubuntu 22.04.5 LTS ISO）。
const FALLBACK_SWARM_HEX: &str = "95c6c298c84fee2eee10c044d673537da158f0f8";
const BOOTSTRAP_TRACKERS: &[&str] = &[
    "http://tracker.opentrackr.org:1337/announce",
    "http://tracker.renfei.net:8080/announce",
    "https://tracker.pmman.tech:443/announce",
];

/// 本地零发包检测主机是否具备公网 IPv6 路由。
/// Android 端默认走 IPv4 绑定以避免模拟器和纯 IPv4 蜂窝/Wi-Fi 下 `[::]` 双栈导致 DHT 失明。
pub(super) fn has_global_ipv6() -> bool {
    #[cfg(target_os = "android")]
    {
        false
    }
    #[cfg(not(target_os = "android"))]
    {
        let Ok(sock) = UdpSocket::bind("[::]:0") else {
            return false;
        };
        sock.connect("[2001:4860:4860::8888]:53").is_ok()
    }
}

/// 检查持久化 `dht.json` 是否已保存有效路由表节点（>= 4 个）。
pub(super) fn dht_table_has_nodes(dht_json_path: &Path) -> bool {
    let Ok(text) = std::fs::read_to_string(dht_json_path) else {
        return false;
    };
    let Ok(val) = serde_json::from_str::<serde_json::Value>(&text) else {
        return false;
    };
    let count = |key: &str| {
        val.get(key)
            .and_then(|t| t.get("nodes"))
            .and_then(|n| n.as_array())
            .map(|a| a.len())
            .unwrap_or(0)
    };
    count("table") + count("table_v6") >= 4
}

/// 发现当前网络可达的 DHT 入口节点（优先测试标准公共路由，全超时时自动触发 Peer-Assisted 发现）。
pub(super) async fn discover_dht_entry_nodes(
    extra_seeds: &[SocketAddr],
    settings: &AppSettings,
) -> Vec<SocketAddr> {
    let mut candidates = Vec::new();
    for host_port in super::DEFAULT_DHT_BOOTSTRAP {
        if let Ok(addrs) = host_port.to_socket_addrs() {
            for addr in addrs {
                if addr.is_ipv4() {
                    candidates.push(addr);
                }
            }
        }
    }
    candidates.extend(extra_seeds.iter().copied().filter(|a| a.is_ipv4()));
    let alive = probe_dht_responders(candidates, Duration::from_millis(1600)).await;
    if alive.len() >= 8 {
        return alive;
    }

    // 标准 6881/25401 引导节点被屏蔽时，经公网 Tracker 获取在线 BT 节点做 BEP-5 2-hop 实测验证引导。
    let peers = fetch_public_swarm_peers(settings).await;
    if peers.is_empty() {
        return alive;
    }
    let mut combined = alive;
    let extra = probe_dht_responders(peers, Duration::from_millis(3500)).await;
    for addr in extra {
        if !combined.contains(&addr) {
            combined.push(addr);
        }
        if combined.len() >= 24 {
            break;
        }
    }
    combined
}

/// 针对指定 40 位 hex `info_hash` 执行有界 IPv4 Kademlia `get_peers` 迭代查找，返回 `(发现的 peers, 响应的 DHT 节点)`。
pub(super) async fn fast_dht_get_peers(
    info_hash_hex: &str,
    seed_nodes: Vec<SocketAddr>,
    max_duration: Duration,
) -> (Vec<SocketAddr>, Vec<SocketAddr>) {
    let Some(target) = decode_hex20(info_hash_hex) else {
        return (Vec::new(), Vec::new());
    };
    if seed_nodes.is_empty() {
        return (Vec::new(), Vec::new());
    }
    tokio::task::spawn_blocking(move || run_dht_get_peers_sync(target, seed_nodes, max_duration))
        .await
        .unwrap_or_default()
}

fn run_dht_get_peers_sync(
    target: [u8; 20],
    seed_nodes: Vec<SocketAddr>,
    max_duration: Duration,
) -> (Vec<SocketAddr>, Vec<SocketAddr>) {
    let Ok(sock) = UdpSocket::bind(SocketAddr::new(IpAddr::V4(Ipv4Addr::UNSPECIFIED), 0)) else {
        return (Vec::new(), Vec::new());
    };
    let _ = sock.set_read_timeout(Some(Duration::from_millis(300)));

    let query = build_get_peers_packet(b"MaobuFetchDHTNode001", &target);
    let mut frontier: Vec<([u8; 20], SocketAddr)> = seed_nodes
        .into_iter()
        .filter(|a| a.is_ipv4() && a.port() > 0)
        .map(|a| ([0u8; 20], a))
        .collect();
    let mut queried = HashSet::<SocketAddr>::new();
    let mut peers = HashSet::<SocketAddr>::new();
    let mut responders = Vec::<SocketAddr>::new();
    let mut responders_set = HashSet::<SocketAddr>::new();
    let mut buf = [0u8; 4096];
    let started = Instant::now();

    while started.elapsed() < max_duration && peers.len() < 48 {
        frontier.sort_by_key(|(id, _)| xor_prefix_u64(id, &target));
        let mut sent = 0usize;
        let mut rest = Vec::new();
        for item in frontier.drain(..) {
            if queried.contains(&item.1) {
                continue;
            }
            if sent < 24 {
                queried.insert(item.1);
                let _ = sock.send_to(&query, item.1);
                sent += 1;
            } else if rest.len() < 320 {
                rest.push(item);
            }
        }
        frontier = rest;

        let wait_window = if responders.is_empty() {
            Duration::from_millis(1600)
        } else {
            Duration::from_millis(450)
        };
        let window_end = Instant::now() + wait_window;
        while Instant::now() < window_end && started.elapsed() < max_duration {
            match sock.recv_from(&mut buf) {
                Ok((n, src)) => {
                    let data = &buf[..n];
                    if responders_set.insert(src) && responders.len() < 32 {
                        responders.push(src);
                    }
                    for (nid, addr) in parse_compact_nodes(data) {
                        if !queried.contains(&addr) {
                            frontier.push((nid, addr));
                        }
                    }
                    for peer in parse_peer_values(data) {
                        peers.insert(peer);
                    }
                }
                Err(_) => continue,
            }
        }
        if sent == 0 && frontier.is_empty() {
            break;
        }
    }
    (peers.into_iter().collect(), responders)
}

async fn probe_dht_responders(addrs: Vec<SocketAddr>, timeout: Duration) -> Vec<SocketAddr> {
    if addrs.is_empty() {
        return Vec::new();
    }
    tokio::task::spawn_blocking(move || {
        let Ok(sock) = UdpSocket::bind(SocketAddr::new(IpAddr::V4(Ipv4Addr::UNSPECIFIED), 0)) else {
            return Vec::new();
        };
        let _ = sock.set_read_timeout(Some(Duration::from_millis(220)));
        let pkt = build_find_node_packet(b"MaobuFetchDHTBoot001", b"MaobuFetchDHTBoot001");
        let mut sent = HashSet::new();
        for addr in addrs.into_iter().filter(|a| a.is_ipv4() && a.port() > 0).take(64) {
            if sent.insert(addr) {
                let _ = sock.send_to(&pkt, addr);
            }
        }
        let mut verified_alive = Vec::new();
        let mut verified_set = HashSet::new();
        let mut buf = [0u8; 4096];
        let deadline = Instant::now() + timeout;
        while Instant::now() < deadline && verified_alive.len() < 24 {
            match sock.recv_from(&mut buf) {
                Ok((n, src)) if n > 10 && buf[0] == b'd' => {
                    let nodes = parse_compact_nodes(&buf[..n]);
                    // 仅将真实返回有效 `5:nodes` 的 src 视为已验证存活节点；其返回的 nodes 进入 2-hop 主动验证队列。
                    if !nodes.is_empty() && verified_set.insert(src) {
                        verified_alive.push(src);
                    }
                    for (_, node_addr) in nodes {
                        if sent.len() < 180 && node_addr.is_ipv4() && sent.insert(node_addr) {
                            let _ = sock.send_to(&pkt, node_addr);
                        }
                    }
                }
                Ok(_) => {}
                Err(_) => continue,
            }
        }
        verified_alive
    })
    .await
    .unwrap_or_default()
}

pub(super) async fn fetch_public_swarm_peers(settings: &AppSettings) -> Vec<SocketAddr> {
    let Ok(client) = crate::manager::build_client_with_redirect_policy(
        settings,
        reqwest::redirect::Policy::limited(5),
    ) else {
        return Vec::new();
    };
    let Some(ih) = decode_hex20(FALLBACK_SWARM_HEX) else {
        return Vec::new();
    };
    let ih_q = percent_encode_bytes(&ih);
    let qs = format!(
        "info_hash={ih_q}&peer_id=-rQ9000-MaobuBoot001&port=6881&uploaded=0&downloaded=0&left=0&compact=1&numwant=50&event=started"
    );
    let mut out = Vec::new();
    let mut seen = HashSet::new();
    for tr in BOOTSTRAP_TRACKERS {
        let sep = if tr.contains('?') { '&' } else { '?' };
        let url = format!("{tr}{sep}{qs}");
        let resp = tokio::time::timeout(
            Duration::from_secs(4),
            client.get(&url).header("User-Agent", "MaobuFetch/0.10").send(),
        )
        .await;
        if let Ok(Ok(r)) = resp {
            if let Ok(bytes) = r.bytes().await {
                for addr in parse_tracker_compact_peers(&bytes) {
                    if seen.insert(addr) {
                        out.push(addr);
                    }
                }
            }
        }
        if out.len() >= 40 {
            break;
        }
    }
    out
}

fn build_find_node_packet(id: &[u8; 20], target: &[u8; 20]) -> Vec<u8> {
    let mut v = Vec::with_capacity(96);
    v.extend_from_slice(b"d1:ad2:id20:");
    v.extend_from_slice(id);
    v.extend_from_slice(b"6:target20:");
    v.extend_from_slice(target);
    v.extend_from_slice(b"e1:q9:find_node1:t2:fn1:y1:qe");
    v
}

fn build_get_peers_packet(id: &[u8; 20], info_hash: &[u8; 20]) -> Vec<u8> {
    let mut v = Vec::with_capacity(96);
    v.extend_from_slice(b"d1:ad2:id20:");
    v.extend_from_slice(id);
    v.extend_from_slice(b"9:info_hash20:");
    v.extend_from_slice(info_hash);
    v.extend_from_slice(b"e1:q9:get_peers1:t2:gp1:y1:qe");
    v
}

fn decode_hex20(s: &str) -> Option<[u8; 20]> {
    let raw = hex::decode(s.trim()).ok()?;
    raw.try_into().ok()
}

fn percent_encode_bytes(bytes: &[u8]) -> String {
    let mut out = String::with_capacity(bytes.len() * 3);
    for &b in bytes {
        if b.is_ascii_alphanumeric() || matches!(b, b'-' | b'_' | b'.' | b'~') {
            out.push(b as char);
        } else {
            out.push_str(&format!("%{b:02X}"));
        }
    }
    out
}

fn xor_prefix_u64(a: &[u8; 20], b: &[u8; 20]) -> u64 {
    let mut out = [0u8; 8];
    for i in 0..8 {
        out[i] = a[i] ^ b[i];
    }
    u64::from_be_bytes(out)
}

fn find_subslice(haystack: &[u8], needle: &[u8]) -> Option<usize> {
    haystack.windows(needle.len()).position(|w| w == needle)
}

fn parse_bencode_bytes<'a>(data: &'a [u8], key: &[u8]) -> Option<&'a [u8]> {
    let start = find_subslice(data, key)?.checked_add(key.len())?;
    let rest = data.get(start..)?;
    let colon = rest.iter().position(|&b| b == b':')?;
    let len = std::str::from_utf8(rest.get(..colon)?).ok()?.parse::<usize>().ok()?;
    let body = colon.checked_add(1)?;
    let end = body.checked_add(len)?;
    rest.get(body..end)
}

fn parse_compact_nodes(data: &[u8]) -> Vec<([u8; 20], SocketAddr)> {
    let Some(raw) = parse_bencode_bytes(data, b"5:nodes") else {
        return Vec::new();
    };
    let mut out = Vec::new();
    for chunk in raw.chunks_exact(26) {
        let Ok(id): Result<[u8; 20], _> = chunk[..20].try_into() else {
            continue;
        };
        let ip = Ipv4Addr::new(chunk[20], chunk[21], chunk[22], chunk[23]);
        let port = u16::from_be_bytes([chunk[24], chunk[25]]);
        if port > 0 && !ip.is_unspecified() && !ip.is_loopback() {
            out.push((id, SocketAddr::new(IpAddr::V4(ip), port)));
        }
    }
    out
}

fn parse_peer_values(data: &[u8]) -> Vec<SocketAddr> {
    let Some(mut pos) = find_subslice(data, b"6:valuesl").map(|i| i + 9) else {
        return Vec::new();
    };
    let mut out = Vec::new();
    while pos + 8 <= data.len() && data[pos] != b'e' {
        if &data[pos..pos + 2] != b"6:" {
            break;
        }
        let ip = Ipv4Addr::new(data[pos + 2], data[pos + 3], data[pos + 4], data[pos + 5]);
        let port = u16::from_be_bytes([data[pos + 6], data[pos + 7]]);
        if port > 0 && !ip.is_unspecified() && !ip.is_loopback() {
            out.push(SocketAddr::new(IpAddr::V4(ip), port));
        }
        pos += 8;
    }
    out
}

pub(super) fn parse_tracker_compact_peers(data: &[u8]) -> Vec<SocketAddr> {
    let Some(raw) = parse_bencode_bytes(data, b"5:peers") else {
        return Vec::new();
    };
    let mut out = Vec::new();
    for chunk in raw.chunks_exact(6) {
        let ip = Ipv4Addr::new(chunk[0], chunk[1], chunk[2], chunk[3]);
        let port = u16::from_be_bytes([chunk[4], chunk[5]]);
        if port > 0 && !ip.is_unspecified() && !ip.is_loopback() {
            out.push(SocketAddr::new(IpAddr::V4(ip), port));
        }
    }
    out
}
