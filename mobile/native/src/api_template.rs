use crate::{
    api::{encoded, required},
    manager::{test_task_template, SharedManager},
    models::{DownloadTask, TaskKind, TaskTemplate, MAX_PRIORITY, MIN_PRIORITY},
};
use serde_json::{json, Value};
use std::collections::HashMap;

pub(super) async fn dispatch(
    m: &SharedManager,
    command: &str,
    id: &str,
    p: &Value,
) -> Result<Value, String> {
    match command {
        "domain_templates_list" => encoded(m.store.task_template_list().await?),
        "domain_template_validate" => {
            validate_template(p)?;
            Ok(Value::Null)
        }
        "domain_template_save" => save(m, validate_template(p)?, p["new_id"].as_str()).await,
        "domain_template_from_task" => save_from_task(m, id, p).await,
        "domain_template_delete" => {
            if id.is_empty() {
                return Err("缺少模板 ID".into());
            }
            m.store.task_template_delete(id).await?;
            Ok(Value::Null)
        }
        "domain_template_test" => {
            let templates = m.store.task_template_list().await?;
            encoded(test_task_template(required(p, "url")?, &templates))
        }
        _ => Err("无法识别域名模板操作".into()),
    }
}

async fn save_from_task(m: &SharedManager, id: &str, p: &Value) -> Result<Value, String> {
    let name = required(p, "name")?;
    let task = m.store.get_task(id).await?.ok_or("任务不存在")?;
    save(m, template_from_task(&task, name)?, None).await
}

fn template_from_task(task: &DownloadTask, name: &str) -> Result<TaskTemplate, String> {
    if task.task_kind != TaskKind::Http || task.source == "telegram-authorized" {
        return Err("此任务无法保存为 HTTP 域名模板".into());
    }
    let source = url::Url::parse(&task.url).map_err(|_| "无法识别任务来源域名")?;
    let host = source
        .host_str()
        .filter(|_| matches!(source.scheme(), "http" | "https"))
        .ok_or("此任务没有可匹配的 HTTP 域名")?;
    let connections =
        matches!(task.connection_count, 1 | 2 | 4 | 8 | 16 | 32).then_some(task.connection_count);
    let speed_limit = (task.per_task_speed_limit > 0).then_some(task.per_task_speed_limit);
    validate_template(&json!({
        "name": name,
        "domain_pattern": host,
        "connections": connections,
        "speed_limit": speed_limit,
    }))
}

async fn save(m: &SharedManager, mut template: TaskTemplate, new_id: Option<&str>) -> Result<Value, String> {
    if template.id.is_empty() {
        template.id = match new_id {
            Some(id) => uuid::Uuid::parse_str(id).map_err(|_| "域名模板编号无效")?.to_string(),
            None => uuid::Uuid::new_v4().to_string(),
        };
        encoded(m.store.task_template_add(template).await?)
    } else {
        if new_id.is_some() { return Err("不能重新指定现有域名模板编号".into()); }
        m.store.task_template_update(template.clone()).await?;
        encoded(template)
    }
}

pub(super) fn validate_template(p: &Value) -> Result<TaskTemplate, String> {
    let name = required(p, "name")?.trim();
    if name.is_empty() || name.chars().count() > 64 {
        return Err("模板名称须为 1–64 个字符".into());
    }
    let pattern = required(p, "domain_pattern")?.trim();
    let base = super::category::validate_domain(pattern.strip_prefix("*.").unwrap_or(pattern))?;
    let domain_pattern = if pattern.starts_with("*.") {
        format!("*.{base}")
    } else {
        base
    };
    let connections = optional_number(p, "connections", |number| {
        matches!(number, 1 | 2 | 4 | 8 | 16 | 32)
    })?
    .map(|number| number as u8);
    let speed_limit = optional_number(p, "speed_limit", |number| number <= i64::MAX as u64)?;
    Ok(TaskTemplate {
        id: p["id"].as_str().unwrap_or("").trim().into(),
        name: name.into(),
        domain_pattern,
        connections,
        speed_limit,
        headers: non_secret_headers(&p["headers"])?,
        destination: None,
        completion_action: None,
        priority: p["priority"]
            .as_i64()
            .unwrap_or(0)
            .clamp(i64::from(MIN_PRIORITY), i64::from(MAX_PRIORITY)) as i32,
        enabled: p["enabled"].as_bool().unwrap_or(true),
    })
}

fn optional_number(
    p: &Value,
    name: &str,
    validate: impl Fn(u64) -> bool,
) -> Result<Option<u64>, String> {
    p.get(name)
        .filter(|value| !value.is_null())
        .map(|value| {
            value
                .as_u64()
                .filter(|number| validate(*number))
                .ok_or_else(|| {
                    if name == "connections" {
                        "连接数必须为 1 / 2 / 4 / 8 / 16 / 32".into()
                    } else {
                        "请输入有效的模板限速".into()
                    }
                })
        })
        .transpose()
}

fn non_secret_headers(value: &Value) -> Result<Option<HashMap<String, String>>, String> {
    if value.is_null() {
        return Ok(None);
    }
    let fields = value.as_object().ok_or("模板请求头格式无效")?;
    let mut result = HashMap::new();
    for (name, value) in fields {
        let canonical = match name.to_ascii_lowercase().as_str() {
            "user-agent" => "User-Agent",
            "referer" => "Referer",
            _ => return Err("自动模板支持 User-Agent 和 Referer，请在任务中单独填写凭证".into()),
        };
        let value = value
            .as_str()
            .filter(|value| {
                !value.trim().is_empty()
                    && value.len() <= 2048
                    && !value.chars().any(char::is_control)
                    && reqwest::header::HeaderValue::from_str(value).is_ok()
            })
            .ok_or("模板请求头必须为一行有效内容")?;
        result.insert(canonical.to_owned(), value.trim().to_owned());
    }
    Ok((!result.is_empty()).then_some(result))
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;

    #[test]
    fn templates_pin_the_domain_and_accept_only_non_secret_headers() {
        let template = validate_template(
            &json!({"name":"TEST","domain_pattern":"*.Example.org","connections":4,
            "headers":{"user-agent":"Fixture/1"}}),
        )
        .unwrap();
        assert_eq!(template.domain_pattern, "*.example.org");
        assert!(test_task_template("https://files.example.org/data", &[template.clone()]).matched);
        assert!(!test_task_template("https://badexample.org/data", &[template]).matched);
        for pattern in ["https://example.org", "example.org/path", "*"] {
            assert!(validate_template(&json!({"name":"TEST","domain_pattern":pattern})).is_err());
        }
        assert!(validate_template(&json!({"name":"TEST","domain_pattern":"example.org","headers":{"Cookie":"private=value"}})).is_err());
    }

    #[test]
    fn task_snapshot_only_copies_exact_host_and_valid_transfer_options() {
        let mut task = crate::bt::tests::bt_task_for_test();
        assert!(template_from_task(&task, "Fixture").is_err());
        task.task_kind = TaskKind::Http;
        task.source = "mobile".into();
        task.url = "https://sample:fixture@media.example.org:8443/sub/file?token=fixture#note".into();
        task.final_url = Some("https://other.example.org/signed?token=fixture".into());
        task.headers.insert("Cookie".into(), "sid=fixture".into());
        task.headers.insert("Referer".into(), "https://example.org/?token=fixture".into());
        task.connection_count = 4;
        task.per_task_speed_limit = 1024;

        let template = template_from_task(&task, "Fixture").unwrap();
        assert_eq!(template.domain_pattern, "media.example.org");
        assert_eq!(template.connections, Some(4));
        assert_eq!(template.speed_limit, Some(1024));
        assert!(template.id.is_empty() && template.headers.is_none());
        assert!(template.destination.is_none() && template.completion_action.is_none());
        assert!(!test_task_template(&task.final_url.unwrap(), &[template]).matched);
    }
}
