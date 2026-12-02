use crate::{
    api::required,
    manager::{
        http_preview::{Reader, MAX_READ},
        SharedManager,
    },
};
use base64::{engine::general_purpose::STANDARD, Engine};
use serde_json::{json, Value};
use std::{
    sync::{Arc, Mutex as SyncMutex},
    time::{Duration, Instant},
};
use tokio::sync::Mutex;
use tokio_util::sync::CancellationToken;

const IDLE_TIMEOUT: Duration = Duration::from_secs(120);
const READ_TIMEOUT: Duration = Duration::from_secs(4);
const CLOSED: &str = "HTTP 预览会话已关闭";
static ACTIVE: Mutex<Option<Arc<Preview>>> = Mutex::const_new(None);

struct Preview {
    token: String,
    reader: Arc<Reader>,
    last_read: SyncMutex<Instant>,
    closed: CancellationToken,
}

pub(super) async fn dispatch(
    manager: &SharedManager,
    command: &str,
    params: &Value,
) -> Result<Value, String> {
    match command {
        "http_preview_available" => Ok(Value::Bool(
            manager
                .http_previews
                .open(required(params, "id")?)
                .is_some(),
        )),
        "http_preview_open" => open(manager, required(params, "id")?).await,
        "http_preview_read" => read(params).await,
        "http_preview_close" => {
            close(required(params, "token")?).await;
            Ok(Value::Null)
        }
        _ => Err("未知 HTTP 预览操作".into()),
    }
}

async fn open(manager: &SharedManager, id: &str) -> Result<Value, String> {
    let mut active = ACTIVE.lock().await;
    let reader = manager
        .http_previews
        .open(id)
        .ok_or("开头分片尚未校验，或当前下载方式暂不支持预览")?;
    let preview = Arc::new(Preview {
        token: uuid::Uuid::new_v4().simple().to_string(),
        reader,
        last_read: SyncMutex::new(Instant::now()),
        closed: CancellationToken::new(),
    });
    if let Some(previous) = active.replace(preview.clone()) {
        previous.closed.cancel();
    }
    drop(active);
    tokio::spawn(expire(preview.clone()));
    Ok(json!({"token": &preview.token, "size": preview.reader.size}))
}

async fn read(params: &Value) -> Result<Value, String> {
    let token = required(params, "token")?;
    let offset = params["offset"].as_u64().ok_or("HTTP 预览读位置无效")?;
    let last = params["length"]
        .as_u64()
        .filter(|n| (1..=MAX_READ as u64).contains(n))
        .ok_or("HTTP 预览读取大小无效")? as usize;
    let preview = ACTIVE
        .lock()
        .await
        .as_ref()
        .filter(|session| session.token == token)
        .cloned()
        .ok_or(CLOSED)?;
    *preview.last_read.lock().map_err(|_| CLOSED)? = Instant::now();
    let result = tokio::select! {
        biased;
        _ = preview.closed.cancelled() => return Err(CLOSED.into()),
        result = tokio::time::timeout(READ_TIMEOUT, preview.reader.read_at(offset, last)) => result,
    }
    .map_err(|_| "播放位置尚未下载并校验，请稍后重试")??;
    Ok(result.map_or(Value::Null, |bytes| Value::String(STANDARD.encode(bytes))))
}

async fn close(token: &str) {
    let mut active = ACTIVE.lock().await;
    if active
        .as_ref()
        .is_some_and(|session| session.token == token)
    {
        if let Some(session) = active.take() {
            session.closed.cancel();
        }
    }
}

async fn expire(preview: Arc<Preview>) {
    loop {
        let idle = preview
            .last_read
            .lock()
            .map(|last| last.elapsed())
            .unwrap_or(IDLE_TIMEOUT);
        let remaining = IDLE_TIMEOUT.saturating_sub(idle);
        if remaining.is_zero() {
            close(&preview.token).await;
            return;
        }
        tokio::select! {
            _ = preview.closed.cancelled() => return,
            _ = tokio::time::sleep(remaining) => {}
        }
    }
}
