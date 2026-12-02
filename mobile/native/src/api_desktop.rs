//! Desktop-parity commands for the mobile native engine (shared Store/Manager/Proxy).
use crate::{
    api::{encoded, required, task_value},
    manager::{classify_error, ErrorContext, SharedManager},
    models::{
        DownloadTask, FilenameCleanupRule, PrecheckRequest,
        ProxyAuth, SavedView, Tag, TaskKind, TaskStatus,
    },
    platform::Emitter,
};
use serde::Deserialize;
use serde_json::{json, Value};
use std::collections::HashSet;

#[path = "api_backup.rs"]
mod backup;
#[path = "api_composer.rs"]
mod composer;
#[path = "api_category.rs"]
mod category;
#[path = "api_platform_naming.rs"]
pub(super) mod platform_naming;
#[path = "api_queue.rs"]
mod queue;
#[path = "api_template.rs"]
mod template;

pub(crate) async fn dispatch(
    m: &SharedManager,
    command: &str,
    id: &str,
    p: &Value,
) -> Option<Result<Value, String>> {
    match command {
        "task_rename" => Some(task_rename(m, id, p).await),
        "task_verify" => Some(task_verify(m, id).await),
        "precheck_url" if p["task_id"].as_str().is_some() || !id.is_empty() => {
            Some(precheck_task(m, p["task_id"].as_str().unwrap_or(id)).await)
        }
        "precheck_url" | "composer_duplicate_check" | "composer_history_list" | "composer_history_remember" | "composer_history_clear" => {
            Some(composer::dispatch(m, command, p).await)
        }
        "batch_action" => Some(batch_action(m, p).await),
        "queue_reorder" => Some(queue::reorder(m, p).await),
        "queue_priority_batch" => Some(queue::change_priority(m, p).await),
        "bt_update_trackers" => Some(bt_update_trackers(m, p).await),
        "tags_list" => Some(tags_list(m).await),
        "tag_create" => Some(tag_create(m, p).await),
        "tag_update" => Some(tag_update(m, p).await),
        "tag_delete" => Some(tag_delete(m, id).await),
        "task_set_tags" => Some(task_set_tags(m, id, p).await),
        "task_tags_map" => Some(task_tags_map(m).await),
        "platform_compatibility_list" => Some(platform_compat(m).await),
        "platform_compatibility_verify" => Some(platform_compat_verify(m, p).await),
        "proxy_test" => Some(proxy_test(m, p).await),
        "settings_export" => Some(backup::settings_export(m, p).await),
        "settings_import_preview" => Some(backup::settings_import_preview(p, m.list()).await),
        "settings_import" => Some(backup::settings_import(m, p).await),
        "task_list_export" | "task_list_import_preview" | "task_list_import" => {
            Some(backup::task_list::dispatch(m, command, p).await)
        }
        "diagnose_task" => Some(diagnose_task(m, id).await),
        "app_stats" => Some(app_stats(m).await),
        "cleanup_rules_list" => Some(cleanup_rules_list(m).await),
        "cleanup_rule_save" => Some(cleanup_rule_save(m, p).await),
        "cleanup_rule_delete" => Some(cleanup_rule_delete(m, id).await),
        "saved_views_list" => Some(saved_views_list(m).await),
        "saved_view_save" => Some(saved_view_save(m, p).await),
        "saved_view_delete" => Some(saved_view_delete(m, id).await),
        "category_rules_list" | "category_rule_save" | "category_rule_delete" | "category_rule_match" => {
            Some(category::dispatch(m, command, id, p).await)
        }
        "domain_templates_list" | "domain_template_save" | "domain_template_validate" | "domain_template_from_task" | "domain_template_delete" | "domain_template_test" => {
            Some(template::dispatch(m, command, id, p).await)
        }
        "platform_naming_list" | "platform_naming_preview" | "platform_naming_save" | "platform_naming_delete" => {
            Some(platform_naming::dispatch(m, command, p).await)
        }
        "tasks_export_links" => Some(tasks_export_links(m, p).await),
        _ => crate::api::update::dispatch_managed(m, command, id, p).await,
    }
}

async fn task_rename(m: &SharedManager, id: &str, p: &Value) -> Result<Value, String> {
    let raw = p["file_name"]
        .as_str()
        .or_else(|| p["new_filename"].as_str())
        .or_else(|| p["name"].as_str())
        .map(str::trim)
        .filter(|s| !s.is_empty())
        .ok_or("请输入新的文件名")?;
    task_value(m.rename_inactive(id, raw).await?)
}

async fn task_verify(m: &SharedManager, id: &str) -> Result<Value, String> {
    let checksum = m.verify_checksum(id).await?;
    let task = m.store.get_task(id).await?.ok_or("任务不存在")?;
    let mut value = task_value(task)?;
    if let Some(obj) = value.as_object_mut() {
        obj.insert("checksum_sha256".into(), Value::String(checksum));
    }
    Ok(value)
}

async fn precheck_task(m: &SharedManager, id: &str) -> Result<Value, String> {
    let task = m.store.get_task(id).await?.ok_or("任务不存在")?;
    if task.task_kind == TaskKind::Bt || task.source == "telegram-authorized" || task.body.is_some()
        || task.method.as_deref().is_some_and(|method| !method.eq_ignore_ascii_case("GET")) {
        return Err("此任务无需 HTTP 下载预检".into());
    }
    let request = PrecheckRequest {
        url: task.url,
        target_directory: Some(task.destination),
        suggested_filename: Some(task.file_name),
        headers: task.headers,
        proxy_override: task.proxy_override,
        proxy_auth: task.proxy_auth,
    };
    let result = m.precheck(request, false).await?;
    // Saved links and redirects can contain short-lived credentials. The detail pane needs only the summary.
    Ok(json!({
        "file_size": result.file_size,
        "accepts_ranges": result.accepts_ranges,
        "supports_resume": result.supports_resume,
        "content_type": result.content_type,
        "available_disk_bytes": result.available_disk_bytes,
        "disk_state": result.disk_state,
    }))
}

async fn batch_action(m: &SharedManager, p: &Value) -> Result<Value, String> {
    let action = required(p, "action")?;
    if action == "clear_completed_records" {
        return clear_completed_records(m, p).await;
    }
    if action == "clear_completed" {
        return Err("清理已完成记录需要确认范围，请更新应用后重试".into());
    }
    if !matches!(action, "pause_all" | "resume_all") {
        return Err("不支持该批量操作".into());
    }
    let filter: Option<HashSet<String>> = p["ids"].as_array().map(|a| a.iter().filter_map(|v| v.as_str().map(str::to_owned)).collect());
    let mut affected_ids = Vec::new();
    let mut scheduled_tasks = Vec::new();
    let mut schedule_failures = 0usize;
    for task in m.list().await? {
        if filter.as_ref().is_some_and(|set| !set.contains(&task.id)) { continue; }
        let task_action = match (action, task.status) {
            ("pause_all", TaskStatus::Queued | TaskStatus::Downloading | TaskStatus::WaitingNetwork | TaskStatus::Scheduled) => "pause",
            ("resume_all", TaskStatus::Failed) => "retry",
            ("resume_all", TaskStatus::Paused | TaskStatus::Interrupted | TaskStatus::PausedByLowDisk | TaskStatus::PausedByMetered) => "resume",
            _ => continue,
        };
        if m.action(&task.id, task_action).await.is_err() { continue; }
        if action == "resume_all" && task.scheduled_at.is_some() {
            // Read the committed state after the normal task action and its worker lock.
            // A task may already be due by the time the batch reaches it.
            match m.store.get_task(&task.id).await {
                Ok(Some(current)) if current.status == TaskStatus::Scheduled => {
                    scheduled_tasks.push(json!({ "id": current.id, "status": current.status, "scheduled_at": current.scheduled_at }));
                }
                Ok(_) => {}
                Err(_) => schedule_failures += 1,
            }
        }
        affected_ids.push(task.id);
    }
    Ok(json!({
        "affected": affected_ids.len(), "affected_ids": affected_ids,
        "scheduled_tasks": scheduled_tasks, "schedule_failures": schedule_failures,
    }))
}

#[derive(Deserialize)]
struct CompletedRecord {
    id: String,
    completed_at: Option<u64>,
}

async fn clear_completed_records(m: &SharedManager, p: &Value) -> Result<Value, String> {
    if !p["delete_files"].is_null() && p["delete_files"].as_bool() != Some(false) {
        return Err("清理已完成记录只移除记录，请保留下载文件".into());
    }
    let records: Vec<CompletedRecord> = serde_json::from_value(p["records"].clone())
        .map_err(|_| "清理已完成记录需要确认范围，请返回任务列表后重试")?;
    let mut seen = HashSet::new();
    if records.is_empty() || records.iter().any(|record| record.id.trim().is_empty() || !seen.insert(&record.id)) {
        return Err("确认的记录为空或重复，请返回任务列表重新选择".into());
    }
    let (mut affected, mut skipped, mut failed) = (0, 0, 0);
    for record in &records {
        match m.remove_completed_record(&record.id, record.completed_at).await {
            Ok(true) => affected += 1,
            Ok(false) => skipped += 1,
            Err(_) => failed += 1,
        }
    }
    Ok(json!({ "affected": affected, "skipped": skipped, "failed": failed }))
}

async fn bt_update_trackers(m: &SharedManager, p: &Value) -> Result<Value, String> {
    let url = p["subscribe_url"].as_str().map(str::trim).filter(|s| !s.is_empty());
    let count = m.fetch_and_update_trackers(url).await?;
    let trackers = m.settings().await.bt_extra_trackers;
    Ok(json!({ "count": count, "trackers": trackers }))
}

async fn tags_list(m: &SharedManager) -> Result<Value, String> { encoded(m.store.tag_list().await?) }

async fn tag_create(m: &SharedManager, p: &Value) -> Result<Value, String> {
    let id = p["id"].as_str().map(str::trim).filter(|s| !s.is_empty())
        .map(str::to_owned).unwrap_or_else(|| uuid::Uuid::new_v4().to_string());
    let color = p["color"].as_str().map(str::trim).filter(|s| !s.is_empty()).unwrap_or("#2563EB");
    encoded(m.store.tag_add(validated_tag(p, id, color)?).await?)
}

async fn tag_update(m: &SharedManager, p: &Value) -> Result<Value, String> {
    let id = required(p, "id")?.trim().to_owned();
    let color = required(p, "color")?.trim();
    m.store.tag_update(validated_tag(p, id, color)?).await?;
    Ok(Value::Null)
}

fn validated_tag(p: &Value, id: String, color: &str) -> Result<Tag, String> {
    let name = required(p, "name")?.trim().to_owned();
    if name.chars().count() > 48 { return Err("标签名称不能超过 48 个字符".into()); }
    backup::validate_tag_color(color)?;
    Ok(Tag { id, name, color: color.to_owned() })
}

async fn tag_delete(m: &SharedManager, id: &str) -> Result<Value, String> {
    if id.trim().is_empty() { return Err("缺少标签 ID".into()); }
    m.store.tag_delete(id).await?;
    Ok(Value::Null)
}

async fn task_set_tags(m: &SharedManager, id: &str, p: &Value) -> Result<Value, String> {
    let task_id = p["task_id"].as_str().filter(|s| !s.trim().is_empty()).unwrap_or(id);
    if task_id.trim().is_empty() { return Err("缺少任务 ID".into()); }
    let tag_ids: Vec<String> = serde_json::from_value(p["tag_ids"].clone()).map_err(|_| "标签列表格式无效".to_string())?;
    m.store.task_tags_set(task_id, tag_ids).await?;
    Ok(json!({ "task_id": task_id, "tags": m.store.task_tags_get(task_id).await? }))
}

async fn task_tags_map(m: &SharedManager) -> Result<Value, String> { encoded(m.store.task_tags_list_all().await?) }
async fn platform_compat(m: &SharedManager) -> Result<Value, String> { encoded(m.store.platform_compatibility_list().await?) }

async fn platform_compat_verify(m: &SharedManager, p: &Value) -> Result<Value, String> {
    let platform = required(p, "platform")?.trim().to_owned();
    let updated = m.store.verify_platform_on_demand(&platform).await?;
    let _ = m.app.emit("platform-compatibility-updated", &updated);
    encoded(updated)
}

async fn proxy_test(m: &SharedManager, p: &Value) -> Result<Value, String> {
    let settings = m.settings().await;
    let proxy_url = p["proxy_url"].as_str().map(str::trim).filter(|s| !s.is_empty())
        .unwrap_or(settings.proxy_url.trim()).to_owned();
    if proxy_url.is_empty() { return Err("请先输入代理地址".into()); }
    let same_address = proxy_url == settings.proxy_url.trim();
    let username = p["username"].as_str().map(str::trim)
        .or_else(|| same_address.then_some(settings.proxy_username.trim())).unwrap_or("");
    let use_saved = p["use_saved_password"].as_bool().unwrap_or(true)
        && same_address && username == settings.proxy_username.trim();
    let password = p["password"].as_str().filter(|password| !password.is_empty())
        .or_else(|| use_saved.then_some(settings.proxy_password.as_str())).unwrap_or("");
    let auth = (!username.is_empty() || !password.is_empty()).then(|| ProxyAuth {
        username: username.to_owned(), password: password.to_owned(),
    });
    encoded(crate::proxy::test_proxy(&proxy_url, auth.as_ref()).await)
}

async fn diagnose_task(m: &SharedManager, id: &str) -> Result<Value, String> {
    let task: DownloadTask = m.store.get_task(id).await?.ok_or("任务不存在")?;
    let Some(error) = task.error.as_deref() else {
        return Ok(Value::Null);
    };
    let settings = m.settings().await;
    let context = ErrorContext::from_task_fields(
        task.final_url.clone().unwrap_or_else(|| task.url.clone()),
        task.etag.as_deref(),
        settings.proxy_mode != "none",
        task.expected_checksum.as_deref(),
    );
    encoded(classify_error(error, task.response_status, &context))
}

async fn app_stats(m: &SharedManager) -> Result<Value, String> {
    let tasks = m.list().await?;
    let mut completed = 0u64;
    let mut downloaded = 0u64;
    for task in &tasks {
        downloaded = downloaded.saturating_add(task.downloaded_bytes);
        if task.status == TaskStatus::Completed { completed += 1; }
    }
    Ok(json!({
        "core_version": env!("CARGO_PKG_VERSION"),
        "total_tasks": tasks.len() as u64,
        "completed_tasks": completed,
        "total_downloaded_bytes": downloaded,
    }))
}

async fn cleanup_rules_list(m: &SharedManager) -> Result<Value, String> {
    encoded(m.store.filename_cleanup_rule_list().await?)
}

async fn cleanup_rule_save(m: &SharedManager, p: &Value) -> Result<Value, String> {
    let mut rule = validate_cleanup_rule(p)?;
    if rule.id.is_empty() {
        rule.id = uuid::Uuid::new_v4().to_string();
        return encoded(m.store.filename_cleanup_rule_add(rule).await?);
    }
    let exists = m
        .store
        .filename_cleanup_rule_list()
        .await?
        .iter()
        .any(|item| item.id == rule.id);
    if exists {
        m.store.filename_cleanup_rule_update(rule.clone()).await?;
        encoded(rule)
    } else {
        encoded(m.store.filename_cleanup_rule_add(rule).await?)
    }
}

fn validate_cleanup_rule(p: &Value) -> Result<FilenameCleanupRule, String> {
    let name = required(p, "name")?.trim().to_owned();
    let pattern = required(p, "pattern")?.trim().to_owned();
    if name.chars().count() > 64 || pattern.len() > 256 {
        return Err("规则名称或正则表达式超出长度限制".into());
    }
    regex::Regex::new(&pattern).map_err(|_| "清理规则正则表达式无效，请检查语法")?;
    let replacement = p["replacement"].as_str().unwrap_or("").chars().take(128).collect();
    let enabled = p["enabled"].as_bool().unwrap_or(true);
    let priority = p["priority"].as_i64().unwrap_or(100).clamp(0, 9999) as i32;
    Ok(FilenameCleanupRule {
        id: p["id"].as_str().unwrap_or_default().trim().to_owned(),
        name, pattern, replacement, enabled, priority,
    })
}

async fn cleanup_rule_delete(m: &SharedManager, id: &str) -> Result<Value, String> {
    if id.trim().is_empty() { return Err("缺少规则 ID".into()); }
    m.store.filename_cleanup_rule_delete(id).await?;
    Ok(Value::Null)
}

async fn saved_views_list(m: &SharedManager) -> Result<Value, String> {
    encoded(m.store.saved_view_list().await?)
}

async fn saved_view_save(m: &SharedManager, p: &Value) -> Result<Value, String> {
    let name = required(p, "name")?.trim().to_owned();
    if name.chars().count() > 64 { return Err("视图名称不能超过 64 个字符".into()); }
    let filter = p.get("filter").filter(|v| v.is_object()).cloned().ok_or("缺少有效的筛选条件")?;
    let id = p["id"].as_str().map(str::trim).filter(|s| !s.is_empty())
        .map(str::to_owned).unwrap_or_else(|| uuid::Uuid::new_v4().to_string());
    let view = SavedView { id, name, filter };
    m.store.saved_view_upsert(&view).await?;
    encoded(view)
}

async fn saved_view_delete(m: &SharedManager, id: &str) -> Result<Value, String> {
    if id.trim().is_empty() { return Err("缺少视图 ID".into()); }
    m.store.saved_view_delete(id).await?;
    Ok(Value::Null)
}

async fn tasks_export_links(m: &SharedManager, p: &Value) -> Result<Value, String> {
    let filter: Option<HashSet<String>> = p["ids"].as_array().map(|a| a.iter().filter_map(|v| v.as_str().map(str::to_owned)).collect());
    let mut seen = HashSet::new();
    let mut lines = Vec::new();
    for task in m.list().await? {
        if filter.as_ref().is_some_and(|set| !set.contains(&task.id)) { continue; }
        let clean = backup::strip_url_userinfo(&task.url);
        if !clean.trim().is_empty() && seen.insert(clean.clone()) { lines.push(clean); }
    }
    Ok(json!({ "count": lines.len(), "text": lines.join("\n") }))
}
