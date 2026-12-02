//! If both original tracks already finished, remuxing their verified local bytes
//! can proceed after a signed CDN URL expires. Never use this path for a partial transfer.
use crate::m3u8::{
    request::PAUSED,
    resume::{journal_path, segment_identity, ResumeJournal},
};
use sha2::{Digest, Sha256};
use std::{io::ErrorKind, path::Path};
use tokio::{fs, io::AsyncReadExt};
use tokio_util::sync::CancellationToken;

pub(super) async fn complete(
    path: &Path,
    url: &str,
    cancel: &CancellationToken,
) -> Result<bool, String> {
    let Some(length) = ordinary_length(path).await? else {
        return Ok(false);
    };
    if length == 0 || ordinary_length(&journal_path(path)).await?.is_none() {
        return Ok(false);
    }
    let plan = super::range_plan(url, length)?;
    let journal = ResumeJournal::open(path, url, url, &plan).await?;
    if journal.live || journal.entries.len() != plan.segments.len() {
        return Ok(false);
    }
    let mut file = fs::File::open(path)
        .await
        .map_err(|_| "无法核验完整音视频原件")?;
    let mut buffer = vec![0; 256 * 1024];
    for (entry, segment) in journal.entries.iter().zip(&plan.segments) {
        let expected = segment.byte_range.map(|range| range.0).unwrap_or(0);
        if !entry.complete()
            || entry.length != expected
            || entry.identity != segment_identity(segment)
        {
            return Ok(false);
        }
        let mut hash = Sha256::new();
        let mut remaining = expected;
        while remaining > 0 {
            if cancel.is_cancelled() {
                return Err(PAUSED.into());
            }
            let read = (buffer.len() as u64).min(remaining) as usize;
            file.read_exact(&mut buffer[..read])
                .await
                .map_err(|_| "音视频原件未能通过完整长度校验")?;
            hash.update(&buffer[..read]);
            remaining -= read as u64;
        }
        if hex::encode(hash.finalize()) != entry.sha256 {
            return Ok(false);
        }
    }
    Ok(true)
}

async fn ordinary_length(path: &Path) -> Result<Option<u64>, String> {
    match fs::symlink_metadata(path).await {
        Ok(m) if m.is_file() && !m.file_type().is_symlink() => Ok(Some(m.len())),
        Err(e) if e.kind() == ErrorKind::NotFound => Ok(None),
        _ => Err("音视频恢复文件不可读或不是普通文件".into()),
    }
}
