//! Multi-TCP DC media connection pool and adaptive FLOOD_WAIT gate for Telegram MTProto.
//!
//! Inspired by `tdl-next`:
//! - Spawns up to `MAX_MEDIA_LANES` independent `grammers` `SenderPool` TCP transports sharing
//!   the same `Arc<EncryptedSession>`, eliminating single-socket bottlenecks on large files.
//! - Coordinates `FLOOD_WAIT_X` backoff globally across all lanes and temporarily steps down
//!   active worker concurrency before gradually recovering after sustained clean chunks.
use super::session_store::EncryptedSession;
use grammers_client::Client;
use grammers_mtsender::{ConnectionParams, SenderPool};
use std::{
    sync::{
        atomic::{AtomicU64, AtomicUsize, Ordering},
        Arc,
    },
    time::{Duration, Instant},
};
use tokio::task::JoinHandle;
use tokio_util::sync::CancellationToken;

/// Maximum independent TCP/MTProto media transport lanes per download task.
/// Keeps throughput high (e.g. 8 chunk workers across 4 TCP lanes) without triggering
/// Telegram's per-DC connection-count abuse thresholds.
pub(crate) const MAX_MEDIA_LANES: usize = 4;

/// Consecutive clean 512 KB chunks needed before stepping concurrency back up by 1.
pub(crate) const FLOOD_RECOVERY_CHUNKS: usize = 16;

/// Computes how many independent TCP media lanes to allocate for a requested worker count.
pub(crate) fn lane_count_for_workers(workers: usize) -> usize {
    if workers <= 1 {
        1
    } else {
        workers.min(MAX_MEDIA_LANES)
    }
}

struct SpawnedLane {
    client: Client,
    runner: JoinHandle<()>,
}

/// Manages dedicated TCP media lanes for a single MTProto download task.
/// Automatically disconnects and aborts all spawned lanes on `shutdown()` or `Drop`.
pub(crate) struct MediaSenderPool {
    fallback_client: Client,
    spawned: Vec<SpawnedLane>,
}

impl MediaSenderPool {
    pub(crate) fn new(
        control_client: Client,
        session: Arc<EncryptedSession>,
        api_id: i32,
        proxy_url: Option<String>,
        workers: usize,
    ) -> Self {
        let lanes = lane_count_for_workers(workers);
        if lanes <= 1 {
            return Self {
                fallback_client: control_client,
                spawned: Vec::new(),
            };
        }
        let mut spawned = Vec::with_capacity(lanes);
        for _ in 0..lanes {
            let mut params = ConnectionParams::default();
            params.device_model = "Maobu Fetch".into();
            params.app_version = env!("CARGO_PKG_VERSION").into();
            params.proxy_url = proxy_url.clone();
            let pool = SenderPool::with_configuration(Arc::clone(&session), api_id, params);
            let client = Client::new(pool.handle);
            let runner = tokio::spawn(async move {
                let _ = pool.runner.run().await;
            });
            spawned.push(SpawnedLane { client, runner });
        }
        Self {
            fallback_client: control_client,
            spawned,
        }
    }

    pub(crate) fn lane_count(&self) -> usize {
        if self.spawned.is_empty() {
            1
        } else {
            self.spawned.len()
        }
    }

    pub(crate) fn client_for_worker(&self, worker_idx: usize) -> Client {
        if self.spawned.is_empty() {
            self.fallback_client.clone()
        } else {
            self.spawned[worker_idx % self.spawned.len()].client.clone()
        }
    }

    pub(crate) fn shutdown(&mut self) {
        for lane in self.spawned.drain(..) {
            lane.client.disconnect();
            lane.runner.abort();
        }
    }
}

impl Drop for MediaSenderPool {
    fn drop(&mut self) {
        self.shutdown();
    }
}

/// Shared adaptive rate-limit coordinator across all workers of a download task.
pub(crate) struct AdaptiveFloodGate {
    origin: Instant,
    max_workers: usize,
    allowed_workers: AtomicUsize,
    clean_streak: AtomicUsize,
    blocked_until_ms: AtomicU64,
}

impl AdaptiveFloodGate {
    pub(crate) fn new(max_workers: usize) -> Self {
        let clamped = max_workers.max(1);
        Self {
            origin: Instant::now(),
            max_workers: clamped,
            allowed_workers: AtomicUsize::new(clamped),
            clean_streak: AtomicUsize::new(0),
            blocked_until_ms: AtomicU64::new(0),
        }
    }

    pub(crate) fn allowed_workers(&self) -> usize {
        self.allowed_workers.load(Ordering::Relaxed)
    }

    /// Records a server-mandated `FLOOD_WAIT_X`: pauses all workers until `now + wait_secs`
    /// and halves active concurrency (min 1) to avoid cascading rate-limit escalation.
    pub(crate) fn record_flood_wait(&self, wait_secs: u64) {
        let bounded = wait_secs.clamp(1, 120);
        let now_ms = self.origin.elapsed().as_millis() as u64;
        let target_ms = now_ms.saturating_add(bounded * 1000);
        self.blocked_until_ms.fetch_max(target_ms, Ordering::SeqCst);
        self.clean_streak.store(0, Ordering::Relaxed);
        let _ = self
            .allowed_workers
            .fetch_update(Ordering::SeqCst, Ordering::Relaxed, |cur| {
                Some((cur / 2).max(1))
            });
    }

    /// Records a cleanly completed chunk; gradually restores concurrency up to `max_workers`.
    pub(crate) fn record_clean_chunk(&self) {
        let cur_allowed = self.allowed_workers.load(Ordering::Relaxed);
        if cur_allowed >= self.max_workers {
            return;
        }
        let streak = self.clean_streak.fetch_add(1, Ordering::Relaxed) + 1;
        if streak >= FLOOD_RECOVERY_CHUNKS {
            self.clean_streak.store(0, Ordering::Relaxed);
            let _ = self
                .allowed_workers
                .fetch_update(Ordering::SeqCst, Ordering::Relaxed, |cur| {
                    Some((cur + 1).min(self.max_workers))
                });
        }
    }

    /// Returns `true` if the worker may proceed, or `false` if cancelled while waiting.
    pub(crate) async fn wait_turn(
        &self,
        worker_idx: usize,
        cancel: &CancellationToken,
        has_work: impl Fn() -> bool,
    ) -> bool {
        loop {
            if cancel.is_cancelled() {
                return false;
            }
            let now_ms = self.origin.elapsed().as_millis() as u64;
            let until_ms = self.blocked_until_ms.load(Ordering::SeqCst);
            if until_ms > now_ms {
                let sleep_dur = Duration::from_millis(until_ms - now_ms);
                tokio::select! {
                    _ = cancel.cancelled() => return false,
                    _ = tokio::time::sleep(sleep_dur) => continue,
                }
            }
            if worker_idx < self.allowed_workers.load(Ordering::Relaxed) {
                return true;
            }
            if !has_work() {
                return true;
            }
            tokio::select! {
                _ = cancel.cancelled() => return false,
                _ = tokio::time::sleep(Duration::from_millis(250)) => {}
            }
        }
    }
}
