use super::*;

const POST: &str = "1349794411333394432";
const VIDEO_URL: &str = "https://video.twimg.com/amplify_video/42/vid/1280x720/video.mp4?tag=14";

fn card_post() -> Value {
    let card = json!({
        "components":["media_1", "details_1"],
        "component_objects": {
            "media_1": {"type":"media", "data":{"id":"13_42"}},
            "details_1": {"type":"details", "data":{"id":"unused"}}
        },
        "media_entities": {
            "13_42": {"type":"video", "video_info":{"duration_millis":20500, "variants":[
                {"content_type":"application/x-mpegURL", "url":"https://video.twimg.com/amplify_video/42/pl/master.m3u8"},
                {"content_type":"video/mp4", "bitrate":2176000, "url": VIDEO_URL},
                {"content_type":"video/mp4", "bitrate":2176000, "url": VIDEO_URL},
                {"content_type":"video/mp4", "bitrate":10000000, "url":"https://video.twimg.com.example/video.mp4"}
            ]}},
            "unused": {"type":"video", "video_info":{"variants":[
                {"content_type":"video/mp4", "url":"https://video.twimg.com/unreferenced.mp4"}
            ]}}
        }
    });
    json!({"id_str":POST, "text":"Fixture", "card":{"binding_values":{"unified_card":{"string_value":card.to_string()}}}})
}

#[test]
fn syndication_token_computes_non_empty_base36_token() {
    let tok = syndication_token(POST);
    assert!(!tok.is_empty());
    assert_ne!(tok, "5");
    assert!(tok.bytes().all(|b| b.is_ascii_alphanumeric() && b != b'0'));
    assert_eq!(syndication_token("not-a-number"), "5");
}

#[test]
fn x_official_unified_card_returns_referenced_progressive_mp4() {
    let post = card_post();
    validate_response(&post, POST).unwrap();
    let result = convert_twitter_tweet_to_yt_dlp_json(&post).unwrap();
    let variants = result["formats"].as_array().unwrap();
    assert_eq!(variants.len(), 1);
    assert_eq!(variants[0]["url"], VIDEO_URL);
    assert_eq!(variants[0]["format_id"], "http-720");
    assert_eq!(variants[0]["tbr"], 2176);
    assert!(variants[0]["acodec"].is_null());
    assert_eq!(result["id"], POST);
    assert_eq!(result["duration"], 20.5);
}

#[test]
fn x_official_top_level_video_and_original_photos_use_own_cdn() {
    let mut post = json!({"video":{"variants":[{"type":"video/mp4", "src": VIDEO_URL}]}});
    let result = convert_twitter_tweet_to_yt_dlp_json(&post).unwrap();
    assert_eq!(result["formats"][0]["url"], VIDEO_URL);
    post["video"] = Value::Null;
    post["photos"] = json!([
        {"url":"https://evil.example/media/stolen.jpg"},
        {"url":"https://pbs.twimg.com/media/A?format=webp&name=small&name=large"}
    ]);
    let result = convert_twitter_tweet_to_yt_dlp_json(&post).unwrap();
    assert_eq!(result["_is_twitter_gallery"], true);
    assert_eq!(result["formats"].as_array().unwrap().len(), 1);
    assert_eq!(result["formats"][0]["ext"], "webp");
    assert_eq!(
        result["formats"][0]["url"],
        "https://pbs.twimg.com/media/A?format=webp&name=orig"
    );
}

#[test]
fn x_official_rejects_wrong_posts_permissions_and_drm() {
    assert!(validate_response(&card_post(), "42").is_err());
    assert_eq!(
        validate_response(&json!({"__typename":"TweetTombstone"}), POST).unwrap_err(),
        ACCESS_REQUIRED
    );
    let mut post = card_post();
    post["user"]["protected"] = json!(true);
    assert_eq!(validate_response(&post, POST).unwrap_err(), ACCESS_REQUIRED);
    for entry in [
        json!({"video_info":{"variants":[{"is_drm":true,"content_type":"video/mp4","url":VIDEO_URL}]}}),
        json!({"type":"video","has_drm":{}}),
    ] {
        post["mediaDetails"] = json!([entry]);
        assert!(convert_twitter_tweet_to_yt_dlp_json(&post)
            .unwrap_err()
            .starts_with("MEDIA_DRM_PROTECTED:"));
    }
    post["mediaDetails"] =
        json!([{"type":"video","ext_media_availability":{"status":"Unavailable"}}]);
    assert_eq!(
        convert_twitter_tweet_to_yt_dlp_json(&post).unwrap_err(),
        ACCESS_REQUIRED
    );
}

#[test]
fn x_official_rejects_restricted_variants_before_filtering_or_fallback() {
    for (field, flag) in [
        ("mediaAvailability", json!({"status":"Unavailable"})),
        ("ext_media_availability", json!({"status":"Restricted"})),
        ("sensitive_media_warning", json!({"adult_content":true})),
    ] {
        let allowed = json!({"content_type":"video/mp4","url":VIDEO_URL});
        let mut restricted = allowed.clone();
        restricted[field] = flag;
        let video = json!({"variants":[allowed, restricted]});
        let mut card = card_post();
        let raw = &mut card["card"]["binding_values"]["unified_card"]["string_value"];
        let mut data: Value = serde_json::from_str(raw.as_str().unwrap()).unwrap();
        data["media_entities"]["13_42"]["video_info"] = video.clone();
        *raw = json!(data.to_string());
        for post in [
            json!({"video":video}),
            json!({"mediaDetails":[{"video_info":video}],"video":{"variants":[allowed]}}),
            card,
        ] {
            assert_eq!(
                convert_twitter_tweet_to_yt_dlp_json(&post).unwrap_err(),
                ACCESS_REQUIRED,
                "{field}"
            );
        }
    }
}

#[test]
fn x_official_groups_by_attachment_even_when_resolutions_match() {
    let first = json!({"video_info":{"variants":[
        {"content_type":"video/mp4","bitrate":2176000,"url":VIDEO_URL},
        {"content_type":"video/mp4","bitrate":832000,"url":"https://video.twimg.com/vid/640x360/a.mp4"}
    ]}});
    let second = json!({"video_info":{"variants":[
        {"content_type":"video/mp4","url":"https://video.twimg.com/vid/1280x720/b.mp4"}
    ]}});
    // Repeated references and entries with no usable media must not create empty groups.
    let post = json!({"mediaDetails":[first, first, {}, second]});
    let result = convert_twitter_tweet_to_yt_dlp_json(&post).unwrap();
    assert_eq!(result["_twitter_attachment_count"], 2);
    assert_eq!(result["_is_twitter_mixed"], false);
    let formats = result["formats"].as_array().unwrap();
    assert_eq!(formats.len(), 3);
    assert_eq!(formats[0]["format_id"], "fx-1-1");
    assert_eq!(formats[1]["format_id"], "fx-1-2");
    assert_eq!(formats[2]["format_id"], "fx-2-1");
    assert_eq!(formats[0]["height"], formats[2]["height"]);
    assert_eq!(formats[0]["url"], VIDEO_URL);
    assert_eq!(
        formats[2]["url"],
        "https://video.twimg.com/vid/1280x720/b.mp4"
    );
}
