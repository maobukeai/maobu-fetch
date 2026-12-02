//! Read the public UGC season directory. Stream URLs and permissions are resolved for each selection.
use reqwest::{header, Client};
use serde_json::{json, Value};
use std::{collections::HashMap, time::Duration};
use url::Url;

const VIEW: &str = "https://api.bilibili.com/x/web-interface/view";
const INCOMPLETE: &str = "B 站返回的合集目录不完整，请刷新后重试，或使用具体分集链接";
const INVALID_PART: &str = "B 站链接的分 P 编号不明确或不存在，请复制具体分 P 链接重试";

fn bvid(id: &str) -> bool {
    id.len() == 12 && id.starts_with("BV") && id.bytes().all(|c| c.is_ascii_alphanumeric())
}

fn work(url: &Url) -> Option<(&'static str, String)> {
    if !super::public_post_http::secure(url)
        || !matches!(
            url.host_str(),
            Some("www.bilibili.com" | "m.bilibili.com" | "bilibili.com")
        )
    {
        return None;
    }
    let path = url.path().strip_prefix("/video/")?;
    let id = path.strip_suffix('/').unwrap_or(path);
    if bvid(id) {
        return Some(("bvid", id.into()));
    }
    let digits = id.strip_prefix("av")?;
    if digits.starts_with('0') || !digits.bytes().all(|v| v.is_ascii_digit()) {
        return None;
    }
    let aid = digits.parse::<u64>().ok()?;
    Some(("aid", aid.to_string()))
}

fn requested_part(url: &Url) -> Result<Option<u64>, String> {
    let mut parts = url.query_pairs().filter(|(key, _)| key == "p");
    let Some((_, s)) = parts.next() else {
        return Ok(None);
    };
    if parts.next().is_some() || s.starts_with('0') || !s.bytes().all(|b| b.is_ascii_digit()) {
        return Err(INVALID_PART.into());
    }
    Ok(Some(s.parse::<u64>().map_err(|_| INVALID_PART)?))
}

pub(crate) async fn inspect(client: &Client, url: &str) -> Result<Option<Value>, String> {
    let Ok(mut page) = Url::parse(&super::normalize_bilibili_video_url(url)) else {
        return Ok(None);
    };
    page.set_fragment(None);
    let Some((key, id)) = work(&page) else {
        return Ok(None);
    };
    let part = requested_part(&page)?;
    let response = client
        .get(VIEW)
        .query(&[(key, &id)])
        .header(header::ACCEPT, "application/json")
        .header(header::REFERER, "https://www.bilibili.com/")
        .header(header::USER_AGENT, "Mozilla/5.0")
        .timeout(Duration::from_secs(10))
        .send()
        .await;
    let Ok(response) = response else {
        return Ok(None);
    };
    if response.url().origin().ascii_serialization() != "https://api.bilibili.com"
        || response.url().path() != "/x/web-interface/view"
    {
        return Ok(None);
    }
    if !response.status().is_success() {
        return Ok(None);
    }
    let Some(body) = super::public_post_http::html(response, 8 * 1024 * 1024).await else {
        return Err(INCOMPLETE.into());
    };
    let Ok(value) = serde_json::from_str::<Value>(&body) else {
        return Ok(None);
    };
    if value["code"].as_i64() != Some(0) {
        return Ok(None);
    }
    let data = &value["data"];
    let matches = match key {
        "bvid" => data["bvid"].as_str() == Some(&id),
        _ => data["aid"].as_u64() == id.parse().ok(),
    };
    if !matches {
        return Ok(None);
    }
    directory(data, part)
}

fn text<'a>(value: &'a Value, name: &str) -> Option<&'a str> {
    value[name]
        .as_str()
        .map(str::trim)
        .filter(|s| !s.is_empty())
}

fn video_id(work: &Value) -> Option<String> {
    match text(work, "bvid") {
        Some(id) => bvid(id).then(|| id.to_owned()),
        None => work["aid"]
            .as_u64()
            .filter(|aid| *aid > 0)
            .map(|aid| format!("av{aid}")),
    }
}

struct Rows {
    entries: Vec<Value>,
    cids: HashMap<u64, String>,
}

impl Rows {
    fn add(&mut self, work: &Value, root: &Value, current_cid: Option<u64>) -> Result<(), String> {
        let id = video_id(work).ok_or(INCOMPLETE)?;
        let arc = &work["arc"];
        let name = text(work, "title")
            .or_else(|| text(arc, "title"))
            .unwrap_or(&id);
        let same_work = match (text(work, "bvid"), text(root, "bvid")) {
            (Some(a), Some(b)) => a == b,
            _ => work["aid"]
                .as_u64()
                .is_some_and(|a| a > 0 && Some(a) == root["aid"].as_u64()),
        };
        let pages = work["pages"].as_array().filter(|p| !p.is_empty());
        let count = pages.map_or(1, Vec::len);
        if arc["videos"].as_u64().is_some_and(|n| n > count as u64) {
            return Err(INCOMPLETE.into());
        }
        let fallback = if work["page"].is_object() {
            &work["page"]
        } else {
            work
        };
        let pages = pages
            .map(Vec::as_slice)
            .unwrap_or_else(|| std::slice::from_ref(fallback));
        for p in pages {
            let cid = p["cid"].as_u64().filter(|v| *v > 0).ok_or(INCOMPLETE)?;
            let number = match p.get("page") {
                Some(v) if !v.is_null() => v.as_u64().filter(|v| *v > 0).ok_or(INCOMPLETE)?,
                _ if count == 1 => 1,
                _ => return Err(INCOMPLETE.into()),
            };
            let multipart = count > 1 || number > 1;
            let mut url = format!("https://www.bilibili.com/video/{id}");
            let mut title = name.to_owned();
            if multipart {
                url.push_str(&format!("?p={number}"));
                title.push_str(&format!(" · P{number}"));
                if let Some(part) = text(p, "part") {
                    title.push_str(" · ");
                    title.push_str(part);
                }
            }
            if let Some(old) = self.cids.insert(cid, url.clone()) {
                if old != url {
                    return Err(INCOMPLETE.into());
                }
                continue;
            }
            let mut row = json!({"_type":"url","url":url,"title":title});
            if same_work && Some(cid) == current_cid {
                row["current"] = true.into();
            }
            let duration = p["duration"]
                .as_u64()
                .or_else(|| (!multipart).then(|| arc["duration"].as_u64()).flatten());
            if let Some(seconds) = duration {
                row["duration"] = seconds.into();
            }
            self.entries.push(row);
        }
        Ok(())
    }
}

fn current_cid(data: &Value, part: Option<u64>) -> Result<Option<u64>, String> {
    let root = data["cid"].as_u64().filter(|cid| *cid > 0);
    if part.is_none() && root.is_some() {
        return Ok(root);
    }
    let Some(pages) = data["pages"].as_array() else {
        return match part {
            None => Ok(None),
            Some(1) if data["videos"].as_u64() == Some(1) && root.is_some() => Ok(root),
            _ => Err(INVALID_PART.into()),
        };
    };
    let mut matches = pages
        .iter()
        .filter(|p| p["page"].as_u64() == Some(part.unwrap_or(1)));
    let cid = matches
        .next()
        .and_then(|p| p["cid"].as_u64())
        .filter(|cid| *cid > 0);
    if matches.next().is_some() || (part.is_some() && cid.is_none()) {
        return Err(INVALID_PART.into());
    }
    Ok(cid)
}

fn directory(data: &Value, part: Option<u64>) -> Result<Option<Value>, String> {
    if data["ugc_season"].is_null() {
        return Ok(None);
    }
    let season = &data["ugc_season"];
    let sections = season["sections"].as_array().ok_or(INCOMPLETE)?;
    let mut rows = Rows {
        entries: Vec::new(),
        cids: HashMap::new(),
    };
    let current_cid = current_cid(data, part)?;
    let mut works = 0;
    for section in sections {
        let items = section["episodes"].as_array().ok_or(INCOMPLETE)?;
        works += items.len();
        for item in items {
            rows.add(item, data, current_cid)?;
        }
    }
    if works == 0
        || (part.is_some() && !rows.entries.iter().any(|row| row["current"] == true))
        || season["ep_count"]
            .as_u64()
            .is_some_and(|n| n > works as u64)
    {
        return Err(INCOMPLETE.into());
    }
    Ok(Some(
        json!({"_type":"playlist","extractor_key":"BiliBiliUgc","title":text(season,"title").or_else(||text(data,"title")).unwrap_or("B站合集"),"entries":rows.entries}),
    ))
}

#[cfg(test)]
mod tests;
