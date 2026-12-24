//! Windows native-context tests of the actual manager, database and HTTP workers.
//! No windows, single-instance plugin, bridge listener or real user data are created.
use super::*;
mod backpressure_cases;
mod bridge_cases;
mod bt_bandwidth;
mod bt_public_ubuntu;
mod creation_cases;
mod fixture;
mod harness;
mod lifecycle_cases;
mod protocol_cases;
mod publication_cases;
mod quark_refresh_case;
mod recovery_cases;
mod recording_fixture;
mod recording_cases;
mod scenarios;
mod site_cases;
mod public_webview;
mod startup_cases;
mod telegram_authorized_case;
mod telegram_case;
mod telegram_mtproto_case;
mod cloud_file_case;
mod cloud_content_cases;
mod cloud_content_fixture;
mod support;
mod transfer_cases;
mod x_official_case;

#[test]
fn native_manager_http_downloads_are_integral_resumable_and_cancellable() {
    let mut context = tauri::generate_context!();
    context.config_mut().app.windows.clear();
    context.config_mut().identifier = format!("app.maobu.test.{}", Uuid::new_v4().simple());
    let app = tauri::Builder::default()
        .any_thread()
        .build(context)
        .expect("build isolated Wry context without any visible window");
    let runtime = tokio::runtime::Builder::new_multi_thread()
        .worker_threads(4)
        .enable_all()
        .build()
        .unwrap();
    // Keep the aggregate on the heap instead of moving its large, ungrouped
    // future through block_on's test-thread stack. The runtime/thread stack
    // configuration and every scenario remain unchanged.
    let scenarios = Box::pin(scenarios::run(app.handle().clone()));
    eprintln!(
        "NATIVE_MANAGER_FUTURE ungrouped_bytes={}",
        std::mem::size_of_val(scenarios.as_ref().get_ref())
    );
    if std::env::var("MAOBU_TEST_NATIVE_ONLY").as_deref() == Ok("future-size") {
        eprintln!("NATIVE_MANAGER_FUTURE diagnostic_only=true scenarios_executed=false");
        return;
    }
    runtime.block_on(scenarios);
}

#[test]
#[ignore = "显式授权的百度网盘端到端真实下载测试；仅读取环境变量，不读取或输出任何个人凭证"]
fn live_baidu_share_downloads_end_to_end() {
    let share_url = std::env::var("MAOBU_TEST_BAIDU_SHARE").expect("请设置 MAOBU_TEST_BAIDU_SHARE");
    let cookie = std::env::var("MAOBU_TEST_BAIDU_COOKIE").expect("请设置 MAOBU_TEST_BAIDU_COOKIE");

    let mut context = tauri::generate_context!();
    context.config_mut().app.windows.clear();
    context.config_mut().identifier = format!("app.maobu.baidu.live.{}", Uuid::new_v4().simple());
    let app = tauri::Builder::default()
        .any_thread()
        .build(context)
        .expect("build isolated Wry context");
    let runtime = tokio::runtime::Builder::new_multi_thread()
        .worker_threads(4)
        .enable_all()
        .build()
        .unwrap();

    runtime.block_on(async move {
        let harness = harness::Harness::new(app.handle(), Some(240)).await;
        let mut settings = harness.manager.settings().await;
        settings.connections_per_download = 16;
        settings.default_retry_policy.connection_timeout_secs = 20;
        settings.default_retry_policy.max_retries = 2;
        harness.manager.save_settings(settings).await.unwrap();

        let info = crate::baidupan::inspect_baidu_share(&share_url, None, Some(&cookie))
            .await
            .expect("inspect_baidu_share failed");
        let file = info
            .files
            .iter()
            .find(|f| f.kind == "drive#file")
            .expect("share must contain at least one file");
        let direct = crate::baidupan::resolve_baidu_file(
            &info.surl,
            &file.id,
            info.share_id.as_deref(),
            info.uk.as_deref(),
            info.sign.as_deref(),
            info.timestamp,
            info.seckey.as_deref(),
            info.randsk.as_deref(),
            Some(&cookie),
        )
        .await
        .expect("resolve_baidu_file failed");

        let parsed_direct = url::Url::parse(&direct.url).ok();
        eprintln!(
            "BAIDU_LIVE_DIRECT host={:?} path={:?} has_cookie={} ua={:?} referer={:?}",
            parsed_direct.as_ref().and_then(|u| u.host_str()),
            parsed_direct.as_ref().map(|u| u.path()),
            direct.headers.keys().any(|k| k.eq_ignore_ascii_case("cookie")),
            direct.headers.get("User-Agent"),
            direct.headers.get("Referer"),
        );

        let mut task = super::tests::test_task(
            &harness.output,
            &file.name,
            CollisionPolicy::Rename,
        );
        task.id = Uuid::new_v4().to_string();
        task.url = direct.url;
        task.headers = direct.headers;
        task.connection_count = 16;
        task.max_retries = 2;
        task.created_at = now();
        task.proxy_override = None;
        harness
            .manager
            .store
            .create_task_with_name_intent(&task, true)
            .await
            .unwrap();
        harness.manager.dispatch_once().await.unwrap();

        let deadline = tokio::time::Instant::now() + Duration::from_secs(180);
        let final_row = loop {
            let row = harness.row(&task.id).await;
            let final_host = row.final_url.as_deref().and_then(|u| url::Url::parse(u).ok()).and_then(|u| u.host_str().map(str::to_owned));
            eprintln!(
                "BAIDU_LIVE status={:?} final_host={:?} bytes={}/{} conns={} speed={}",
                row.status, final_host, row.downloaded_bytes, row.total_bytes, row.active_connections, row.speed
            );
            if row.status == TaskStatus::Completed {
                break row;
            }
            assert!(
                !matches!(row.status, TaskStatus::Failed | TaskStatus::RemoteChanged | TaskStatus::Cancelled),
                "baidu download failed: {:?} err={:?}",
                row.status,
                row.error.as_deref().map(redact_sensitive)
            );
            assert!(tokio::time::Instant::now() < deadline, "baidu live download timed out after 180s");
            tokio::time::sleep(Duration::from_secs(2)).await;
        };
        let out_path = Path::new(&final_row.destination).join(&final_row.file_name);
        let meta = fs::metadata(&out_path).await.expect("completed output file must exist");
        assert!(meta.len() > 0);
        assert_eq!(meta.len(), final_row.total_bytes);
        eprintln!(
            "BAIDU_LIVE_COMPLETE file={} size={}",
            final_row.file_name,
            meta.len()
        );
    });
}

#[test]
#[ignore = "真实网络 Twitter/X 端到端诊断测试"]
fn live_twitter_downloads_end_to_end() {
    let mut context = tauri::generate_context!();
    context.config_mut().app.windows.clear();
    context.config_mut().identifier = format!("app.maobu.twitter.live.{}", Uuid::new_v4().simple());
    let app = tauri::Builder::default()
        .any_thread()
        .build(context)
        .expect("build isolated Wry context");
    let runtime = tokio::runtime::Builder::new_multi_thread()
        .worker_threads(4)
        .enable_all()
        .build()
        .unwrap();

    runtime.block_on(async move {
        let proxy = std::env::var("HTTPS_PROXY")
            .or_else(|_| std::env::var("HTTP_PROXY"))
            .unwrap_or_else(|_| "http://127.0.0.1:7890".to_string());
        let harness = harness::Harness::new(app.handle(), Some(240)).await;
        let mut settings = harness.manager.settings().await;
        settings.proxy_mode = "manual".into();
        settings.proxy_url = proxy.clone();
        settings.connections_per_download = 8;
        harness.manager.save_settings(settings.clone()).await.unwrap();

        let test_urls = [
            "https://x.com/LerSentAI/status/2130703192363258015/video/1?a=iFe7WWRVGdW8ZNyFn2Q&s=19",
            "https://x.com/LerSentAI/status/2130690912007418137",
            "https://x.com/i/status/1845442658397049011",
        ];

        for (idx, url) in test_urls.iter().enumerate() {
            eprintln!("=== PROBE #{idx}: {url} ===");
            let fx = crate::fxembed::through_proxy(url, &proxy).await;
            eprintln!("  fxembed::through_proxy => {:?}", fx.as_ref().map(|r| r.as_ref().map(|(p, _)| (p.title.clone(), p.formats.len(), p.formats.first().map(|f| (f.id.clone(), f.label.clone(), f.extension.clone(), f.url.clone()))))));
            let probed = crate::media::guest::probe_with_store(
                app.handle(),
                &settings,
                url,
                (None, None, None),
                false,
                &harness.manager.store,
            )
            .await;
            eprintln!(
                "  media::probe => {:?}",
                probed.as_ref().map(|p| (
                    p.title.clone(),
                    p.extractor.clone(),
                    p.media_type.clone(),
                    p.formats.len(),
                    p.formats
                        .iter()
                        .take(3)
                        .map(|f| (f.id.clone(), f.label.clone(), f.extension.clone()))
                        .collect::<Vec<_>>()
                ))
            );
        }

        // Case A: Desktop full media task (as created by desktop UI from fxembed probe)
        let user_url = test_urls[0];
        let probed = crate::media::guest::probe_with_store(
            app.handle(),
            &settings,
            user_url,
            (None, None, None),
            false,
            &harness.manager.store,
        )
        .await
        .expect("desktop media::probe failed");
        let best = probed.formats.first().expect("no formats");
        let mut desktop_task = super::tests::test_task(
            &harness.output,
            "desktop_x_test.mp4",
            CollisionPolicy::Overwrite,
        );
        desktop_task.id = Uuid::new_v4().to_string();
        desktop_task.url = user_url.to_string();
        desktop_task.connection_count = 8;
        desktop_task.created_at = now();
        desktop_task.media = Some(crate::models::MediaSelection {
            format_id: Some(best.id.clone()),
            format_label: Some(best.label.clone()),
            extractor: probed.extractor.clone(),
            url: best.url.clone(),
            ..Default::default()
        });
        harness
            .manager
            .store
            .create_task_with_name_intent(&desktop_task, true)
            .await
            .unwrap();
        harness.manager.dispatch_once().await.unwrap();
        eprintln!("=== CASE A: Desktop Media Task id={} ===", desktop_task.id);
        let deadline = tokio::time::Instant::now() + Duration::from_secs(90);
        let mut paused_once = false;
        loop {
            let row = harness.row(&desktop_task.id).await;
            eprintln!(
                "  [CASE A] status={:?} dl={}/{} conns={} speed={} err={:?}",
                row.status, row.downloaded_bytes, row.total_bytes, row.active_connections, row.speed, row.error
            );
            if !paused_once && row.status == TaskStatus::Downloading && row.downloaded_bytes > 4 * 1024 * 1024 {
                paused_once = true;
                eprintln!("  [CASE A] Triggering mid-download PAUSE + RESUME at {} bytes...", row.downloaded_bytes);
                harness.manager.action(&desktop_task.id, "pause").await.unwrap();
                let paused_row = harness.wait(&desktop_task.id, TaskStatus::Paused).await;
                eprintln!("  [CASE A] PAUSED at dl={}/{} url={} final_url={:?}", paused_row.downloaded_bytes, paused_row.total_bytes, paused_row.url, paused_row.final_url);
                harness.manager.action(&desktop_task.id, "resume").await.unwrap();
                harness.manager.dispatch_once().await.unwrap();
            }
            if row.status == TaskStatus::Completed {
                eprintln!("  [CASE A] COMPLETED size={}", row.downloaded_bytes);
                break;
            }
            if matches!(row.status, TaskStatus::Failed | TaskStatus::RemoteChanged | TaskStatus::Cancelled) {
                panic!("CASE A FAILED: status={:?} err={:?}", row.status, row.error);
            }
            assert!(tokio::time::Instant::now() < deadline, "CASE A TIMEOUT");
            tokio::time::sleep(Duration::from_millis(500)).await;
        }

        // Case C: Mobile MP4 16-connection download with MaobuFetch/Android UA
        let mp4_url = best.url.clone().expect("best mp4 url");
        let mut mobile_mp4 = super::tests::test_task(
            &harness.output,
            "mobile_x_16conn.mp4",
            CollisionPolicy::Overwrite,
        );
        mobile_mp4.id = Uuid::new_v4().to_string();
        mobile_mp4.url = mp4_url;
        mobile_mp4.connection_count = 16;
        mobile_mp4.created_at = now();
        mobile_mp4.headers.insert("User-Agent".into(), "MaobuFetch/Android".into());
        harness
            .manager
            .store
            .create_task_with_name_intent(&mobile_mp4, true)
            .await
            .unwrap();
        harness.manager.dispatch_once().await.unwrap();
        eprintln!("=== CASE C: Mobile MP4 16-conn Task id={} ===", mobile_mp4.id);
        let deadline = tokio::time::Instant::now() + Duration::from_secs(90);
        loop {
            let row = harness.row(&mobile_mp4.id).await;
            eprintln!(
                "  [CASE C] status={:?} dl={}/{} conns={} speed={} err={:?}",
                row.status, row.downloaded_bytes, row.total_bytes, row.active_connections, row.speed, row.error
            );
            if row.status == TaskStatus::Completed {
                eprintln!("  [CASE C] COMPLETED size={}", row.downloaded_bytes);
                let desktop_bytes = fs::read(harness.output.join("desktop_x_test.mp4")).await.unwrap();
                let mobile_bytes = fs::read(harness.output.join("mobile_x_16conn.mp4")).await.unwrap();
                let desktop_sha = hex::encode(Sha256::digest(&desktop_bytes));
                let mobile_sha = hex::encode(Sha256::digest(&mobile_bytes));
                eprintln!("  [SHA256] desktop={desktop_sha} mobile={mobile_sha}");
                assert_eq!(desktop_bytes.len(), mobile_bytes.len());
                assert_eq!(desktop_sha, mobile_sha, "Desktop 8-conn pause/resume and Mobile 16-conn SHA-256 mismatch!");
                break;
            }
            if matches!(row.status, TaskStatus::Failed | TaskStatus::RemoteChanged | TaskStatus::Cancelled) {
                panic!("CASE C FAILED: status={:?} err={:?}", row.status, row.error);
            }
            assert!(tokio::time::Instant::now() < deadline, "CASE C TIMEOUT");
            tokio::time::sleep(Duration::from_millis(500)).await;
        }

        // Case B: Mobile HLS task (exactly as Mobile FxEmbedPost creates when HLS is selected)
        let m3u8_url = "https://video.twimg.com/amplify_video/2130702961865072640/pl/NX_C1tJ10kndpff5.m3u8?tag=29";
        let mut hls_task = super::tests::test_task(
            &harness.output,
            "mobile_x_hls_test.ts",
            CollisionPolicy::Overwrite,
        );
        hls_task.id = Uuid::new_v4().to_string();
        hls_task.url = m3u8_url.to_string();
        hls_task.connection_count = 8;
        hls_task.created_at = now();
        hls_task.headers.insert("User-Agent".into(), "MaobuFetch/Android".into());
        hls_task.media = Some(crate::models::MediaSelection {
            extractor: Some(crate::models::NATIVE_HLS_EXTRACTOR.into()),
            url: Some(m3u8_url.to_string()),
            ..Default::default()
        });
        harness
            .manager
            .store
            .create_task_with_name_intent(&hls_task, true)
            .await
            .unwrap();
        harness.manager.dispatch_once().await.unwrap();
        eprintln!("=== CASE B: Mobile HLS Task id={} ===", hls_task.id);
        let deadline = tokio::time::Instant::now() + Duration::from_secs(90);
        loop {
            let row = harness.row(&hls_task.id).await;
            eprintln!(
                "  [CASE B] status={:?} dl={}/{} conns={} speed={} err={:?}",
                row.status, row.downloaded_bytes, row.total_bytes, row.active_connections, row.speed, row.error
            );
            if row.status == TaskStatus::Completed {
                let out_path = Path::new(&row.destination).join(&row.file_name);
                let head = fs::read(&out_path).await.unwrap();
                eprintln!(
                    "  [CASE B] COMPLETED file={} size={} magic={:02x?}",
                    row.file_name,
                    head.len(),
                    &head[..head.len().min(16)]
                );
                break;
            }
            if matches!(row.status, TaskStatus::Failed | TaskStatus::RemoteChanged | TaskStatus::Cancelled) {
                panic!("CASE B FAILED: status={:?} err={:?}", row.status, row.error);
            }
            assert!(tokio::time::Instant::now() < deadline, "CASE B TIMEOUT");
            tokio::time::sleep(Duration::from_millis(500)).await;
        }
    });
}
