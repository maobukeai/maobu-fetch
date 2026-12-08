//! Multi-DC parallel 512 KB chunk downloader (inspired by `tdl-next` & `iyear/tdl`).
//!
//! Features:
//! - Dedicated Multi-TCP media sender pool (up to 4 independent TCP lanes for 1–8 chunk workers).
//! - Aligned 512 KB (`upload::GetFile`) parallel worker pool per file (1–8 workers).
//! - Automatic DC authorization export/import (`AUTH_KEY_UNREGISTERED`) & `FILE_MIGRATE_X`.
//! - Automatic single-flight `FILE_REFERENCE_EXPIRED` refresh with `noforwards` re-verification.
//! - Globally coordinated adaptive `FLOOD_WAIT_X` backoff and gradual concurrency recovery.
//! - Crash-safe chunk bitmap persistence (`.lumaget` + `.lumaget.state`) for exact resume.
//! - Real-time task progress, global + per-task speed limits, pause/cancel, and atomic publish.
use super::{
    inspect::{self, ResolvedItem},
    pool::{AdaptiveFloodGate, MediaSenderPool},
    session_store::EncryptedSession,
};
use crate::manager::SharedManager;
use crate::models::DownloadTask;
use grammers_client::Client;
use grammers_mtsender::InvocationError;
use grammers_tl_types as tl;
use serde::{Deserialize, Serialize};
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
    sync::{Mutex, RwLock},
};
use tokio_util::sync::CancellationToken;

/// Telegram MTProto max chunk size (512 KB, must be divisible by 4 KB).
pub(crate) const CHUNK_SIZE: u64 = 512 * 1024;
pub(crate) const MAX_WORKERS: usize = 8;
const FILE_MIGRATE_CODE: i32 = 303;

#[derive(Debug, Clone, PartialEq, Eq)]
pub(crate) struct ChunkSpec {
    pub index: u64,
    pub offset: u64,
    pub expected_len: u64,
}

#[derive(Debug, Clone, Default, Serialize, Deserialize)]
pub(crate) struct ResumeState {
    pub total_bytes: u64,
    pub chunk_size: u64,
    pub completed_chunks: BTreeSet<u64>,
}

/// Computes aligned 512 KB chunk slices for parallel DC fetching.
pub(crate) fn plan_chunks(total_bytes: u64, chunk_size: u64) -> Vec<ChunkSpec> {
    if total_bytes == 0 || chunk_size == 0 {
        return Vec::new();
    }
    let count = total_bytes.div_ceil(chunk_size);
    (0..count)
        .map(|index| {
            let offset = index * chunk_size;
            let expected_len = (total_bytes - offset).min(chunk_size);
            ChunkSpec {
                index,
                offset,
                expected_len,
            }
        })
        .collect()
}

pub(crate) fn remaining_chunks(plan: &[ChunkSpec], state: &ResumeState) -> Vec<ChunkSpec> {
    plan.iter()
        .filter(|spec| !state.completed_chunks.contains(&spec.index))
        .cloned()
        .collect()
}

pub(crate) fn effective_workers(requested: usize, chunk_count: usize) -> usize {
    let clamped = requested.clamp(1, MAX_WORKERS);
    clamped.min(chunk_count.max(1))
}

pub(crate) async fn start_download_task(
    manager: SharedManager,
    client: Client,
    session: Arc<EncryptedSession>,
    api_id: i32,
    proxy_url: Option<String>,
    item: ResolvedItem,
    custom_filename: Option<String>,
    connections: Option<usize>,
    per_task_speed_limit: Option<u64>,
) -> Result<DownloadTask, String> {
    let filename = custom_filename
        .as_deref()
        .map(crate::manager::safe_name)
        .filter(|s| !s.is_empty())
        .unwrap_or_else(|| item.filename.clone());
    let plan = plan_chunks(item.bytes, CHUNK_SIZE);
    let workers = effective_workers(connections.unwrap_or(4), plan.len());
    let (task, cancel, stage_path) = manager
        .begin_mtproto_task(
            &item.message_url,
            &filename,
            item.bytes,
            workers as u32,
            per_task_speed_limit.unwrap_or(0),
        )
        .await?;

    let task_id = task.id.clone();
    let mgr_bg = Arc::clone(&manager);
    tauri::async_runtime::spawn(async move {
        let result = run_parallel_download(
            Arc::clone(&mgr_bg),
            client,
            session,
            api_id,
            proxy_url,
            task_id.clone(),
            item,
            stage_path.clone(),
            workers,
            cancel.clone(),
        )
        .await;
        match result {
            Ok(final_bytes) => {
                if let Err(err) = mgr_bg.finish_mtproto_task(&task_id, &stage_path, final_bytes).await {
                    mgr_bg.fail_mtproto_task(&task_id, &err).await;
                }
            }
            Err(DownloadAbort::Paused) => {
                mgr_bg.release_mtproto_worker(&task_id).await;
            }
            Err(DownloadAbort::Failed(msg)) => {
                mgr_bg.fail_mtproto_task(&task_id, &msg).await;
            }
        }
    });

    Ok(task)
}

enum DownloadAbort {
    Paused,
    Failed(String),
}

struct SharedLocation {
    current: RwLock<(u64, tl::enums::InputFileLocation)>,
    refresh_lock: Mutex<()>,
    refreshes: AtomicUsize,
}

impl SharedLocation {
    fn new(loc: tl::enums::InputFileLocation) -> Self {
        Self {
            current: RwLock::new((0, loc)),
            refresh_lock: Mutex::new(()),
            refreshes: AtomicUsize::new(0),
        }
    }

    async fn snapshot(&self) -> (u64, tl::enums::InputFileLocation) {
        self.current.read().await.clone()
    }

    async fn refresh_if_stale(
        &self,
        seen_gen: u64,
        control_client: &Client,
        session: &EncryptedSession,
        item: &ResolvedItem,
        active_dc: &AtomicI32,
    ) -> Result<(), String> {
        let _guard = self.refresh_lock.lock().await;
        {
            let cur = self.current.read().await;
            if cur.0 > seen_gen {
                return Ok(());
            }
        }
        if self.refreshes.load(Ordering::Relaxed) >= 4 {
            return Err("Telegram 文件引用多次过期，请重新解析消息后继续下载".into());
        }
        let (fresh_loc, fresh_dc) = inspect::refresh_item_location(control_client, session, item).await?;
        if let Some(dc) = fresh_dc {
            active_dc.store(dc, Ordering::Relaxed);
        }
        let mut w = self.current.write().await;
        w.0 = w.0.saturating_add(1);
        w.1 = fresh_loc;
        self.refreshes.fetch_add(1, Ordering::Relaxed);
        tracing::info!(message_id = item.message_id, "refreshed expired telegram file_reference");
        Ok(())
    }
}

async fn run_parallel_download(
    manager: SharedManager,
    control_client: Client,
    session: Arc<EncryptedSession>,
    api_id: i32,
    proxy_url: Option<String>,
    task_id: String,
    item: ResolvedItem,
    stage_path: PathBuf,
    workers: usize,
    cancel: CancellationToken,
) -> Result<u64, DownloadAbort> {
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

    let state_path = stage_path.with_extension("lumaget.state");
    let total_bytes = item.bytes;
    let active_dc = Arc::new(AtomicI32::new(item.dc_id.unwrap_or(2)));
    let shared_loc = Arc::new(SharedLocation::new(item.location.clone()));
    let flood_gate = Arc::new(AdaptiveFloodGate::new(workers));
    let item_arc = Arc::new(item);

    // Unknown-size fallback: sequential streaming fetch until short chunk.
    if total_bytes == 0 {
        return stream_unknown_size(
            &manager,
            &control_client,
            &session,
            &item_arc,
            &task_id,
            &shared_loc,
            &flood_gate,
            active_dc,
            &stage_path,
            &cancel,
        )
        .await;
    }

    // 仅当暂存分片文件已存在且长度精确匹配 total_bytes 时才复用断点状态，防止状态文件残留导致全零损坏文件
    let stage_ready_for_resume = tokio::fs::metadata(&stage_path)
        .await
        .map(|m| m.is_file() && m.len() == total_bytes)
        .unwrap_or(false);
    let resume = if stage_ready_for_resume {
        load_resume_state(&state_path, total_bytes).await
    } else {
        let _ = fs::remove_file(&state_path).await;
        ResumeState::default()
    };
    let plan = plan_chunks(total_bytes, CHUNK_SIZE);
    let pending = remaining_chunks(&plan, &resume);
    let pending_count = Arc::new(AtomicUsize::new(pending.len()));

    let file = OpenOptions::new()
        .create(true)
        .read(true)
        .write(true)
        .truncate(!stage_ready_for_resume)
        .open(&stage_path)
        .await
        .map_err(|_| DownloadAbort::Failed("无法打开 Telegram 临时分片文件".into()))?;
    if !stage_ready_for_resume {
        file.set_len(total_bytes)
            .await
            .map_err(|_| DownloadAbort::Failed("无法预分配下载文件空间，请检查剩余存储空间".into()))?;
    }

    // Spawn dedicated Multi-TCP media lanes sharing the same encrypted session.
    let mut media_pool = MediaSenderPool::new(
        control_client.clone(),
        Arc::clone(&session),
        api_id,
        proxy_url,
        workers,
    );
    tracing::info!(
        task_id = %task_id,
        workers,
        tcp_lanes = media_pool.lane_count(),
        "starting telegram mtproto multi-tcp download"
    );

    let initial_done: u64 = plan
        .iter()
        .filter(|c| resume.completed_chunks.contains(&c.index))
        .map(|c| c.expected_len)
        .sum();
    let downloaded = Arc::new(AtomicU64::new(initial_done));
    let queue = Arc::new(Mutex::new(std::collections::VecDeque::from(pending)));
    let file = Arc::new(Mutex::new(file));
    let resume_arc = Arc::new(Mutex::new(resume));
    let auth_lock = Arc::new(Mutex::new(BTreeSet::<i32>::new()));
    let limiter = Arc::new(Mutex::new(TokenBucket::new()));
    let error_slot: Arc<Mutex<Option<String>>> = Arc::new(Mutex::new(None));

    // Progress reporter task (every 400ms).
    let prog_mgr = Arc::clone(&manager);
    let prog_id = task_id.clone();
    let prog_done = Arc::clone(&downloaded);
    let prog_cancel = cancel.clone();
    let active_workers = Arc::new(AtomicU64::new(workers as u64));
    let prog_workers = Arc::clone(&active_workers);
    let prog_gate = Arc::clone(&flood_gate);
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
                    let live = prog_workers
                        .load(Ordering::Relaxed)
                        .min(prog_gate.allowed_workers() as u64) as u8;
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
        let media_client = media_pool.client_for_worker(worker_idx);
        let ctrl_client = control_client.clone();
        let sess = Arc::clone(&session);
        let itm = Arc::clone(&item_arc);
        let loc = Arc::clone(&shared_loc);
        let gate = Arc::clone(&flood_gate);
        let dc = Arc::clone(&active_dc);
        let f = Arc::clone(&file);
        let done = Arc::clone(&downloaded);
        let res_state = Arc::clone(&resume_arc);
        let st_path = state_path.clone();
        let tok = cancel.clone();
        let err_slot = Arc::clone(&error_slot);
        let auth = Arc::clone(&auth_lock);
        let mgr = Arc::clone(&manager);
        let tid = task_id.clone();
        let lim = Arc::clone(&limiter);
        let aw = Arc::clone(&active_workers);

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
                // 循环拉取直到精确收满 spec.expected_len，防止 Telegram 返回短片造成零字节空洞或超长片越界覆盖
                let expected = spec.expected_len as usize;
                let mut collected = Vec::with_capacity(expected);
                let mut chunk_abort: Option<DownloadAbort> = None;
                while collected.len() < expected {
                    let cur_offset = spec.offset + collected.len() as u64;
                    let remaining = expected - collected.len();
                    match fetch_chunk_with_retry(
                        &media_client,
                        &ctrl_client,
                        &sess,
                        &itm,
                        &loc,
                        &gate,
                        cur_offset,
                        remaining as i32,
                        &dc,
                        &auth,
                        &tok,
                    )
                    .await
                    {
                        Ok(mut part) => {
                            if part.is_empty() {
                                chunk_abort = Some(DownloadAbort::Failed(
                                    "Telegram 返回了不完整或空数据分片，请重试".into(),
                                ));
                                break;
                            }
                            if part.len() > remaining {
                                part.truncate(remaining);
                            }
                            let limit_bps = mgr.effective_mtproto_speed_limit(&tid).await;
                            if limit_bps > 0 {
                                let wait = lim.lock().await.consume(part.len() as u64, limit_bps);
                                if !wait.is_zero() {
                                    tokio::select! {
                                        _ = tok.cancelled() => {
                                            chunk_abort = Some(DownloadAbort::Paused);
                                            break;
                                        }
                                        _ = tokio::time::sleep(wait) => {}
                                    }
                                }
                            }
                            collected.extend_from_slice(&part);
                        }
                        Err(err) => {
                            chunk_abort = Some(err);
                            break;
                        }
                    }
                }
                match chunk_abort {
                    None => {
                        if collected.len() != expected {
                            *err_slot.lock().await = Some("Telegram 分片长度校验失败，请重试".into());
                            break;
                        }
                        {
                            let mut guard = f.lock().await;
                            if guard.seek(SeekFrom::Start(spec.offset)).await.is_err()
                                || guard.write_all(&collected).await.is_err()
                            {
                                *err_slot.lock().await = Some("写入 Telegram 分片到磁盘失败".into());
                                break;
                            }
                        }
                        gate.record_clean_chunk();
                        done.fetch_add(collected.len() as u64, Ordering::Relaxed);
                        {
                            let mut rs = res_state.lock().await;
                            rs.completed_chunks.insert(spec.index);
                            if rs.completed_chunks.len() % 4 == 0 {
                                let _ = save_resume_state(&st_path, &rs).await;
                            }
                        }
                    }
                    Some(DownloadAbort::Paused) => break,
                    Some(DownloadAbort::Failed(msg)) => {
                        *err_slot.lock().await = Some(msg);
                        break;
                    }
                }
            }
            aw.fetch_sub(1, Ordering::Relaxed);
        }));
    }

    for h in handles {
        let _ = h.await;
    }
    reporter.abort();
    media_pool.shutdown();

    // Persist latest chunk bitmap before inspecting outcome.
    {
        let rs = resume_arc.lock().await;
        let _ = save_resume_state(&state_path, &rs).await;
    }

    if cancel.is_cancelled() {
        return Err(DownloadAbort::Paused);
    }
    if let Some(err) = error_slot.lock().await.take() {
        return Err(DownloadAbort::Failed(err));
    }

    let final_completed = resume_arc.lock().await.completed_chunks.len();
    if final_completed != plan.len() {
        return Err(DownloadAbort::Failed(
            "部分 Telegram 分片未完成，请重新从 Telegram MTProto 面板发起下载".into(),
        ));
    }
    {
        let guard = file.lock().await;
        guard
            .sync_all()
            .await
            .map_err(|_| DownloadAbort::Failed("同步完整文件到磁盘失败".into()))?;
    }
    let _ = fs::remove_file(&state_path).await;
    Ok(total_bytes)
}

async fn stream_unknown_size(
    manager: &SharedManager,
    control_client: &Client,
    session: &EncryptedSession,
    item: &ResolvedItem,
    task_id: &str,
    shared_loc: &SharedLocation,
    flood_gate: &AdaptiveFloodGate,
    active_dc: Arc<AtomicI32>,
    stage_path: &Path,
    cancel: &CancellationToken,
) -> Result<u64, DownloadAbort> {
    let mut file = OpenOptions::new()
        .create(true)
        .write(true)
        .truncate(true)
        .open(stage_path)
        .await
        .map_err(|_| DownloadAbort::Failed("无法创建临时下载文件".into()))?;
    let auth_lock = Arc::new(Mutex::new(BTreeSet::<i32>::new()));
    let mut limiter = TokenBucket::new();
    let mut offset = 0u64;
    loop {
        if cancel.is_cancelled() {
            return Err(DownloadAbort::Paused);
        }
        let bytes = fetch_chunk_with_retry(
            control_client,
            control_client,
            session,
            item,
            shared_loc,
            flood_gate,
            offset,
            CHUNK_SIZE as i32,
            &active_dc,
            &auth_lock,
            cancel,
        )
        .await?;
        if bytes.is_empty() {
            break;
        }
        let limit_bps = manager.effective_mtproto_speed_limit(task_id).await;
        if limit_bps > 0 {
            let wait = limiter.consume(bytes.len() as u64, limit_bps);
            if !wait.is_zero() {
                tokio::select! {
                    _ = cancel.cancelled() => return Err(DownloadAbort::Paused),
                    _ = tokio::time::sleep(wait) => {}
                }
            }
        }
        file.write_all(&bytes)
            .await
            .map_err(|_| DownloadAbort::Failed("写入 Telegram 文件失败".into()))?;
        offset += bytes.len() as u64;
        manager
            .update_mtproto_progress(task_id, offset, 0, 0, None, 1)
            .await;
        if (bytes.len() as u64) < CHUNK_SIZE {
            break;
        }
    }
    file.sync_all()
        .await
        .map_err(|_| DownloadAbort::Failed("同步文件失败".into()))?;
    Ok(offset)
}

#[allow(clippy::too_many_arguments)]
async fn fetch_chunk_with_retry(
    media_client: &Client,
    control_client: &Client,
    session: &EncryptedSession,
    item: &ResolvedItem,
    shared_loc: &SharedLocation,
    flood_gate: &AdaptiveFloodGate,
    offset: u64,
    limit: i32,
    active_dc: &AtomicI32,
    auth_copied: &Mutex<BTreeSet<i32>>,
    cancel: &CancellationToken,
) -> Result<Vec<u8>, DownloadAbort> {
    let aligned_limit = ((limit.max(4096) + 4095) / 4096 * 4096).min(CHUNK_SIZE as i32);

    for attempt in 0..8u32 {
        if cancel.is_cancelled() {
            return Err(DownloadAbort::Paused);
        }
        let (seen_gen, loc) = shared_loc.snapshot().await;
        let request = tl::functions::upload::GetFile {
            precise: true,
            cdn_supported: false,
            location: loc,
            offset: offset as i64,
            limit: aligned_limit,
        };
        let dc = active_dc.load(Ordering::Relaxed);
        let outcome = tokio::select! {
            _ = cancel.cancelled() => return Err(DownloadAbort::Paused),
            res = media_client.invoke_in_dc(dc, &request) => res,
        };
        match outcome {
            Ok(tl::enums::upload::File::File(f)) => return Ok(f.bytes),
            Ok(tl::enums::upload::File::CdnRedirect(_)) => {
                return Err(DownloadAbort::Failed("Telegram 返回了不支持的 CDN 重定向".into()));
            }
            Err(InvocationError::Rpc(err)) if err.name == "AUTH_KEY_UNREGISTERED" => {
                copy_auth_to_dc(control_client, dc, auth_copied)
                    .await
                    .map_err(DownloadAbort::Failed)?;
            }
            Err(InvocationError::Rpc(err)) if err.code == FILE_MIGRATE_CODE => {
                if let Some(next_dc) = err.value {
                    active_dc.store(next_dc as i32, Ordering::Relaxed);
                } else {
                    return Err(DownloadAbort::Failed("Telegram 文件 DC 迁移参数缺失".into()));
                }
            }
            Err(InvocationError::Rpc(err)) if err.name == "FLOOD_WAIT" => {
                let secs = err.value.unwrap_or(5).clamp(1, 120) as u64;
                flood_gate.record_flood_wait(secs);
                tracing::warn!(
                    wait_secs = secs,
                    allowed_workers = flood_gate.allowed_workers(),
                    "telegram mtproto FLOOD_WAIT adaptive backoff"
                );
                tokio::select! {
                    _ = cancel.cancelled() => return Err(DownloadAbort::Paused),
                    _ = tokio::time::sleep(Duration::from_secs(secs)) => {}
                }
            }
            Err(InvocationError::Rpc(err)) if err.name == "FILE_REFERENCE_EXPIRED" => {
                shared_loc
                    .refresh_if_stale(seen_gen, control_client, session, item, active_dc)
                    .await
                    .map_err(DownloadAbort::Failed)?;
            }
            Err(err) => {
                if attempt >= 5 {
                    return Err(DownloadAbort::Failed(super::redact_invocation_error(err)));
                }
                let backoff = Duration::from_millis(500 * (1u64 << attempt.min(4)));
                tokio::select! {
                    _ = cancel.cancelled() => return Err(DownloadAbort::Paused),
                    _ = tokio::time::sleep(backoff) => {}
                }
            }
        }
    }
    Err(DownloadAbort::Failed("Telegram 分片多次重试失败，请检查网络或代理".into()))
}

async fn copy_auth_to_dc(
    client: &Client,
    target_dc: i32,
    copied: &Mutex<BTreeSet<i32>>,
) -> Result<(), String> {
    let mut guard = copied.lock().await;
    if guard.contains(&target_dc) {
        return Ok(());
    }
    let tl::enums::auth::ExportedAuthorization::Authorization(exported) = client
        .invoke(&tl::functions::auth::ExportAuthorization { dc_id: target_dc })
        .await
        .map_err(super::redact_invocation_error)?;
    client
        .invoke_in_dc(
            target_dc,
            &tl::functions::auth::ImportAuthorization {
                id: exported.id,
                bytes: exported.bytes,
            },
        )
        .await
        .map_err(super::redact_invocation_error)?;
    guard.insert(target_dc);
    Ok(())
}

async fn load_resume_state(path: &Path, total_bytes: u64) -> ResumeState {
    if let Ok(raw) = fs::read_to_string(path).await {
        if let Ok(state) = serde_json::from_str::<ResumeState>(&raw) {
            if state.total_bytes == total_bytes && state.chunk_size == CHUNK_SIZE {
                return state;
            }
        }
    }
    ResumeState {
        total_bytes,
        chunk_size: CHUNK_SIZE,
        completed_chunks: BTreeSet::new(),
    }
}

async fn save_resume_state(path: &Path, state: &ResumeState) -> Result<(), String> {
    let json = serde_json::to_string(state).map_err(|_| "序列化分片进度失败".to_owned())?;
    let tmp = path.with_extension("state.tmp");
    fs::write(&tmp, json.as_bytes())
        .await
        .map_err(|_| "写入分片进度失败".to_owned())?;
    let _ = fs::rename(&tmp, path).await;
    Ok(())
}

struct TokenBucket {
    next_allowed: Instant,
}

impl TokenBucket {
    fn new() -> Self {
        Self {
            next_allowed: Instant::now(),
        }
    }

    fn consume(&mut self, bytes: u64, bytes_per_sec: u64) -> Duration {
        if bytes_per_sec == 0 || bytes == 0 {
            return Duration::ZERO;
        }
        let now = Instant::now();
        let base = self.next_allowed.max(now);
        let span = Duration::from_secs_f64(bytes as f64 / bytes_per_sec as f64);
        self.next_allowed = base + span;
        self.next_allowed.saturating_duration_since(now)
    }
}
