use super::*;
use crate::models::MediaCredential;
use std::cell::Cell;
#[test]
fn public_cdn_covers_current_douyin_and_twitter_hosts_and_rejects_spoofs() {
    for valid in [
        "https://video.twimg.com/amplify_video/1/vid/clip.mp4",
        "https://pbs.twimg.com/media/img.jpg?name=orig",
        "https://v3-dy-o.zjcdn.com/video/tos/clip.mp4",
        "https://aweme.snssdk.com/aweme/v1/play/?video_id=abc",
        "https://v26.idouyinvod.com/clip.mp4",
        "https://v1.byteplusvod.com/clip.mp4",
        "https://sf1-cdn.ibytedtos.com/obj/clip.mp4",
        "https://v1.bytecdn.com/clip.mp4",
        "https://v1.amemv.com/clip.mp4",
    ] {
        assert!(public_cdn(valid), "expected public CDN: {valid}");
    }
    for invalid in [
        "https://zjcdn.com.evil.example/clip.mp4",
        "https://snssdk.com.evil.example/play",
        "https://www.douyin.com/video/7694589931460594953",
        "https://x.com/i/status/1349794411333394432",
    ] {
        assert!(!public_cdn(invalid), "expected non-CDN: {invalid}");
    }
}

#[tokio::test]
async fn public_task_progress_preserves_only_submitted_credentials_for_resume() {
    use crate::models::TaskStatus;
    let temp = tempfile::tempdir().unwrap();
    let path = temp.path().to_owned();
    let store = tokio::task::spawn_blocking(move || Store::open(path))
        .await
        .unwrap()
        .unwrap();
    let mut task = super::super::test_support::task();
    task.url = "https://www.bilibili.com/video/BVexample".into();
    task.headers
        .insert("Cookie".into(), "submitted=fixture".into());
    task.status = TaskStatus::Downloading;
    store.upsert_task(&task).await.unwrap();
    task.headers.clear();
    store.upsert_task(&task).await.unwrap();
    let saved = store.get_task(&task.id).await.unwrap().unwrap();
    assert_eq!(saved.headers["Cookie"], "submitted=fixture");
    let working = store.update_http_progress(&task).await.unwrap().unwrap();
    assert!(!working.headers.contains_key("Cookie"));
    task.headers
        .insert("Cookie".into(), "account=only_in_memory".into());
    store.upsert_task(&task).await.unwrap();
    let working = store.update_http_progress(&task).await.unwrap().unwrap();
    assert_eq!(working.headers["Cookie"], "account=only_in_memory");
    assert_eq!(
        store.get_task(&task.id).await.unwrap().unwrap().headers["Cookie"],
        "submitted=fixture"
    );
}

#[tokio::test]
async fn guest_success_drm_network_and_permission_make_distinct_requests() {
    let visits = Cell::new(0);
    for initial in [
        Ok(23),
        Err("网络连接超时".into()),
        Err("MEDIA_DRM_PROTECTED: 认证或访问校验未通过".into()),
        Err("DOUYIN_OFFLINE: 直播已结束".into()),
        Err("HTTP 429".into()),
        Err("MEDIA_YT_DLP_MISSING: 请安装组件".into()),
    ] {
        let original = initial.clone();
        let result = guest_then_account(async { initial }, || async {
            visits.set(visits.get() + 1);
            Some(Ok(42))
        })
        .await;
        assert_eq!(result, original);
    }
    assert_eq!(visits.get(), 0);
    let denied = "MEDIA_ACCESS_REQUIRED: 要求账号权限";
    let bools = [false, true];
    for configured in bools {
        let result = guest_then_account(async { Err(denied.into()) }, || async {
            visits.set(visits.get() + 1);
            configured.then_some(Ok(42))
        })
        .await;
        assert_eq!(
            result,
            if configured {
                Ok(42)
            } else {
                Err(denied.into())
            }
        );
    }
    assert_eq!(visits.get(), 2);
}

#[tokio::test]
async fn matched_alias_keeps_original_cookie_domain_and_discards_unrelated_jar_entries() {
    let temp = tempfile::tempdir().unwrap();
    let path = temp.path().to_owned();
    let store = Arc::new(
        tokio::task::spawn_blocking(move || Store::open(path))
            .await
            .unwrap()
            .unwrap(),
    );
    store
        .media_credential_upsert(MediaCredential {
            domain: "twitter.com".into(),
            cookie: "key=fixture".into(),
            referer: None,
            user_agent: None,
            updated_at: "2026-11-28".into(),
        })
        .await
        .unwrap();
    let source = "https://x.com/author/status/10";
    let jar = credentials(source, (None, None, None), &store)
        .await
        .0
        .unwrap();
    assert_eq!(
        crate::media_cookies::header_for_url(&jar, source, "https://twitter.com/a"),
        "key=fixture"
    );
    for target in [
        source,
        "https://api.fxtwitter.com/status/10",
        "https://video.twimg.com/video",
    ] {
        assert!(crate::media_cookies::header_for_url(&jar, source, target).is_empty());
    }
    let mixed="# Netscape HTTP Cookie File\n.x.com\tTRUE\t/\tTRUE\t0\ta\tfirst\n.api.fxtwitter.com\tTRUE\t/\tTRUE\t0\tinjected\tother\n";
    let jar = credentials(source, (Some(mixed.into()), None, None), &store)
        .await
        .0
        .unwrap();
    assert_eq!(
        crate::media_cookies::header_for_url(&jar, source, source),
        "a=first"
    );
    assert!(!jar.contains("injected"));
    assert!(
        credentials("http://x.com/author/status/10", (None, None, None), &store)
            .await
            .0
            .is_none()
    );
}

#[test]
fn all_video_sites_use_guest_first_and_cdn_is_never_related_by_query_substrings() {
    for host in [
        "www.bilibili.com",
        "b23.tv",
        "www.tiktok.com",
        "www.douyin.com",
        "kuaishou.com",
        "m.weibo.cn",
        "xhslink.com",
        "xhslink.cn",
        "www.ixigua.com",
        "youtu.be",
        "x.com",
        "twitter.com",
    ] {
        assert!(applies(&format!("https://{host}/123")), "{host}");
    }
    assert!(!applies("https://example.com/?s=douyin.com"));
    assert!(public_cdn("https://v1.douyinvod.com/a"));
    assert!(!public_cdn("https://douyinvod.com.example.net/a"));
}

#[test]
fn tool_network_drm_and_removed_are_terminal_even_when_diagnostic_mentions_cookies() {
    for failure in [
        "DNS resolution failed; check cookies.txt",
        "HTTP Error 429: Too Many Requests",
        "HTTP Error 404: not found",
        "DRM-protected; login required",
    ] {
        assert!(
            !permission(&tool_error(MediaPlatform::YouTube, failure)),
            "{failure}"
        );
    }
    for failure in [
        "HTTP Error 403: Forbidden",
        "Sign in to confirm your age",
        "This video is premium only",
    ] {
        assert!(
            permission(&tool_error(MediaPlatform::YouTube, failure)),
            "{failure}"
        );
    }
}
