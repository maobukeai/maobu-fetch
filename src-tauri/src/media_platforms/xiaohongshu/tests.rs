use super::*;

#[test]
fn international_state_can_contain_guest_empty_sets_and_keeps_note_text_unchanged() {
    let html = r#"<script>window.__INITIAL_STATE__={"guestBrowse":{"seen":new Set( [ ] ),"other":undefined},
        "note":{"noteDetailMap":{"fixture":{"note":{"noteId":"fixture","type":"normal",
        "title":"new Set([]) and undefined","imageList":[{"urlDefault":"http://sns-web-i10.rednotecdn.com/photo.webp"}]}}}}};</script>"#;
    let note=parse_xiaohongshu_html(html,"fixture").unwrap();
    assert_eq!(note["title"],"new Set([]) and undefined");
    assert_eq!(note["imageList"].as_array().unwrap().len(),1);
    assert!(parse_xiaohongshu_html(html,"different").is_err());
}

#[test]
fn test_extract_xiaohongshu_note_id() {
    assert_eq!(
        extract_xiaohongshu_note_id("https://www.xiaohongshu.com/explore/64df8a01000000000800fa12"),
        Some("64df8a01000000000800fa12".into())
    );
    assert_eq!(
        extract_xiaohongshu_note_id(
            "https://xiaohongshu.com/discovery/item/64df8a01000000000800fa12?xsec_token=ABC"
        ),
        Some("64df8a01000000000800fa12".into())
    );
    assert_eq!(
        extract_xiaohongshu_note_id("https://example.com/not-a-note"),
        None
    );
}

#[test]
fn test_parse_xiaohongshu_html_normal_gallery() {
    // 包含裸 undefined 的测试数据，模拟真实 SSR payload
    let html = r#"
        <!DOCTYPE html>
        <html>
        <head><title>小红书</title></head>
        <body>
        <script>
        window.__INITIAL_STATE__ = {
            "note": {
                "firstNoteId": "64df8a01",
                "noteDetailMap": {
                    "64df8a01": {
                        "note": {
                            "noteId": "64df8a01",
                            "type": "normal",
                            "title": "巴黎旅行随记",
                            "desc": "塞纳河畔的秋日漫步 #摄影 #巴黎",
                            "user": {
                                "userId": "user_12345",
                                "nickname": "旅行家小美"
                            },
                            "imageList": [
                                {
                                    "urlDefault": "http://sns-webpic-qc.xhscdn.com/test_image_1.webp!nd_dft_wlteh_webp_3",
                                    "urlPre": "http://sns-webpic-qc.xhscdn.com/test_image_1_pre.webp",
                                    "width": 3072,
                                    "height": 4096
                                },
                                {
                                    "urlDefault": "http://sns-webpic-qc.xhscdn.com/test_image_2.webp!nd_dft_wlteh_webp_3",
                                    "urlPre": "http://sns-webpic-qc.xhscdn.com/test_image_2_pre.webp",
                                    "width": 3072,
                                    "height": 4096
                                }
                            ],
                            "commentCount": undefined,
                            "shareCount": undefined
                        }
                    }
                }
            }
        };
        </script>
        </body>
        </html>
        "#;

    let note =
        parse_xiaohongshu_html(html, "64df8a01").expect("必须成功解析包含 undefined 的 HTML");
    assert_eq!(note["title"], "巴黎旅行随记");
    assert_eq!(note["user"]["nickname"], "旅行家小美");

    let converted = convert_xiaohongshu_note_to_yt_dlp_json(
        &note,
        "https://www.xiaohongshu.com/explore/64df8a01",
    );
    assert_eq!(converted["title"], "巴黎旅行随记");
    assert_eq!(converted["uploader"], "旅行家小美");
    assert_eq!(converted["_is_xiaohongshu_gallery"], true);

    let formats = converted["formats"].as_array().expect("formats 必须为数组");
    assert_eq!(formats.len(), 2, "应生成 2 张图片格式项");
    assert_eq!(formats[0]["format_id"], "image-0");
    assert_eq!(formats[0]["ext"], "webp");
    assert_eq!(formats[0]["vcodec"], "none");
    assert_eq!(formats[0]["acodec"], "none");
    assert_eq!(formats[0]["width"], 3072);
    assert_eq!(formats[0]["height"], 4096);
    assert_eq!(
        formats[0]["image_url"],
        "http://sns-webpic-qc.xhscdn.com/test_image_1.webp!nd_dft_wlteh_webp_3"
    );

    let thumbnails = converted["thumbnails"]
        .as_array()
        .expect("thumbnails 必须为数组");
    assert_eq!(thumbnails.len(), 2);
}

#[test]
fn test_parse_xiaohongshu_html_video_note() {
    let html = r#"
        <script>
        window.__INITIAL_STATE__ = {
            "note": {
                "noteDetailMap": {
                    "v_note_999": {
                        "note": {
                            "noteId": "v_note_999",
                            "type": "video",
                            "title": "咖啡拉花教学",
                            "desc": "零基础学会天鹅拉花",
                            "user": {
                                "userId": "barista_01",
                                "nickname": "拉花冠军"
                            },
                            "video": {
                                "capa": { "duration": 45.5 },
                                "media": {
                                    "stream": {
                                        "ef4": [
                                            {
                                                "masterUrl": "https://sns-video-bd.xhscdn.com/stream.mp4",
                                                "qualityType": "1080P",
                                                "width": 1080,
                                                "height": 1920,
                                                "size": 18456000
                                            }
                                        ]
                                    }
                                }
                            },
                            "imageList": []
                        }
                    }
                }
            }
        };
        </script>
        "#;

    let note = parse_xiaohongshu_html(html, "v_note_999").expect("必须解析视频笔记");
    let converted = convert_xiaohongshu_note_to_yt_dlp_json(
        &note,
        "https://www.xiaohongshu.com/explore/v_note_999",
    );
    assert_eq!(converted["title"], "咖啡拉花教学");
    assert_eq!(converted["_is_xiaohongshu_gallery"], false);
    assert_eq!(converted["duration"], 45.5);

    let formats = converted["formats"].as_array().expect("formats 必须为数组");
    assert_eq!(formats.len(), 1);
    assert_eq!(formats[0]["format_id"], "video-h264-0");
    assert_eq!(formats[0]["vcodec"], "avc1");
    assert_eq!(
        formats[0]["url"],
        "https://sns-video-bd.xhscdn.com/stream.mp4"
    );
}

#[test]
fn test_classify_xiaohongshu_error() {
    assert_eq!(
        classify_xiaohongshu_error("error: login required to view full note"),
        MediaPlatformError::LoginExpired
    );
    assert_eq!(
        classify_xiaohongshu_error("http 404: note not found or removed"),
        MediaPlatformError::LinkExpired
    );
    assert_eq!(
        classify_xiaohongshu_error("note 300031 error"),
        MediaPlatformError::LinkExpired
    );
}

#[test]
fn selects_only_requested_note_in_both_published_layouts() {
    let html = r#"<script>window.__INITIAL_STATE__={"note":{"noteDetailMap":{"other":{"note":{"noteId":"other","type":"video"}},"asked":{"note":{"noteId":"wrong","type":"video"}}}},"noteData":{"data":{"noteData":{"noteId":"asked","type":"normal","title":"literal undefined (\"undefined\")","optional":undefined}}}};window.anything=true;</script>"#;
    let selected = parse_xiaohongshu_html(html, "asked").unwrap();
    assert_eq!(selected["title"], r#"literal undefined ("undefined")"#);
    assert!(selected["optional"].is_null());
    assert!(parse_xiaohongshu_html(html, "missing").is_err());
    assert!(
        extract_xiaohongshu_note_id("https://www.xiaohongshu.com/login?next=/explore/asked")
            .is_none()
    );
    assert!(extract_xiaohongshu_note_id("https://unrelated.invalid/explore/asked").is_none());
}

#[test]
fn advertised_codecs_and_qualities_are_distinct_and_cover_is_not_video() {
    use serde_json::json;
    let item = |h: u64, url: &str| json!({"height":h,"width":1920,"masterUrl":url});
    let normal_url = "https://sns-video-bd.xhscdn.com/original.mp4";
    let mut note = json!({"type":"video","noteId":"test-note","time":1704067200000i64,
    "imageList":[{"urlDefault":"https://sns-webpic.xhscdn.com/cover.webp"}],
    "video":{"media":{"stream":{
        "h264":[item(1080,normal_url),item(720,"https://v.xhscdn.com/720.mp4")],
        "EF4":[item(1080,normal_url)],
        "h265":[{"height":1080,"backupUrls":["https://invalid.test/test","https://v.xhscdn.com/hevc.mp4"]}],
        "av1":[item(1080,"https://v.xhscdn.com/av1.mp4")],
        "h266":[item(1080,"https://v.xhscdn.com/h266.mp4")],
        "EF5":[item(2160,"https://xhscdn.com.unrelated.invalid/wrong.mp4")]
    }}}});
    let output = convert_xiaohongshu_note_to_yt_dlp_json(
        &note,
        "https://www.xiaohongshu.com/explore/test-note",
    );
    let formats = output["formats"].as_array().unwrap();
    assert_eq!(formats.len(), 5);
    assert_eq!(formats[1]["height"], 720);
    assert_eq!(formats[2]["vcodec"], "hevc");
    assert_eq!(formats[3]["vcodec"], "vvc1");
    assert_eq!(formats[4]["vcodec"], "av01");
    assert!(formats
        .iter()
        .all(|f| f["acodec"].is_null() && f["image_url"].is_null()));
    assert_eq!(output["id"], "test-note");
    assert_eq!(output["upload_date"], "20240101");
    note["video"]["media"]["stream"] = json!({});
    let output = convert_xiaohongshu_note_to_yt_dlp_json(
        &note,
        "https://www.xiaohongshu.com/explore/test-note",
    );
    assert_eq!(output["_is_xiaohongshu_gallery"], false);
    assert!(output["formats"].as_array().unwrap().is_empty());
    assert_eq!(output["thumbnails"].as_array().unwrap().len(), 1);
}

#[test]
fn gallery_uses_published_image_variants_and_validates_the_origin() {
    let note = serde_json::json!({"type":"normal","imageList":[{"infoList":[
        {"imageScene":"WB_PRV","url":"https://pic.xhscdn.com/preview.webp"},
        {"imageScene":"WB_DFT","url":"https://pic.xhscdn.com/picture.avif"}]},
        {"traceId":"unpublished-path"},
        {"urlDefault":"https://pic.xhscdn.com.unrelated.invalid/disallowed.webp"}]});
    let output = convert_xiaohongshu_note_to_yt_dlp_json(
        &note,
        "https://www.xiaohongshu.com/explore/gallery",
    );
    assert_eq!(output["formats"].as_array().unwrap().len(), 1);
    assert_eq!(output["formats"][0]["ext"], "avif");
}
