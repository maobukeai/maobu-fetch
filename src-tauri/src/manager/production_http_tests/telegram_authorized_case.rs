//! Exercise the local import path using real PDF bytes and a controlled transport.
use super::super::*;
use super::{harness::Harness, telegram_case::isolated_client};
use crate::media_platforms::telegram;
use serde_json::json;

const ORIGINAL: &str = "https://t.me/xianni2/550";
const FIXTURE: &str = "https://www.w3.org/WAI/ER/tests/xhtml/testfiles/resources/pdf/dummy.pdf";
const FILENAME: &str = "w3c-test.pdf";
const SIZE: u64 = 13_264;
const SHA256: &str = "3df79d34abbca99308e79cb94461c1893582604d68329a41fd4bec1885e6adb4";

pub(super) async fn run(app: &AppHandle) {
    let mut harness = Harness::new(app, Some(60)).await;
    let client = isolated_client(&harness).await;
    let preview = telegram::scan(&client, &json!({"urls": [ORIGINAL]}))
        .await
        .expect("scan the user-provided anonymous Telegram preview");
    let post = &preview["posts"][0];
    assert_eq!(post["official_url"], ORIGINAL);
    assert!(post["attachments"].as_array().unwrap().is_empty());
    assert!(harness.manager.list().await.unwrap().is_empty());

    let payload = client
        .get(FIXTURE)
        .timeout(Duration::from_secs(25))
        .send()
        .await
        .expect("obtain the W3C test PDF independently")
        .error_for_status()
        .expect("W3C document response must succeed")
        .bytes()
        .await
        .expect("read the actual PDF payload");
    assert!(payload.starts_with(b"%PDF-1.4"));
    assert_eq!(payload.len() as u64, SIZE);
    assert_eq!(hex::encode(Sha256::digest(&payload)), SHA256);
    let inbox = harness.manager.telegram_inbox().await.unwrap();
    reject_invalid_stages(&harness, &inbox, &payload).await;

    let staged = format!("{}.part", Uuid::new_v4());
    let staged_path = inbox.join(&staged);
    fs::write(&staged_path, &payload).await.unwrap();
    let record = harness
        .manager
        .import_telegram_file(&staged, FILENAME, ORIGINAL, SIZE)
        .await
        .expect("admit the completed fixture through the same production import");
    assert_eq!(record.source, "telegram-authorized");
    assert_eq!(record.url, ORIGINAL);
    assert_eq!(record.file_name, FILENAME);
    assert!(record.headers.is_empty());
    assert!(record.completed_at.is_some());
    assert_eq!(record.status, TaskStatus::Completed);
    assert!(!fs::try_exists(&staged_path).await.unwrap());
    let saved = Path::new(&record.destination).join(&record.file_name);
    assert_eq!(sha256_file(&saved).await.unwrap(), SHA256);
    harness.check_output(&record.id, &payload).await;

    let repeated = harness
        .manager
        .import_telegram_file(&staged, FILENAME, ORIGINAL, SIZE)
        .await
        .expect("repeated notification for the same file must be idempotent");
    assert_eq!(repeated.id, record.id);
    assert_eq!(repeated.completed_at, record.completed_at);
    assert_eq!(harness.manager.list().await.unwrap().len(), 1);

    harness.reopen(app).await;
    let refused = harness
        .manager
        .action(&record.id, "redownload")
        .await
        .expect_err("authorized attachment cannot be replayed as an anonymous HTTP task");
    assert!(refused.contains("Telegram"));
    harness.manager.dispatch_once().await.unwrap();
    let stored = harness.check_output(&record.id, &payload).await;
    assert_eq!(stored.completed_at, record.completed_at);
    assert_eq!(harness.manager.list().await.unwrap().len(), 1);
    harness.manager.shutdown_bt().await.unwrap();
    eprintln!("TELEGRAM_AUTHORIZED_IMPORT transport_fixture=w3c_pdf bytes={SIZE} sha256={SHA256} telegram_account_tested=false");
    eprintln!("TELEGRAM_AUTHORIZED_IMPORT anonymous_official_handoff=true completed=true idempotent=true invalid_stages_rejected=true redownload_not_queued=true");
}

async fn reject_invalid_stages(harness: &Harness, inbox: &Path, payload: &[u8]) {
    let staged = format!("{}.part", Uuid::new_v4());
    let file = inbox.join(&staged);
    fs::write(&file, payload).await.unwrap();
    assert!(harness
        .manager
        .import_telegram_file(&staged, FILENAME, ORIGINAL, SIZE + 1)
        .await
        .is_err());
    let outside = inbox.parent().unwrap().join(&staged);
    fs::write(&outside, payload).await.unwrap();
    let traversal = format!("../{staged}");
    assert!(harness
        .manager
        .import_telegram_file(&traversal, FILENAME, ORIGINAL, SIZE)
        .await
        .is_err());
    assert_eq!(sha256_file(&file).await.unwrap(), SHA256);
    assert_eq!(sha256_file(&outside).await.unwrap(), SHA256);
    assert!(harness.manager.list().await.unwrap().is_empty());
}
