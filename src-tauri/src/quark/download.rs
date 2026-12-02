use super::{get_share_token_impl, requires_login, transfer, QuarkDirectUrlResult, QuarkRefreshOptions};
use super::{QUARK_API_HOST, QUARK_PC_API_HOST, QUARK_PC_USER_AGENT, QUARK_USER_AGENT};
use crate::{
    cloud_request::CloudRequestContext,
    models::{CloudRefreshMeta, QuarkRefreshMeta},
    secure_storage::{decrypt_password, encrypt_password},
};
use serde_json::{json, Value};
use std::collections::HashMap;

const REFERER: &str = "https://pan.quark.cn/";
const LOGIN: &str = "夸克网盘要求登录后下载，请使用本机夸克凭证或打开官方分享页";
const SAVE_REQUIRED: &str =
    "夸克限制该文件直接下载。可勾选‘直链受限时转存后下载’，或在官方分享页手动转存";

pub(super) async fn resolve(
    pwd_id: &str,
    fid: &str,
    share_fid_token: Option<&str>,
    stoken: Option<&str>,
    cookie: Option<&str>,
    allow_save: bool,
    refresh: Option<QuarkRefreshOptions<'_>>,
    network: &CloudRequestContext,
) -> Result<QuarkDirectUrlResult, String> {
    let cookie = cookie.unwrap_or_default().trim();
    let mut provenance = refresh
        .map(|options| make_provenance(pwd_id, fid, options, !cookie.is_empty()))
        .transpose()?;
    let token = match stoken.filter(|token| !token.trim().is_empty()) {
        Some(token) => token.to_owned(),
        None => get_share_token_impl(pwd_id, refresh.and_then(|options| options.pass_code), Some(cookie), network).await?,
    };
    let reply = request_download(
        network,
        cookie,
        json!({
            "fids": [fid], "pwd_id": pwd_id, "stoken": &token,
        }),
    )
    .await?;

    let url = if let Some(address) = download_url(&reply, fid) {
        address.to_owned()
    } else if size_limited(&reply) {
        if cookie.is_empty() {
            return Err(LOGIN.into());
        }
        if !allow_save {
            return Err(SAVE_REQUIRED.into());
        }
        let share_fid_token = share_fid_token
            .filter(|value| !value.trim().is_empty())
            .ok_or("夸克没有返回此文件的转存凭证，请重新解析或在官方分享页转存")?;
        let saved = transfer::save(network, pwd_id, fid, share_fid_token, &token, cookie).await?;
        let reply = request_download(network, cookie, json!({"fids": [&saved]})).await?;
        let url = download_url(&reply, &saved)
            .ok_or("文件已转存，但夸克未返回该副本的下载地址，请在自己的网盘中打开该副本")?
            .to_owned();
        if let Some(details) = provenance.as_mut().and_then(|meta| meta.quark.as_mut()) {
            details.saved_file_id = Some(saved);
        }
        url
    } else if matches!(code(&reply), 401 | 403) || requires_login(message(&reply)) {
        return Err(LOGIN.into());
    } else {
        return Err(format!(
            "夸克未返回所选文件的下载地址（代码 {}），请在官方分享页检查下载权限",
            code(&reply)
        ));
    };
    direct_url(url, cookie, provenance)
}

pub(super) async fn refresh(
    meta: &CloudRefreshMeta,
    cookie: Option<&str>,
    network: &CloudRequestContext,
) -> Result<QuarkDirectUrlResult, String> {
    let details = meta.quark.as_ref().ok_or("缺少夸克分享来源，请重新解析原分享")?;
    if !valid_id(&meta.share_id) || !valid_id(&meta.file_id) {
        return Err("夸克分享或文件编号无效，请重新解析原分享".into());
    }
    let cookie = cookie.unwrap_or_default().trim();
    if details.used_account && cookie.is_empty() {
        return Err("请在猫步中更新夸克凭证，或在官方分享页确认登录后手动换链".into());
    }
    let (payload, expected_fid) = if let Some(saved) = &details.saved_file_id {
        if !valid_id(saved) || cookie.is_empty() {
            return Err("无法核对转存副本，请在原夸克账号中打开副本后手动换链".into());
        }
        (json!({"fids": [saved]}), saved.as_str())
    } else {
        let pass_code = details.passcode_encrypted.as_deref().map(decrypt_password).transpose()
            .map_err(|_| "无法读取夸克提取码，请重新解析原分享后手动换链")?;
        let token = get_share_token_impl(&meta.share_id, pass_code.as_deref(), Some(cookie), network)
            .await
            .map_err(|error| {
                if error == "NEED_PASS_CODE" {
                    "夸克分享要求提取码，请重新解析原分享后手动换链".into()
                } else {
                    error
                }
            })?;
        (json!({"fids": [&meta.file_id], "pwd_id": &meta.share_id, "stoken": token}), meta.file_id.as_str())
    };
    let response = request_download(network, cookie, payload).await?;
    let address = download_url(&response, expected_fid).ok_or_else(|| {
        if details.saved_file_id.is_some() {
            "夸克未返回原转存副本的地址，请确认当前账号与原账号一致后手动换链"
        } else if size_limited(&response) || matches!(code(&response), 401 | 403) || requires_login(message(&response)) {
            "夸克限制原文件下载，请在官方分享页确认下载权限后手动换链"
        } else {
            "夸克未返回原文件的地址，请检查原分享或手动换链"
        }
    })?;
    direct_url(address.to_owned(), cookie, None)
}

fn make_provenance(
    share_id: &str,
    file_id: &str,
    options: QuarkRefreshOptions<'_>,
    used_account: bool,
) -> Result<CloudRefreshMeta, String> {
    if !valid_id(share_id) || !valid_id(file_id) {
        return Err("夸克分享或文件编号无效，请重新解析原分享".into());
    }
    let passcode_encrypted = options.pass_code.map(str::trim).filter(|value| !value.is_empty())
        .map(encrypt_password).transpose().map_err(|_| "无法安全保存夸克提取码，请检查本机凭证存储")?;
    Ok(CloudRefreshMeta {
        platform: "quark".into(),
        share_id: share_id.into(),
        file_id: file_id.into(),
        quark: Some(QuarkRefreshMeta {
            passcode_encrypted,
            expected_size: options.expected_size,
            used_account,
            saved_file_id: None,
        }),
        ..Default::default()
    })
}

fn valid_id(id: &str) -> bool {
    !id.is_empty() && id.len() <= 256
        && id.bytes().all(|value| value.is_ascii_alphanumeric() || matches!(value, b'-' | b'_'))
}

fn direct_url(url: String, cookie: &str, cloud_refresh: Option<CloudRefreshMeta>) -> Result<QuarkDirectUrlResult, String> {
    let parsed = url::Url::parse(&url).map_err(|_| "夸克返回了无效的文件地址")?;
    if parsed.scheme() != "https"
        || parsed.host_str().is_none()
        || !parsed.username().is_empty()
        || parsed.password().is_some()
    {
        return Err("夸克返回了无效的文件地址".into());
    }
    let mut headers = HashMap::from([
        ("User-Agent".into(), QUARK_USER_AGENT.into()),
        ("Referer".into(), REFERER.into()),
    ]);
    let scoped = crate::media_cookies::header_for_url(cookie, QUARK_API_HOST, &url);
    if !scoped.is_empty() {
        headers.insert("Cookie".into(), scoped);
    }
    Ok(QuarkDirectUrlResult { url, headers, cloud_refresh })
}

async fn request_download(
    network: &CloudRequestContext,
    cookie: &str,
    payload: Value,
) -> Result<Value, String> {
    const PATH: &str = "/1/clouddrive/file/download?pr=ucpro&fr=pc";
    let reply = network
        .post(format!("{QUARK_PC_API_HOST}{PATH}"))
        .header("Cookie", cookie)
        .header("Referer", REFERER)
        .header("Origin", "https://pan.quark.cn")
        .header("User-Agent", QUARK_PC_USER_AGENT)
        .json(&payload)
        .send()
        .await?;
    let body = network.text(reply).await?;
    serde_json::from_str(&body)
        .map_err(|_| "夸克下载接口返回了无法识别的内容，请在官方分享页查看访问条件".into())
}

pub(super) fn code(reply: &Value) -> i64 {
    reply
        .get("code")
        .or_else(|| reply.get("status"))
        .and_then(Value::as_i64)
        .unwrap_or(0)
}

fn message(reply: &Value) -> &str {
    reply
        .get("message")
        .or_else(|| reply.get("msg"))
        .or_else(|| reply.get("error"))
        .and_then(Value::as_str)
        .unwrap_or_default()
}

fn size_limited(reply: &Value) -> bool {
    let message = message(reply);
    code(reply) == 23018
        || message.to_ascii_lowercase().contains("size limit")
        || message.contains("文件") && message.contains("超限")
}

fn download_url<'a>(reply: &'a Value, expected: &str) -> Option<&'a str> {
    if !matches!(code(reply), 0 | 200) {
        return None;
    }
    let data = reply.get("data")?;
    let item = if let Some(items) = data.as_array() {
        match items.as_slice() {
            [item] => item,
            _ => items
                .iter()
                .find(|item| response_fid(item) == Some(expected))?,
        }
    } else {
        data
    };
    if response_fid(item).is_some_and(|fid| fid != expected) {
        return None;
    }
    item.as_str()
        .or_else(|| {
            item.get("download_url")
                .or_else(|| item.get("url"))
                .and_then(Value::as_str)
        })
        .filter(|address| !address.trim().is_empty())
}

fn response_fid(item: &Value) -> Option<&str> {
    item.get("fid")
        .or_else(|| item.get("file_id"))
        .and_then(Value::as_str)
}
