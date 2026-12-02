//! An Android player may seek through only verified pieces of a selected BT file.
use super::BtEngine;
use librqbit::ManagedTorrent;
use std::{path::Path, sync::Arc};
use tokio::io::{AsyncRead, AsyncReadExt, AsyncSeek, AsyncSeekExt, SeekFrom};

trait ReadSeek: AsyncRead + AsyncSeek + Send + Unpin {}
impl<T: AsyncRead + AsyncSeek + Send + Unpin> ReadSeek for T {}

pub(crate) struct VerifiedBtPreview {
    handle: Arc<ManagedTorrent>,
    stream: Box<dyn ReadSeek>,
    file_index: usize,
    pub(crate) size: u64,
}

fn selected(handle: &ManagedTorrent, index: usize) -> bool {
    handle.only_files().is_none_or(|indices| indices.contains(&index))
}

impl BtEngine {
    pub(crate) async fn open_verified_preview(&self, id: &str, file_number: u32) -> Result<VerifiedBtPreview, String> {
        let handle = self.bindings.lock().await.get(id).cloned().ok_or("BT 下载尚未开始，请开始下载后再预览")?;
        // `bt_task_files` exposes one-based indices. librqbit file selection and streaming are zero-based.
        let count = handle.with_metadata(|metadata| metadata.file_infos.len())
            .map_err(|_| "该 BT 文件尚未获取元数据")?;
        let index = super::selection::selected_indices(&[file_number], count)?
            .and_then(|indices| indices.first().copied()).ok_or("BT 预览文件编号无效")?;
        if handle.live().is_none() || !selected(&handle, index) {
            return Err("仅可预览正在下载且已勾选的 BT 文件".into());
        }
        let size = handle.with_metadata(|metadata| {
            let file = metadata.file_infos.get(index)?;
            let extension = Path::new(&file.relative_filename).extension()?.to_str()?.to_ascii_lowercase();
            (!file.attrs.padding && file.len > 0 && file.len <= i64::MAX as u64
                && matches!(extension.as_str(), "mp4" | "m4v" | "mov" | "webm" | "mkv"))
                .then_some(file.len)
        }).ok().flatten().ok_or("该 BT 文件尚未获取元数据或格式不支持下载中预览")?;
        let stream = handle.clone().stream(index).await.map_err(|_| "无法打开已校验 BT 文件流")?;
        Ok(VerifiedBtPreview { handle, stream: Box::new(stream), file_index: index, size })
    }
}

impl VerifiedBtPreview {
    pub(crate) async fn read_at(&mut self, offset: u64, buffer: &mut [u8]) -> Result<usize, String> {
        if !selected(&self.handle, self.file_index) {
            return Err("该文件已从 BT 下载选择中移除".into());
        }
        self.stream.seek(SeekFrom::Start(offset)).await.map_err(|_| "BT 预览位置无效")?;
        let read = self.stream.read(buffer).await.map_err(|_| "无法读取该 BT 片段，任务可能已暂停或移除")?;
        if !selected(&self.handle, self.file_index) {
            return Err("该文件已从 BT 下载选择中移除".into());
        }
        Ok(read)
    }
}
