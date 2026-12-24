//! Adaptive FLOOD_WAIT gate for parallel Telegram file requests.
use std::{
    sync::atomic::{AtomicU64, AtomicUsize, Ordering},
    time::{Duration, Instant},
};
use tokio_util::sync::CancellationToken;

/// Consecutive clean 512 KB chunks needed before stepping concurrency back up by 1.
pub(crate) const FLOOD_RECOVERY_CHUNKS: usize = 16;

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
            if !self.wait_backoff(cancel).await {
                return false;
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

    pub(crate) async fn wait_backoff(&self, cancel: &CancellationToken) -> bool {
        loop {
            if cancel.is_cancelled() {
                return false;
            }
            let now_ms = self.origin.elapsed().as_millis() as u64;
            let until_ms = self.blocked_until_ms.load(Ordering::SeqCst);
            if until_ms <= now_ms {
                return true;
            }
            tokio::select! {
                biased;
                _ = cancel.cancelled() => return false,
                _ = tokio::time::sleep(Duration::from_millis(until_ms - now_ms)) => {}
            }
        }
    }
}
