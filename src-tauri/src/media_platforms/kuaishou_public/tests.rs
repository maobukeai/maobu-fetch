use super::*;

const ID: &str = "3xwwuqndapzs6nu";
fn page(photo: Value) -> String {
    let key = format!("VisionVideoDetailPhoto:{ID}");
    let state = json!({"defaultClient":{key:photo,"VisionVideoDetailPhoto:unrelated":{"id":"unrelated","photoUrl":"https://video.kwaicdn.com/other.mp4"}}});
    format!("<script>window.__APOLLO_STATE__ = {state}; window.unrelated=true</script>")
}
#[test]
fn post_owns_verified_candidates() {
    let html = page(
        json!({"id":ID,"caption":"原帖","duration":1500,"coverUrl":"https://video.kwaicdn.com/cover.jpg",
        "photoUrl":"https://video.kwaicdn.com/base.mp4","manifest":{"adaptationSet":[{"representation":[
            {"url":"https://video.kwaicdn.com/base.mp4","width":1280,"height":720,"avgBitrate":1721},
            
            {"url":"https://video.kwaicdn.com.attacker.invalid/fake"}]}]}}),
    );
    let p = photo::parse(&html, ID).unwrap().unwrap();
    assert_eq!(p.variants.len(), 1);
    assert_eq!(p.variants[0].label(None), "1280×720");
    let bitrate = estimated_kbps(Some(322_688), p.duration_ms);
    assert_eq!(bitrate, Some(1721));
    assert_eq!(p.variants[0].label(bitrate), "1280×720 · 约 1721 kbps");
    assert_eq!(p.duration_ms, Some(1500));
    assert_eq!(estimated_kbps(None, p.duration_ms), None);
    assert_eq!(estimated_kbps(Some(100), Some(0)), None);
    assert_eq!(estimated_kbps(Some(u64::MAX), Some(1)), None);
}
#[test]
fn reject_mismatch_restricted_and_foreign_references() {
    for (photo, error) in [
        (json!({"id":ID,"isPrivate":true}), ACCESS),
        (json!({"id":ID,"isDrm":true}), DRM),
    ] {
        assert_eq!(
            super::photo::parse(&page(photo), ID).err().as_deref(),
            Some(error)
        );
    }
    assert_eq!(photo::parse(&page(json!({"id":ID,"photoUrl":"https://v.kwaicdn.com/encrypted.mp4",
        "manifest":{"adaptationSet":[{"representation":[{"url":"https://v.kwaicdn.com/encrypted.mp4","drm":true}]}]}})),ID).err().as_deref(),Some(DRM));
    assert!(photo::parse(
        &page(json!({"id":"different","photoUrl":"https://video.kwaicdn.com/other"})),
        ID
    )
    .unwrap()
    .is_none());
    assert!(photo::parse(
        &page(
            json!({"id":ID,"manifest":{"type":"id","id":"$VisionVideoDetailPhoto:other.manifest"}})
        ),
        ID
    )
    .unwrap()
    .is_none());
}
#[test]
fn allow_only_scoped_sites_and_exact_id() {
    let u = |s| Url::parse(s).unwrap();
    assert_eq!(
        post_id(&u("https://m.gifshow.com/fw/photo/3xwwuqndapzs6nu?x=1")),
        Some(ID)
    );
    assert!(post_id(&u("https://www.kuaishou.com/short-video/abc?x=1")).is_none());
    assert!(!official(&u(
        "https://m.gifshow.com.fake.com/fw/photo/3xwwuqndapzs6nu"
    )));
    assert!(!cdn(&u("https://user@v.kwaicdn.com/x")));
    assert!(!cdn(&u("http://v.kwaicdn.com/x")));
    assert!(!cdn(&u("https://v.kwaicdn.com:8443/x")));
}

#[test]
fn legacy_share_alias_is_limited_to_one_verified_work_path_and_guest() {
    let source = format!("https://kph1tf76.m.chenzhongtech.com/fw/photo/{ID}?share=copy");
    let url = Url::parse(&source).unwrap();
    assert!(share_alias(url.host_str().unwrap()));
    assert!(official(&url));
    assert_eq!(post_id(&url), Some(ID));
    assert!(post_cookie(Some("session=synthetic"), &url).is_none());
    let scoped = "# Netscape HTTP Cookie File\nkph1tf76.m.chenzhongtech.com\tFALSE\t/fw/photo\tTRUE\t0\tsession\tsynthetic\n";
    assert!(post_cookie(Some(scoped), &url).is_none());
    for address in [
        format!("https://kph1tf76.m.chenzhongtech.com/short-video/{ID}"),
        format!("https://kph1tf76.m.chenzhongtech.com/fw/photo/{ID}/view"),
        format!("https://kph1tf76.m.chenzhongtech.com/fw/photo/{ID}//"),
        format!("https://kph1tf76.m.chenzhongtech.com/fw/photo/{ID}#anchor"),
        format!("https://kph1tf76.m.chenzhongtech.com:444/fw/photo/{ID}"),
        format!("https://user@kph1tf76.m.chenzhongtech.com/fw/photo/{ID}"),
        format!("http://kph1tf76.m.chenzhongtech.com/fw/photo/{ID}"),
        format!("https://kph1tf76.m.chenzhongtech.com.attacker.invalid/fw/photo/{ID}"),
        format!("https://kph1tf760.m.chenzhongtech.com/fw/photo/{ID}"),
        format!("https://kph1234.m.chenzhongtech.com/fw/photo/{ID}"),
        format!("https://not-kph1tf76.m.chenzhongtech.com/fw/photo/{ID}"),
    ] {
        assert!(!official(&Url::parse(&address).unwrap()), "{address}");
    }
}

#[test]
fn account_header_is_only_for_its_work_origin() {
    let cookie = Some("session=synthetic");
    let direct = Url::parse(&format!("https://www.kuaishou.com/short-video/{ID}")).unwrap();
    assert_eq!(post_cookie(cookie, &direct).as_deref(), cookie);
    for url in [
        format!("https://m.gifshow.com/fw/photo/{ID}"),
        "https://www.kuaishou.com/f/share".to_owned(),
        "https://v.kwaicdn.com/asset.mp4".to_owned(),
        format!("https://www.kuaishou.com.example/short-video/{ID}"),
        format!("http://www.kuaishou.com/short-video/{ID}"),
    ] {
        assert!(post_cookie(cookie, &Url::parse(&url).unwrap()).is_none());
    }
    let scoped = "# Netscape HTTP Cookie File\nwww.kuaishou.com\tFALSE\t/short-video\tTRUE\t0\tsession\tsynthetic\n";
    assert_eq!(post_cookie(Some(scoped), &direct).as_deref(), cookie);
}
