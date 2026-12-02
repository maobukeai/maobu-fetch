use super::*;

fn numeric(token: &str) -> StatusAddress<'_> {
    StatusAddress {
        token,
        author: None,
    }
}

#[test]
fn recognizes_only_official_status_paths_and_media_hosts() {
    for (address, token, author) in [
        (
            "https://m.weibo.cn/status/4189191225395228?source=copy",
            "4189191225395228",
            None,
        ),
        ("https://m.weibo.cn/status/FBqgOmDxO", "FBqgOmDxO", None),
        ("https://m.weibo.cn/detail/FBqgOmDxO/", "FBqgOmDxO", None),
        (
            "https://weibo.com/5926682210/FBqgOmDxO?source=copy",
            "FBqgOmDxO",
            Some("5926682210"),
        ),
        (
            "https://www.weibo.com/5926682210/4189191225395228",
            "4189191225395228",
            Some("5926682210"),
        ),
    ] {
        let url = Url::parse(address).unwrap();
        assert_eq!(status_address(&url), Some(StatusAddress { token, author }));
        assert!(is_status(&url));
    }
    for address in [
        "https://m.weibo.cn/status/1/video",
        "https://m.weibo.cn/status/1//",
        "https://m.weibo.cn/detail/%31",
        "https://m.weibo.cn/status/123456789012345678901",
        "https://m.weibo.cn/statuses/show?id=1",
        "https://m.weibo.cn.example.invalid/status/1",
        "https://user@m.weibo.cn/status/1",
        "http://m.weibo.cn/status/1",
        "https://m.weibo.cn/status/1#comments",
        "https://weibo.com:444/5926682210/FBqgOmDxO",
        "https://passport.weibo.com/5926682210/FBqgOmDxO",
        "https://weibo.com/u/5926682210",
        "https://weibo.com/tv/show/1034:4189191225395228",
        "https://t.cn/FBqgOmDxO",
    ] {
        assert!(!is_status(&Url::parse(address).unwrap()));
    }
    for address in [
        "https://f.us.sinaimg.cn/video/sample.mp4",
        "https://f.video.weibocdn.com/video/sample.mp4",
    ] {
        assert!(cdn(&Url::parse(address).unwrap()));
    }
    for address in [
        "http://f.us.sinaimg.cn/video/sample.mp4",
        "https://f.us.sinaimg.cn.example.invalid/video/sample.mp4",
        "https://f.us.sinaimg.cn:8443/video/sample.mp4",
        "https://user@f.us.sinaimg.cn/video/sample.mp4",
        "https://f.video.weibocdn.com.example.invalid/video/sample.mp4",
        "https://other.video.weibocdn.com/video/sample.mp4",
        "https://f.video.weibocdn.com:8443/video/sample.mp4",
    ] {
        assert!(!cdn(&Url::parse(address).unwrap()));
    }
}

#[test]
fn requires_exact_id_public_visibility_and_permission() {
    let response = json!({
        "ok": 1,
        "data": {"idstr":"123", "visible":{"type":0}, "page_info":{
            "type":"video", "media_info":{"stream_url":"https://f.us.sinaimg.cn/video/media.mp4"}
        }}
    });
    assert!(item(&response, numeric("123")).unwrap().is_some());
    assert!(item(&response, numeric("124")).unwrap().is_none());
    for (field, value, reason) in [
        ("is_drm", json!(true), DRM),
        ("allow_download", json!(false), DENIED),
        ("is_preview", json!(1), ACCESS),
        ("is_paid", json!(true), ACCESS),
    ] {
        let mut blocked = response.clone();
        blocked["data"]["page_info"]["media_info"][field] = value;
        assert_eq!(item(&blocked, numeric("123")), Err(reason.into()));
    }
    let mut private = response;
    private["data"]["visible"]["type"] = json!(1);
    assert_eq!(item(&private, numeric("123")), Err(ACCESS.into()));
}

#[test]
fn accepts_official_string_ids_and_legacy_numeric_ids_without_changing_identity() {
    let mut response = json!({
        "ok": 1,
        "data": {"id":"4189191225395228", "visible":{"type":0}, "page_info":{
            "type":"video", "media_info":{"stream_url":"https://f.us.sinaimg.cn/video/media.mp4"}
        }}
    });
    assert!(item(&response, numeric("4189191225395228"))
        .unwrap()
        .is_some());
    assert!(item(&response, numeric("4189191225395229"))
        .unwrap()
        .is_none());

    response["data"]["id"] = json!(4189191225395228_u64);
    assert!(item(&response, numeric("4189191225395228"))
        .unwrap()
        .is_some());
    assert!(item(&response, numeric("4189191225395229"))
        .unwrap()
        .is_none());

    response["data"]["idstr"] = json!("4189191225395229");
    assert!(item(&response, numeric("4189191225395229"))
        .unwrap()
        .is_some());
    assert!(item(&response, numeric("4189191225395228"))
        .unwrap()
        .is_none());
}

#[test]
fn aliases_require_exact_case_sensitive_bid_and_verified_desktop_author() {
    let address = StatusAddress {
        token: "FBqgOmDxO",
        author: Some("5926682210"),
    };
    let mut response = json!({
        "ok": 1,
        "data": {"id":"4189191225395228", "bid":"FBqgOmDxO", "user":{"id":5926682210_u64},
          "visible":{"type":0}, "page_info":{"type":"video","media_info":{}}}
    });
    assert_eq!(
        item(&response, address).unwrap().unwrap().0,
        "4189191225395228"
    );
    assert!(item(
        &response,
        StatusAddress {
            token: "FBqgOmDxo",
            ..address
        }
    )
    .unwrap()
    .is_none());
    assert!(item(
        &response,
        StatusAddress {
            author: Some("5926682211"),
            ..address
        }
    )
    .unwrap()
    .is_none());

    response["data"]["user"] = Value::Null;
    assert!(item(&response, address).unwrap().is_none());
    let mobile = StatusAddress {
        author: None,
        ..address
    };
    assert!(item(&response, mobile).unwrap().is_some());

    response["data"]["bid"] = Value::Null;
    assert!(item(&response, mobile).unwrap().is_none());
    response["data"]["bid"] = json!("FBqgOmDxO");
    response["data"]["idstr"] = json!("unexpected");
    assert!(item(&response, mobile).unwrap().is_none());
    response["data"]["idstr"] = json!("4189191225395228");
    response["data"]["visible"]["type"] = json!(1);
    assert_eq!(item(&response, mobile), Err(ACCESS.into()));
}
