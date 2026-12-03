//! 蓝奏云 (Lanzou) 分享解析与直链获取模块。
//!
//! 支持各类官方与镜像域名（`lanzoux.com` / `lanzoui.com` / `lanzouy.com` / `lanzouv.com` / `lanzoup.com` 等），
//! 支持单文件、文件夹（目录树）及用户主页（`/u/xxx`）解析，支持带提取码的公开分享；需要验证时由用户在官方页面完成。

use regex::Regex;
use serde::{Deserialize, Serialize};
use std::collections::HashMap;
use std::sync::LazyLock;

#[path = "lanzou/endpoint.rs"]
mod endpoint;
#[path = "lanzou/pagination.rs"]
mod pagination;

pub const LANZOU_USER_AGENT: &str =
    "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/120.0.0.0 Safari/537.36";

static RE_FILE_NAME: LazyLock<Regex> = LazyLock::new(|| {
    Regex::new(r#"<div class="n_box_3fn">([^<]+)</div>|<div class="filethetext">([^<]+)</div>|<div style="font-size: 30px;font-weight: bold;padding: 30px;">([^<]+)</div>|<div style="font-size: 30px;text-align: center;padding: 56px 0px 20px 0px;">([^<]+)</div>|<title>([^<-]+)"#)
        .expect("RE_FILE_NAME regex compile")
});

static RE_FILE_SIZE: LazyLock<Regex> = LazyLock::new(|| {
    Regex::new(r#"<span class="p7">大小：</span>([^<]+)|<span class="p7">文件大小：</span>([^<]+)|<span class="p7">大小：([^<]+)</span>|<div class="n_filesize">大小：([^<]+)</div>"#)
        .expect("RE_FILE_SIZE regex compile")
});

static RE_AJAX_PATH: LazyLock<Regex> = LazyLock::new(|| {
    Regex::new(r#"url\s*:\s*['"](/filemoreajax\.php[^'"]*)['"]"#)
        .expect("RE_AJAX_PATH regex compile")
});

static RE_VARS: LazyLock<Regex> = LazyLock::new(|| {
    Regex::new(r#"var\s+([a-zA-Z0-9_]+)\s*=\s*['"]([^'"]*)['"]"#).expect("RE_VARS regex compile")
});

static RE_DATA_BLOCK: LazyLock<Regex> = LazyLock::new(|| {
    Regex::new(r#"data\s*:\s*\{([^}]+)\}"#).expect("RE_DATA_BLOCK regex compile")
});

static RE_DATA_PAIRS: LazyLock<Regex> = LazyLock::new(|| {
    Regex::new(r#"['"]?([a-zA-Z0-9_]+)['"]?\s*:\s*([^,\n\r]+)"#)
        .expect("RE_DATA_PAIRS regex compile")
});

static RE_FIND_IFRAME: LazyLock<Regex> = LazyLock::new(|| {
    Regex::new(r#"(?is)<iframe[^>]*\s+src=['"]?([^'"\s>]+)['"]?"#)
        .expect("RE_FIND_IFRAME regex compile")
});

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct LanzouFileItem {
    pub id: String,
    pub name: String,
    pub size: u64,
    pub size_formatted: String,
    pub time: String,
    pub kind: String, // "file" | "folder"
    pub url: String,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct LanzouShareInfo {
    pub share_id: String,
    pub share_url: String,
    pub title: String,
    pub is_folder: bool,
    pub requires_password: bool,
    pub files: Vec<LanzouFileItem>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct LanzouDirectUrlResult {
    pub url: String,
    pub headers: HashMap<String, String>,
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct ParsedLanzouUrl {
    pub host: String,
    pub share_id: String,
    pub pass_code: Option<String>,
}

pub fn parse_lanzou_url(raw: &str) -> Option<ParsedLanzouUrl> {
    let cleaned = raw
        .trim()
        .trim_end_matches(['，', '。', '；', '、', '！', '？', '）', ')', '】', '》', '”', '’']);
    let parsed = url::Url::parse(cleaned).ok()?;
    let host = parsed.host_str()?.to_ascii_lowercase();
    if !matches!(parsed.scheme(), "https" | "http")
        || !parsed.username().is_empty()
        || parsed.password().is_some()
        || parsed.port().is_some()
        || !is_lanzou_host(&host)
    {
        return None;
    }

    let path_segments: Vec<&str> = parsed.path_segments()?.filter(|s| !s.is_empty()).collect();
    let share_id = path_segments.last()?.to_string();
    if share_id.is_empty() {
        return None;
    }

    let mut pass_code = None;
    for (k, v) in parsed.query_pairs() {
        if (k == "pwd" || k == "p" || k == "passcode") && !v.is_empty() {
            pass_code = Some(v.to_string());
            break;
        }
    }

    Some(ParsedLanzouUrl {
        host,
        share_id,
        pass_code,
    })
}

fn is_valid_dns_label(label: &str) -> bool {
    !label.is_empty()
        && label.len() <= 63
        && !label.starts_with('-')
        && !label.ends_with('-')
        && label
            .bytes()
            .all(|byte| byte.is_ascii_alphanumeric() || byte == b'-')
}

pub fn is_lanzou_host(host: &str) -> bool {
    let host = host.to_ascii_lowercase();
    let mut labels = host.rsplit('.');
    let Some("com" | "cn" | "net") = labels.next() else {
        return false;
    };
    let Some(label) = labels.next() else {
        return false;
    };
    let matched_root = label == "ilanzou"
        || label
            .strip_prefix("lanzou")
            .or_else(|| label.strip_prefix("lanzo"))
            .is_some_and(|suffix| {
                suffix.is_empty()
                    || (suffix.len() == 1 && suffix.as_bytes()[0].is_ascii_lowercase())
            });
    matched_root && labels.all(is_valid_dns_label)
}

pub(crate) fn share_host(input: &str) -> Option<String> {
    let url = url::Url::parse(input).ok()?;
    (url.scheme() == "https").then_some(())?;
    parse_lanzou_url(input).map(|parsed| parsed.host)
}

const SESSION_REQUIRED: &str =
    "LANZOU_SESSION_REQUIRED: 蓝奏云要求验证访问，请在官方分享页完成验证后再下载。";

fn confirm_share_page(html: &str) -> Result<(), String> {
    if html.contains("var arg1") || html.contains("acw_sc__v2") {
        return Err(SESSION_REQUIRED.into());
    }
    Ok(())
}

async fn fetch_lanzou_page(
    client: &crate::cloud_request::CloudRequestContext,
    url: &str,
    referer: Option<&str>,
    cookie: Option<&str>,
) -> Result<(String, Option<String>), String> {
    let network = client;
    let mut req = client
        .get(url)
        .header("Accept-Language", "zh-CN,zh;q=0.9")
        .header("User-Agent", LANZOU_USER_AGENT);

    if let Some(ref_) = referer {
        req = req.header("Referer", ref_);
    }
    if let Some(ck) = cookie {
        req = req.header("Cookie", ck);
    }

    let resp = req
        .send()
        .await
        .map_err(|e| format!("请求蓝奏云页面失败：{e}"))?;
    if resp.status() == reqwest::StatusCode::UNAUTHORIZED {
        return Err(SESSION_REQUIRED.into());
    }
    let html = network.text(resp).await?;

    confirm_share_page(&html)?;
    Ok((html, cookie.map(str::to_owned)))
}

pub async fn inspect_lanzou_share(
    share_url: &str,
    pass_code: Option<&str>,
) -> Result<LanzouShareInfo, String> {
    let network = crate::cloud_request::CloudRequestContext::defaults(
        LANZOU_USER_AGENT,
        15,
        tokio_util::sync::CancellationToken::new(),
    )?;
    inspect_lanzou_share_with_context(share_url, pass_code, &network).await
}
pub async fn inspect_lanzou_share_with_context(
    share_url: &str,
    pass_code: Option<&str>,
    network: &crate::cloud_request::CloudRequestContext,
) -> Result<LanzouShareInfo, String> {
    inspect_lanzou_share_with_session(share_url, pass_code, None, network).await
}
pub async fn inspect_lanzou_share_with_session(
    share_url: &str,
    pass_code: Option<&str>,
    cookie: Option<&str>,
    network: &crate::cloud_request::CloudRequestContext,
) -> Result<LanzouShareInfo, String> {
    if cookie.is_some() && share_host(share_url).is_none() {
        return Err("蓝奏云登录信息只能用于官方 HTTPS 分享地址".into());
    }
    let network = network
        .with_user_agent(LANZOU_USER_AGENT)
        .with_cookie_source(share_url);
    network
        .run(
            "蓝奏云",
            inspect_lanzou_share_impl(share_url, pass_code, cookie, &network),
        )
        .await
}
async fn inspect_lanzou_share_impl(
    share_url: &str,
    pass_code: Option<&str>,
    cookie: Option<&str>,
    network: &crate::cloud_request::CloudRequestContext,
) -> Result<LanzouShareInfo, String> {
    let parsed =
        parse_lanzou_url(share_url).ok_or_else(|| "无法识别的蓝奏云分享链接".to_string())?;
    let effective_pwd = pass_code
        .map(|s| s.to_string())
        .or(parsed.pass_code.clone());

    let client = network;

    let (html, cookie_header) = fetch_lanzou_page(&client, share_url, None, cookie).await?;

    let requires_pwd = html.contains("pwdload")
        || html.contains("passwddiv")
        || html.contains("输入密码")
        || html.contains("输入提取码");

    let is_folder = parsed.share_id.starts_with('b')
        || share_url.contains("/u/")
        || html.contains("filemoreajax.php")
        || html.contains("folder");

    if is_folder {
        let mut title = format!("蓝奏云分享 - {}", parsed.share_id);

        if let Some(caps) = RE_FILE_NAME.captures(&html) {
            for idx in 1..=5 {
                if let Some(m) = caps.get(idx) {
                    let name = m.as_str().trim().to_string();
                    if !name.is_empty() {
                        title = name;
                        break;
                    }
                }
            }
        }

        let ajax_path = RE_AJAX_PATH
            .captures(&html)
            .and_then(|c| c.get(1))
            .map(|m| m.as_str())
            .unwrap_or("/filemoreajax.php");

        let mut var_map: HashMap<String, String> = HashMap::new();
        for cap in RE_VARS.captures_iter(&html) {
            if let (Some(k), Some(v)) = (cap.get(1), cap.get(2)) {
                if !v.as_str().is_empty() {
                    var_map.insert(k.as_str().to_string(), v.as_str().to_string());
                }
            }
        }

        let mut params: HashMap<String, String> = HashMap::new();
        if let Some(block) = RE_DATA_BLOCK.captures(&html).and_then(|c| c.get(1)) {
            for cap in RE_DATA_PAIRS.captures_iter(block.as_str()) {
                if let (Some(k), Some(v)) = (cap.get(1), cap.get(2)) {
                    let key = k.as_str().trim().to_string();
                    let raw_val = v.as_str().trim().trim_matches('\'').trim_matches('"');
                    let mut val = var_map
                        .get(raw_val)
                        .cloned()
                        .unwrap_or_else(|| raw_val.to_string());
                    if val == "pgs" || val == "pg" {
                        val = "1".to_string();
                    }
                    params.insert(key, val);
                }
            }
        }

        if !params.contains_key("lx") {
            params.insert("lx".to_string(), "1".to_string());
        }
        if !params.contains_key("pg") {
            params.insert("pg".to_string(), "1".to_string());
        }
        if !params.contains_key("rep") {
            params.insert("rep".to_string(), "0".to_string());
        }
        if let Some(ref pwd) = effective_pwd {
            params.insert("pwd".to_string(), pwd.clone());
        }

        let api_url = if ajax_path.starts_with("http") {
            ajax_path.to_string()
        } else {
            format!("https://{}{}", parsed.host, ajax_path)
        };

        let listing = pagination::collect_folder(
            network,
            &api_url,
            &params,
            share_url,
            cookie_header.as_deref(),
            &parsed.host,
            requires_pwd,
            effective_pwd
                .as_ref()
                .is_some_and(|password| !password.trim().is_empty()),
        )
        .await?;

        return Ok(LanzouShareInfo {
            share_id: parsed.share_id,
            share_url: share_url.to_string(),
            title,
            is_folder: true,
            requires_password: listing.requires_password,
            files: listing.files,
        });
    }

    let mut title = format!("蓝奏云文件 - {}", parsed.share_id);
    let mut file_size = 0u64;
    let mut size_formatted = String::new();

    if let Some(caps) = RE_FILE_NAME.captures(&html) {
        for idx in 1..=5 {
            if let Some(m) = caps.get(idx) {
                let name = m.as_str().trim().to_string();
                if !name.is_empty() {
                    title = name;
                    break;
                }
            }
        }
    }

    if let Some(caps) = RE_FILE_SIZE.captures(&html) {
        for idx in 1..=4 {
            if let Some(m) = caps.get(idx) {
                size_formatted = m.as_str().trim().to_string();
                file_size = parse_size_to_bytes(&size_formatted);
                break;
            }
        }
    }

    let files = vec![LanzouFileItem {
        id: parsed.share_id.clone(),
        name: title.clone(),
        size: file_size,
        size_formatted,
        time: String::new(),
        kind: "file".to_string(),
        url: share_url.to_string(),
    }];

    Ok(LanzouShareInfo {
        share_id: parsed.share_id,
        share_url: share_url.to_string(),
        title,
        is_folder: false,
        requires_password: requires_pwd,
        files,
    })
}

pub async fn resolve_lanzou_file(
    share_url: &str,
    file_id: &str,
    pass_code: Option<&str>,
) -> Result<LanzouDirectUrlResult, String> {
    let network = crate::cloud_request::CloudRequestContext::defaults(
        LANZOU_USER_AGENT,
        15,
        tokio_util::sync::CancellationToken::new(),
    )?;
    resolve_lanzou_file_with_context(share_url, file_id, pass_code, &network).await
}
pub async fn resolve_lanzou_file_with_context(
    share_url: &str,
    file_id: &str,
    pass_code: Option<&str>,
    network: &crate::cloud_request::CloudRequestContext,
) -> Result<LanzouDirectUrlResult, String> {
    resolve_lanzou_file_with_session(share_url, file_id, pass_code, None, network).await
}
pub async fn resolve_lanzou_file_with_session(
    share_url: &str,
    file_id: &str,
    pass_code: Option<&str>,
    cookie: Option<&str>,
    network: &crate::cloud_request::CloudRequestContext,
) -> Result<LanzouDirectUrlResult, String> {
    if cookie.is_some() && share_host(share_url).is_none() {
        return Err("蓝奏云登录信息只能用于官方 HTTPS 分享地址".into());
    }
    let network = network
        .with_user_agent(LANZOU_USER_AGENT)
        .with_cookie_source(share_url);
    network
        .run(
            "蓝奏云",
            resolve_lanzou_file_impl(share_url, file_id, pass_code, cookie, &network),
        )
        .await
}
async fn resolve_lanzou_file_impl(
    share_url: &str,
    file_id: &str,
    pass_code: Option<&str>,
    cookie: Option<&str>,
    network: &crate::cloud_request::CloudRequestContext,
) -> Result<LanzouDirectUrlResult, String> {
    let parsed =
        parse_lanzou_url(share_url).ok_or_else(|| "无法识别的蓝奏云分享链接".to_string())?;
    let effective_pwd = pass_code
        .map(|s| s.to_string())
        .or(parsed.pass_code.clone());

    let target_url = endpoint::share_page(share_url, file_id, true)?;

    let client = network.without_redirects();

    let (html, cookie_opt) =
        fetch_lanzou_page(&client, &target_url, Some(share_url), cookie).await?;

    let (sign_html, iframe_ref) = if let Some(iframe_cap) = RE_FIND_IFRAME.captures(&html) {
        if let Some(m) = iframe_cap.get(1) {
            let path = m.as_str();
            let iframe_url = endpoint::share_page(&target_url, path, false)?;
            let (if_html, _) = fetch_lanzou_page(
                &client,
                &iframe_url,
                Some(&target_url),
                cookie_opt.as_deref(),
            )
            .await?;
            (if_html, iframe_url)
        } else {
            (html.clone(), target_url.clone())
        }
    } else {
        (html.clone(), target_url.clone())
    };

    // 1. 提取变量映射
    let mut var_map: HashMap<String, String> = HashMap::new();
    for cap in RE_VARS.captures_iter(&sign_html) {
        if let (Some(k), Some(v)) = (cap.get(1), cap.get(2)) {
            var_map.insert(k.as_str().to_string(), v.as_str().to_string());
        }
    }

    // 2. 静态提取字面量或官方变量形式的 AJAX 地址，不执行网页脚本。
    let ajax_full_url = endpoint::ajax_url(&sign_html, &var_map, &iframe_ref)?;

    // 3. 提取 data 对象参数
    let mut params: HashMap<String, String> = HashMap::new();
    if let Some(block) = RE_DATA_BLOCK.captures(&sign_html).and_then(|c| c.get(1)) {
        for cap in RE_DATA_PAIRS.captures_iter(block.as_str()) {
            if let (Some(k), Some(v)) = (cap.get(1), cap.get(2)) {
                let key = k.as_str().trim().to_string();
                let raw_val = v.as_str().trim().trim_matches('\'').trim_matches('"');
                let mut val = var_map
                    .get(raw_val)
                    .cloned()
                    .unwrap_or_else(|| raw_val.to_string());
                if raw_val == "kdns" || raw_val == "kd" {
                    val = "1".to_string();
                }
                params.insert(key, val);
            }
        }
    }

    // 兜底补齐常见必须参数
    if !params.contains_key("action") {
        params.insert("action".to_string(), "downprocess".to_string());
    }
    if !params.contains_key("ves") {
        params.insert("ves".to_string(), "1".to_string());
    }
    if let Some(ref pwd) = effective_pwd {
        if !pwd.trim().is_empty() {
            params.insert("pwd".to_string(), pwd.trim().to_string());
            params.insert("p".to_string(), pwd.trim().to_string());
        }
    }

    let mut ajax_req = client
        .post(&ajax_full_url)
        .form(&params)
        .header("Referer", &iframe_ref)
        .header("X-Requested-With", "XMLHttpRequest")
        .header("User-Agent", LANZOU_USER_AGENT);

    if let Some(ck) = cookie_opt
        .as_deref()
        .filter(|_| share_host(&ajax_full_url) == share_host(&target_url))
    {
        ajax_req = ajax_req.header("Cookie", ck);
    }

    let ajax_resp = ajax_req
        .send()
        .await
        .map_err(|e| format!("请求蓝奏云直链接口失败：{e}"))?;

    let ajax_text = network.text(ajax_resp).await?;
    let ajax_json: serde_json::Value = serde_json::from_str(&ajax_text)
        .map_err(|_| "解析直链接口回执失败，服务器返回无效 JSON".to_owned())?;

    let zt = ajax_json.get("zt").and_then(|v| v.as_i64()).unwrap_or(0);
    if zt != 1 {
        return Err(format!(
            "蓝奏云解析失败（代码 {zt}），请检查提取码和分享状态"
        ));
    }

    let dom = ajax_json.get("dom").and_then(|v| v.as_str()).unwrap_or("");
    let url_part = ajax_json.get("url").and_then(|v| v.as_str()).unwrap_or("");

    if url_part.trim().is_empty() || url_part == "0" {
        return Err("蓝奏云没有返回文件地址，请在官方分享页检查下载权限".into());
    }
    let direct_url = if url_part.starts_with("http") {
        url_part.to_string()
    } else {
        format!("{}/file/{}", dom, url_part.trim_start_matches('/'))
    };

    let mut referer = url::Url::parse(&target_url).map_err(|_| "蓝奏云分享来源无效")?;
    referer.set_query(None);
    referer.set_fragment(None);
    let direct_url = endpoint::file_response(&client, &direct_url, referer.as_str()).await?;
    let mut headers = HashMap::new();
    headers.insert("Referer".to_string(), referer.to_string());
    headers.insert("User-Agent".to_string(), LANZOU_USER_AGENT.to_string());
    headers.insert("Accept-Language".to_string(), "zh-CN,zh;q=0.9".to_string());

    Ok(LanzouDirectUrlResult {
        url: direct_url,
        headers,
    })
}

fn parse_size_to_bytes(size_str: &str) -> u64 {
    let s = size_str.trim().to_uppercase();
    let num_str: String = s
        .chars()
        .take_while(|c| c.is_ascii_digit() || *c == '.')
        .collect();
    let num: f64 = num_str.parse().unwrap_or(0.0);

    if s.contains("GB") || s.contains('G') {
        (num * 1024.0 * 1024.0 * 1024.0) as u64
    } else if s.contains("MB") || s.contains('M') {
        (num * 1024.0 * 1024.0) as u64
    } else if s.contains("KB") || s.contains('K') {
        (num * 1024.0) as u64
    } else {
        num as u64
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn test_parse_lanzou_url() {
        let p1 = parse_lanzou_url("https://www.lanzoui.com/u/yoyodadada").unwrap();
        assert_eq!(p1.host, "www.lanzoui.com");
        assert_eq!(p1.share_id, "yoyodadada");

        let p2 = parse_lanzou_url("https://wwx.lanzoux.com/b0xxxxxx?pwd=abcd").unwrap();
        assert_eq!(p2.share_id, "b0xxxxxx");
        assert_eq!(p2.pass_code, Some("abcd".to_string()));

        let p3 = parse_lanzou_url("  https://wwx.lanzoux.com/b0xxxxxx?pwd=abcd。 ").unwrap();
        assert_eq!(p3.share_id, "b0xxxxxx");
        assert_eq!(p3.pass_code, Some("abcd".to_string()));
    }

    #[test]
    fn verification_requires_official_page_and_deceptive_share_hosts_are_rejected() {
        assert!(confirm_share_page("<script>var arg1='fixture';</script>")
            .unwrap_err()
            .contains("官方"));
        assert!(
            confirm_share_page("<script>document.cookie='acw_sc__v2=example';</script>").is_err()
        );
        assert!(confirm_share_page("<iframe src='/fn'></iframe>").is_ok());
        for valid in [
            "https://ilanzou.com/b0abc123",
            "https://www.ilanzou.com/i123456",
            "https://wwa.ilanzou.cn/b0abc123",
            "https://ilanzou.net/i123456",
            "https://lanzo.com/i123456",
            "https://wwx.lanzox.com/i123456",
            "https://wwx.lanzoy.cn/i123456",
            "https://lanzoi.net/i123456",
            "https://wwx.lanzouq.cn/i123456",
            "https://www.lanzoui.net/u/demo",
        ] {
            assert!(parse_lanzou_url(valid).is_some(), "missed {valid}");
            assert_eq!(
                crate::media_platforms::detect_platform(valid),
                crate::media_platforms::MediaPlatform::Lanzou,
                "platform mismatch for {valid}"
            );
        }
        for link in [
            "https://lanzoux.com.example.org/id",
            "https://notlanzou.com/id",
            "https://lanzouxx.com/id",
            "https://lanzou1.com/id",
            "https://ilanzoux.com/id",
            "https://evil-ilanzou.com/id",
            "https://lanzoux.evil.com/id",
            "https://user@www.lanzouq.com/id",
            "https://www.lanzouq.com:8080/id",
        ] {
            assert!(parse_lanzou_url(link).is_none(), "accepted {link}");
        }
        for bad_host in [".lanzoux.com", "a..lanzoux.com", "-bad.lanzoux.com", "lanzoux.com."] {
            assert!(!is_lanzou_host(bad_host), "accepted bad host {bad_host}");
        }
    }

    #[tokio::test]
    #[ignore = "依赖外部实时蓝奏云共享连接，仅供本地联调验证"]
    async fn test_live_lanzou_resolve() {
        let info = inspect_lanzou_share("https://www.lanzoui.com/u/yoyodadada", None)
            .await
            .unwrap();
        assert!(!info.files.is_empty(), "必须拉取到文件列表");
        let first_file = &info.files[0];
        let direct =
            resolve_lanzou_file("https://www.lanzoui.com/u/yoyodadada", &first_file.id, None)
                .await
                .unwrap();
        assert!(
            direct.url.starts_with("http"),
            "必须返回以 http 开头的直链: {}",
            direct.url
        );
    }
}
