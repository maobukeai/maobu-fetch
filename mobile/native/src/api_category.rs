use crate::{
    api::{encoded, required},
    manager::{apply_category_rules, SharedManager},
    models::{CategoryRule, CategoryRuleType},
};
use serde_json::{json, Value};

pub(super) async fn dispatch(
    m: &SharedManager,
    command: &str,
    id: &str,
    p: &Value,
) -> Result<Value, String> {
    match command {
        "category_rules_list" => {
            let rules = m.store.category_rule_list().await?;
            encoded(
                rules
                    .iter()
                    .map(rule_for_editor)
                    .collect::<Result<Vec<_>, _>>()?,
            )
        }
        "category_rule_save" => save(m, p).await,
        "category_rule_delete" => {
            if id.trim().is_empty() {
                return Err("缺少规则 ID".into());
            }
            m.store.category_rule_delete(id).await?;
            Ok(Value::Null)
        }
        "category_rule_match" => match_task(m, p).await,
        _ => Err("无法识别分类规则操作".into()),
    }
}

async fn match_task(m: &SharedManager, p: &Value) -> Result<Value, String> {
    let task = m
        .store
        .get_task(required(p, "task_id")?)
        .await?
        .ok_or("任务不存在")?;
    let name = required(p, "file_name")?;
    let mut rules = m.store.category_rule_list().await?;
    for rule in &mut rules {
        if rule.rule_type == CategoryRuleType::Regex && rule.pattern.contains([',', ';']) {
            // Older mobile builds saved extension lists in the shared Regex slot.
            if let Ok(pattern) = extension_pattern(&rule.pattern) {
                rule.pattern = pattern;
            }
        }
    }
    encoded(apply_category_rules(
        &rules,
        &task.url,
        name,
        task.content_type.as_deref(),
    ))
}

async fn save(m: &SharedManager, p: &Value) -> Result<Value, String> {
    let mut rule = validate_rule(p)?;
    if rule.id.is_empty() {
        rule.id = uuid::Uuid::new_v4().to_string();
        m.store.category_rule_add(rule.clone()).await?;
    } else {
        m.store.category_rule_update(rule.clone()).await?;
    }
    rule_for_editor(&rule)
}

pub(super) fn validate_rule(p: &Value) -> Result<CategoryRule, String> {
    let name = required(p, "name")?.trim();
    let pattern = required(p, "pattern")?.trim();
    let directory = required(p, "target_directory")?.trim();
    if name.is_empty() || name.chars().count() > 64 || pattern.is_empty() || pattern.len() > 256 {
        return Err("请输入长度合规的规则名称和匹配内容".into());
    }
    if directory.is_empty()
        || directory.chars().count() > 64
        || directory.contains("..")
        || directory == "."
    {
        return Err("请输入一个有效的归档子目录名称".into());
    }
    super::backup::validate_filename(directory)?;
    let (rule_type, pattern) = match p["rule_type"].as_str().unwrap_or("ext") {
        "domain" => (CategoryRuleType::Domain, validate_domain(pattern)?),
        "mime" => {
            let mime = pattern.split('/').next().unwrap_or("").to_ascii_lowercase();
            if mime.is_empty() || !mime.bytes().all(|b| b.is_ascii_alphabetic()) {
                return Err("MIME 分类请输入 video、image 或 application 等主类型".into());
            }
            (CategoryRuleType::Mime, mime)
        }
        "extension" | "ext" => (CategoryRuleType::Regex, extension_pattern(pattern)?),
        "regex" => {
            regex::Regex::new(pattern).map_err(|_| "分类规则正则表达式无效，请检查语法")?;
            (CategoryRuleType::Regex, pattern.to_owned())
        }
        _ => return Err("无法识别分类规则的匹配方式".into()),
    };
    Ok(CategoryRule {
        id: p["id"].as_str().unwrap_or_default().trim().to_owned(),
        name: name.into(),
        rule_type,
        pattern,
        target_directory: directory.into(),
        enabled: p["enabled"].as_bool().unwrap_or(true),
        priority: p["priority"].as_i64().unwrap_or(100).clamp(0, 9999) as i32,
    })
}

pub(super) fn validate_domain(input: &str) -> Result<String, String> {
    if input.contains(['/', '\\', '?', '#', '@', ':', '%', '*'])
        || input.chars().any(char::is_whitespace)
    {
        return Err("请输入不含协议、端口和路径的域名".into());
    }
    match url::Host::parse(input) {
        Ok(host) => Ok(host.to_string()),
        Err(_) => Err("请输入有效的域名".into()),
    }
}

const EXT_PREFIX: &str = r"(?i)\.(?:";

fn extension_pattern(input: &str) -> Result<String, String> {
    let extensions = input
        .split([',', ';', ' ', '\t'])
        .map(|part| part.trim().trim_start_matches('.'))
        .filter(|part| !part.is_empty())
        .collect::<Vec<_>>();
    if extensions.is_empty()
        || extensions
            .iter()
            .any(|ext| !ext.bytes().all(|b| b.is_ascii_alphanumeric()))
    {
        return Err("扩展名请使用英文字母或数字，并用逗号分隔".into());
    }
    Ok(format!("{EXT_PREFIX}{})$", extensions.join("|")))
}

pub(super) fn rule_for_editor(rule: &CategoryRule) -> Result<Value, String> {
    if rule.rule_type == CategoryRuleType::Regex {
        if let Some(extensions) = rule
            .pattern
            .strip_prefix(EXT_PREFIX)
            .and_then(|pattern| pattern.strip_suffix(")$"))
            .filter(|pattern| {
                pattern
                    .bytes()
                    .all(|b| b == b'|' || b.is_ascii_alphanumeric())
            })
        {
            let mut value = encoded(rule)?;
            value["rule_type"] = json!("ext");
            value["pattern"] = json!(extensions.replace('|', ","));
            return Ok(value);
        }
        if rule.pattern.contains([',', ';']) && extension_pattern(&rule.pattern).is_ok() {
            let mut value = encoded(rule)?;
            value["rule_type"] = json!("ext");
            return Ok(value);
        }
    }
    encoded(rule)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn legacy_and_new_extension_lists_use_the_shared_matcher() {
        let rule = CategoryRule {
            id: "id".into(),
            name: "test".into(),
            rule_type: CategoryRuleType::Regex,
            pattern: extension_pattern(".MP4,mkv").unwrap(),
            target_directory: "video".into(),
            enabled: true,
            priority: 0,
        };
        assert_eq!(rule_for_editor(&rule).unwrap()["rule_type"], "ext");
        assert_eq!(
            apply_category_rules(&[rule.clone()], "https://test.invalid", "CLIP.mp4", None)
                .as_deref(),
            Some("video")
        );
        assert!(
            apply_category_rules(&[rule], "https://test.invalid", "CLIP.mp4.exe", None).is_none()
        );
        assert!(extension_pattern("*.exe").is_err());
    }
}
