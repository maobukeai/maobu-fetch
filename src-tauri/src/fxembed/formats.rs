use super::{HashSet, MediaFormat, Url, Value};

pub(super) fn check_drm(item: &Value) -> Result<(), String> {
    if ["has_drm", "_has_drm", "is_drm", "drm"]
        .iter()
        .any(|key| item[*key].as_bool() == Some(true) || item[*key].is_object())
    {
        return Err("MEDIA_DRM_PROTECTED: 该媒体受 DRM 保护，请使用平台授权的离线功能".into());
    }
    Ok(())
}

fn cdn(raw: &str, host: &str) -> Option<Url> {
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

fn dimension(n: u64) -> Option<u64> {
    (1..=32768).contains(&n).then_some(n)
}

fn declared_size(data: &Value) -> Option<(u64, u64)> {
    let source = data.get("size").filter(|v| v.is_object()).unwrap_or(data);
    Some((
        dimension(source["width"].as_u64()?)?,
        dimension(source["height"].as_u64()?)?,
    ))
}

fn path_size(url: &Url) -> Option<(u64, u64)> {
    url.path_segments()?.find_map(|s| {
        let (w, h) = s.split_once('x')?;
        Some((dimension(w.parse().ok()?)?, dimension(h.parse().ok()?)?))
    })
}

fn base(url: &Url, extension: &str, size: Option<(u64, u64)>) -> MediaFormat {
    MediaFormat {
        id: String::new(),
        label: String::new(),
        extension: Some(extension.into()),
        url: Some(url.to_string()),
        image_url: None,
        width: size.map(|s| s.0),
        height: size.map(|s| s.1),
        original_file: false,
        has_video: true,
        has_audio: false,
        audio_unknown: true,
        requires_ffmpeg: false,
        bitrate_kbps: None,
        file_size: None,
        file_size_approximate: false,
    }
}

fn photo(item: &Value, group: usize) -> Option<MediaFormat> {
    let url = cdn(item["url"].as_str()?, "pbs.twimg.com")?;
    if !url.path().starts_with("/media/") || url.path().ends_with('/') {
        return None;
    }
    let extension = url
        .query_pairs()
        .find(|(k, _)| k == "format")
        .map(|(_, v)| v.into_owned())
        .or_else(|| url.path().rsplit_once('.').map(|(_, s)| s.to_owned()))?;
    if !matches!(
        extension.as_str(),
        "jpg" | "jpeg" | "png" | "webp" | "gif" | "avif"
    ) {
        return None;
    }
    let mut f = base(&url, &extension, declared_size(item));
    f.label = format!("图片 {group}");
    f.has_video = false;
    f.audio_unknown = false;
    f.image_url.clone_from(&f.url);
    Some(f)
}

fn item_numeric_id(item: &Value) -> Option<String> {
    if let Some(raw) = item["id"]
        .as_str()
        .or_else(|| item["id_str"].as_str())
    {
        let trimmed = raw.trim();
        let tail = trimmed.rsplit_once('_').map(|(_, id)| id).unwrap_or(trimmed);
        if !tail.is_empty() && tail.bytes().all(|b| b.is_ascii_digit()) {
            return Some(tail.to_owned());
        }
    }
    item["id"].as_u64().map(|n| n.to_string())
}

fn video_url(raw: &str, item: &Value) -> Option<Url> {
    let url = cdn(raw, "video.twimg.com")?;
    let mut path = url.path_segments()?;
    match path.next()? {
        "ext_tw_video" | "amplify_video" => {
            let key = path.next()?;
            if !key.bytes().all(|b| b.is_ascii_digit())
                || key.is_empty()
                || item_numeric_id(item).as_deref() != Some(key)
            {
                return None;
            }
        }
        "tweet_video" => {
            // Animated GIF paths use a media key instead of the numeric attachment ID.
            let own = cdn(item["url"].as_str()?, "video.twimg.com")?;
            if url.path() != own.path() {
                return None;
            }
        }
        _ => return None,
    }
    Some(url)
}

fn video(variant: &Value, item: &Value, group: usize) -> Option<MediaFormat> {
    let url = video_url(variant["url"].as_str()?, item)?;
    let extension = url.path().rsplit_once('.')?.1.to_ascii_lowercase();
    if !matches!(extension.as_str(), "mp4" | "m3u8") {
        return None;
    }
    let size = declared_size(variant)
        .or_else(|| path_size(&url))
        .or_else(|| {
            (item["url"].as_str() == Some(url.as_str()) && extension == "mp4")
                .then(|| declared_size(item))
                .flatten()
        });
    let mut f = base(&url, &extension, size);
    f.bitrate_kbps = variant["bitrate"]
        .as_u64()
        .filter(|b| *b > 0)
        .map(|b| b as f64 / 1000.);
    let container = if extension == "m3u8" { "HLS" } else { "MP4" };
    f.label = match size {
        Some((w, h)) => format!("视频 {group} · {}p（{w}×{h}）· {container}", w.min(h)),
        None => format!("视频 {group} · {container}"),
    };
    if let Some(codec) = variant["codec"].as_str().filter(|s| {
        !s.is_empty()
            && s.len() <= 24
            && s.bytes()
                .all(|c| c.is_ascii_alphanumeric() || b"._-".contains(&c))
    }) {
        f.label.push_str(&format!(" · {codec}"));
    }
    if let Some(rate) = f.bitrate_kbps {
        f.label.push_str(&format!(" · {rate:.0} kbps"));
    }
    Some(f)
}

pub(super) fn for_item(item: &Value, group: usize) -> Result<Vec<MediaFormat>, String> {
    check_drm(item)?;
    match item["type"].as_str() {
        Some("photo" | "image") => return Ok(photo(item, group).into_iter().collect()),
        Some("video" | "gif" | "animated_gif") => {}
        _ => return Ok(vec![]),
    }
    let mut formats = Vec::new();
    let mut seen = HashSet::new();
    let variants = ["formats", "variants"]
        .iter()
        .filter_map(|key| item[*key].as_array())
        .flatten()
        .chain(std::iter::once(item));
    for variant in variants {
        check_drm(variant)?;
        if let Some(format) = video(variant, item, group) {
            if format.url.as_ref().is_some_and(|u| seen.insert(u.clone())) {
                formats.push(format);
            }
        }
    }
    formats.sort_by(|a, b| {
        let rank = |f: &MediaFormat| {
            (
                f.extension.as_deref() == Some("mp4"),
                f.width.unwrap_or(0) * f.height.unwrap_or(0),
                f.bitrate_kbps.unwrap_or(0.) as u64,
            )
        };
        rank(b).cmp(&rank(a))
    });
    Ok(formats)
}
