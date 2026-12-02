//! Inspect only the original user's post played by the normal mobile Xigua webpage.
use super::public_post_http::{self, secure};
use reqwest::{header, Client};
use serde_json::{json, Value};
use url::Url;
pub(crate) const USER_AGENT: &str = super::tiktok::USER_AGENT;
pub(crate) const REFERER: &str = "https://m.ixigua.com/";
const ACCESS: &str = "MEDIA_ACCESS_REQUIRED: 西瓜视频未向当前会话提供完整作品，请打开官方原帖确认";

pub(crate) fn official(url: &Url) -> bool {
    secure(url)
        && matches!(
            url.host_str(),
            Some("www.ixigua.com" | "m.ixigua.com" | "ixigua.com" | "v.ixigua.com")
        )
}
fn id(url: &Url) -> Option<&str> {
    if !official(url) {
        return None;
    }
    let path = url.path().trim_matches('/');
    let candidate = path
        .strip_prefix("video/")
        .or_else(|| path.strip_prefix("group/"))
        .or_else(|| path.strip_prefix('i'))
        .unwrap_or(path);
    ((15..=22).contains(&candidate.len()) && candidate.bytes().all(|b| b.is_ascii_digit()))
        .then_some(candidate)
}
fn short(url: &Url) -> bool {
    let token = url.path().trim_matches('/');
    official(url)
        && url.host_str() == Some("v.ixigua.com")
        && (2..=48).contains(&token.len())
        && token.bytes().all(|b| b.is_ascii_alphanumeric())
}
pub(crate) fn cdn(url: &Url) -> bool {
    secure(url)
        && url
            .host_str()
            .and_then(|h| h.strip_suffix("-xgwap.ixigua.com"))
            .and_then(|p| p.strip_prefix('v'))
            .is_some_and(|n| !n.is_empty() && n.bytes().all(|b| b.is_ascii_digit()))
}
pub(crate) fn start(input: &str) -> Option<(Url, String)> {
    let mut url = Url::parse(input).ok()?;
    url.set_fragment(None);
    if let Some(id) = id(&url) {
        return Some((
            Url::parse(&format!("{REFERER}video/{id}")).ok()?,
            id.to_owned(),
        ));
    }
    short(&url).then_some((url, String::new()))
}
pub(crate) async fn verify(
    client: &Client,
    input: &str,
    item: &Value,
) -> Result<Option<Value>, String> {
    let Some((_, expected)) = start(input) else {
        return Ok(None);
    };
    let page = item["page"].as_str().and_then(|s| Url::parse(s).ok());
    let Some(post_id) = page
        .as_ref()
        .filter(|u| u.host_str() == Some("m.ixigua.com"))
        .and_then(id)
    else {
        return Ok(None);
    };
    if item["id"].as_str() != Some(post_id) || !expected.is_empty() && post_id != expected {
        return Ok(None);
    }
    match item["status"].as_str() {
        Some("drm") => return Err("MEDIA_DRM_PROTECTED: 该作品受 DRM 保护".into()),
        Some("denied") => return Err("西瓜视频作者已关闭该作品的下载权限".into()),
        Some("access" | "preview") => return Err(ACCESS.into()),
        Some("ok") => {}
        _ => return Ok(None),
    }
    let target = item["url"]
        .as_str()
        .filter(|s| s.len() < 16384)
        .and_then(|s| Url::parse(s).ok())
        .filter(cdn);
    let Some(target) = target else {
        return Ok(None);
    };
    let width = item["width"].as_u64().filter(|w| (1..=32768).contains(w));
    let height = item["height"].as_u64().filter(|h| (1..=32768).contains(h));
    let duration = item["duration"]
        .as_f64()
        .filter(|s| s.is_finite() && *s > 0.);
    let (Some(width), Some(height), Some(duration)) = (width, height, duration) else {
        return Ok(None);
    };
    let response = client
        .get(target.clone())
        .header(header::REFERER, REFERER)
        .header(header::USER_AGENT, USER_AGENT)
        .header(header::RANGE, "bytes=0-31")
        .timeout(std::time::Duration::from_secs(10))
        .send()
        .await;
    let Ok(response) = response else {
        return Ok(None);
    };
    let Some((bytes, length)) = public_post_http::prefix(response, None).await else {
        return Ok(None);
    };
    if bytes.get(4..8) != Some(b"ftyp") {
        return Ok(None);
    }
    let canon = format!("{REFERER}video/{post_id}");
    let title = item["title"]
        .as_str()
        .filter(|t| !t.trim().is_empty())
        .map(|t| t.chars().take(240).collect::<String>())
        .unwrap_or_else(|| format!("西瓜视频 {post_id}"));
    let headers = json!({"Referer":REFERER,"User-Agent":USER_AGENT});
    Ok(Some(
        json!({"id":post_id,"webpage_url":canon,"title":title,"duration":duration,"extractor_key":"XiguaPublic","extractor":"XiguaPublic",
        "http_headers":headers,"formats":[{"format_id":"xigua-web","format_note":format!("{width}×{height} · 网页原片"),
        "url":target.as_str(),"vcodec":"unknown","acodec":if item["audio"]==true {"detected"}else{"unknown"},"width":width,"height":height,"filesize":length,"protocol":"https","ext":"mp4","http_headers":headers}]}),
    ))
}
#[cfg(target_os = "windows")]
pub(crate) async fn inspect(
    app: &tauri::AppHandle,
    client: &Client,
    input: &str,
    proxy: &str,
    cancel: &tokio_util::sync::CancellationToken,
) -> Result<Option<Value>, String> {
    let Some((page, expected)) = start(input) else {
        return Ok(None);
    };
    let script = include_str!("../../../mobile/app/src/main/assets/xigua-post.js")
        .replace("__MAOBU_ID__", &expected);
    let Some(item) =
        super::douyin_guest_webview::public_dom(app, &page, proxy, cancel, official, &script)
            .await?
    else {
        return Ok(None);
    };
    verify(client, input, &item).await
}

#[cfg(test)]
mod tests {
    use super::*;
    #[tokio::test]
    async fn rejects_restrictions_and_mismatched_player_before_network() {
        let client=Client::new();
        let page="https://m.ixigua.com/video/7153783872340099592";
        let mut row=json!({"page":page,"id":"7153783872340099592","status":"preview"});
        assert_eq!(verify(&client,page,&row).await.unwrap_err(),ACCESS);
        row["status"]=json!("drm");
        assert!(verify(&client,page,&row).await.unwrap_err().starts_with("MEDIA_DRM_PROTECTED:"));
        row["status"]=json!("denied");
        assert!(verify(&client,page,&row).await.unwrap_err().contains("关闭"));
        row["id"]=json!("6996881461559165471");
        assert!(verify(&client,page,&row).await.unwrap().is_none());
    }
    #[test]
    fn accepts_only_the_named_source_and_platform_cdn() {
        let post = "7153783872340099592";
        assert_eq!(
            start(&format!("https://www.ixigua.com/{post}?a=3"))
                .unwrap()
                .1,
            post
        );
        assert_eq!(start("https://v.ixigua.com/abcd/").unwrap().1, "");
        assert!(start("https://m.ixigua.com/video/7153783872340099592/other").is_none());
        assert!(start("https://www.ixigua.com.fake.org/7153783872340099592").is_none());
        assert!(cdn(
            &Url::parse("https://v9-xgwap.ixigua.com/real.mp4").unwrap()
        ));
        assert!(!cdn(&Url::parse(
            "https://v9-xgwap.ixigua.com.invalid/real.mp4"
        )
        .unwrap()));
        assert!(!cdn(
            &Url::parse("https://v9-xgwap.ixigua.com:9443/other").unwrap()
        ));
    }
}
