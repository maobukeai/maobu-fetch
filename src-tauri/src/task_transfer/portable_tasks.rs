use crate::{
    manager::{importable_expected_checksum, SharedManager},
    models::{AppSettings, CollisionPolicy, DownloadTask, TaskKind},
};
use serde::Serialize;
use serde_json::{json, Value};
use std::collections::HashSet;
use url::{Host, Url};

#[path = "portable_task_rows.rs"]
mod rows;
pub(crate) use rows::{
    export_backup_row, import_backup_row, task_key, validate_filename, PortableRequest,
};

const FORMAT: &str = "maobu-task-list-v1";
pub(crate) const MAX_ITEMS: usize = 5_000;
pub(crate) const MAX_JSON_BYTES: usize = 5 * 1024 * 1024;
static IMPORT_GATE: tokio::sync::Mutex<()> = tokio::sync::Mutex::const_new(());

#[derive(Default, Serialize)]
pub(crate) struct Counts {
    pub task_count: usize,
    pub skipped_tasks: usize,
    pub media_task_count: usize,
    pub magnet_task_count: usize,
}

impl Counts {
    fn add(&mut self, item: &Value) {
        self.task_count += 1;
        match item["kind"].as_str() {
            Some("magnet") => self.magnet_task_count += 1,
            Some("media-file") => self.media_task_count += 1,
            _ => {}
        }
    }
}

#[derive(Serialize)]
pub(crate) struct Export {
    pub json: String,
    #[serde(flatten)]
    pub counts: Counts,
}

#[derive(Default)]
pub(crate) struct Import {
    pub tasks: Vec<DownloadTask>,
    pub skipped_tasks: usize,
    pub failed_tasks: usize,
}

pub(crate) fn export(
    tasks: &[DownloadTask],
    ids: Option<&HashSet<String>>,
) -> Result<Export, String> {
    let mut seen = HashSet::new();
    let mut counts = Counts::default();
    let items: Vec<Value> = tasks
        .iter()
        .filter(|task| ids.is_none_or(|ids| ids.contains(&task.id)))
        .filter_map(export_item)
        .filter(|item| seen.insert(item["url"].as_str().unwrap_or_default().to_owned()))
        .take(MAX_ITEMS)
        .inspect(|item| counts.add(item))
        .collect();
    counts.skipped_tasks = ids.map_or(tasks.len(), HashSet::len) - counts.task_count;
    let document = json!({
        "format": FORMAT, "schema_version": 1, "exported_at": crate::now_iso8601_utc(), "tasks": items
    });
    let json = serde_json::to_string_pretty(&document).map_err(|_| "无法生成任务列表 JSON")?;
    if json.len() > MAX_JSON_BYTES {
        return Err("任务列表超过可导入的 5 MB 上限".into());
    }
    Ok(Export { json, counts })
}

pub(crate) fn read_items(mut document: Value, allow_legacy: bool) -> Result<Vec<Value>, String> {
    let object = document.as_object_mut().ok_or("任务列表 JSON 格式无效")?;
    let recognized = match object.get("format") {
        Some(format) => format.as_str() == Some(FORMAT),
        None => allow_legacy && object.get("exported_at").and_then(Value::as_u64).is_some(),
    };
    if !recognized
        || !object.keys().all(|key| {
            matches!(
                key.as_str(),
                "format" | "schema_version" | "exported_at" | "tasks"
            )
        })
    {
        return Err("请选择猫步导出的任务列表。配置备份请在备份恢复中打开".into());
    }
    if object.get("schema_version").and_then(Value::as_u64) != Some(1) {
        return Err("此任务列表版本暂不支持".into());
    }
    let Some(Value::Array(items)) = object.remove("tasks") else {
        return Err("任务列表缺少有效的任务记录".into());
    };
    if items.len() > MAX_ITEMS {
        return Err("单个文件最多导入 5000 项任务".into());
    }
    Ok(items)
}

#[cfg(target_os = "android")]
pub(crate) async fn preview(m: &SharedManager, items: &[Value]) -> Result<Counts, String> {
    let (counts, _) = plan(m, items, None).await?;
    Ok(counts)
}

pub(crate) async fn restore(
    m: &SharedManager,
    items: &[Value],
    destination: Option<&str>,
) -> Result<Import, String> {
    let _guard = IMPORT_GATE.lock().await;
    let (counts, requests) = plan(m, items, destination).await?;
    let mut imported = Import {
        skipped_tasks: counts.skipped_tasks,
        ..Default::default()
    };
    for request in requests {
        let result = match request {
            PortableRequest::Http(request) => m.add_from_task_file(request).await,
            PortableRequest::Magnet(request) => m.add_bt(request).await,
        };
        match result {
            Ok(task) => imported.tasks.push(task),
            Err(_) => imported.failed_tasks += 1,
        }
    }
    Ok(imported)
}

async fn plan(
    m: &SharedManager,
    items: &[Value],
    destination: Option<&str>,
) -> Result<(Counts, Vec<PortableRequest>), String> {
    let mut settings = m.settings().await;
    if let Some(destination) = destination {
        settings.download_dir = destination.to_owned();
    }
    let mut seen: HashSet<_> = m.list().await?.iter().map(task_key).collect();
    let mut counts = Counts::default();
    let mut requests = Vec::new();
    for item in items {
        let Some(request) = import_item(item, &settings) else {
            continue;
        };
        if seen.insert(request.url().to_owned()) {
            counts.add(item);
            requests.push(request);
        }
    }
    counts.skipped_tasks = items.len() - counts.task_count;
    Ok((counts, requests))
}

fn export_item(task: &DownloadTask) -> Option<Value> {
    if task.task_kind != TaskKind::Bt
        && (!task.headers.is_empty()
            || task.proxy_auth.is_some()
            || task.proxy_override.is_some()
            || safe_task_url(&task.url).is_none())
    {
        return None;
    }
    let mut item = export_backup_row(task)?;
    if task.task_kind != TaskKind::Bt {
        validate_filename(&task.file_name).ok()?;
        if let Some(checksum) = &task.expected_checksum {
            if !importable_expected_checksum(checksum) {
                return None;
            }
            item["expected_checksum"] = json!(checksum);
        }
        if let Some(time) = task.scheduled_at {
            item["scheduled_at"] = json!(time);
        }
    }
    Some(item)
}

fn import_item(item: &Value, settings: &AppSettings) -> Option<PortableRequest> {
    let raw_url = item["url"].as_str()?;
    if [
        "media",
        "cloud_refresh",
        "body",
        "proxy_auth",
        "proxy_override",
    ]
    .iter()
    .any(|key| !item[*key].is_null())
        || !(item["headers"].is_null()
            || item["headers"]
                .as_object()
                .is_some_and(|headers| headers.is_empty()))
        || !(item["method"].is_null()
            || item["method"]
                .as_str()
                .is_some_and(|method| method.eq_ignore_ascii_case("GET")))
    {
        return None;
    }
    if item["kind"].as_str() != Some("magnet") {
        safe_task_url(raw_url)?;
        validate_filename(item["file_name"].as_str()?.trim()).ok()?;
    }
    let request = import_backup_row(item, settings)?;
    match request {
        PortableRequest::Http(mut request) => {
            request.collision_policy = if item["collision_policy"].as_str() == Some("skip") {
                CollisionPolicy::Skip
            } else {
                CollisionPolicy::Rename
            };
            request.scheduled_at = item["scheduled_at"]
                .as_u64()
                .filter(|time| i64::try_from(*time).is_ok());
            if !item["expected_checksum"].is_null() {
                let checksum = item["expected_checksum"]
                    .as_str()
                    .filter(|value| importable_expected_checksum(value))?;
                request.expected_checksum = Some(checksum.to_owned());
            }
            Some(PortableRequest::Http(request))
        }
        PortableRequest::Magnet(mut request) => {
            request.destination = Some(settings.download_dir.clone());
            Some(PortableRequest::Magnet(request))
        }
    }
}

fn safe_task_url(raw: &str) -> Option<Url> {
    if raw.len() > 4096 {
        return None;
    }
    let url = Url::parse(raw.trim()).ok()?;
    if !matches!(url.scheme(), "http" | "https")
        || !url.username().is_empty()
        || url.password().is_some()
        || url.query().is_some()
        || url.fragment().is_some()
    {
        return None;
    }
    let Host::Domain(host) = url.host()? else {
        return None;
    };
    let host = host.trim_end_matches('.');
    let unsafe_domain = [
        "local",
        "internal",
        "localhost",
        "home.arpa",
        "lan",
        "onion",
        "pan.baidu.com",
        "quark.cn",
        "aliyundrive.com",
        "alipan.com",
        "drive.uc.cn",
        "xunlei.com",
        "t.me",
        "telegram.org",
        "mypikpak.com",
        "mypikpak.net",
        "pikpak.com",
        "123pan.com",
        "123pan.cn",
        "123684.com",
        "123865.com",
    ];
    if !host.contains('.')
        || unsafe_domain.iter().any(|suffix| {
            host == *suffix
                || host
                    .strip_suffix(*suffix)
                    .is_some_and(|prefix| prefix.ends_with('.'))
        })
        || crate::media::guest::public_cdn(url.as_str())
    {
        return None;
    }
    Some(url)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn portable_records_use_the_receiving_directory_and_no_completion_actions() {
        let settings = AppSettings {
            download_dir: "D:\\Transfer".into(),
            ..Default::default()
        };
        let checksum = "sha1:0123456789abcdef0123456789abcdef01234567";
        let item = json!({"kind": "http", "url": "https://example.org/task.bin", "file_name": "task.bin",
            "expected_checksum": checksum, "scheduled_at": 1900000000000_u64, "priority": 7,
            "connection_count": 4, "per_task_speed_limit": 123456, "collision_policy": "overwrite",
            "completion_action": "run_file", "destination": "content://device-private"});
        let Some(PortableRequest::Http(request)) = import_item(&item, &settings) else {
            panic!("expected HTTP task")
        };
        assert_eq!(
            request.destination.as_deref(),
            Some(settings.download_dir.as_str())
        );
        assert_eq!(request.expected_checksum.as_deref(), Some(checksum));
        assert_eq!(request.scheduled_at, Some(1900000000000));
        assert_eq!(request.priority, 7);
        assert_eq!(request.connection_count, Some(4));
        assert_eq!(request.per_task_speed_limit, 123456);
        assert_eq!(request.collision_policy, CollisionPolicy::Rename);
        assert_eq!(
            request.completion_action,
            crate::models::CompletionAction::None
        );
        assert!(request.start_paused && request.headers.is_empty());

        let magnet = json!({"kind": "magnet", "url": "magnet:?xt=urn:btih:1a5e8f93293135ec4ff1845e599537bc9d11bd62",
            "selected_files": [3, 1, 1], "streaming_priority": true});
        let Some(PortableRequest::Magnet(request)) = import_item(&magnet, &settings) else {
            panic!("expected paused magnet")
        };
        assert_eq!(
            request.destination.as_deref(),
            Some(settings.download_dir.as_str())
        );
        assert_eq!(request.selected_files, [1, 3]);
        assert!(request.start_paused && request.streaming_priority);
    }

    #[test]
    fn portable_import_rejects_unusable_or_credentialed_records() {
        let settings = AppSettings::default();
        let row = json!({"kind": "http", "url": "https://assets.example.org/file.bin", "file_name": "task.bin"});
        for url in [
            "https://assets.example.org/file.bin?part=42",
            "https://user:fixture@assets.example.org/file.bin",
            "http://192.168.1.5/file.bin",
            "https://pan.quark.cn/s/fixture",
        ] {
            let mut record = row.clone();
            record["url"] = json!(url);
            assert!(import_item(&record, &settings).is_none());
        }
        for (key, value) in [
            ("headers", json!({"Authorization": "Bearer synthetic"})),
            ("file_name", json!("../file.bin")),
            ("expected_checksum", json!("invalid")),
        ] {
            let mut record = row.clone();
            record[key] = value;
            assert!(import_item(&record, &settings).is_none());
        }
    }
}
