//! 123云盘 (123pan) 公开分享解析与直链获取模块。
//!
//! 识别个人分享域和企业分享子域，按分享权限读取公开目录和原文件。

use std::collections::HashMap;
#[path = "pan123/attachment.rs"]
mod attachment;
#[path = "pan123/listing.rs"]
mod listing;

pub const PAN123_USER_AGENT: &str =
    "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/120.0.0.0 Safari/537.36";

pub const PAN123_API_BASE: &str = "https://www.123684.com/api";

#[path = "pan123/models.rs"]
mod models;
pub use models::*;

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct ParsedPan123Url {
    pub host: String,
    pub share_key: String,
    pub pass_code: Option<String>,
}

pub fn parse_pan123_url(raw: &str) -> Option<ParsedPan123Url> {
    let cleaned = raw
        .trim()
        .trim_end_matches(['，', '。', '；', '、', '！', '？', '）', ')', '】', '》', '”', '’']);
    let parsed = url::Url::parse(cleaned).ok()?;
    let host = parsed.host_str()?.to_ascii_lowercase();
    if !matches!(parsed.scheme(), "https" | "http")
        || !parsed.username().is_empty()
        || parsed.password().is_some()
        || parsed.port().is_some()
        || !is_pan123_host(&host)
    {
        return None;
    }

    let path_segments: Vec<&str> = parsed.path_segments()?.filter(|s| !s.is_empty()).collect();
    let last_seg = path_segments.last()?;
    let share_key = last_seg.trim_end_matches(".html").to_string();
    if share_key.is_empty()
        || !share_key
            .bytes()
            .all(|byte| byte.is_ascii_alphanumeric() || matches!(byte, b'-' | b'_'))
    {
        return None;
    }

    let mut pass_code = None;
    for (k, v) in parsed.query_pairs() {
        let lower = k.to_ascii_lowercase();
        if matches!(lower.as_str(), "pwd" | "p" | "passcode" | "pass_code" | "sharepwd" | "code") {
            let trimmed = v.trim();
            if !trimmed.is_empty() {
                pass_code = Some(trimmed.to_string());
                break;
            }
        }
    }

    Some(ParsedPan123Url {
        host,
        share_key,
        pass_code,
    })
}

pub const PAN123_DOMAINS: &[&str] = &[
    "123pan.com",
    "123pan.cn",
    "123684.com",
    "123685.com",
    "123865.com",
    "123912.com",
    "123952.com",
    "123592.com",
];

pub fn is_pan123_host(host: &str) -> bool {
    let host = host.to_ascii_lowercase();
    PAN123_DOMAINS.iter().any(|domain| {
        host == *domain
            || host
                .strip_suffix(domain)
                .is_some_and(|prefix| prefix.ends_with('.'))
    })
}

pub(super) fn apply_credential(
    mut req: crate::cloud_request::CloudRequest,
    token_or_cookie: Option<&str>,
    api_url: &str,
) -> crate::cloud_request::CloudRequest {
    let Some(cred) = token_or_cookie else {
        return req;
    };
    let cred_trim = cred.trim();
    if cred_trim.is_empty() {
        return req;
    }
    if crate::media_cookies::is_netscape_format(cred_trim)
        || (cred_trim.contains('=') && !cred_trim.starts_with("Bearer"))
    {
        req = req.header("Cookie", cred_trim);
        let scoped = crate::media_cookies::header_for_url(cred_trim, PAN123_API_BASE, api_url);
        if let Some(tok) = scoped.split(';').find_map(|p| {
            let (name, value) = p.trim().split_once('=')?;
            if !name.eq_ignore_ascii_case("token") && !name.eq_ignore_ascii_case("authorization") {
                return None;
            }
            let token = value
                .trim()
                .strip_prefix("Bearer ")
                .unwrap_or(value.trim());
            (!token.is_empty()).then_some(token)
        }) {
            req = req.header("Authorization", format!("Bearer {tok}"));
        }
    } else {
        let tok = cred_trim.trim_start_matches("Bearer ").trim();
        if !tok.is_empty() {
            req = req.header("Authorization", format!("Bearer {tok}"));
        }
    }
    req
}

pub async fn inspect_pan123_share(
    share_url: &str,
    pass_code: Option<&str>,
) -> Result<Pan123ShareInfo, String> {
    inspect_pan123_share_with_cancel(
        share_url,
        pass_code,
        &tokio_util::sync::CancellationToken::new(),
    )
    .await
}
pub async fn inspect_pan123_share_with_cancel(
    share_url: &str,
    pass_code: Option<&str>,
    cancel: &tokio_util::sync::CancellationToken,
) -> Result<Pan123ShareInfo, String> {
    let network =
        crate::cloud_request::CloudRequestContext::defaults(PAN123_USER_AGENT, 15, cancel.clone())?;
    inspect_pan123_share_with_context(share_url, pass_code, &network).await
}
pub async fn inspect_pan123_share_with_context(
    share_url: &str,
    pass_code: Option<&str>,
    network: &crate::cloud_request::CloudRequestContext,
) -> Result<Pan123ShareInfo, String> {
    inspect_pan123_share_with_session(share_url, pass_code, None, network).await
}
pub async fn inspect_pan123_share_with_session(
    share_url: &str,
    pass_code: Option<&str>,
    cookie: Option<&str>,
    network: &crate::cloud_request::CloudRequestContext,
) -> Result<Pan123ShareInfo, String> {
    let network = network
        .with_user_agent(PAN123_USER_AGENT)
        .with_cookie_source(PAN123_API_BASE);
    network
        .run(
            "123云盘",
            inspect_pan123_share_impl(share_url, pass_code, cookie, &network),
        )
        .await
}
async fn inspect_pan123_share_impl(
    share_url: &str,
    pass_code: Option<&str>,
    cookie: Option<&str>,
    network: &crate::cloud_request::CloudRequestContext,
) -> Result<Pan123ShareInfo, String> {
    let parsed =
        parse_pan123_url(share_url).ok_or_else(|| "无法识别的 123云盘分享链接".to_string())?;
    let effective_pwd = pass_code
        .filter(|value| !value.trim().is_empty())
        .map(|s| s.to_string())
        .or(parsed.pass_code.clone());
    let mut referer = url::Url::parse(share_url).map_err(|_| "无法识别的 123云盘分享链接")?;
    referer.set_query(None);
    referer.set_fragment(None);

    let mut source = listing::Pan123Source {
        context: crate::cloud_pagination::Context::new(
            network.client(),
            PAN123_API_BASE,
            network.cancel().clone(),
            "123云盘",
        )
        .with_user_agent(network.user_agent())
        .with_network(network.clone()),
        share_key: &parsed.share_key,
        password: effective_pwd.as_deref().unwrap_or(""),
        referer: referer.as_str(),
        cookie,
    };
    let entries = match crate::cloud_pagination::collect(&mut source, "0").await {
        Ok(entries) => entries,
        Err(error) if error == "NEED_PASS_CODE" => {
            return Ok(Pan123ShareInfo {
                share_key: parsed.share_key.clone(),
                share_url: share_url.into(),
                title: "123云盘加密分享".into(),
                is_folder: false,
                requires_password: true,
                files: Vec::new(),
            })
        }
        Err(error) => return Err(error),
    };
    let is_folder = entries.iter().any(|entry| entry.folder)
        || entries.iter().filter(|entry| !entry.folder).count() > 1;
    let title = entries
        .iter()
        .find(|entry| entry.folder)
        .map(|entry| entry.name.clone())
        .unwrap_or_else(|| "123云盘分享".into());
    let mut files = Vec::new();
    for entry in entries.into_iter().filter(|entry| !entry.folder) {
        let id = entry
            .id
            .parse::<i64>()
            .map_err(|_| "123云盘文件列表未完整：文件标识无效")?;
        files.push(Pan123FileItem {
            id,
            name: entry.name,
            size: entry.size,
            size_formatted: format_bytes(entry.size),
            etag: entry
                .raw
                .get("Etag")
                .and_then(|v| v.as_str())
                .unwrap_or_default()
                .into(),
            s3_key_flag: entry
                .raw
                .get("S3KeyFlag")
                .and_then(|v| v.as_str())
                .unwrap_or_default()
                .into(),
            kind: "file".into(),
        });
    }
    Ok(Pan123ShareInfo {
        share_key: parsed.share_key,
        share_url: share_url.into(),
        title,
        is_folder,
        requires_password: false,
        files,
    })
}

pub async fn resolve_pan123_file(
    share_key: &str,
    file_id: i64,
    s3_key_flag: &str,
    size: u64,
    etag: &str,
    pass_code: Option<&str>,
    token_or_cookie: Option<&str>,
) -> Result<Pan123DirectUrlResult, String> {
    let network = crate::cloud_request::CloudRequestContext::defaults(
        PAN123_USER_AGENT,
        15,
        tokio_util::sync::CancellationToken::new(),
    )?;
    resolve_pan123_file_with_context(
        share_key,
        file_id,
        s3_key_flag,
        size,
        etag,
        pass_code,
        token_or_cookie,
        &network,
    )
    .await
}
pub async fn resolve_pan123_file_with_context(
    share_key: &str,
    file_id: i64,
    s3_key_flag: &str,
    size: u64,
    etag: &str,
    pass_code: Option<&str>,
    token_or_cookie: Option<&str>,
    network: &crate::cloud_request::CloudRequestContext,
) -> Result<Pan123DirectUrlResult, String> {
    let network = network
        .with_user_agent(PAN123_USER_AGENT)
        .with_cookie_source(PAN123_API_BASE);
    network
        .run(
            "123云盘",
            resolve_pan123_file_impl(
                share_key,
                file_id,
                s3_key_flag,
                size,
                etag,
                pass_code,
                token_or_cookie,
                &network,
            ),
        )
        .await
}
async fn resolve_pan123_file_impl(
    share_key: &str,
    file_id: i64,
    s3_key_flag: &str,
    size: u64,
    etag: &str,
    pass_code: Option<&str>,
    token_or_cookie: Option<&str>,
    network: &crate::cloud_request::CloudRequestContext,
) -> Result<Pan123DirectUrlResult, String> {
    let client = network.without_redirects();

    let api_url = format!("{}/share/download/info", PAN123_API_BASE);

    let body = serde_json::json!({
        "ShareKey": share_key,
        "FileID": file_id,
        "S3keyFlag": s3_key_flag,
        "Size": size,
        "Etag": etag,
        "SharePwd": pass_code.unwrap_or("")
    });

    let req = client
        .post(&api_url)
        .header("Referer", format!("https://www.123pan.com/s/{}", share_key))
        .header("Platform", "web")
        .header("App-Version", "3")
        .json(&body);
    let req = apply_credential(req, token_or_cookie, &api_url);

    let resp = req
        .send()
        .await
        .map_err(|e| format!("请求 123云盘直链失败：{e}"))?;

    let json_text = network.text(resp).await?;
    let json_val: serde_json::Value =
        serde_json::from_str(&json_text).map_err(|_| "123云盘直链接口返回无效 JSON".to_owned())?;

    let code = json_val.get("code").and_then(|v| v.as_i64()).unwrap_or(-1);
    if code == 5112 {
        #[cfg(target_os = "android")]
        return Err("这个 123 云盘分享要求登录或付费权限。请返回链接，点“在分享页中选择下载”，在 123 云盘官方页面登录有权限的账号后重试。".into());
        #[cfg(not(target_os = "android"))]
        return Err("123云盘提示：该分享设置了【仅限登录或付费用户下载】。如需下载受限分享，请在【设置 -> 平台凭证管理】中添加 123云盘 Token/Cookie，或测试公开免登录分享。".to_string());
    }

    if code != 0 {
        return Err(format!(
            "123云盘获取直链失败（代码 {code}），请检查分享权限和登录状态"
        ));
    }

    let dlink = json_val
        .get("data")
        .and_then(|d| d.get("DownloadURL"))
        .and_then(|v| v.as_str())
        .ok_or_else(|| "123云盘未返回 DownloadURL 直链".to_string())?;
    let dlink = attachment::verify(dlink, size, network).await?;

    let mut headers = HashMap::new();
    headers.insert("User-Agent".to_string(), PAN123_USER_AGENT.to_string());
    headers.insert(
        "Referer".to_string(),
        attachment::REFERER.to_string(),
    );

    Ok(Pan123DirectUrlResult {
        url: dlink,
        headers,
    })
}

fn format_bytes(bytes: u64) -> String {
    if bytes >= 1024 * 1024 * 1024 {
        format!("{:.2} GB", bytes as f64 / (1024.0 * 1024.0 * 1024.0))
    } else if bytes >= 1024 * 1024 {
        format!("{:.2} MB", bytes as f64 / (1024.0 * 1024.0))
    } else if bytes >= 1024 {
        format!("{:.2} KB", bytes as f64 / 1024.0)
    } else {
        format!("{} B", bytes)
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn test_parse_pan123_url() {
        let p1 = parse_pan123_url("https://www.123pan.com/s/Abcd-Efgh.html").unwrap();
        assert_eq!(p1.host, "www.123pan.com");
        assert_eq!(p1.share_key, "Abcd-Efgh");

        let p2 = parse_pan123_url("https://1683912.share.123pan.cn/123pan/z3h9-rtFzh?notoken=1")
            .unwrap();
        assert_eq!(p2.host, "1683912.share.123pan.cn");
        assert_eq!(p2.share_key, "z3h9-rtFzh");

        let p3 = parse_pan123_url("  https://www.123pan.com/s/Abcd-Efgh.html?pwd=xy12。 ").unwrap();
        assert_eq!(p3.share_key, "Abcd-Efgh");
        assert_eq!(p3.pass_code.as_deref(), Some("xy12"));
    }

    #[test]
    fn accepts_publisher_alias_and_rejects_untrusted_hosts_or_urls() {
        let input = "https://www.123865.com/s/DkxzVv-BwJVh?pwd=demo";
        let alias = parse_pan123_url(input).unwrap();
        assert_eq!(alias.share_key, "DkxzVv-BwJVh");
        assert_eq!(alias.pass_code.as_deref(), Some("demo"));
        assert_eq!(
            crate::media_platforms::detect_platform(input),
            crate::media_platforms::MediaPlatform::Pan123
        );
        for domain in [
            "123pan.com",
            "123pan.cn",
            "123684.com",
            "123685.com",
            "123865.com",
            "123912.com",
            "123952.com",
            "123592.com",
        ] {
            let link = format!("https://www.{domain}/s/existing");
            assert!(parse_pan123_url(&link).is_some(), "missed {link}");
            assert_eq!(
                crate::media_platforms::detect_platform(&link),
                crate::media_platforms::MediaPlatform::Pan123,
                "platform mismatch for {link}"
            );
        }
        for invalid in [
            "https://123pan.com.evil.test/s/share",
            "https://unrelated123865.com/s/share",
            "https://unrelated123685.com/s/share",
            "https://123912.com.evil.test/s/share",
            "https://123592.evil.test/s/share",
            "https://123pan.evil.test/s/share",
            "https://login@www.123865.com/s/share",
            "https://www.123865.com:8443/s/share",
            "ftp://www.123865.com/s/share",
            "https://www.123865.com/s/%0Ainvalid",
        ] {
            assert!(parse_pan123_url(invalid).is_none(), "accepted {invalid}");
        }
        assert_eq!(
            crate::media_platforms::detect_platform("https://123pan.com.evil.test/s/share"),
            crate::media_platforms::MediaPlatform::Unknown
        );
    }
}
