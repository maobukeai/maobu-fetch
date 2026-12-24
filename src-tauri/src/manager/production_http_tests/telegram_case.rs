//! Explicit online audit of Telegram's public widgets and the actual native transfer worker.
use super::super::*;
use super::harness::Harness;
use crate::media_platforms::telegram;
use serde_json::{json, Value};

const PHOTO: &str = "https://t.me/PublicTestGroup/13945135";
const ALBUM: &str = "https://t.me/tgbetachat/2283835";
const VOICE: &str = "https://t.me/X_IAS/5666";
const VIDEO: &str = "https://t.me/TelegramTips/298";
const DOCUMENT: &str = "https://t.me/tdlibchat/28688";
const PRIVATE: &str = "https://t.me/c/1000000000/23/26";
const PROTECTION_SAMPLE: &str = "https://t.me/No_Forward/50";

struct File {
    kind: &'static str,
    extension: &'static str,
    bytes: u64,
    hash: &'static str,
}

// Independently measured from the publisher's anonymous CDN responses. The
// mixed album was linked by its author in telegramdesktop/tdesktop#30068.
const FILES: &[&[File]] = &[
    &[File {
        kind: "image",
        extension: "jpg",
        bytes: 60_549,
        hash: "d7f0daa67df6f2a29cd024e7079c71b7fd121376ff42bf78d73adaff4d1effa0",
    }],
    &[
        File {
            kind: "video",
            extension: "mov",
            bytes: 3_885_444,
            hash: "9f64f01a2ad67dc4219bd53b716c1dc0337bc5949ca2498d71ff7fa78f473529",
        },
        File {
            kind: "image",
            extension: "jpg",
            bytes: 4_933,
            hash: "be8c703982cf4029ee0ca6e363d49fc86f2eea231f6f008c5107425a6756c9e1",
        },
        File {
            kind: "image",
            extension: "jpg",
            bytes: 5_428,
            hash: "7395ae655568254ef706a6ca2964fdcdd77cbf246ab8ed9d646f6938f799b516",
        },
    ],
    &[File {
        kind: "audio",
        extension: "ogg",
        bytes: 1_807_192,
        hash: "5efbd818536afc287972c04845c9cc3b9bf0407c7cb3b5a4bd608e2075306030",
    }],
    &[File {
        kind: "video",
        extension: "mp4",
        bytes: 1_512_423,
        hash: "f7b65f58ad5ad47a07ab3645ce1340833623998725b25428fb9afe514c084cf1",
    }],
];

pub(super) async fn isolated_client(harness: &Harness) -> reqwest::Client {
    let mut settings = harness.manager.settings().await;
    settings.default_retry_policy.connection_timeout_secs = 12;
    if std::env::var("MAOBU_TEST_TELEGRAM_PROXY_ENV").as_deref() == Ok("1") {
        settings.proxy_mode = "manual".into();
        settings.proxy_url = ["HTTPS_PROXY", "HTTP_PROXY", "ALL_PROXY"]
            .iter()
            .find_map(|key| {
                std::env::var(key)
                    .ok()
                    .filter(|value| !value.trim().is_empty())
            })
            .expect("explicit Telegram proxy audit requires a configured environment proxy");
    }
    harness
        .manager
        .save_settings(settings.clone())
        .await
        .unwrap();
    build_client_with_redirect_policy(&settings, reqwest::redirect::Policy::none())
        .expect("isolated credential-free Telegram client")
}

pub(super) async fn run(app: &AppHandle) {
    let harness = Harness::new(app, Some(60)).await;
    let client = isolated_client(&harness).await;
    let batch = telegram::scan(
        &client,
        &json!({"urls":[PHOTO, ALBUM, VOICE, VIDEO, DOCUMENT, PRIVATE, PROTECTION_SAMPLE, PHOTO]}),
    )
    .await
    .expect("one explicit scan for mixed public links");
    let posts = batch["posts"].as_array().unwrap();
    assert_eq!(posts.len(), 7, "exact duplicate input must be suppressed");
    for (index, (post, group)) in posts.iter().zip(FILES.iter()).enumerate() {
        assert_eq!(post["url"], [PHOTO, ALBUM, VOICE, VIDEO][index]);
        assert!(
            post["error"].is_null(),
            "public sample {index} must be usable"
        );
        let files = post["attachments"].as_array().unwrap();
        assert_eq!(
            files.len(),
            group.len(),
            "attachment count for sample {index}"
        );
        for (item, (metadata, expected)) in files.iter().zip(group.iter()).enumerate() {
            transfer(&harness, metadata, expected, index, item).await;
        }
    }

    handoff(&posts[4], DOCUMENT);
    assert!(posts[4]["error"].as_str().unwrap().contains("tdlib.zip"));
    handoff(&posts[5], PRIVATE);
    assert!(posts[6]["attachments"].as_array().unwrap().is_empty());
    verify_date(&client).await;
    assert_eq!(harness.manager.list().await.unwrap().len(), 6);
    harness.manager.shutdown_bt().await.unwrap();
    eprintln!("TELEGRAM_PUBLIC_BATCH transferred=6 document_handoff=true private_handoff=true protected_not_queued=true dates=true");
}

async fn transfer(harness: &Harness, metadata: &Value, expected: &File, index: usize, item: usize) {
    let name = metadata["filename"]
        .as_str()
        .expect("verified attachment filename");
    let url = metadata["url"]
        .as_str()
        .expect("verified attachment source");
    assert!(Url::parse(url).is_ok_and(|value| telegram::media(&value)));
    assert_eq!(metadata["kind"], expected.kind);
    assert_eq!(metadata["bytes"], expected.bytes);
    assert_eq!(
        Path::new(name)
            .extension()
            .and_then(|extension| extension.to_str()),
        Some(expected.extension)
    );
    let request: NewTaskRequest = serde_json::from_value(json!({
        "url":url,"source":"telegram","file_name":name,"expected_checksum":expected.hash,
        "connection_count":1,"user_edited_file_name":true
    }))
    .unwrap();
    let task = harness
        .manager
        .add(request)
        .await
        .expect("queue public attachment through native manager");
    assert_eq!(task.source, "telegram");
    harness.manager.dispatch_once().await.unwrap();
    let row = harness
        .wait_with_timeout(&task.id, TaskStatus::Completed, Duration::from_secs(70))
        .await;
    let path = Path::new(&row.destination).join(&row.file_name);
    assert_eq!(fs::metadata(&path).await.unwrap().len(), expected.bytes);
    assert_eq!(row.total_bytes, expected.bytes);
    assert_eq!(sha256_file(&path).await.unwrap(), expected.hash);
    eprintln!(
        "TELEGRAM_PUBLIC_FILE post={index} item={item} kind={} bytes={} sha256={}",
        expected.kind, expected.bytes, expected.hash
    );
}

fn handoff(post: &Value, url: &str) {
    assert_eq!(post["official_url"], url);
    assert!(post["attachments"].as_array().unwrap().is_empty());
    assert!(post["error"]
        .as_str()
        .is_some_and(|value| !value.trim().is_empty()));
}

async fn verify_date(client: &reqwest::Client) {
    let exact = telegram::scan(client,&json!({
        "scope_url":VIDEO,"date_from":"2021-09-23","date_to":"2021-09-23","utc_offset_minutes":480
    })).await.expect("official public channel date lookup");
    let posts = exact["posts"].as_array().unwrap();
    assert_eq!(posts.len(), 1);
    assert_eq!(posts[0]["url"], VIDEO);
    assert_eq!(posts[0]["date"], "2021-09-23T12:19:39+00:00");
    let private_history = telegram::scan(
        client,
        &json!({
            "scope_url":"https://t.me/tdlibchat","date_from":"2021-11-30","date_to":"2021-11-30"
        }),
    )
    .await
    .expect_err("public group provides an individual preview, not a public history");
    assert!(private_history.contains("历史消息"));
}
