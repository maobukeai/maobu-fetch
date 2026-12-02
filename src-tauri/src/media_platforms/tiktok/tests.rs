use super::*;

fn document(post: Value) -> String {
    format!(
        r#"<script type="application/json" id="__UNIVERSAL_DATA_FOR_REHYDRATION__">{}</script>"#,
        json!({"__DEFAULT_SCOPE__":{"webapp.video-detail":{"statusCode":0,"itemInfo":{"itemStruct":post}}}})
    )
}

fn video() -> Value {
    let size = json!({"Width":576,"Height":1024,"DataSize":"5076682","FileHash":"original",
        "UrlList":["https://v16-webapp-prime.us.tiktok.com/video/demo","https://www.tiktok.com/aweme/v1/play/?id=a",
            "https://www.tiktok.com.example.org/media","https://user@v16.tiktokcdn-us.com/media","http://v16.tiktokcdn-us.com/media"]});
    json!({"id":"42","desc":"Test","video":{"id":"42","PlayAddrStruct":size,"bitrateInfo":[
        {"Bitrate":1895168,"CodecType":"h264","PlayAddr":size},
        {"Bitrate":668450,"CodecType":"h265_hvc1","PlayAddr":{"Width":576,"Height":1024,"FileHash":"other","DataSize":1790611,
            "UrlList":["https://v16.tiktokcdn-us.com/other"]}}]}})
}

#[test]
fn retains_own_variants_and_scopes_official_sources() {
    let parsed = parse(&document(video()), "42").unwrap().unwrap();
    assert_eq!(parsed.variants.len(), 2);
    let row = &parsed.variants[0];
    assert_eq!(
        (row.width, row.height, row.bitrate, row.bytes),
        (576, 1024, 1895168, Some(5076682))
    );
    assert_eq!(row.urls.len(), 2);
    assert_eq!(row.urls[0].host_str(), Some("www.tiktok.com"));
    assert!(row.label().contains("H.264"));
    assert!(parse(&document(video()), "43").unwrap().is_none());
}

#[test]
fn does_not_offer_gallery_private_drm_or_other_posts() {
    let mut target = video();
    target["imagePost"] = json!({"images":[{}]});
    assert!(parse(&document(target), "42").unwrap().is_none());
    let mut target = video();
    target["privateItem"] = json!(true);
    assert!(matches!(parse(&document(target),"42"),Err(reason) if reason==ACCESS));
    let mut target = video();
    target["video"]["bitrateInfo"][0]["drm"] = json!(true);
    assert!(matches!(parse(&document(target),"42"),Err(reason) if reason==DRM));
    let mut target = video();
    target["video"]["id"] = json!("77");
    assert!(parse(&document(target), "42").unwrap().is_none());
}

#[test]
fn playback_redirects_cannot_leave_platform_media() {
    for raw in [
        "https://tiktokcdn-us.com.attacker.test/f",
        "https://www.tiktok.com/@me/video/1",
        "http://v1.tiktokcdn.com/f",
        "https://v1.tiktokcdn.com:444/f",
        "https://viewer@v1.tiktokcdn.com/f",
    ] {
        assert!(!media(&Url::parse(raw).unwrap()));
    }
    assert!(media(
        &Url::parse("https://v16m-default.tiktokcdn-us.com/video/sample").unwrap()
    ));
    assert_eq!(
        post_id(&Url::parse("https://www.tiktok.com/@creator/video/123?lang=en").unwrap()),
        Some("123")
    );
}

#[test]
fn gallery_uses_only_original_photos_and_retains_order() {
    let mut target = video();
    let photo = |name: &str| json!({"imageWidth":2160,"imageHeight":2880,"imageURL":{"urlList":[format!("https://p16.tiktokcdn-us.com/{name}")] }});
    target["imagePost"] = json!({"images":[photo("one"),photo("two")],"cover":photo("cover"),"shareCover":photo("cover")});
    let parsed = parse(&document(target.clone()), "42").unwrap().unwrap();
    assert_eq!(parsed.photos.len(), 2);
    assert!(parsed.variants.is_empty());
    target["imagePost"]["images"][1] = photo("missing");
    target["imagePost"]["images"][1]["imageURL"]["urlList"] =
        json!(["https://outside.invalid/foreign"]);
    assert!(parse(&document(target), "42").unwrap().is_none());
    assert_eq!(
        post_id(&Url::parse("https://www.tiktok.com/@creator/photo/123").unwrap()),
        Some("123")
    );
}
