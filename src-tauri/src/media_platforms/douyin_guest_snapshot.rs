//! Use only the full movie actually published for the requested guest work.
use super::super::{convert_douyin_aweme_to_yt_dlp_json, douyin_guest_audio, mp4_probe};
use super::{public_media, ACCESS, DENIED, DRM, EMPTY, NETWORK, PLAYER_INIT};
use serde_json::{json, Value};
use tokio_util::sync::CancellationToken;

pub(super) fn eligible_error(error: &str) -> bool {
    matches!(error, EMPTY | PLAYER_INIT)
}

const DOWNLOAD_FLAGS: &[&str] = &[
    "/aweme_control/can_download",
    "/video_control/allow_download",
    "/status/allow_download",
];

fn off(value: &Value) -> bool {
    value.is_null() || value == false || value == 0 || value == "0" || value == "false"
}

fn protected(value: &Value) -> bool {
    ["is_drm", "isDrm", "drm_info", "drmInfo", "enableEncryption"]
        .iter()
        .any(|key| !off(&value[*key]))
}

pub(super) fn permissions(item: &Value) -> Result<(), String> {
    let video = &item["video"];
    if protected(item)
        || protected(video)
        || protected(&item["play_addr"])
        || protected(&video["play_addr"])
    {
        return Err(DRM.into());
    }
    if !off(&item["prevent_download"])
        || !off(&item["video_control"]["prevent_download_type"])
        || DOWNLOAD_FLAGS
            .iter()
            .filter_map(|path| item.pointer(path))
            .any(off)
        || ["/status/is_delete", "/status/is_prohibited"]
            .iter()
            .filter_map(|path| item.pointer(path))
            .any(|v| !off(v))
    {
        return Err(DENIED.into());
    }
    let restricted = [
        "is_preview",
        "isPreview",
        "is_private",
        "private_status",
        "is_paid",
        "isPaid",
        "is_charge",
        "is_trial",
    ];
    if [item, video, &item["status"], &item["charge_info"]]
        .iter()
        .any(|node| restricted.iter().any(|key| !off(&node[*key])))
    {
        return Err(ACCESS.into());
    }
    Ok(())
}

fn candidate_duration(item: &Value, id: &str) -> Option<u64> {
    if item["aweme_id"] != id
        || item["images"]
            .as_array()
            .is_some_and(|images| !images.is_empty())
        || item
            .pointer("/image_post_info/images")
            .is_some_and(|v| !v.is_null())
    {
        return None;
    }
    // A fallback is used when the player supplied no affirmative media result of its own.
    // Require the share response to positively authorize downloading this specific work.
    if !DOWNLOAD_FLAGS
        .iter()
        .filter_map(|path| item.pointer(path))
        .any(|can| can == true || can == 1 || can == "1" || can == "true")
    {
        return None;
    }
    let video = &item["video"];
    let duration = video["duration"].as_u64().filter(|n| *n > 0)?;
    if item["duration"]
        .as_u64()
        .is_some_and(|n| n > 0 && !same_duration(n, duration))
    {
        return None;
    }
    Some(duration)
}

fn same_duration(expected: u64, actual: u64) -> bool {
    expected.abs_diff(actual) <= (expected / 100).clamp(50, 500)
}

fn verified_format(
    bytes: &[u8],
    total: u64,
    duration: u64,
    mut format: Value,
) -> Result<Option<Value>, String> {
    if mp4_probe::encrypted(bytes) {
        return Err(DRM.into());
    }
    let Some((width, height, codec)) = mp4_probe::video_track(bytes) else {
        return Ok(None);
    };
    if !mp4_probe::progressive_duration_ms(bytes, total)
        .is_some_and(|ms| same_duration(duration, ms))
        || format["filesize"]
            .as_u64()
            .is_some_and(|n| n > 0 && n != total)
    {
        return Ok(None);
    }
    format["format_note"] = format!("{width}×{height}").into();
    format["width"] = width.into();
    format["height"] = height.into();
    format["filesize"] = total.into();
    format["vcodec"] = codec.into();
    format["acodec"] = json!(mp4_probe::audio_codec(bytes));
    Ok(Some(format))
}

pub(super) async fn verified(
    item: Value,
    id: &str,
    proxy: &str,
    cancel: &CancellationToken,
) -> Result<Option<Value>, String> {
    permissions(&item)?;
    let Some(duration) = candidate_duration(&item, id) else {
        return Ok(None);
    };
    let video = &item["video"];
    for variant in video["bit_rate"]
        .as_array()
        .or_else(|| video["bitRateList"].as_array())
        .into_iter()
        .flatten()
    {
        if protected(variant) {
            return Err(DRM.into());
        }
        permissions(variant)?;
    }
    let mut detail = json!({"status_code":0, "aweme_detail":item});
    let mut converted = convert_douyin_aweme_to_yt_dlp_json(&detail);
    let Some(formats) = converted["formats"].as_array_mut() else {
        return Ok(None);
    };
    formats.sort_by_key(|f| {
        std::cmp::Reverse((
            f["height"].as_u64().unwrap_or(0),
            f["tbr"].as_f64().unwrap_or(0.) as u64,
        ))
    });
    // Keep the user's network policy and the exact first-party CDN route supplied for this file.
    let client = reqwest::Client::builder()
        .no_proxy()
        .proxy(reqwest::Proxy::all(proxy).map_err(|_| NETWORK)?)
        .referer(false)
        .redirect(reqwest::redirect::Policy::custom(|hop| {
            if hop.previous().len() <= 3 && public_media(hop.url().as_str()).is_some() {
                hop.follow()
            } else {
                hop.stop()
            }
        }))
        .build()
        .map_err(|_| NETWORK)?;
    let mut verified = Vec::new();
    let candidates: Vec<Value> = formats
        .drain(..)
        .filter(|f| f["ext"] == "mp4")
        .take(8)
        .collect();
    let mut remaining = candidates.into_iter();
    while let Some(first) = remaining.next() {
        let second = remaining.next();
        let (first, second) = tokio::select! { biased;
            _=cancel.cancelled()=>return Err("任务已暂停".into()),
            pair=async {tokio::join!(
                probe_candidate(client.clone(), Some(first), duration),
                probe_candidate(client.clone(), second, duration)
            )}=>pair,
        };
        for format in [first?, second?].into_iter().flatten() {
            if !verified
                .iter()
                .any(|existing: &Value| existing["url"] == format["url"])
            {
                verified.push(format);
            }
        }
    }
    if verified.is_empty() {
        return Ok(None);
    }
    detail["_maobu_public_formats"] = Value::Array(verified);
    Ok(Some(detail))
}

async fn probe_candidate(
    client: reqwest::Client,
    source: Option<Value>,
    duration: u64,
) -> Result<Option<Value>, String> {
    let Some(mut source) = source else {
        return Ok(None);
    };
    let Some(address) = source["url"]
        .as_str()
        .and_then(public_media)
        .map(str::to_owned)
    else {
        return Ok(None);
    };
    let Some((bytes, total, url)) = douyin_guest_audio::prefix(&client, &address, 512 * 1024).await
    else {
        return Ok(None);
    };
    source["url"] = url.into();
    verified_format(&bytes, total, duration, source)
}

#[cfg(test)]
#[path = "douyin_guest_snapshot_tests.rs"]
mod tests;
