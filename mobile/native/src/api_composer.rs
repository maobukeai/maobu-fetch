use crate::{
    api::{encoded, required}, manager::SharedManager,
    models::{DuplicateType, PrecheckConflict, PrecheckConflictType, PrecheckRequest},
};
use serde_json::Value;
use url::Url;

pub(super) async fn dispatch(m: &SharedManager, command: &str, p: &Value) -> Result<Value, String> {
    match command {
        "precheck_url" => precheck_url(m, p).await,
        "composer_duplicate_check" => composer_duplicate_check(m, required(p, "url")?).await,
        "composer_history_list" => {
            let mut entries = m.store.url_history_list().await?;
            entries.retain(|entry| safe_history_url(&entry.url).is_some());
            encoded(entries)
        }
        "composer_history_remember" => {
            if let Some(url) = safe_history_url(required(p, "url")?) {
                m.store.url_history_add(url.as_str()).await?;
            }
            Ok(Value::Null)
        }
        "composer_history_clear" => {
            m.store.url_history_clear().await?;
            Ok(Value::Null)
        }
        _ => Err("无法识别新建下载操作".into()),
    }
}

async fn composer_duplicate_check(m: &SharedManager, raw: &str) -> Result<Value, String> {
    let url = Url::parse(raw.trim()).map_err(|_| "请输入有效的 HTTP/HTTPS 链接")?;
    if !matches!(url.scheme(), "http" | "https") || url.host_str().is_none() {
        return Err("请输入有效的 HTTP/HTTPS 链接".into());
    }
    let conflicts: Vec<PrecheckConflict> = m.check_duplicate(url.as_str(), "", None, None).await?
        .matches.into_iter().filter_map(|item| {
            let conflict_type = match item.duplicate_type {
                DuplicateType::SameUrl => PrecheckConflictType::DuplicateUrl,
                DuplicateType::SameFinalUrl => PrecheckConflictType::DuplicateFinalUrl,
                _ => return None,
            };
            let existing_task_label = if item.existing_task_label.contains("://") {
                "已有下载任务".into()
            } else {
                item.existing_task_label
            };
            Some(PrecheckConflict { conflict_type, existing_task_id: item.existing_task_id, existing_task_label })
        }).collect();
    encoded(conflicts)
}

pub(super) fn safe_history_url(raw: &str) -> Option<Url> {
    if raw.len() > 4096 { return None; }
    let url = Url::parse(raw.trim()).ok()?;
    (matches!(url.scheme(), "http" | "https") && url.host_str().is_some()
        && url.username().is_empty() && url.password().is_none()
        && url.query().is_none() && url.fragment().is_none()).then_some(url)
}

async fn precheck_url(m: &SharedManager, p: &Value) -> Result<Value, String> {
    let request = PrecheckRequest {
        url: required(p, "url")?.trim().to_owned(),
        target_directory: Some(m.settings().await.download_dir),
        suggested_filename: p["file_name"].as_str().map(str::trim)
            .filter(|s| !s.is_empty()).map(str::to_owned),
        headers: match p.get("headers").filter(|value| !value.is_null()) {
            Some(value) => serde_json::from_value(value.clone()).map_err(|_| "请求头格式无效")?,
            None => Default::default(),
        },
        ..Default::default()
    };
    let mut result = m.precheck(request, false).await?;
    result.original_url = super::backup::strip_url_userinfo(&result.original_url);
    result.final_url = super::backup::strip_url_userinfo(&result.final_url);
    encoded(result)
}
