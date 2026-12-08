//! Read a single public message through Telegram's official post widget.
use super::public_post_http::{self, secure};
use reqwest::{header, Client};
use serde_json::{json, Value};
use std::time::Duration;
use url::Url;

mod attachment;
mod history;
mod scan;
#[cfg(test)]
mod tests;
mod verify;
mod widget;

pub(crate) use scan::scan;
pub(crate) use verify::download_mime;

pub(crate) const REFERER: &str = "https://t.me/";
pub(crate) const USER_AGENT: &str = "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/142.0.0.0 Safari/537.36";
const ACCESS: &str = "MEDIA_ACCESS_REQUIRED: Telegram 未公开这条消息的视频。请在 Telegram 中打开原消息，有权限时使用官方的保存功能。";
const PROTECTED: &str = "MEDIA_DRM_PROTECTED: Telegram 已限制保存这条消息的媒体。";
const NETWORK: &str = "MEDIA_PROBE_ERROR: 无法连接 Telegram，请检查网络设置后重试。";
const RATE_LIMIT: &str = "MEDIA_PROBE_ERROR: Telegram 请求过于频繁，请稍后重试。";
const INVALID: &str =
    "MEDIA_PROBE_ERROR: 请在 Telegram 视频所在消息上选择“复制链接”，再粘贴消息链接。";
const NO_VIDEO: &str =
    "MEDIA_ACCESS_REQUIRED: 这条 Telegram 消息的公开预览没有可下载的视频，可在 Telegram 查看原消息。";
const WIDGET_LIMIT: usize = 512 * 1024;

#[derive(Debug, PartialEq, Eq)]
struct PublicPost<'a> {
    username: &'a str,
    id: u32,
}

impl PublicPost<'_> {
    fn matches(&self, value: &str) -> bool {
        value.split_once('/').is_some_and(|(username, id)| {
            username.eq_ignore_ascii_case(self.username) && message_id(id) == Some(self.id)
        })
    }

    fn permalink(&self) -> String {
        format!("{REFERER}{}/{}", self.username, self.id)
    }
}

pub(crate) fn official(url: &Url) -> bool {
    secure(url)
        && matches!(
            url.host_str(),
            Some("t.me" | "telegram.me" | "telegram.dog")
        )
}

pub(crate) fn media(url: &Url) -> bool {
    if !secure(url) || url.as_str().len() > 16384 {
        return false;
    }
    let cdn = url
        .host_str()
        .and_then(|host| host.strip_prefix("cdn"))
        .and_then(|host| {
            host.strip_suffix(".telesco.pe")
                .or_else(|| host.strip_suffix(".cdn-telegram.org"))
                .or_else(|| host.strip_suffix(".telegram-cdn.org"))
        });
    let file = url.path().strip_prefix("/file/");
    cdn.is_some_and(|value| {
        let digits = value.strip_prefix('-').unwrap_or(value);
        (1..=3).contains(&digits.len()) && digits.bytes().all(|byte| byte.is_ascii_digit())
    }) && file.is_some_and(|value| {
        !value.is_empty()
            && value
                .bytes()
                .all(|byte| byte.is_ascii_alphanumeric() || matches!(byte, b'-' | b'_' | b'.'))
            && !matches!(value, "." | "..")
    })
}

pub(crate) fn video_mime(value: &str) -> bool {
    let mime = value.split(';').next().unwrap_or_default().trim();
    [
        "video/mp4",
        "application/mp4",
        "video/webm",
        "video/x-matroska",
        "application/octet-stream",
    ]
    .iter()
    .any(|item| mime.eq_ignore_ascii_case(item))
}

fn message_id(value: &str) -> Option<u32> {
    if value.is_empty() || !value.bytes().all(|byte| byte.is_ascii_digit()) {
        return None;
    }
    value
        .parse::<u32>()
        .ok()
        .filter(|id| (1..=i32::MAX as u32).contains(id))
}

fn channel_id(value: &str) -> bool {
    value.bytes().all(|byte| byte.is_ascii_digit()) && value.parse::<i64>().is_ok_and(|id| id > 0)
}

fn username(value: &str) -> bool {
    value.len() <= 32
        && value
            .as_bytes()
            .first()
            .is_some_and(u8::is_ascii_alphabetic)
        && value
            .bytes()
            .all(|byte| byte.is_ascii_alphanumeric() || byte == b'_')
        && ![
            "addemoji",
            "addlist",
            "addstickers",
            "auth",
            "c",
            "contact",
            "invoice",
            "joinchat",
            "login",
            "proxy",
            "s",
            "share",
            "socks",
        ]
        .iter()
        .any(|reserved| value.eq_ignore_ascii_case(reserved))
}

fn strip_trailing_punctuation(raw: &str) -> &str {
    raw.trim().trim_end_matches(|ch: char| {
        matches!(
            ch,
            '，' | '。' | '；' | '、' | '！' | ',' | ';' | '!' | '）' | ')' | '】' | ']' | '"' | '\''
        )
    })
}

pub(crate) fn normalize_official_url(input: &str) -> Option<Url> {
    let cleaned = strip_trailing_punctuation(input);
    if cleaned.is_empty() || cleaned.len() > 8192 {
        return None;
    }
    if cleaned.starts_with("tg://") || cleaned.starts_with("TG://") {
        return normalize_tg_scheme(cleaned);
    }
    let prefixed;
    let candidate = if !cleaned.contains("://") {
        let lower = cleaned.to_ascii_lowercase();
        if lower.starts_with("t.me/")
            || lower.starts_with("www.t.me/")
            || lower.starts_with("telegram.me/")
            || lower.starts_with("www.telegram.me/")
            || lower.starts_with("telegram.dog/")
            || lower.starts_with("www.telegram.dog/")
        {
            prefixed = format!("https://{cleaned}");
            prefixed.as_str()
        } else {
            cleaned
        }
    } else {
        cleaned
    };
    let mut url = Url::parse(candidate).ok()?;
    url.set_fragment(None);
    if !url.username().is_empty() || url.password().is_some() {
        return None;
    }
    let host = url.host_str()?.to_ascii_lowercase();
    let canonical_host = host.strip_prefix("www.").unwrap_or(&host);
    if !matches!(canonical_host, "t.me" | "telegram.me" | "telegram.dog") {
        return None;
    }
    match url.scheme() {
        "https" if url.port_or_known_default() == Some(443) => (),
        "http" if url.port_or_known_default() == Some(80) => {
            url.set_scheme("https").ok()?;
            url.set_port(None).ok()?;
        }
        _ => return None,
    }
    if host != canonical_host {
        url.set_host(Some(canonical_host)).ok()?;
    }
    official(&url).then_some(url)
}

fn normalize_tg_scheme(raw: &str) -> Option<Url> {
    let url = Url::parse(raw).ok()?;
    let host = url.host_str()?.to_ascii_lowercase();
    let query = |name: &str| {
        url.query_pairs()
            .find(|(k, _)| k.eq_ignore_ascii_case(name))
            .map(|(_, v)| v.into_owned())
    };
    let mut out = match host.as_str() {
        "resolve" => {
            let domain = query("domain")?;
            if !username(&domain) {
                return None;
            }
            let base = match (query("thread"), query("post")) {
                (Some(thread), Some(post))
                    if message_id(&thread).is_some() && message_id(&post).is_some() =>
                {
                    format!("https://t.me/{domain}/{thread}/{post}")
                }
                (_, Some(post)) if message_id(&post).is_some() => {
                    format!("https://t.me/{domain}/{post}")
                }
                (_, None) => format!("https://t.me/{domain}"),
                _ => return None,
            };
            Url::parse(&base).ok()?
        }
        "privatepost" => {
            let channel = query("channel")?;
            let post = query("post")?;
            if !channel_id(&channel) || message_id(&post).is_none() {
                return None;
            }
            let base = match query("thread") {
                Some(thread) if message_id(&thread).is_some() => {
                    format!("https://t.me/c/{channel}/{thread}/{post}")
                }
                _ => format!("https://t.me/c/{channel}/{post}"),
            };
            Url::parse(&base).ok()?
        }
        _ => return None,
    };
    for key in ["single", "comment", "thread", "t"] {
        if let Some(value) = query(key) {
            if key == "single" {
                out.query_pairs_mut()
                    .append_pair("single", if value == "1" { "1" } else { "" });
            } else if key == "t" {
                if !value.is_empty()
                    && value.len() <= 32
                    && value.bytes().all(|b| {
                        b.is_ascii_digit() || matches!(b, b':' | b'h' | b'm' | b's' | b'H' | b'M' | b'S')
                    })
                {
                    out.query_pairs_mut().append_pair("t", &value);
                }
            } else if message_id(&value).is_some() {
                out.query_pairs_mut().append_pair(key, &value);
            }
        }
    }
    official(&out).then_some(out)
}

fn public_post(url: &Url) -> Result<PublicPost<'_>, &'static str> {
    let parts: Vec<_> = url
        .path()
        .trim_end_matches('/')
        .trim_start_matches('/')
        .split('/')
        .collect();
    match parts.as_slice() {
        ["c", channel, post] if channel_id(channel) && message_id(post).is_some() => {
            return Err(ACCESS)
        }
        ["c", channel, topic, post]
            if channel_id(channel) && message_id(topic).is_some() && message_id(post).is_some() =>
        {
            return Err(ACCESS)
        }
        _ => (),
    }
    let (name, id) = match parts.as_slice() {
        ["s", name, id] | [name, id] => (name, id),
        ["s", name, topic, id] | [name, topic, id] if message_id(topic).is_some() => (name, id),
        _ => return Err(INVALID),
    };
    let id = message_id(id).filter(|_| username(name)).ok_or(INVALID)?;
    if url.query_pairs().any(|(key, _)| key == "comment") {
        return Err(ACCESS);
    }
    Ok(PublicPost { username: name, id })
}

/// A supported exact public or account-only message, with no login or tracking parameters.
pub(crate) fn authorized_message_url(input: &str) -> Option<String> {
    if input.len() > 2048 {
        return None;
    }
    let link = normalize_official_url(input)?;
    if !matches!(public_post(&link), Ok(_) | Err(ACCESS)) {
        return None;
    }
    Some(scan::original_link(&link))
}

/// Accepts either an exact authorized message URL OR a canonical channel/group home URL
/// (`https://t.me/<username>`, `https://t.me/s/<username>`, `https://t.me/c/<channel_id>`)
/// so Telegram Web K can open channels whose anonymous web preview (`t.me/s/`) is disabled.
pub(crate) fn authorized_web_url(input: &str) -> Option<String> {
    if let Some(msg) = authorized_message_url(input) {
        return Some(msg);
    }
    if input.len() > 2048 {
        return None;
    }
    let link = normalize_official_url(input)?;
    let parts: Vec<&str> = link
        .path()
        .trim_matches('/')
        .split('/')
        .filter(|s| !s.is_empty())
        .collect();
    match parts.as_slice() {
        [user] | ["s", user] if username(user) => Some(format!("https://t.me/{user}")),
        ["c", ch]
            if ch
                .parse::<i64>()
                .ok()
                .is_some_and(|v| v > 0) =>
        {
            Some(format!("https://t.me/c/{ch}"))
        }
        _ => None,
    }
}

/// `client` must have automatic redirects disabled and no stored cookies or authorization.
pub(crate) async fn inspect(client: &Client, input: &str) -> Result<Option<Value>, String> {
    if input.len() > 8192 {
        return Ok(None);
    }
    let Some(source) = normalize_official_url(input) else {
        return Ok(None);
    };
    let post = public_post(&source).map_err(str::to_owned)?;
    let permalink = post.permalink();
    let url = format!("{permalink}?embed=1&single=1");
    let response = client
        .get(&url)
        .header(header::USER_AGENT, USER_AGENT)
        .header(header::ACCEPT, "text/html")
        .timeout(Duration::from_secs(12))
        .send()
        .await
        .map_err(|err| {
            tracing::warn!(
                timeout = err.is_timeout(),
                connect = err.is_connect(),
                request = err.is_request(),
                "telegram public widget inspect request failed"
            );
            NETWORK.to_owned()
        })?;
    let code = response.status().as_u16();
    match code {
        200 => (),
        301..=399 | 401 | 403 | 404 | 410 => return Err(ACCESS.into()),
        429 => return Err(RATE_LIMIT.into()),
        _ => return Err(NETWORK.into()),
    }
    let html = public_post_http::html(response, WIDGET_LIMIT)
        .await
        .ok_or(NETWORK)?;
    let candidate = match widget::video(&html, &post) {
        widget::Video::Original(url) => url,
        widget::Video::Protected => return Err(PROTECTED.into()),
        widget::Video::NoVideo => return Err(NO_VIDEO.into()),
        widget::Video::Unavailable => return Err(ACCESS.into()),
    };
    let (url, size, ext) = verify_video(client, candidate).await?;
    Ok(Some(json!({
        "title": format!("Telegram {}-{}", post.username, post.id),
        "webpage_url": permalink,
        "extractor": "TelegramPublic",
        "extractor_key": "TelegramPublic",
        "formats": [{"format_id":"telegram-original", "url":url.as_str(), "ext":ext,
            "protocol":"https", "filesize":size, "format_note": if ext == "mp4" { "公开 MP4" } else { "公开视频" },
            "vcodec":"unknown", "acodec":"unknown",
            "http_headers":{"Referer":REFERER, "User-Agent":USER_AGENT}}]
    })))
}

async fn verify_video(
    client: &Client,
    url: Url,
) -> Result<(Url, Option<u64>, &'static str), String> {
    let response = client
        .get(url.clone())
        .header(header::USER_AGENT, USER_AGENT)
        .header(header::REFERER, REFERER)
        .header(header::RANGE, "bytes=0-31")
        .timeout(Duration::from_secs(10))
        .send()
        .await
        .map_err(|_| NETWORK.to_owned())?;
    if response.status().as_u16() == 429 {
        return Err(RATE_LIMIT.into());
    }
    let mime = response
        .headers()
        .get(header::CONTENT_TYPE)
        .and_then(|value| value.to_str().ok())
        .map(|value| value.split(';').next().unwrap_or_default().trim().to_ascii_lowercase())
        .unwrap_or_default();
    if !media(response.url()) || !video_mime(&mime) {
        return Err(NO_VIDEO.into());
    }
    if let Some((bytes, total)) = public_post_http::prefix(response, None).await {
        if bytes.get(4..8) == Some(b"ftyp") {
            return Ok((url, total, "mp4"));
        }
        if bytes.starts_with(&[0x1a, 0x45, 0xdf, 0xa3]) {
            let ext = if mime == "video/x-matroska" { "mkv" } else { "webm" };
            return Ok((url, total, ext));
        }
    }
    Err(NO_VIDEO.into())
}
