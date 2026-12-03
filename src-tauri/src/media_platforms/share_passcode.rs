//! 网盘分享口令（提取码/密码/访问码/passcode）纯函数提取模块。
//!
//! 支持百度网盘、夸克网盘、蓝奏云、123云盘、PikPak 的常见中英文分享文案与 `?pwd=` 查询参数。
//! 纯文本解析、无网络 I/O、无 panic（AGENTS.md §7）。

use regex::Regex;
use std::sync::OnceLock;
use url::Url;

/// 提取结果包含提取到的首个 URL 与分享口令（如有）。
pub fn extract_url_and_passcode(input: &str) -> (Option<String>, Option<String>) {
    let url = super::extract_url_from_share_text(input);
    let passcode = extract_share_passcode(input);
    (url, passcode)
}

/// 从分享链接或整段中文分享文案中提取网盘提取码/密码/访问码/passcode。
///
/// 优先级：
/// 1. URL 查询参数（`pwd`、`passcode`、`pass_code`、`SharePwd`，以及网盘域名上的 `p`/`code`）
/// 2. 分享文案关键词（`提取码`、`访问码`、`分享密码`、`访问密码`、`提取密码`、`密码`、`passcode`、`pass_code`、`pwd`）
///
/// 显式排除“解压密码”以避免把压缩包密码误识别为网盘分享提取码。
pub fn extract_share_passcode(input: &str) -> Option<String> {
    let trimmed = input.trim();
    if trimmed.is_empty() {
        return None;
    }
    if let Some(url_str) = super::extract_url_from_share_text(trimmed) {
        if let Some(code) = extract_from_url_query(&url_str) {
            return Some(code);
        }
    }
    extract_from_share_text(trimmed)
}

fn is_valid_passcode(raw: &str) -> bool {
    (2..=16).contains(&raw.len()) && raw.bytes().all(|b| b.is_ascii_alphanumeric())
}

fn is_cloud_share_host(host: &str) -> bool {
    matches!(
        super::detect_platform(&format!("https://{host}/s/probe")),
        super::MediaPlatform::BaiduPan
            | super::MediaPlatform::Quark
            | super::MediaPlatform::Lanzou
            | super::MediaPlatform::Pan123
            | super::MediaPlatform::PikPak
    )
}

fn extract_from_url_query(raw_url: &str) -> Option<String> {
    let parsed = Url::parse(raw_url.trim()).ok()?;
    if !matches!(parsed.scheme(), "http" | "https") {
        return None;
    }
    let cloud_host = parsed
        .host_str()
        .is_some_and(|host| is_cloud_share_host(&host.to_ascii_lowercase()));

    for (key, value) in parsed.query_pairs() {
        let lower = key.to_ascii_lowercase();
        let matched = matches!(
            lower.as_str(),
            "pwd" | "passcode" | "pass_code" | "sharepwd" | "share_pwd"
        ) || (cloud_host && matches!(lower.as_str(), "p" | "code"));
        if matched {
            let candidate = value.trim();
            if is_valid_passcode(candidate) {
                return Some(candidate.to_owned());
            }
        }
    }
    None
}

fn passcode_regex() -> &'static Regex {
    static RE: OnceLock<Regex> = OnceLock::new();
    RE.get_or_init(|| {
        Regex::new(
            r#"(?i)(?:提取码|访问码|分享密码|访问密码|提取密码|密码|\bpass_?code\b|\bpwd\b)\s*(?:为|是)?\s*[：:=\s「【(\[（"'`]*([A-Za-z0-9]{2,16})"#,
        )
        .expect("share passcode regex is statically validated")
    })
}

fn is_archive_password_prefix(text: &str, match_start: usize) -> bool {
    let prefix = &text[..match_start];
    let trimmed = prefix.trim_end();
    trimmed.ends_with("解压") || trimmed.ends_with("压缩包")
}

fn extract_from_share_text(text: &str) -> Option<String> {
    for caps in passcode_regex().captures_iter(text) {
        let Some(full) = caps.get(0) else {
            continue;
        };
        if is_archive_password_prefix(text, full.start()) {
            continue;
        }
        let Some(code_match) = caps.get(1) else {
            continue;
        };
        // 确保紧随其后的字符不是 ASCII 字母/数字（避免截断长 token 或 URL 片段）
        let rest = &text[code_match.end()..];
        if rest.bytes().next().is_some_and(|b| b.is_ascii_alphanumeric()) {
            continue;
        }
        let candidate = code_match.as_str();
        if is_valid_passcode(candidate) {
            return Some(candidate.to_owned());
        }
    }
    None
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn extracts_from_url_query_params_across_cloud_drives() {
        assert_eq!(
            extract_share_passcode("https://pan.baidu.com/s/1abcDEF?pwd=ab12"),
            Some("ab12".into())
        );
        assert_eq!(
            extract_share_passcode("https://pan.quark.cn/s/abcdef123456?pwd=Xy9Z"),
            Some("Xy9Z".into())
        );
        assert_eq!(
            extract_share_passcode("https://www.123685.com/s/Abcd-Efgh?SharePwd=9k2M"),
            Some("9k2M".into())
        );
        assert_eq!(
            extract_share_passcode("https://wwx.ilanzou.com/b012345?p=qwer"),
            Some("qwer".into())
        );
        assert_eq!(
            extract_share_passcode("https://mypikpak.com/s/VN123456?passcode=8899"),
            Some("8899".into())
        );
    }

    #[test]
    fn ignores_bilibili_page_param_p() {
        assert_eq!(
            extract_share_passcode("https://www.bilibili.com/video/BV1VeHQ6tEaS/?p=12"),
            None
        );
    }

    #[test]
    fn extracts_from_chinese_and_english_share_copy() {
        assert_eq!(
            extract_share_passcode(
                "链接: https://pan.baidu.com/s/1xyz789 提取码: abcd 复制这段内容后打开百度网盘手机App"
            ),
            Some("abcd".into())
        );
        assert_eq!(
            extract_share_passcode("我用夸克网盘分享了「资料」，链接：https://pan.quark.cn/s/abc123 提取码：Xy12"),
            Some("Xy12".into())
        );
        assert_eq!(
            extract_share_passcode("蓝奏云分享 https://wwx.lanzoux.com/i12345 密码：8899"),
            Some("8899".into())
        );
        assert_eq!(
            extract_share_passcode("123云盘 https://www.123912.com/s/test 访问码: aB34，有效期7天"),
            Some("aB34".into())
        );
        assert_eq!(
            extract_share_passcode("PikPak share https://mypikpak.com/s/VNdemo passcode=Z9x8"),
            Some("Z9x8".into())
        );
        assert_eq!(
            extract_share_passcode("提取码【ab12】复制打开"),
            Some("ab12".into())
        );
        assert_eq!(
            extract_share_passcode("访问码为：q1w2打开网盘"),
            Some("q1w2".into())
        );
    }

    #[test]
    fn skips_archive_password_and_invalid_tokens() {
        assert_eq!(
            extract_share_passcode("链接：https://pan.baidu.com/s/1abc 解压密码：1234"),
            None
        );
        assert_eq!(
            extract_share_passcode("链接：https://pan.baidu.com/s/1abc 解压密码：1234 提取码：ab99"),
            Some("ab99".into())
        );
        assert_eq!(extract_share_passcode("提取码：无"), None);
        assert_eq!(extract_share_passcode("   "), None);
        assert_eq!(
            extract_share_passcode("提取码：thisiswaytoolongtobeavalidpasscode123"),
            None
        );
    }

    #[test]
    fn url_and_passcode_pair_works_together() {
        let (url, code) = extract_url_and_passcode(
            "分享文件 https://www.123592.com/s/Demo-Key 提取码：k9M2 复制后打开",
        );
        assert_eq!(url.as_deref(), Some("https://www.123592.com/s/Demo-Key"));
        assert_eq!(code.as_deref(), Some("k9M2"));
    }
}
