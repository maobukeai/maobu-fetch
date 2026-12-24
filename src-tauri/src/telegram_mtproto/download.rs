//! Multi-DC parallel 512 KB chunk downloader (inspired by `tdl-next` & `iyear/tdl`).
//!
//! Features:
//! - Aligned 512 KB (`upload::GetFile`) requests multiplexed over the authorized per-DC transport.
//! - Automatic DC authorization export/import (`AUTH_KEY_UNREGISTERED`) & `FILE_MIGRATE_X`.
//! - Automatic single-flight `FILE_REFERENCE_EXPIRED` refresh with `noforwards` re-verification.
//! - Globally coordinated adaptive `FLOOD_WAIT_X` backoff and gradual concurrency recovery.
//! - Crash-safe chunk bitmap persistence (`.lumaget` + `.lumaget.state`) for exact resume.
//! - Real-time task progress, global + per-task speed limits, pause/cancel, and atomic publish.
use super::{
    attachment_identity::AttachmentIdentity, inspect::ResolvedItem, pool::AdaptiveFloodGate,
    session_store::EncryptedSession,
};
use crate::manager::{RateLimiter, SharedManager};
use crate::models::DownloadTask;
use grammers_client::Client;
use grammers_session::Session;
use std::{
    collections::BTreeSet,
    io::SeekFrom,
    path::{Path, PathBuf},
    sync::{
        atomic::{AtomicI32, AtomicU64, AtomicUsize, Ordering},
        Arc,
    },
    time::{Duration, Instant},
};
use tokio::{
    fs::{self, OpenOptions},
    io::{AsyncSeekExt, AsyncWriteExt},
    sync::Mutex,
};
use tokio_util::sync::CancellationToken;

pub(crate) mod checkpoint;
mod request;
mod stream;

use checkpoint::{
    checkpoint, checkpoint_file, plan_chunks, remaining_chunks, stage_length, state_path,
    verify_chunks, ResumeState,
};
use request::{await_control_rpc, fetch_chunk_with_retry, SharedLocation};
use stream::stream_unknown_size;

/// Telegram MTProto max chunk size (512 KB, must be divisible by 4 KB).
pub(crate) const CHUNK_SIZE: u64 = 512 * 1024;
pub(crate) const MAX_WORKERS: usize = 8;

pub(crate) fn effective_workers(requested: usize, chunk_count: usize) -> usize {
    let clamped = requested.clamp(1, MAX_WORKERS);
    clamped.min(chunk_count.max(1))
}

pub(crate) async fn queue_download_task(
    manager: &SharedManager,
    item: ResolvedItem,
    custom_filename: Option<&str>,
    connections: Option<usize>,
    per_task_speed_limit: Option<u64>,
) -> Result<DownloadTask, String> {
    let filename = custom_filename
        .map(crate::manager::safe_name)
        .filter(|s| !s.is_empty())
        .unwrap_or_else(|| item.filename.clone());
    let chunk_count = usize::try_from(item.bytes.div_ceil(CHUNK_SIZE)).unwrap_or(usize::MAX);
    let workers = effective_workers(connections.unwrap_or(4), chunk_count);
    let identity = AttachmentIdentity::extract(&item)?;
    manager
        .queue_mtproto_task(
            &item.message_url,
            &filename,
            item.bytes,
            workers as u32,
            per_task_speed_limit.unwrap_or(0),
            identity,
        )
        .await
}

/// The queue stores only a stable attachment identity. Resolve permissions and
/// file references using the current session when a worker slot becomes free.
pub(crate) async fn transfer(
    manager: &SharedManager,
    task: &DownloadTask,
    stage_path: PathBuf,
    state: ResumeState,
    cancel: &CancellationToken,
) -> Result<Option<u64>, String> {
    let result = async {
        let (client, session) = await_control_rpc(
            cancel,
            super::connection_for_resume(manager),
            "连接 Telegram 会话超时，请检查网络或代理后重试",
        )
        .await?;
        let item = await_control_rpc(
            cancel,
            state.identity.resolve(&client, &session, &task.url),
            "重新确认 Telegram 附件超时，请检查网络或代理后重试",
        )
        .await?;
        let workers = effective_workers(
            task.connection_count as usize,
            usize::try_from(task.total_bytes.div_ceil(CHUNK_SIZE)).unwrap_or(usize::MAX),
        );
        run_parallel_download(
            manager.clone(),
            client,
            session,
            task.id.clone(),
            item,
            stage_path,
            state,
            workers,
            cancel.clone(),
        )
        .await
    }
    .await;
    match result {
        Ok(bytes) => Ok(Some(bytes)),
        Err(DownloadAbort::Paused) => Ok(None),
        Err(DownloadAbort::Failed(error)) => Err(error),
    }
}

#[derive(Debug)]
enum DownloadAbort {
    Paused,
    Failed(String),
}

async fn run_parallel_download(
    manager: SharedManager,
    client: Client,
    session: Arc<EncryptedSession>,
    task_id: String,
    item: ResolvedItem,
    stage_path: PathBuf,
    mut resume: ResumeState,
    workers: usize,
    cancel: CancellationToken,
) -> Result<u64, DownloadAbort> {
    let existing_stage_len = stage_length(&stage_path)
        .await
        .map_err(DownloadAbort::Failed)?;
    if let Some(embedded) = item.embedded_bytes {
        let mut f = OpenOptions::new()
            .create(true)
            .write(true)
            .truncate(true)
            .open(&stage_path)
            .await
            .map_err(|_| DownloadAbort::Failed("无法创建临时下载文件".into()))?;
        f.write_all(&embedded)
            .await
            .map_err(|_| DownloadAbort::Failed("写入 Telegram 图片失败".into()))?;
        f.sync_all()
            .await
            .map_err(|_| DownloadAbort::Failed("同步磁盘失败".into()))?;
        return Ok(embedded.len() as u64);
    }

    let state_path = state_path(&stage_path);
    let total_bytes = item.bytes;
    let initial_dc = match item.dc_id {
        Some(dc) => dc,
        None => session.home_dc_id().map_err(|_| {
            DownloadAbort::Failed("无法读取 Telegram 登录数据中心，请重新登录".into())
        })?,
    };
    let active_dc = Arc::new(AtomicI32::new(initial_dc));
    let shared_loc = Arc::new(SharedLocation::new(item.location.clone()));
    let flood_gate = Arc::new(AdaptiveFloodGate::new(workers));
    let item_arc = Arc::new(item);

    // Unknown-size fallback: sequential streaming fetch until short chunk.
    if total_bytes == 0 {
        return stream_unknown_size(
            &manager,
            &client,
            &session,
            &item_arc,
            &task_id,
            &shared_loc,
            &flood_gate,
            active_dc,
            &stage_path,
            existing_stage_len.unwrap_or(0),
            resume,
            &cancel,
        )
        .await;
    }

    let mut file = open_stage(&stage_path).await?;
    verify_chunks(
        &mut file,
        existing_stage_len.unwrap_or(0),
        &mut resume,
        &cancel,
    )
    .await?;
    let plan = plan_chunks(total_bytes, CHUNK_SIZE);
    let pending = remaining_chunks(&plan, &resume);
    let pending_count = Arc::new(AtomicUsize::new(pending.len()));

    if existing_stage_len != Some(total_bytes) {
        file.set_len(total_bytes).await.map_err(|_| {
            DownloadAbort::Failed("无法预分配下载文件空间，请检查剩余存储空间".into())
        })?;
    }
    checkpoint_file(&file, &state_path, &resume)
        .await
        .map_err(DownloadAbort::Failed)?;
    let file = Arc::new(Mutex::new(file));

    tracing::info!(
        task_id = %task_id,
        workers,
        "starting telegram mtproto parallel chunk download"
    );

    let initial_done: u64 = plan
        .iter()
        .filter(|c| resume.completed_chunks.contains_key(&c.index))
        .map(|c| c.expected_len)
        .sum();
    manager
        .update_mtproto_progress(&task_id, initial_done, total_bytes, 0, None, 0)
        .await;
    let downloaded = Arc::new(AtomicU64::new(initial_done));
    let queue = Arc::new(Mutex::new(std::collections::VecDeque::from(pending)));
    let resume_arc = Arc::new(Mutex::new(resume));
    let auth_lock = Arc::new(Mutex::new(BTreeSet::<i32>::new()));
    let limiter = Arc::new(RateLimiter::new());
    let error_slot: Arc<Mutex<Option<String>>> = Arc::new(Mutex::new(None));

    // Progress reporter task (every 400ms).
    let prog_mgr = Arc::clone(&manager);
    let prog_id = task_id.clone();
    let prog_done = Arc::clone(&downloaded);
    let worker_cancel = cancel.child_token();
    let prog_cancel = worker_cancel.clone();
    let requests_in_flight = Arc::new(AtomicU64::new(0));
    let prog_workers = Arc::clone(&requests_in_flight);
    let reporter = tokio::spawn(async move {
        let mut last_bytes = prog_done.load(Ordering::Relaxed);
        let mut last_at = Instant::now();
        loop {
            tokio::select! {
                _ = prog_cancel.cancelled() => break,
                _ = tokio::time::sleep(Duration::from_millis(400)) => {
                    let now_bytes = prog_done.load(Ordering::Relaxed);
                    let elapsed = last_at.elapsed().as_secs_f64().max(0.05);
                    let speed = ((now_bytes.saturating_sub(last_bytes)) as f64 / elapsed) as u64;
                    last_bytes = now_bytes;
                    last_at = Instant::now();
                    let eta = if speed > 0 && total_bytes > now_bytes {
                        Some((total_bytes - now_bytes) / speed)
                    } else {
                        None
                    };
                    let live = prog_workers.load(Ordering::Relaxed) as u8;
                    prog_mgr
                        .update_mtproto_progress(
                            &prog_id,
                            now_bytes,
                            total_bytes,
                            speed,
                            eta,
                            live,
                        )
                        .await;
                }
            }
        }
    });

    let mut handles = Vec::with_capacity(workers);
    for worker_idx in 0..workers {
        let q = Arc::clone(&queue);
        let remain = Arc::clone(&pending_count);
        // grammers discards media-only endpoints. Clones multiplex requests without
        // opening duplicate main sessions that Telegram may detect and revoke.
        let client = client.clone();
        let sess = Arc::clone(&session);
        let itm = Arc::clone(&item_arc);
        let loc = Arc::clone(&shared_loc);
        let gate = Arc::clone(&flood_gate);
        let dc = Arc::clone(&active_dc);
        let f = Arc::clone(&file);
        let done = Arc::clone(&downloaded);
        let res_state = Arc::clone(&resume_arc);
        let st_path = state_path.clone();
        let tok = worker_cancel.clone();
        let err_slot = Arc::clone(&error_slot);
        let auth = Arc::clone(&auth_lock);
        let mgr = Arc::clone(&manager);
        let tid = task_id.clone();
        let lim = Arc::clone(&limiter);
        let inflight = Arc::clone(&requests_in_flight);

        handles.push(tokio::spawn(async move {
            loop {
                if tok.is_cancelled() || err_slot.lock().await.is_some() {
                    break;
                }
                if !gate
                    .wait_turn(worker_idx, &tok, || remain.load(Ordering::Relaxed) > 0)
                    .await
                {
                    break;
                }
                let next_chunk = { q.lock().await.pop_front() };
                let Some(spec) = next_chunk else {
                    break;
                };
                remain.fetch_sub(1, Ordering::Relaxed);
                match fetch_chunk_with_retry(
                    &client,
                    &sess,
                    &itm,
                    &loc,
                    &gate,
                    spec.offset,
                    Some(spec.expected_len),
                    &dc,
                    &auth,
                    &tok,
                    Some(&inflight),
                )
                .await
                {
                    Ok(bytes) => {
                        mgr.limit_with_cancel(&tid, bytes.len() as u64, &lim, &tok)
                            .await;
                        {
                            let mut guard = f.lock().await;
                            if tok.is_cancelled() {
                                break;
                            }
                            if guard.seek(SeekFrom::Start(spec.offset)).await.is_err()
                                || guard.write_all(&bytes).await.is_err()
                            {
                                fail_parallel_worker(
                                    &err_slot,
                                    &tok,
                                    "写入 Telegram 分片到磁盘失败".into(),
                                )
                                .await;
                                break;
                            }
                            if guard.flush().await.is_err() {
                                fail_parallel_worker(
                                    &err_slot,
                                    &tok,
                                    "刷新 Telegram 分片到磁盘失败".into(),
                                )
                                .await;
                                break;
                            }
                        }
                        gate.record_clean_chunk();
                        done.fetch_add(bytes.len() as u64, Ordering::Relaxed);
                        {
                            let mut rs = res_state.lock().await;
                            rs.record_chunk(spec.index, &bytes);
                            if rs.completed_chunks.len() % 4 == 0 {
                                if let Err(error) = checkpoint(&f, &st_path, &rs).await {
                                    fail_parallel_worker(&err_slot, &tok, error).await;
                                    break;
                                }
                            }
                        }
                    }
                    Err(DownloadAbort::Paused) => break,
                    Err(DownloadAbort::Failed(msg)) => {
                        fail_parallel_worker(&err_slot, &tok, msg).await;
                        break;
                    }
                }
            }
        }));
    }

    for h in handles {
        if h.await.is_err() {
            fail_parallel_worker(
                &error_slot,
                &worker_cancel,
                "Telegram 分片工作线程异常退出".into(),
            )
            .await;
        }
    }
    reporter.abort();
    let _ = reporter.await;

    let checkpoint_result = {
        let rs = resume_arc.lock().await;
        checkpoint(&file, &state_path, &rs).await
    };

    if cancel.is_cancelled() {
        if let Err(error) = checkpoint_result {
            tracing::error!(%task_id, %error, "Telegram 分片停止检查点保存失败");
        }
        return Err(DownloadAbort::Paused);
    }
    checkpoint_result.map_err(DownloadAbort::Failed)?;
    if let Some(err) = error_slot.lock().await.take() {
        return Err(DownloadAbort::Failed(err));
    }

    let final_completed = resume_arc.lock().await.completed_chunks.len();
    if final_completed != plan.len() {
        return Err(DownloadAbort::Failed(
            "部分 Telegram 分片未完成，可在任务列表继续下载".into(),
        ));
    }
    Ok(total_bytes)
}

async fn open_stage(path: &Path) -> Result<fs::File, DownloadAbort> {
    OpenOptions::new()
        .create(true)
        .read(true)
        .write(true)
        .truncate(false)
        .open(path)
        .await
        .map_err(|_| DownloadAbort::Failed("无法打开 Telegram 临时分片文件".into()))
}

async fn fail_parallel_worker(
    error_slot: &Mutex<Option<String>>,
    cancel: &CancellationToken,
    error: String,
) {
    error_slot.lock().await.get_or_insert(error);
    cancel.cancel();
}
