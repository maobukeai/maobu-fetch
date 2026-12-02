use serde_json::{json, Value};
use std::{borrow::Cow, collections::HashSet};
use url::Url;

fn is_rednote_cdn(url: &Url) -> bool {
    url.scheme() == "https" && url.port().is_none() && url.username().is_empty()
        && url.password().is_none() && url.host_str().is_some_and(|host| {
            host == "rednotecdn.com" || host.ends_with(".rednotecdn.com")
        })
}

pub(crate) fn xhs_media_referer(address: &str) -> &'static str {
    if Url::parse(address).is_ok_and(|url| is_rednote_cdn(&url)) {
        super::share::REDNOTE_ORIGIN
    } else {
        super::share::XHS_ORIGIN
    }
}

/// Only use URLs supplied by the original note. Raw IDs and traces are not playable media.
pub(crate) fn xhs_media_address(address: &str) -> Option<&str> {
    let url = Url::parse(address).ok()?;
    if is_rednote_cdn(&url) {
        return Some(address);
    }
    let host = url.host_str()?;
    (matches!(url.scheme(), "http" | "https")
        && url.port().is_none()
        && url.username().is_empty()
        && url.password().is_none()
        && (host == "xhscdn.com" || host.ends_with(".xhscdn.com") || host == "ci.xiaohongshu.com"))
        .then_some(address)
}

fn original_media_address(address: &str) -> Option<Cow<'_, str>> {
    if let Some(accepted) = xhs_media_address(address) {
        return Some(Cow::Borrowed(accepted));
    }
    // The HTTPS RedNote page itself serves these CDN images over HTTPS while its
    // first-party metadata still uses http. Keep the remainder of the URL intact.
    let mut url = Url::parse(address).ok()?;
    if url.scheme() != "http" || url.port().is_some() {
        return None;
    }
    url.set_scheme("https").ok()?;
    is_rednote_cdn(&url).then(|| Cow::Owned(url.to_string()))
}

fn image_extension(address: &str) -> &'static str {
    let Ok(url) = Url::parse(address) else {
        return "webp";
    };
    let path = url.path().to_ascii_lowercase();
    for (suffix, extension) in [
        ("jpeg", "jpg"),
        ("jpg", "jpg"),
        ("png", "png"),
        ("avif", "avif"),
        ("gif", "gif"),
        ("heic", "heic"),
        ("webp", "webp"),
    ] {
        if path.ends_with(suffix) {
            return extension;
        }
    }
    "webp"
}

fn media_url<'a>(entry: &'a Value, keys: &[&str]) -> Option<Cow<'a, str>> {
    keys.iter()
        .find_map(|key| entry[*key].as_str().and_then(original_media_address))
}

fn image_url(img: &Value) -> Option<Cow<'_, str>> {
    media_url(img, &["urlDefault", "url"]).or_else(|| {
        let info = img["infoList"].as_array()?;
        let selected = info.iter().filter(|v| {
            v["imageScene"]
                .as_str()
                .is_some_and(|s| matches!(s, "WB_DFT" | "CRD_DFT" | "ORIGINAL" | "DEFAULT"))
        });
        selected
            .chain(info.iter())
            .find_map(|v| media_url(v, &["url"]))
    })
}

fn video_formats(video: &Value) -> Vec<Value> {
    let mut formats = Vec::new();
    let mut urls = HashSet::new();
    for (codec, name, label, aliases) in [
        ("avc1", "h264", "H.264", &["h264", "ef4", "EF4"][..]),
        ("hevc", "h265", "H.265", &["h265", "ef5", "EF5"][..]),
        ("vvc1", "h266", "H.266", &["h266"][..]),
        ("av01", "av1", "AV1", &["av1"][..]),
    ] {
        let stream = &video["media"]["stream"];
        let entries = aliases
            .iter()
            .filter_map(|key| stream[*key].as_array())
            .flatten();
        for (i, entry) in entries.enumerate() {
            let address = media_url(entry, &["masterUrl", "url"]).or_else(|| {
                entry["backupUrls"]
                    .as_array()?
                    .iter()
                    .filter_map(Value::as_str)
                    .find_map(original_media_address)
            });
            let Some(url) = address else { continue };
            if !urls.insert(url.clone())
                || Url::parse(url.as_ref())
                    .is_ok_and(|u| u.path().ends_with(".m3u8") || u.path().ends_with(".mpd"))
            {
                continue;
            }
            let quality = entry["qualityType"]
                .as_str()
                .filter(|s| !s.is_empty())
                .map(str::to_owned)
                .or_else(|| entry["height"].as_u64().map(|h| format!("{h}p")));
            let title = quality.map_or_else(|| label.to_owned(), |q| format!("{q} · {label}"));
            formats.push(json!({"format_id":format!("video-{name}-{i}"),"format_note":title,
                "url":url,"ext":"mp4","width":entry["width"],"height":entry["height"],"filesize":entry["size"],
                "vcodec":codec,"acodec":entry["audioCodec"].as_str(), "tbr":entry["videoBitrate"].as_u64().map(|b| b as f64/1000.)}));
        }
    }
    formats
}

pub(crate) fn convert_xiaohongshu_note_to_yt_dlp_json(note: &Value, webpage_url: &str) -> Value {
    let video = &note["video"];
    let is_video = note["type"] == "video"
        || (note["type"].as_str().is_none() && video["media"]["stream"].is_object());
    let mut formats = if is_video {
        video_formats(video)
    } else {
        Vec::new()
    };
    let mut thumbnails = Vec::new();
    for (i, img) in note["imageList"]
        .as_array()
        .or_else(|| note["images"].as_array())
        .into_iter()
        .flatten()
        .enumerate()
    {
        let address = image_url(img);
        if !is_video {
            if let Some(url) = address.as_deref() {
                formats.push(json!({"format_id":format!("image-{i}"),"format_note":format!("图片 {}",i+1),
                    "url":url,"image_url":url,"ext":image_extension(url),"vcodec":"none","acodec":"none",
                    "width":img["width"],"height":img["height"]}));
            }
        }
        if let Some(url) = media_url(img, &["urlPre"]).or(address) {
            thumbnails.push(json!({"id":i.to_string(),"url":url}));
        }
    }
    let title = ["title", "desc"]
        .iter()
        .find_map(|k| note[*k].as_str().map(str::trim).filter(|s| !s.is_empty()))
        .unwrap_or("小红书笔记");
    let date = note["time"]
        .as_i64()
        .filter(|ms| (1_000_000_000_000..7_258_118_400_000).contains(ms))
        .map(|ms| {
            let (y, m, d) = super::super::days_to_ymd(ms / 86400000);
            format!("{y:04}{m:02}{d:02}")
        });
    let id = super::document_id(note)
        .map(str::to_owned)
        .or_else(|| super::extract_xiaohongshu_note_id(webpage_url));
    json!({"id":id,"title":title,"extractor":"xiaohongshu","extractor_key":"Xiaohongshu",
        "uploader":note["user"]["nickname"],"uploader_id":note["user"]["userId"],"upload_date":date,
        "webpage_url":webpage_url,"thumbnail":thumbnails.first().map(|v|&v["url"]),"thumbnails":thumbnails,
        "duration":video["capa"]["duration"],"formats":formats,"_is_xiaohongshu_gallery":!is_video})
}
