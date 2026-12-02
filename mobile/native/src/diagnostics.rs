#[path = "diagnostics/ledger.rs"]
mod ledger;

use ledger::{Entry, Ledger};
pub(crate) use ledger::{Event, Severity};
use serde::Serialize;
use std::{
    fmt::Write,
    io,
    path::{Path, PathBuf},
    sync::{mpsc, OnceLock},
    thread,
    time::SystemTime,
};
use tokio::sync::oneshot;

static WRITER: OnceLock<Option<mpsc::SyncSender<Message>>> = OnceLock::new();

enum Message {
    Record(Entry),
    Export(oneshot::Sender<io::Result<Vec<Entry>>>),
}

#[derive(Serialize)]
pub(crate) struct Export {
    text: String,
    entry_count: usize,
}

pub(crate) fn init(data_dir: &Path) {
    WRITER.get_or_init(|| {
        let (sender, receiver) = mpsc::sync_channel(ledger::MAX_ENTRIES);
        let directory = data_dir.join("diagnostics");
        thread::Builder::new()
            .name("maobu-diagnostics".to_owned())
            .spawn(move || run_writer(directory, receiver))
            .ok()
            .map(|_| sender)
    });
}

fn now() -> u64 {
    SystemTime::now()
        .duration_since(SystemTime::UNIX_EPOCH)
        .map_or(0, |time| time.as_secs())
}

pub(crate) fn record(event: Event) {
    if let Some(sender) = WRITER.get().and_then(Option::as_ref) {
        let _ = sender.try_send(Message::Record(Entry {
            unix_secs: now(),
            event,
        }));
    }
}

pub(crate) fn record_task_status(status: Option<&str>) {
    match status {
        Some("failed") => record(Event::TransferFailed),
        Some("remote-changed") => record(Event::TransferSourceChanged),
        _ => {}
    }
}

fn run_writer(directory: PathBuf, receiver: mpsc::Receiver<Message>) {
    let mut ledger = None;
    for message in receiver {
        let active = match &mut ledger {
            Some(active) => Ok(active),
            None => Ledger::open(&directory).map(|opened| ledger.insert(opened)),
        };
        match message {
            Message::Record(entry) => {
                // 诊断是辅助功能。写入失败时保留内存记录，下一次写入或导出重试。
                let _ = active.and_then(|active| active.record(entry, now()));
            }
            Message::Export(reply) => {
                let _ = reply.send(active.and_then(|active| active.recent(now())));
            }
        }
    }
}

pub(crate) async fn export_recent() -> Result<Export, String> {
    let sender = WRITER
        .get()
        .and_then(Option::as_ref)
        .ok_or("诊断记录尚未就绪，请重新打开应用")?
        .clone();
    let (reply, result) = oneshot::channel();
    tokio::task::spawn_blocking(move || sender.send(Message::Export(reply)))
        .await
        .map_err(|_| "诊断导出被中断，请重试")?
        .map_err(|_| "诊断服务不可用，请重新打开应用")?;
    let entries = result
        .await
        .map_err(|_| "诊断导出被中断，请重试")?
        .map_err(|_| "无法读取应用诊断，请检查设备存储后重试")?;
    let entry_count = entries.len();
    let mut text = String::new();
    if entry_count > 0 {
        let _ = writeln!(
            text,
            "猫步下载器 Android 诊断 {} · 最近 24 小时 · UTC",
            env!("CARGO_PKG_VERSION")
        );
    }
    for entry in entries {
        let time = crate::format_unix_seconds(entry.unix_secs);
        let (level, label) = entry.event.label();
        let _ = write!(text, "{time} [{level}] {label}");
        if let Event::Trace {
            line: Some(line), ..
        } = entry.event
        {
            let _ = write!(text, " (行 {line})");
        }
        text.push('\n');
    }
    Ok(Export { text, entry_count })
}
