use super::*;
const SOURCE: &str = "https://www.douyin.com/video/7694589931460594953";
const CDN: &str = "https://v3-dy-o.zjcdn.com/media/file.mp4?signature=synthetic";
fn headers(referer: &str) -> HashMap<String, String> {
    HashMap::from([("Referer".to_owned(), referer.to_owned())])
}

#[test]
fn x_automatic_selection_and_retries_never_switch_attachments() {
    use serde_json::json;
    for extractor in ["FxEmbed", TWITTER_SYNDICATION_EXTRACTOR] {
        let mut probe: MediaProbeResult = serde_json::from_value(json!({
            "extractor": extractor, "title": "X", "subtitles": [], "drm": false, "episodes": [],
            "formats": [
                {"id":"fx-1-1", "label":"360p", "has_video":true, "has_audio":true},
                {"id":"fx-2-1", "label":"1080p", "has_video":true, "has_audio":true}
            ]
        }))
        .unwrap();
        let mut choice: MediaSelection = serde_json::from_value(json!({
            "extractor": extractor, "format_id": "fx-2-1", "subtitles": []
        }))
        .unwrap();
        assert!(ensure_x_attachment(&probe, None).is_err());
        assert!(ensure_x_attachment(&probe, Some(&choice)).is_ok());
        choice.extractor = None;
        assert!(ensure_x_attachment(&probe, Some(&choice)).is_err());
        choice.extractor = probe.extractor.clone();
        probe.formats[1].id = "fx-1-2".into();
        assert!(ensure_x_attachment(&probe, Some(&choice)).is_err());
        assert!(ensure_x_attachment(&probe, None).is_ok());
        probe.formats[0].id = "http-360".into();
        probe.formats[1].id = "http-1080".into();
        assert!(ensure_x_attachment(&probe, None).is_ok());
        probe.media_type = MediaType::Mixed;
        assert!(ensure_x_attachment(&probe, None).is_err());
    }
}

#[test]
fn direct_public_media_uses_each_sites_validated_target_and_fixed_headers() {
    for (extractor, address, referer) in [
        (
            "TikTokPublic",
            "https://v.tiktokcdn.com/video.mp4",
            "https://www.tiktok.com/",
        ),
        (
            "KuaishouPublic",
            "https://video.kwaicdn.com/video.mp4",
            "https://www.kuaishou.com/",
        ),
        (
            "XiguaPublic",
            "https://v3-xgwap.ixigua.com/vod/video.mp4",
            "https://m.ixigua.com/",
        ),
        (
            "WeiboPublic",
            "https://f.video.weibocdn.com/video.mp4",
            "https://m.weibo.cn/",
        ),
        (
            "TelegramPublic",
            "https://cdn4.telesco.pe/file/clip.mp4?token=fixture",
            "https://t.me/",
        ),
    ] {
        let (_, actual) = verified_public_headers(Some(extractor), address)
            .unwrap()
            .unwrap();
        assert_eq!(actual, referer);
        for invalid in [
            "https://external.example/video.mp4",
            "http://video.kwaicdn.com/video.mp4",
            "https://video.kwaicdn.com.example.test/video.mp4",
            "https://user@f.video.weibocdn.com/video.mp4",
            "https://cdn4.telesco.pe.example.test/file/clip.mp4",
        ] {
            assert!(verified_public_headers(Some(extractor), invalid).is_err());
        }
    }
    assert_eq!(
        verified_public_headers(Some("Youtube"), "https://example.test/clip"),
        Ok(None)
    );
}

#[test]
fn concrete_task_source_survives_automatically_injected_root_referer() {
    assert_eq!(
        probe_source(SOURCE, None, &headers("https://www.douyin.com/")),
        SOURCE
    );
}

#[test]
fn different_video_referer_never_replaces_selected_source() {
    for referer in [
        "https://www.douyin.com/video/7408129200156101907",
        "https://www.youtube.com/watch?v=YE7VzlLtp-4",
        "https://evil.example/?x=douyin.com",
    ] {
        assert_eq!(probe_source(SOURCE, None, &headers(referer)), SOURCE);
    }
    assert_eq!(
        probe_source("https://www.douyin.com/", None, &headers(SOURCE)),
        "https://www.douyin.com/"
    );
}

#[test]
fn known_cdn_can_restore_a_specific_page_from_the_matching_platform() {
    for (cdn, page) in [
        (CDN, SOURCE),
        ("https://v.example.douyinvod.com/file", SOURCE),
        (
            "https://upos.bilivideo.com/video",
            "https://www.bilibili.com/video/BV13x41117TL/?p=1",
        ),
        (
            "https://r1.googlevideo.com/videoplayback",
            "https://www.youtube.com/watch?v=YE7VzlLtp-4",
        ),
        (
            "https://v.tiktokv.com/file",
            "https://www.tiktok.com/@sample/video/7408129200156101907",
        ),
        (
            "https://video.twimg.com/ext_tw_video/1900123456789012345/pu/vid/avc1/1280x720/clip.mp4?tag=12",
            "https://x.com/sample_user/status/1900123456789012345",
        ),
        (
            "https://pbs.twimg.com/tweet_video/GsampleClip.mp4",
            "https://twitter.com/i/status/1900123456789012345",
        ),
    ] {
        assert_eq!(probe_source(cdn, None, &headers(page)), page);
    }
}

#[test]
fn twitter_cdn_detection_and_page_validation_reject_spoofed_or_non_status_urls() {
    assert!(is_direct_media_cdn(
        "https://video.twimg.com/ext_tw_video/1900123456789012345/pu/vid/1280x720/clip.mp4"
    ));
    assert!(is_direct_media_cdn(
        "https://pbs.twimg.com/media/Gsample.jpg"
    ));
    assert!(is_twitter_cdn(
        "https://video.twimg.com/amplify_video/2130702961865072640/vid/avc1/1080x1920/clip.mp4?tag=29"
    ));
    assert!(is_twitter_cdn("https://pbs.twimg.com/media/Gsample.jpg"));
    assert!(!is_twitter_cdn("https://v3-dy-o.zjcdn.com/media/file.mp4"));
    assert!(!is_twitter_cdn("https://video.twimg.com.evil.example/clip.mp4"));
    assert!(!is_direct_media_cdn(
        "https://x.com/sample_user/status/1900123456789012345"
    ));
    assert!(!is_direct_media_cdn(
        "https://video.twimg.com.evil.example/clip.mp4"
    ));
    assert!(!is_direct_media_cdn(
        "https://evil.example/video.twimg.com/clip.mp4"
    ));

    let cdn = "https://video.twimg.com/ext_tw_video/1900123456789012345/pu/vid/clip.mp4";
    for invalid_page in [
        "https://x.com/",
        "https://x.com/home",
        "https://x.com/sample_user/likes",
        "https://x.com/sample_user/status/not-a-number",
        "http://x.com/sample_user/status/1900123456789012345",
        "https://x.com.evil.example/sample_user/status/1900123456789012345",
        "https://user@x.com/sample_user/status/1900123456789012345",
        "https://www.youtube.com/watch?v=YE7VzlLtp-4",
    ] {
        assert_eq!(probe_source(cdn, Some(invalid_page), &HashMap::new()), cdn);
        assert_eq!(probe_source(cdn, None, &headers(invalid_page)), cdn);
    }
}

#[test]
fn recorded_source_identity_wins_over_a_different_valid_referer() {
    let other = "https://www.douyin.com/video/7408129200156101907";
    assert_eq!(probe_source(CDN, Some(SOURCE), &headers(other)), SOURCE);
}

#[test]
fn root_unrelated_path_userinfo_downgrade_and_foreign_origin_cannot_restore() {
    for referer in [
        "https://www.douyin.com/",
        "https://www.douyin.com/search/test",
        "https://www.douyin.com/redirect?url=https://www.douyin.com/video/7694589931460594953",
        "https://www.douyin.com.evil.example/video/7694589931460594953",
        "https://evil.example/?referer=https://www.douyin.com/video/7694589931460594953",
        "https://douyin.com@evil.example/video/7694589931460594953",
        "https://user:password@www.douyin.com/video/7694589931460594953",
        "https://www.douyin.com:8443/video/7694589931460594953",
        "http://www.douyin.com/video/7694589931460594953",
        "https://www.youtube.com/watch?v=YE7VzlLtp-4",
    ] {
        assert_eq!(probe_source(CDN, None, &headers(referer)), CDN);
    }
}

#[test]
fn cdn_domain_must_match_exactly_and_not_from_query_or_substring() {
    for source in [
        "https://evilzjcdn.com/file",
        "https://zjcdn.com.evil.example/file",
        "https://evil.example/file?source=zjcdn.com",
        "https://cdn.example/douyinvod.com/file",
    ] {
        assert_eq!(probe_source(source, None, &headers(SOURCE)), source);
    }
}

#[test]
fn aliases_accept_concrete_ids_and_never_a_nested_url_substring() {
    let page = "https://www.douyin.com/discover?modal_id=7694589931460594953";
    assert_eq!(probe_source(CDN, None, &headers(page)), page);
    let mut request = headers(SOURCE);
    request.insert(
        "referer".into(),
        "https://www.douyin.com/video/7408129200156101907".into(),
    );
    assert_eq!(probe_source(CDN, None, &request), CDN);
}

#[test]
fn malformed_sources_and_invalid_recorded_page_remain_safe() {
    assert_eq!(probe_source("invalid", None, &headers(SOURCE)), "invalid");
    assert_eq!(
        probe_source(CDN, Some("https://www.douyin.com/"), &HashMap::new()),
        CDN
    );
    assert_eq!(probe_source(CDN, None, &HashMap::new()), CDN);
}

#[test]
fn douyin_cdn_detection_covers_all_media_hosts_and_rejects_spoofs() {
    for valid in [
        "https://v26-web.douyinvod.com/video/tos/clip",
        "https://pull-flv-l26.douyincdn.com/live/stream.flv",
        "https://v3-dy-o.zjcdn.com/media/file.mp4",
        "https://v1.byteplusvod.com/video/clip.mp4",
        "https://sf1-cdn.ibytedtos.com/obj/video.mp4",
        "https://v1.bytecdn.cn/video.mp4",
        "https://v1.bytecdn.com/video.mp4",
        "https://v1.idouyinvod.com/video.mp4",
        "https://aweme.snssdk.com/aweme/v1/play/?video_id=1",
        "https://p3-sign.douyinpic.com/img.jpg",
        "https://p3.pstatp.com/video.mp4",
        "https://v1.amemv.com/video.mp4",
    ] {
        assert!(is_douyin_cdn(valid), "expected Douyin CDN: {valid}");
    }
    for invalid in [
        "https://evilzjcdn.com/file.mp4",
        "https://douyinvod.com.evil.example/file.mp4",
        "https://evil.example/douyincdn.com/file.mp4",
        "https://video.twimg.com/clip.mp4",
        "https://www.douyin.com/video/7694589931460594953",
    ] {
        assert!(!is_douyin_cdn(invalid), "rejected non-Douyin CDN: {invalid}");
    }
}
