//! Read the public first-party page for the shared Kuaishou post.
use super::public_post_http::{self, secure};
use futures_util::{stream, StreamExt};
use reqwest::{header, Client, Response, StatusCode};
use serde_json::{json, Value};
use std::time::Duration;
use url::Url;

pub(crate) mod atlas;
mod photo;
#[cfg(test)]
mod tests;
pub(crate) const USER_AGENT: &str = super::tiktok::USER_AGENT;
pub(crate) const REFERER: &str = "https://www.kuaishou.com/";
const ACCESS: &str = "MEDIA_ACCESS_REQUIRED: 快手未向当前游客提供该作品，请在官方原帖确认观看权限";
const DRM: &str = "MEDIA_DRM_PROTECTED: 该作品受 DRM 保护，请使用平台授权的离线功能";
const NO_DETAIL: &str = "KUAISHOU_MISSING_PUBLIC_DETAIL";

fn post_cookie(session: Option<&str>, url: &Url) -> Option<String> {
    let session = session?;
    if !official(url) || post_id(url).is_none() || url.host_str().is_some_and(share_alias) {
        return None;
    }
    let header = crate::media_cookies::header_for_url(session, REFERER, url.as_str());
    (!header.is_empty()).then_some(header)
}

pub(crate) fn share_alias(host: &str) -> bool {
    host.strip_prefix("kph")
        .and_then(|host| host.strip_suffix(".m.chenzhongtech.com"))
        .is_some_and(|code| {
            code.len() == 5
                && code
                    .bytes()
                    .all(|b| b.is_ascii_lowercase() || b.is_ascii_digit())
        })
}

fn official(url: &Url) -> bool {
    secure(url)
        && url.host_str().is_some_and(|host| {
            matches!(
                host,
                "kuaishou.com"
                    | "www.kuaishou.com"
                    | "m.kuaishou.com"
                    | "v.kuaishou.com"
                    | "gifshow.com"
                    | "www.gifshow.com"
                    | "m.gifshow.com"
                    | "kwai.com"
                    | "www.kwai.com"
                    | "chenzhongtech.com"
                    | "v.m.chenzhongtech.com"
            ) || share_alias(host) && work_id(url.path(), "/fw/photo/").is_some()
        })
}

pub(crate) fn cdn(url: &Url) -> bool {
    secure(url) && url.host_str().is_some_and(|h| h.ends_with(".kwaicdn.com"))
}

fn post_id(url: &Url) -> Option<&str> {
    work_id(url.path(), "/short-video/").or_else(|| work_id(url.path(), "/fw/photo/"))
}

fn work_id<'a>(path: &'a str, prefix: &str) -> Option<&'a str> {
    let path = path.strip_suffix('/').unwrap_or(path);
    let id = path.strip_prefix(prefix)?;
    ((5..=64).contains(&id.len())
        && id
            .bytes()
            .all(|b| b.is_ascii_alphanumeric() || matches!(b, b'_' | b'-')))
    .then_some(id)
}

fn short_link(url: &Url) -> bool {
    url.host_str() == Some("v.kuaishou.com") && url.path().trim_matches('/').split('/').count() == 1
        || url.path().starts_with("/f/")
}

struct Fetched {
    url: Url,
    response: Response,
    share_alias_seen: bool,
}

async fn get(
    client: &Client,
    mut url: Url,
    media: bool,
    session: Option<&str>,
) -> Result<Option<Fetched>, String> {
    let mut share_alias_seen = false;
    let mut expected_id = None;
    for _ in 0..6 {
        if !media
            && secure(&url)
            && (url.host_str() == Some("captcha.zt.kuaishou.com")
                || official(&url) && url.path().starts_with("/login"))
        {
            return Err(ACCESS.into());
        }
        if !(if media {
            cdn(&url) || atlas::asset(&url)
        } else {
            official(&url)
        }) {
            return Ok(None);
        }
        if !media {
            share_alias_seen |= url.host_str().is_some_and(share_alias);
            if let Some(id) = post_id(&url) {
                if expected_id
                    .as_deref()
                    .is_some_and(|expected| expected != id)
                {
                    return Ok(None);
                }
                expected_id.get_or_insert_with(|| id.to_owned());
            }
        }
        let mut request = client
            .get(url.clone())
            .header(header::USER_AGENT, USER_AGENT)
            .header(header::REFERER, REFERER)
            .timeout(Duration::from_secs(8));
        request = if media {
            request
                .header(header::RANGE, "bytes=0-31")
                .header(header::ACCEPT_ENCODING, "identity")
        } else {
            if let Some(cookie) = post_cookie(session, &url) {
                request = request.header(header::COOKIE, cookie);
            }
            request
                .header(header::ACCEPT, "text/html,application/xhtml+xml")
                .header(header::ACCEPT_LANGUAGE, "zh-CN,zh;q=0.9")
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
        if !media && response.status().as_u16() == 429 {
            return Err("快手请求过于频繁，请稍后重试".into());
        }
        if !media && matches!(response.status().as_u16(), 401 | 403 | 405) {
            return Err(ACCESS.into());
        }
        return Ok(Some(Fetched {
            url,
            response,
            share_alias_seen,
        }));
    }
    Ok(None)
}

fn estimated_kbps(total: Option<u64>, duration_ms: Option<u64>) -> Option<u64> {
    let duration = duration_ms.filter(|duration| *duration > 0)?;
    let rounded = total?.checked_mul(8)?.checked_add(duration / 2)? / duration;
    (rounded > 0).then_some(rounded)
}

async fn verify(
    client: &Client,
    r: photo::Rendition,
    index: usize,
    duration_ms: Option<u64>,
) -> Option<Value> {
    for candidate in &r.urls {
        let Some(Fetched { url, response, .. }) = get(client, candidate.clone(), true, None)
            .await
            .ok()
            .flatten()
        else {
            continue;
        };
        let partial = response.status() == StatusCode::PARTIAL_CONTENT;
        let Some((bytes, total)) = public_post_http::prefix(response, None).await else {
            continue;
        };
        if bytes.get(4..8) != Some(b"ftyp") {
            continue;
        }
        let bitrate = estimated_kbps(total.filter(|_| partial), duration_ms);
        return Some(
            json!({"format_id":format!("kuaishou-web-{index}"),"format_note":r.label(bitrate),
            "height":r.height,"width":r.width,"tbr":bitrate,"vcodec":r.codec,"acodec":"unknown",
            "ext":"mp4","protocol":"https","url":url.as_str(),"filesize":total,"http_headers":{"Referer":REFERER,"User-Agent":USER_AGENT}}),
        );
    }
    None
}

/// The supplied client must have redirects disabled. Only HTML requests to the
/// official work can receive the local session; media transfers are verified as a guest.
pub(crate) async fn inspect(
    client: &Client,
    input: &str,
    session: Option<&str>,
) -> Result<Option<Value>, String> {
    tokio::time::timeout(
        Duration::from_secs(30),
        inspect_inner(client, input, session),
    )
    .await
    .unwrap_or(Ok(None))
}
async fn inspect_inner(
    client: &Client,
    input: &str,
    session: Option<&str>,
) -> Result<Option<Value>, String> {
    let Ok(mut source) = Url::parse(input) else {
        return Ok(None);
    };
    if source.host_str().is_some_and(share_alias) && source.fragment().is_some() {
        return Ok(None);
    }
    source.set_fragment(None);
    if !official(&source) {
        return Ok(None);
    }
    let requested = post_id(&source).map(str::to_owned);
    if requested.is_none() && !short_link(&source) {
        return Ok(None);
    }
    let share_source = source.host_str() == Some("m.gifshow.com");
    let Some(Fetched {
        url: page,
        response,
        share_alias_seen,
    }) = get(client, source, false, session).await?
    else {
        return Ok(None);
    };
    let Some(id) = post_id(&page) else {
        return Ok(None);
    };
    if requested.as_deref().is_some_and(|expected| expected != id) {
        return Ok(None);
    }
    let Some(html) = public_post_http::html(response, 3 * 1024 * 1024).await else {
        return Ok(None);
    };
    let parsed = photo::parse(&html, id);
    let needs_fallback = matches!(&parsed, Err(reason) if reason == NO_DETAIL)
        || share_alias_seen && matches!(&parsed, Ok(None));
    let detail = if needs_fallback && !share_source {
        let share = Url::parse(&format!("https://m.gifshow.com/fw/photo/{id}"))
            .map_err(|_| "快手链接无效")?;
        let Some(Fetched {
            url: alternate,
            response,
            ..
        }) = get(client, share, false, session).await?
        else {
            return Ok(None);
        };
        if post_id(&alternate) != Some(id) {
            return Ok(None);
        }
        let Some(html) = public_post_http::html(response, 3 * 1024 * 1024).await else {
            return Ok(None);
        };
        photo::parse(&html, id)
    } else {
        parsed
    };
    let photo = match detail {
        Ok(Some(photo)) => photo,
        Ok(None) => return Ok(None),
        Err(error) if error == NO_DETAIL && share_alias_seen => return Ok(None),
        Err(error) if error == NO_DETAIL => return Err(ACCESS.into()),
        Err(error) => return Err(error),
    };
    let duration_ms = photo.duration_ms;
    let mut formats: Vec<Value> = stream::iter(photo.variants.into_iter().enumerate())
        .map(|(i, r)| verify(client, r, i + 1, duration_ms))
        .buffered(4)
        .filter_map(std::future::ready)
        .collect()
        .await;
    if formats.is_empty() {
        return Ok(None);
    }
    formats.sort_by_key(|v| {
        std::cmp::Reverse((
            v["height"].as_u64().unwrap_or(0),
            v["width"].as_u64().unwrap_or(0),
            v["tbr"].as_u64().unwrap_or(0),
        ))
    });
    let canonical = format!("https://www.kuaishou.com/short-video/{id}");
    let duration = duration_ms.map(|ms| ms as f64 / 1000.);
    Ok(Some(
        json!({"id":id,"title":photo.title,"duration":duration,"webpage_url":canonical,"extractor":"KuaishouPublic","extractor_key":"KuaishouPublic",
        "formats":formats,"http_headers":{"Referer":REFERER,"User-Agent":USER_AGENT}}),
    ))
}
