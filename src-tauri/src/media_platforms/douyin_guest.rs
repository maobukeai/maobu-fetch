use reqwest::Client;
use serde_json::{json, Value};
use std::collections::HashSet;
use url::Url;
#[cfg(not(target_os = "android"))]
#[path = "douyin_guest_snapshot.rs"]
mod snapshot;
#[cfg(not(target_os = "android"))]
use {tauri::AppHandle, tokio_util::sync::CancellationToken};

pub(super) const MOBILE_UA: &str = "Mozilla/5.0 (Linux; Android 13; Mobile) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/132.0.0.0 Mobile Safari/537.36";
pub(super) const ACCESS: &str = "DOUYIN_ACCESS:抖音要求在原站确认身份或访问权限";
pub(super) const EMPTY: &str = "DOUYIN_EMPTY:抖音未提供此作品可下载的媒体";
pub(super) const NETWORK: &str = "DOUYIN_NETWORK:无法读取抖音官方页面，请检查网络后重试";
pub(super) const PLAYER_INIT: &str =
    "DOUYIN_NETWORK:无法启动抖音官方播放器，请检查系统 WebView2 组件";
pub(super) const DRM: &str = "DOUYIN_DRM:抖音标明此媒体受到 DRM 保护";
pub(super) const DENIED: &str = "DOUYIN_DENIED:作者或平台未开放此作品的下载权限";

pub(super) fn host_is(host: &str, base: &str) -> bool {
    host == base
        || host
            .strip_suffix(base)
            .is_some_and(|prefix| prefix.ends_with('.'))
}

pub(crate) fn public_media(value: &str) -> Option<&str> {
    if value.len() > 16384 {
        return None;
    }
    let url = Url::parse(value).ok()?;
    let host = url.host_str()?;
    (url.scheme() == "https"
        && url.port().is_none()
        && url.username().is_empty()
        && url.password().is_none()
        && url.fragment().is_none()
        && [
            "douyin.com",
            "iesdouyin.com",
            "douyinvod.com",
            "idouyinvod.com",
            "douyincdn.com",
            "douyinliving.com",
            "douyinpic.com",
            "byteimg.com",
            "bytecdn.cn",
            "bytecdn.com",
            "byteplusvod.com",
            "ibytedtos.com",
            "zjcdn.com",
            "snssdk.com",
            "amemv.com",
            "pstatp.com",
        ]
        .iter()
        .any(|base| host_is(host, base)))
    .then_some(value)
}

pub(super) async fn official_html(client: &Client, url: &str) -> Result<(Url, String), String> {
    let mut response = client
        .get(url)
        .header("User-Agent", MOBILE_UA)
        .header("Accept", "text/html,application/xhtml+xml")
        .send()
        .await
        .map_err(|_| NETWORK)?;
    if !response.url().host_str().is_some_and(|h| {
        host_is(h, "douyin.com")
            || host_is(h, "iesdouyin.com")
            || host_is(h, "douyinliving.com")
            || h == "webcast.amemv.com"
    }) {
        return Err(EMPTY.into());
    }
    match response.status().as_u16() {
        200 => (),
        401 | 403 => return Err(ACCESS.into()),
        404 | 410 => return Err(EMPTY.into()),
        _ => return Err(NETWORK.into()),
    }
    let final_url = response.url().clone();
    let mut bytes = Vec::new();
    while let Some(chunk) = response.chunk().await.map_err(|_| NETWORK)? {
        if bytes.len() + chunk.len() > 4 * 1024 * 1024 {
            return Err(EMPTY.into());
        }
        bytes.extend_from_slice(&chunk);
    }
    String::from_utf8(bytes)
        .map(|html| (final_url, html))
        .map_err(|_| EMPTY.into())
}

#[cfg(not(target_os = "android"))]
pub(crate) async fn fetch_douyin_public_work(
    app: &AppHandle,
    page: &str,
    id: &str,
    client: &Client,
    proxy: &str,
    cancel: &CancellationToken,
) -> Result<Value, String> {
    if !(10..=25).contains(&id.len()) || !id.bytes().all(|b| b.is_ascii_digit()) {
        return Err(EMPTY.into());
    }
    let gallery = super::is_douyin_gallery(page);
    let kind = if gallery { "note" } else { "video" };
    let share = format!("https://www.douyin.com/share/{kind}/{id}/");
    let html = tokio::select! {
        _ = cancel.cancelled() => return Err("任务已暂停".into()),
        html = official_html(client, &share) => html,
    };
    if matches!(&html, Err(error) if error.starts_with("DOUYIN_ACCESS:")) {
        return Err(ACCESS.into());
    }
    let share_item = html.ok().and_then(|(_, html)| public_share_item(&html, id));
    if let Some(item) = &share_item {
        snapshot::permissions(item)?;
        if let Some(images) = share_gallery_images(item) {
            let mut normalized = item.clone();
            normalized["images"] = Value::Array(images);
            return Ok(json!({"status_code":0,"aweme_detail":normalized}));
        }
    }
    let result = super::douyin_guest_webview::work(app, id, gallery, proxy, cancel)
        .await
        .and_then(|value| from_player(id, &value));
    let mut detail = match result {
        Err(reason) if snapshot::eligible_error(&reason) && !gallery => {
            if cancel.is_cancelled() {
                return Err("任务已暂停".into());
            }
            let Some(item) = share_item else {
                return Err(reason);
            };
            return snapshot::verified(item, id, proxy, cancel)
                .await?
                .ok_or(reason);
        }
        result => result?,
    };
    if let Some(formats) = detail["_maobu_public_formats"].as_array_mut() {
        super::douyin_guest_audio::confirm(formats, client, cancel).await?;
    }
    Ok(detail)
}

fn share_gallery_images(item: &Value) -> Option<Vec<Value>> {
    let images = item["images"]
        .as_array()
        .filter(|list| !list.is_empty())
        .or_else(|| {
            item["image_post_info"]["images"]
                .as_array()
                .filter(|list| !list.is_empty())
        })?;
    if images.len() > 300 {
        return None;
    }
    let mut normalized = Vec::with_capacity(images.len());
    for image in images {
        let candidate = image.get("display_image").unwrap_or(image);
        let url = candidate["url_list"]
            .as_array()
            .or_else(|| candidate["urlList"].as_array())?
            .iter()
            .find_map(|entry| entry.as_str().and_then(public_media))?;
        normalized.push(json!({"url_list":[url]}));
    }
    Some(normalized)
}

fn public_share_item(html: &str, id: &str) -> Option<Value> {
    let tail = html
        .split_once("window._ROUTER_DATA")?
        .1
        .trim_start()
        .strip_prefix('=')?
        .trim_start();
    let root = serde_json::Deserializer::from_str(tail)
        .into_iter::<Value>()
        .next()?
        .ok()?;
    root["loaderData"]
        .as_object()?
        .values()
        .filter_map(|v| v.pointer("/videoInfoRes/item_list")?.as_array())
        .flatten()
        .find(|v| v["aweme_id"].as_str() == Some(id))
        .cloned()
}

pub(super) fn from_player(id: &str, value: &Value) -> Result<Value, String> {
    if value["drm"] == true {
        return Err(DRM.into());
    }
    if value["denied"] == true {
        return Err(DENIED.into());
    }
    let mut formats = Vec::new();
    let mut images = Vec::new();
    let mut seen = HashSet::new();
    for entry in value["items"].as_array().into_iter().flatten().take(300) {
        let Some(url) = entry["url"].as_str().and_then(public_media) else {
            continue;
        };
        if !seen.insert(url) {
            continue;
        }
        if entry["kind"] == "image" {
            if !["avif", "webp", "jpeg", "jpg", "png", "gif"]
                .contains(&entry["ext"].as_str().unwrap_or(""))
            {
                continue;
            }
            images.push(json!({"url_list":[url]}));
            formats.push(json!({"format_id":format!("image-{}",images.len()-1),"format_note":format!("图片 {}",images.len()),
                "ext":entry["ext"],"url":url,"vcodec":"none","acodec":"none"}));
        } else if entry["kind"] == "http" {
            let label = entry["label"].as_str().unwrap_or("官方原片");
            let size = label
                .split_whitespace()
                .next()
                .and_then(|s| s.split_once('×'))
                .and_then(|(w, h)| Some((w.parse::<u32>().ok()?, h.parse::<u32>().ok()?)));
            let rate = entry["bitrate"].as_u64().unwrap_or(0);
            let (w, h) = size.unwrap_or((0, 0));
            let codec = if label.contains("H.264") {
                "h264"
            } else if label.contains("H.265") {
                "hevc"
            } else if label.contains("AV1") {
                "av1"
            } else {
                ""
            };
            let key = format!("public-{w}x{h}-{rate}-{codec}");
            if formats.iter().any(|f| f["format_id"] == key) {
                continue;
            }
            formats.push(json!({"format_id":key,"format_note":label,"ext":"mp4","url":url,
                "width":size.map(|v|v.0),"height":size.map(|v|v.1),"tbr":(rate>0).then_some(rate as f64/1000.),
                "vcodec":(!codec.is_empty()).then_some(codec),"acodec":entry.get("acodec")}));
        }
    }
    if formats.is_empty() {
        return Err(EMPTY.into());
    }
    Ok(
        json!({"status_code":0, "_maobu_public_formats":formats,"aweme_detail":{
        "aweme_id":id,"desc":value["title"].as_str().filter(|s|!s.trim().is_empty()).unwrap_or("抖音作品"),
        "create_time":value["create_time"],"author":{"nickname":value["uploader"],"sec_uid":value["uploader_id"]},
        "images":images,"video":{"duration":value["duration_ms"]}}}),
    )
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn public_media_accepts_current_douyin_cdns_and_rejects_spoofs() {
        for valid in [
            "https://v3-dy-o.zjcdn.com/video/tos/clip.mp4",
            "https://aweme.snssdk.com/aweme/v1/play/?video_id=abc",
            "https://v1.byteplusvod.com/clip.mp4",
            "https://sf1-cdn.ibytedtos.com/obj/clip.mp4",
            "https://v26.idouyinvod.com/clip.mp4",
            "https://v1.bytecdn.com/clip.mp4",
        ] {
            assert_eq!(public_media(valid), Some(valid), "expected valid: {valid}");
        }
        for invalid in [
            "http://v3-dy-o.zjcdn.com/video/clip.mp4",
            "https://zjcdn.com.evil.example/video.mp4",
            "https://snssdk.com.evil.example/play",
            "https://user@aweme.snssdk.com/play",
            "https://v3-dy-o.zjcdn.com:8443/clip.mp4",
        ] {
            assert!(public_media(invalid).is_none(), "expected rejected: {invalid}");
        }
    }

    #[test]
    fn guest_keeps_real_quality_and_rejects_nonofficial_authorities() {
        let data = json!({"items":[
          {"kind":"http","label":"1920×1080 · H.264","url":"https://v26.douyinvod.com/a","bitrate":2100000,"acodec":"aac_he_v2"},
          {"kind":"http","label":"1280×720 · H.265","url":"https://v26.douyinvod.com/b","bitrate":800000},
          {"kind":"http","label":"伪造的画质","url":"https://douyinvod.com.evil.example/bad"},
          {"kind":"image","ext":"jpg","url":"https://somebody@v26.douyinpic.com/bad"}]});
        let converted = super::super::convert_douyin_aweme_to_yt_dlp_json(
            &from_player("12345678901", &data).unwrap(),
        );
        assert_eq!(converted["formats"].as_array().unwrap().len(), 2);
        assert_eq!(converted["formats"][0]["height"], 1080);
        assert_eq!(converted["formats"][0]["acodec"], "aac_he_v2");
        assert!(converted["formats"][1]["acodec"].is_null());
        assert!(from_player("12345678901", &json!({"drm":true}))
            .unwrap_err()
            .starts_with("DOUYIN_DRM:"));
        assert!(from_player("12345678901", &json!({"denied":true}))
            .unwrap_err()
            .starts_with("DOUYIN_DENIED:"));
    }
    #[test]
    fn guest_router_data_requires_matching_requested_id() {
        let html = r#"window._ROUTER_DATA = {"loaderData":{"page":{"videoInfoRes":{"item_list":[{"aweme_id":"other"},{"aweme_id":"target","desc":"matched"}]}}}};</script>"#;
        assert_eq!(
            public_share_item(html, "target").unwrap()["desc"],
            "matched"
        );
        assert!(public_share_item(html, "absent").is_none());
    }
    #[test]
    fn share_gallery_reads_image_post_info_and_skips_untrusted_first_candidate() {
        let item = json!({
            "image_post_info": {
                "images": [
                    {"display_image": {"url_list": ["http://insecure.example/1.webp", "https://p3.douyinpic.com/img/1.webp~tplv-noop.image"]}},
                    {"url_list": ["https://p3.douyinpic.com/img/2.jpg"]}
                ]
            }
        });
        let images = share_gallery_images(&item).unwrap();
        assert_eq!(images.len(), 2);
        assert_eq!(
            images[0]["url_list"][0],
            "https://p3.douyinpic.com/img/1.webp~tplv-noop.image"
        );
        assert_eq!(images[1]["url_list"][0], "https://p3.douyinpic.com/img/2.jpg");
    }
}
