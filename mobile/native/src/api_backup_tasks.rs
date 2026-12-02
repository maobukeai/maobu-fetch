use crate::{
    manager::SharedManager,
    models::{AppSettings, DownloadTask},
};
pub(super) use crate::task_transfer::portable_tasks::{export_backup_row as export, task_key};
use crate::task_transfer::portable_tasks::{import_backup_row as import_request, PortableRequest};
use serde_json::Value;
use std::collections::HashSet;

pub(super) const MAX_IMPORT_TASKS: usize = 1000;

pub(super) fn preview(items: &[Value], inventory: &[DownloadTask]) -> (usize, usize, usize, usize) {
    let mut count = 0;
    let mut media = 0;
    let mut magnets = 0;
    let settings = AppSettings::default();
    let mut seen: HashSet<String> = inventory.iter().map(task_key).collect();
    for item in items.iter().take(MAX_IMPORT_TASKS) {
        let Some(request) = import_request(item, &settings) else {
            continue;
        };
        if !seen.insert(request.url().to_owned()) {
            continue;
        }
        count += 1;
        if matches!(request, PortableRequest::Magnet(_)) {
            magnets += 1;
        } else if item["kind"].as_str() == Some("media-file") {
            media += 1;
        }
    }
    (count, items.len() - count, media, magnets)
}

pub(super) async fn restore(m: &SharedManager, items: &[Value]) -> Result<(usize, usize), String> {
    let mut existing: HashSet<String> = m.list().await?.iter().map(task_key).collect();
    let settings = m.settings().await;
    let mut imported = 0;
    for request in items
        .iter()
        .take(MAX_IMPORT_TASKS)
        .filter_map(|item| import_request(item, &settings))
    {
        let key = request.url().to_owned();
        if existing.contains(&key) {
            continue;
        }
        let result = match request {
            PortableRequest::Http(request) => m.add(request).await,
            PortableRequest::Magnet(request) => m.add_bt(request).await,
        };
        if result.is_ok() {
            imported += 1;
            existing.insert(key);
        }
    }
    Ok((imported, items.len() - imported))
}

