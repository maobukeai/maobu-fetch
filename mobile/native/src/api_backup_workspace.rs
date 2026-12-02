use super::client::{safe_id, safe_name, unique, ClientWorkspace};
use crate::{
    api::encoded,
    manager::SharedManager,
    models::{CategoryRule, FilenameCleanupRule, SavedView, TaskStatus, TaskTemplate},
    store::Store,
};
use serde_json::{json, Map, Value};
use std::collections::HashSet;

use super::super::{category, composer, template, validate_cleanup_rule};

const MAX_RECORDS: usize = 200;

#[derive(Default)]
pub(super) struct Workspace {
    rules: Vec<CategoryRule>,
    cleanup: Vec<FilenameCleanupRule>,
    templates: Vec<TaskTemplate>,
    views: Vec<SavedView>,
    pub client: ClientWorkspace,
}

impl Workspace {
    pub fn from_json(value: &Value) -> Self {
        Self {
            rules: unique(value, "category_rules", MAX_RECORDS, |row| {
                let rule = category::validate_rule(row).ok()?;
                Some((safe_id(&rule.id)?, rule))
            }),
            cleanup: unique(value, "filename_cleanup_rules", MAX_RECORDS, |row| {
                let rule = validate_cleanup_rule(row).ok()?;
                safe_name(&rule.name, 64)?;
                Some((safe_id(&rule.id)?, rule))
            }),
            templates: unique(value, "domain_templates", MAX_RECORDS, |row| {
                let mut clean = row.as_object()?.clone();
                // Application-local folders and all auto-applied request headers stay on their source device.
                for key in ["headers", "destination", "completion_action"] {
                    clean.remove(key);
                }
                let template = template::validate_template(&Value::Object(clean)).ok()?;
                Some((safe_id(&template.id)?, template))
            }),
            views: unique(value, "saved_views", MAX_RECORDS, |row| {
                let view = portable_view(row)?;
                Some((view.id.clone(), view))
            }),
            client: ClientWorkspace::from_json(&value["client"]),
        }
    }

    pub fn count(&self) -> usize {
        self.rules.len()
            + self.cleanup.len()
            + self.templates.len()
            + self.views.len()
            + self.client.count()
    }

    pub fn document(&self) -> Result<Value, String> {
        let rules = self
            .rules
            .iter()
            .map(category::rule_for_editor)
            .collect::<Result<Vec<_>, _>>()?;
        Ok(
            json!({"category_rules": rules, "filename_cleanup_rules": self.cleanup,
            "domain_templates": self.templates, "saved_views": self.views, "client": self.client}),
        )
    }

    pub async fn snapshot(m: &SharedManager, client: &Value) -> Result<Self, String> {
        let rules = m
            .store
            .category_rule_list()
            .await?
            .iter()
            .map(category::rule_for_editor)
            .collect::<Result<Vec<_>, _>>()?;
        Ok(Self::from_json(&json!({"category_rules": rules,
            "filename_cleanup_rules": m.store.filename_cleanup_rule_list().await?,
            "domain_templates": m.store.task_template_list().await?,
            "saved_views": m.store.saved_view_list().await?, "client": client})))
    }

    pub async fn merge(self, m: &SharedManager) -> Result<(usize, usize, ClientWorkspace), String> {
        let mut imported = 0;
        let native_count = self.count() - self.client.count();
        if !self.rules.is_empty() {
            let mut existing = m
                .store
                .category_rule_list()
                .await?
                .into_iter()
                .map(|rule| rule.id)
                .collect::<HashSet<_>>();
            for rule in self.rules {
                if existing.insert(rule.id.clone()) {
                    m.store.category_rule_add(rule).await?;
                    imported += 1;
                }
            }
        }
        if !self.cleanup.is_empty() {
            let mut existing = m
                .store
                .filename_cleanup_rule_list()
                .await?
                .into_iter()
                .map(|rule| rule.id)
                .collect::<HashSet<_>>();
            for rule in self.cleanup {
                if existing.insert(rule.id.clone()) {
                    m.store.filename_cleanup_rule_add(rule).await?;
                    imported += 1;
                }
            }
        }
        if !self.templates.is_empty() {
            let mut existing = m
                .store
                .task_template_list()
                .await?
                .into_iter()
                .map(|tpl| tpl.id)
                .collect::<HashSet<_>>();
            for template in self.templates {
                if existing.insert(template.id.clone()) {
                    m.store.task_template_add(template).await?;
                    imported += 1;
                }
            }
        }
        if !self.views.is_empty() {
            let mut existing = m
                .store
                .saved_view_list()
                .await?
                .into_iter()
                .map(|view| view.id)
                .collect::<HashSet<_>>();
            let known_tags = m
                .store
                .tag_list()
                .await?
                .into_iter()
                .map(|tag| tag.id)
                .collect::<HashSet<_>>();
            for view in self.views {
                if existing.insert(view.id.clone()) && view_has_known_tags(&view, &known_tags) {
                    m.store.saved_view_upsert(&view).await?;
                    imported += 1;
                }
            }
        }
        Ok((imported, native_count - imported, self.client))
    }
}

fn portable_view(row: &Value) -> Option<SavedView> {
    let id = safe_id(row["id"].as_str()?)?;
    let name = safe_name(row["name"].as_str()?, 64)?;
    let filter = row["filter"].as_object()?;
    let mut clean = Map::new();
    for (key, values) in [
        (
            "sort",
            &[
                "最新添加",
                "文件名",
                "文件大小",
                "下载速度",
                "完成时间",
                "队列顺序",
            ][..],
        ),
        ("sortDirection", &["default", "asc", "desc"][..]),
    ] {
        if let Some(value) = filter
            .get(key)
            .and_then(Value::as_str)
            .filter(|value| values.contains(value))
        {
            clean.insert(key.into(), json!(value));
        }
    }
    match filter.get("date").and_then(Value::as_str) {
        Some(preset @ ("all" | "today" | "7d" | "30d")) => {
            clean.insert("date".into(), json!(preset));
        }
        Some("custom") => {
            let start = portable_date(filter.get("dateStart"));
            let end = portable_date(filter.get("dateEnd"));
            if (start.is_some() || end.is_some()) && start.zip(end).is_none_or(|(s, e)| s <= e) {
                clean.insert("date".into(), json!("custom"));
                for (key, date) in [("dateStart", start), ("dateEnd", end)] {
                    if let Some(date) = date {
                        clean.insert(key.into(), json!(date));
                    }
                }
            }
        }
        _ => {}
    }
    if let Some(domain) = filter
        .get("domain")
        .and_then(Value::as_str)
        .filter(|value| !value.is_empty())
    {
        clean.insert(
            "domain".into(),
            json!(category::validate_domain(domain).ok()?),
        );
    }
    for key in ["sizeMin", "sizeMax"] {
        if let Some(size) = filter.get(key).and_then(Value::as_u64) {
            clean.insert(key.into(), json!(size));
        }
    }
    if let Some(tag) = filter
        .get("tagId")
        .and_then(Value::as_str)
        .filter(|value| !value.is_empty())
    {
        clean.insert("tagIds".into(), json!([safe_id(tag)?]));
    }
    let object = &row["filter"];
    for key in ["tagIds", "sources", "statuses"] {
        let Some(values) = object[key].as_array() else {
            continue;
        };
        let original = values
            .iter()
            .filter_map(Value::as_str)
            .filter(|value| !value.is_empty())
            .collect::<HashSet<_>>();
        let parsed = unique(object, key, 100, |value| {
            let field = value.as_str()?;
            if key == "statuses" {
                serde_json::from_value::<TaskStatus>(value.clone()).ok()?;
            }
            let field = safe_id(field)?;
            Some((field.clone(), field))
        });
        if parsed.len() != original.len() {
            return None;
        }
        if !parsed.is_empty() {
            clean.insert(key.into(), json!(parsed));
        }
    }
    (!clean.is_empty()).then_some(SavedView {
        id,
        name,
        filter: Value::Object(clean),
    })
}

fn portable_date(value: Option<&Value>) -> Option<&str> {
    let value = value?.as_str()?;
    let (year, rest) = value.split_once('-')?;
    let (month, day) = rest.split_once('-')?;
    for (part, width) in [(year, 4), (month, 2), (day, 2)] {
        if part.len() != width || !part.bytes().all(|byte| byte.is_ascii_digit()) {
            return None;
        }
    }
    let year: u32 = year.parse().ok()?;
    let month: u8 = month.parse().ok()?;
    let day: u8 = day.parse().ok()?;
    let days_in_month = match month {
        1 | 3 | 5 | 7 | 8 | 10 | 12 => 31,
        4 | 6 | 9 | 11 => 30,
        2 if year % 4 == 0 && (year % 100 != 0 || year % 400 == 0) => 29,
        2 => 28,
        _ => return None,
    };
    (year != 0 && (1..=days_in_month).contains(&day)).then_some(value)
}

fn view_has_known_tags(view: &SavedView, tags: &HashSet<String>) -> bool {
    view.filter["tagIds"].as_array().is_none_or(|values| {
        values
            .iter()
            .all(|value| value.as_str().is_some_and(|id| tags.contains(id)))
    })
}

fn portable_history_link(raw: &str) -> Option<String> {
    let url = composer::safe_history_url(raw)?;
    let url::Host::Domain(host) = url.host()? else {
        return None;
    };
    let host = host.trim_end_matches('.');
    if !host.contains('.')
        || [".local", ".internal", ".localhost", ".home.arpa", ".lan"]
            .iter()
            .any(|suffix| host.ends_with(suffix))
        || host == "api.telegram.org"
        || crate::media::guest::public_cdn(url.as_str())
    {
        return None;
    }
    Some(url.into())
}

pub(super) fn history_from_backup(bundle: &Value) -> Vec<String> {
    unique(
        bundle,
        "recent_urls",
        Store::URL_HISTORY_MAX as usize,
        |row| {
            let url = portable_history_link(row.as_str()?)?;
            Some((url.clone(), url))
        },
    )
}

pub(super) async fn history_snapshot(m: &SharedManager) -> Result<Value, String> {
    encoded(
        m.store
            .url_history_list()
            .await?
            .into_iter()
            .filter_map(|entry| portable_history_link(&entry.url))
            .collect::<Vec<_>>(),
    )
}

pub(super) async fn merge_history(
    m: &SharedManager,
    urls: Vec<String>,
) -> Result<(usize, usize), String> {
    let mut existing = m
        .store
        .url_history_list()
        .await?
        .into_iter()
        .map(|entry| entry.url)
        .collect::<HashSet<_>>();
    let capacity = (Store::URL_HISTORY_MAX as usize).saturating_sub(existing.len());
    let total = urls.len();
    let additions = urls
        .into_iter()
        .filter(|url| existing.insert(url.clone()))
        .take(capacity)
        .collect::<Vec<_>>();
    for url in additions.iter().rev() {
        m.store.url_history_add(url).await?;
    }
    Ok((additions.len(), total - additions.len()))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn workspace_drops_auth_and_paths_and_portable_history_fails_closed() {
        let workspace = Workspace::from_json(
            &json!({"domain_templates":[{"id":"auth","name":"Example","domain_pattern":"example.org",
            "headers":{"Cookie":"secret"},"destination":"/private"}],"category_rules":[
            {"id":"bad","name":"bad","rule_type":"regex","pattern":".*","target_directory":"../outside"}],"saved_views":[
            {"id":"view","name":"View","filter":{"sort":"文件名","local_directory":"/private","headers":{"authorization":"token"}}}]}),
        );
        assert_eq!(workspace.count(), 2);
        let document = workspace.document().unwrap().to_string();
        assert!(!document.contains("/private"));
        assert!(!document.contains("secret"));
        assert!(!document.contains("token"));
        let urls = history_from_backup(
            &json!({"recent_urls":["https://example.org/file","https://example.org/file?token=x",
            "http://127.0.0.1/file","https://api.telegram.org./file","https://files.internal./folder","https://example.org/file"]}),
        );
        assert_eq!(urls, ["https://example.org/file"]);
    }

    #[test]
    fn portable_filter_keeps_calendar_ranges_and_rejects_invalid_dates() {
        let view = |filter| {
            portable_view(&json!({"id":"view", "name":"View", "filter": filter}))
                .map(|view| view.filter)
        };
        let range = json!({"date":"custom", "dateStart":"2028-02-29", "dateEnd":"2028-03-01"});
        assert_eq!(view(range.clone()), Some(range));
        assert_eq!(view(json!({"date":"7d"})), Some(json!({"date":"7d"})));
        assert_eq!(
            view(json!({"date":"custom", "dateEnd":"2026-02-28"})),
            Some(json!({"date":"custom", "dateEnd":"2026-02-28"}))
        );
        assert_eq!(
            view(json!({"date":"custom", "dateStart":"2026-03-01", "dateEnd":"2026-02-28"})),
            None
        );
        assert_eq!(
            view(json!({"date":"custom", "dateStart":"1900-02-29", "dateEnd":"/private"})),
            None
        );
    }
}
