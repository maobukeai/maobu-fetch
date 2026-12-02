use serde::{Deserialize, Serialize};
use std::{
    collections::VecDeque,
    fs::{self, File, OpenOptions},
    io::{self, Read, Write},
    path::{Path, PathBuf},
};

pub const RETENTION_SECS: u64 = 24 * 60 * 60;
pub const MAX_ENTRIES: usize = 256;
const MAX_FILE_BYTES: u64 = 64 * 1024;
const FILE_NAME: &str = "recent.json";
const PENDING_NAME: &str = "recent.tmp";

#[derive(Clone, Copy, Debug, Eq, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case", deny_unknown_fields)]
pub enum Event {
    EngineReady,
    EngineInitFailed,
    TaskCreateFailed,
    TaskActionFailed,
    TaskRefreshFailed,
    TrackerUpdateFailed,
    PreviewOpenFailed,
    SettingsSaveFailed,
    TransferFailed,
    TransferSourceChanged,
    Trace {
        component: Component,
        severity: Severity,
        line: Option<u32>,
    },
}

#[derive(Clone, Copy, Debug, Eq, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum Component {
    Transfer,
    Bt,
    Storage,
    Media,
    Cloud,
}

#[derive(Clone, Copy, Debug, Eq, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum Severity {
    Warning,
    Error,
}

#[derive(Clone, Copy, Debug, Eq, PartialEq, Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
pub struct Entry {
    pub unix_secs: u64,
    pub event: Event,
}

impl Event {
    pub fn command_failure(command: &str) -> Option<Self> {
        Some(match command {
            "init" => Self::EngineInitFailed,
            "task_add" | "bt_task_add" => Self::TaskCreateFailed,
            "task_action" | "task_archive" | "task_remove" => Self::TaskActionFailed,
            "task_refresh_url" => Self::TaskRefreshFailed,
            "bt_update_trackers" => Self::TrackerUpdateFailed,
            "http_preview_open" | "bt_preview_open" => Self::PreviewOpenFailed,
            "settings_save" => Self::SettingsSaveFailed,
            _ => return None,
        })
    }

    pub fn trace(target: &str, severity: Severity, line: Option<u32>) -> Option<Self> {
        let mut path = target.split("::");
        if path.next()? != "maobu_mobile" {
            return None;
        }
        let component = match path.next()? {
            "manager" | "proxy" => Component::Transfer,
            "bt" => Component::Bt,
            "store" => Component::Storage,
            "media" | "media_muxer" | "media_platforms" | "m3u8" => Component::Media,
            "cloud" | "quark" | "lanzou" | "pikpak" | "pan123" | "baidupan" => Component::Cloud,
            _ => return None,
        };
        Some(Self::Trace {
            component,
            severity,
            line,
        })
    }

    pub fn label(self) -> (&'static str, &'static str) {
        match self {
            Self::EngineReady => ("INFO", "下载引擎已启动"),
            Self::EngineInitFailed => ("ERROR", "下载引擎启动失败"),
            Self::TaskCreateFailed => ("WARN", "创建任务失败"),
            Self::TaskActionFailed => ("WARN", "执行任务操作失败"),
            Self::TaskRefreshFailed => ("WARN", "更新任务链接失败"),
            Self::TrackerUpdateFailed => ("WARN", "更新 BT Tracker 失败"),
            Self::PreviewOpenFailed => ("WARN", "打开下载预览失败"),
            Self::SettingsSaveFailed => ("WARN", "写入设置失败"),
            Self::TransferFailed => ("ERROR", "下载任务失败"),
            Self::TransferSourceChanged => ("WARN", "下载源已变化"),
            Self::Trace {
                component,
                severity,
                ..
            } => {
                let scope = match component {
                    Component::Transfer => "下载内核",
                    Component::Bt => "BT 内核",
                    Component::Storage => "任务存储",
                    Component::Media => "媒体处理",
                    Component::Cloud => "网盘处理",
                };
                let level = match severity {
                    Severity::Warning => "WARN",
                    Severity::Error => "ERROR",
                };
                (level, scope)
            }
        }
    }
}

pub struct Ledger {
    directory: PathBuf,
    entries: VecDeque<Entry>,
    dirty: bool,
}

impl Ledger {
    pub fn open(directory: &Path) -> io::Result<Self> {
        fs::create_dir_all(directory)?;
        let path = directory.join(FILE_NAME);
        let entries = match File::open(path) {
            Ok(file) => {
                let mut data = Vec::new();
                file.take(MAX_FILE_BYTES + 1).read_to_end(&mut data)?;
                if data.len() as u64 > MAX_FILE_BYTES {
                    return Err(io::Error::new(
                        io::ErrorKind::InvalidData,
                        "diagnostics size",
                    ));
                }
                serde_json::from_slice(&data)?
            }
            Err(error) if error.kind() == io::ErrorKind::NotFound => VecDeque::new(),
            Err(error) => return Err(error),
        };
        Ok(Self {
            directory: directory.to_owned(),
            entries,
            dirty: false,
        })
    }

    fn retain_recent(&mut self, now: u64) -> bool {
        let len = self.entries.len();
        let cutoff = now.saturating_sub(RETENTION_SECS);
        self.entries
            .retain(|entry| (cutoff..=now).contains(&entry.unix_secs));
        self.entries
            .drain(..self.entries.len().saturating_sub(MAX_ENTRIES));
        self.entries.len() != len
    }

    pub fn record(&mut self, entry: Entry, now: u64) -> io::Result<()> {
        self.entries.push_back(entry);
        self.retain_recent(now);
        self.dirty = true;
        self.flush()
    }

    pub fn recent(&mut self, now: u64) -> io::Result<Vec<Entry>> {
        self.dirty |= self.retain_recent(now);
        self.flush()?;
        let mut entries: Vec<_> = self.entries.iter().copied().collect();
        entries.sort_by_key(|entry| entry.unix_secs);
        Ok(entries)
    }

    fn flush(&mut self) -> io::Result<()> {
        if !self.dirty {
            return Ok(());
        }
        let pending = self.directory.join(PENDING_NAME);
        match fs::remove_file(&pending) {
            Ok(()) => {}
            Err(error) if error.kind() == io::ErrorKind::NotFound => {}
            Err(error) => return Err(error),
        }
        let mut writer = OpenOptions::new()
            .write(true)
            .create_new(true)
            .open(&pending)?;
        serde_json::to_writer(&mut writer, &self.entries)?;
        writer.flush()?;
        drop(writer);
        fs::rename(pending, self.directory.join(FILE_NAME))?;
        self.dirty = false;
        Ok(())
    }
}
