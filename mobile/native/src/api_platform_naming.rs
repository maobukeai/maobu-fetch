use crate::{
    api::{encoded, required},
    manager::{
        apply_filename_cleanup,
        naming_template::{apply_naming_template, find_template_for_platform, NamingVars},
        safe_name, SharedManager,
    },
    media_platforms::{detect_platform, MediaPlatform},
    models::{FilenameCleanupRule, NewTaskRequest, PlatformNamingTemplate},
};
use serde_json::{json, Value};
use std::path::Path;

const PLATFORMS: &[MediaPlatform] = &[
    MediaPlatform::Douyin,
    MediaPlatform::TikTok,
    MediaPlatform::Twitter,
    MediaPlatform::YouTube,
    MediaPlatform::Bilibili,
    MediaPlatform::Weibo,
    MediaPlatform::Xiaohongshu,
    MediaPlatform::Kuaishou,
    MediaPlatform::Xigua,
    MediaPlatform::Telegram,
    MediaPlatform::Unknown,
];

fn platform_key(key: &str) -> Result<MediaPlatform, String> {
    PLATFORMS
        .iter()
        .copied()
        .find(|platform| platform.as_str() == key)
        .ok_or_else(|| "请选择受支持的媒体平台".into())
}

pub(super) async fn dispatch(m: &SharedManager, command: &str, p: &Value) -> Result<Value, String> {
    match command {
        "platform_naming_list" => {
            let platforms: Vec<_> = PLATFORMS
                .iter()
                .map(|item| json!({"id":item.as_str(),"label":item.display_name()}))
                .collect();
            Ok(
                json!({"platforms":platforms,"items":m.store.platform_naming_template_list().await?}),
            )
        }
        "platform_naming_preview" => {
            let template = required(p, "template")?;
            let platform = platform_key(required(p, "platform")?)?;
            validate_template(template)?;
            let sample = NamingVars {
                author: Some("示例作者".into()),
                title: Some("作品标题".into()),
                date: Some("20261130".into()),
                platform: Some(platform.as_str().into()),
                id: Some("1234567890".into()),
                channel: Some("示例频道".into()),
                bvid: Some("BV1xx411c7mD".into()),
            };
            let rules = m.store.filename_cleanup_rule_list().await?;
            encoded(format!(
                "{}.mp4",
                render_stem(template, &sample, "mp4", &rules)
            ))
        }
        "platform_naming_save" => save(m, p).await,
        "platform_naming_delete" => {
            let id = required(p, "id")?;
            if existing(m, id).await?.is_builtin {
                return Err("内置模板可编辑或停用".into());
            }
            m.store.platform_naming_template_delete(id).await?;
            Ok(Value::Null)
        }
        _ => Err("无法识别平台命名操作".into()),
    }
}

async fn existing(m: &SharedManager, id: &str) -> Result<PlatformNamingTemplate, String> {
    m.store
        .platform_naming_template_list()
        .await?
        .into_iter()
        .find(|item| item.id == id)
        .ok_or_else(|| "平台命名模板不存在".into())
}

async fn save(m: &SharedManager, p: &Value) -> Result<Value, String> {
    let platform = platform_key(required(p, "platform")?)?;
    let pattern = required(p, "template")?.trim();
    validate_template(pattern)?;
    let id = p["id"].as_str().unwrap_or_default().trim();
    let enabled = p["enabled"].as_bool().unwrap_or(true);
    if id.is_empty() {
        return encoded(
            m.store
                .platform_naming_template_add(PlatformNamingTemplate {
                    id: uuid::Uuid::new_v4().to_string(),
                    platform: platform.as_str().into(),
                    template: pattern.into(),
                    enabled,
                    is_builtin: false,
                })
                .await?,
        );
    }
    let mut item = existing(m, id).await?;
    if item.is_builtin && item.platform != platform.as_str() {
        return Err("内置模板的平台固定".into());
    }
    item.platform = platform.as_str().into();
    item.template = pattern.into();
    item.enabled = enabled;
    m.store
        .platform_naming_template_update(item.clone())
        .await?;
    encoded(item)
}

fn validate_template(pattern: &str) -> Result<(), String> {
    if pattern.chars().count() > 100 || pattern.chars().any(char::is_control) {
        return Err("模板最多 100 个字符，请使用单行文字".into());
    }
    Ok(())
}

pub(in crate::api) async fn fill_request_name(
    m: &SharedManager,
    request: &mut NewTaskRequest,
    value: &Value,
) -> Result<(), String> {
    let Some(fallback) = request.file_name.as_deref() else {
        return Ok(());
    };
    let Some(vars) = media_vars(value) else {
        return Ok(());
    };
    let templates = m.store.platform_naming_template_list().await?;
    let rules = m.store.filename_cleanup_rule_list().await?;
    if let Some(name) = resolved_name(fallback, &vars, &templates, &rules) {
        request.file_name = Some(name);
    }
    Ok(())
}

fn media_vars(value: &Value) -> Option<NamingVars> {
    let page = url::Url::parse(value["page"].as_str()?.trim()).ok()?;
    let platform = detect_platform(page.as_str());
    if !PLATFORMS.contains(&platform) || !matches!(page.scheme(), "http" | "https" | "tg") {
        return None;
    }
    let field = |key: &str| {
        value[key]
            .as_str()
            .map(str::trim)
            .filter(|s| !s.is_empty() && *s != "NA")
            .map(|s| s.chars().take(240).collect::<String>())
    };
    let page_id = known_page_id(&page, platform);
    Some(NamingVars {
        author: field("author").or_else(|| field("channel")),
        title: field("title"),
        date: field("date"),
        platform: Some(platform.as_str().into()),
        id: field("id").or_else(|| page_id.clone()),
        channel: field("channel"),
        bvid: field("bvid").or_else(|| {
            page_id.filter(|id| platform == MediaPlatform::Bilibili && id.starts_with("BV"))
        }),
    })
}

fn known_page_id(page: &url::Url, platform: MediaPlatform) -> Option<String> {
    let segments: Vec<_> = page
        .path_segments()?
        .filter(|part| !part.is_empty())
        .collect();
    let id = match platform {
        MediaPlatform::Douyin
        | MediaPlatform::TikTok
        | MediaPlatform::Twitter
        | MediaPlatform::Bilibili => segments.windows(2).find_map(|pair| {
            matches!(pair[0], "video" | "note" | "slides" | "photo" | "status" | "spaces").then_some(pair[1])
        })?,
        MediaPlatform::YouTube if page.host_str() == Some("youtu.be") => *segments.last()?,
        MediaPlatform::YouTube => {
            if let Some(v) = page.query_pairs().find_map(|(key, value)| {
                (key == "v" && valid_id(&value)).then(|| value.into_owned())
            }) {
                return Some(v);
            }
            segments.windows(2).find_map(|pair| {
                matches!(pair[0], "shorts" | "live" | "embed").then_some(pair[1])
            })?
        }
        MediaPlatform::Kuaishou => segments
            .windows(2)
            .find_map(|pair| matches!(pair[0], "short-video" | "photo" | "f").then_some(pair[1]))
            .or_else(|| segments.last().copied())?,
        MediaPlatform::Telegram
        | MediaPlatform::Xiaohongshu
        | MediaPlatform::Xigua
        | MediaPlatform::Weibo => *segments.last()?,
        _ => return None,
    };
    valid_id(id).then(|| id.to_owned())
}

fn valid_id(value: &str) -> bool {
    !value.is_empty()
        && value.len() <= 64
        && value
            .bytes()
            .all(|c| c.is_ascii_alphanumeric() || matches!(c, b'-' | b'_'))
}

fn resolved_name(
    fallback: &str,
    vars: &NamingVars,
    templates: &[PlatformNamingTemplate],
    rules: &[FilenameCleanupRule],
) -> Option<String> {
    let platform = vars.platform.as_deref()?;
    let template = templates
        .iter()
        .find(|row| !row.is_builtin && row.enabled && row.platform == platform)
        .or_else(|| find_template_for_platform(templates, platform))?;
    let extension = Path::new(fallback).extension()?.to_str()?;
    if extension.is_empty()
        || extension.len() > 10
        || !extension.bytes().all(|c| c.is_ascii_alphanumeric())
    {
        return None;
    }
    let stem = render_stem(&template.template, vars, extension, rules);
    Some(format!("{stem}.{extension}"))
}

fn render_stem(
    pattern: &str,
    vars: &NamingVars,
    extension: &str,
    rules: &[FilenameCleanupRule],
) -> String {
    let rendered = apply_naming_template(pattern.trim(), vars);
    let stem = safe_name(&apply_filename_cleanup(&rendered, rules));
    // Android ext4/f2fs 单路径分量上限 255 字节；限制最终文件名 <= 180 UTF-8 字节，
    // 为重名编号 " (99)"、MediaStore `.pending-<ts>-` 与 SAF 导出预留充足安全余量。
    let budget = 180usize.saturating_sub(extension.len() + 1);
    let end = stem
        .char_indices()
        .map(|(offset, _)| offset)
        .chain(std::iter::once(stem.len()))
        .take_while(|offset| *offset <= budget)
        .last()
        .unwrap_or(0);
    safe_name(&stem[..end])
}
