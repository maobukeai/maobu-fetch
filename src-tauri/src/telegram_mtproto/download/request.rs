use grammers_client::Client;
use grammers_mtsender::InvocationError;
use grammers_tl_types as tl;
use std::{
    collections::BTreeSet,
    future::Future,
    sync::atomic::{AtomicI32, AtomicU64, AtomicUsize, Ordering},
    time::Duration,
};
use tokio::sync::{Mutex, RwLock};
use tokio_util::sync::CancellationToken;

use super::super::{
    inspect::{self, ResolvedItem},
    pool::AdaptiveFloodGate,
    redact_invocation_error,
    session_store::EncryptedSession,
};

use super::{DownloadAbort, CHUNK_SIZE};

const FILE_MIGRATE_CODE: i32 = 303;
const RPC_TIMEOUT: Duration = Duration::from_secs(25);

#[derive(Debug, PartialEq, Eq)]
enum RpcWait<T> {
    Cancelled,
    TimedOut,
    Reply(T),
}

struct InflightRequest<'a>(&'a AtomicU64);

impl<'a> InflightRequest<'a> {
    fn new(counter: &'a AtomicU64) -> Self {
        counter.fetch_add(1, Ordering::Relaxed);
        Self(counter)
    }
}

impl Drop for InflightRequest<'_> {
    fn drop(&mut self) {
        self.0.fetch_sub(1, Ordering::Relaxed);
    }
}

async fn wait_for_rpc<T>(
    cancel: &CancellationToken,
    inflight: Option<&AtomicU64>,
    request: impl Future<Output = T>,
) -> RpcWait<T> {
    wait_for_rpc_with_deadline(cancel, inflight, RPC_TIMEOUT, request).await
}

async fn wait_for_rpc_with_deadline<T>(
    cancel: &CancellationToken,
    inflight: Option<&AtomicU64>,
    timeout: Duration,
    request: impl Future<Output = T>,
) -> RpcWait<T> {
    let _inflight = inflight.map(InflightRequest::new);
    tokio::select! {
        biased;
        _ = cancel.cancelled() => RpcWait::Cancelled,
        result = tokio::time::timeout(timeout, request) => match result {
            Ok(reply) => RpcWait::Reply(reply),
            Err(_) => RpcWait::TimedOut,
        },
    }
}

/// Known-size parts must match the planned length, including the shorter tail.
/// A short interior part cannot be continued from an arbitrary byte offset.
fn validate_chunk_bytes(bytes: Vec<u8>, expected: Option<u64>) -> Result<Vec<u8>, &'static str> {
    let received = bytes.len() as u64;
    if received > CHUNK_SIZE || expected.is_some_and(|size| received != size) {
        return Err("Telegram 返回的分片长度不匹配，请重新解析原消息后重试");
    }
    Ok(bytes)
}

pub(super) struct SharedLocation {
    current: RwLock<(u64, tl::enums::InputFileLocation)>,
    refresh_lock: Mutex<()>,
    refreshes: AtomicUsize,
}

impl SharedLocation {
    pub(super) fn new(loc: tl::enums::InputFileLocation) -> Self {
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
        let fresh = inspect::revalidate_item(control_client, session, item).await?;
        let mut w = self.current.write().await;
        w.0 = w.0.saturating_add(1);
        w.1 = fresh.location;
        if let Some(dc) = fresh.dc_id {
            active_dc.store(dc, Ordering::Relaxed);
        }
        self.refreshes.fetch_add(1, Ordering::Relaxed);
        tracing::info!(
            message_id = item.message_id,
            "refreshed expired telegram file_reference"
        );
        Ok(())
    }
}

#[allow(clippy::too_many_arguments)]
pub(super) async fn fetch_chunk_with_retry(
    client: &Client,
    session: &EncryptedSession,
    item: &ResolvedItem,
    shared_loc: &SharedLocation,
    flood_gate: &AdaptiveFloodGate,
    offset: u64,
    expected_bytes: Option<u64>,
    active_dc: &AtomicI32,
    auth_copied: &Mutex<BTreeSet<i32>>,
    cancel: &CancellationToken,
    inflight: Option<&AtomicU64>,
) -> Result<Vec<u8>, DownloadAbort> {
    const ATTEMPTS: u32 = 6;
    for attempt in 0..ATTEMPTS {
        if !flood_gate.wait_backoff(cancel).await {
            return Err(DownloadAbort::Paused);
        }
        let (seen_gen, loc) = shared_loc.snapshot().await;
        let request = tl::functions::upload::GetFile {
            precise: true,
            cdn_supported: false,
            location: loc,
            offset: offset as i64,
            limit: CHUNK_SIZE as i32,
        };
        let dc = active_dc.load(Ordering::Relaxed);
        let result = wait_for_rpc(cancel, inflight, client.invoke_in_dc(dc, &request)).await;
        let outcome = match result {
            RpcWait::Cancelled => return Err(DownloadAbort::Paused),
            RpcWait::TimedOut if attempt + 1 == ATTEMPTS => {
                return Err(DownloadAbort::Failed(
                    "Telegram 下载请求多次超时，请检查网络或代理后重试".into(),
                ));
            }
            RpcWait::TimedOut => {
                retry_delay(attempt, cancel).await?;
                continue;
            }
            RpcWait::Reply(reply) => reply,
        };
        match outcome {
            Ok(tl::enums::upload::File::File(f)) => {
                match validate_chunk_bytes(f.bytes, expected_bytes) {
                    Ok(bytes) => return Ok(bytes),
                    Err(error) if attempt + 1 == ATTEMPTS => {
                        return Err(DownloadAbort::Failed(error.into()))
                    }
                    Err(_) => retry_delay(attempt, cancel).await?,
                }
            }
            Ok(tl::enums::upload::File::CdnRedirect(_)) => {
                return Err(DownloadAbort::Failed(
                    "Telegram 返回了不支持的 CDN 重定向".into(),
                ));
            }
            Err(InvocationError::Rpc(err)) if err.name == "AUTH_KEY_UNREGISTERED" => {
                await_control_rpc(
                    cancel,
                    copy_auth_to_dc(client, dc, auth_copied),
                    "Telegram 数据中心授权超时，请检查网络或代理后重试",
                )
                .await?;
            }
            Err(InvocationError::Rpc(err)) if err.code == FILE_MIGRATE_CODE => {
                let next_dc = err.value.and_then(|value| i32::try_from(value).ok());
                if let Some(next_dc) = next_dc.filter(|value| *value > 0 && *value != dc) {
                    let _ = active_dc.compare_exchange(
                        dc,
                        next_dc,
                        Ordering::Relaxed,
                        Ordering::Relaxed,
                    );
                } else {
                    return Err(DownloadAbort::Failed(
                        "Telegram 文件数据中心迁移参数无效".into(),
                    ));
                }
            }
            Err(InvocationError::Rpc(err))
                if matches!(err.name.as_str(), "FLOOD_WAIT" | "FLOOD_PREMIUM_WAIT") =>
            {
                let secs = err.value.unwrap_or(5).max(1) as u64;
                if secs > 120 || attempt + 1 == ATTEMPTS {
                    return Err(DownloadAbort::Failed(format!(
                        "Telegram 下载受到速率限制，请等待 {secs} 秒后重试"
                    )));
                }
                flood_gate.record_flood_wait(secs);
                tracing::warn!(
                    wait_secs = secs,
                    allowed_workers = flood_gate.allowed_workers(),
                    "telegram mtproto FLOOD_WAIT adaptive backoff"
                );
            }
            Err(InvocationError::Rpc(err))
                if matches!(
                    err.name.as_str(),
                    "FILE_REFERENCE_EXPIRED" | "FILE_REFERENCE_INVALID" | "FILE_REFERENCE_EMPTY"
                ) =>
            {
                await_control_rpc(
                    cancel,
                    shared_loc.refresh_if_stale(seen_gen, client, session, item, active_dc),
                    "刷新 Telegram 文件引用超时，请检查网络或代理后重试",
                )
                .await?;
            }
            Err(err) => {
                if attempt + 1 == ATTEMPTS
                    || matches!(&err, InvocationError::Rpc(rpc) if rpc.code < 500)
                {
                    return Err(DownloadAbort::Failed(redact_invocation_error(err)));
                }
                retry_delay(attempt, cancel).await?;
            }
        }
    }
    Err(DownloadAbort::Failed(
        "Telegram 分片多次重试失败，请检查网络或代理".into(),
    ))
}

pub(super) async fn await_control_rpc<T>(
    cancel: &CancellationToken,
    request: impl std::future::Future<Output = Result<T, String>>,
    timeout_error: &str,
) -> Result<T, DownloadAbort> {
    match wait_for_rpc(cancel, None, request).await {
        RpcWait::Cancelled => Err(DownloadAbort::Paused),
        RpcWait::TimedOut => Err(DownloadAbort::Failed(timeout_error.into())),
        RpcWait::Reply(result) => result.map_err(DownloadAbort::Failed),
    }
}

async fn retry_delay(attempt: u32, cancel: &CancellationToken) -> Result<(), DownloadAbort> {
    wait_or_pause(
        Duration::from_millis(500 * (1u64 << attempt.min(4))),
        cancel,
    )
    .await
}

async fn wait_or_pause(wait: Duration, cancel: &CancellationToken) -> Result<(), DownloadAbort> {
    if wait.is_zero() {
        return Ok(());
    }
    tokio::select! {
        biased;
        _ = cancel.cancelled() => Err(DownloadAbort::Paused),
        _ = tokio::time::sleep(wait) => Ok(()),
    }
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
        .map_err(redact_invocation_error)?;
    client
        .invoke_in_dc(
            target_dc,
            &tl::functions::auth::ImportAuthorization {
                id: exported.id,
                bytes: exported.bytes,
            },
        )
        .await
        .map_err(redact_invocation_error)?;
    guard.insert(target_dc);
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::future::{pending, ready};

    #[test]
    fn rejects_a_short_interior_chunk_and_any_oversized_response() {
        assert!(validate_chunk_bytes(vec![0; 10_241], Some(CHUNK_SIZE)).is_err());
        assert!(validate_chunk_bytes(vec![0; 38], Some(37)).is_err());
        assert!(validate_chunk_bytes(vec![0; CHUNK_SIZE as usize + 1], None).is_err());
        assert_eq!(validate_chunk_bytes(vec![1; 37], Some(37)), Ok(vec![1; 37]));
        assert_eq!(validate_chunk_bytes(Vec::new(), None), Ok(Vec::new()));
    }

    #[tokio::test]
    async fn stalled_and_cancelled_rpcs_release_the_active_request_count() {
        let cancel = CancellationToken::new();
        let counter = AtomicU64::new(0);
        let result = wait_for_rpc_with_deadline(
            &cancel,
            Some(&counter),
            Duration::from_millis(10),
            pending::<()>(),
        )
        .await;
        assert_eq!(result, RpcWait::TimedOut);
        assert_eq!(counter.load(Ordering::Relaxed), 0);
        cancel.cancel();
        assert_eq!(
            wait_for_rpc(&cancel, Some(&counter), ready(19)).await,
            RpcWait::Cancelled
        );
        assert_eq!(counter.load(Ordering::Relaxed), 0);
    }
}
