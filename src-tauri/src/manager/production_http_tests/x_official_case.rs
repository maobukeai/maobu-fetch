use super::super::*;
use super::harness::Harness;

const POST_ID: &str = "1349794411333394432";
const SIZE: u64 = 18_026_188;
const SHA256: &str = "f7578de8a5bf5478b09a8b7140790e97a5a86887214ac8e52bfff05758cfcf85";

#[test]
#[ignore = "公开 X 帖子与抖音分享页通过真实 DownloadManager 完成端到端下载验证"]
fn live_twitter_and_douyin_download_end_to_end() {
    let mut context = tauri::generate_context!();
    context.config_mut().app.windows.clear();
    context.config_mut().identifier =
        format!("app.maobu.social.e2e.{}", Uuid::new_v4().simple());
    let app = tauri::Builder::default()
        .any_thread()
        .build(context)
        .unwrap();
    let runtime = tokio::runtime::Builder::new_multi_thread()
        .worker_threads(4)
        .enable_all()
        .build()
        .unwrap();
    runtime.block_on(async {
        let harness = Harness::new(app.handle(), Some(120)).await;
        let mut settings = harness.manager.settings().await;
        settings.proxy_mode = "system".into();
        settings.default_retry_policy.connection_timeout_secs = 20;
        settings.default_retry_policy.max_retries = 3;
        harness.manager.save_settings(settings.clone()).await.unwrap();

        // 1. Twitter/X video via FxEmbed/VxTwitter fallback -> real DownloadManager (8 conns) -> exact size & SHA-256
        let probed = crate::fxembed::probe(POST_ID, &settings)
            .await
            .expect("FxEmbed/VxTwitter public probe should succeed");
        let best_mp4 = probed
            .formats
            .iter()
            .find(|f| f.extension.as_deref() == Some("mp4"))
            .expect("X video should offer MP4 format");
        let mut x_task =
            super::super::tests::test_task(&harness.output, "x-e2e.mp4", CollisionPolicy::Rename);
        x_task.id = Uuid::new_v4().to_string();
        x_task.url = best_mp4.url.clone().unwrap();
        x_task.connection_count = 8;
        x_task.expected_checksum = Some(SHA256.to_owned());
        let cancel = CancellationToken::new();
        let x_row = harness
            .manager
            .run_public_audit_task(x_task, &cancel)
            .await
            .expect("Twitter/X MP4 should complete via DownloadManager");
        let x_file = Path::new(&x_row.destination).join(&x_row.file_name);
        assert_eq!(x_row.downloaded_bytes, SIZE);
        assert_eq!(fs::metadata(&x_file).await.unwrap().len(), SIZE);
        assert_eq!(sha256_file(&x_file).await.unwrap(), SHA256);
        eprintln!("E2E_TWITTER_MP4_OK bytes={SIZE} sha256={SHA256}");

        // 2. Twitter/X 4-photo album via FxEmbed/VxTwitter -> real DownloadManager downloads first orig photo
        let album = crate::fxembed::probe("894001459754180609", &settings)
            .await
            .expect("X 4-photo album should resolve via FxEmbed or VxTwitter fallback");
        assert_eq!(album.formats.len(), 4);
        let mut img_task =
            super::super::tests::test_task(&harness.output, "x-album-1.jpg", CollisionPolicy::Rename);
        img_task.id = Uuid::new_v4().to_string();
        img_task.url = album.formats[0].image_url.clone().unwrap();
        img_task.connection_count = 4;
        let img_row = harness
            .manager
            .run_public_audit_task(img_task, &cancel)
            .await
            .expect("Twitter/X photo should complete via DownloadManager");
        assert!(img_row.downloaded_bytes > 50_000);
        eprintln!("E2E_TWITTER_PHOTO_OK bytes={}", img_row.downloaded_bytes);

        // 3. Douyin share page -> aweme.snssdk.com -> zjcdn.com -> real DownloadManager (8 conns) -> full MP4
        let dy_client = crate::media::metadata_client(
            &settings,
            "https://www.iesdouyin.com/share/video/7694589931460594953/",
        )
        .unwrap();
        let html = dy_client
            .get("https://www.iesdouyin.com/share/video/7694589931460594953/")
            .header(
                reqwest::header::USER_AGENT,
                "Mozilla/5.0 (Linux; Android 13; Mobile) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/132.0.0.0 Mobile Safari/537.36",
            )
            .send()
            .await
            .unwrap()
            .text()
            .await
            .unwrap();
        let marker = html.split_once("window._ROUTER_DATA").unwrap().1;
        let raw_json = marker.trim_start().strip_prefix('=').unwrap().trim_start();
        let root: serde_json::Value = serde_json::Deserializer::from_str(raw_json)
            .into_iter::<serde_json::Value>()
            .next()
            .unwrap()
            .unwrap();
        let item = root["loaderData"]
            .as_object()
            .unwrap()
            .values()
            .filter_map(|v| v.pointer("/videoInfoRes/item_list")?.as_array())
            .flatten()
            .find(|v| v["aweme_id"].as_str() == Some("7694589931460594953"))
            .unwrap();
        let play_url = item["video"]["play_addr"]["url_list"][0]
            .as_str()
            .unwrap()
            .replace("/aweme/v1/playwm/", "/aweme/v1/play/");
        assert!(crate::media_platforms::douyin_public_media(&play_url).is_some());
        let mut dy_task =
            super::super::tests::test_task(&harness.output, "douyin-e2e.mp4", CollisionPolicy::Rename);
        dy_task.id = Uuid::new_v4().to_string();
        dy_task.url = play_url;
        dy_task.connection_count = 8;
        dy_task.headers.insert(
            "Referer".into(),
            "https://www.douyin.com/".into(),
        );
        dy_task.headers.insert(
            "User-Agent".into(),
            "Mozilla/5.0 (Linux; Android 13; Mobile) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/132.0.0.0 Mobile Safari/537.36".into(),
        );
        let dy_row = harness
            .manager
            .run_public_audit_task(dy_task, &cancel)
            .await
            .expect("Douyin MP4 should complete via DownloadManager");
        let dy_file = Path::new(&dy_row.destination).join(&dy_row.file_name);
        let dy_bytes = fs::read(&dy_file).await.unwrap();
        assert_eq!(dy_bytes.len() as u64, dy_row.downloaded_bytes);
        assert!(dy_bytes.len() > 1_000_000, "Douyin MP4 unexpectedly small: {}", dy_bytes.len());
        assert_eq!(&dy_bytes[4..8], b"ftyp", "Douyin output must be a valid MP4 container");
        eprintln!("E2E_DOUYIN_MP4_OK bytes={}", dy_bytes.len());
    });
}

#[test]
#[ignore = "公开 X 原帖联网验证，通过官方卡片和真实下载管理器完成下载"]
fn live_twitter_official_card_downloads_end_to_end() {
    let mut context = tauri::generate_context!();
    context.config_mut().app.windows.clear();
    context.config_mut().identifier =
        format!("app.maobu.xofficial.test.{}", Uuid::new_v4().simple());
    let app = tauri::Builder::default()
        .any_thread()
        .build(context)
        .unwrap();
    let runtime = tokio::runtime::Builder::new_multi_thread()
        .worker_threads(4)
        .enable_all()
        .build()
        .unwrap();
    runtime.block_on(download_card(app.handle()));
}

async fn download_card(app: &AppHandle) {
    use crate::media_platforms::{
        convert_twitter_tweet_to_yt_dlp_json, fetch_twitter_tweet_detail_with_client,
    };

    let harness = Harness::new(app, Some(120)).await;
    let mut settings = harness.manager.settings().await;
    settings.proxy_mode = "system".into();
    settings.default_retry_policy.connection_timeout_secs = 20;
    settings.default_retry_policy.max_retries = 3;
    harness
        .manager
        .save_settings(settings.clone())
        .await
        .unwrap();
    let client =
        crate::media::metadata_client(&settings, "https://cdn.syndication.twimg.com/").unwrap();
    let mut post = fetch_twitter_tweet_detail_with_client(POST_ID, &client).await;
    for _ in 0..2 {
        if post.is_ok() {
            break;
        }
        tokio::time::sleep(Duration::from_millis(500)).await;
        post = fetch_twitter_tweet_detail_with_client(POST_ID, &client).await;
    }
    let post = post.expect("public X embed metadata should be reachable");
    let result = convert_twitter_tweet_to_yt_dlp_json(&post).unwrap();
    let best = &result["formats"][0];
    assert_eq!(best["height"], 720);

    let mut task =
        super::super::tests::test_task(&harness.output, "x-card.mp4", CollisionPolicy::Rename);
    task.id = Uuid::new_v4().to_string();
    task.url = best["url"].as_str().unwrap().to_owned();
    task.connection_count = 8;
    task.expected_checksum = Some(SHA256.to_owned());
    let cancel = CancellationToken::new();
    let watchdog = cancel.clone();
    let deadline = tokio::spawn(async move {
        tokio::time::sleep(Duration::from_secs(125)).await;
        watchdog.cancel();
    });
    let row = harness.manager.run_public_audit_task(task, &cancel).await;
    deadline.abort();
    let row = row.expect("official X card MP4 should complete through the real DownloadManager");
    let file = Path::new(&row.destination).join(&row.file_name);
    assert_eq!(row.downloaded_bytes, SIZE);
    assert_eq!(fs::metadata(&file).await.unwrap().len(), SIZE);
    assert_eq!(sha256_file(&file).await.unwrap(), SHA256);
    eprintln!("X_OFFICIAL_CARD_COMPLETE bytes={SIZE} sha256={SHA256}");
}
