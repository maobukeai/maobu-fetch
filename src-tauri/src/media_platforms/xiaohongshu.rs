//! 小红书分享页的第一方状态和媒体资源。
use crate::manager::diagnose::MediaPlatformError;
use regex::Regex;
use serde_json::Value;
use std::sync::OnceLock;
use url::Url;

mod formats;
mod rednote;
mod share;
#[cfg(test)]
mod share_tests;
#[cfg(test)]
mod tests;

pub(crate) use formats::{convert_xiaohongshu_note_to_yt_dlp_json, xhs_media_address, xhs_media_referer};
pub(crate) use rednote::{read_rednote_capture, rednote_start};
#[cfg(target_os = "windows")]
pub(crate) use rednote::probe_rednote_guest;
pub(crate) use share::{inspect_xhs_share, rednote_host, xhs_page_origin, XHS_ACCESS, XHS_ORIGIN};

pub const XHS_DESKTOP_UA: &str =
    "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/128.0.0.0 Safari/537.36";

pub fn extract_xiaohongshu_note_id(input: &str) -> Option<String> {
    let url = Url::parse(input).ok();
    let path = match url.as_ref() {
        Some(url) if share::official(url) => share::page_path(url),
        Some(_) => return None,
        None if input.starts_with('/') => input.split(['?', '#']).next()?,
        None => return None,
    };
    let parts = path.trim_matches('/').split('/').collect::<Vec<_>>();
    let id = match &parts[..] {
        ["explore", id] | ["discovery", "item", id] | ["user", "profile", _, id] => *id,
        _ => return None,
    };
    (!id.is_empty()
        && id.len() <= 96
        && id
            .bytes()
            .all(|b| b.is_ascii_alphanumeric() || b == b'-' || b == b'_'))
    .then(|| id.to_owned())
}

/// 官网使用的两个非 JSON 字面量只在字符串外替换，字符串内的文本和转义原样保留。
fn state_object(html: &str) -> Result<Value, String> {
    let raw = html
        .split("window.__INITIAL_STATE__")
        .skip(1)
        .find_map(|tail| tail.trim_start().strip_prefix('='))
        .and_then(|tail| tail.split_once("</script>"))
        .map(|(state, _)| state.trim_start())
        .ok_or("小红书页面没有提供可读取的笔记数据")?;
    let first_value = |text: &str| {
        serde_json::Deserializer::from_str(text)
            .into_iter::<Value>()
            .next()
            .transpose()
    };
    if let Ok(Some(value)) = first_value(raw) {
        return Ok(value);
    }
    static JS_VALUES: OnceLock<Regex> = OnceLock::new();
    let tokens = JS_VALUES.get_or_init(|| {
        Regex::new(r#""(?:\\.|[^"\\])*"|\bundefined\b|\bnew\s+Set\s*\(\s*\[\s*\]\s*\)"#)
            .expect("valid static regex")
    });
    let json = tokens.replace_all(raw, |m: &regex::Captures<'_>| {
        match &m[0] {
            "undefined" => "null".to_owned(),
            value if value.starts_with("new") => "[]".to_owned(),
            value => value.to_owned(),
        }
    });
    first_value(&json)
        .map_err(|_| "小红书返回的笔记数据格式无法读取")?
        .ok_or_else(|| "小红书笔记数据为空".into())
}

fn document_id(note: &Value) -> Option<&str> {
    note["noteId"]
        .as_str()
        .or_else(|| note["id"].as_str())
        .filter(|id| !id.is_empty())
}

pub fn parse_xiaohongshu_html(html: &str, note_id: &str) -> Result<Value, String> {
    let state = state_object(html)?;
    if let Some(entry) = state
        .pointer("/note/noteDetailMap")
        .and_then(|map| map.get(note_id))
    {
        let item = entry.get("note").unwrap_or(entry);
        if item.is_object()
            && item["type"].is_string()
            && document_id(item).is_none_or(|id| id == note_id)
        {
            return Ok(item.clone());
        }
    }
    [
        "/noteData/data/noteData",
        "/noteData/data/note",
        "/note/firstNote/note",
        "/noteData",
    ]
    .iter()
    .filter_map(|path| state.pointer(path))
    .find(|item| document_id(item) == Some(note_id))
    .cloned()
    .ok_or_else(|| "小红书页面没有提供所选笔记的内容".into())
}

pub fn classify_xiaohongshu_error(lower: &str) -> MediaPlatformError {
    if [
        "login",
        "登录",
        "401",
        "403",
        "sign in",
        "验证码",
        "captcha",
    ]
    .iter()
    .any(|v| lower.contains(v))
    {
        return MediaPlatformError::LoginExpired;
    }
    if ["not found", "404", "不存在", "已删除", "300031"]
        .iter()
        .any(|v| lower.contains(v))
    {
        return MediaPlatformError::LinkExpired;
    }
    MediaPlatformError::Unknown
}
