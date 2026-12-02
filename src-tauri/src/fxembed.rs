//! Credential-free lookup. The provider receives only the numeric ID of an X post.
use crate::models::{AppSettings, MediaFormat, MediaProbeResult, MediaType};
use serde_json::Value;
use std::collections::HashSet;
use url::Url;

mod formats;
#[cfg(test)]
mod tests;

const MAX_RESPONSE: usize = 1024 * 1024;

fn endpoint(post_id: &str) -> Result<Url, String> {
    if post_id.is_empty()
        || post_id.len() > 20
        || post_id.starts_with('0')
        || !post_id.bytes().all(|b| b.is_ascii_digit())
    {
        return Err("请输入包含有效帖子编号的 X 原帖链接".into());
    }
    Url::parse(&format!("https://api.fxtwitter.com/status/{post_id}"))
        .map_err(|_| "无法构造 FxEmbed 公开查询地址".into())
}

pub(super) async fn probe(
    post_id: &str,
    settings: &AppSettings,
) -> Result<MediaProbeResult, String> {
    let url = endpoint(post_id)?;
    let client = crate::media::metadata_client(settings, url.as_str())?;
    let json = request(&client, url).await?;
    parse(&json, post_id)
}

/// The enclosing probe owns the proxy, timeout, bandwidth accounting and cancellation.
pub(crate) async fn through_proxy(
    page: &str,
    proxy: &str,
) -> Option<Result<(MediaProbeResult, Value), String>> {
    let post_id = post_id(page)?;
    Some(async {
        let client = reqwest::Client::builder().no_proxy()
            .proxy(reqwest::Proxy::all(proxy).map_err(|_| "FxEmbed 代理配置无效")?)
            .timeout(std::time::Duration::from_secs(10))
            .redirect(reqwest::redirect::Policy::none())
            .build().map_err(|_| "无法创建 FxEmbed 查询连接")?;
        let json = request(&client, endpoint(&post_id)?).await?;
        let result = parse(&json, &post_id)?;
        let tweet = &json["tweet"];
        let date = tweet["created_timestamp"].as_u64().filter(|s|*s<=253402300799)
            .and_then(|s|crate::format_unix_seconds(s).get(..10).map(|v|v.replace('-',"")));
        let metadata=serde_json::json!({"id":post_id,"title":result.title,"uploader":tweet["author"]["name"].as_str(),
            "channel":tweet["author"]["screen_name"].as_str(),"upload_date":date});
        Ok((result,metadata))
    }.await)
}

fn post_id(page: &str) -> Option<String> {
    let url = Url::parse(page).ok()?;
    if !matches!(url.scheme(), "https" | "http")
        || !url.username().is_empty()
        || url.password().is_some()
        || url.port().is_some()
        || !matches!(
            url.host_str()?,
            "x.com"
                | "www.x.com"
                | "mobile.x.com"
                | "m.x.com"
                | "twitter.com"
                | "www.twitter.com"
                | "mobile.twitter.com"
                | "m.twitter.com"
        )
    {
        return None;
    }
    let parts: Vec<_> = url.path().trim_matches('/').split('/').collect();
    let parts = parts.strip_prefix(&["i", "web"]).or_else(|| {
        let user = parts.first()?;
        (!user.is_empty() && user.bytes().all(|b| b.is_ascii_alphanumeric() || b == b'_'))
            .then_some(&parts[1..])
    })?;
    match parts {
        ["status" | "statuses", id] if endpoint(id).is_ok() => Some((*id).to_owned()),
        ["status" | "statuses", id, "photo" | "video", n]
            if !n.is_empty() && n.bytes().all(|b| b.is_ascii_digit()) && endpoint(id).is_ok() =>
        {
            Some((*id).to_owned())
        }
        _ => None,
    }
}

async fn request(client: &reqwest::Client, url: Url) -> Result<Value, String> {
    let mut response = client
        .get(url)
        .header(reqwest::header::ACCEPT, "application/json")
        .header(reqwest::header::USER_AGENT, "MaobuFetch")
        .send()
        .await
        .map_err(|_| "无法连接 FxEmbed，请检查网络或代理后重试".to_string())?;
    status(response.status().as_u16())?;
    if response
        .content_length()
        .is_some_and(|n| n > MAX_RESPONSE as u64)
    {
        return Err("FxEmbed 返回的帖子信息过大".into());
    }
    let mut body = Vec::new();
    while let Some(chunk) = response
        .chunk()
        .await
        .map_err(|_| "FxEmbed 响应中断，请重试")?
    {
        if chunk.len() > MAX_RESPONSE - body.len() {
            return Err("FxEmbed 返回的帖子信息过大".into());
        }
        body.extend_from_slice(&chunk);
    }
    serde_json::from_slice(&body).map_err(|_| "FxEmbed 未返回可读取的帖子信息".into())
}

fn status(code: u16) -> Result<(), String> {
    match code {
        200 => Ok(()),
        301..=399 => Err("FxEmbed 返回了重定向，请稍后重试".into()),
        401 | 403 | 451 => Err("FxEmbed 无法访问此帖，请到 X 原帖核对查看权限".into()),
        404 | 410 => Err("FxEmbed 找不到此帖，请核对原帖链接".into()),
        429 => Err("FxEmbed 请求过于频繁，请稍后重试".into()),
        _ => Err(format!(
            "FxEmbed 暂时无法解析帖子（HTTP {code}），请稍后重试"
        )),
    }
}

fn parse(json: &Value, post_id: &str) -> Result<MediaProbeResult, String> {
    status(
        json["code"]
            .as_u64()
            .and_then(|n| u16::try_from(n).ok())
            .ok_or("FxEmbed 响应缺少状态码")?,
    )?;
    let tweet = &json["tweet"];
    if tweet["id"].as_str() != Some(post_id) {
        return Err("FxEmbed 返回的信息与所选帖子不一致，请核对原帖".into());
    }
    if tweet["author"]["protected"].as_bool() == Some(true) || tweet["tombstone"].is_object() {
        return Err("FxEmbed 无法访问此帖，请到 X 原帖核对查看权限".into());
    }
    formats::check_drm(tweet)?;
    let media = &tweet["media"];
    // 'all' preserves the post's own attachment order; 'photos' and 'videos' repeat it.
    // A quote, embedded card or a reply belongs to another item and is never traversed.
    let entries: Vec<_> = match media["all"].as_array() {
        Some(all) => all.iter().collect(),
        None => ["videos", "photos"]
            .iter()
            .filter_map(|k| media[*k].as_array())
            .flatten()
            .collect(),
    };
    let mut formats = Vec::new();
    let mut seen = HashSet::new();
    let mut duration = None;
    for (index, item) in entries.iter().take(16).enumerate() {
        let group = index + 1;
        for (rank, mut format) in formats::for_item(item, group)?.into_iter().enumerate() {
            if !format.url.as_ref().is_some_and(|u| seen.insert(u.clone())) {
                continue;
            }
            format.id = format!("fx-{group}-{}", rank + 1);
            formats.push(format);
        }
        if entries.len() == 1 {
            duration = item["duration"]
                .as_f64()
                .filter(|s| s.is_finite() && *s > 0.);
        }
    }
    // FxEmbed's adaptive rendition often has a separate audio playlist. Its progressive
    // alternatives are complete standalone choices that the desktop HTTP engine can save.
    let hls_only = formats
        .iter()
        .any(|f| f.extension.as_deref() == Some("m3u8"));
    formats.retain(|f| f.extension.as_deref() != Some("m3u8"));
    if formats.is_empty() {
        return Err(if hls_only {
            "FxEmbed 仅返回了 HLS 清单。请使用原帖的媒体解析，选择包含音视频的格式。"
        } else {
            "FxEmbed 没有返回这条帖子可下载的图片或视频"
        }
        .into());
    }
    let photos = formats.iter().filter(|f| f.image_url.is_some()).count();
    let title = tweet["text"]
        .as_str()
        .unwrap_or("")
        .split_whitespace()
        .filter(|s| !s.starts_with("https://") && !s.starts_with("http://"))
        .collect::<Vec<_>>()
        .join(" ")
        .chars()
        .take(160)
        .collect::<String>();
    Ok(MediaProbeResult {
        is_live: false,
        ffmpeg_available: false,
        title: if title.is_empty() {
            format!("X 帖子 {post_id}")
        } else {
            title
        },
        thumbnail: None,
        extractor: Some("FxEmbed".into()),
        duration,
        media_type: if photos == formats.len() {
            MediaType::Gallery
        } else if photos == 0 {
            MediaType::Video
        } else {
            MediaType::Mixed
        },
        formats,
        subtitles: vec![],
        drm: false,
        episodes: vec![],
    })
}
