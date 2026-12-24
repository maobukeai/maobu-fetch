//! 种子元数据检查与预览。
use crate::models::{BtFileEntry, BtTorrentInspectResult};
use librqbit::{FileIteratorName, TorrentMetaV1Info, ValidatedTorrentMetaV1Info};
use std::path::Path;

const MAX_TORRENT_BYTES: usize = 20 * 1024 * 1024;

/// 校验种子文件格式与大小限制。
pub fn validate_torrent_bytes(bytes: &[u8]) -> Result<(), String> {
    inspect_torrent_bytes(bytes).map(|_| ())
}

fn validate_size_and_header(bytes: &[u8]) -> Result<(), String> {
    if bytes.len() > MAX_TORRENT_BYTES {
        return Err("种子文件超过 20MiB 限制".into());
    }
    if bytes.len() < 10 {
        return Err("种子文件过小，非有效 .torrent 格式".into());
    }
    if !bytes.starts_with(b"d") {
        return Err("种子文件头非法，非有效 Bencode 字典".into());
    }
    Ok(())
}

pub fn validate_torrent_file(path: &Path) -> Result<(), String> {
    use std::io::Read;
    let file = std::fs::File::open(path).map_err(|e| format!("打开种子失败：{e}"))?;
    check_torrent_file(&file.metadata().map_err(|e| format!("无法读取种子文件属性：{e}"))?)?;
    let mut buf = Vec::new();
    file.take(MAX_TORRENT_BYTES as u64 + 1)
        .read_to_end(&mut buf)
        .map_err(|e| format!("读取种子头部失败：{e}"))?;
    validate_torrent_bytes(&buf)
}

pub async fn validate_torrent_file_async(path: &Path) -> Result<(), String> {
    validate_torrent_bytes(&read_torrent_file_async(path).await?)
}

pub(crate) async fn read_torrent_file_async(path: &Path) -> Result<Vec<u8>, String> {
    use tokio::io::AsyncReadExt;
    let file = tokio::fs::File::open(path)
        .await
        .map_err(|e| format!("打开种子失败：{e}"))?;
    check_torrent_file(&file.metadata().await.map_err(|e| format!("无法读取种子文件属性：{e}"))?)?;
    let mut buf = Vec::new();
    file.take(MAX_TORRENT_BYTES as u64 + 1)
        .read_to_end(&mut buf)
        .await
        .map_err(|e| format!("读取种子头部失败：{e}"))?;
    validate_size_and_header(&buf)?;
    Ok(buf)
}

fn check_torrent_file(metadata: &std::fs::Metadata) -> Result<(), String> {
    if !metadata.is_file() {
        return Err("请选择普通的 .torrent 种子文件".into());
    }
    if metadata.len() > MAX_TORRENT_BYTES as u64 {
        return Err("种子文件超过 20MiB 限制".into());
    }
    Ok(())
}

pub(crate) fn decode_torrent_base64(data: &str) -> Result<Vec<u8>, String> {
    use base64::Engine as _;
    let data = data.trim();
    if data.len() > MAX_TORRENT_BYTES.div_ceil(3) * 4 {
        return Err("种子文件超过 20MiB 限制".into());
    }
    let bytes = base64::engine::general_purpose::STANDARD
        .decode(data)
        .map_err(|_| "种子文件内容无效（Base64 解码失败）")?;
    validate_size_and_header(&bytes)?;
    Ok(bytes)
}

/// 解析种子文件字节内容，提取文件名、总大小与文件列表（用于新建任务前预览与勾选）。
pub fn inspect_torrent_bytes(bytes: &[u8]) -> Result<BtTorrentInspectResult, String> {
    validate_size_and_header(bytes)?;
    let meta = librqbit::torrent_from_bytes(bytes)
        .map_err(|e| format!("未能从种子数据解析出有效元数据: {e}"))?;
    let info_hash = meta.info_hash.as_string();
    let info = meta.info.data;
    validate_piece_layout(&info)?;
    // librqbit 使用同一套文件名编码检测来写入磁盘。
    let info = info.validate().map_err(|e| format!("种子结构或分片清单无效：{e}"))?;
    inspect_metadata(&info, info_hash)
}

fn validate_piece_layout(info: &TorrentMetaV1Info<impl AsRef<[u8]>>) -> Result<(), String> {
    let total_bytes = match (&info.files, info.length) {
        (Some(files), None) => files.iter().try_fold(0u64, |total, file| {
            total.checked_add(file.length).ok_or("种子文件总长度超出支持范围")
        })?,
        (None, Some(length)) => length,
        _ => return Err("种子必须声明单文件或多文件布局".into()),
    };
    if info.piece_length == 0 {
        return Err("种子的分片长度必须大于零".into());
    }
    let expected_pieces = total_bytes.div_ceil(u64::from(info.piece_length));
    let hash_bytes: &[u8] = info.pieces.as_ref();
    if expected_pieces > u64::from(u32::MAX)
        || expected_pieces.saturating_mul(u64::from(info.piece_length).div_ceil(16 * 1024))
            > u64::from(u32::MAX)
    {
        return Err("种子的分片或数据块数量超出内核支持范围".into());
    }
    if hash_bytes.len() % 20 != 0 || hash_bytes.len() as u64 / 20 != expected_pieces {
        return Err("种子分片哈希清单与声明大小不一致".into());
    }
    Ok(())
}

pub(super) fn portable_path(name: FileIteratorName<'_, impl AsRef<[u8]>>) -> String {
    name.to_vec().join("/")
}

pub(super) fn inspect_metadata(
    info: &ValidatedTorrentMetaV1Info<impl AsRef<[u8]>>,
    info_hash: String,
) -> Result<BtTorrentInspectResult, String> {
    let files = info.iter_file_details().enumerate().map(|(index, file)| BtFileEntry {
        index: (index + 1) as u32,
        path: portable_path(file.filename),
        length_bytes: file.len,
        selected: true,
        downloaded_bytes: 0,
    }).collect::<Vec<_>>();
    super::paths::validate_torrent_paths(files.iter().map(|file| file.path.as_str()))?;
    Ok(BtTorrentInspectResult {
        info_hash,
        name: info.name().map(|name| name.into_owned()).unwrap_or_else(|| "未命名种子".into()),
        total_bytes: info.lengths().total_length(),
        files,
    })
}

/// 从本地文件路径解析种子元数据。
pub async fn inspect_torrent_file(path: &Path) -> Result<BtTorrentInspectResult, String> {
    let bytes = read_torrent_file_async(path).await?;
    inspect_torrent_bytes(&bytes)
}
