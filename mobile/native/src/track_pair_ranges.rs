//! A CDN can serve different cached representations for different byte offsets.
//! Qualify a fresh range source before creating parts, while keeping existing resume rules.
use super::WINDOW;
use crate::m3u8::{
    request::{validate_response, HlsClient, Validators},
    resume::journal_path,
};
use std::{io::ErrorKind, path::Path};
use tokio::fs;

pub(super) async fn fresh(path: &Path) -> Result<bool, String> {
    // A prior, non-ranged response may already occupy the track path. Retrying a whole
    // response replaces it atomically. A range journal always takes the strict resume path.
    match fs::symlink_metadata(journal_path(path)).await {
        Ok(_) => Ok(false),
        Err(error) if error.kind() == ErrorKind::NotFound => Ok(true),
        Err(_) => Err("无法检查音视频恢复状态".into()),
    }
}

async fn probe(
    http: &HlsClient,
    url: &str,
    position: u64,
    total: u64,
) -> Result<Validators, String> {
    let range = Some((1, Some(position)));
    let (response, _active) = http.send(reqwest::Method::GET, url, range).await?;
    validate_response(&response, range, 1)?;
    let observed_total = response
        .headers()
        .get(reqwest::header::CONTENT_RANGE)
        .and_then(|h| h.to_str().ok())
        .and_then(|h| h.split_once('/'))
        .and_then(|(_, size)| size.parse::<u64>().ok());
    if observed_total != Some(total) {
        return Err("REMOTE_CHANGED:音视频不同位置返回的完整长度已变化".into());
    }
    Ok(Validators::from_response(&response))
}

pub(super) async fn stable(
    http: &HlsClient,
    url: &str,
    start: &Validators,
    total: u64,
) -> Result<bool, String> {
    let matches = |v: &Validators| v.etag == start.etag && v.last_modified == start.last_modified;
    if matches(&probe(http, url, WINDOW, total).await?) {
        return Ok(true);
    }
    // Recheck the same position. A changing first byte is an ordinary remote change.
    // Stable byte zero but conflicting offsets disqualify this origin for range assembly.
    if !matches(&probe(http, url, 0, total).await?) {
        return Err("REMOTE_CHANGED:音视频来源在探测过程中发生变化".into());
    }
    Ok(false)
}
