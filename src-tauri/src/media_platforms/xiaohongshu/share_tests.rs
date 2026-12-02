use super::*;
use crate::cloud_request::{share_with_account, CloudRequestContext};
use axum::{http::HeaderMap, response::IntoResponse, routing::get, Router};
use serde_json::json;
use tokio_util::sync::CancellationToken;

#[tokio::test]
async fn shared_request_checks_target_and_only_opens_account_for_explicit_access() {
    const PNG: &[u8] = include_bytes!("../../../icons/32x32.png");
    let redirect = |target: &'static str| (axum::http::StatusCode::FOUND, [("Location", target)]);
    let html = r#"<script>window.__INITIAL_STATE__={"noteData":{"data":{"note":{"id":"demo","type":"video","video":{"media":{"stream":{"h264":[{"width":640,"height":360,"masterUrl":"https://video.xhscdn.com/fixture.mp4"}]}}}}}}}</script>"#;
    let router=Router::new()
        .route("/xhslink.com/old",get(move || async move {redirect("http://www.xiaohongshu.com/")}))
        .route("/xhslink.cn/o/share",get(move |headers:HeaderMap| async move {
            assert!(headers.get("cookie").is_none());
            redirect("https://www.xiaohongshu.com/discovery/item/demo?xsec_token=fixture")
        }))
        .route("/www.xiaohongshu.com/discovery/item/demo",get(move |headers:HeaderMap| async move {
            if headers.get("cookie").is_some_and(|s| s=="session=fixture") {
                html.into_response()
            } else {
                redirect("https://www.xiaohongshu.com/login").into_response()
            }
        }))
        .route("/www.xiaohongshu.com/explore/removed",get(move || async move {
            redirect("https://www.xiaohongshu.com/404/sec_sample?error_code=300031")
        }))
        .route("/www.xiaohongshu.com/explore/different",get(move || async move {
            redirect("https://www.xiaohongshu.com/discovery/item/demo")
        }))
        .route("/www.xiaohongshu.com/explore/empty",get(|| async { "<script>window.__INITIAL_STATE__={}</script>" }))
        .route("/www.xiaohongshu.com/explore/public",get(|| async {
            r#"<script>window.__INITIAL_STATE__={"note":{"noteDetailMap":{"public":{"note":{"noteId":"public","type":"normal","imageList":[{"urlDefault":"https://pic.xhscdn.com/plain.png"}]}}}}}</script>"#
        }))
        .route("/pic.xhscdn.com/plain.png",get(|| async { PNG }));
    let listener = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
    let base = format!("http://{}", listener.local_addr().unwrap());
    let fixture = tokio::spawn(async move { axum::serve(listener, router).await.unwrap() });
    let net = CloudRequestContext::defaults(XHS_DESKTOP_UA, 3, CancellationToken::new())
        .unwrap()
        .with_test_endpoint(&base)
        .with_cookie_source(XHS_ORIGIN);
    for (url, expected, reads) in [
        ("https://xhslink.com/old", "链接已指向首页", 0),
        ("https://xhslink.cn/o/share", "video-h264-0", 1),
        ("https://www.xiaohongshu.com/explore/public", "image-0", 0),
        (
            "https://www.xiaohongshu.com/explore/removed",
            "当前无法浏览",
            0,
        ),
        (
            "https://www.xiaohongshu.com/explore/different",
            "另一篇笔记",
            0,
        ),
        ("https://www.xiaohongshu.com/explore/empty", "所选笔记", 0),
    ] {
        let count = std::cell::Cell::new(0);
        let net = &net;
        let result =
            share_with_account(
                || async {
                    count.set(count.get() + 1);
                    Some("session=fixture".to_owned())
                },
                |cookie| async move {
                    inspect_xhs_share(net, url, cookie.as_deref(), XHS_DESKTOP_UA).await
                },
            )
            .await;
        match result {
            Ok(result) => {
                assert_eq!(result["formats"][0]["format_id"], expected);
                if expected == "image-0" {
                    let file = net
                        .get(result["formats"][0]["url"].as_str().unwrap())
                        .send()
                        .await
                        .unwrap();
                    assert_eq!(file.bytes().await.unwrap().as_ref(), PNG);
                }
            }
            Err(error) => assert!(error.contains(expected), "{error}"),
        }
        assert_eq!(count.get(), reads);
    }
    fixture.abort();
}

#[test]
fn explicit_protection_and_author_download_settings_are_terminal() {
    let link = Url::parse("https://www.xiaohongshu.com/explore/id").unwrap();
    for (flag, expected) in [
        (json!({"allowDownload":false}), "关闭下载"),
        (
            json!({"video":{"media":{"stream":{"h264":[{"hasDrm":true}]}}}}),
            "DRM",
        ),
    ] {
        let mut note = json!({"noteId":"id","type":"video","imageList":[{"urlDefault":"https://pic.xhscdn.com/art.png"}]});
        note.as_object_mut()
            .unwrap()
            .extend(flag.as_object().unwrap().clone());
        let html = format!(
            "<script>window.__INITIAL_STATE__={};</script>",
            json!({"note":{"noteDetailMap":{"id":{"note":note}}}})
        );
        assert!(super::share::note_result(&html, "id", &link)
            .unwrap_err()
            .contains(expected));
    }
}

#[tokio::test]
async fn rednote_and_xiaohongshu_credentials_do_not_cross_official_roots() {
    const HTML: &str = r#"<script>window.__INITIAL_STATE__={"note":{"noteDetailMap":{"demo":{"note":{"noteId":"demo","type":"normal","imageList":[{"urlDefault":"http://sns-web-i10.rednotecdn.com/demo.webp"}]}}}}}</script>"#;
    let redirects = axum::http::StatusCode::FOUND;
    let router = Router::new()
        .route("/www.rednote.com/en/discovery/item/demo", get(move |headers: HeaderMap| async move {
            assert_eq!(headers.get("Cookie").map(|value|value.to_str().unwrap()), Some("international=fixture"));
            assert_eq!(headers.get("Referer").unwrap(), "https://www.rednote.com/");
            HTML
        }))
        .route("/www.xiaohongshu.com/discovery/item/demo", get(move |headers: HeaderMap| async move {
            assert_eq!(headers.get("Cookie").map(|value|value.to_str().unwrap()), Some("domestic=fixture"));
            (redirects, [("Location", "https://www.rednote.com/zh/discovery/item/demo")])
        }))
        .route("/www.rednote.com/zh/discovery/item/demo", get(|headers: HeaderMap| async move {
            assert!(headers.get("Cookie").is_none());
            HTML
        }));
    let listener = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
    let base = format!("http://{}", listener.local_addr().unwrap());
    let fixture = tokio::spawn(async move { axum::serve(listener, router).await.unwrap() });
    let network = CloudRequestContext::defaults(XHS_DESKTOP_UA, 3, CancellationToken::new())
        .unwrap().with_test_endpoint(&base);
    let cookie = "# Netscape HTTP Cookie File\n.rednote.com\tTRUE\t/\tTRUE\t0\tinternational\tfixture\n.xiaohongshu.com\tTRUE\t/\tTRUE\t0\tdomestic\tfixture\n";
    for source in ["https://www.rednote.com/en/discovery/item/demo", "https://www.xiaohongshu.com/discovery/item/demo"] {
        let result=inspect_xhs_share(&network, source, Some(cookie), XHS_DESKTOP_UA).await.unwrap();
        assert_eq!(result["formats"][0]["url"],"https://sns-web-i10.rednotecdn.com/demo.webp");
    }
    fixture.abort();
}
