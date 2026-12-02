use super::{media, ACCESS, DRM};
use regex::Regex;
use serde_json::Value;
use std::collections::HashSet;
use std::sync::OnceLock;
use url::Url;

pub(super) struct Item {
    pub title: String,
    pub duration: Option<u64>,
    pub variants: Vec<Rendition>,
    pub photos: Vec<super::photos::Photo>,
}

pub(super) struct Rendition {
    pub width: u64,
    pub height: u64,
    pub bitrate: u64,
    pub codec: String,
    pub bytes: Option<u64>,
    pub urls: Vec<Url>,
}

impl Rendition {
    pub fn label(&self) -> String {
        let mut label = format!("{}×{}", self.width, self.height);
        if !self.codec.is_empty() {
            label.push_str(&format!(" · {}", self.codec));
        }
        if self.bitrate > 0 {
            label.push_str(&format!(" · {} kbps", self.bitrate / 1000));
        }
        label
    }
}

fn number(value: &Value) -> Option<u64> {
    value
        .as_u64()
        .or_else(|| value.as_str()?.parse().ok())
        .filter(|v| *v > 0)
}

pub(super) fn drm(value: &Value) -> bool {
    [
        "has_drm", "_has_drm", "isDrm", "drm", "hasDrm", "is_drm", "isDRM",
    ]
    .iter()
    .any(|field| {
        value[field].as_bool() == Some(true)
            || value[field].as_u64().is_some_and(|n| n > 0)
            || value[field].is_object()
    })
}

fn rendition(
    addr: &Value,
    width: &Value,
    height: &Value,
    rate: &Value,
    codec: &Value,
) -> Option<Rendition> {
    let width = number(&addr["Width"])
        .or_else(|| number(width))
        .filter(|v| *v <= 32768)?;
    let height = number(&addr["Height"])
        .or_else(|| number(height))
        .filter(|v| *v <= 32768)?;
    let mut urls = addr["UrlList"]
        .as_array()?
        .iter()
        .take(12)
        .filter_map(|s| Url::parse(s.as_str()?).ok())
        .filter(media)
        .collect::<Vec<_>>();
    // The original site's play endpoint can supply a fresh, public CDN URL without a cookie.
    urls.sort_by_key(|u| u.host_str() != Some("www.tiktok.com"));
    urls.dedup();
    if urls.is_empty() {
        return None;
    }
    let codec = match codec.as_str().unwrap_or("").to_ascii_lowercase().as_str() {
        "h264" | "avc" | "avc1" => "H.264",
        "h265" | "hevc" | "h265_hvc1" | "bytevc1" => "H.265",
        "av1" => "AV1",
        _ => "",
    }
    .to_owned();
    Some(Rendition {
        width,
        height,
        bitrate: number(rate).unwrap_or(0),
        codec,
        bytes: number(&addr["DataSize"]),
        urls,
    })
}

pub(super) fn parse(html: &str, id: &str) -> Result<Option<Item>, String> {
    static OPEN: OnceLock<Option<Regex>> = OnceLock::new();
    let Some(re)=OPEN.get_or_init(||Regex::new(r#"(?i)<script\b[^>]{0,1500}\bid\s*=\s*["']__UNIVERSAL_DATA_FOR_REHYDRATION__["'][^>]{0,1500}>"#).ok()) else{return Ok(None)};
    let Some(start) = re.find(html) else {
        return Ok(None);
    };
    let Some((text, _)) = html[start.end()..].split_once("</script>") else {
        return Ok(None);
    };
    let Ok(root) = serde_json::from_str::<Value>(text) else {
        return Ok(None);
    };
    let detail = &root["__DEFAULT_SCOPE__"]["webapp.video-detail"];
    let status = detail["statusCode"].as_i64().unwrap_or(0);
    let msg = detail["statusMsg"]
        .as_str()
        .unwrap_or("")
        .to_ascii_lowercase();
    if status != 0 {
        if [
            "permission",
            "private",
            "log in",
            "login",
            "age restricted",
            "age-restricted",
        ]
        .iter()
        .any(|s| msg.contains(s))
        {
            return Err(ACCESS.into());
        }
        return Ok(None);
    }
    let item = &detail["itemInfo"]["itemStruct"];
    if item["id"].as_str() != Some(id) {
        return Ok(None);
    }
    if [
        "privateItem",
        "secret",
        "forFriend",
        "isContentClassified",
        "isAgeRestricted",
    ]
    .iter()
    .any(|k| item[k].as_bool() == Some(true))
    {
        return Err(ACCESS.into());
    }
    let video = &item["video"];
    if drm(item) || drm(video) {
        return Err(DRM.into());
    }
    let title = item["desc"]
        .as_str()
        .or_else(|| item["imagePost"]["title"].as_str())
        .filter(|s| !s.trim().is_empty())
        .map(|s| s.chars().take(300).collect())
        .unwrap_or_else(|| format!("TikTok 作品 {id}"));
    if !item["imagePost"].is_null() {
        let Some(photos) = super::photos::parse(&item["imagePost"])? else {
            return Ok(None);
        };
        return Ok(Some(Item {
            title,
            duration: None,
            variants: Vec::new(),
            photos,
        }));
    }
    if !video.is_object() || (!video["id"].is_null() && video["id"].as_str() != Some(id)) {
        return Ok(None);
    }
    let mut variants = Vec::new();
    let mut seen = HashSet::new();
    let mut add =
        |addr: &Value, w: &Value, h: &Value, rate: &Value, codec: &Value| -> Result<(), String> {
            if drm(addr) {
                return Err(DRM.into());
            }
            if let Some(v) = rendition(addr, w, h, rate, codec) {
                let key = addr["FileHash"]
                    .as_str()
                    .filter(|s| !s.is_empty())
                    .map(str::to_owned)
                    .unwrap_or_else(|| v.urls[0].as_str().to_owned());
                if seen.insert(key) {
                    variants.push(v);
                }
            }
            Ok(())
        };
    for variant in video["bitrateInfo"]
        .as_array()
        .into_iter()
        .flatten()
        .take(24)
    {
        if drm(variant) {
            return Err(DRM.into());
        }
        add(
            &variant["PlayAddr"],
            &Value::Null,
            &Value::Null,
            &variant["Bitrate"],
            &variant["CodecType"],
        )?;
    }
    add(
        &video["PlayAddrStruct"],
        &video["width"],
        &video["height"],
        &video["bitrate"],
        &video["codecType"],
    )?;
    if variants.is_empty() {
        return Ok(None);
    }
    Ok(Some(Item {
        title,
        duration: number(&video["duration"]),
        variants,
        photos: Vec::new(),
    }))
}
