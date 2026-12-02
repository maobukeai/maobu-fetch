//! In-process preview of HTTP windows committed by the ranged download worker.
use super::{http_response, temp_layout, DownloadTask, TaskKind};
use crate::manager::work_stealing::RangeWindow;
use std::{
    collections::{BTreeMap, HashMap},
    path::{Path, PathBuf},
    sync::{
        atomic::{AtomicBool, Ordering},
        Arc, Mutex,
    },
};
use tauri::{AppHandle, Emitter};
use tokio::{
    fs::{self, File},
    io::{AsyncReadExt, AsyncSeekExt, SeekFrom},
    sync::{Mutex as AsyncMutex, Notify},
};
use tokio_util::sync::CancellationToken;

const CLOSED: &str = "下载预览已关闭，任务可能已暂停、重试或换链";
pub(crate) const MAX_READ: usize = 64 * 1024;

#[derive(Default)]
pub(crate) struct Registry(Mutex<HashMap<String, Arc<Reader>>>);

pub(super) struct Registration<'a> {
    registry: &'a Registry,
    id: String,
    reader: Arc<Reader>,
    published: bool,
}

pub(crate) struct Reader {
    pub(crate) size: u64,
    root: PathBuf,
    state: Mutex<State>,
    ready: Notify,
    revoked: CancellationToken,
    available: AtomicBool,
    events: Option<(AppHandle, String)>,
}

enum State {
    Receiving(BTreeMap<u64, Span>),
    Published(Arc<AsyncMutex<File>>),
}

#[derive(Clone)]
struct Span {
    end: u64,
    path: PathBuf,
}

enum Source {
    Window(u64, Span),
    Published(Arc<AsyncMutex<File>>),
}

impl Registry {
    pub(super) async fn begin<'a>(
        &'a self,
        task: &DownloadTask,
        temp: &Path,
        size: u64,
        worker: &CancellationToken,
        app: Option<&AppHandle>,
    ) -> Option<Registration<'a>> {
        if task.task_kind != TaskKind::Http
            || size == 0
            || size > i64::MAX as u64
            || http_response::if_range_validator(task).is_none()
            || task.media.as_ref().is_some_and(|media| media.is_live)
            || !media_filename(&task.file_name)
        {
            return None;
        }
        let root = fs::canonicalize(temp.parent()?).await.ok()?;
        let reader = Arc::new(Reader {
            size,
            root,
            state: Mutex::new(State::Receiving(BTreeMap::new())),
            ready: Notify::new(),
            revoked: worker.child_token(),
            available: AtomicBool::new(false),
            events: app.map(|app| (app.clone(), task.id.clone())),
        });
        if let Some(previous) = self.0.lock().ok()?.insert(task.id.clone(), reader.clone()) {
            previous.revoke();
        }
        Some(Registration {
            registry: self,
            id: task.id.clone(),
            reader,
            published: false,
        })
    }

    pub(crate) fn open(&self, id: &str) -> Option<Arc<Reader>> {
        let reader = self.0.lock().ok()?.get(id)?.clone();
        if reader.revoked.is_cancelled() || reader.source_at(0).ok().flatten().is_none() {
            return None;
        }
        Some(reader)
    }
}

impl Registration<'_> {
    pub(super) fn reader(&self) -> Arc<Reader> {
        self.reader.clone()
    }

    pub(super) async fn promote(mut self, output: &Path) {
        let Ok(file) = open_regular(output, self.reader.size, None).await else {
            return;
        };
        if let Ok(mut state) = self.reader.state.lock() {
            *state = State::Published(Arc::new(AsyncMutex::new(file)));
            self.reader.set_available(false);
            self.published = true;
        }
        self.reader.ready.notify_waiters();
    }
}

impl Drop for Registration<'_> {
    fn drop(&mut self) {
        if !self.published {
            self.reader.revoke();
        }
        if let Ok(mut active) = self.registry.0.lock() {
            if active
                .get(&self.id)
                .is_some_and(|reader| Arc::ptr_eq(reader, &self.reader))
            {
                active.remove(&self.id);
            }
        }
    }
}

impl Reader {
    pub(super) fn commit(&self, window: &RangeWindow) {
        let Some(end) = window.end_byte.checked_add(1) else {
            return;
        };
        if window.start_byte >= end || end > self.size {
            return;
        }
        if let Ok(mut state) = self.state.lock() {
            if self.revoked.is_cancelled() {
                return;
            }
            if let State::Receiving(ranges) = &mut *state {
                ranges.insert(
                    window.start_byte,
                    Span {
                        end,
                        path: window.path.clone(),
                    },
                );
                if window.start_byte == 0 {
                    self.set_available(true);
                }
            }
        }
        self.ready.notify_waiters();
    }

    pub(super) fn revoke(&self) {
        self.revoked.cancel();
        if let Ok(_state) = self.state.lock() {
            self.set_available(false);
        }
    }

    fn set_available(&self, ready: bool) {
        if self.available.swap(ready, Ordering::Relaxed) != ready {
            if let Some((app, id)) = &self.events {
                let _ = app.emit(
                    "http-preview-availability",
                    serde_json::json!({"id": id, "ready": ready}),
                );
            }
        }
    }

    fn source_at(&self, offset: u64) -> Result<Option<Source>, String> {
        let state = self.state.lock().map_err(|_| CLOSED)?;
        Ok(match &*state {
            State::Published(file) => Some(Source::Published(file.clone())),
            State::Receiving(ranges) => ranges
                .range(..=offset)
                .next_back()
                .filter(|(_, span)| offset < span.end)
                .map(|(&start, span)| Source::Window(start, span.clone())),
        })
    }

    pub(crate) async fn read_at(
        &self,
        offset: u64,
        length: usize,
    ) -> Result<Option<Vec<u8>>, String> {
        if !(1..=MAX_READ).contains(&length) {
            return Err("HTTP 预览读取大小无效".into());
        }
        if self.revoked.is_cancelled() {
            return Err(CLOSED.into());
        }
        if offset >= self.size {
            return Ok(None);
        }
        let bytes = tokio::select! {
            biased;
            _ = self.revoked.cancelled() => return Err(CLOSED.into()),
            bytes = self.read_ready(offset, length) => bytes?,
        };
        if self.revoked.is_cancelled() {
            return Err(CLOSED.into());
        }
        Ok(Some(bytes))
    }

    async fn read_ready(&self, offset: u64, length: usize) -> Result<Vec<u8>, String> {
        loop {
            let notified = self.ready.notified();
            tokio::pin!(notified);
            notified.as_mut().enable();
            match self.source_at(offset)? {
                Some(Source::Published(file)) => {
                    let mut file = file.lock().await;
                    return read_part(
                        &mut file,
                        offset,
                        (self.size - offset).min(length as u64) as usize,
                    )
                    .await;
                }
                Some(Source::Window(start, span)) => {
                    let read = async {
                        let mut file =
                            open_regular(&span.path, span.end - start, Some(&self.root)).await?;
                        read_part(
                            &mut file,
                            offset - start,
                            (span.end - offset).min(length as u64) as usize,
                        )
                        .await
                    }
                    .await;
                    // Publication may remove the old window while a reader opens it.
                    if read.is_ok()
                        || !matches!(self.source_at(offset)?, Some(Source::Published(_)))
                    {
                        return read;
                    }
                }
                None => notified.await,
            }
        }
    }
}

fn media_filename(name: &str) -> bool {
    Path::new(name)
        .extension()
        .and_then(|extension| extension.to_str())
        .is_some_and(|extension| {
            matches!(
                extension.to_ascii_lowercase().as_str(),
                "mp4"
                    | "m4v"
                    | "mov"
                    | "mkv"
                    | "webm"
                    | "mp3"
                    | "m4a"
                    | "aac"
                    | "flac"
                    | "ogg"
                    | "opus"
                    | "wav"
            )
        })
}

async fn open_regular(path: &Path, expected: u64, root: Option<&Path>) -> Result<File, String> {
    const ERROR: &str = "可预览文件已移动或长度发生变化，请重新打开任务";
    let metadata = fs::symlink_metadata(path).await.map_err(|_| ERROR)?;
    if !metadata.is_file() || temp_layout::redirected(&metadata) || metadata.len() != expected {
        return Err(ERROR.into());
    }
    let canonical = fs::canonicalize(path).await.map_err(|_| ERROR)?;
    if root.is_some_and(|root| canonical.parent() != Some(root)) {
        return Err(ERROR.into());
    }
    let mut options = fs::OpenOptions::new();
    options.read(true);
    #[cfg(windows)]
    options.custom_flags(0x0020_0000); // FILE_FLAG_OPEN_REPARSE_POINT
    let file = options.open(canonical).await.map_err(|_| ERROR)?;
    let opened = file.metadata().await.map_err(|_| ERROR)?;
    if !opened.is_file() || temp_layout::redirected(&opened) || opened.len() != expected {
        return Err(ERROR.into());
    }
    #[cfg(unix)]
    {
        use std::os::unix::fs::MetadataExt;
        if metadata.ino() != opened.ino() || metadata.dev() != opened.dev() {
            return Err(ERROR.into());
        }
    }
    Ok(file)
}

async fn read_part(file: &mut File, offset: u64, length: usize) -> Result<Vec<u8>, String> {
    let mut bytes = vec![0; length];
    file.seek(SeekFrom::Start(offset))
        .await
        .map_err(|_| "无法定位可预览的下载字节")?;
    file.read_exact(&mut bytes)
        .await
        .map_err(|_| "可预览分片已不完整，请重新打开任务")?;
    Ok(bytes)
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::manager::{tests::test_task, CollisionPolicy, WindowStatus};
    use std::time::Duration;

    fn window(id: u64, start: u64, path: PathBuf) -> RangeWindow {
        RangeWindow {
            id,
            segment_index: id as u8,
            ordinal: 0,
            start_byte: start,
            end_byte: start + 3,
            existing_bytes: 4,
            path,
            status: WindowStatus::Completed,
        }
    }

    #[tokio::test]
    async fn windows_are_only_read_after_commit_and_promote_to_the_published_file() {
        let directory = tempfile::tempdir().unwrap();
        let path = directory.path();
        let mut task = test_task(path, "test.mp4", CollisionPolicy::Rename);
        task.etag = Some("\"entity-a\"".into());
        let worker = CancellationToken::new();
        let registry = Registry::default();
        let lease = registry
            .begin(&task, &path.join("test.part"), 8, &worker, None)
            .await
            .unwrap();
        let first = window(1, 0, path.join("first.part"));
        let next = window(2, 4, path.join("next.part"));
        fs::write(&first.path, b"abcd").await.unwrap();
        fs::write(&next.path, b"efgh").await.unwrap();
        assert!(registry.open(&task.id).is_none());
        lease.reader.commit(&first);
        let reader = registry.open(&task.id).unwrap();
        assert_eq!(reader.read_at(2, 4).await.unwrap().unwrap(), b"cd");
        assert!(
            tokio::time::timeout(Duration::from_millis(20), reader.read_at(4, 4))
                .await
                .is_err()
        );
        let read = tokio::spawn({
            let reader = reader.clone();
            async move { reader.read_at(4, 4).await }
        });
        lease.reader.commit(&next);
        assert_eq!(read.await.unwrap().unwrap().unwrap(), b"efgh");

        let output = path.join("test.mp4");
        fs::write(&output, b"abcdefgh").await.unwrap();
        lease.promote(&output).await;
        fs::remove_file(&first.path).await.unwrap();
        fs::remove_file(&next.path).await.unwrap();
        assert!(registry.open(&task.id).is_none());
        assert_eq!(reader.read_at(2, 4).await.unwrap().unwrap(), b"cdef");
        assert_eq!(reader.read_at(8, 4).await.unwrap(), None);
    }

    #[tokio::test]
    async fn new_attempt_and_parent_cancellation_invalidate_old_readers() {
        let directory = tempfile::tempdir().unwrap();
        let path = directory.path();
        let mut task = test_task(path, "test.mp4", CollisionPolicy::Rename);
        let worker = CancellationToken::new();
        let registry = Registry::default();
        let temp = path.join("test.part");
        assert!(registry
            .begin(&task, &temp, 8, &worker, None)
            .await
            .is_none());
        task.etag = Some("\"entity-a\"".into());
        let first = registry
            .begin(&task, &temp, 8, &worker, None)
            .await
            .unwrap();
        let reader = first.reader();
        let next = registry
            .begin(&task, &temp, 8, &worker, None)
            .await
            .unwrap();
        assert!(reader.read_at(0, 4).await.is_err());
        drop(first);
        let first_window = window(1, 0, path.join("0.part"));
        fs::write(&first_window.path, b"abcd").await.unwrap();
        next.reader.commit(&first_window);
        let reader = registry.open(&task.id).unwrap();
        worker.cancel();
        assert!(reader.read_at(4, 4).await.is_err());
        assert!(registry.open(&task.id).is_none());
    }
}

#[cfg(all(test, windows))]
#[path = "http_preview_webview_test.rs"]
mod webview_test;
