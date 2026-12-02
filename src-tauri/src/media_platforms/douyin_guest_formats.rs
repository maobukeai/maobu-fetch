use super::{douyin_guest::public_media, native_tracks};
use serde_json::{json, Value};

pub(super) fn add_variants(video: &Value, formats: &mut Vec<Value>) {
    let Some(variants) = video
        .get("bit_rate")
        .or_else(|| video.get("bitRateList"))
        .and_then(Value::as_array)
    else {
        return;
    };
    for (index, variant) in variants.iter().take(60).enumerate() {
        if ["is_drm", "isDrm", "drmInfo", "drm_info"]
            .iter()
            .filter_map(|name| variant.get(name))
            .any(|flag| {
                !matches!(flag, Value::Null | Value::Bool(false)) && flag.as_u64() != Some(0)
            })
        {
            continue;
        }
        let Some(addr) = variant.get("play_addr").or_else(|| variant.get("playAddr")) else {
            continue;
        };
        let entries = addr
            .get("url_list")
            .or_else(|| addr.get("urlList"))
            .unwrap_or(addr)
            .as_array();
        let Some(url) = entries.into_iter().flatten().find_map(|v| {
            v.as_str()
                .or_else(|| v["src"].as_str())
                .and_then(public_media)
        }) else {
            continue;
        };
        if formats.iter().any(|f| f["url"].as_str() == Some(url)) {
            continue;
        }
        let w = addr["width"].as_u64().or(variant["width"].as_u64());
        let h = addr["height"].as_u64().or(variant["height"].as_u64());
        let rate = variant["bit_rate"].as_u64().or(variant["bitRate"].as_u64());
        let label = match (w, h) {
            (Some(w), Some(h)) => format!("{w}×{h}"),
            _ => variant["gear_name"]
                .as_str()
                .or(variant["gearName"].as_str())
                .unwrap_or("官方画质")
                .to_owned(),
        };
        let codecs = native_tracks::read(addr, Some(variant));
        formats.push(json!({"format_id":format!("rate-{index}"),"format_note":label,"ext":"mp4","url":url,
          "vcodec":codecs.video,"acodec":codecs.audio,"width":w,"height":h,"tbr":rate.map(|n|n as f64/1000.),
          "filesize":addr["data_size"].as_u64().or(addr["dataSize"].as_u64())}));
    }
}
