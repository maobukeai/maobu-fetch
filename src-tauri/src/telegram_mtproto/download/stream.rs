//! An attachment of unknown length can reuse only its verified full prefix.
use std::{collections::BTreeSet, io::SeekFrom, path::Path, sync::Arc, time::Instant};

use grammers_client::Client;
use tokio::{
    fs,
    io::{AsyncSeekExt, AsyncWriteExt},
    sync::Mutex,
};
use tokio_util::sync::CancellationToken;

use super::{
    checkpoint::{checkpoint_file, contiguous_prefix, state_path, verify_chunks, ResumeState},
    fetch_chunk_with_retry, open_stage, AdaptiveFloodGate, DownloadAbort, EncryptedSession,
    RateLimiter, ResolvedItem, SharedLocation, SharedManager, CHUNK_SIZE,
};

pub(super) async fn stream_unknown_size(
    manager: &SharedManager,
    client: &Client,
    session: &EncryptedSession,
    item: &ResolvedItem,
    task_id: &str,
    location: &SharedLocation,
    gate: &AdaptiveFloodGate,
    active_dc: Arc<std::sync::atomic::AtomicI32>,
    stage_path: &Path,
    stage_bytes: u64,
    mut resume: ResumeState,
    cancel: &CancellationToken,
) -> Result<u64, DownloadAbort> {
    let mut file = open_stage(stage_path).await?;
    verify_chunks(&mut file, stage_bytes, &mut resume, cancel).await?;
    let offset = contiguous_prefix(&mut resume);
    prepare_prefix(&mut file, offset).await?;
    manager
        .update_mtproto_progress(task_id, offset, 0, 0, None, 0)
        .await;

    let state_path = state_path(stage_path);
    let auth_lock = Mutex::new(BTreeSet::new());
    let limiter = RateLimiter::new();
    let result = async {
        let mut offset = offset;
        loop {
            let started = Instant::now();
            let bytes = fetch_chunk_with_retry(
                client, session, item, location, gate, offset, None, &active_dc, &auth_lock,
                cancel, None,
            )
            .await?;
            if bytes.is_empty() {
                return Ok(offset);
            }
            manager
                .limit_with_cancel(task_id, bytes.len() as u64, &limiter, cancel)
                .await;
            if cancel.is_cancelled() {
                return Err(DownloadAbort::Paused);
            }
            let length = bytes.len() as u64;
            write_chunk(&mut file, &bytes).await?;
            if length == CHUNK_SIZE {
                resume.record_chunk(offset / CHUNK_SIZE, &bytes);
                if resume.completed_chunks.len() % 4 == 0 {
                    checkpoint_file(&file, &state_path, &resume)
                        .await
                        .map_err(DownloadAbort::Failed)?;
                }
            }
            offset += length;
            let speed = (length as f64 / started.elapsed().as_secs_f64().max(0.001)) as u64;
            manager
                .update_mtproto_progress(task_id, offset, 0, speed, None, 0)
                .await;
            if length < CHUNK_SIZE {
                return Ok(offset);
            }
        }
    }
    .await;

    let saved = checkpoint_file(&file, &state_path, &resume).await;
    if cancel.is_cancelled() {
        if let Err(error) = saved {
            tracing::error!(%task_id, %error, "Telegram 分片停止检查点保存失败");
        }
        return Err(DownloadAbort::Paused);
    }
    saved.map_err(DownloadAbort::Failed)?;
    result
}

async fn prepare_prefix(file: &mut fs::File, offset: u64) -> Result<(), DownloadAbort> {
    file.set_len(offset)
        .await
        .map_err(|_| DownloadAbort::Failed("无法整理 Telegram 已校验分片".into()))?;
    file.seek(SeekFrom::Start(offset))
        .await
        .map_err(|_| DownloadAbort::Failed("无法定位 Telegram 续传位置".into()))?;
    Ok(())
}

async fn write_chunk(file: &mut fs::File, bytes: &[u8]) -> Result<(), DownloadAbort> {
    file.write_all(bytes)
        .await
        .map_err(|_| DownloadAbort::Failed("写入 Telegram 文件失败".into()))?;
    file.flush()
        .await
        .map_err(|_| DownloadAbort::Failed("刷新 Telegram 分片到磁盘失败".into()))
}
