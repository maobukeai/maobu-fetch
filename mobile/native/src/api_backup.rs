//! Sanitized configuration & task list export/import for mobile (no credentials exported).
use crate::{
    api::{encoded, required, validate_language, validate_open_file_action},
    manager::SharedManager,
    models::{DownloadTask, Tag},
    task_transfer::MOBILE_ENCRYPTED_BACKUP_FORMAT,
};
use serde_json::{json, Value};
use std::{collections::HashSet, future::Future};
use url::Url;

const MAX_IMPORT_JSON_BYTES: usize = 5 * 1024 * 1024;
#[path = "api_backup_client.rs"]
mod client;
#[path = "api_backup_tasks.rs"]
mod tasks;
#[path = "api_task_list.rs"]
pub(super) mod task_list;
#[path = "api_backup_workspace.rs"]
mod workspace;
const PORTABLE_SETTINGS: &[&str] = &[
    "concurrent_downloads",
    "connections_per_download",
    "speed_limit_kbps",
    "default_collision_policy",
    "open_file_action",
    "language",
    "max_retries",
    "retry_base_seconds",
    "default_retry_policy",
    "verify_after_download",
    "low_memory_mode",
    "metered_auto_pause",
    "notifications",
    "notify_on_complete",
    "notify_on_failure",
    "notify_sound_enabled",
    "notify_failure_sound_enabled",
    "bt_seed_enabled",
    "bt_seed_ratio",
    "bt_upload_limit_kbps",
    "bt_dht_enabled",
    "bt_listen_port",
    "live_remux_mp4",
    "scheduled_limit",
];

pub(crate) fn strip_url_userinfo(raw: &str) -> String {
    let Ok(mut url) = Url::parse(raw) else {
        return raw.to_owned();
    };
    let _ = url.set_username("");
    let _ = url.set_password(None);
    url.into()
}

pub(crate) use crate::task_transfer::portable_tasks::validate_filename;

pub(crate) fn validate_tag_color(color: &str) -> Result<(), String> {
    let bytes = color.as_bytes();
    if bytes.len() != 7 || bytes[0] != b'#' || !bytes[1..].iter().all(u8::is_ascii_hexdigit) {
        return Err("标签颜色必须为 #RRGGBB 格式".into());
    }
    Ok(())
}

pub(crate) async fn settings_export(m: &SharedManager, p: &Value) -> Result<Value, String> {
    let mut settings = encoded(m.settings().await)?;
    if let Some(obj) = settings.as_object_mut() {
        obj.retain(|key, _| PORTABLE_SETTINGS.contains(&key.as_str()));
    }
    let tags = m.store.tag_list().await?;
    let rows = m.list().await?;
    let total_tasks = rows.len();
    let tasks: Vec<Value> = rows
        .iter()
        .filter_map(tasks::export)
        .take(tasks::MAX_IMPORT_TASKS)
        .collect();
    let skipped_tasks = total_tasks - tasks.len();
    let count_kind = |kind: &str| {
        tasks
            .iter()
            .filter(|item| item["kind"].as_str() == Some(kind))
            .count()
    };
    let exported_at = crate::now_iso8601_utc();
    let mut bundle = json!({
        "schema_version": 1,
        "app": "maobu-fetch-mobile",
        "exported_at": exported_at,
        "settings": settings,
        "tags": tags,
        "tasks": tasks,
    });
    let encrypted = !p["password"].is_null();
    let mut workspace_count = 0;
    let mut recent_url_count = 0;
    let document = if encrypted {
        let password = backup_password(p)?.to_owned();
        let workspace = workspace::Workspace::snapshot(m, &p["client_workspace"]).await?;
        workspace_count = workspace.count();
        bundle["workspace"] = workspace.document()?;
        if p["include_recent_urls"].as_bool() == Some(true) {
            let history = workspace::history_snapshot(m).await?;
            recent_url_count = history.as_array().map(Vec::len).unwrap_or_default();
            bundle["recent_urls"] = history;
        }
        tokio::task::spawn_blocking(move || {
            crate::task_transfer::protect_portable_json(&bundle, &password)
        })
        .await
        .map_err(|_| "无法加密备份，请重试")??
    } else {
        bundle
    };
    let text = serde_json::to_string_pretty(&document).map_err(|_| "导出配置编码失败")?;
    if text.len() > MAX_IMPORT_JSON_BYTES {
        return Err("配置和任务记录超过可恢复的 5 MB 上限".into());
    }
    Ok(json!({
        "json": text,
        "exported_at": exported_at,
        "task_count": tasks.len(),
        "tag_count": tags.len(),
        "skipped_tasks": skipped_tasks,
        "media_task_count": count_kind("media-file"),
        "magnet_task_count": count_kind("magnet"),
        "workspace_count": workspace_count,
        "recent_url_count": recent_url_count,
        "encrypted": encrypted,
    }))
}

fn backup_password(p: &Value) -> Result<&str, String> {
    p["password"]
        .as_str()
        .filter(|password| !password.is_empty() && password.len() <= 1024)
        .ok_or("请输入备份密码，长度不能超过 1024 字节".into())
}

fn read_document(p: &Value) -> Result<Value, String> {
    let raw = required(p, "json")?;
    if raw.len() > MAX_IMPORT_JSON_BYTES {
        return Err("备份文件不能超过 5 MB".into());
    }
    serde_json::from_str(raw).map_err(|_| "备份 JSON 格式无效".into())
}

fn is_encrypted(document: &Value) -> bool {
    document["format"].as_str() == Some(MOBILE_ENCRYPTED_BACKUP_FORMAT)
}

async fn load_backup(document: Value, p: &Value) -> Result<Value, String> {
    let encrypted = is_encrypted(&document);
    let bundle = if encrypted {
        let password = backup_password(p)?.to_owned();
        tokio::task::spawn_blocking(move || {
            crate::task_transfer::open_portable_json(&document, &password)
        })
        .await
        .map_err(|_| "无法解密备份，请重试")??
    } else {
        document
    };
    if let Some(ver) = bundle.get("schema_version").and_then(Value::as_u64) {
        if ver != 1 {
            return Err(format!("不支持的备份版本：{ver}"));
        }
    }
    let protected_data =
        encrypted && (bundle["workspace"].is_object() || bundle["recent_urls"].is_array());
    if !bundle.get("settings").is_some_and(Value::is_object)
        && !bundle.get("tags").is_some_and(Value::is_array)
        && !bundle.get("tasks").is_some_and(Value::is_array)
        && !protected_data
    {
        return Err("此文件不包含可导入的猫步备份数据".into());
    }
    Ok(bundle)
}

pub(crate) async fn settings_import_preview(
    p: &Value,
    inventory: impl Future<Output = Result<Vec<DownloadTask>, String>>,
) -> Result<Value, String> {
    let document = read_document(p)?;
    let encrypted = is_encrypted(&document);
    if encrypted && p["password"].is_null() {
        return Ok(json!({"requires_password": true}));
    }
    let bundle = load_backup(document, p).await?;
    let (task_count, skipped_tasks, media_task_count, magnet_task_count) =
        if let Some(items) = bundle["tasks"].as_array().filter(|items| !items.is_empty()) {
            tasks::preview(items, &inventory.await?)
        } else {
            (0, 0, 0, 0)
        };
    let (workspace, recent_urls) = if encrypted {
        (
            workspace::Workspace::from_json(&bundle["workspace"]),
            workspace::history_from_backup(&bundle),
        )
    } else {
        (workspace::Workspace::default(), Vec::new())
    };
    Ok(json!({
        "has_settings": bundle["settings"].as_object().is_some_and(|settings|
            settings.keys().any(|key| PORTABLE_SETTINGS.contains(&key.as_str()))),
        "tag_count": bundle["tags"].as_array().map(Vec::len).unwrap_or_default(),
        "task_count": task_count,
        "skipped_tasks": skipped_tasks,
        "media_task_count": media_task_count,
        "magnet_task_count": magnet_task_count,
        "workspace_count": workspace.count(),
        "has_mobile_prefs": workspace.client.mobile_prefs.is_some(),
        "recent_url_count": recent_urls.len(),
    }))
}

pub(crate) async fn settings_import(m: &SharedManager, p: &Value) -> Result<Value, String> {
    let document = read_document(p)?;
    let encrypted = is_encrypted(&document);
    let bundle = load_backup(document, p).await?;
    let mut settings_applied = false;
    if let Some(incoming) = bundle
        .get("settings")
        .and_then(Value::as_object)
        .filter(|_| p["include_settings"].as_bool().unwrap_or(true))
    {
        let mut current = encoded(m.settings().await)?;
        let dest = current.as_object_mut().ok_or("当前设置格式异常")?;
        for (key, value) in incoming {
            if !dest.contains_key(key) || !PORTABLE_SETTINGS.contains(&key.as_str()) {
                continue;
            }
            match key.as_str() {
                "open_file_action" => validate_open_file_action(value)?,
                "language" => validate_language(value)?,
                _ => {}
            }
            dest.insert(key.clone(), value.clone());
            settings_applied = true;
        }
        if settings_applied {
            let next = serde_json::from_value(current).map_err(|_| "备份中的设置数值或类型无效")?;
            m.save_settings(next).await?;
        }
    }
    let mut tags_imported = 0usize;
    if let Some(tags) = bundle
        .get("tags")
        .and_then(Value::as_array)
        .filter(|_| p["include_tags"].as_bool().unwrap_or(true))
    {
        let mut existing: HashSet<String> = m
            .store
            .tag_list()
            .await?
            .into_iter()
            .map(|tag| tag.id)
            .collect();
        for item in tags.iter().take(200) {
            let Ok(tag) = serde_json::from_value::<Tag>(item.clone()) else {
                continue;
            };
            if !tag.id.trim().is_empty()
                && !tag.name.trim().is_empty()
                && validate_tag_color(&tag.color).is_ok()
                && existing.insert(tag.id.clone())
            {
                m.store.tag_add(tag).await?;
                tags_imported += 1;
            }
        }
    }
    let include_tasks = p["include_tasks"].as_bool().unwrap_or(true);
    let (tasks_imported, tasks_skipped) = match bundle["tasks"].as_array().filter(|_| include_tasks)
    {
        Some(items) => tasks::restore(m, items).await?,
        None => (0, 0),
    };
    let (workspace_imported, workspace_skipped, mut client) =
        if encrypted && p["include_workspace"].as_bool() == Some(true) {
            workspace::Workspace::from_json(&bundle["workspace"])
                .merge(m)
                .await?
        } else {
            (0, 0, client::ClientWorkspace::default())
        };
    client.mobile_prefs = if encrypted && p["include_mobile_prefs"].as_bool() == Some(true) {
        client::ClientWorkspace::from_json(&bundle["workspace"]["client"]).mobile_prefs
    } else {
        None
    };
    let (recent_urls_imported, recent_urls_skipped) =
        if encrypted && p["include_recent_urls"].as_bool() == Some(true) {
            workspace::merge_history(m, workspace::history_from_backup(&bundle)).await?
        } else {
            (0, 0)
        };
    Ok(json!({
        "settings_applied": settings_applied,
        "tags_imported": tags_imported,
        "tasks_imported": tasks_imported,
        "tasks_skipped": tasks_skipped,
        "workspace_imported": workspace_imported,
        "workspace_skipped": workspace_skipped,
        "client_workspace": client,
        "recent_urls_imported": recent_urls_imported,
        "recent_urls_skipped": recent_urls_skipped,
    }))
}

#[cfg(test)]
mod tests {
    use super::*;

    async fn unexpected_inventory() -> Result<Vec<DownloadTask>, String> {
        panic!("a locked, invalid, or task-free backup must not read the task inventory");
    }

    #[tokio::test]
    async fn preview_is_readonly_and_accepts_legacy_task_bundles() {
        let legacy = json!({"schema_version": 1, "tasks": [
            {"url": "https://example.org/file"},
            {"url": "https://example.org/file"}
        ], "settings": {"proxy_password": "synthetic"}});
        let preview = settings_import_preview(
            &json!({"json": legacy.to_string()}),
            std::future::ready(Ok(Vec::new())),
        )
        .await
        .unwrap();
        assert_eq!(preview["has_settings"], false);
        assert_eq!(preview["tag_count"], 0);
        assert_eq!(preview["task_count"], 1);
        assert_eq!(preview["skipped_tasks"], 1);
        assert!(settings_import_preview(&json!({"json":"{}"}), unexpected_inventory())
            .await
            .is_err());
        assert!(
            settings_import_preview(&json!({"json": r#"{"workspace":{},"recent_urls":[]}"#}), unexpected_inventory())
                .await
                .is_err()
        );
        let protected = json!({"json": r#"{"format":"maobu-mobile-backup-encrypted-v1"}"#});
        assert_eq!(
            settings_import_preview(&protected, unexpected_inventory()).await.unwrap(),
            json!({"requires_password":true})
        );
    }

    #[tokio::test]
    async fn encrypted_preview_counts_only_safe_workspace_and_history_rows() {
        let password = "test-backup-password";
        let bundle = json!({"schema_version": 1, "workspace": {
            "category_rules": [{"id":"archives","name":"Archives","rule_type":"ext","pattern":"zip,7z","target_directory":"Archive"}],
            "client": {"mobile_prefs":{"theme_mode":"dark","media_quality_max":720,"clipboard_enabled":false},
                "speed_presets_kbps":[256,512,256], "manual_templates":[{"id":"tpl","name":"Two","connections":2}]}
        }, "recent_urls":["https://example.org/download", "https://example.org/download?token=fixture", "http://[::1]/file"]});
        let doc = crate::task_transfer::protect_portable_json(&bundle, password)
            .unwrap()
            .to_string();
        let preview = settings_import_preview(&json!({"json":doc,"password":password}), unexpected_inventory())
            .await
            .unwrap();
        assert_eq!(preview["workspace_count"], 4);
        assert_eq!(preview["has_mobile_prefs"], true);
        assert_eq!(preview["recent_url_count"], 1);
        assert!(
            settings_import_preview(&json!({"json":doc,"password":"wrong-password"}), unexpected_inventory())
                .await
                .is_err()
        );
    }
}
