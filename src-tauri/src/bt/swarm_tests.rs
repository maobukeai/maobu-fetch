//! 真实 librqbit peer 流量、分片哈希、暂停及进程会话恢复；只监听 loopback。
use super::{tests::bt_task_for_test, BtEngine};
use crate::models::AppSettings;
use librqbit::{AddTorrent, AddTorrentOptions, Session, SessionOptions};
use sha2::{Digest, Sha256};
use std::{path::Path, sync::Arc, time::Duration};

pub(super) struct LocalSwarm {
    pub(super) seeder: Arc<Session>,
    tracker: tokio::task::JoinHandle<()>,
    pub(super) torrent: Vec<u8>,
    pub(super) expected: Vec<u8>,
}

impl Drop for LocalSwarm {
    fn drop(&mut self) {
        self.tracker.abort();
        self.seeder.cancellation_token().cancel();
    }
}

pub(super) async fn local_swarm(root: &Path) -> LocalSwarm {
    local_swarm_with_path(root, "payload.bin", false).await
}

async fn local_swarm_with_path(root: &Path, relative: &str, multi_file: bool) -> LocalSwarm {
    let source = root.join("source");
    let expected = (0..1024 * 1024)
        .map(|i| ((i * 17 + i / 251) % 251) as u8)
        .collect::<Vec<_>>();
    let file = source.join(relative);
    tokio::fs::create_dir_all(file.parent().unwrap()).await.unwrap();
    tokio::fs::write(&file, &expected).await.unwrap();
    if multi_file {
        tokio::fs::write(source.join("unselected.bin"), vec![3u8; 16 * 1024]).await.unwrap();
    }
    let seeder = Session::new_with_opts(
        source.clone(),
        SessionOptions {
            dht: None,
            disable_trackers: true,
            disable_local_service_discovery: true,
            listen: Some(librqbit::ListenerOptions {
                listen_addr: "127.0.0.1:0".parse().unwrap(),
                ..Default::default()
            }),
            ..Default::default()
        },
    )
    .await
    .unwrap();
    let address = seeder.listen_addr().unwrap();
    assert!(address.ip().is_loopback());
    let mut response = b"d8:intervali1e5:peers6:".to_vec();
    response.extend_from_slice(&[127, 0, 0, 1]);
    response.extend_from_slice(&address.port().to_be_bytes());
    response.push(b'e');
    let listener = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
    let tracker_url = format!("http://{}/announce", listener.local_addr().unwrap());
    let tracker = tokio::spawn(async move {
        let app = axum::Router::new().route(
            "/announce",
            axum::routing::get(move || {
                let response = response.clone();
                async move { response }
            }),
        );
        axum::serve(listener, app).await.unwrap();
    });
    let spawner = librqbit::spawn_utils::BlockingSpawner::new(2);
    let torrent = librqbit::create_torrent(
        if multi_file { &source } else { &file },
        librqbit::CreateTorrentOptions {
            piece_length: Some(16 * 1024),
            trackers: vec![tracker_url],
            ..Default::default()
        },
        &spawner,
    )
    .await
    .unwrap()
    .as_bytes()
    .unwrap()
    .to_vec();
    let handle = seeder
        .add_torrent(
            AddTorrent::from_bytes(torrent.clone()),
            Some(AddTorrentOptions {
                output_folder: Some(source.to_string_lossy().into_owned()),
                overwrite: true,
                ..Default::default()
            }),
        )
        .await
        .unwrap()
        .into_handle()
        .unwrap();
    tokio::time::timeout(Duration::from_secs(10), handle.wait_until_initialized())
        .await
        .unwrap()
        .unwrap();
    assert!(
        handle.stats().finished,
        "合成源必须先由真实分片哈希验证为完整种子"
    );
    LocalSwarm {
        seeder,
        tracker,
        torrent,
        expected,
    }
}

#[tokio::test(flavor = "multi_thread", worker_threads = 4)]
async fn nested_torrent_uses_one_path_for_preview_download_open_and_delete() {
    use base64::Engine as _;

    let temp = tempfile::tempdir().unwrap();
    let relative = "目录/子目录/payload.bin";
    let swarm = local_swarm_with_path(temp.path(), relative, true).await;
    let preview = super::inspect_torrent_bytes(&swarm.torrent).unwrap();
    let selected = preview.files.iter().find(|file| file.path == relative).unwrap().index;
    let tracker = librqbit::torrent_from_bytes(&swarm.torrent).unwrap();
    let announce = tracker.iter_announce().next().unwrap();
    let magnet = format!("magnet:?xt=urn:btih:{}&tr={}", preview.info_hash,
        url::form_urlencoded::byte_serialize(announce.as_ref()).collect::<String>());

    let session_dir = temp.path().join("session");
    let engine = BtEngine::with_data_dir(session_dir.clone());
    let magnet_preview = engine.inspect_magnet(&magnet, 8).await.unwrap();
    assert_eq!(magnet_preview.files[(selected - 1) as usize].path, relative);
    assert_eq!(magnet_preview.info_hash, preview.info_hash);
    let mut task = bt_task_for_test();
    task.destination = temp.path().join("downloads").to_string_lossy().into_owned();
    task.url = "nested.torrent".into();
    let meta = task.bt_meta.as_mut().unwrap();
    meta.info_hash = preview.info_hash;
    meta.torrent_data_base64 = Some(base64::engine::general_purpose::STANDARD.encode(&swarm.torrent));
    meta.selected_files = vec![selected];
    super::prepare_task_output(&mut task).await.unwrap();
    engine.add_task_inner(&AppSettings::default(), &mut task).await.unwrap();
    let handle = engine.bindings.lock().await.get(&task.id).unwrap().clone();
    tokio::time::timeout(Duration::from_secs(15), handle.wait_until_completed())
        .await.unwrap().unwrap();
    engine.pause_task(&task.id).await.unwrap();
    drop(handle);
    engine.shutdown().await.unwrap();

    let engine = BtEngine::with_data_dir(session_dir);
    let files = engine.files_for_task(&task).await.unwrap();
    let downloaded = &files[(selected - 1) as usize];
    assert_eq!(downloaded.path, relative);
    assert!(downloaded.selected);
    let path = super::task_content_path(&task, Some(relative)).await.unwrap();
    let actual = tokio::fs::read(&path).await.unwrap();
    assert_eq!(Sha256::digest(&actual), Sha256::digest(&swarm.expected));
    let output = super::task_output_folder(&task).await.unwrap();
    let unselected = files.iter().find(|file| file.path == "unselected.bin").unwrap();
    assert!(!unselected.selected);
    assert_eq!(tokio::fs::metadata(output.join("unselected.bin")).await.unwrap().len(), 0);
    #[cfg(windows)]
    {
        let stored = &mut task.bt_meta.as_mut().unwrap().owned_files[(selected - 1) as usize];
        *stored = stored.replace('/', "\\");
        assert_eq!(super::task_content_path(&task, Some(relative)).await.unwrap(), path);
    }
    engine.remove_task_for(&task).await.unwrap();
    assert!(path.exists());
    super::delete_task_files(&task).await.unwrap();
    assert!(!path.exists());
    engine.shutdown().await.unwrap();
}

#[tokio::test(flavor = "multi_thread", worker_threads = 4)]
async fn trackerless_magnet_uses_direct_peer_to_preview_and_download_after_restart() {
    let temp = tempfile::tempdir().unwrap();
    let swarm = local_swarm(temp.path()).await;
    let info = super::inspect_torrent_bytes(&swarm.torrent).unwrap();
    let source = format!("magnet:?xt=urn:btih:{}&x.pe=localhost:{}",
        info.info_hash, swarm.seeder.listen_addr().unwrap().port());
    let mut task = bt_task_for_test();
    task.url = super::magnet::normalize_magnet_uri(&source).unwrap();
    task.destination = temp.path().join("downloads").to_string_lossy().into_owned();
    let meta = task.bt_meta.as_mut().unwrap();
    meta.info_hash = info.info_hash.clone();
    let data_dir = temp.path().join("session");
    let engine = BtEngine::with_data_dir(data_dir.clone());
    let preview = engine.inspect_magnet(&task.url, 8).await.unwrap();
    assert_eq!(preview.info_hash, info.info_hash);
    assert_eq!(preview.files[0].path, "payload.bin");
    assert!(engine.bindings.lock().await.is_empty());

    let settings = AppSettings::default();
    super::prepare_task_output(&mut task).await.unwrap();
    engine.prepare_task(&settings, &mut task, false).await.unwrap();
    let handle = engine.bindings.lock().await.get(&task.id).unwrap().clone();
    assert!(handle.shared().trackers.is_empty());
    tokio::time::timeout(Duration::from_secs(10), handle.wait_until_initialized()).await.unwrap().unwrap();
    assert!(handle.is_paused());
    drop(handle);
    engine.shutdown().await.unwrap();

    let engine = BtEngine::with_data_dir(data_dir);
    engine.add_task_inner(&settings, &mut task).await.unwrap();
    let handle = engine.bindings.lock().await.get(&task.id).unwrap().clone();
    tokio::time::timeout(Duration::from_secs(15), handle.wait_until_completed()).await.unwrap().unwrap();
    let path = super::task_content_path(&task, Some("payload.bin")).await.unwrap();
    let actual = tokio::fs::read(path).await.unwrap();
    assert_eq!(Sha256::digest(&actual), Sha256::digest(&swarm.expected));
    engine.shutdown().await.unwrap();
}

#[tokio::test(flavor = "multi_thread", worker_threads = 4)]
async fn real_loopback_partial_download_pause_restore_and_sha256() {
    let temp = tempfile::tempdir().unwrap();
    let swarm = local_swarm(temp.path()).await;
    let mut task = bt_task_for_test();
    task.id = "local-swarm-task".into();
    task.destination = temp.path().join("downloads").to_string_lossy().into_owned();
    task.file_name = "stable-output-folder".into();
    task.url = "local-swarm.torrent".into();
    task.per_task_speed_limit = 64 * 1024;
    use base64::Engine as _;
    task.bt_meta.as_mut().unwrap().torrent_data_base64 =
        Some(base64::engine::general_purpose::STANDARD.encode(&swarm.torrent));
    task.bt_meta.as_mut().unwrap().info_hash = super::inspect_torrent_bytes(&swarm.torrent)
        .unwrap()
        .info_hash;
    super::prepare_task_output(&mut task).await.unwrap();
    let output = super::task_output_folder(&task).await.unwrap();
    let data = temp.path().join("session");
    let engine = BtEngine::with_data_dir(data.clone());
    engine
        .add_task_inner(&AppSettings::default(), &mut task)
        .await
        .unwrap();
    let handle = engine.bindings.lock().await.get(&task.id).unwrap().clone();
    tokio::time::timeout(Duration::from_secs(20), async {
        loop {
            let stats = handle.stats();
            if stats.progress_bytes > 0 && stats.progress_bytes < stats.total_bytes {
                break;
            }
            assert!(
                !matches!(stats.state, librqbit::TorrentStatsState::Error),
                "{:?}",
                stats.error
            );
            tokio::time::sleep(Duration::from_millis(25)).await;
        }
    })
    .await
    .expect("loopback seeder 应提供经过真实哈希校验的部分内容");
    let live = handle.live().unwrap();
    let before_switch = handle.stats().progress_bytes;
    let direct = AppSettings { proxy_mode: "none".into(), ..Default::default() };
    engine.apply_settings(&direct).await.unwrap();
    assert!(Arc::ptr_eq(&live, &handle.live().unwrap()));
    assert!(handle.stats().progress_bytes >= before_switch);
    assert_eq!(handle.ratelimits().get_download_bps().unwrap().get(), 64 * 1024);
    drop(live);
    engine.pause_task(&task.id).await.unwrap();
    let checkpoint = handle.stats().progress_bytes;
    assert!(checkpoint > 0 && checkpoint < swarm.expected.len() as u64);
    let bitfield = tokio::fs::read(data.join(format!("{}.bitv", handle.info_hash().as_string())))
        .await
        .unwrap();
    let persisted_pieces = bitfield
        .iter()
        .map(|byte| byte.count_ones() as u64)
        .sum::<u64>();
    assert_eq!(
        persisted_pieces * 16 * 1024,
        checkpoint,
        "暂停返回时真实bitv必须已经落盘，不是仅放入异步队列"
    );
    let paused_bytes = tokio::fs::read(output.join("payload.bin")).await.unwrap();
    tokio::time::sleep(Duration::from_millis(300)).await;
    assert_eq!(
        paused_bytes,
        tokio::fs::read(output.join("payload.bin")).await.unwrap(),
        "暂停成功后不得继续写文件"
    );
    engine.shutdown().await.unwrap();
    drop(handle);
    let resumed = BtEngine::with_data_dir(data);
    let session = resumed.get_or_init_session(None).await.unwrap();
    let handles = session.with_torrents(|items| items.map(|(_, h)| h.clone()).collect::<Vec<_>>());
    assert_eq!(handles.len(), 1);
    assert!(handles[0].is_paused());
    tokio::time::timeout(Duration::from_secs(10), handles[0].wait_until_initialized())
        .await
        .unwrap()
        .unwrap();
    assert_eq!(
        handles[0].stats().progress_bytes,
        checkpoint,
        "重启不能回退已经验证的分片进度"
    );
    resumed
        .add_task_inner(&AppSettings::default(), &mut task)
        .await
        .unwrap();
    resumed
        .set_task_limits(&task.id, 1024 * 1024, 0)
        .await
        .unwrap();
    tokio::time::timeout(Duration::from_secs(20), handles[0].wait_until_completed())
        .await
        .unwrap()
        .unwrap();
    resumed.pause_task(&task.id).await.unwrap();
    assert_eq!(super::task_output_folder(&task).await.unwrap(), output);
    let actual = tokio::fs::read(super::task_content_path(&task, None).await.unwrap())
        .await
        .unwrap();
    assert_eq!(actual.len(), swarm.expected.len());
    assert_eq!(Sha256::digest(actual), Sha256::digest(&swarm.expected));
    resumed.shutdown().await.unwrap();
    swarm.seeder.stop().await;
}
