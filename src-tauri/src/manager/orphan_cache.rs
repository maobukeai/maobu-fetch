//! Finds removable HTTP recovery files inside an identified task workspace.
use super::{http_stream_checkpoint, is_window_part_name, temp_layout};
use crate::{models::CacheClearResult, store::Store};
use std::{
    collections::HashSet,
    ffi::OsStr,
    fs,
    io::{ErrorKind, Read},
    path::{Path, PathBuf},
    time::SystemTime,
};
use uuid::Uuid;

#[cfg(windows)]
mod windows;

const ROOT: &str = "_maobu_tmp";
const MAX_LAYOUT_BYTES: u64 = 4096;

#[derive(Debug, PartialEq, Eq)]
pub(crate) struct Residue {
    pub task_id: String,
    directory: PathBuf,
    basename: String,
    marker: FileStamp,
    shards: Vec<FileStamp>,
}

impl Residue {
    pub(crate) fn total_bytes(&self) -> u64 {
        self.shards
            .iter()
            .fold(0u64, |sum, file| sum.saturating_add(file.bytes))
    }

    pub(crate) fn file_count(&self) -> usize {
        self.shards.len()
    }
}

#[derive(Debug, PartialEq, Eq)]
struct FileStamp {
    name: String,
    bytes: u64,
    modified: Option<SystemTime>,
}

impl FileStamp {
    fn read(path: &Path, name: String) -> Option<Self> {
        let metadata = fs::symlink_metadata(path).ok()?;
        Self::from_metadata(name, &metadata)
    }

    fn from_metadata(name: String, metadata: &fs::Metadata) -> Option<Self> {
        (metadata.is_file() && !temp_layout::redirected(metadata)).then(|| Self {
            name,
            bytes: metadata.len(),
            modified: metadata.modified().ok(),
        })
    }
}

pub(crate) fn inspect(
    destination: &Path,
    registered: &HashSet<String>,
) -> Result<Vec<Residue>, String> {
    if !destination.is_absolute() {
        return Ok(Vec::new());
    }
    let destination = match fs::canonicalize(destination) {
        Ok(path) => path,
        Err(error) if error.kind() == ErrorKind::NotFound => return Ok(Vec::new()),
        Err(error) => return Err(format!("检查下载目录失败：{error}")),
    };
    let root = destination.join(ROOT);
    if !direct_directory(&root, &destination) {
        return Ok(Vec::new());
    }
    let mut candidates = Vec::new();
    for entry in fs::read_dir(&root).map_err(|error| format!("读取下载缓存失败：{error}"))?
    {
        let entry = entry.map_err(|error| format!("读取缓存项目失败：{error}"))?;
        let name = entry.file_name();
        let Some(task_id) = name.to_str().filter(|name| canonical_task_id(name)) else {
            continue;
        };
        if !registered.contains(task_id) {
            if let Some(residue) = snapshot(&entry.path(), task_id) {
                candidates.push(residue);
            }
        }
    }
    Ok(candidates)
}

pub(crate) async fn clear(
    store: &Store,
    candidates: Vec<Residue>,
) -> Result<CacheClearResult, String> {
    let mut total = CacheClearResult {
        freed_bytes: 0,
        deleted_files_count: 0,
    };
    for entry in candidates {
        if let Some(result) = store
            .with_missing_task(&entry.task_id, || remove(&entry))
            .await?
        {
            total.freed_bytes = total.freed_bytes.saturating_add(result.freed_bytes);
            total.deleted_files_count = total
                .deleted_files_count
                .saturating_add(result.deleted_files_count);
        }
    }
    Ok(total)
}

fn snapshot(directory: &Path, task_id: &str) -> Option<Residue> {
    let root = directory.parent()?;
    if root.file_name() != Some(OsStr::new(ROOT))
        || !direct_directory(root, root.parent()?)
        || !direct_directory(directory, root)
    {
        return None;
    }
    let marker_path = directory.join(temp_layout::LAYOUT);
    let marker = FileStamp::read(&marker_path, temp_layout::LAYOUT.to_owned())?;
    if marker.bytes > MAX_LAYOUT_BYTES {
        return None;
    }
    let mut raw = Vec::new();
    fs::File::open(&marker_path)
        .ok()?
        .take(MAX_LAYOUT_BYTES + 1)
        .read_to_end(&mut raw)
        .ok()?;
    if raw.len() as u64 != marker.bytes {
        return None;
    }
    let basename = temp_layout::owned_cache_basename(&raw, task_id)?;
    let part_prefix = format!("{basename}.part");
    let merged = format!("{basename}.merge");
    let mut shards = Vec::new();
    for item in fs::read_dir(directory).ok()? {
        let item = item.ok()?;
        let name = item.file_name().into_string().ok()?;
        if name == temp_layout::LAYOUT {
            continue;
        }
        let stamp = FileStamp::read(&item.path(), name)?;
        if stamp.name != basename
            && stamp.name != merged
            && !shard_name(&stamp.name, &part_prefix)
            && !http_stream_checkpoint::is_cache_sidecar(&stamp.name, stamp.bytes)
        {
            return None;
        }
        shards.push(stamp);
    }
    if shards.is_empty() {
        return None;
    }
    shards.sort_unstable_by(|a, b| a.name.cmp(&b.name));
    Some(Residue {
        task_id: task_id.to_owned(),
        directory: directory.to_owned(),
        basename,
        marker,
        shards,
    })
}

fn remove(entry: &Residue) -> Result<CacheClearResult, String> {
    #[cfg(windows)]
    let mut directories = windows::lock_directories(&entry.directory)?;
    if snapshot(&entry.directory, &entry.task_id).as_ref() != Some(entry) {
        return Err("下载缓存已变化，请重新检查后再清理。".into());
    }
    for shard in &entry.shards {
        remove_file(&entry.directory, shard)
            .map_err(|error| format!("清理下载分片时停止，请重新检查：{error}"))?;
    }
    remove_file(&entry.directory, &entry.marker)
        .map_err(|error| format!("删除下载缓存记录失败：{error}"))?;
    #[cfg(windows)]
    drop(directories.pop());
    fs::remove_dir(&entry.directory).map_err(|error| format!("清理空缓存目录失败：{error}"))?;
    Ok(CacheClearResult {
        freed_bytes: entry.total_bytes(),
        deleted_files_count: entry.file_count(),
    })
}

#[cfg(windows)]
use windows::remove_file;

#[cfg(not(windows))]
fn remove_file(directory: &Path, expected: &FileStamp) -> std::io::Result<()> {
    let path = directory.join(&expected.name);
    if FileStamp::read(&path, expected.name.clone()).as_ref() != Some(expected) {
        return Err(std::io::Error::other("分片已变化"));
    }
    fs::remove_file(path)
}

fn direct_directory(path: &Path, parent: &Path) -> bool {
    fs::symlink_metadata(path)
        .is_ok_and(|metadata| metadata.is_dir() && !temp_layout::redirected(&metadata))
        && fs::canonicalize(path)
            .is_ok_and(|canonical| canonical == path && canonical.parent() == Some(parent))
}

fn canonical_task_id(task_id: &str) -> bool {
    Uuid::parse_str(task_id)
        .is_ok_and(|uuid| uuid.get_version_num() == 4 && uuid.to_string() == task_id)
}

fn shard_name(name: &str, prefix: &str) -> bool {
    name.strip_prefix(prefix)
        .is_some_and(|index| index.parse::<u32>().is_ok() || is_window_part_name(name, prefix))
}
