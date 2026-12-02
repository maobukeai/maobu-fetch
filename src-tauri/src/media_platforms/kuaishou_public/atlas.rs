use super::{
    get, official, post_id, public_post_http, secure, Fetched, ACCESS, REFERER, USER_AGENT,
};
use futures_util::{stream, StreamExt};
use reqwest::Client;
use serde_json::{json, Value};
use url::Url;

pub(super) fn asset(url: &Url) -> bool {
    secure(url)
        && url.path().starts_with("/ufile/atlas/")
        && url.host_str().is_some_and(|host| {
            [".yximgs.com", ".kwimgs.com"]
                .iter()
                .any(|suffix| host.ends_with(suffix))
        })
}

async fn format(client: &Client, index: usize, address: Url) -> Option<Value> {
    let Fetched { url, response, .. } = get(client, address, true, None).await.ok()??;
    if !asset(&url) {
        return None;
    }
    let (bytes, total) = public_post_http::prefix(response, None).await?;
    let extension = public_post_http::image_extension(&bytes)?;
    Some(json!({
        "format_id": format!("kuaishou-image-{index}"),
        "format_note": format!("图片 {index}"),
        "url": url.as_str(),
        "image_url": url.as_str(),
        "ext": extension,
        "filesize": total,
        "vcodec": "none",
        "acodec": "none",
    }))
}

pub(crate) async fn verify(
    client: &Client,
    original: &str,
    captured: Value,
) -> Result<Option<Value>, String> {
    if captured["access"] == true {
        return Err(ACCESS.into());
    }
    let original = Url::parse(original).map_err(|_| "快手分享链接无效")?;
    let page = captured["page"]
        .as_str()
        .and_then(|value| Url::parse(value).ok());
    let Some(page) = page.filter(official) else {
        return Ok(None);
    };
    let Some(id) = post_id(&page) else {
        return Ok(None);
    };
    if !official(&original)
        || (post_id(&original).is_none() && !super::short_link(&original))
        || captured["id"].as_str() != Some(id)
        || post_id(&original).is_some_and(|expected| expected != id)
    {
        return Ok(None);
    }
    let Some(items) = captured["items"]
        .as_array()
        .filter(|items| (1..=64).contains(&items.len()))
    else {
        return Ok(None);
    };
    let addresses = items
        .iter()
        .map(|item| Url::parse(item.as_str()?).ok().filter(asset))
        .collect::<Option<Vec<_>>>();
    let Some(addresses) = addresses else {
        return Ok(None);
    };
    if post_id(&original).is_none() {
        let Some(resolved) = get(client, original, false, None).await? else {
            return Ok(None);
        };
        if post_id(&resolved.url) != Some(id) {
            return Ok(None);
        }
    }
    let samples = stream::iter(addresses.into_iter().enumerate())
        .map(|(index, address)| format(client, index + 1, address))
        .buffered(4)
        .collect::<Vec<_>>();
    let formats = tokio::time::timeout(std::time::Duration::from_secs(24), samples)
        .await
        .map_err(|_| "读取快手图集超时，请检查网络后重试")?
        .into_iter()
        .collect::<Option<Vec<_>>>();
    let Some(formats) = formats else {
        return Err("快手图集中有图片未能确认，请从原帖重新复制分享链接".into());
    };
    let fallback = format!("快手作品 {id}");
    let title: String = captured["title"]
        .as_str()
        .filter(|title| !title.trim().is_empty())
        .unwrap_or(&fallback)
        .chars()
        .take(240)
        .collect();
    Ok(Some(json!({
        "id": id,
        "title": title,
        "webpage_url": page.as_str(),
        "extractor": "KuaishouPublic",
        "extractor_key": "KuaishouPublic",
        "_is_kuaishou_gallery": true,
        "formats": formats,
        "http_headers": {"Referer": REFERER, "User-Agent": USER_AGENT}
    })))
}

#[cfg(not(target_os = "android"))]
pub(crate) async fn inspect(
    app: &tauri::AppHandle,
    client: &Client,
    source: &str,
    proxy: &str,
    cancel: &tokio_util::sync::CancellationToken,
) -> Result<Option<Value>, String> {
    let Ok(url) = Url::parse(source) else {
        return Ok(None);
    };
    if !official(&url) || (post_id(&url).is_none() && !super::short_link(&url)) {
        return Ok(None);
    }
    let script = include_str!("../../../../mobile/app/src/main/assets/kuaishou-atlas.js")
        .replace("__MAOBU_ATLAS_ID__", post_id(&url).unwrap_or_default());
    let allowed = |url: &Url| {
        official(url) || secure(url) && url.host_str() == Some("captcha.zt.kuaishou.com")
    };
    let value = crate::media_platforms::douyin_guest_webview::public_dom(
        app, &url, proxy, cancel, allowed, &script,
    )
    .await?;
    match value {
        Some(value) => tokio::select! {
            _ = cancel.cancelled() => Err("任务已暂停".into()),
            result = verify(client, source, value) => result,
        },
        None => Ok(None),
    }
}
