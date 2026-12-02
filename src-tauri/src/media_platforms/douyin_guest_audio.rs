//! Verify the selected file's own sound sample entry when the official player omits it.
use super::{douyin_guest::public_media, mp4_probe::audio_codec};
use reqwest::{header, Client};
use serde_json::Value;
use std::{collections::HashSet, time::Duration};
use tokio::task::JoinSet;
use tokio_util::sync::CancellationToken;

const LIMIT: usize = 65536;

pub(super) async fn confirm(
    formats: &mut [Value],
    client: &Client,
    cancel: &CancellationToken,
) -> Result<(), String> {
    let mut indices: Vec<usize> = (0..formats.len())
        .filter(|&i| formats[i]["ext"] == "mp4")
        .collect();
    indices.sort_by_key(|&i| {
        std::cmp::Reverse((
            formats[i]["height"].as_u64().unwrap_or(0),
            formats[i]["tbr"].as_f64().unwrap_or(0.) as u64,
        ))
    });
    let mut heights = HashSet::new();
    let mut pending = JoinSet::new();
    for i in indices {
        let f = &formats[i];
        if heights.len() >= 4 {
            break;
        }
        if !heights.insert(f["height"].as_u64()) || !f["acodec"].is_null() {
            continue;
        }
        let Some(url) = f["url"].as_str().and_then(public_media) else {
            continue;
        };
        let url = url.to_owned();
        let client = client.clone();
        pending.spawn(async move { (i, read(&client, &url).await) });
    }
    loop {
        let next = tokio::select! {
            _=cancel.cancelled()=>return Err("任务已暂停".into()),
            next=pending.join_next()=>next,
        };
        match next {
            None => break,
            Some(Ok((i, Some(codec)))) => formats[i]["acodec"] = Value::String(codec.to_owned()),
            _ => (),
        }
    }
    Ok(())
}

async fn read(client: &Client, url: &str) -> Option<&'static str> {
    let (bytes, _, _) = prefix(client, url, LIMIT).await?;
    audio_codec(&bytes)
}

pub(super) async fn prefix(
    client: &Client,
    url: &str,
    limit: usize,
) -> Option<(Vec<u8>, u64, String)> {
    let mut response = client
        .get(url)
        .header(header::RANGE, format!("bytes=0-{}", limit.checked_sub(1)?))
        .header(header::REFERER, "https://open.douyin.com/")
        .header(header::ACCEPT_ENCODING, "identity")
        .timeout(Duration::from_secs(5))
        .send()
        .await
        .ok()?;
    if response.status() != 206 || public_media(response.url().as_str()).is_none() {
        return None;
    }
    let range = response
        .headers()
        .get(header::CONTENT_RANGE)?
        .to_str()
        .ok()?
        .strip_prefix("bytes 0-")?;
    let (end, total) = range.split_once('/')?;
    let length = end.parse::<usize>().ok()?.checked_add(1)?;
    let total = total.parse::<u64>().ok()?;
    if length as u64 != total.min(limit as u64)
        || total == 0
        || response
            .content_length()
            .is_some_and(|n| n != length as u64)
    {
        return None;
    }
    let mut bytes = Vec::with_capacity(length);
    while let Some(chunk) = response.chunk().await.ok()? {
        if bytes.len() + chunk.len() > length {
            return None;
        }
        bytes.extend_from_slice(&chunk);
    }
    if bytes.len() != length {
        return None;
    }
    Some((bytes, total, response.url().as_str().to_owned()))
}

#[cfg(test)]
mod tests {
    use super::*;
    fn atom(name: &[u8; 4], payload: &[u8]) -> Vec<u8> {
        [
            ((payload.len() + 8) as u32).to_be_bytes().as_slice(),
            name,
            payload,
        ]
        .concat()
    }
    #[test]
    fn confirms_only_an_audio_handler_and_its_declared_codec() {
        let sample = atom(b"mp4a", &[0; 24]);
        let stsd = atom(
            b"stsd",
            &[[0, 0, 0, 0, 0, 0, 0, 1].as_slice(), &sample].concat(),
        );
        let minf = atom(b"minf", &atom(b"stbl", &stsd));
        let build = |handler: &[u8; 4]| {
            let hdlr = atom(b"hdlr", &[[0; 8].as_slice(), handler].concat());
            let mdia = atom(b"mdia", &[hdlr, minf.clone()].concat());
            let movie = atom(
                b"moov",
                &[atom(b"trak", &mdia), atom(b"free", &[0; 128])].concat(),
            );
            [atom(b"ftyp", b"isom"), movie].concat()
        };
        let data = build(b"soun");
        assert_eq!(audio_codec(&data[..data.len() - 64]), Some("mp4a"));
        assert_eq!(audio_codec(&build(b"vide")), None);
        assert_eq!(audio_codec(b"ftypmoovtraksounmp4a"), None);
    }
}
