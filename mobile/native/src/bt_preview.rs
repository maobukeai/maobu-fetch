//! Process-local BT preview. Java passes a task/file index and opaque session token, never a path.
use crate::{api::required, bt::VerifiedBtPreview, manager::SharedManager, models::{TaskKind, TaskStatus}};
use base64::{engine::general_purpose::STANDARD, Engine};
use serde_json::{json, Value};
use std::{sync::{atomic::{AtomicU64, Ordering}, Arc, Mutex as SyncMutex}, time::{Duration, Instant}};
use tokio::sync::Mutex;
use tokio_util::sync::CancellationToken;

const MAX_READ: u64 = 64 * 1024;
const IDLE_TIMEOUT: Duration = Duration::from_secs(120);
const READ_TIMEOUT: Duration = Duration::from_secs(2);
static ACTIVE: Mutex<Option<Arc<Preview>>> = Mutex::const_new(None);
static OPEN_REQUEST: AtomicU64 = AtomicU64::new(0);

struct Preview {
    token: String,
    size: u64,
    stream: Mutex<VerifiedBtPreview>,
    last_read: SyncMutex<Instant>,
    cancel: CancellationToken,
}

pub(super) async fn dispatch(m: &SharedManager, command: &str, params: &Value) -> Result<Value, String> {
    match command {
        "bt_preview_open" => open(m, params).await,
        "bt_preview_read" => read(params).await,
        "bt_preview_close" => { close(required(params, "token")?).await; Ok(Value::Null) }
        _ => Err("未知 BT 预览操作".into()),
    }
}

async fn open(m: &SharedManager, params: &Value) -> Result<Value, String> {
    let request = OPEN_REQUEST.fetch_add(1, Ordering::SeqCst) + 1;
    let id = required(params, "id")?;
    let index = params["index"].as_u64().and_then(|n| n.try_into().ok()).ok_or("BT 预览文件编号无效")?;
    let task = m.store.get_task(id).await?.ok_or("BT 任务不存在")?;
    if task.task_kind != TaskKind::Bt || task.status != TaskStatus::Downloading {
        return Err("请启动该 BT 文件的下载后再预览".into());
    }
    let mut stream = tokio::time::timeout(READ_TIMEOUT, m.bt.open_verified_preview(id, index))
        .await.map_err(|_| "BT 文件暂未准备好，请稍后重试")??;
    let mut probe = [0u8; 1];
    let read = tokio::time::timeout(READ_TIMEOUT, stream.read_at(0, &mut probe))
        .await.map_err(|_| "首段仍在等待校验，请稍后重试".to_owned())??;
    if read == 0 { return Err("BT 文件没有可预览的已校验数据".into()); }

    let size = stream.size;
    let preview = Arc::new(Preview { token: uuid::Uuid::new_v4().simple().to_string(), size,
        stream: Mutex::new(stream), last_read: SyncMutex::new(Instant::now()), cancel: CancellationToken::new() });
    let mut active = ACTIVE.lock().await;
    if OPEN_REQUEST.load(Ordering::SeqCst) != request { return Err("该播放请求已被替换".into()); }
    if let Some(previous) = active.replace(preview.clone()) { previous.cancel.cancel(); }
    drop(active);
    tokio::spawn(expire(preview.clone()));
    Ok(json!({"token": &preview.token, "size": size}))
}

async fn read(params: &Value) -> Result<Value, String> {
    let token = required(params, "token")?;
    let offset = params["offset"].as_u64().ok_or("BT 预览读位置无效")?;
    let length = params["length"].as_u64().filter(|n| (1..=MAX_READ).contains(n)).ok_or("BT 预览读取大小无效")?;
    let preview = ACTIVE.lock().await.as_ref().filter(|active| active.token == token).cloned()
        .ok_or("BT 预览会话已关闭")?;
    if offset >= preview.size { return Ok(Value::Null); }
    *preview.last_read.lock().map_err(|_| "BT 预览会话不可用")? = Instant::now();
    let work = async {
        let mut stream = preview.stream.lock().await;
        let mut bytes = vec![0; length.min(preview.size - offset) as usize];
        let count = stream.read_at(offset, &mut bytes).await?;
        if count == 0 { return Err("BT 分片提前结束，无法继续预览".into()); }
        Ok(Value::String(STANDARD.encode(&bytes[..count])))
    };
    tokio::select! { biased;
        _ = preview.cancel.cancelled() => Err("BT 预览会话已关闭".into()),
        result = tokio::time::timeout(READ_TIMEOUT, work) => result.map_err(|_| "播放位置的 BT 分片尚未校验，请稍后重试")?,
    }
}

async fn close(token: &str) {
    let mut active = ACTIVE.lock().await;
    if active.as_ref().is_some_and(|preview| preview.token == token) {
        if let Some(preview) = active.take() { preview.cancel.cancel(); }
    }
}

async fn expire(preview: Arc<Preview>) {
    loop {
        let idle = preview.last_read.lock().map(|last| last.elapsed()).unwrap_or(IDLE_TIMEOUT);
        let remaining = IDLE_TIMEOUT.saturating_sub(idle);
        if remaining.is_zero() {
            close(&preview.token).await;
            break;
        }
        tokio::select! {
            _ = preview.cancel.cancelled() => break,
            _ = tokio::time::sleep(remaining) => {}
        }
    }
}
