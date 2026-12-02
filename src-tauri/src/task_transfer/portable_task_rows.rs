use crate::{
    bt::{magnet::parse_magnet, DEFAULT_PUBLIC_TRACKERS},
    manager::is_temporary_request_header,
    models::{
        AppSettings, BtNewTaskRequest, CollisionPolicy, DownloadTask, NewTaskRequest, TaskKind,
        TaskStatus,
    },
};
use serde_json::{json, Value};
use url::Url;

pub(crate) fn validate_filename(name: &str) -> Result<(), String> {
    if name.is_empty() || name.len() > 200 {
        return Err("文件名长度必须在 1 到 200 个字符之间".into());
    }
    if name == "." || name == ".." || name.ends_with('.') || name.ends_with(' ') {
        return Err("文件名不能为 . / .. 或以空格、句点结尾".into());
    }
    if name.chars().any(|c| {
        c.is_control() || matches!(c, '/' | '\\' | ':' | '*' | '?' | '"' | '<' | '>' | '|')
    }) {
        return Err("文件名包含非法字符".into());
    }
    Ok(())
}

pub(crate) fn export_backup_row(task: &DownloadTask) -> Option<Value> {
    if task.task_kind == TaskKind::Bt {
        let url = portable_magnet(&task.url)?;
        let meta = task.bt_meta.as_ref()?;
        if !meta.info_hash.is_empty() && parse_magnet(&url).ok()?.info_hash != meta.info_hash {
            return None;
        }
        return Some(json!({
            "kind": "magnet", "url": url,
            "selected_files": meta.selected_files, "streaming_priority": meta.streaming_priority,
        }));
    }
    if task.cloud_refresh.is_some()
        || task.body.is_some()
        || task
            .method
            .as_deref()
            .is_some_and(|method| !method.eq_ignore_ascii_case("GET"))
        || task
            .headers
            .keys()
            .any(|name| is_temporary_request_header(name))
        || matches!(
            task.source.as_str(),
            "quark" | "baidu" | "baidupan" | "pan123" | "lanzou" | "pikpak" | "telegram"
        )
    {
        return None;
    }
    let url = portable_http_url(&task.url)?;
    let kind = match &task.media {
        None => "http",
        Some(media)
            if !media.is_live
                && !media.requires_ffmpeg
                && task.status == TaskStatus::Completed
                && task.final_url.as_deref() == Some(url.as_str())
                && matches!(task.response_status, Some(200 | 206))
                && task.content_type.as_deref().is_some_and(|mime| {
                    mime.starts_with("video/") || mime.starts_with("audio/")
                })
                && media.url.as_deref().is_none_or(|selected| selected == url)
                && portable_media_url(&url).is_some() =>
        {
            "media-file"
        }
        Some(_) => return None,
    };
    Some(json!({
        "kind": kind, "url": url, "file_name": task.file_name, "priority": task.priority,
        "per_task_speed_limit": task.per_task_speed_limit, "collision_policy": task.collision_policy,
        "connection_count": task.connection_count,
    }))
}

pub(super) fn portable_magnet(raw: &str) -> Option<String> {
    let parsed = Url::parse(raw).ok()?;
    if parsed.scheme() != "magnet"
        || !parsed.path().is_empty()
        || parsed.fragment().is_some()
        || parsed.query_pairs().any(|(key, value)| match key.as_ref() {
            "xt" | "dn" | "xl" => false,
            "tr" => !DEFAULT_PUBLIC_TRACKERS.contains(&value.as_ref()),
            _ => true,
        })
    {
        return None;
    }
    let info_hash = parse_magnet(raw).ok()?.info_hash;
    Some(format!("magnet:?xt=urn:btih:{info_hash}"))
}

pub(super) fn portable_http_url(raw: &str) -> Option<String> {
    if raw.len() > 4096 {
        return None;
    }
    let parsed = Url::parse(raw).ok()?;
    if !matches!(parsed.scheme(), "http" | "https")
        || parsed.host_str().is_none()
        || !parsed.username().is_empty()
        || parsed.password().is_some()
        || parsed.fragment().is_some()
        || parsed.query_pairs().any(|(key, _)| {
            let key = key.to_ascii_lowercase().replace(['-', '_'], "");
            key.starts_with("xamz")
                || key.starts_with("xgoog")
                || [
                    "auth",
                    "token",
                    "signature",
                    "policy",
                    "session",
                    "credential",
                    "secret",
                    "password",
                    "apikey",
                ]
                .iter()
                .any(|part| key.contains(part))
                || matches!(
                    key.as_str(),
                    "sig" | "pwd" | "passcode" | "key" | "code" | "pin"
                )
        })
    {
        return None;
    }
    Some(parsed.into())
}

pub(super) fn portable_media_url(raw: &str) -> Option<String> {
    let url = portable_http_url(raw)?;
    let parsed = Url::parse(&url).ok()?;
    let name = parsed.path_segments()?.next_back()?.to_ascii_lowercase();
    let extension = name.rsplit_once('.')?.1;
    if parsed.query().is_some()
        || crate::media::guest::public_cdn(&url)
        || !matches!(
            extension,
            "mp4"
                | "m4v"
                | "m4a"
                | "mkv"
                | "webm"
                | "mov"
                | "mp3"
                | "aac"
                | "flac"
                | "ogg"
                | "opus"
                | "wav"
        )
    {
        return None;
    }
    Some(url)
}

pub(crate) enum PortableRequest {
    Http(NewTaskRequest),
    Magnet(BtNewTaskRequest),
}

impl PortableRequest {
    pub(crate) fn url(&self) -> &str {
        match self {
            Self::Http(request) => &request.url,
            Self::Magnet(request) => &request.source,
        }
    }
}

pub(crate) fn import_backup_row(item: &Value, settings: &AppSettings) -> Option<PortableRequest> {
    let raw = item["url"].as_str()?;
    let kind = item["kind"]
        .as_str()
        .unwrap_or(if raw.starts_with("magnet:") {
            "magnet"
        } else {
            "http"
        });
    if kind == "magnet" {
        let mut selected_files = match item.get("selected_files") {
            Some(value) => serde_json::from_value::<Vec<u32>>(value.clone()).ok()?,
            None => Vec::new(),
        };
        if selected_files.contains(&0) || selected_files.len() > 4096 {
            return None;
        }
        selected_files.sort_unstable();
        selected_files.dedup();
        return Some(PortableRequest::Magnet(BtNewTaskRequest {
            source: portable_magnet(raw)?,
            selected_files,
            streaming_priority: item["streaming_priority"].as_bool().unwrap_or(false),
            start_paused: true,
            source_tag: Some("import".into()),
            ..Default::default()
        }));
    }
    let url = match kind {
        "http" if item["media"].is_null() => portable_http_url(raw)?,
        "media-file" => portable_media_url(raw)?,
        _ => return None,
    };
    let file_name = item["file_name"]
        .as_str()
        .map(str::trim)
        .filter(|s| validate_filename(s).is_ok())
        .map(str::to_owned);
    let conn = item["connection_count"]
        .as_u64()
        .filter(|c| matches!(c, 1 | 2 | 4 | 8 | 16 | 32))
        .map(|c| c as u8);
    let policy = item["collision_policy"]
        .as_str()
        .and_then(|v| match v {
            "rename" => Some(CollisionPolicy::Rename),
            "skip" => Some(CollisionPolicy::Skip),
            "overwrite" => Some(CollisionPolicy::Overwrite),
            _ => None,
        })
        .unwrap_or_else(|| settings.default_collision_policy.clone());
    Some(PortableRequest::Http(NewTaskRequest {
        url,
        file_name: file_name.clone(),
        destination: Some(settings.download_dir.clone()),
        headers: Default::default(),
        scheduled_at: None,
        priority: item["priority"].as_i64().unwrap_or(0).clamp(-10, 10) as i32,
        expected_checksum: None,
        source: Some(
            if kind == "media-file" {
                "mobile"
            } else {
                "import"
            }
            .into(),
        ),
        per_task_speed_limit: item["per_task_speed_limit"].as_u64().unwrap_or(0),
        collision_policy: policy,
        completion_action: Default::default(),
        media: None,
        connection_count: conn,
        start_paused: true,
        user_edited_file_name: file_name.is_some(),
        cloud_refresh: None,
        method: None,
        body: None,
    }))
}

pub(crate) fn task_key(task: &DownloadTask) -> String {
    task.bt_meta
        .as_ref()
        .filter(|meta| !meta.info_hash.is_empty())
        .map_or_else(
            || task.url.clone(),
            |meta| format!("magnet:?xt=urn:btih:{}", meta.info_hash),
        )
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn portable_media_is_a_repeatable_http_file_without_credentials() {
        assert!(portable_media_url("https://example.com/video.mp4").is_some());
        assert!(portable_media_url("https://example.com/video.m3u8").is_none());
        assert!(portable_media_url("https://example.com/video.mp4?token=fixture").is_none());
        assert!(portable_http_url("https://example.com/download?file=article.pdf").is_some());
        assert!(portable_http_url("https://example.com/download#section?pwd=fixture").is_none());
    }

    #[test]
    fn portable_magnets_restore_paused_without_private_endpoints() {
        let hash = "magnet:?xt=urn:btih:d5f4721884707a36f870615e4dc05717571f49b5";
        let raw =
            format!("{hash}&dn=fixture&tr=http%3A%2F%2Ftracker.opentrackr.org%3A1337%2Fannounce");
        assert_eq!(portable_magnet(&raw).as_deref(), Some(hash));
        assert!(portable_magnet(&format!(
            "{hash}&tr=https%3A%2F%2Fexample.invalid%2Fsecret%2Fannounce"
        ))
        .is_none());
        let request = import_backup_row(
            &json!({"kind":"magnet","url":raw,"selected_files":[4,1,4]}),
            &AppSettings::default(),
        );
        let Some(PortableRequest::Magnet(request)) = request else {
            panic!("expected a valid paused magnet")
        };
        assert!(request.start_paused);
        assert_eq!(request.selected_files, [1, 4]);
        assert_eq!(request.source, hash);
    }
}
