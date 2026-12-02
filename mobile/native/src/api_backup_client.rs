use serde::Serialize;
use serde_json::Value;
use std::collections::HashSet;

#[derive(Default, Serialize)]
pub(super) struct ClientWorkspace {
    pub mobile_prefs: Option<MobilePrefs>,
    pub speed_presets_kbps: Vec<u64>,
    pub manual_templates: Vec<ManualTemplate>,
}

#[derive(Serialize)]
pub(super) struct MobilePrefs {
    #[serde(skip_serializing_if = "Option::is_none")]
    theme_mode: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    media_quality_max: Option<u64>,
    #[serde(skip_serializing_if = "Option::is_none")]
    clipboard_enabled: Option<bool>,
    #[serde(skip_serializing_if = "Option::is_none")]
    default_completion_action: Option<String>,
}

#[derive(Serialize)]
pub(super) struct ManualTemplate {
    id: String,
    name: String,
    connections: u64,
    speed_limit_kbps: u64,
    collision_policy: String,
    #[serde(skip_serializing_if = "Option::is_none")]
    scheduled_at: Option<String>,
}

impl ClientWorkspace {
    pub fn from_json(value: &Value) -> Self {
        let prefs = &value["mobile_prefs"];
        let theme_mode = prefs["theme_mode"]
            .as_str()
            .filter(|value| matches!(*value, "system" | "light" | "dark"))
            .map(str::to_owned);
        let media_quality_max = prefs["media_quality_max"]
            .as_u64()
            .filter(|value| matches!(value, 0 | 360 | 480 | 720 | 1080 | 1440 | 2160));
        let clipboard_enabled = prefs["clipboard_enabled"].as_bool();
        let default_completion_action = prefs["default_completion_action"]
            .as_str()
            .filter(|value| matches!(*value, "none" | "open" | "export"))
            .map(str::to_owned);
        let mobile_prefs = (theme_mode.is_some()
            || media_quality_max.is_some()
            || clipboard_enabled.is_some()
            || default_completion_action.is_some())
        .then_some(MobilePrefs {
            theme_mode,
            media_quality_max,
            clipboard_enabled,
            default_completion_action,
        });
        Self {
            mobile_prefs,
            speed_presets_kbps: unique(value, "speed_presets_kbps", 6, |item| {
                let speed = item
                    .as_u64()
                    .filter(|value| (1..=1048576).contains(value))?;
                Some((speed, speed))
            }),
            manual_templates: unique(value, "manual_templates", 100, |item| {
                let template = manual_template(item)?;
                Some((template.id.clone(), template))
            }),
        }
    }

    pub fn count(&self) -> usize {
        self.manual_templates.len() + self.speed_presets_kbps.len()
    }
}

fn manual_template(value: &Value) -> Option<ManualTemplate> {
    let id = safe_id(value["id"].as_str()?)?;
    if id.starts_with("builtin-") || value["is_builtin"].as_bool() == Some(true) {
        return None;
    }
    let name = safe_name(value["name"].as_str()?, 48)?;
    let connections = value["connections"]
        .as_u64()
        .filter(|value| matches!(value, 1 | 2 | 4 | 8 | 16 | 32))?;
    let speed_limit_kbps = value["speed_limit_kbps"].as_u64().unwrap_or(0);
    if speed_limit_kbps > 1048576 {
        return None;
    }
    let collision_policy = value["collision_policy"].as_str().unwrap_or("rename");
    if !matches!(collision_policy, "rename" | "overwrite" | "skip") {
        return None;
    }
    Some(ManualTemplate {
        id,
        name,
        connections,
        speed_limit_kbps,
        collision_policy: collision_policy.into(),
        scheduled_at: value["scheduled_at"]
            .as_str()
            .filter(|time| valid_clock_time(time))
            .map(str::to_owned),
    })
}

fn valid_clock_time(time: &str) -> bool {
    match time.as_bytes() {
        [hour_tens, hour_ones, b':', b'0'..=b'5', b'0'..=b'9'] => {
            matches!(
                (*hour_tens, *hour_ones),
                (b'0'..=b'1', b'0'..=b'9') | (b'2', b'0'..=b'3')
            )
        }
        _ => false,
    }
}

pub(super) fn safe_id(raw: &str) -> Option<String> {
    let value = raw.trim();
    (!value.is_empty()
        && value.len() <= 96
        && value
            .bytes()
            .all(|byte| byte.is_ascii_alphanumeric() || matches!(byte, b'-' | b'_' | b'.')))
    .then(|| value.to_owned())
}

pub(super) fn safe_name(raw: &str, max: usize) -> Option<String> {
    let value = raw.trim();
    (!value.is_empty() && value.chars().count() <= max && !value.chars().any(char::is_control))
        .then(|| value.to_owned())
}

pub(super) fn unique<T, K: Eq + std::hash::Hash>(
    value: &Value,
    key: &str,
    max: usize,
    parse: impl Fn(&Value) -> Option<(K, T)>,
) -> Vec<T> {
    let mut seen = HashSet::new();
    value[key]
        .as_array()
        .into_iter()
        .flatten()
        .take(max * 2)
        .filter_map(parse)
        .filter_map(|(key, value)| seen.insert(key).then_some(value))
        .take(max)
        .collect()
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;

    #[test]
    fn client_state_exports_only_portable_fields() {
        let client = ClientWorkspace::from_json(
            &json!({"mobile_prefs": {"theme_mode":"dark", "media_quality_max": 1080,
              "default_completion_action":"export", "proxy_password":"secret"},"speed_presets_kbps":[64,64,0,1024],"manual_templates":[
                {"id":"safe", "name":"Mobile", "connections":8, "scheduled_at":"23:59", "save_dir_uri":"content://device/local", "headers":{"Cookie":"secret"}},
                {"id":"legacy", "name":"Legacy", "connections":4, "scheduled_at":"24:60"},
                {"id":"builtin-saver", "name":"Built in", "connections":4}]}),
        );
        let portable = serde_json::to_value(client).unwrap();
        assert_eq!(portable["speed_presets_kbps"], json!([64, 1024]));
        assert_eq!(
            portable["mobile_prefs"],
            json!({"theme_mode":"dark", "media_quality_max":1080,"default_completion_action":"export"})
        );
        assert_eq!(portable["manual_templates"].as_array().unwrap().len(), 2);
        assert_eq!(portable["manual_templates"][0]["scheduled_at"], "23:59");
        assert!(portable["manual_templates"][1]
            .get("scheduled_at")
            .is_none());
        assert!(!portable.to_string().contains("secret"));
        assert!(!portable.to_string().contains("content://"));
    }

    #[test]
    fn desktop_completion_actions_are_never_restored_as_android_preferences() {
        let client = ClientWorkspace::from_json(
            &json!({"mobile_prefs": {"default_completion_action":"shutdown"}}),
        );
        assert!(client.mobile_prefs.is_none());
        let client = ClientWorkspace::from_json(&json!({"mobile_prefs": {"theme_mode":"system"}}));
        assert_eq!(
            serde_json::to_value(client).unwrap()["mobile_prefs"],
            json!({"theme_mode":"system"})
        );
    }
}
