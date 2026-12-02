//! 能力说明与验证证据分开存储。未验证不能因内置默认值变为 Verified。
use super::Store;
use crate::models::{
    CloudRefreshMeta, MediaSelection, PlatformCompatibility,
    PlatformVerificationEvidence, SupportLevel,
};
use rusqlite::{params, Connection, OptionalExtension, Row};
use std::time::{SystemTime, UNIX_EPOCH};

mod builtins;
mod detect;
mod evidence;
#[cfg(test)]
mod tests;

pub(crate) use detect::{
    canonical_platform_key, detect_platform_key, detect_platform_key_for_task,
};
use detect::{detect_platform_from_extractor, sample_probe_url};

pub(super) fn migrate_and_seed(connection: &Connection) -> Result<(), String> {
    let exists = connection
        .prepare("PRAGMA table_info(platform_compatibility)")
        .map_err(|e| e.to_string())?
        .query_map([], |row| row.get::<_, String>(1))
        .map_err(|e| e.to_string())?
        .collect::<Result<Vec<_>, _>>()
        .map_err(|e| e.to_string())?
        .iter()
        .any(|name| name == "verification_json");
    if !exists {
        connection
            .execute(
                "ALTER TABLE platform_compatibility ADD COLUMN verification_json TEXT",
                [],
            )
            .map_err(|e| format!("升级兼容性验证记录失败：{e}"))?;
    }
    builtins::seed(connection)
}

fn today_utc_date() -> String {
    let secs = SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map(|d| d.as_secs())
        .unwrap_or(0);
    let formatted = crate::format_unix_seconds(secs);
    formatted.get(..10).unwrap_or("1970-01-01").to_owned()
}

fn persist_verification(
    connection: &Connection,
    platform: &str,
    scope: &str,
    result: &str,
    app_version: &str,
    tool_version: &str,
    sample: &str,
) -> Result<PlatformCompatibility, String> {
    if !matches!(scope, "metadata" | "download" | "merge" | "login" | "playback") {
        return Err("不支持的验证层级".into());
    }
    if !matches!(result, "passed" | "failed") {
        return Err("不支持的验证结果".into());
    }
    if app_version.trim().is_empty() || tool_version.trim().is_empty() || sample.trim().is_empty() {
        return Err("验证记录缺少必要字段".into());
    }
    let existing = query_one(connection, platform)?
        .ok_or_else(|| format!("未找到平台兼容性记录：{platform}"))?;
    let next_level = if scope == "download" && result == "passed" {
        "verified"
    } else if existing.level == SupportLevel::Verified && evidence::verified_download(&existing) {
        "verified"
    } else if existing.level == SupportLevel::Unsupported {
        "unsupported"
    } else {
        "experimental"
    };
    let evidence_record = PlatformVerificationEvidence {
        app_version: app_version.trim().to_owned(),
        tool_version: tool_version.trim().to_owned(),
        sample: sample.trim().to_owned(),
        scope: scope.to_owned(),
        result: result.to_owned(),
    };
    let date = today_utc_date();
    let encoded = serde_json::to_string(&evidence_record)
        .map_err(|e| format!("序列化验证记录失败：{e}"))?;
    connection
        .execute(
            "UPDATE platform_compatibility SET level=?2, last_tested_at=?3, verification_json=?4 WHERE platform=?1",
            params![platform, next_level, date, encoded],
        )
        .map_err(|e| format!("保存平台验证记录失败：{e}"))?;
    query_one(connection, platform)?
        .ok_or_else(|| format!("读取更新后的平台兼容性记录失败：{platform}"))
}

fn find_completed_platforms(connection: &Connection) -> Vec<&'static str> {
    let Ok(mut stmt) = connection.prepare(
        "SELECT url, final_url, source, media_json, cloud_refresh_json \
         FROM tasks WHERE status='completed' AND downloaded_bytes > 0",
    ) else {
        return Vec::new();
    };
    let Ok(rows) = stmt.query_map([], |row| {
        Ok((
            row.get::<_, String>(0).unwrap_or_default(),
            row.get::<_, Option<String>>(1).unwrap_or(None),
            row.get::<_, String>(2).unwrap_or_default(),
            row.get::<_, String>(3).unwrap_or_default(),
            row.get::<_, Option<String>>(4).unwrap_or(None),
        ))
    }) else {
        return Vec::new();
    };
    let mut found = Vec::new();
    for item in rows.flatten() {
        let (url, final_url, source, media_json, cloud_json) = item;
        let cloud_key = cloud_json
            .as_deref()
            .and_then(|s| serde_json::from_str::<CloudRefreshMeta>(s).ok())
            .and_then(|c| canonical_platform_key(&c.platform));
        let media = serde_json::from_str::<MediaSelection>(&media_json).ok();
        let media_key = media.as_ref().and_then(|m| {
            m.url.as_deref().and_then(detect_platform_key)
                .or_else(|| m.extractor.as_deref().and_then(detect_platform_from_extractor))
        });
        let key = cloud_key
            .or(media_key)
            .or_else(|| (source == "telegram-authorized" || source.starts_with("telegram")).then_some("telegram"))
            .or_else(|| detect_platform_key(&url))
            .or_else(|| final_url.as_deref().and_then(detect_platform_key));
        if let Some(p) = key {
            if !found.contains(&p) {
                found.push(p);
            }
        }
    }
    found
}

fn backfill_from_completed_tasks(connection: &Connection) {
    for platform in find_completed_platforms(connection) {
        let Ok(Some(existing)) = query_one(connection, platform) else { continue; };
        if existing.level == SupportLevel::Unsupported || evidence::verified_download(&existing) {
            continue;
        }
        let _ = persist_verification(
            connection,
            platform,
            "download",
            "passed",
            env!("CARGO_PKG_VERSION"),
            "builtin",
            "本地已完成下载任务记录",
        );
    }
}

fn query_one(connection: &Connection, platform: &str) -> Result<Option<PlatformCompatibility>, String> {
    connection
        .query_row(
            "SELECT platform,level,notes,known_issues_json,last_tested_at,verification_json \
             FROM platform_compatibility WHERE platform=?1",
            [platform],
            from_row,
        )
        .optional()
        .map_err(|e| format!("读取兼容性记录失败：{e}"))
}

impl Store {
    pub async fn platform_compatibility_list(&self) -> Result<Vec<PlatformCompatibility>, String> {
        let connection = self.connection.lock().await;
        backfill_from_completed_tasks(&connection);
        let mut statement = connection
            .prepare(
                "SELECT platform,level,notes,known_issues_json,last_tested_at,verification_json \
                 FROM platform_compatibility ORDER BY platform ASC",
            )
            .map_err(|e| format!("读取兼容性说明失败：{e}"))?;
        let rows = statement
            .query_map([], from_row)
            .map_err(|e| e.to_string())?;
        rows.collect::<Result<Vec<_>, _>>()
            .map_err(|e| format!("读取兼容性记录失败：{e}"))
    }

    pub async fn platform_compatibility_get(
        &self,
        platform: &str,
    ) -> Result<Option<PlatformCompatibility>, String> {
        let connection = self.connection.lock().await;
        query_one(&connection, platform)
    }

    pub async fn record_platform_verification(
        &self,
        platform: &str,
        scope: &str,
        result: &str,
        app_version: &str,
        tool_version: &str,
        sample: &str,
    ) -> Result<PlatformCompatibility, String> {
        let key = canonical_platform_key(platform).unwrap_or(platform.trim());
        let connection = self.connection.lock().await;
        persist_verification(&connection, key, scope, result, app_version, tool_version, sample)
    }

    pub async fn record_platform_verification_if_needed(
        &self,
        platform: &str,
        scope: &str,
        result: &str,
        app_version: &str,
        tool_version: &str,
        sample: &str,
    ) -> Result<Option<PlatformCompatibility>, String> {
        let key = canonical_platform_key(platform).unwrap_or(platform.trim());
        let connection = self.connection.lock().await;
        let Some(existing) = query_one(&connection, key)? else {
            return Ok(None);
        };
        if existing.level == SupportLevel::Unsupported {
            return Ok(None);
        }
        if scope == "download" && result == "passed" && evidence::verified_download(&existing) {
            return Ok(None);
        }
        persist_verification(&connection, key, scope, result, app_version, tool_version, sample).map(Some)
    }

    pub async fn verify_platform_on_demand(
        &self,
        platform: &str,
    ) -> Result<PlatformCompatibility, String> {
        let key = canonical_platform_key(platform).ok_or_else(|| format!("不支持的平台标识：{platform}"))?;
        let connection = self.connection.lock().await;
        let existing = query_one(&connection, key)?
            .ok_or_else(|| format!("未找到平台兼容性记录：{key}"))?;
        if existing.level == SupportLevel::Unsupported {
            return Ok(existing);
        }
        if find_completed_platforms(&connection).contains(&key) {
            return persist_verification(
                &connection,
                key,
                "download",
                "passed",
                env!("CARGO_PKG_VERSION"),
                "builtin",
                "本地真实下载任务校验通过",
            );
        }
        if evidence::verified_download(&existing) {
            return Ok(existing);
        }
        let sample_url = sample_probe_url(key);
        if detect_platform_key(sample_url) != Some(key) {
            return persist_verification(
                &connection,
                key,
                "metadata",
                "failed",
                env!("CARGO_PKG_VERSION"),
                "builtin",
                "本地识别器链路异常",
            );
        }
        persist_verification(
            &connection,
            key,
            "metadata",
            "passed",
            env!("CARGO_PKG_VERSION"),
            "builtin",
            "本地解析链路与协议识别自检通过",
        )
    }
}

fn from_row(row: &Row<'_>) -> rusqlite::Result<PlatformCompatibility> {
    let declared: String = row.get("level")?;
    let raw_issues: String = row.get("known_issues_json")?;
    let raw_evidence: Option<String> = row.get("verification_json")?;
    let verification: Option<PlatformVerificationEvidence> = raw_evidence
        .as_deref()
        .and_then(|json| serde_json::from_str(json).ok());
    let mut result = PlatformCompatibility {
        platform: row.get("platform")?,
        level: match declared.as_str() {
            "verified" => SupportLevel::Verified,
            "unsupported" => SupportLevel::Unsupported,
            _ => SupportLevel::Experimental,
        },
        notes: row.get("notes")?,
        known_issues: serde_json::from_str(&raw_issues).unwrap_or_default(),
        last_tested_at: row.get("last_tested_at")?,
        verification,
    };
    if result.level == SupportLevel::Verified && !evidence::verified_download(&result) {
        // 不重写用户声明；API/徽章只给证据实际支持的等级。
        result.level = SupportLevel::Experimental;
    }
    Ok(result)
}
