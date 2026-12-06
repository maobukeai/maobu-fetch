use super::{
    convert_xiaohongshu_note_to_yt_dlp_json, extract_xiaohongshu_note_id, parse_xiaohongshu_html,
};
use crate::cloud_request::CloudRequestContext;
use serde_json::Value;
use url::Url;

pub(crate) const XHS_ORIGIN: &str = "https://www.xiaohongshu.com/";
pub(crate) const REDNOTE_ORIGIN: &str = "https://www.rednote.com/";
pub(crate) const XHS_ACCESS: &str = "小红书原帖要求访问权限";
const UNAVAILABLE: &str = "小红书提示这条笔记当前无法浏览，请在原帖确认分享状态";
const NO_NOTE: &str = "小红书分享链接已指向首页，请从原笔记重新分享";

pub(super) fn official(url: &Url) -> bool {
    url.scheme() == "https"
        && url.port().is_none()
        && url.username().is_empty()
        && url.password().is_none()
        && matches!(
            url.host_str(),
            Some(
                "xiaohongshu.com"
                    | "www.xiaohongshu.com"
                    | "rednote.com"
                    | "www.rednote.com"
                    | "redbook.com"
                    | "www.redbook.com"
                    | "xhslink.com"
                    | "www.xhslink.com"
                    | "xhslink.cn"
                    | "www.xhslink.cn"
            )
        )
}

pub(crate) fn rednote_host(url: &Url) -> bool {
    matches!(url.host_str(), Some("rednote.com" | "www.rednote.com"))
}

pub(crate) fn xhs_page_origin(input: &str) -> Option<&'static str> {
    let mut url = Url::parse(input).ok()?;
    if url.scheme() == "http" && url.port().is_none() {
        url.set_scheme("https").ok()?;
    }
    official(&url).then(|| if rednote_host(&url) { REDNOTE_ORIGIN } else { XHS_ORIGIN })
}

pub(super) fn page_path(url: &Url) -> &str {
    let path = url.path();
    if !rednote_host(url) {
        return path;
    }
    let Some((prefix, tail)) = path.get(1..).and_then(|path| path.split_once('/')) else {
        return path;
    };
    let (language, region) = prefix.split_once('-').unwrap_or((prefix, ""));
    if language.len() == 2 && language.bytes().all(|b| b.is_ascii_lowercase())
        && (region.is_empty() || region.len() == 2 && region.bytes().all(|b| b.is_ascii_alphabetic()))
    {
        &path[path.len() - tail.len() - 1..]
    } else {
        path
    }
}

pub(super) fn check_destination(link: &Url) -> Result<(), String> {
    let path = page_path(link);
    if (rednote_host(link) || matches!(link.host_str(), Some("www.xiaohongshu.com" | "xiaohongshu.com")))
        && matches!(path.trim_end_matches('/'), "" | "/explore")
    {
        return Err(NO_NOTE.into());
    }
    if !official(link) {
        return Err("请使用小红书官方笔记链接".into());
    }
    match path.trim_start_matches('/').split('/').next() {
        Some("login") => Err(XHS_ACCESS.into()),
        Some("404") => Err(UNAVAILABLE.into()),
        Some("captcha" | "verify") => Err("小红书要求在原网页完成验证".into()),
        _ => Ok(()),
    }
}

pub(super) fn note_result(html: &str, id: &str, link: &Url) -> Result<Value, String> {
    let note = parse_xiaohongshu_html(html, id)?;
    result_from_note(&note, link)
}

pub(super) fn result_from_note(note: &Value, link: &Url) -> Result<Value, String> {
    let video = &note["video"];
    let protected = |v: &Value| {
        ["drm", "hasDrm", "has_drm", "isDrm"]
            .iter()
            .any(|k| v[*k] == true || v[*k] == 1)
    };
    let protected_stream = video["media"]["stream"]
        .as_object()
        .into_iter()
        .flat_map(|map| map.values())
        .filter_map(Value::as_array)
        .flatten()
        .any(protected);
    if protected(note) || protected(video) || protected(&video["media"]) || protected_stream {
        return Err("小红书作品受到 DRM 保护，不能下载".into());
    }
    if [note, video].iter().any(|v| {
        v["allowDownload"] == false || v["allowDownload"] == 0 || v["downloadDisabled"] == true
    }) {
        return Err("小红书原帖已关闭下载".into());
    }
    let result = convert_xiaohongshu_note_to_yt_dlp_json(note, link.as_str());
    if result["formats"].as_array().is_none_or(Vec::is_empty) {
        return Err("小红书原帖没有提供可下载的媒体地址".into());
    }
    Ok(result)
}

pub(crate) async fn inspect_xhs_share(
    network: &CloudRequestContext,
    input: &str,
    cookie: Option<&str>,
    user_agent: &str,
) -> Result<Value, String> {
    let mut link = Url::parse(input).map_err(|_| "小红书链接无效")?;
    if link.scheme() == "http" && link.port_or_known_default() == Some(80) {
        link.set_scheme("https").map_err(|_| "小红书链接无效")?;
    }
    let source_origin = xhs_page_origin(link.as_str());
    let mut network = network.clone();
    if let Some(origin) = source_origin {
        network = network.with_cookie_source(origin);
    }
    let mut requested_id = None;
    for _ in 0..=6 {
        check_destination(&link)?;
        let note_id = extract_xiaohongshu_note_id(link.as_str());
        if let Some(id) = &note_id {
            if requested_id.as_ref().is_some_and(|first| first != id) {
                return Err("小红书分享链接跳转到了另一篇笔记".into());
            }
            requested_id = Some(id.clone());
        }
        let origin = xhs_page_origin(link.as_str()).ok_or("请使用小红书官方笔记链接")?;
        let mut request = network
            .no_redirect_get(link.as_str())
            .header("Referer", origin)
            .header("User-Agent", user_agent)
            .header("Accept", "text/html,application/xhtml+xml");
        if let Some(cookie) = cookie.filter(|_| {
            source_origin == Some(origin) && note_id.is_some()
                && matches!(link.host_str(), Some("www.xiaohongshu.com" | "www.rednote.com"))
        }) {
            request = request.header("Cookie", cookie);
        }
        let response = request.send().await?;
        if response.status().is_redirection() {
            let location = response
                .headers()
                .get("Location")
                .and_then(|s| s.to_str().ok())
                .ok_or("小红书短链未返回笔记地址")?;
            link = link.join(location).map_err(|_| "小红书短链地址无效")?;
            continue;
        }
        match response.status().as_u16() {
            401 | 403 => return Err(XHS_ACCESS.into()),
            404 | 410 => return Err(UNAVAILABLE.into()),
            200 => {}
            n => return Err(format!("小红书页面返回 HTTP {n}，请稍后重试")),
        }
        let id = note_id.ok_or("分享链接未指向小红书笔记")?;
        let html = network.text(response).await?;
        return note_result(&html, &id, &link);
    }
    Err("小红书短链跳转次数过多，请分享笔记原链接".into())
}
