use super::douyin_guest::{official_html, public_media, DRM, EMPTY};
use regex::Regex;
use serde_json::{json, Value};
use std::{
    collections::{HashMap, HashSet},
    sync::OnceLock,
};
use url::Url;

pub(super) fn share_id(url: &Url) -> Option<&str> {
    let path = url.path().trim_end_matches('/');
    let id = match url.host_str()? {
        "webcast.amemv.com" => path.strip_prefix("/douyin/webcast/reflow/")?,
        "www.iesdouyin.com" | "iesdouyin.com" | "www.douyin.com" => {
            path.strip_prefix("/share/live/")?
        }
        "douyinliving.com" | "www.douyinliving.com" => {
            path.strip_prefix("/share/live/").or_else(|| path.strip_prefix("/"))?
        }
        _ => return None,
    };
    (url.scheme() == "https"
        && url.port().is_none()
        && url.username().is_empty()
        && url.password().is_none()
        && (10..=22).contains(&id.len())
        && id.bytes().all(|c| c.is_ascii_digit()))
    .then_some(id)
}

pub(crate) async fn fetch_douyin_public_live(
    page: &str,
    client: &reqwest::Client,
) -> Result<Value, String> {
    let url = Url::parse(page).map_err(|_| EMPTY)?;
    let source = if let Some(id) = share_id(&url) {
        format!("https://webcast.amemv.com/douyin/webcast/reflow/{id}")
    } else {
        if url.scheme() != "https"
            || url.host_str() != Some("live.douyin.com")
            || url.port().is_some()
            || !url.username().is_empty()
            || url.password().is_some()
        {
            return Err(EMPTY.into());
        }
        let rid = super::extract_douyin_live_room_id(page)
            .filter(|r| r.len() <= 64 && r.bytes().all(|b| b.is_ascii_alphanumeric() || b == b'_'))
            .ok_or(EMPTY)?;
        format!("https://live.douyin.com/{rid}")
    };
    // The platform's own mobile redirect binds the web room ID to its current broadcast.
    let (canonical, html) = official_html(client, &source).await?;
    let id = share_id(&canonical).ok_or(EMPTY)?;
    let (room, texts) = flight(&html, id).ok_or(EMPTY)?;
    let mut result = room_detail(&room, &texts)?;
    let formats = result["guest_formats"].as_array_mut().ok_or(EMPTY)?;
    if let Some(best) = formats
        .iter_mut()
        .filter(|f| f["ext"] == "flv")
        .max_by_key(|f| {
            (
                f["height"].as_u64().unwrap_or(0),
                f["tbr"].as_f64().unwrap_or(0.) as u64,
            )
        })
    {
        if best["acodec"].is_null() && inspect_flv_audio(client, best).await == Some(true) {
            best["acodec"] = json!("detected");
        }
    }
    Ok(result)
}

async fn inspect_flv_audio(client: &reqwest::Client, format: &Value) -> Option<bool> {
    let url = format["url"].as_str().and_then(public_media)?;
    let mut response = client
        .get(url)
        .header("Referer", "https://live.douyin.com/")
        .timeout(std::time::Duration::from_secs(5))
        .send()
        .await
        .ok()?;
    if !response.status().is_success() || public_media(response.url().as_str()).is_none() {
        return None;
    }
    let mut header = Vec::with_capacity(9);
    while header.len() < 9 {
        let chunk = response.chunk().await.ok()??;
        let n = chunk.len().min(9 - header.len());
        header.extend_from_slice(&chunk[..n]);
    }
    (header.starts_with(b"FLV\x01")
        && header[4] & !5 == 0
        && header[4] & 1 != 0
        && header[5..] == [0, 0, 0, 9])
    .then_some(header[4] & 4 != 0)
}

fn flight(html: &str, expected: &str) -> Option<(Value, HashMap<String, Value>)> {
    static PACKET: OnceLock<Regex> = OnceLock::new();
    let re = PACKET.get_or_init(|| {
        Regex::new(r"(?s)(?:self|window)\.__rsc_f\.push\((\[.*?\])\)\s*;?\s*</script>")
            .expect("static Flight packet regex")
    });
    let mut joined = String::new();
    for cap in re.captures_iter(html) {
        let packet: Value = serde_json::from_str(cap.get(1)?.as_str()).ok()?;
        if packet[0] == 1 {
            joined.push_str(packet[1].as_str()?);
        }
    }
    let mut records = joined.as_bytes();
    let mut texts = HashMap::new();
    let mut room = None;
    while !records.is_empty() {
        if matches!(records[0], b'\n' | b'\r') {
            records = &records[1..];
            continue;
        }
        let colon = records.iter().position(|&b| b == b':')?;
        let id = std::str::from_utf8(&records[..colon]).ok()?;
        if id.is_empty() || id.len() > 12 || !id.bytes().all(|b| b.is_ascii_hexdigit()) {
            break;
        }
        records = &records[colon + 1..];
        if records.first() == Some(&b'T') {
            let comma = records.iter().position(|&b| b == b',')?;
            let length =
                usize::from_str_radix(std::str::from_utf8(&records[1..comma]).ok()?, 16).ok()?;
            records = &records[comma + 1..];
            let value = records.get(..length)?;
            if value.first() == Some(&b'{') {
                if let Ok(json) = serde_json::from_slice::<Value>(value) {
                    texts.insert(format!("${id}"), json);
                }
            }
            records = &records[length..];
        } else {
            let newline = records
                .iter()
                .position(|&b| b == b'\n')
                .unwrap_or(records.len());
            if records.first() == Some(&b'[') {
                if let Ok(element) = serde_json::from_slice::<Value>(&records[..newline]) {
                    if let Some(candidate) = element
                        .pointer("/3/data/room")
                        .filter(|r| r["idStr"].as_str().or(r["id_str"].as_str()) == Some(expected))
                    {
                        room = Some(candidate.clone());
                    }
                }
            }
            records = &records[(newline + 1).min(records.len())..];
        }
    }
    Some((room?, texts))
}

fn room_detail(room: &Value, texts: &HashMap<String, Value>) -> Result<Value, String> {
    match room["status"].as_u64() {
        Some(2) => (),
        Some(3 | 4) => return Err("DOUYIN_OFFLINE:这个抖音直播间已下播".into()),
        _ => return Err(EMPTY.into()),
    }
    let stream = &room["streamUrl"];
    let pull = &stream["liveCoreSdkData"]["pullData"];
    let encoded = &pull["streamData"];
    let inline = encoded
        .as_str()
        .and_then(|s| serde_json::from_str::<Value>(s).ok());
    let data = encoded
        .as_str()
        .and_then(|key| texts.get(key))
        .or(inline.as_ref())
        .unwrap_or(encoded);
    let mut formats = Vec::new();
    let mut seen = HashSet::new();
    let mut encrypted = false;
    if let Some(qualities) = pull.pointer("/options/qualities").and_then(Value::as_array) {
        for q in qualities.iter().take(30) {
            let Some(key) = q["sdkKey"].as_str() else {
                continue;
            };
            if q["disable"].as_u64().unwrap_or(0) != 0 || q["disable"] == true {
                continue;
            }
            let main = &data["data"][key]["main"];
            if main["enableEncryption"] == true || main["enableEncryption"].as_u64() == Some(1) {
                encrypted = true;
                continue;
            }
            let dim = q["resolution"]
                .as_str()
                .and_then(|s| s.split_once('x'))
                .and_then(|(w, h)| Some((w.parse::<u32>().ok()?, h.parse::<u32>().ok()?)));
            for (protocol, ext) in [("flv", "flv"), ("hls", "mp4")] {
                let Some(address) = main[protocol].as_str().and_then(live_media) else {
                    continue;
                };
                if !seen.insert(address.clone()) {
                    continue;
                }
                let name = q["name"].as_str().unwrap_or(key);
                let label = match dim {
                    Some((w,h)) => format!("{name} · {w}×{h} · {}",protocol.to_uppercase()),
                    None => format!("{name} · {}",protocol.to_uppercase()),
                };
                formats.push(json!({"format_id":format!("live-{protocol}-{key}"),"format":format!("{name} · {}",protocol.to_uppercase()),
                    "format_note":label, "url":address,"ext":ext,"protocol":if protocol=="hls"{"m3u8_native"}else{"https"},
                    "width":dim.map(|d|d.0),"height":dim.map(|d|d.1),"tbr":q["vBitRate"].as_u64().map(|n|n as f64/1000.),
                    "vcodec":q["vCodec"].as_str(),"acodec":q["aCodec"].as_str()}));
            }
        }
    }
    if formats.is_empty() {
        return Err(if encrypted { DRM } else { EMPTY }.into());
    }
    let date = room["startTime"]
        .as_u64()
        .or(room["createTime"].as_u64())
        .filter(|n| (1..7_258_118_400).contains(n))
        .map(|n| {
            let (year, month, day) = super::days_to_ymd((n / 86400) as i64);
            format!("{year:04}{month:02}{day:02}")
        });
    Ok(
        json!({"room_id":room["idStr"],"title":room["title"],"nickname":room.pointer("/owner/nickname"),
        "upload_date":date,"status":2,"guest_formats":formats}),
    )
}

fn live_media(address: &str) -> Option<String> {
    if let Some(address) = public_media(address) {
        return Some(address.to_owned());
    }
    let mut url = Url::parse(address).ok()?;
    if url.scheme() != "http"
        || !url.host_str().is_some_and(|h| {
            ["douyinliving.com", "douyincdn.com"]
                .iter()
                .any(|domain| super::douyin_guest::host_is(h, domain))
        })
    {
        return None;
    }
    // The official live page advertises these CDN paths over HTTP. Keep its exact signed
    // request path and query, using the same CDN's TLS listener.
    url.set_scheme("https").ok()?;
    public_media(url.as_str()).map(str::to_owned)
}

#[cfg(test)]
mod tests {
    use super::*;
    fn room() -> Value {
        json!({"status":2,"idStr":"1234567890123456","title":"直播",
          "streamUrl":{"liveCoreSdkData":{"pullData":{"streamData":"$b","options":{"qualities":[
          {"sdkKey":"origin","name":"原画","resolution":"1920x1080","vBitRate":2000000},
          {"sdkKey":"denied","disable":1},{"sdkKey":"protected"}]}}}}})
    }
    #[test]
    fn guest_flight_keeps_only_current_room_and_clear_enabled_tiers() {
        let stream = json!({"title":"直播","data":{
          "origin":{"main":{"flv":"https://test.douyincdn.com/a.flv","hls":"https://test.douyincdn.com/a.m3u8"}},
          "denied":{"main":{"flv":"https://test.douyincdn.com/no.flv"}},
          "protected":{"main":{"flv":"https://test.douyincdn.com/protected.flv","enableEncryption":true}}}}).to_string();
        let part = format!("b:T{:x},{}", stream.len(), stream);
        let record = format!("c:{}\n", json!(["$","div",null,{"data":{"room":room()}}]));
        let html = [part.as_str(), record.as_str()]
            .map(|v| format!("<script>self.__rsc_f.push({})</script>", json!([1, v])))
            .join("");
        assert!(flight(&html, "9876543210123456").is_none());
        let (mut parsed, texts) = flight(&html, "1234567890123456").unwrap();
        let data = room_detail(&parsed, &texts).unwrap();
        assert_eq!(data["guest_formats"].as_array().unwrap().len(), 2);
        assert_eq!(data["guest_formats"][0]["height"], 1080);
        parsed["status"] = json!(4);
        assert!(room_detail(&parsed, &texts)
            .unwrap_err()
            .starts_with("DOUYIN_OFFLINE:"));
    }
}
