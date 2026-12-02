//! The public mobile status API and its directly verified original media files.
use super::{mp4_probe, public_post_http};
use crate::manager::parse_content_range_value;
use reqwest::{header, Client, StatusCode};
use serde_json::{json, Value};
use std::time::Duration;
use url::Url;

pub(crate) const ORIGIN: &str = "https://m.weibo.cn/";
pub(crate) const UA: &str = super::tiktok::USER_AGENT;
const ACCESS: &str = "MEDIA_ACCESS_REQUIRED: 请在微博官方原帖确认观看权限";
const DRM: &str = "MEDIA_DRM_PROTECTED: 该微博视频受 DRM 保护";
const DENIED: &str = "微博作者未开放此视频的下载权限";
const THROTTLED: &str = "微博请求过于频繁，请稍后重试";
const MP4_PREFIX: u64 = 65_536;

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
struct StatusAddress<'a> {
    token: &'a str,
    author: Option<&'a str>,
}

fn decimal_id(id: &str) -> bool {
    (1..=20).contains(&id.len()) && id.bytes().all(|b| b.is_ascii_digit())
}

fn status_address(url: &Url) -> Option<StatusAddress<'_>> {
    if !public_post_http::secure(url) {
        return None;
    }
    let path = url.path();
    let path = path.strip_suffix('/').unwrap_or(path);
    let (first, token) = path.strip_prefix('/')?.split_once('/')?;
    let author = match url.host_str()? {
        "m.weibo.cn" if matches!(first, "status" | "detail") => None,
        "weibo.com" | "www.weibo.com" if decimal_id(first) => Some(first),
        _ => return None,
    };
    ((1..=20).contains(&token.len()) && token.bytes().all(|b| b.is_ascii_alphanumeric()))
        .then_some(StatusAddress { token, author })
}

pub(crate) fn is_status(url: &Url) -> bool {
    status_address(url).is_some()
}

pub(crate) fn cdn(url: &Url) -> bool {
    public_post_http::secure(url)
        && url
            .host_str()
            .is_some_and(|host| host == "f.video.weibocdn.com" || host.ends_with(".sinaimg.cn"))
}

fn flag(value: &Value, names: &[&str]) -> bool {
    names.iter().any(|name| {
        value[name].as_bool() == Some(true)
            || value[name].as_u64().is_some_and(|code| code != 0)
            || value[name].is_object()
    })
}

fn numeric_id(row: &Value) -> Option<String> {
    row["idstr"]
        .as_str()
        .or_else(|| row["id"].as_str())
        .map(str::to_owned)
        .or_else(|| row["id"].as_u64().map(|id| id.to_string()))
        .filter(|id| decimal_id(id))
}

fn item<'a>(
    root: &'a Value,
    expected: StatusAddress<'_>,
) -> Result<Option<(String, &'a Value)>, String> {
    if root["ok"].as_i64() != Some(1) {
        let message = root["msg"].as_str().unwrap_or_default();
        return if ["请登录", "登录后", "没有权限", "访问受限"]
            .iter()
            .any(|text| message.contains(text))
        {
            Err(ACCESS.into())
        } else {
            Ok(None)
        };
    }
    let post = &root["data"];
    let Some(id) = numeric_id(post) else {
        return Ok(None);
    };
    let matches_post = if decimal_id(expected.token) {
        id == expected.token
    } else {
        post["bid"].as_str() == Some(expected.token)
    };
    if !matches_post
        || expected
            .author
            .is_some_and(|author| numeric_id(&post["user"]).as_deref() != Some(author))
    {
        return Ok(None);
    }
    let Some(visibility) = post["visible"]["type"].as_i64() else {
        return Ok(None);
    };
    let page = &post["page_info"];
    let media = &page["media_info"];
    for entry in [post, page, media] {
        if flag(entry, &["drm", "is_drm", "drm_info", "require_drm"]) {
            return Err(DRM.into());
        }
        if flag(entry, &["prevent_download", "download_disabled"])
            || entry["allow_download"] == false
        {
            return Err(DENIED.into());
        }
        if flag(
            entry,
            &[
                "is_paid",
                "is_pay",
                "need_pay",
                "is_preview",
                "preview_only",
                "need_login",
            ],
        ) {
            return Err(ACCESS.into());
        }
    }
    if visibility != 0 {
        return Err(ACCESS.into());
    }
    Ok((page["type"] == "video" && media.is_object()).then_some((id, page)))
}

/// The caller uses a cookie-free HTTP client without automatic redirects.
pub(crate) async fn inspect(client: &Client, input: &str) -> Result<Option<Value>, String> {
    let Ok(source) = Url::parse(input) else {
        return Ok(None);
    };
    let Some(address) = status_address(&source) else {
        return Ok(None);
    };
    let referer = format!("{ORIGIN}status/{}", address.token);
    let Some(data) = read_status(client, address.token, &referer).await? else {
        return Ok(None);
    };
    let Some((id, current)) = item(&data, address)? else {
        return Ok(None);
    };
    let page = format!("{ORIGIN}status/{id}");
    let details = &current["media_info"];
    let headers = json!({"Referer": ORIGIN, "User-Agent": UA});
    let formats = formats(client, details, &headers).await?;
    if formats.is_empty() {
        return Ok(None);
    }
    let title = current["page_title"]
        .as_str()
        .map(str::trim)
        .filter(|s| !s.is_empty())
        .map(|s| s.chars().take(200).collect::<String>())
        .unwrap_or_else(|| format!("微博视频 {id}"));
    let duration = details["duration"]
        .as_f64()
        .filter(|duration| duration.is_finite() && *duration > 0.);
    Ok(Some(
        json!({"id":id,"webpage_url":page,"title":title,"duration":duration,
        "extractor_key":"WeiboPublic","extractor":"WeiboPublic","http_headers":headers,"formats":formats}),
    ))
}

async fn read_status(client: &Client, id: &str, page: &str) -> Result<Option<Value>, String> {
    let Ok(metadata) = client
        .get(format!("{ORIGIN}statuses/show"))
        .query(&[("id", id)])
        .header(header::USER_AGENT, UA)
        .header(header::ACCEPT, "application/json")
        .header(header::REFERER, page)
        .header("X-Requested-With", "XMLHttpRequest")
        .timeout(Duration::from_secs(9))
        .send()
        .await
    else {
        return Ok(None);
    };
    match metadata.status().as_u16() {
        200 => {}
        401 | 403 => return Err(ACCESS.into()),
        429 => return Err(THROTTLED.into()),
        _ => return Ok(None),
    }
    let Some(body) = public_post_http::html(metadata, 1024 * 1024).await else {
        return Ok(None);
    };
    Ok(serde_json::from_str(&body).ok())
}

async fn formats(client: &Client, details: &Value, headers: &Value) -> Result<Vec<Value>, String> {
    let mut formats = Vec::new();
    let mut accepted = std::collections::HashSet::new();
    for (field, format_id, label) in [
        ("stream_url_hd", "weibo-hd", "高清"),
        ("stream_url", "weibo-sd", "普通"),
    ] {
        let Some(url) = details[field]
            .as_str()
            .filter(|s| s.len() < 16384)
            .and_then(|s| Url::parse(s).ok())
            .filter(cdn)
        else {
            continue;
        };
        if !accepted.insert(url.clone()) {
            continue;
        }
        let Some((total, bytes)) = read_file(client, &url).await else {
            continue;
        };
        if mp4_probe::encrypted(&bytes) {
            return Err(DRM.into());
        }
        let Some((width, height)) = mp4_probe::video_size(&bytes) else {
            continue;
        };
        let audio = mp4_probe::audio_codec(&bytes);
        let audio_note = if audio.is_none() {
            " · 音轨待确认"
        } else {
            ""
        };
        formats.push(json!({"format_id":format_id,"format_note":format!("官方{label} · {width}×{height}{audio_note}"),
            "url":url.as_str(),"filesize":total,"width":width,"height":height,"acodec":audio,
            "ext":"mp4","protocol":"https","http_headers":headers}));
    }
    Ok(formats)
}

async fn read_file(client: &Client, url: &Url) -> Option<(u64, Vec<u8>)> {
    let mut response = client
        .get(url.clone())
        .header(header::USER_AGENT, UA)
        .header(header::REFERER, ORIGIN)
        .header(header::ACCEPT_ENCODING, "identity")
        .header(header::RANGE, format!("bytes=0-{}", MP4_PREFIX - 1))
        .timeout(Duration::from_secs(9))
        .send()
        .await
        .ok()?;
    if response.status() != StatusCode::PARTIAL_CONTENT || !cdn(response.url()) {
        return None;
    }
    let mime = response
        .headers()
        .get(header::CONTENT_TYPE)?
        .to_str()
        .ok()?
        .split(';')
        .next()?
        .trim();
    if !mime.eq_ignore_ascii_case("video/mp4") {
        return None;
    }
    let (start, end, total) = parse_content_range_value(
        response
            .headers()
            .get(header::CONTENT_RANGE)?
            .to_str()
            .ok()?,
    )?;
    let length = total.min(MP4_PREFIX);
    if start != 0
        || length.checked_sub(1) != Some(end)
        || response
            .content_length()
            .is_some_and(|value| value != length)
    {
        return None;
    }
    let mut bytes = Vec::with_capacity(length as usize);
    while let Some(chunk) = response.chunk().await.ok()? {
        if chunk.len() > length as usize - bytes.len() {
            return None;
        }
        bytes.extend_from_slice(&chunk);
    }
    (bytes.len() == length as usize && bytes.get(4..8) == Some(b"ftyp")).then_some((total, bytes))
}

#[cfg(test)]
mod tests;
