//! Atomically save attachment identity and chunk hashes after syncing their data.
use serde::{Deserialize, Serialize};
use sha2::{Digest, Sha256};
use std::{collections::BTreeMap, io::SeekFrom, path::Path};
use tokio::{
    fs,
    io::{AsyncReadExt, AsyncSeekExt, AsyncWriteExt},
    sync::Mutex,
};
use tokio_util::sync::CancellationToken;
use uuid::Uuid;

use super::{DownloadAbort, CHUNK_SIZE};
use crate::telegram_mtproto::attachment_identity::AttachmentIdentity;

const VERSION: u8 = 1;
const MAX_STATE_BYTES: u64 = 4 * 1024 * 1024;
const LEGACY_STATE: &str =
    "无法确认此 Telegram 任务的原附件身份，已保留暂存文件。请从原消息重新添加附件";

#[derive(Debug)]
pub(crate) enum CheckpointLoadError {
    Unverifiable,
    Storage(String),
}

impl From<CheckpointLoadError> for String {
    fn from(error: CheckpointLoadError) -> Self {
        match error {
            CheckpointLoadError::Unverifiable => LEGACY_STATE.into(),
            CheckpointLoadError::Storage(message) => message,
        }
    }
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub(crate) struct ChunkSpec {
    pub index: u64,
    pub offset: u64,
    pub expected_len: u64,
}

#[derive(Debug, Serialize, Deserialize)]
pub(crate) struct ResumeState {
    version: u8,
    task_id: String,
    chunk_size: u64,
    pub(super) identity: AttachmentIdentity,
    pub(super) completed_chunks: BTreeMap<u64, String>,
}

impl ResumeState {
    pub(in crate::telegram_mtproto) fn new(task_id: Uuid, identity: AttachmentIdentity) -> Self {
        Self {
            version: VERSION,
            task_id: task_id.to_string(),
            chunk_size: CHUNK_SIZE,
            identity,
            completed_chunks: BTreeMap::new(),
        }
    }

    pub(in crate::telegram_mtproto) fn record_chunk(&mut self, index: u64, bytes: &[u8]) {
        self.completed_chunks.insert(index, hash_chunk(bytes));
    }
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
        .filter(|spec| !state.completed_chunks.contains_key(&spec.index))
        .cloned()
        .collect()
}

pub(crate) fn state_path(stage: &Path) -> std::path::PathBuf {
    stage.with_extension("lumaget.state")
}

pub(crate) async fn clear_durable_chunks(
    stage: &Path,
    state: &mut ResumeState,
) -> Result<(), String> {
    validate_owned_files(stage).await?;
    if stage_length(stage).await?.is_some() {
        fs::remove_file(stage)
            .await
            .map_err(|_| "无法清除 Telegram 已暂存分片，请检查磁盘权限")?;
    }
    state.completed_chunks.clear();
    save_state(&state_path(stage), state).await
}

pub(crate) async fn validate_owned_files(stage: &Path) -> Result<(), String> {
    let state = state_path(stage);
    let temp_state = state.with_extension("state.tmp");
    for file in [stage, &state, &temp_state] {
        stage_length(file).await?;
    }
    Ok(())
}

fn stage_id(stage: &Path) -> Result<Uuid, String> {
    let id = stage
        .file_stem()
        .and_then(|part| part.to_str())
        .ok_or("Telegram 附件编号无效")?;
    let parsed = Uuid::parse_str(id).map_err(|_| "Telegram 附件编号无效")?;
    if id != parsed.to_string() {
        return Err("Telegram 附件编号无效".into());
    }
    Ok(parsed)
}

pub(crate) async fn initialize(
    stage: &Path,
    identity: AttachmentIdentity,
) -> Result<ResumeState, String> {
    let state = ResumeState::new(stage_id(stage)?, identity);
    let path = state_path(stage);
    if stage_length(&path).await?.is_some() {
        return Err("Telegram 断点记录已存在，未覆盖原记录".into());
    }
    save_state(&path, &state).await?;
    Ok(state)
}

pub(crate) async fn load_resume_state(
    stage: &Path,
    task_bytes: u64,
) -> Result<ResumeState, CheckpointLoadError> {
    use CheckpointLoadError::{Storage, Unverifiable};
    let path = state_path(stage);
    if stage_length(&path)
        .await
        .map_err(Storage)?
        .is_none_or(|length| length > MAX_STATE_BYTES)
    {
        return Err(Unverifiable);
    }
    let mut data = Vec::new();
    fs::File::open(&path)
        .await
        .map_err(|_| Storage("无法打开 Telegram 断点记录".into()))?
        .take(MAX_STATE_BYTES + 1)
        .read_to_end(&mut data)
        .await
        .map_err(|_| Storage("无法读取 Telegram 断点记录".into()))?;
    if data.len() as u64 > MAX_STATE_BYTES {
        return Err(Unverifiable);
    }
    let state: ResumeState = serde_json::from_slice(&data).map_err(|_| Unverifiable)?;
    if state.version != VERSION
        || state.task_id != stage_id(stage).map_err(Storage)?.to_string()
        || state.chunk_size != CHUNK_SIZE
        || (state.identity.bytes != 0 && state.identity.bytes != task_bytes)
    {
        return Err(Unverifiable);
    }
    Ok(state)
}

pub(crate) async fn stage_length(path: &Path) -> Result<Option<u64>, String> {
    match fs::symlink_metadata(path).await {
        Ok(meta) if meta.is_file() && !redirected(&meta) => Ok(Some(meta.len())),
        Ok(_) => Err("Telegram 暂存路径已重定向或不是普通文件".into()),
        Err(error) if error.kind() == std::io::ErrorKind::NotFound => Ok(None),
        Err(_) => Err("无法检查 Telegram 临时文件或断点记录".into()),
    }
}

fn redirected(metadata: &std::fs::Metadata) -> bool {
    #[cfg(windows)]
    {
        use std::os::windows::fs::MetadataExt;
        if metadata.file_attributes() & 0x400 != 0 {
            return true;
        }
    }
    metadata.file_type().is_symlink()
}

/// Recheck the bytes behind every durable chunk hash. Pending ranges remain local.
pub(super) async fn verify_chunks(
    file: &mut fs::File,
    stage_bytes: u64,
    state: &mut ResumeState,
    cancel: &CancellationToken,
) -> Result<(), DownloadAbort> {
    let total = state.identity.bytes;
    let mut buffer = vec![0; CHUNK_SIZE as usize];
    let mut verified = BTreeMap::new();
    for (index, expected_hash) in &state.completed_chunks {
        let Some(offset) = index.checked_mul(CHUNK_SIZE) else {
            continue;
        };
        let length = if total == 0 {
            CHUNK_SIZE
        } else {
            total.saturating_sub(offset).min(CHUNK_SIZE)
        };
        if length == 0 || stage_bytes.saturating_sub(offset) < length {
            continue;
        }
        let data = &mut buffer[..length as usize];
        let read = async {
            file.seek(SeekFrom::Start(offset)).await?;
            file.read_exact(data).await
        };
        tokio::select! {
            biased;
            _ = cancel.cancelled() => return Err(DownloadAbort::Paused),
            result = read => result.map_err(|_| DownloadAbort::Failed("读取 Telegram 断点分片失败，请检查磁盘".into()))?,
        };
        if hash_chunk(data) == *expected_hash {
            verified.insert(*index, expected_hash.clone());
        }
    }
    state.completed_chunks = verified;
    Ok(())
}

pub(super) fn contiguous_prefix(state: &mut ResumeState) -> u64 {
    let count = (0..)
        .zip(state.completed_chunks.keys())
        .take_while(|(expected, actual)| *expected == **actual)
        .count() as u64;
    state.completed_chunks.retain(|index, _| *index < count);
    count * CHUNK_SIZE
}

pub(super) async fn checkpoint(
    file: &Mutex<fs::File>,
    path: &Path,
    state: &ResumeState,
) -> Result<(), String> {
    let file = file.lock().await;
    checkpoint_file(&file, path, state).await
}

pub(super) async fn checkpoint_file(
    file: &fs::File,
    path: &Path,
    state: &ResumeState,
) -> Result<(), String> {
    file.sync_data()
        .await
        .map_err(|_| "同步 Telegram 分片到磁盘失败")?;
    save_state(path, state).await
}

pub(crate) async fn save_state(path: &Path, state: &ResumeState) -> Result<(), String> {
    let json = serde_json::to_vec(state).map_err(|_| "序列化 Telegram 分片进度失败")?;
    if json.len() as u64 > MAX_STATE_BYTES {
        return Err("Telegram 分片进度超出可保存范围".into());
    }
    let tmp = path.with_extension("state.tmp");
    stage_length(&tmp).await?;
    let mut file = fs::OpenOptions::new()
        .create(true)
        .write(true)
        .truncate(true)
        .open(&tmp)
        .await
        .map_err(|_| "无法创建 Telegram 断点临时记录")?;
    file.write_all(&json)
        .await
        .map_err(|_| "写入 Telegram 断点记录失败")?;
    file.flush()
        .await
        .map_err(|_| "刷新 Telegram 断点记录失败")?;
    drop(file);
    crate::manager::replace_file_atomically(&tmp, path).await
}

fn hash_chunk(bytes: &[u8]) -> String {
    hex::encode(Sha256::digest(bytes))
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::telegram_mtproto::attachment_identity::fixture_item;

    #[tokio::test]
    async fn reopen_checks_bytes_and_reuses_only_verified_ranges() {
        let directory = tempfile::tempdir().unwrap();
        let stage = directory.path().join(format!("{}.lumaget", Uuid::new_v4()));
        let all = CHUNK_SIZE * 2 + 17;
        let identity = AttachmentIdentity::extract(&fixture_item(all)).unwrap();
        let mut state = initialize(&stage, identity).await.unwrap();
        let first = vec![71; CHUNK_SIZE as usize];
        let second = vec![72; CHUNK_SIZE as usize];
        let tail = [73; 17];
        fs::write(&stage, [&first[..], &second, &tail].concat())
            .await
            .unwrap();
        state.record_chunk(0, &first);
        state.record_chunk(1, &second);
        state.record_chunk(2, &tail);
        save_state(&state_path(&stage), &state).await.unwrap();
        let json = fs::read_to_string(state_path(&stage)).await.unwrap();
        assert!(!json.contains("access_hash"));
        assert!(!json.contains("file_reference"));

        let mut file = fs::OpenOptions::new()
            .read(true)
            .write(true)
            .open(&stage)
            .await
            .unwrap();
        file.seek(SeekFrom::Start(CHUNK_SIZE + 33)).await.unwrap();
        file.write_all(&[0]).await.unwrap();
        file.flush().await.unwrap();
        let mut reopened = load_resume_state(&stage, all).await.unwrap();
        verify_chunks(&mut file, all, &mut reopened, &CancellationToken::new())
            .await
            .unwrap();
        let missing = remaining_chunks(&plan_chunks(all, CHUNK_SIZE), &reopened);
        assert_eq!(
            missing.iter().map(|chunk| chunk.index).collect::<Vec<_>>(),
            [1]
        );

        let other_stage = directory.path().join(format!("{}.lumaget", Uuid::new_v4()));
        fs::copy(state_path(&stage), state_path(&other_stage))
            .await
            .unwrap();
        assert!(load_resume_state(&other_stage, all).await.is_err());
    }

    #[tokio::test]
    async fn old_bitmap_without_attachment_identity_is_preserved() {
        let directory = tempfile::tempdir().unwrap();
        let stage = directory.path().join(format!("{}.lumaget", Uuid::new_v4()));
        let legacy = b"{\"total_bytes\":4,\"chunk_size\":524288,\"completed_chunks\":[0]}";
        fs::write(state_path(&stage), legacy).await.unwrap();
        fs::write(&stage, b"data").await.unwrap();
        assert!(load_resume_state(&stage, 4).await.is_err());
        assert_eq!(fs::read(state_path(&stage)).await.unwrap(), legacy);
        assert_eq!(fs::read(&stage).await.unwrap(), b"data");
    }
}
