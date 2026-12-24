//! A request Referer must not replace the user's selected media source page.
use crate::media_platforms::TWITTER_SYNDICATION_EXTRACTOR;
use crate::models::{MediaProbeResult, MediaSelection, MediaType};
use std::collections::HashMap;
use url::Url;

/// 分组序号仅在同一解析器内有效。重试时不能把原来的序号套用到另一份附件列表。
pub(super) fn ensure_x_attachment(
    probe: &MediaProbeResult,
    selection: Option<&MediaSelection>,
) -> Result<(), &'static str> {
    if !matches!(
        probe.extractor.as_deref(),
        Some("FxEmbed" | TWITTER_SYNDICATION_EXTRACTOR)
    ) {
        return Ok(());
    }
    let mut groups = probe.formats.iter().map(|format| x_group(&format.id));
    let first = groups.next().flatten();
    let multiple = matches!(probe.media_type, MediaType::Mixed | MediaType::Gallery)
        || groups.any(|group| group != first);
    let previous_group = selection
        .and_then(|selection| selection.format_id.as_deref())
        .and_then(x_group)
        .is_some();
    if !multiple && !previous_group {
        return Ok(());
    }
    let selected = selection
        .filter(|selection| selection.extractor == probe.extractor)
        .and_then(|selection| selection.format_id.as_deref());
    if selected.is_some_and(|id| probe.formats.iter().any(|format| format.id == id)) {
        return Ok(());
    }
    Err("MEDIA_PROBE_ERROR:请先分析 X 原帖并选择要下载的附件")
}

fn x_group(id: &str) -> Option<&str> {
    id.strip_prefix("fx-")?
        .split_once('-')
        .map(|(group, _)| group)
}

pub(super) fn verified_public_headers(
    extractor: Option<&str>,
    source: &str,
) -> Result<Option<(&'static str, &'static str)>, &'static str> {
    use crate::media_platforms::{kuaishou_public, telegram, tiktok, weibo_public, xigua_public};
    type Target = fn(&Url) -> bool;
    let (target, ua, referer, error): (Target, _, _, _) = match extractor {
        Some("TikTokPublic") => (
            tiktok::media,
            tiktok::USER_AGENT,
            tiktok::REFERER,
            "TikTok 媒体地址无效，请重新解析原帖",
        ),
        Some("KuaishouPublic") => (
            kuaishou_public::cdn,
            kuaishou_public::USER_AGENT,
            kuaishou_public::REFERER,
            "快手媒体地址无效，请重新解析原帖",
        ),
        Some("XiguaPublic") => (
            xigua_public::cdn,
            xigua_public::USER_AGENT,
            xigua_public::REFERER,
            "西瓜视频媒体地址无效，请重新解析原帖",
        ),
        Some("WeiboPublic") => (
            weibo_public::cdn,
            weibo_public::UA,
            weibo_public::ORIGIN,
            "微博媒体地址无效，请重新解析原帖",
        ),
        Some("TelegramPublic") => (
            telegram::media,
            telegram::USER_AGENT,
            telegram::REFERER,
            "Telegram 媒体地址无效，请重新解析原帖",
        ),
        Some("Xiaohongshu") => {
            use crate::media_platforms::{xhs_media_address, xhs_media_referer, XHS_DESKTOP_UA};
            let address = xhs_media_address(source).ok_or("小红书媒体地址无效，请重新解析原帖")?;
            return Ok(Some((XHS_DESKTOP_UA, xhs_media_referer(address))));
        }
        _ => return Ok(None),
    };
    if !Url::parse(source).is_ok_and(|url| target(&url)) {
        return Err(error);
    }
    Ok(Some((ua, referer)))
}

#[derive(Clone, Copy, PartialEq, Eq)]
enum Site {
    Douyin,
    Bilibili,
    YouTube,
    TikTok,
    Twitter,
}

/// Returns true if `url` already points at a known direct media CDN host
/// (e.g. `video.twimg.com`, `pbs.twimg.com`, `douyinvod.com`, `bilivideo.com`).
pub(super) fn is_direct_media_cdn(url: &str) -> bool {
    Url::parse(url)
        .ok()
        .and_then(|parsed| parsed.host_str().and_then(cdn_site))
        .is_some()
}

/// Returns true if `url` targets Twitter/X media CDNs (`video.twimg.com`, `pbs.twimg.com`).
pub(super) fn is_twitter_cdn(url: &str) -> bool {
    Url::parse(url)
        .ok()
        .and_then(|parsed| parsed.host_str().and_then(cdn_site))
        == Some(Site::Twitter)
}

/// Returns true if `url` targets Douyin/ByteDance media CDNs.
pub(super) fn is_douyin_cdn(url: &str) -> bool {
    Url::parse(url)
        .ok()
        .and_then(|parsed| parsed.host_str().and_then(cdn_site))
        == Some(Site::Douyin)
}

/// Original source URLs always win. Only a known media CDN can restore a specific
/// source page, preferring the stored original page over a possibly unrelated Referer.
pub(super) fn probe_source<'a>(
    source: &'a str,
    original_source: Option<&'a str>,
    headers: &'a HashMap<String, String>,
) -> &'a str {
    let Some(site) = Url::parse(source)
        .ok()
        .and_then(|url| cdn_site(url.host_str()?))
    else {
        return source;
    };
    if let Some(original) = original_source.filter(|url| specific_page(url, site)) {
        return original;
    }
    let mut referer = None;
    for (name, value) in headers {
        if !name.eq_ignore_ascii_case("referer") && !name.eq_ignore_ascii_case("referrer") {
            continue;
        }
        if referer.is_some_and(|previous| previous != value.as_str()) {
            return source;
        }
        referer = Some(value.as_str());
    }
    referer
        .filter(|url| specific_page(url, site))
        .unwrap_or(source)
}

fn domain(host: &str, suffix: &str) -> bool {
    host.eq_ignore_ascii_case(suffix) || host.to_ascii_lowercase().ends_with(&format!(".{suffix}"))
}
fn cdn_site(host: &str) -> Option<Site> {
    if [
        "douyinvod.com",
        "idouyinvod.com",
        "douyincdn.com",
        "douyinpic.com",
        "byteimg.com",
        "byteplusvod.com",
        "ibytedtos.com",
        "zjcdn.com",
        "bytecdn.cn",
        "bytecdn.com",
        "snssdk.com",
        "pstatp.com",
        "amemv.com",
    ]
    .iter()
    .any(|suffix| domain(host, suffix))
    {
        Some(Site::Douyin)
    } else if ["bilivideo.com", "bilivideo.cn"]
        .iter()
        .any(|suffix| domain(host, suffix))
    {
        Some(Site::Bilibili)
    } else if domain(host, "googlevideo.com") {
        Some(Site::YouTube)
    } else if ["tiktokcdn.com", "tiktokv.com"]
        .iter()
        .any(|suffix| domain(host, suffix))
    {
        Some(Site::TikTok)
    } else if ["video.twimg.com", "pbs.twimg.com"]
        .iter()
        .any(|suffix| domain(host, suffix))
    {
        Some(Site::Twitter)
    } else {
        None
    }
}
fn digits(value: &str, minimum: usize) -> bool {
    value.len() >= minimum && value.bytes().all(|byte| byte.is_ascii_digit())
}
fn youtube_id(value: &str) -> bool {
    value.len() == 11
        && value
            .bytes()
            .all(|byte| byte.is_ascii_alphanumeric() || b"_-".contains(&byte))
}
fn specific_page(input: &str, site: Site) -> bool {
    let Ok(url) = Url::parse(input) else {
        return false;
    };
    if url.scheme() != "https"
        || !url.username().is_empty()
        || url.password().is_some()
        || url.port_or_known_default() != Some(443)
    {
        return false;
    }
    let host = url.host_str().unwrap_or("");
    let path: Vec<_> = url.path().trim_matches('/').split('/').collect();
    match site {
        Site::Douyin
            if [
                "douyin.com",
                "www.douyin.com",
                "iesdouyin.com",
                "www.iesdouyin.com",
            ]
            .contains(&host) =>
        {
            (matches!(path.as_slice(), ["video" | "note" | "slides", id] if digits(id,10)))
                || (matches!(path.as_slice(), ["share", "video" | "note" | "slides", id] if digits(id,10)))
                || (matches!(url.path(), "/" | "/discover" | "/discover/")
                    && url.query_pairs().any(|(key, value)| {
                        matches!(key.as_ref(), "modal_id" | "aweme_id" | "item_id" | "vid")
                            && digits(&value, 10)
                    }))
        }
        Site::Douyin if host == "live.douyin.com" => {
            matches!(path.as_slice(), [id] if !id.is_empty() && id.len() <= 64 && id.bytes().all(|byte|byte.is_ascii_alphanumeric()))
        }
        Site::Bilibili
            if ["bilibili.com", "www.bilibili.com", "m.bilibili.com"].contains(&host) =>
        {
            matches!(path.as_slice(), ["video", id] if (id.starts_with("BV") && id.len()==12 && id.bytes().all(|byte|byte.is_ascii_alphanumeric())) || id.strip_prefix("av").is_some_and(|id|digits(id,1)))
                || matches!(path.as_slice(), ["bangumi","play",id] if id.strip_prefix("ep").or_else(||id.strip_prefix("ss")).is_some_and(|id|digits(id,1)))
        }
        Site::YouTube
            if [
                "youtube.com",
                "www.youtube.com",
                "m.youtube.com",
                "music.youtube.com",
            ]
            .contains(&host) =>
        {
            (url.path() == "/watch"
                && url
                    .query_pairs()
                    .any(|(key, value)| key == "v" && youtube_id(&value)))
                || matches!(path.as_slice(), ["shorts"|"embed"|"live",id] if youtube_id(id))
        }
        Site::YouTube if host == "youtu.be" => matches!(path.as_slice(), [id] if youtube_id(id)),
        Site::TikTok if ["tiktok.com", "www.tiktok.com", "m.tiktok.com"].contains(&host) => {
            matches!(path.as_slice(), [user,"video"|"photo",id] if user.starts_with('@') && user.len()>1 && digits(id,10))
        }
        Site::Twitter
            if [
                "x.com",
                "www.x.com",
                "mobile.x.com",
                "m.x.com",
                "twitter.com",
                "www.twitter.com",
                "mobile.twitter.com",
                "m.twitter.com",
            ]
            .contains(&host) =>
        {
            matches!(path.as_slice(), [_, "status" | "statuses", id] if digits(id, 1))
                || matches!(path.as_slice(), [_, "status" | "statuses", id, "video" | "photo", n] if digits(id, 1) && digits(n, 1))
                || matches!(path.as_slice(), ["i", "web", "status" | "statuses", id] if digits(id, 1))
                || matches!(path.as_slice(), ["i", "web", "status" | "statuses", id, "video" | "photo", n] if digits(id, 1) && digits(n, 1))
        }
        _ => false,
    }
}

#[cfg(test)]
#[path = "media_source/tests.rs"]
mod tests;
