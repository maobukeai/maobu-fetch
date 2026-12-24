//! X's public embed response can carry the post's video in a unified card.
use super::native_tracks;
use serde_json::{json, Value};
use std::collections::HashSet;
use url::Url;

const RESPONSE_LIMIT: usize = 2 * 1024 * 1024;
const MEDIA_LIMIT: usize = 16;
pub(crate) const TWITTER_SYNDICATION_EXTRACTOR: &str = "TwitterSyndication";
const ACCESS_REQUIRED: &str =
    "MEDIA_ACCESS_REQUIRED: X 没有公开此帖的媒体，请在 X 原帖确认访问权限";

pub(crate) fn syndication_token(tweet_id: &str) -> String {
    let Ok(num) = tweet_id.parse::<f64>() else {
        return "5".into();
    };
    if !num.is_finite() || num <= 0.0 {
        return "5".into();
    }
    let scaled = (num / 1e15) * std::f64::consts::PI;
    let encoded = float_to_base36(scaled);
    let cleaned: String = encoded
        .chars()
        .filter(|&c| c != '.' && c != '0')
        .collect();
    if cleaned.is_empty() {
        "5".into()
    } else {
        cleaned
    }
}

fn float_to_base36(value: f64) -> String {
    const DIGITS: &[u8] = b"0123456789abcdefghijklmnopqrstuvwxyz";
    let mut int_part = value.trunc() as u64;
    let mut frac = value.fract();
    let mut out = Vec::new();
    if int_part == 0 {
        out.push(b'0');
    } else {
        while int_part > 0 {
            out.push(DIGITS[(int_part % 36) as usize]);
            int_part /= 36;
        }
        out.reverse();
    }
    out.push(b'.');
    for _ in 0..10 {
        frac *= 36.0;
        let digit = (frac.trunc() as usize).min(35);
        out.push(DIGITS[digit]);
        frac = frac.fract();
        if frac <= 1e-12 {
            break;
        }
    }
    String::from_utf8(out).unwrap_or_default()
}

pub(crate) async fn fetch_twitter_tweet_detail_with_client(
    tweet_id: &str,
    client: &reqwest::Client,
) -> Result<Value, String> {
    if !valid_status_id(tweet_id) {
        return Err("X 帖子编号无效".into());
    }
    let token = syndication_token(tweet_id);
    let mut response = client
        .get("https://cdn.syndication.twimg.com/tweet-result")
        .query(&[("id", tweet_id), ("lang", "en"), ("token", token.as_str())])
        .header(reqwest::header::ACCEPT, "application/json")
        .header(reqwest::header::USER_AGENT, "MaobuFetch")
        .send()
        .await
        .map_err(|_| "无法连接 X 公开媒体接口，请检查网络或代理")?;
    match response.status().as_u16() {
        200 => {}
        401 | 403 | 451 => return Err(ACCESS_REQUIRED.into()),
        404 | 410 => return Err("X 公开媒体接口找不到此帖，请在原帖确认链接".into()),
        status => return Err(format!("X 公开媒体接口返回 HTTP {status}，请稍后重试")),
    }
    if response
        .content_length()
        .is_some_and(|n| n > RESPONSE_LIMIT as u64)
    {
        return Err("X 公开帖子信息过大".into());
    }
    let mut body = Vec::new();
    while let Some(chunk) = response
        .chunk()
        .await
        .map_err(|_| "读取 X 公开帖子时连接中断")?
    {
        if chunk.len() > RESPONSE_LIMIT - body.len() {
            return Err("X 公开帖子信息过大".into());
        }
        body.extend_from_slice(&chunk);
    }
    let value = serde_json::from_slice::<Value>(&body).map_err(|_| "X 未返回可读取的公开帖子")?;
    validate_response(&value, tweet_id)?;
    Ok(value)
}

fn validate_response(value: &Value, tweet_id: &str) -> Result<(), String> {
    check_drm(value)?;
    let kind = value["__typename"].as_str().unwrap_or_default();
    if ["possibly_sensitive", "isProtected"]
        .iter()
        .any(|flag| value[*flag] == true)
        || value["user"]["protected"] == true
        || !value["tombstone"].is_null()
        || matches!(kind, "TweetTombstone" | "TweetUnavailable")
        || value["withheld_in_countries"]
            .as_array()
            .is_some_and(|regions| !regions.is_empty())
    {
        return Err(ACCESS_REQUIRED.into());
    }
    if value["id_str"].as_str() != Some(tweet_id) {
        return Err("X 公开接口未返回所选帖子，请核对原帖链接".into());
    }
    Ok(())
}

pub(crate) fn valid_status_id(id: &str) -> bool {
    (1..=20).contains(&id.len()) && !id.starts_with('0') && id.bytes().all(|b| b.is_ascii_digit())
}

pub(crate) fn extract_twitter_status_id(raw: &str) -> Option<String> {
    let url = Url::parse(raw.trim()).ok()?;
    if !matches!(url.scheme(), "https" | "http")
        || !url.username().is_empty()
        || url.password().is_some()
        || url.port().is_some()
        || !matches!(
            url.host_str()?,
            "x.com"
                | "www.x.com"
                | "m.x.com"
                | "mobile.x.com"
                | "twitter.com"
                | "www.twitter.com"
                | "m.twitter.com"
                | "mobile.twitter.com"
        )
    {
        return None;
    }
    let parts: Vec<_> = url.path().trim_matches('/').split('/').collect();
    let tail = parts.strip_prefix(&["i", "web"]).or_else(|| {
        let (user, tail) = parts.split_first()?;
        ((1..=30).contains(&user.len())
            && user.bytes().all(|b| b.is_ascii_alphanumeric() || b == b'_'))
        .then_some(tail)
    })?;
    let ["status" | "statuses", id, suffix @ ..] = tail else {
        return None;
    };
    let suffix = match suffix.last() {
        Some(lang) if lang.len() == 2 && lang.bytes().all(|b| b.is_ascii_lowercase()) => {
            &suffix[..suffix.len() - 1]
        }
        _ => suffix,
    };
    let valid_suffix = match suffix {
        [] => true,
        ["photo" | "video", index] => {
            !index.is_empty() && index.bytes().all(|b| b.is_ascii_digit())
        }
        _ => false,
    };
    (valid_status_id(id) && valid_suffix).then(|| (*id).to_owned())
}

pub(crate) fn convert_twitter_tweet_to_yt_dlp_json(detail: &Value) -> Result<Value, String> {
    let mut media = PostMedia::default();
    if let Some(entries) = detail["mediaDetails"].as_array() {
        for entry in entries.iter().take(MEDIA_LIMIT) {
            media.add_entry(entry)?;
        }
    }
    if media.attachments.is_empty() {
        add_unified_card(&mut media, &detail["card"])?;
    }
    if media.attachments.is_empty() && detail["video"].is_object() {
        let video = &detail["video"];
        check_media(video)?;
        media.thumbnail = cdn_url(&video["poster"], "pbs.twimg.com");
        media.add_video(video, "durationMs")?;
    }
    if media.attachments.is_empty() {
        if let Some(photos) = detail["photos"].as_array() {
            for photo in photos.iter().take(MEDIA_LIMIT) {
                check_media(photo)?;
                media.add_photo(&photo["url"], photo);
            }
        }
    }
    if media.thumbnail.is_none() {
        media.thumbnail = media
            .thumbnails
            .first()
            .and_then(|thumb| cdn_url(&thumb["url"], "pbs.twimg.com"));
    }
    let count = media.attachments.len();
    let photos = media.thumbnails.len();
    let videos = count - photos;
    Ok(json!({
        "id": detail["id_str"],
        "title": detail["text"].as_str().unwrap_or("Twitter 媒体"),
        "extractor": "twitter",
        "extractor_key": TWITTER_SYNDICATION_EXTRACTOR,
        "uploader": detail["user"]["name"].as_str().or_else(|| detail["user"]["screen_name"].as_str()),
        "uploader_id": detail["user"]["screen_name"],
        "thumbnail": media.thumbnail.map(|url| url.to_string()),
        "thumbnails": media.thumbnails,
        "formats": flatten_attachments(media.attachments, videos > 0),
        "duration": media.duration.filter(|_| videos == 1),
        "_twitter_attachment_count": count,
        "_is_twitter_gallery": photos > 0 && videos == 0,
        "_is_twitter_mixed": photos > 0 && videos > 0,
    }))
}

// Match FxEmbed's attachment/quality IDs only when video selection is ambiguous.
// Single videos and photo galleries keep their existing IDs for saved selections.
fn flatten_attachments(mut attachments: Vec<Vec<Value>>, has_video: bool) -> Vec<Value> {
    if has_video && attachments.len() > 1 {
        for (group, formats) in attachments.iter_mut().enumerate() {
            for (rank, format) in formats.iter_mut().enumerate() {
                format["format_id"] = json!(format!("fx-{}-{}", group + 1, rank + 1));
            }
        }
    }
    attachments.into_iter().flatten().collect()
}

fn add_unified_card(media: &mut PostMedia, card: &Value) -> Result<(), String> {
    let Some(raw) = card["binding_values"]["unified_card"]["string_value"].as_str() else {
        return Ok(());
    };
    let Ok(data) = serde_json::from_str::<Value>(raw) else {
        return Ok(());
    };
    check_drm(&data)?;
    if let Some(components) = data["components"].as_array() {
        for name in components
            .iter()
            .filter_map(Value::as_str)
            .take(MEDIA_LIMIT)
        {
            let component = &data["component_objects"][name];
            if component["type"] == "media" {
                if let Some(id) = component["data"]["id"].as_str() {
                    media.add_entry(&data["media_entities"][id])?;
                }
            }
        }
    }
    Ok(())
}

fn check_drm(entry: &Value) -> Result<(), String> {
    if ["has_drm", "_has_drm", "is_drm", "drm"]
        .iter()
        .any(|field| entry[*field] == true || entry[*field].is_object())
    {
        return Err("MEDIA_DRM_PROTECTED: 该媒体受 DRM 保护，请使用平台授权的离线功能".into());
    }
    Ok(())
}

fn check_media(entry: &Value) -> Result<(), String> {
    check_drm(entry)?;
    let warnings = entry["sensitive_media_warning"].as_object();
    if warnings.is_some_and(|fields| fields.values().any(|value| value == true))
        || ["ext_media_availability", "mediaAvailability"]
            .iter()
            .any(|field| {
                entry[*field]["status"]
                    .as_str()
                    .is_some_and(|status| !status.eq_ignore_ascii_case("available"))
            })
    {
        return Err(ACCESS_REQUIRED.into());
    }
    Ok(())
}

fn cdn_url(value: &Value, host: &str) -> Option<Url> {
    let raw = value.as_str()?;
    if raw.len() > 16_384 || raw.contains('\\') || raw.chars().any(char::is_control) {
        return None;
    }
    let url = Url::parse(raw).ok()?;
    (url.scheme() == "https"
        && url.host_str() == Some(host)
        && url.port().is_none()
        && url.username().is_empty()
        && url.password().is_none()
        && url.fragment().is_none())
    .then_some(url)
}

#[derive(Default)]
struct PostMedia {
    attachments: Vec<Vec<Value>>,
    thumbnails: Vec<Value>,
    thumbnail: Option<Url>,
    seen_urls: HashSet<Url>,
    duration: Option<f64>,
}

impl PostMedia {
    fn add_entry(&mut self, entry: &Value) -> Result<(), String> {
        check_media(entry)?;
        if self.thumbnail.is_none() {
            self.thumbnail = cdn_url(&entry["media_url_https"], "pbs.twimg.com");
        }
        if let Some(video) = entry.get("video_info").filter(|v| v.is_object()) {
            check_media(video)?;
            self.add_video(video, "duration_millis")?;
        } else if entry["type"] == "photo" {
            self.add_photo(&entry["media_url_https"], &entry["original_info"]);
        }
        Ok(())
    }

    fn add_photo(&mut self, raw: &Value, size: &Value) {
        let Some(mut url) =
            cdn_url(raw, "pbs.twimg.com").filter(|url| url.path().starts_with("/media/"))
        else {
            return;
        };
        let pairs: Vec<_> = url
            .query_pairs()
            .filter(|(k, _)| k != "name")
            .map(|(k, v)| (k.into_owned(), v.into_owned()))
            .collect();
        let extension = pairs
            .iter()
            .find(|(k, _)| k == "format")
            .map(|(_, v)| v.as_str())
            .or_else(|| url.path().rsplit_once('.').map(|(_, ext)| ext))
            .unwrap_or("jpg")
            .to_owned();
        if !matches!(
            extension.as_str(),
            "jpg" | "jpeg" | "png" | "webp" | "gif" | "avif"
        ) {
            return;
        }
        url.query_pairs_mut()
            .clear()
            .extend_pairs(pairs)
            .append_pair("name", "orig");
        if !self.seen_urls.insert(url.clone()) {
            return;
        }
        let url = url.to_string();
        self.thumbnails.push(json!({"url": url}));
        let index = self.thumbnails.len();
        self.attachments.push(vec![json!({
            "format_id":format!("image-{index}"), "format_note":format!("图片 {index}"),
            "url":url, "ext":extension, "vcodec":"none", "acodec":"none",
            "width":size["width"].as_u64().or_else(|| size["w"].as_u64()),
            "height":size["height"].as_u64().or_else(|| size["h"].as_u64()),
        })]);
    }

    fn add_video(&mut self, video: &Value, duration_key: &str) -> Result<(), String> {
        let Some(variants) = video["variants"].as_array() else {
            return Ok(());
        };
        for variant in variants {
            check_media(variant)?;
        }
        let mut progressive: Vec<_> = variants.iter().filter_map(mp4_variant).collect();
        progressive.sort_by_key(|item| std::cmp::Reverse(item.bitrate));
        let mut formats = Vec::new();
        let mut seen_ids = HashSet::new();
        for (idx, item) in progressive.into_iter().take(MEDIA_LIMIT).enumerate() {
            let codecs = native_tracks::read(item.source, None);
            if codecs.video.as_deref() == Some("none") || !self.seen_urls.insert(item.url.clone()) {
                continue;
            }
            let base_id = match (item.size, item.bitrate) {
                (Some((_, height)), _) => format!("http-{height}"),
                (None, Some(bitrate)) => format!("http-{}", bitrate / 1000),
                _ => format!("http-mp4-{idx}"),
            };
            let id = if seen_ids.insert(base_id.clone()) {
                base_id
            } else {
                format!("{base_id}-1-{idx}")
            };
            let label = item.size.map_or_else(
                || "MP4 原文件".into(),
                |(w, h)| format!("{w}×{h} · MP4 原文件"),
            );
            formats.push(json!({
                "format_id":id, "url":item.url.as_str(), "ext":"mp4", "protocol":"https",
                "format_note":label, "vcodec":codecs.video, "acodec":codecs.audio,
                "width":item.size.map(|s| s.0), "height":item.size.map(|s| s.1),
                "tbr":item.bitrate.map(|rate| rate / 1000),
            }));
        }
        if !formats.is_empty() {
            self.attachments.push(formats);
            self.duration = video[duration_key]
                .as_u64()
                .filter(|ms| *ms > 0)
                .map(|ms| ms as f64 / 1000.);
        }
        Ok(())
    }
}

struct Mp4Variant<'a> {
    source: &'a Value,
    url: Url,
    bitrate: Option<u64>,
    size: Option<(u64, u64)>,
}

fn mp4_variant(source: &Value) -> Option<Mp4Variant<'_>> {
    if source["content_type"]
        .as_str()
        .or_else(|| source["type"].as_str())
        != Some("video/mp4")
    {
        return None;
    }
    let url = cdn_url(
        source.get("url").unwrap_or(&source["src"]),
        "video.twimg.com",
    )?;
    if !url.path().ends_with(".mp4") {
        return None;
    }
    let size = url.path_segments()?.find_map(|segment| {
        let (width, height) = segment.split_once('x')?;
        let (width, height) = (width.parse().ok()?, height.parse().ok()?);
        ((1..=32768).contains(&width) && (1..=32768).contains(&height)).then_some((width, height))
    });
    Some(Mp4Variant {
        source,
        url,
        size,
        bitrate: source["bitrate"].as_u64().filter(|rate| *rate > 0),
    })
}

#[cfg(test)]
mod tests;
