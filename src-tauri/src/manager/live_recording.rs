use super::*;
pub(super) fn is_native_hls(task: &DownloadTask) -> bool {
    task.media.as_ref().is_some_and(|media| {
        !media.requires_ffmpeg
            && media.extractor.as_deref() == Some(crate::models::NATIVE_HLS_EXTRACTOR)
    })
}

pub(super) fn is_native_manifest(task: &DownloadTask) -> bool {
    is_native_hls(task)
        || task.media.as_ref().is_some_and(|media| {
            media.extractor.as_deref() == Some("native-live-flv")
                || cfg!(target_os = "android")
                    && matches!(
                        media.extractor.as_deref(),
                        Some("native-dash" | "native-track-pair")
                    )
        })
}

fn can_finalize_paused_native_live(task: &DownloadTask) -> bool {
    task.task_kind == TaskKind::Http
        && matches!(
            task.status,
            TaskStatus::Paused
                | TaskStatus::Failed
                | TaskStatus::Interrupted
                | TaskStatus::WaitingNetwork
                | TaskStatus::PausedByLowDisk
                | TaskStatus::PausedByMetered
        )
        && task.media.as_ref().is_some_and(|media| {
            media.is_live
                && !media.requires_ffmpeg
                && matches!(
                    media.extractor.as_deref(),
                    Some("native-live-flv") | Some(crate::models::NATIVE_HLS_EXTRACTOR)
                )
        })
}

/// A live format chosen on the official Douyin page is already a recording source.
pub(super) fn use_selected_live_source(task: &mut DownloadTask) -> Result<bool, String> {
    let Some(selection) = task.media.as_mut().filter(|m| {
        m.extractor.as_deref() == Some("DouyinLive") && !m.requires_ffmpeg
    }) else {
        return Ok(false);
    };
    let Some(address) = selection.url.as_deref() else {
        return Ok(false);
    };
    let Some(id) = selection.format_id.as_deref() else {
        return Ok(false);
    };
    let kind = if id == "live-flv" || id.starts_with("live-flv-") {
        "native-live-flv"
    } else if id == "live-hls" || id.starts_with("live-hls-") {
        crate::models::NATIVE_HLS_EXTRACTOR
    } else {
        return Ok(false);
    };
    if crate::media_platforms::detect_platform(&task.url) != crate::media_platforms::MediaPlatform::Douyin
        || crate::media_platforms::douyin_public_media(address).is_none() {
        return Err("抖音直播来源域名无效，请重新解析直播间".into());
    }
    clear_auth_headers(&mut task.headers);
    task.headers
        .insert("Referer".into(), "https://live.douyin.com/".into());
    task.final_url = Some(std::mem::replace(&mut task.url, address.to_owned()));
    selection.extractor = Some(kind.into());
    // Only a parsed live playlist or complete FLV tags can later grant stop-and-save.
    selection.is_live=false;
    Ok(true)
}

impl DownloadManager {
    pub(crate) async fn observe_live_runtime(&self, id: &str, live: bool) {
        if let Some(control) = self.controls.lock().await.get(id) {
            control.observed_live.store(live, Ordering::Release);
        }
    }
    pub(crate) async fn record_media_live(
        &self,
        id: &str,
        live: bool,
        native_hls: bool,
    ) -> Result<Option<DownloadTask>, String> {
        let updated = if native_hls {
            self.store.set_native_hls_live(id, live).await?
        } else {
            self.store.set_task_media_live(id, live).await?
        };
        if updated.is_some() {
            self.observe_live_runtime(id, live).await;
        }
        Ok(updated)
    }
    /// Called with the task operation lease held. Only this explicit action grants publication permission.
    pub(super) async fn finish_recording_locked(&self, id: &str) -> Result<(), String> {
        let task = self.store.get_task(id).await?.ok_or("任务不存在")?;
        let (has_worker, observed) = {
            let controls = self.controls.lock().await;
            match controls.get(id) {
                Some(control) => (true, control.observed_live.load(Ordering::Acquire)),
                None => (false, false),
            }
        };
        if !has_worker && can_finalize_paused_native_live(&task) {
            return Box::pin(self.finalize_paused_native_live(task)).await;
        }
        if task.status != TaskStatus::Downloading
            || task.task_kind != TaskKind::Http
            || !task.media.as_ref().is_some_and(|media| media.is_live)
            || !observed
        {
            return Err("此任务尚未确认正在录制直播；请先开始或恢复录制，再选择停止并保存".into());
        }
        self.stop_worker_with_policy(id, true).await?;
        let finished = self
            .store
            .get_task(id)
            .await?
            .ok_or("任务已被移除，录制数据已保留")?;
        if finished.status == TaskStatus::Completed {
            return Ok(());
        }
        let message = finished.error.unwrap_or_else(|| {
            "录制尚未产生可保存的完整媒体片段，已暂停并保留恢复数据；请恢复录制后再停止保存".into()
        });
        if let Some(paused) = self
            .store
            .pause_recording_after_failure(id, &message)
            .await?
        {
            self.emit_task("updated", &paused);
        }
        Err(message)
    }

    async fn finalize_paused_native_live(&self, mut task: DownloadTask) -> Result<(), String> {
        let extractor = task
            .media
            .as_ref()
            .and_then(|media| media.extractor.as_deref());
        let temp = temp_layout::resolve(&task).await?;
        let cancel = CancellationToken::new();
        let bytes = match extractor {
            Some("native-live-flv") => crate::live_flv::recover_saved(&temp, cancel.clone()).await?,
            Some(crate::models::NATIVE_HLS_EXTRACTOR) => {
                crate::m3u8::engine::finalize_saved_live(&temp).await?
            }
            _ => return Err("此任务不支持离线停止并保存录制".into()),
        };
        task.downloaded_bytes = bytes;
        task.total_bytes = bytes;
        let mut completed = self
            .publish_native_media(task, &temp, &cancel, false)
            .await?;
        completed.error = None;
        clear_auth_headers(&mut completed.headers);
        self.store.upsert_task(&completed).await?;
        let old_error = completed.error.clone();
        self.cleanup_published_parts(&mut completed).await;
        if completed.error != old_error {
            self.store.upsert_task(&completed).await?;
        }
        self.emit_task("updated", &completed);
        self.notify_download_completed(&completed).await;
        Ok(())
    }
    pub(super) async fn accept_live_stop(
        &self,
        task: &mut DownloadTask,
        temp: &Path,
        token: &CancellationToken,
    ) -> Result<bool, String> {
        let live_http =
            task.url.contains("pull-flv-") || crate::media_platforms::is_douyin_live(&task.url);
        if !live_http
            || !token.is_cancelled()
            || !self
                .live_finalize_permission(&task.id)
                .await
                .load(Ordering::Acquire)
        {
            return Ok(false);
        }
        let metadata = fs::metadata(temp)
            .await
            .map_err(|e| format!("读取停止录制的临时文件失败，已保留恢复数据：{e}"))?;
        if !metadata.is_file() || metadata.len() == 0 {
            return Err("录制尚未产生可保存的数据，请重新开始录制".into());
        }
        task.downloaded_bytes = metadata.len();
        task.total_bytes = metadata.len();
        task.active_connections = 0;
        task.segments = vec![DownloadSegment {
            index: 0,
            start_byte: 0,
            end_byte: metadata.len() - 1,
            downloaded_bytes: metadata.len(),
            status: "completed".into(),
        }];
        Ok(true)
    }
}

#[cfg(test)]
mod selected_source_tests {
    use super::*;
    use crate::models::MediaSelection;
    fn live(id: &str, address: &str) -> DownloadTask {
        let mut task =
            super::super::tests::test_task(Path::new("."), "直播.flv", CollisionPolicy::Rename);
        task.url = "https://live.douyin.com/1234".into();
        task.headers
            .insert("Cookie".into(), "fixture=private".into());
        task.media = Some(MediaSelection {
            is_live: false,
            extractor: Some("DouyinLive".into()),
            format_id: Some(id.into()),
            url: Some(address.into()),
            ..Default::default()
        });
        task
    }
    #[test]
    fn douyin_live_routes_flv_and_hls_to_the_selected_stream_without_account_headers() {
        for (id, address, expected) in [
            ("live-flv-hd", "https://pull-flv-l26.douyincdn.com/live/fixture.flv", "native-live-flv"),
            ("live-hls", "https://pull-hls-l26.douyincdn.com/live/fixture.m3u8", "native-hls"),
        ] {
            let mut task = live(id, address);
            use_selected_live_source(&mut task).unwrap();
            assert!(is_native_manifest(&task));
            assert_eq!(task.media.as_ref().unwrap().extractor.as_deref(), Some(expected));
            assert!(!task.headers.contains_key("Cookie"));
            assert_eq!(task.url, address);
            assert_eq!(task.final_url.as_deref(), Some("https://live.douyin.com/1234"));
        }
    }
    #[test]
    fn unrelated_live_targets_do_not_receive_recording_requests() {
        let mut task = live(
            "live-flv-hd",
            "https://douyincdn.com.invalid.example/no.flv",
        );
        assert!(use_selected_live_source(&mut task).is_err());
        assert_eq!(task.url, "https://live.douyin.com/1234");
    }

    fn flv_header() -> Vec<u8> { b"FLV\x01\x05\0\0\0\x09\0\0\0\0".to_vec() }
    fn flv_tag(kind: u8, time: u32, payload: &[u8]) -> Vec<u8> {
        let [hi, a, b, c] = time.to_be_bytes();
        let [_, l1, l2, l3] = (payload.len() as u32).to_be_bytes();
        let mut out = vec![kind, l1, l2, l3, a, b, c, hi, 0, 0, 0];
        out.extend_from_slice(payload);
        out.extend_from_slice(&(payload.len() as u32 + 11).to_be_bytes());
        out
    }

    #[tokio::test]
    async fn live_flv_reconnects_after_truncated_eof_and_recover_saved_trims_tail() {
        use tokio::{io::AsyncWriteExt, net::TcpListener};
        let listener = TcpListener::bind("127.0.0.1:0").await.unwrap();
        let addr = listener.local_addr().unwrap();
        let attempts = Arc::new(std::sync::atomic::AtomicUsize::new(0));
        let counter = attempts.clone();
        let server = tokio::spawn(async move {
            while let Ok((mut sock, _)) = listener.accept().await {
                let n = counter.fetch_add(1, Ordering::Relaxed);
                tokio::spawn(async move {
                    let mut buf = [0u8; 512];
                    let _ = tokio::io::AsyncReadExt::read(&mut sock, &mut buf).await;
                    let mut body = flv_header();
                    if n == 0 {
                        body.extend(flv_tag(9, 1000, &[0x17, 1, 0, 0, 0, 0xaa]));
                        body.extend(&flv_tag(8, 1040, &[0xaf, 1, 0xbb, 0xcc])[..7]);
                    } else {
                        body.extend(flv_tag(9, 50_000, &[0x17, 1, 0, 0, 0, 0xdd]));
                        body.extend(flv_tag(8, 50_040, &[0xaf, 1, 0xee]));
                    }
                    let resp = format!("HTTP/1.1 200 OK\r\nContent-Length: {}\r\nConnection: close\r\n\r\n", body.len());
                    let _ = sock.write_all(resp.as_bytes()).await;
                    let _ = sock.write_all(&body).await;
                });
            }
        });
        let dir = tempfile::tempdir().unwrap();
        let path = dir.path().join("live.lumaget");
        let cancel = CancellationToken::new();
        let progress = Arc::new(crate::m3u8::request::TransferProgress::default());
        let opts = crate::m3u8::engine::HlsOptions {
            http: crate::m3u8::request::HlsClient {
                client: reqwest::Client::builder().redirect(reqwest::redirect::Policy::none()).build().unwrap(),
                source_url: format!("http://{addr}/live.flv"),
                headers: HashMap::new(),
                cancel: cancel.clone(),
                progress: progress.clone(),
                cooldown: Arc::default(),
                retries: 1,
                #[cfg(target_os = "android")]
                track_validator: None,
                limit: Arc::new(|_, _| Box::pin(async {})),
            },
            user_cancel: cancel,
            finalize_live: Arc::new(AtomicBool::new(false)),
            concurrency: 1,
            live_idle_timeout: Duration::from_secs(5),
        };
        let outcome = crate::live_flv::transfer(&opts, &path).await.unwrap();
        server.abort();
        assert!(attempts.load(Ordering::Relaxed) >= 2 && progress.is_live.load(Ordering::Acquire));
        assert_eq!(crate::live_flv::recover_saved(&path, CancellationToken::new()).await.unwrap(), outcome.bytes);

        let header_only = dir.path().join("empty.lumaget");
        let mut only_cfg = flv_header();
        only_cfg.extend(flv_tag(9, 0, &[0x17, 0, 0, 0, 0]));
        tokio::fs::write(&header_only, &only_cfg).await.unwrap();
        assert!(crate::live_flv::recover_saved(&header_only, CancellationToken::new()).await.is_err());
    }

    #[test]
    fn paused_and_failed_native_live_recordings_can_finalize_when_explicitly_requested() {
        let mut context = tauri::generate_context!();
        context.config_mut().app.windows.clear();
        context.config_mut().identifier = format!("app.maobu.test.{}", Uuid::new_v4().simple());
        let app = tauri::Builder::default().any_thread().build(context).unwrap();
        let dir = tempfile::tempdir().unwrap();
        let store = Arc::new(crate::store::Store::open(dir.path().join("db")).unwrap());
        let rt = tokio::runtime::Builder::new_multi_thread().worker_threads(2).enable_all().build().unwrap();
        rt.block_on(async move {
            let manager = DownloadManager::new(store.clone(), app.handle().clone()).await.unwrap();
            let mut settings = manager.settings().await;
            settings.download_dir = dir.path().to_string_lossy().into_owned();
            settings.ffmpeg_path = dir.path().join("missing-ffmpeg").to_string_lossy().into_owned();
            settings.ffprobe_path = dir.path().join("missing-ffprobe").to_string_lossy().into_owned();
            *manager.settings.write().await = settings;

            // 1. Paused native-live-flv with trailing partial bytes finalizes cleanly into .flv.
            let mut flv_task = super::super::tests::test_task(dir.path(), "主播直播.flv", CollisionPolicy::Rename);
            flv_task.status = TaskStatus::Paused;
            flv_task.error = Some("系统后台暂停".into());
            flv_task.media = Some(MediaSelection { is_live: true, extractor: Some("native-live-flv".into()), ..Default::default() });
            store.upsert_task(&flv_task).await.unwrap();
            let temp = temp_layout::ensure(&flv_task).await.unwrap();
            let mut body = flv_header();
            body.extend(flv_tag(9, 0, &[0x17, 1, 0, 0, 0, 0x11]));
            let valid_len = body.len() as u64;
            body.extend(&flv_tag(8, 40, &[0xaf, 1, 0x22])[..6]);
            tokio::fs::write(&temp, &body).await.unwrap();
            manager.action(&flv_task.id, "finish-recording").await.unwrap();
            let done = store.get_task(&flv_task.id).await.unwrap().unwrap();
            assert_eq!(done.status, TaskStatus::Completed);
            assert_eq!(done.downloaded_bytes, valid_len);
            assert!(done.error.is_none());
            assert_eq!(tokio::fs::metadata(dir.path().join(&done.file_name)).await.unwrap().len(), valid_len);

            // 2. Failed native-hls live recording (streamer went offline) finalizes verified TS parts.
            let mut hls_task = super::super::tests::test_task(dir.path(), "HLS直播.ts", CollisionPolicy::Rename);
            hls_task.status = TaskStatus::Failed;
            hls_task.error = Some("直播源返回 HTTP 404".into());
            hls_task.media = Some(MediaSelection { is_live: true, extractor: Some(crate::models::NATIVE_HLS_EXTRACTOR.into()), ..Default::default() });
            store.upsert_task(&hls_task).await.unwrap();
            let hls_temp = temp_layout::ensure(&hls_task).await.unwrap();
            let mut pkt = [0xffu8; 188];
            pkt[..4].copy_from_slice(&[0x47, 0x1f, 0xff, 0x10]);
            let ts_bytes = pkt.repeat(3);
            tokio::fs::write(crate::m3u8::resume::segment_part_path(&hls_temp, 0), &ts_bytes).await.unwrap();
            let pl = crate::m3u8::parser::parse_media_playlist("#EXTM3U\n#EXT-X-TARGETDURATION:2\n#EXT-X-MEDIA-SEQUENCE:10\n#EXTINF:2,\n0.ts\n", "https://live.example/index.m3u8").unwrap();
            let mut journal = crate::m3u8::resume::ResumeJournal::open(&hls_temp, "https://live.example/index.m3u8", "https://live.example/index.m3u8", &pl).await.unwrap();
            journal.plan(&pl).unwrap();
            journal.entries[0].length = ts_bytes.len() as u64;
            journal.entries[0].sha256 = crate::m3u8::resume::digest(&ts_bytes);
            journal.save(&hls_temp).await.unwrap();
            manager.action(&hls_task.id, "finish-recording").await.unwrap();
            let hls_done = store.get_task(&hls_task.id).await.unwrap().unwrap();
            assert_eq!(hls_done.status, TaskStatus::Completed);
            assert_eq!(hls_done.downloaded_bytes, ts_bytes.len() as u64);
            assert!(hls_done.error.is_none());

            // 3. Paused empty recording is rejected.
            let mut empty = super::super::tests::test_task(dir.path(), "空录制.flv", CollisionPolicy::Rename);
            empty.status = TaskStatus::Paused;
            empty.media = Some(MediaSelection { is_live: true, extractor: Some("native-live-flv".into()), ..Default::default() });
            store.upsert_task(&empty).await.unwrap();
            assert!(manager.action(&empty.id, "finish-recording").await.is_err());
        });
    }
}
