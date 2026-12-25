use super::*;
use serde_json::json;
use tokio::io::{AsyncReadExt, AsyncWriteExt};

const POST: &str = "1349794411333394432";

#[test]
fn default_lookup_accepts_only_a_post_on_an_x_or_twitter_page() {
    for page in [
        format!("https://x.com/user/status/{POST}?tracking=private"),
        format!("https://mobile.twitter.com/i/web/status/{POST}/video/1"),
    ] {
        assert_eq!(post_id(&page).as_deref(), Some(POST));
    }
    for page in [
        "https://example.com/x/status/20",
        "https://x.com:9999/u/status/20",
        "https://u@x.com/u/status/20",
        "https://x.com/u/status/20abc",
        "https://t.co/u/status/20",
        "https://x.com/i/spaces/20",
        "https://x.com/u/status/20/video/no",
    ] {
        assert!(post_id(page).is_none());
    }
}

fn payload(all: Value) -> Value {
    json!({"code": 200, "tweet": {"id": POST, "media": {"all": all}}})
}

fn video() -> Value {
    let variant = |pixels: &str, rate| {
        json!({
            "url":format!("https://video.twimg.com/amplify_video/345/vid/{pixels}/file.mp4"),
            "bitrate":rate,"container":"mp4","codec":"h264"
        })
    };
    let variants = json!([
        variant("480x270",256000),variant("1922x1080",10368000),variant("1280x720",2176000),
        variant("640x360",832000),{"url":"https://video.twimg.com/amplify_video/345/pl/master.m3u8"}
    ]);
    json!({"id":"345","type":"video","url":variants[1]["url"],"width":1922,"height":1080,
           "formats":variants,"variants":variants,"duration":20.2})
}

fn photo() -> Value {
    json!({"type":"photo","id":"444","url":"https://pbs.twimg.com/media/file.jpg?name=orig","width":640,"height":480})
}

#[test]
fn vxtwitter_fallback_parses_own_media_and_enforces_security_boundaries() {
    let body = json!({
        "tweetID": POST,
        "text": "Demo clip https://t.co/abc",
        "possibly_sensitive": false,
        "media_extended": [
            {
                "id_str": "13_345",
                "type": "video",
                "url": "https://video.twimg.com/amplify_video/345/vid/1280x720/file.mp4",
                "size": {"width": 1280, "height": 720},
                "duration_millis": 15200
            },
            {
                "type": "image",
                "url": "https://pbs.twimg.com/media/pic.jpg?name=orig",
                "size": {"width": 800, "height": 600}
            }
        ],
        "qrt": {
            "media_extended": [{"type": "image", "url": "https://pbs.twimg.com/media/quoted.jpg"}]
        }
    });
    let parsed = parse_vxtwitter(&body, POST).unwrap();
    assert_eq!(parsed.media_type, MediaType::Mixed);
    assert_eq!(parsed.formats.len(), 2);
    assert_eq!(parsed.formats[0].width, Some(1280));
    assert_eq!(parsed.formats[0].height, Some(720));
    assert_eq!(parsed.formats[1].image_url.as_deref(), Some("https://pbs.twimg.com/media/pic.jpg?name=orig"));
    assert!(parse_vxtwitter(&body, "999").is_err());

    let mut sensitive = body.clone();
    sensitive["possibly_sensitive"] = json!(true);
    let sensitive_parsed = parse_vxtwitter(&sensitive, POST).unwrap();
    assert_eq!(sensitive_parsed.formats.len(), 2);

    let mut tombstone = body.clone();
    tombstone["tombstone"] = json!({"text": "Unavailable"});
    assert!(parse_vxtwitter(&tombstone, POST).unwrap_err().starts_with("MEDIA_ACCESS_REQUIRED:"));

    let mut protected = body.clone();
    protected["isProtected"] = json!(true);
    assert!(parse_vxtwitter(&protected, POST).unwrap_err().starts_with("MEDIA_ACCESS_REQUIRED:"));

    let mut drm = body;
    drm["media_extended"][0]["has_drm"] = json!(true);
    assert!(parse_vxtwitter(&drm, POST).unwrap_err().contains("DRM"));
}

#[test]
fn fxembed_accepts_media_key_prefixed_video_id_and_rejects_mismatch() {
    let valid = payload(json!([{
        "id": "13_345",
        "type": "video",
        "url": "https://video.twimg.com/amplify_video/345/vid/1280x720/file.mp4",
        "width": 1280,
        "height": 720
    }]));
    let parsed = parse(&valid, POST).unwrap();
    assert_eq!(parsed.formats.len(), 1);
    let wrong = payload(json!([{
        "id": "13_999",
        "type": "video",
        "url": "https://video.twimg.com/amplify_video/345/vid/1280x720/file.mp4"
    }]));
    assert!(parse(&wrong, POST).is_err());
}

#[test]
fn sends_only_numeric_status_id() {
    assert_eq!(
        endpoint(POST).unwrap().as_str(),
        format!("https://api.fxtwitter.com/status/{POST}")
    );
    for bad in [
        "",
        "0",
        "01",
        "１２３",
        "1?token=x",
        "../123",
        "https://x.com/s/status/123",
        "123456789012345678901",
    ] {
        assert!(endpoint(bad).is_err(), "{bad}");
    }
}

#[test]
fn offers_actual_qualities_once_and_keeps_attachments_separate() {
    let mut data = payload(json!([video(), photo()]));
    data["tweet"]["media"]["videos"] = json!([video()]);
    data["tweet"]["quote"] = json!({"media":{"all":[photo()]}});
    let picked = parse(&data, POST).unwrap();
    assert_eq!(picked.media_type, MediaType::Mixed);
    assert_eq!(picked.extractor.as_deref(), Some("FxEmbed"));
    assert_eq!(picked.formats.len(), 5);
    assert_eq!(
        picked.formats[..4]
            .iter()
            .map(|f| f.height.unwrap())
            .collect::<Vec<_>>(),
        [1080, 720, 360, 270]
    );
    let best = &picked.formats[0];
    assert_eq!(best.width, Some(1922));
    assert_eq!(best.bitrate_kbps, Some(10368.0));
    assert!(best.label.contains("1080p") && best.label.contains("1922×1080"));
    assert!(best.audio_unknown && !best.requires_ffmpeg);
    assert_eq!(picked.formats[4].id, "fx-2-1");
    assert!(picked.formats[4].image_url.is_some());
    assert_eq!(
        parse(&payload(json!([photo()])), POST).unwrap().media_type,
        MediaType::Gallery
    );
}

#[test]
fn rejects_foreign_media_even_inside_matching_post() {
    for source in [
        "http://video.twimg.com/amplify_video/345/vid/1280x720/x.mp4",
        "https://video.twimg.com.example/amplify_video/345/vid/1280x720/x.mp4",
        "https://video.twimg.com:444/amplify_video/345/vid/x.mp4",
        "https://token@video.twimg.com/amplify_video/345/vid/x.mp4",
        "https://video.twimg.com/amplify_video/999/vid/1280x720/x.mp4",
        "https://video.twimg.com/amplify_video/345/vid/x.mp4#other",
    ] {
        let data = payload(json!([{"type":"video","id":"345","formats":[{"url":source}]}]));
        assert!(parse(&data, POST).is_err(), "{source}");
    }
    let mut quoted = payload(json!([]));
    quoted["tweet"]["quote"] = json!({"media":{"all":[video()]}});
    assert!(parse(&quoted, POST).is_err());
    assert!(parse(&payload(json!([video()])), "1").is_err());
    let mut denied = payload(json!([video()]));
    denied["tweet"]["author"] = json!({"protected":true});
    assert!(parse(&denied, POST).is_err());
    denied["tweet"]["author"] = Value::Null;
    denied["tweet"]["media"]["all"][0]["formats"][0]["has_drm"] = json!(true);
    assert!(parse(&denied, POST).unwrap_err().contains("DRM"));
    denied["code"] = json!(403);
    assert!(parse(&denied, POST).unwrap_err().contains("权限"));
    let hls = payload(
        json!([{"type":"video","id":"345","url":"https://video.twimg.com/amplify_video/345/pl/master.m3u8"}]),
    );
    assert!(parse(&hls, POST).unwrap_err().contains("HLS"));
}

async fn serve(response: Vec<u8>) -> (Url, tokio::task::JoinHandle<String>) {
    let listener = tokio::net::TcpListener::bind(("127.0.0.1", 0))
        .await
        .unwrap();
    let url = Url::parse(&format!(
        "http://{}/status/{POST}",
        listener.local_addr().unwrap()
    ))
    .unwrap();
    let log = tokio::spawn(async move {
        let (mut tcp, _) = listener.accept().await.unwrap();
        let mut request = vec![0u8; 8192];
        let read = tcp.read(&mut request).await.unwrap();
        let _ = tcp.write_all(&response).await;
        String::from_utf8(request[..read].to_vec()).unwrap()
    });
    (url, log)
}

#[tokio::test]
async fn metadata_is_anonymous_bounded_and_does_not_follow_redirects() {
    let settings = AppSettings {
        proxy_mode: "none".into(),
        ..Default::default()
    };
    let (url,log)=serve(b"HTTP/1.1 302 Found\r\nLocation: http://127.0.0.1:1/not-permitted\r\nContent-Length: 0\r\n\r\n".to_vec()).await;
    let client = crate::media::metadata_client(&settings, url.as_str()).unwrap();
    assert!(request(&client, url).await.unwrap_err().contains("重定向"));
    let sent = log.await.unwrap().to_ascii_lowercase();
    assert!(sent.starts_with(&format!("get /status/{POST} http/1.1\r\n")));
    for header in [
        "\r\ncookie:",
        "\r\nauthorization:",
        "\r\nreferer:",
        "\r\norigin:",
    ] {
        assert!(!sent.contains(header), "{header}");
    }
    let mut chunked = format!(
        "HTTP/1.1 200 OK\r\nTransfer-Encoding: chunked\r\n\r\n{:x}\r\n",
        MAX_RESPONSE + 1
    )
    .into_bytes();
    chunked.resize(chunked.len() + MAX_RESPONSE + 1, b'A');
    chunked.extend_from_slice(b"\r\n0\r\n\r\n");
    let (url, log) = serve(chunked).await;
    assert!(request(&client, url).await.unwrap_err().contains("过大"));
    log.await.unwrap();
}

#[tokio::test]
#[ignore = "联网验证经用户点选的 FxEmbed 公开样本"]
async fn public_video_and_album() {
    let mut settings = AppSettings::default();
    if let Ok(proxy) = std::env::var("MAOBU_FXEMBED_TEST_PROXY") {
        settings.proxy_mode = "manual".into();
        settings.proxy_url = proxy;
    }
    let single = probe(POST, &settings).await.unwrap();
    assert_eq!(single.media_type, MediaType::Video);
    assert_eq!(
        single.formats.iter().map(|f| f.height).collect::<Vec<_>>(),
        [Some(720), Some(360), Some(270)]
    );
    let album = probe("894001459754180609", &settings).await.unwrap();
    assert_eq!(album.media_type, MediaType::Gallery);
    assert_eq!(album.formats.len(), 4);
}
