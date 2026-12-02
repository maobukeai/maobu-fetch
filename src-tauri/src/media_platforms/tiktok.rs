//! Resolve one publicly visible TikTok video using the original post's HTML and playback sources.
use futures_util::{stream, StreamExt};
use reqwest::{header, Client, Response};
use serde_json::{json, Value};
use std::time::Duration;
use url::Url;

mod photos;
mod post;
#[cfg(test)]
mod tests;
use super::public_post_http::{self, secure};
use post::{parse, Item, Rendition};

pub(crate) const USER_AGENT: &str = "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/142.0.0.0 Safari/537.36";
pub(crate) const REFERER: &str = "https://www.tiktok.com/";
const ACCESS: &str = "MEDIA_ACCESS_REQUIRED: 请在 TikTok 原帖确认观看权限";
const DRM: &str = "MEDIA_DRM_PROTECTED: 该视频受 DRM 保护，请使用平台授权的离线功能";
const PAGE_LIMIT: usize = 3 * 1024 * 1024;

fn official(url: &Url) -> bool {
    secure(url)
        && matches!(
            url.host_str(),
            Some(
                "tiktok.com"
                    | "www.tiktok.com"
                    | "m.tiktok.com"
                    | "vm.tiktok.com"
                    | "vt.tiktok.com"
            )
        )
}

pub(crate) fn media(url: &Url) -> bool {
    if !secure(url) {
        return false;
    }
    let Some(host) = url.host_str() else {
        return false;
    };
    if host == "www.tiktok.com" || host == "tiktok.com" {
        return url.path().trim_end_matches('/') == "/aweme/v1/play";
    }
    [
        "tiktok.com",
        "tiktokcdn.com",
        "tiktokcdn-us.com",
        "tiktokv.com",
    ]
    .iter()
    .any(|domain| {
        host.strip_suffix(domain)
            .is_some_and(|prefix| prefix.ends_with('.'))
    })
}

fn post_id(url: &Url) -> Option<&str> {
    let mut path = url.path().trim_end_matches('/').split('/');
    if path.next()? != ""
        || !path.next()?.starts_with('@')
        || !matches!(path.next()?, "video" | "photo")
    {
        return None;
    }
    let id = path.next()?;
    (path.next().is_none()
        && (1..=24).contains(&id.len())
        && id.bytes().all(|c| c.is_ascii_digit()))
    .then_some(id)
}

async fn get(
    client: &Client,
    mut url: Url,
    video: bool,
) -> Result<Option<(Url, Response)>, String> {
    for _ in 0..5 {
        if !(if video { media(&url) } else { official(&url) }) {
            return Ok(None);
        }
        let mut request = client
            .get(url.clone())
            .header(header::USER_AGENT, USER_AGENT)
            .timeout(Duration::from_secs(8));
        request = if video {
            request
                .header(header::REFERER, REFERER)
                .header(header::RANGE, "bytes=0-31")
        } else {
            request
                .header(header::ACCEPT, "text/html")
                .header(header::ACCEPT_LANGUAGE, "en-US,en;q=0.9")
        };
        let Ok(response) = request.send().await else {
            return Ok(None);
        };
        if response.status().is_redirection() {
            let Some(next) = response
                .headers()
                .get(header::LOCATION)
                .and_then(|v| v.to_str().ok())
                .and_then(|v| url.join(v).ok())
            else {
                return Ok(None);
            };
            url = next;
            continue;
        }
        if !video
            && (matches!(response.status().as_u16(), 401 | 403) || url.path().starts_with("/login"))
        {
            return Err(ACCESS.into());
        }
        return Ok(Some((url, response)));
    }
    Ok(None)
}

async fn prefix(
    client: &Client,
    candidate: Url,
    expected: Option<u64>,
) -> Option<(Url, Vec<u8>, Option<u64>)> {
    let (url, response) = get(client, candidate, true).await.ok().flatten()?;
    let (bytes, total) = public_post_http::prefix(response, expected).await?;
    Some((url, bytes, total))
}

async fn video_format(client: &Client, v: Rendition, index: usize) -> Option<Value> {
    for candidate in &v.urls {
        let Some((url, bytes, total)) = prefix(client, candidate.clone(), v.bytes).await else {
            continue;
        };
        if bytes.get(4..8) != Some(b"ftyp") {
            continue;
        }
        return Some(
            json!({"format_id":format!("tiktok-web-{index}"),"url":url.as_str(),"width":v.width,"height":v.height,
            "tbr":v.bitrate as f64/1000.0,"filesize":total.or(v.bytes),"vcodec":v.codec,"acodec":"unknown","ext":"mp4","protocol":"https",
            "format_note":v.label(),"http_headers":{"Referer":REFERER,"User-Agent":USER_AGENT}}),
        );
    }
    None
}

/// The caller supplies a cookie-free client with automatic redirects disabled. The returned
/// direct CDN URL has been tested without account or guest cookies using the download headers.
pub(crate) async fn inspect(client: &Client, input: &str) -> Result<Option<Value>, String> {
    tokio::time::timeout(Duration::from_secs(32), inspect_inner(client, input))
        .await
        .unwrap_or(Ok(None))
}

async fn inspect_inner(client: &Client, input: &str) -> Result<Option<Value>, String> {
    let Ok(mut source) = Url::parse(input) else {
        return Ok(None);
    };
    source.set_fragment(None);
    if !official(&source) {
        return Ok(None);
    }
    let requested_id = post_id(&source).map(str::to_owned);
    if requested_id.is_none()
        && !matches!(source.host_str(), Some("vt.tiktok.com" | "vm.tiktok.com"))
        && !source.path().starts_with("/t/")
    {
        return Ok(None);
    }
    let Some((mut page, response)) = get(client, source, false).await? else {
        return Ok(None);
    };
    let Some(id) = post_id(&page).map(str::to_owned) else {
        return Ok(None);
    };
    if requested_id.as_deref().is_some_and(|v| v != id) {
        return Ok(None);
    }
    let photo_path = page.path().split('/').nth(2) == Some("photo");
    let mut item = read_item(response, &id).await?;
    if item.is_none() && photo_path {
        // TikTok's photo page can contain only the app shell. Its video route for the
        // same author and post ID serves the attachment list from the same official site.
        let mut data_page = page.clone();
        data_page.set_path(&page.path().replacen("/photo/", "/video/", 1));
        data_page.set_query(None);
        if let Some((final_url, response)) = get(client, data_page, false).await? {
            if post_id(&final_url) == Some(id.as_str()) {
                item = read_item(response, &id).await?;
            }
        }
    }
    let Some(Item {
        title,
        duration,
        variants,
        photos,
    }) = item
    else {
        return Ok(None);
    };
    let gallery = !photos.is_empty();
    if photo_path && !gallery {
        return Ok(None);
    }
    let mut formats: Vec<Value> = if gallery {
        let count = photos.len();
        let verified = stream::iter(photos.into_iter().enumerate())
            .map(|(i, photo)| photos::format(client, photo, i + 1))
            .buffered(6)
            .filter_map(std::future::ready)
            .collect::<Vec<_>>()
            .await;
        if verified.len() != count {
            return Ok(None);
        }
        verified
    } else {
        stream::iter(variants.into_iter().enumerate())
            .map(|(i, v)| video_format(client, v, i + 1))
            .buffered(4)
            .filter_map(std::future::ready)
            .collect()
            .await
    };
    if formats.is_empty() {
        return Ok(None);
    }
    if !gallery {
        formats.sort_by_key(|v| {
            std::cmp::Reverse((
                v["height"].as_u64().unwrap_or(0),
                v["width"].as_u64().unwrap_or(0),
                v["tbr"].as_f64().unwrap_or(0.) as u64,
            ))
        });
    }
    page.set_query(None);
    Ok(Some(
        json!({"id":id,"title":title,"duration":duration,"webpage_url":page.as_str(),"extractor_key":"TikTokPublic",
        "extractor":"TikTokPublic","_is_tiktok_gallery":gallery,"http_headers":{"Referer":REFERER,"User-Agent":USER_AGENT},"formats":formats}),
    ))
}

async fn read_item(response: Response, id: &str) -> Result<Option<Item>, String> {
    match public_post_http::html(response, PAGE_LIMIT).await {
        Some(html) => parse(&html, id),
        None => Ok(None),
    }
}
