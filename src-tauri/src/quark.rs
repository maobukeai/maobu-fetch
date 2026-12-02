//! 夸克网盘 (Quark Pan) 分享解析与直链获取模块。
//!
//! 遵循本地优先、无外部额外进程、安全合规原则：
//! 1. 运行在 Rust 原生后端，彻底规避 WebView CORS 跨域限制；
//! 2. 支持公开分享与带提取码加密分享的目录树解析；
//! 3. 结合用户提供的或本地凭证库中保存的 Cookie 获取带鉴权签名的真实 CDN 下载直链；
//! 4. 直链直连猫步下载器 HTTP Range 16/32 线程并发内核。

use regex::Regex;
use std::sync::LazyLock;
#[path = "quark/download.rs"]
mod download;
#[path = "quark/listing.rs"]
mod listing;
#[cfg(test)]
#[path = "quark/selection_tests.rs"]
mod selection_tests;
#[cfg(test)]
#[path = "quark/transfer_tests.rs"]
mod transfer_tests;
#[path = "quark/transfer.rs"]
mod transfer;

pub const QUARK_API_HOST: &str = "https://drive.quark.cn";
pub const QUARK_PC_API_HOST: &str = "https://drive-pc.quark.cn";
pub const QUARK_USER_AGENT: &str = "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/120.0.0.0 Safari/537.36";
pub const QUARK_PC_USER_AGENT: &str = "Mozilla/5.0 (Windows NT 10.0; WOW64) AppleWebKit/537.36 (KHTML, like Gecko) quark-cloud-drive/3.13.5 Chrome/108.0.5359.215 Electron/22.3.26 Safari/537.36 Channel/pconline";

#[path = "quark/models.rs"]
mod models;
pub use models::*;

/// 解析夸克分享 URL 结构
pub struct ParsedQuarkUrl {
    pub pwd_id: String,
    pub pdir_fid: Option<String>,
    pub pass_code: Option<String>,
}

static RE_QUARK_URL: LazyLock<Regex> = LazyLock::new(|| {
    Regex::new(
        r"(?i)https?://(?:[a-zA-Z0-9-]+\.)?quark\.cn/s/([a-zA-Z0-9_-]+)(?:/([a-zA-Z0-9_-]+))?(?:\?[^\s#，。；、！？)）】》”’]*)?",
    )
    .expect("RE_QUARK_URL regex compile")
});

static RE_QUARK_PWD: LazyLock<Regex> = LazyLock::new(|| {
    Regex::new(r"(?i)(?:提取码|密码|pwd|code|passcode)[:：\s]+([a-zA-Z0-9]{4,8})")
        .expect("RE_QUARK_PWD regex compile")
});

pub fn parse_quark_url(raw: &str) -> Option<ParsedQuarkUrl> {
    let text = raw.trim();
    // 匹配形如 https://pan.quark.cn/s/xxxx 或 https://drive.quark.cn/s/xxxx
    let caps = RE_QUARK_URL.captures(text)?;
    let pwd_id = caps.get(1)?.as_str().to_string();
    let pdir_fid = caps.get(2).map(|m| m.as_str().to_string());

    // 提取提取码（URL query 或 文本提取码）
    let mut pass_code = None;
    if let Ok(url) = url::Url::parse(caps.get(0)?.as_str()) {
        for (k, v) in url.query_pairs() {
            if k == "pwd" || k == "pass_code" || k == "code" || k == "passcode" {
                let cleaned = v.trim();
                if !cleaned.is_empty() {
                    pass_code = Some(cleaned.to_string());
                    break;
                }
            }
        }
    }

    if pass_code.is_none() {
        if let Some(m) = RE_QUARK_PWD.captures(text) {
            if let Some(c) = m.get(1) {
                pass_code = Some(c.as_str().trim().to_string());
            }
        }
    }

    Some(ParsedQuarkUrl {
        pwd_id,
        pdir_fid,
        pass_code,
    })
}

/// 获取分享令牌 stoken
pub async fn get_share_token(
    pwd_id: &str,
    pass_code: Option<&str>,
    cookie: Option<&str>,
) -> Result<String, String> {
    let network = crate::cloud_request::CloudRequestContext::defaults(
        QUARK_PC_USER_AGENT,
        20,
        tokio_util::sync::CancellationToken::new(),
    )?;
    get_share_token_with_context(pwd_id, pass_code, cookie, &network).await
}
pub async fn get_share_token_with_context(
    pwd_id: &str,
    pass_code: Option<&str>,
    cookie: Option<&str>,
    network: &crate::cloud_request::CloudRequestContext,
) -> Result<String, String> {
    let network = network
        .with_user_agent(QUARK_PC_USER_AGENT)
        .with_cookie_source(QUARK_API_HOST);
    network
        .run(
            "夸克网盘",
            get_share_token_impl(pwd_id, pass_code, cookie, &network),
        )
        .await
}
async fn get_share_token_impl(
    pwd_id: &str,
    pass_code: Option<&str>,
    cookie: Option<&str>,
    network: &crate::cloud_request::CloudRequestContext,
) -> Result<String, String> {
    let client = network;
    let mut payload = serde_json::json!({
        "pwd_id": pwd_id,
    });
    if let Some(code) = pass_code {
        if !code.is_empty() {
            payload["passcode"] = serde_json::Value::String(code.to_string());
        }
    }

    let mut req = client
        .post(format!(
            "{}/1/clouddrive/share/sharepage/token",
            QUARK_API_HOST
        ))
        .header("Content-Type", "application/json")
        .header("Referer", "https://pan.quark.cn/")
        .body(payload.to_string());

    if let Some(c) = cookie {
        if !c.is_empty() {
            req = req.header("Cookie", c);
        }
    }

    let resp = req
        .send()
        .await
        .map_err(|e| format!("连接夸克分享服务失败: {}", e))?;

    let text = network
        .text(resp)
        .await
        .map_err(|e| format!("读取夸克响应失败: {}", e))?;
    let json: serde_json::Value = serde_json::from_str(&text).unwrap_or_default();

    let status = json.get("status").and_then(|v| v.as_i64()).unwrap_or(0);
    let code = json.get("code").and_then(|v| v.as_i64()).unwrap_or(status);

    if code == 40010 || code == 40011 || text.contains("提取码错误") || text.contains("密码错误")
    {
        return Err("提取码错误，请重新输入".to_string());
    }
    if code == 40008 || code == 40009 || text.contains("分享已失效") || text.contains("分享不存在")
    {
        return Err("该夸克分享已失效或不存在".to_string());
    }

    if let Some(data) = json.get("data") {
        if let Some(stoken) = data.get("stoken").and_then(|v| v.as_str()) {
            return Ok(stoken.to_string());
        }
    }

    if let Some(msg) = json.get("message").and_then(|v| v.as_str()) {
        if msg.contains("密码") || msg.contains("提取码") {
            return Err("NEED_PASS_CODE".to_string());
        }
        if code == 401 || code == 403 || requires_login(msg) {
            return Err("夸克网盘要求登录后查看分享，请在夸克官方分享页确认访问权限".into());
        }
        return Err(format!(
            "夸克访问令牌获取失败（代码 {code}），请检查分享权限和登录状态"
        ));
    }

    Err("未能获取有效的夸克分享访问令牌".to_string())
}

fn requires_login(message: &str) -> bool {
    message.contains("未登录")
        || message.contains("请登录")
        || message.contains("需要登录")
        || message.to_ascii_lowercase().contains("login required")
}

/// 队列迭代抓取分享目录树（深度优先 DFS）
async fn fetch_directory_tree(
    pwd_id: &str,
    stoken: &str,
    root: &str,
    cookie: Option<&str>,
    network: &crate::cloud_request::CloudRequestContext,
    allow_visible: bool,
) -> Result<(Vec<QuarkFileItem>, usize), String> {
    listing::fetch(
        network.client(),
        QUARK_API_HOST,
        pwd_id,
        stoken,
        root,
        cookie,
        network.cancel().clone(),
        network.user_agent(),
        network.clone(),
        allow_visible,
    )
    .await
}

/// 解析夸克分享链接
pub async fn inspect_quark_share(
    raw_url: &str,
    provided_pass_code: Option<String>,
    cookie: Option<String>,
) -> Result<QuarkShareInfo, String> {
    inspect_quark_share_with_cancel(
        raw_url,
        provided_pass_code,
        cookie,
        &tokio_util::sync::CancellationToken::new(),
    )
    .await
}
pub async fn inspect_quark_share_with_cancel(
    raw_url: &str,
    provided_pass_code: Option<String>,
    cookie: Option<String>,
    cancel: &tokio_util::sync::CancellationToken,
) -> Result<QuarkShareInfo, String> {
    let network = crate::cloud_request::CloudRequestContext::defaults(
        QUARK_PC_USER_AGENT,
        20,
        cancel.clone(),
    )?;
    inspect_quark_share_with_context(raw_url, provided_pass_code, cookie, &network).await
}
pub async fn inspect_quark_share_with_context(
    raw_url: &str,
    provided_pass_code: Option<String>,
    cookie: Option<String>,
    network: &crate::cloud_request::CloudRequestContext,
) -> Result<QuarkShareInfo, String> {
    inspect_quark_share_for_selection(raw_url, provided_pass_code, cookie, network, false).await
}

pub async fn inspect_quark_share_for_selection(
    raw_url: &str,
    provided_pass_code: Option<String>,
    cookie: Option<String>,
    network: &crate::cloud_request::CloudRequestContext,
    allow_visible: bool,
) -> Result<QuarkShareInfo, String> {
    let network = network
        .with_user_agent(QUARK_PC_USER_AGENT)
        .with_cookie_source(QUARK_API_HOST);
    network
        .run(
            "夸克网盘",
            inspect_quark_share_impl(raw_url, provided_pass_code, cookie, &network, allow_visible),
        )
        .await
}
async fn inspect_quark_share_impl(
    raw_url: &str,
    provided_pass_code: Option<String>,
    cookie: Option<String>,
    network: &crate::cloud_request::CloudRequestContext,
    allow_visible: bool,
) -> Result<QuarkShareInfo, String> {
    let parsed = parse_quark_url(raw_url)
        .ok_or_else(|| "无效的夸克分享链接，格式应为 https://pan.quark.cn/s/xxxx".to_string())?;

    let effective_pass_code = provided_pass_code.or(parsed.pass_code);
    let stoken_res = get_share_token_with_context(
        &parsed.pwd_id,
        effective_pass_code.as_deref(),
        cookie.as_deref(),
        network,
    )
    .await;

    let stoken = match stoken_res {
        Ok(t) => t,
        Err(e) if e == "NEED_PASS_CODE" => {
            return Ok(QuarkShareInfo {
                pwd_id: parsed.pwd_id,
                title: "夸克加密分享".to_string(),
                files: Vec::new(),
                total_size: 0,
                file_count: 0,
                folder_count: 0,
                pass_code_required: true,
                omitted_items: 0,
                stoken: None,
            });
        }
        Err(e) => return Err(e),
    };

    let (all_items, omitted_items) = fetch_directory_tree(
        &parsed.pwd_id,
        &stoken,
        parsed.pdir_fid.as_deref().unwrap_or("0"),
        cookie.as_deref(),
        network,
        allow_visible,
    )
    .await?;

    let total_size = all_items
        .iter()
        .filter(|i| i.kind == "drive#file")
        .map(|i| i.size)
        .sum();
    let file_count = all_items.iter().filter(|i| i.kind == "drive#file").count();
    let folder_count = all_items
        .iter()
        .filter(|i| i.kind == "drive#folder")
        .count();

    let title = if let Some(top_folder) = all_items
        .iter()
        .find(|i| i.kind == "drive#folder" && !i.path.contains('/'))
    {
        top_folder.name.clone()
    } else if let Some(first) = all_items.iter().find(|i| i.kind == "drive#file") {
        first.name.clone()
    } else {
        "夸克分享资源".to_string()
    };

    Ok(QuarkShareInfo {
        pwd_id: parsed.pwd_id,
        title,
        files: all_items,
        total_size,
        file_count,
        folder_count,
        pass_code_required: false,
        omitted_items,
        stoken: Some(stoken),
    })
}

/// 解析单文件下载直链
pub async fn resolve_quark_file(
    pwd_id: &str,
    fid: &str,
    share_fid_token: Option<&str>,
    stoken: Option<&str>,
    cookie: Option<&str>,
) -> Result<QuarkDirectUrlResult, String> {
    let network = crate::cloud_request::CloudRequestContext::defaults(
        QUARK_PC_USER_AGENT,
        20,
        tokio_util::sync::CancellationToken::new(),
    )?;
    resolve_quark_file_with_context(pwd_id, fid, share_fid_token, stoken, cookie, &network).await
}
pub async fn resolve_quark_file_with_context(
    pwd_id: &str,
    fid: &str,
    share_fid_token: Option<&str>,
    stoken: Option<&str>,
    cookie: Option<&str>,
    network: &crate::cloud_request::CloudRequestContext,
) -> Result<QuarkDirectUrlResult, String> {
    resolve_quark_file_with_save_option(
        pwd_id,
        fid,
        share_fid_token,
        stoken,
        cookie,
        false,
        network,
    )
    .await
}

pub async fn resolve_quark_file_with_save_option(
    pwd_id: &str,
    fid: &str,
    share_fid_token: Option<&str>,
    stoken: Option<&str>,
    cookie: Option<&str>,
    allow_save: bool,
    network: &crate::cloud_request::CloudRequestContext,
) -> Result<QuarkDirectUrlResult, String> {
    resolve_quark_file_with_refresh(
        pwd_id, fid, share_fid_token, stoken, cookie, allow_save, None, network,
    )
    .await
}

pub(crate) async fn resolve_quark_file_with_refresh(
    pwd_id: &str,
    fid: &str,
    share_fid_token: Option<&str>,
    stoken: Option<&str>,
    cookie: Option<&str>,
    allow_save: bool,
    refresh: Option<QuarkRefreshOptions<'_>>,
    network: &crate::cloud_request::CloudRequestContext,
) -> Result<QuarkDirectUrlResult, String> {
    let network = network
        .with_user_agent(QUARK_PC_USER_AGENT)
        .with_cookie_source(QUARK_API_HOST)
        .without_redirects();
    network
        .run(
            "夸克网盘",
            download::resolve(
                pwd_id,
                fid,
                share_fid_token,
                stoken,
                cookie,
                allow_save,
                refresh,
                &network,
            ),
        )
        .await
}

pub(crate) async fn refresh_selected_file(
    meta: &crate::models::CloudRefreshMeta,
    cookie: Option<&str>,
    network: &crate::cloud_request::CloudRequestContext,
) -> Result<QuarkDirectUrlResult, String> {
    let network = network
        .with_user_agent(QUARK_PC_USER_AGENT)
        .with_cookie_source(QUARK_API_HOST)
        .without_redirects();
    network.run("夸克网盘", download::refresh(meta, cookie, &network)).await
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn test_parse_quark_url() {
        let url1 = "https://pan.quark.cn/s/1234567890ab";
        let p1 = parse_quark_url(url1).unwrap();
        assert_eq!(p1.pwd_id, "1234567890ab");
        assert!(p1.pass_code.is_none());

        let url2 = "https://pan.quark.cn/s/abcdef123456?pwd=abcd";
        let p2 = parse_quark_url(url2).unwrap();
        assert_eq!(p2.pwd_id, "abcdef123456");
        assert_eq!(p2.pass_code.as_deref(), Some("abcd"));

        let text4 = "https://pan.quark.cn/s/69ba75a686aa#/list/share";
        let p4 = parse_quark_url(text4).unwrap();
        assert_eq!(p4.pwd_id, "69ba75a686aa");

        let text5 = "链接：https://pan.quark.cn/s/69ba75a686aa?pwd=，提取码：Xy9Z";
        let p5 = parse_quark_url(text5).unwrap();
        assert_eq!(p5.pwd_id, "69ba75a686aa");
        assert_eq!(p5.pass_code.as_deref(), Some("Xy9Z"));

        let text6 = "分享给你 https://pan.quark.cn/s/69ba75a686aa?pwd=ab12，请查收！";
        let p6 = parse_quark_url(text6).unwrap();
        assert_eq!(p6.pass_code.as_deref(), Some("ab12"));
    }

    #[tokio::test]
    #[ignore = "显式授权的联网验收：设置 MAOBU_TEST_QUARK_SHARE 后单独运行"]
    async fn test_inspect_real_quark_share() {
        let url = std::env::var("MAOBU_TEST_QUARK_SHARE")
            .expect("请显式提供自己的合法测试分享 MAOBU_TEST_QUARK_SHARE");
        let cookie = std::env::var("MAOBU_TEST_QUARK_COOKIE").ok();
        let result = inspect_quark_share(&url, None, cookie).await;
        assert!(result.is_ok(), "夸克在线解析失败；不将失败记为跳过或成功");
        let info = result.unwrap();
        assert!(!info.files.is_empty(), "分享文件列表为空，未通过在线验收");
        assert!(
            info.files
                .iter()
                .any(|file| file.kind == "drive#file" && file.size > 0),
            "测试分享必须包含非空文件"
        );
    }
}
