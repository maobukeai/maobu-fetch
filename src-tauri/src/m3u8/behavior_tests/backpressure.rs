use super::*;
use std::sync::atomic::{AtomicBool, AtomicUsize, Ordering};
use tokio::time::{sleep, timeout, Instant};

fn retry_after(status: u16, seconds: &str) -> Reply {
    let mut reply = Reply::ok([]);
    reply.status = status;
    reply.headers.push(("Retry-After".into(), seconds.into()));
    reply
}

#[tokio::test]
async fn byte_range_retries_after_server_hold_without_counting_an_active_connection() {
    let attempts = Arc::new(AtomicUsize::new(0));
    let count = attempts.clone();
    let fixture = Fixture::start(move |request| {
        if request.path == "/list.m3u8" {
            return Reply::ok("#EXTM3U\n#EXT-X-BYTERANGE:4@4\n#EXTINF:1,\nblob\n#EXT-X-ENDLIST\n");
        }
        assert_eq!(
            request.headers.get("range").map(String::as_str),
            Some("bytes=4-7")
        );
        if count.fetch_add(1, Ordering::Relaxed) == 0 {
            return retry_after(429, "1");
        }
        let mut reply = Reply::ok(b"WXYZ");
        reply.status = 206;
        reply
            .headers
            .push(("Content-Range".into(), "bytes 4-7/8".into()));
        reply
    })
    .await;
    let dir = tempfile::tempdir().unwrap();
    let path = output(&dir);
    let mut opts = options(&fixture.url, CancellationToken::new());
    opts.http.retries = 1;
    let started = Instant::now();
    let transfer = download(&opts, &path);
    let inspect = async {
        while attempts.load(Ordering::Relaxed) == 0 {
            sleep(Duration::from_millis(10)).await;
        }
        sleep(Duration::from_millis(500)).await;
        assert_eq!(fixture.count("GET", "/blob"), 1);
        assert_eq!(
            opts.http
                .progress
                .active_connections
                .load(Ordering::Relaxed),
            0
        );
    };
    let (result, _) = timeout(Duration::from_secs(5), async {
        tokio::join!(transfer, inspect)
    })
    .await
    .unwrap();
    result.unwrap();
    assert!(started.elapsed() >= Duration::from_secs(1));
    assert_eq!(fixture.count("GET", "/blob"), 2);
    assert_eq!(read_output(&path).await, b"WXYZ");
}

#[tokio::test]
async fn transient_head_failure_preserves_the_verified_segment_and_journal() {
    let unavailable = Arc::new(AtomicBool::new(false));
    let head_fails = unavailable.clone();
    let fixture = Fixture::start(move |request| {
        if request.path == "/list.m3u8" {
            return Reply::ok(vod(&["blob"]));
        }
        if request.method == "HEAD" && head_fails.load(Ordering::Relaxed) {
            return retry_after(503, "1");
        }
        Reply::etag(b"stable media", "\"stable\"")
    })
    .await;
    let dir = tempfile::tempdir().unwrap();
    let path = output(&dir);
    let opts = options(&fixture.url, CancellationToken::new());
    download(&opts, &path).await.unwrap();
    let part = resume::segment_part_path(&path, 0);
    let journal = resume::journal_path(&path);
    let saved_journal = read_output(&journal).await;
    unavailable.store(true, Ordering::Relaxed);
    let error = download(&opts, &path).await.unwrap_err();
    assert!(error.starts_with("HTTP_BACKPRESSURE:"), "{error}");
    assert_eq!(read_output(&journal).await, saved_journal);
    assert_eq!(read_output(&part).await, b"stable media");
    assert_eq!(fixture.count("GET", "/blob"), 1);
    unavailable.store(false, Ordering::Relaxed);
    let started = Instant::now();
    download(&opts, &path).await.unwrap();
    assert!(started.elapsed() >= Duration::from_millis(900));
    assert_eq!(fixture.count("HEAD", "/blob"), 2);
    assert_eq!(fixture.count("GET", "/blob"), 1);
    assert_eq!(read_output(&path).await, b"stable media");
}

#[tokio::test]
async fn pause_cancels_cooldown_without_retrying_or_publishing() {
    let fixture = Fixture::start(|request| {
        if request.path == "/list.m3u8" {
            return Reply::ok(vod(&["blob"]));
        }
        retry_after(503, "30")
    })
    .await;
    let dir = tempfile::tempdir().unwrap();
    let path = output(&dir);
    let cancel = CancellationToken::new();
    let mut opts = options(&fixture.url, cancel.clone());
    opts.http.retries = 2;
    let pause = async {
        while fixture.count("GET", "/blob") == 0 {
            sleep(Duration::from_millis(10)).await;
        }
        sleep(Duration::from_millis(500)).await;
        cancel.cancel();
    };
    let (result, _) = timeout(Duration::from_secs(5), async {
        tokio::join!(download(&opts, &path), pause)
    })
    .await
    .unwrap();
    assert_eq!(result.unwrap_err(), "任务已暂停");
    assert_eq!(
        opts.http
            .progress
            .active_connections
            .load(Ordering::Relaxed),
        0
    );
    assert_eq!(fixture.count("GET", "/blob"), 1);
    assert!(!path.exists());
}

#[tokio::test]
async fn long_retry_after_surfaces_without_more_playlist_requests() {
    let fixture = Fixture::start(|_| retry_after(503, "7200")).await;
    let dir = tempfile::tempdir().unwrap();
    let mut opts = options(&fixture.url, CancellationToken::new());
    opts.http.retries = 2;
    let result = timeout(Duration::from_secs(3), download(&opts, &output(&dir)))
        .await
        .unwrap();
    assert!(result.unwrap_err().starts_with("HTTP_RETRY_DEFERRED:"));
    assert_eq!(fixture.count("GET", "/list.m3u8"), 1);
}
