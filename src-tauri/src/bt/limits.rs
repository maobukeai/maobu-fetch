//! 共享预算与原生上下行限速，状态切换保留同一 limiter。
use super::BtEngine;
use crate::models::{AppSettings, DownloadTask};
use librqbit::Session;
use std::sync::atomic::Ordering;

impl BtEngine {
    pub(super) fn apply_session_limits(&self, session: &Session, settings: &AppSettings) {
        let shared = self.shared_budget_active.load(Ordering::Acquire);
        let budget = self.download_budget.load(Ordering::Relaxed);
        let configured = settings.speed_limit_kbps.saturating_mul(1024);
        let download = if shared {
            // 共享调度器已算入当前分时规则，显式的 0 表示不限速。
            budget
        } else {
            lower_positive_limit([configured, budget])
        };
        let upload_budget = self.upload_budget.load(Ordering::Relaxed);
        let configured_upload = settings.bt_upload_limit_kbps.saturating_mul(1024);
        let global_upload = if shared { 0 } else { configured };
        let upload = lower_positive_limit([configured_upload, global_upload, upload_budget]);
        session.ratelimits.set_download_bps(as_bps(download));
        session.ratelimits.set_upload_bps(as_bps(upload));
    }

    pub async fn set_global_download_budget(&self, bytes_per_second: u64) -> Result<(), String> {
        self.download_budget
            .store(bytes_per_second, Ordering::Relaxed);
        self.refresh_budget().await;
        Ok(())
    }

    pub async fn set_global_upload_budget(&self, bytes_per_second: u64) -> Result<(), String> {
        self.upload_budget
            .store(bytes_per_second, Ordering::Relaxed);
        self.refresh_budget().await;
        Ok(())
    }

    pub async fn set_global_budgets(
        &self,
        download_bps: u64,
        upload_bps: u64,
    ) -> Result<(), String> {
        self.download_budget
            .store(download_bps, Ordering::Relaxed);
        self.upload_budget
            .store(upload_bps, Ordering::Relaxed);
        self.shared_budget_active.store(true, Ordering::Release);
        self.refresh_budget().await;
        Ok(())
    }

    pub(super) async fn refresh_budget(&self) {
        let settings = self.last_settings.lock().await.clone().unwrap_or_default();
        if let Some(session) = self.session.lock().await.as_ref() {
            self.apply_session_limits(session, &settings);
        }
    }

    pub async fn set_task_limits(
        &self,
        task_id: &str,
        download_bps: u64,
        upload_bps: u64,
    ) -> Result<(), String> {
        let handle = self.bindings.lock().await.get(task_id).cloned();
        // 尚在获取元数据的任务没有数据连接；持久化设置会在绑定和轮询时应用。
        let Some(handle) = handle else {
            return Ok(());
        };
        handle.ratelimits().set_download_bps(as_bps(download_bps));
        handle.ratelimits().set_upload_bps(as_bps(upload_bps));
        Ok(())
    }

    pub async fn active_downloads(&self) -> usize {
        self.bindings
            .lock()
            .await
            .values()
            .filter(|handle| {
                let stats = handle.stats();
                !stats.finished
                    && matches!(
                        stats.state,
                        librqbit::TorrentStatsState::Live
                            | librqbit::TorrentStatsState::Initializing { paused: false }
                    )
            })
            .count()
    }

    pub async fn apply_settings(&self, settings: &AppSettings) -> Result<(), String> {
        {
            let mut last_settings = self.last_settings.lock().await;
            *last_settings = Some(settings.clone());
        }
        let session = self.session.lock().await.clone();
        if let Some(session) = session.as_ref() {
            self.apply_session_limits(session, settings);
        }
        if !settings.bt_seed_enabled {
            self.cancel_seed_preparation(None);
            let completed = self
                .bindings
                .lock()
                .await
                .iter()
                .filter(|(_, handle)| handle.stats().finished)
                .map(|(id, _)| id.clone())
                .collect::<Vec<_>>();
            for id in completed {
                self.pause_task(&id).await?;
            }
        }
        Ok(())
    }
}

fn lower_positive_limit<const N: usize>(limits: [u64; N]) -> u64 {
    limits.into_iter().filter(|value| *value > 0).min().unwrap_or(0)
}

pub(super) fn as_bps(bytes_per_second: u64) -> Option<std::num::NonZeroU32> {
    std::num::NonZeroU32::new(bytes_per_second.min(u32::MAX as u64) as u32)
}

pub(super) fn task_limits(task: &DownloadTask) -> librqbit::limits::LimitsConfig {
    let bytes = task.per_task_speed_limit;
    librqbit::limits::LimitsConfig {
        download_bps: as_bps(bytes),
        upload_bps: as_bps(bytes),
    }
}
