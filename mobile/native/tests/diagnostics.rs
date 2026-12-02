#[path = "../src/diagnostics.rs"]
mod diagnostics;
#[path = "../src/diagnostics/ledger.rs"]
mod ledger;

use ledger::{Entry, Event, Ledger, Severity, MAX_ENTRIES, RETENTION_SECS};
use std::{
    fs,
    path::{Path, PathBuf},
};

// The application uses its shared UTC formatter for the timestamp column.
fn format_unix_seconds(secs: u64) -> String {
    secs.to_string()
}

struct Fixture(PathBuf);

impl Fixture {
    fn new() -> Self {
        let path =
            std::env::temp_dir().join(format!("maobu-diagnostics-test-{}", uuid::Uuid::new_v4()));
        fs::create_dir(&path).unwrap();
        Self(path)
    }

    fn path(&self) -> &Path {
        &self.0
    }
}

impl Drop for Fixture {
    fn drop(&mut self) {
        let nested = self.0.join("diagnostics");
        for root in [&self.0, &nested] {
            for name in ["recent.json", "recent.tmp"] {
                let _ = fs::remove_file(root.join(name));
            }
        }
        let _ = fs::remove_dir(nested);
        let _ = fs::remove_dir(&self.0);
    }
}

fn entry(unix_secs: u64, event: Event) -> Entry {
    Entry { unix_secs, event }
}

#[test]
fn private_ledger_survives_reopen_and_applies_exact_24_hour_bounds() {
    let fixture = Fixture::new();
    let now = 2_000_000;
    let cutoff = now - RETENTION_SECS;
    let mut ledger = Ledger::open(fixture.path()).unwrap();
    ledger
        .record(entry(cutoff - 1, Event::EngineReady), cutoff - 1)
        .unwrap();
    ledger
        .record(entry(cutoff, Event::EngineReady), cutoff)
        .unwrap();
    ledger
        .record(entry(now, Event::TaskCreateFailed), now)
        .unwrap();
    fs::write(
        fixture.path().join("recent.json"),
        serde_json::to_vec(&[
            entry(cutoff - 1, Event::EngineReady),
            entry(cutoff, Event::EngineReady),
            entry(now + 1, Event::TaskActionFailed),
            entry(now, Event::TaskCreateFailed),
        ])
        .unwrap(),
    )
    .unwrap();

    let recent = Ledger::open(fixture.path()).unwrap().recent(now).unwrap();
    assert_eq!(
        recent,
        [
            entry(cutoff, Event::EngineReady),
            entry(now, Event::TaskCreateFailed)
        ]
    );
    assert_eq!(
        Ledger::open(fixture.path())
            .unwrap()
            .recent(now + RETENTION_SECS + 1)
            .unwrap(),
        []
    );
}

#[test]
fn ledger_retains_newest_256_records_even_after_restart() {
    let fixture = Fixture::new();
    let now = 2_000_000;
    let mut ledger = Ledger::open(fixture.path()).unwrap();
    for second in now..now + MAX_ENTRIES as u64 + 10 {
        ledger
            .record(entry(second, Event::TransferFailed), second)
            .unwrap();
    }
    let recent = Ledger::open(fixture.path())
        .unwrap()
        .recent(now + 300)
        .unwrap();
    assert_eq!(recent.len(), MAX_ENTRIES);
    assert_eq!(recent.first().unwrap().unix_secs, now + 10);
    assert_eq!(
        recent.last().unwrap().unix_secs,
        now + MAX_ENTRIES as u64 + 9
    );
}

#[test]
fn unexpected_persisted_fields_and_third_party_targets_are_excluded() {
    let fixture = Fixture::new();
    let path = fixture.path().join("recent.json");
    fs::write(
        &path,
        r#"[{"unix_secs":20260601,"event":"engine_ready","url":"https://user:pass@example.test"}]"#,
    )
    .unwrap();
    assert_eq!(
        Ledger::open(fixture.path()).err().unwrap().kind(),
        std::io::ErrorKind::InvalidData
    );
    fs::write(&path, vec![b' '; 64 * 1024 + 1]).unwrap();
    assert_eq!(
        Ledger::open(fixture.path()).err().unwrap().kind(),
        std::io::ErrorKind::InvalidData
    );
    assert!(Event::trace("librqbit::tracker", Severity::Error, Some(9)).is_none());
    assert!(Event::trace("maobu_mobile_other::manager", Severity::Error, Some(9)).is_none());
    assert!(Event::command_failure("https://user:pass@example.test").is_none());
    assert_eq!(Event::EngineReady.label().0, "INFO");
}

#[tokio::test]
async fn export_only_returns_static_codes_and_flushes_prior_events() {
    let fixture = Fixture::new();
    diagnostics::init(fixture.path());
    let empty = serde_json::to_value(diagnostics::export_recent().await.unwrap()).unwrap();
    assert_eq!(empty, serde_json::json!({"text":"", "entry_count":0}));

    diagnostics::record(diagnostics::Event::EngineReady);
    diagnostics::record_task_status(Some("failed"));
    diagnostics::record_task_status(Some("remote-changed"));
    diagnostics::record_task_status(Some("completed"));
    assert_eq!(
        diagnostics::Event::command_failure("settings_save"),
        Some(diagnostics::Event::SettingsSaveFailed)
    );
    let diagnostic = diagnostics::Event::trace(
        "maobu_mobile::bt::https://user:secret@example.test?token=secret",
        diagnostics::Severity::Warning,
        Some(12),
    )
    .unwrap();
    diagnostics::record(diagnostic);
    let snapshot = serde_json::to_value(diagnostics::export_recent().await.unwrap()).unwrap();
    assert_eq!(snapshot["entry_count"], 4);
    let text = snapshot["text"].as_str().unwrap();
    assert!(text.contains("下载任务失败"));
    assert!(text.contains("下载源已变化"));
    assert!(text.contains("BT 内核 (行 12)"));
    let stored =
        fs::read_to_string(fixture.path().join("diagnostics").join("recent.json")).unwrap();
    for secret in ["secret", "example.test", "token", "https://", "user:"] {
        assert!(!stored.contains(secret));
        assert!(!text.contains(secret));
    }
}
