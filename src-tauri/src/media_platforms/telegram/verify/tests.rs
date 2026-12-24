use super::*;
use std::sync::{
    atomic::{AtomicUsize, Ordering},
    Arc,
};
use tokio::{
    io::{AsyncReadExt, AsyncWriteExt},
    net::TcpListener,
    task::JoinHandle,
};

struct ProbeFixture {
    url: Url,
    calls: Arc<AtomicUsize>,
    server: JoinHandle<()>,
}

impl ProbeFixture {
    async fn start(replies: Vec<Vec<u8>>) -> Self {
        let listener = TcpListener::bind("127.0.0.1:0").await.unwrap();
        let url = Url::parse(&format!(
            "http://{}/attachment",
            listener.local_addr().unwrap()
        ))
        .unwrap();
        let calls = Arc::new(AtomicUsize::new(0));
        let call_counter = Arc::clone(&calls);
        let server = tokio::spawn(async move {
            while let Ok((mut stream, _)) = listener.accept().await {
                let mut request = Vec::new();
                while request.len() < 4096 && !request.ends_with(b"\r\n\r\n") {
                    request.push(stream.read_u8().await.unwrap());
                }
                let request = String::from_utf8(request).unwrap().to_ascii_lowercase();
                assert!(request.starts_with("get /attachment http/"));
                assert!(request.contains("\r\nrange: bytes=0-31\r\n"));
                assert!(request.contains("\r\naccept-encoding: identity\r\n"));
                let index = call_counter.fetch_add(1, Ordering::Relaxed);
                let reply = replies
                    .get(index)
                    .unwrap_or_else(|| replies.last().unwrap());
                stream.write_all(reply).await.unwrap();
                stream.shutdown().await.unwrap();
            }
        });
        Self { url, calls, server }
    }

    async fn probe(&self) -> Result<VerifiedPrefix, ProbeFailure> {
        probe_prefix(
            &Self::client(),
            &self.url,
            ProbeKind::Attachment(Kind::Video),
            None,
            loopback_origin,
        )
        .await
    }

    async fn probe_public_video(&self) -> Result<(Option<u64>, &'static str), ProbeFailure> {
        public_video(&Self::client(), &self.url, loopback_origin).await
    }

    fn client() -> Client {
        Client::builder()
            .no_proxy()
            .redirect(reqwest::redirect::Policy::none())
            .build()
            .unwrap()
    }

    fn attempts(&self) -> usize {
        self.calls.load(Ordering::Relaxed)
    }
}

impl Drop for ProbeFixture {
    fn drop(&mut self) {
        self.server.abort();
    }
}

fn loopback_origin(url: &Url) -> bool {
    url.scheme() == "http" && url.host_str() == Some("127.0.0.1")
}

fn response(status: &str, headers: &str, length: usize, body: &[u8]) -> Vec<u8> {
    let mut result = format!(
        "HTTP/1.1 {status}\r\nConnection: close\r\nContent-Length: {length}\r\n{headers}\r\n"
    )
    .into_bytes();
    result.extend_from_slice(body);
    result
}

fn valid_range() -> Vec<u8> {
    let mut prefix = [0; 32];
    prefix[..12].copy_from_slice(b"\0\0\0\x18ftypqt  ");
    response(
        "206 Partial Content",
        "Content-Type: video/quicktime\r\nContent-Range: bytes 0-31/3885444\r\n",
        32,
        &prefix,
    )
}

fn public_video_range() -> Vec<u8> {
    let mut prefix = [0; 32];
    prefix[..12].copy_from_slice(b"\0\0\0\x18ftypisom");
    response(
        "206 Partial Content",
        "Content-Type: video/mp4\r\nContent-Range: bytes 0-31/1512423\r\n",
        32,
        &prefix,
    )
}

#[tokio::test]
async fn retries_temporary_gateway_and_truncated_body_once() {
    let bad_gateway = response("503 Service Unavailable", "", 0, &[]);
    let mut truncated = valid_range();
    truncated.truncate(truncated.len() - 22);
    for first in [bad_gateway, truncated] {
        let fixture = ProbeFixture::start(vec![first, valid_range()]).await;
        let verified = fixture.probe().await.unwrap();
        assert_eq!(verified.size, Some(3_885_444));
        assert_eq!(verified.extension, "mov");
        assert_eq!(fixture.attempts(), 2);
    }
    let fixture = ProbeFixture::start(vec![response("504 Gateway Timeout", "", 0, &[])]).await;
    assert_eq!(fixture.probe().await.unwrap_err(), ProbeFailure::Temporary);
    assert_eq!(fixture.attempts(), 2);
}

#[tokio::test]
async fn never_retries_access_refusal_cooldown_or_invalid_range() {
    let malformed = response(
        "206 Partial Content",
        "Content-Type: video/quicktime\r\nContent-Range: bytes 1-32/3885444\r\n",
        32,
        &[0; 32],
    );
    let invalid_signature = response(
        "206 Partial Content",
        "Content-Type: video/quicktime\r\nContent-Range: bytes 0-31/3885444\r\n",
        32,
        &[0; 32],
    );
    let blocked = [
        (
            response("403 Forbidden", "", 0, &[]),
            ProbeFailure::Rejected,
        ),
        (
            response("404 Not Found", "", 0, &[]),
            ProbeFailure::Rejected,
        ),
        (
            response("429 Too Many Requests", "", 0, &[]),
            ProbeFailure::RetryLater,
        ),
        (
            response("503 Service Unavailable", "Retry-After: 15\r\n", 0, &[]),
            ProbeFailure::RetryLater,
        ),
        (malformed, ProbeFailure::Rejected),
        (invalid_signature, ProbeFailure::Rejected),
    ];
    for (reply, expected) in blocked {
        let fixture = ProbeFixture::start(vec![reply, valid_range()]).await;
        assert_eq!(fixture.probe().await.unwrap_err(), expected);
        assert_eq!(fixture.attempts(), 1);
    }
}

#[tokio::test]
async fn public_video_recovers_from_a_failed_first_probe() {
    let mut truncated = public_video_range();
    truncated.truncate(truncated.len() - 12);
    let unavailable = response("503 Service Unavailable", "", 0, &[]);
    for first in [unavailable.clone(), truncated] {
        let fixture = ProbeFixture::start(vec![first, public_video_range()]).await;
        assert_eq!(
            fixture.probe_public_video().await,
            Ok((Some(1_512_423), "mp4"))
        );
        assert_eq!(fixture.attempts(), 2);
    }
    let fixture = ProbeFixture::start(vec![unavailable]).await;
    assert_eq!(
        fixture.probe_public_video().await,
        Err(ProbeFailure::Temporary)
    );
    assert_eq!(fixture.attempts(), 2);
}

#[tokio::test]
async fn public_video_respects_cooldowns_and_its_existing_format_policy() {
    let short = response(
        "206 Partial Content",
        "Content-Type: video/mp4\r\nContent-Range: bytes 0-11/1512423\r\n",
        12,
        b"\0\0\0\x18ftypisom",
    );
    for (reply, failure) in [
        (
            response("503 Service Unavailable", "Retry-After: 15\r\n", 0, &[]),
            ProbeFailure::RetryLater,
        ),
        (valid_range(), ProbeFailure::Rejected),
        (short, ProbeFailure::Rejected),
    ] {
        let fixture = ProbeFixture::start(vec![reply, public_video_range()]).await;
        assert_eq!(fixture.probe_public_video().await, Err(failure));
        assert_eq!(fixture.attempts(), 1);
    }
}
