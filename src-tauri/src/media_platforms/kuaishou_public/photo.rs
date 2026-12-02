use super::{cdn, ACCESS, DRM, NO_DETAIL};
use serde_json::Value;
use std::collections::HashSet;
use url::Url;

pub(super) struct Photo {
    pub title: String,
    pub duration_ms: Option<u64>,
    pub variants: Vec<Rendition>,
}
pub(super) struct Rendition {
    pub urls: Vec<Url>,
    pub width: u64,
    pub height: u64,
    pub codec: &'static str,
    pub note: String,
}
impl Rendition {
    pub fn label(&self, estimated_kbps: Option<u64>) -> String {
        let mut parts = Vec::new();
        if self.width > 0 && self.height > 0 {
            parts.push(format!("{}×{}", self.width, self.height));
        }
        if !self.note.is_empty() {
            parts.push(self.note.clone());
        }
        if let Some(kbps) = estimated_kbps {
            parts.push(format!("约 {kbps} kbps"));
        }
        if parts.is_empty() {
            "原始 MP4".into()
        } else {
            parts.join(" · ")
        }
    }
}
fn declared(v: &Value, key: &str) -> bool {
    v.get(key).is_some_and(|x| {
        x.is_object()
            || x.as_bool() == Some(true)
            || x.as_u64().is_some_and(|n| n > 0)
            || x.as_str().is_some_and(|s| {
                !matches!(s.to_ascii_lowercase().as_str(), "" | "false" | "none" | "0")
            })
    })
}
fn protected(v: &Value) -> bool {
    [
        "drm",
        "drmProtected",
        "isDrm",
        "isEncrypted",
        "encryption",
        "keySystem",
        "licenseUrl",
    ]
    .iter()
    .any(|k| declared(v, k))
}
fn link(v: &Value) -> Option<Url> {
    Url::parse(v.as_str()?).ok().filter(cdn)
}

/// Apollo may store a subobject inline or as a normalized reference scoped to the current photo.
fn resolve<'a>(state: &'a Value, node: &'a Value, prefix: &str) -> Option<&'a Value> {
    if let Some(key) = node
        .get("__ref")
        .or_else(|| node.get("id").filter(|_| node["type"] == "id"))
        .and_then(Value::as_str)
    {
        if !key.starts_with(prefix) {
            return None;
        }
        state.get(key)
    } else {
        Some(node)
    }
}
fn media_row(row: &Value, codec: &'static str) -> Option<Rendition> {
    let mut urls: Vec<_> = link(&row["url"]).into_iter().collect();
    if let Some(backup) = row["backupUrl"].as_array() {
        urls.extend(backup.iter().filter_map(link));
    }
    if urls.is_empty() {
        return None;
    }
    let note = row["qualityLabel"]
        .as_str()
        .or_else(|| row["qualityType"].as_str())
        .unwrap_or_default();
    Some(Rendition {
        urls,
        width: row["width"].as_u64().unwrap_or(0),
        height: row["height"].as_u64().unwrap_or(0),
        codec,
        note: note.chars().take(40).collect(),
    })
}
fn manifest(
    state: &Value,
    node: &Value,
    prefix: &str,
    codec: &'static str,
) -> Result<Vec<Rendition>, String> {
    let mut rows = Vec::new();
    let Some(data) = resolve(state, node, prefix) else {
        return Ok(rows);
    };
    if protected(data) {
        return Err(DRM.into());
    }
    for entry in data["adaptationSet"]
        .as_array()
        .into_iter()
        .flatten()
        .take(16)
    {
        let Some(set) = resolve(state, entry, prefix) else {
            continue;
        };
        if protected(set) {
            return Err(DRM.into());
        }
        for raw in set["representation"]
            .as_array()
            .into_iter()
            .flatten()
            .take(24)
        {
            let Some(row) = resolve(state, raw, prefix) else {
                continue;
            };
            if protected(row) {
                return Err(DRM.into());
            }
            if let Some(r) = media_row(row, codec) {
                rows.push(r);
            }
        }
    }
    Ok(rows)
}
pub(super) fn parse(html: &str, id: &str) -> Result<Option<Photo>, String> {
    let Some((_, assignment)) = html.split_once("window.__APOLLO_STATE__") else {
        return Ok(None);
    };
    let Some(json) = assignment.trim_start().strip_prefix('=') else {
        return Ok(None);
    };
    let Some(Ok(tree)) = serde_json::Deserializer::from_str(json.trim_start())
        .into_iter::<Value>()
        .next()
    else {
        return Ok(None);
    };
    let state = &tree["defaultClient"];
    if !state.is_object() {
        return Ok(None);
    }
    let key = format!("VisionVideoDetailPhoto:{id}");
    let detail_key =
        format!(r#"$ROOT_QUERY.visionVideoDetail({{"page":"detail","photoId":"{id}"}})"#);
    if let Some(detail) = state.get(detail_key) {
        if protected(detail) {
            return Err(DRM.into());
        }
        if detail["status"].as_i64().is_some_and(|s| s != 1) {
            return Err(ACCESS.into());
        }
        let ref_id = detail["photo"]
            .get("__ref")
            .or_else(|| detail["photo"].get("id"))
            .and_then(Value::as_str);
        if ref_id.is_some_and(|p| p != id && p != key) {
            return Ok(None);
        }
    }
    let Some(photo) = state.get(&key) else {
        return Err(NO_DETAIL.into());
    };
    if photo["id"].as_str() != Some(id) {
        return Ok(None);
    }
    if protected(photo) {
        return Err(DRM.into());
    }
    if [
        "private",
        "isPrivate",
        "isPaid",
        "payRequired",
        "requiresLogin",
    ]
    .iter()
    .any(|k| declared(photo, k))
    {
        return Err(ACCESS.into());
    }
    let prefix = format!("${key}.");
    let mut variants = Vec::new();
    for (name, codec) in [("manifest", "unknown"), ("manifestH265", "hevc")] {
        if let Some(data) = photo.get(name) {
            variants.extend(manifest(state, data, &prefix, codec)?);
        }
    }
    for (name, codec, note) in [
        ("photoUrl", "unknown", ""),
        ("photoH265Url", "hevc", "H.265"),
    ] {
        if let Some(url) = link(&photo[name]) {
            variants.push(Rendition {
                urls: vec![url],
                width: 0,
                height: 0,
                codec,
                note: note.into(),
            });
        }
    }
    let mut seen = HashSet::new();
    variants.retain_mut(|r| {
        r.urls.retain(|u| seen.insert(u.clone()));
        !r.urls.is_empty()
    });
    if variants.is_empty() {
        return Ok(None);
    }
    let title = photo["caption"]
        .as_str()
        .filter(|s| !s.trim().is_empty())
        .map(|s| s.chars().take(240).collect())
        .unwrap_or_else(|| format!("快手作品 {id}"));
    Ok(Some(Photo {
        title,
        duration_ms: photo["duration"].as_u64().filter(|ms| *ms > 0),
        variants,
    }))
}
