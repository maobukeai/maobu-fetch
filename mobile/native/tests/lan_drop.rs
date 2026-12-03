#[path = "../src/lan_drop.rs"]
mod lan_drop;

use base64::Engine;
use serde_json::json;
use tokio::io::{AsyncReadExt, AsyncWriteExt};
use tokio::net::TcpListener;

fn sample_key() -> (String, [u8; 32]) {
    let raw = [0x42u8; 32];
    let encoded = base64::engine::general_purpose::URL_SAFE_NO_PAD.encode(raw);
    assert_eq!(encoded.len(), 43);
    (encoded, raw)
}

#[test]
fn hmac_sha256_matches_rfc4231_vectors() {
    // RFC 4231 Test Case 1
    let key1 = [0x0bu8; 20];
    assert_eq!(
        lan_drop::hmac_sha256_hex(&key1, b"Hi There"),
        "b0344c61d8db38535ca8afceaf0bf12b881dc200c9833da726e9376c2e32cff7"
    );
    // RFC 4231 Test Case 2
    assert_eq!(
        lan_drop::hmac_sha256_hex(b"Jefe", b"what do ya want for nothing?"),
        "5bdcc146bf60754e6a042426089575c75a003f089d2739839dec58b964ec3843"
    );
    // Empty body SHA-256 constant matches protocol spec
    assert_eq!(
        lan_drop::sha256_hex(b""),
        "e3b0c44298fc1c149afbf4c8996fb92427ae41e4649b934ca495991b7852b855"
    );
}

#[test]
fn parse_uri_accepts_rfc1918_and_rejects_ssrf_and_bridge_port() {
    let (key, key_bytes) = sample_key();
    for valid_ip in ["192.168.1.24", "10.0.2.2", "172.16.0.9", "172.31.255.254"] {
        let uri = format!("maobu-lan://v1?addr={valid_ip}:41234&k={key}");
        let parsed = lan_drop::parse_uri(&uri).expect("valid RFC1918 URI should succeed");
        assert_eq!(parsed.host, valid_ip);
        assert_eq!(parsed.port, 41234);
        assert_eq!(parsed.addr, format!("{valid_ip}:41234"));
        assert_eq!(parsed.key_bytes, key_bytes);
    }

    // Reject loopback, public, link-local, CGNAT, 0.0.0.0, hostname, IPv6, port 17433, low port
    for bad in [
        format!("maobu-lan://v1?addr=127.0.0.1:41234&k={key}"),
        format!("maobu-lan://v1?addr=0.0.0.0:41234&k={key}"),
        format!("maobu-lan://v1?addr=169.254.169.254:41234&k={key}"),
        format!("maobu-lan://v1?addr=8.8.8.8:41234&k={key}"),
        format!("maobu-lan://v1?addr=100.64.0.1:41234&k={key}"),
        format!("maobu-lan://v1?addr=172.32.0.1:41234&k={key}"),
        format!("maobu-lan://v1?addr=localhost:41234&k={key}"),
        format!("maobu-lan://v1?addr=[::1]:41234&k={key}"),
        format!("maobu-lan://v1?addr=192.168.1.24:17433&k={key}"),
        format!("maobu-lan://v1?addr=192.168.1.24:80&k={key}"),
        format!("http://v1?addr=192.168.1.24:41234&k={key}"),
        format!("maobu-lan://v2?addr=192.168.1.24:41234&k={key}"),
        "maobu-lan://v1?addr=192.168.1.24:41234&k=short".to_owned(),
    ] {
        assert!(lan_drop::parse_uri(&bad).is_err(), "expected rejection for {bad}");
    }
}

#[test]
fn validate_links_enforces_schemes_dedup_and_bounds() {
    let links = vec![
        " https://example.com/a.mp4 ".to_owned(),
        "https://example.com/a.mp4".to_owned(),
        "magnet:?xt=urn:btih:0123456789abcdef0123456789abcdef01234567".to_owned(),
        "tg://resolve?domain=maobu".to_owned(),
    ];
    let clean = lan_drop::validate_links(&links).expect("allowed links should pass");
    assert_eq!(clean.len(), 3);

    for bad in [
        "file:///etc/passwd",
        "javascript:alert(1)",
        "javascript:https://example.com/inject",
        "ftp://example.com/a",
        "https://example.com/a\r\nb",
        "magnet:?dn=missing_xt_param",
    ] {
        assert!(lan_drop::validate_links(&[bad.to_owned()]).is_err(), "expected rejection for {bad}");
    }

    let mixed = vec![
        "复制这段内容打开百度网盘 链接：https://pan.baidu.com/s/1abcXYZ，提取码：abcd".to_owned(),
        "链接:https://en.wikipedia.org/wiki/Rust_(programming_language)。".to_owned(),
        "(https://example.com/a.mp4) magnet:?dn=Film&xt=urn:btih:0123456789abcdef0123456789abcdef01234567".to_owned(),
        "https://example.com/a.mp4。".to_owned(),
    ];
    let extracted = lan_drop::validate_links(&mixed).expect("mixed share text should extract valid links");
    assert_eq!(
        extracted,
        vec![
            "https://pan.baidu.com/s/1abcXYZ",
            "https://en.wikipedia.org/wiki/Rust_(programming_language)",
            "https://example.com/a.mp4",
            "magnet:?dn=Film&xt=urn:btih:0123456789abcdef0123456789abcdef01234567",
        ]
    );

    let too_many: Vec<String> = (0..31).map(|i| format!("https://example.com/{i}")).collect();
    assert!(lan_drop::validate_links(&too_many).is_err());

    let too_long = format!("https://example.com/{}", "a".repeat(4096));
    assert!(lan_drop::validate_links(&[too_long]).is_err());
}

async fn read_http_request(socket: &mut tokio::net::TcpStream) -> (String, Vec<(String, String)>, Vec<u8>) {
    let mut buf = Vec::new();
    let mut chunk = [0u8; 4096];
    let header_end = loop {
        let n = socket.read(&mut chunk).await.unwrap();
        assert!(n > 0);
        buf.extend_from_slice(&chunk[..n]);
        if let Some(pos) = buf.windows(4).position(|w| w == b"\r\n\r\n") {
            break pos;
        }
    };
    let head = String::from_utf8_lossy(&buf[..header_end]).into_owned();
    let mut lines = head.split("\r\n");
    let request_line = lines.next().unwrap().to_owned();
    let mut headers = Vec::new();
    let mut content_len = 0usize;
    for line in lines {
        if let Some((k, v)) = line.split_once(':') {
            let key = k.trim().to_ascii_lowercase();
            let val = v.trim().to_owned();
            if key == "content-length" {
                content_len = val.parse().unwrap_or(0);
            }
            headers.push((key, val));
        }
    }
    let mut body = buf[header_end + 4..].to_vec();
    while body.len() < content_len {
        let n = socket.read(&mut chunk).await.unwrap();
        assert!(n > 0);
        body.extend_from_slice(&chunk[..n]);
    }
    (request_line, headers, body)
}

#[tokio::test]
async fn pull_and_push_sign_requests_verify_hmac_and_filter_responses() {
    let (key, key_bytes) = sample_key();
    let listener = TcpListener::bind("127.0.0.1:0").await.unwrap();
    let port = listener.local_addr().unwrap().port();
    let target = lan_drop::test_loopback_target(port, &key).unwrap();

    let server = tokio::spawn(async move {
        // 1) Handle GET /v1/drop
        let (mut sock, _) = listener.accept().await.unwrap();
        let (line, headers, body) = read_http_request(&mut sock).await;
        assert_eq!(line, "GET /v1/drop HTTP/1.1");
        assert!(body.is_empty());
        let ts: u64 = headers.iter().find(|(k, _)| k == "x-maobu-drop-ts").unwrap().1.parse().unwrap();
        let nonce = headers.iter().find(|(k, _)| k == "x-maobu-drop-nonce").unwrap().1.clone();
        let sig = headers.iter().find(|(k, _)| k == "x-maobu-drop-sig").unwrap().1.clone();
        assert!(nonce.len() >= 16 && nonce.len() <= 64);
        assert_eq!(sig, lan_drop::sign_request(&key_bytes, "GET", "/v1/drop", ts, &nonce, b""));
        let resp_json = json!({
            "device": "Win11-PC",
            "links": ["https://example.com/video.mp4", "javascript:alert(1)", "magnet:?xt=urn:btih:abcdef"],
            "expires_at": ts + 300
        })
        .to_string();
        let resp = format!(
            "HTTP/1.1 200 OK\r\nContent-Type: application/json\r\nContent-Length: {}\r\nConnection: close\r\n\r\n{}",
            resp_json.len(),
            resp_json
        );
        sock.write_all(resp.as_bytes()).await.unwrap();

        // 2) Handle POST /v1/drop
        let (mut sock, _) = listener.accept().await.unwrap();
        let (line, headers, body) = read_http_request(&mut sock).await;
        assert_eq!(line, "POST /v1/drop HTTP/1.1");
        let ts: u64 = headers.iter().find(|(k, _)| k == "x-maobu-drop-ts").unwrap().1.parse().unwrap();
        let nonce = headers.iter().find(|(k, _)| k == "x-maobu-drop-nonce").unwrap().1.clone();
        let sig = headers.iter().find(|(k, _)| k == "x-maobu-drop-sig").unwrap().1.clone();
        assert_eq!(sig, lan_drop::sign_request(&key_bytes, "POST", "/v1/drop", ts, &nonce, &body));
        let received: serde_json::Value = serde_json::from_slice(&body).unwrap();
        assert_eq!(received["device"], "Pixel-9");
        assert_eq!(received["links"].as_array().unwrap().len(), 1);
        let resp_json = json!({ "accepted": 1, "device": "Win11-PC" }).to_string();
        let resp = format!(
            "HTTP/1.1 200 OK\r\nContent-Type: application/json\r\nContent-Length: {}\r\nConnection: close\r\n\r\n{}",
            resp_json.len(),
            resp_json
        );
        sock.write_all(resp.as_bytes()).await.unwrap();

        // 3) Handle 410 Gone error response
        let (mut sock, _) = listener.accept().await.unwrap();
        let _ = read_http_request(&mut sock).await;
        let err_json = json!({ "error": "会话已过期" }).to_string();
        let resp = format!(
            "HTTP/1.1 410 Gone\r\nContent-Type: application/json\r\nContent-Length: {}\r\nConnection: close\r\n\r\n{}",
            err_json.len(),
            err_json
        );
        sock.write_all(resp.as_bytes()).await.unwrap();
    });

    let pulled = lan_drop::send_pull(&target).await.unwrap();
    assert_eq!(pulled["device"], "Win11-PC");
    // javascript: link from peer must be stripped!
    assert_eq!(
        pulled["links"],
        json!(["https://example.com/video.mp4", "magnet:?xt=urn:btih:abcdef"])
    );

    let pushed = lan_drop::send_push(
        &target,
        &["https://example.com/from-phone.zip".to_owned()],
        "Pixel-9",
    )
    .await
    .unwrap();
    assert_eq!(pushed["accepted"], 1);
    assert_eq!(pushed["device"], "Win11-PC");

    let expired = lan_drop::send_pull(&target).await.unwrap_err();
    assert!(expired.contains("会话已过期"));

    server.await.unwrap();
}

#[tokio::test]
async fn dispatch_blocks_loopback_and_public_targets() {
    let (key, _) = sample_key();
    let err = lan_drop::dispatch(
        "lan_drop_pull",
        &json!({ "addr": "127.0.0.1:41234", "key": key }),
    )
    .await
    .unwrap_err();
    assert!(err.contains("回环"));

    let err_pub = lan_drop::dispatch(
        "lan_drop_push",
        &json!({ "addr": "1.1.1.1:41234", "key": key, "links": ["https://example.com/a"] }),
    )
    .await
    .unwrap_err();
    assert!(err_pub.contains("私有 IPv4"));
}
