//! 显式公网探针与 Wave 7 BT 引擎配置/归一化单元测试。
#[test]
#[ignore = "仅由获授权的Ubuntu公网探针传入受限临时元数据文件"]
fn inspect_downloaded_official_torrent_metadata() {
    use sha2::{Digest, Sha256};
    let path = std::path::PathBuf::from(
        std::env::var_os("MAOBU_PUBLIC_TORRENT_PATH").expect("explicit probe path"),
    );
    let path = path.canonicalize().unwrap();
    assert!(path.starts_with(std::env::temp_dir().canonicalize().unwrap()));
    assert!(path
        .parent()
        .unwrap()
        .file_name()
        .unwrap()
        .to_string_lossy()
        .starts_with("maobu-public-bt-"));
    assert!(path
        .file_name()
        .unwrap()
        .to_string_lossy()
        .starts_with("ubuntu-"));
    assert!(std::fs::metadata(&path).unwrap().len() <= 1024 * 1024);
    let bytes = std::fs::read(path).unwrap();
    assert_eq!(
        hex::encode(Sha256::digest(&bytes)),
        std::env::var("MAOBU_PUBLIC_TORRENT_SHA256").unwrap()
    );
    let result = super::inspect_torrent_bytes(&bytes).unwrap();
    eprintln!(
        "UBUNTU_PRODUCTION_METADATA {}",
        serde_json::to_string(&result).unwrap()
    );
    assert!(!result.files.is_empty());
}

#[test]
fn default_public_trackers_are_valid_unique_and_exclude_ubuntu_only_trackers() {
    let mut seen = std::collections::HashSet::new();
    assert!(super::DEFAULT_PUBLIC_TRACKERS.len() >= 25);
    for tr in super::DEFAULT_PUBLIC_TRACKERS {
        let parsed = url::Url::parse(tr).expect("valid tracker url");
        assert!(matches!(parsed.scheme(), "http" | "https" | "udp"), "{tr}");
        assert!(
            !tr.contains("torrent.ubuntu.com"),
            "Ubuntu-only tracker rejects non-Ubuntu torrents: {tr}"
        );
        assert!(seen.insert(tr.to_ascii_lowercase()), "duplicate tracker: {tr}");
    }
}

#[test]
fn listen_port_and_socks5_proxy_rules_enforce_safety_bounds() {
    use super::engine::{build_bt_socks5_proxy, resolve_listen_port};
    assert_eq!(resolve_listen_port(0), 0);
    assert_eq!(resolve_listen_port(80), 0);
    assert_eq!(resolve_listen_port(17433), 0);
    assert_eq!(resolve_listen_port(6881), 6881);
    assert_eq!(resolve_listen_port(51413), 51413);

    let mut s = crate::models::AppSettings::default();
    assert_eq!(build_bt_socks5_proxy(&s), None);
    s.proxy_mode = "manual".into();
    s.proxy_url = "http://127.0.0.1:7890".into();
    assert_eq!(build_bt_socks5_proxy(&s), None);
    s.proxy_url = "socks5h://127.0.0.1:7890".into();
    assert_eq!(
        build_bt_socks5_proxy(&s).as_deref(),
        Some("socks5://127.0.0.1:7890")
    );
    s.proxy_mode = "custom".into();
    s.proxy_username = "alice".into();
    s.proxy_password = "secret".into();
    assert_eq!(
        build_bt_socks5_proxy(&s).as_deref(),
        Some("socks5://alice:secret@127.0.0.1:7890")
    );
}

#[test]
fn enrich_magnet_normalizes_uppercase_scheme_and_strips_cjk_punctuation() {
    let settings = crate::models::AppSettings::default();
    let raw = "MAGNET:?xt=urn:btih:f6f04fd0892f7f4dc4b8dfea3b6f2b6690bf9925&dn=[javdb.com]SONE-454-UC.torrent.无码破解。";
    let enriched = super::BtEngine::enrich_magnet_url(raw, &settings);
    assert!(enriched.starts_with("magnet:?xt=urn:btih:f6f04fd0892f7f4dc4b8dfea3b6f2b6690bf9925"));
    let parsed = librqbit::Magnet::parse(&enriched).expect("librqbit parses enriched magnet");
    assert_eq!(
        parsed.as_id20().unwrap().as_string(),
        "f6f04fd0892f7f4dc4b8dfea3b6f2b6690bf9925"
    );
    assert!(parsed.trackers.len() >= 25);
}

#[test]
fn compact_peer_parser_extracts_valid_ipv4_peers_and_rejects_overflow() {
    let payload = b"d8:intervali1800e5:peers12:\x2e\xf2\x0f\x33\x2e\x91\x7f\x00\x00\x01\x1a\xe1e";
    let peers = super::dht_bootstrap::parse_tracker_compact_peers(payload);
    assert_eq!(peers.len(), 1);
    assert_eq!(peers[0].to_string(), "46.242.15.51:11921");
    let malicious = b"d5:peers18446744073709551615:abcdefe";
    assert!(super::dht_bootstrap::parse_tracker_compact_peers(malicious).is_empty());
}

#[tokio::test]
#[ignore = "Wave 7 实测验证：使用完整生产 BtEngine 代码路径真实解析并下载用户磁力链接视频数据"]
async fn wave7_live_production_engine_downloads_user_magnet() {
    use std::time::{Duration, Instant};

    let _ = tracing_subscriber::fmt()
        .with_env_filter("maobu_fetch=info,librqbit=info")
        .with_test_writer()
        .try_init();

    let temp = tempfile::tempdir().expect("tempdir");
    let session_dir = temp.path().join("session");
    let download_dir = temp.path().join("downloads");
    std::fs::create_dir_all(&session_dir).unwrap();
    std::fs::create_dir_all(&download_dir).unwrap();

    let engine = super::BtEngine::with_data_dir(session_dir.clone());
    engine.enable_live_network_for_probe();
    let settings = crate::models::AppSettings::default();

    let mut task = super::tests::bt_task_for_test();
    task.url = "magnet:?xt=urn:btih:f6f04fd0892f7f4dc4b8dfea3b6f2b6690bf9925&dn=[javdb.com]SONE-454-UC.torrent.无码破解".into();
    task.file_name = "[javdb.com]SONE-454-UC.torrent.无码破解".into();
    task.destination = download_dir.to_string_lossy().into_owned();
    if let Some(meta) = task.bt_meta.as_mut() {
        meta.info_hash = "f6f04fd0892f7f4dc4b8dfea3b6f2b6690bf9925".into();
        meta.metadata_ready = false;
        meta.owned_files.clear();
        meta.output_folder = None;
        // 仅勾选主视频文件 SONE-454-UC.mp4 (index 1) 聚焦验证视频下载
        meta.selected_files = vec![1];
    }

    let t0 = Instant::now();
    let hash = tokio::time::timeout(
        Duration::from_secs(90),
        engine.add_task_inner(&settings, &mut task),
    )
    .await
    .expect("metadata timeout 90s")
    .expect("add_task_inner failed");
    eprintln!("=== PRODUCTION BtEngine METADATA OK in {:?}: hash={} ===", t0.elapsed(), hash);
    let owned = task.bt_meta.as_ref().unwrap().owned_files.clone();
    eprintln!("owned_files ({}): {:?}", owned.len(), owned);
    assert!(owned.iter().any(|f| f == "SONE-454-UC.mp4"));

    let mut max_fetched: u64 = 0;
    let mut max_progress: u64 = 0;
    let mut max_speed: u64 = 0;
    let mut saw_live_peer = false;
    let mut dht_nodes = 0usize;

    for tick in 0..45 {
        tokio::time::sleep(Duration::from_secs(2)).await;
        let prog = engine.status_of(&task.id, &task.destination).await.expect("status");
        let (fetched, live_peers, rt_nodes) = {
            let guard = engine.session.lock().await;
            let rt = guard
                .as_ref()
                .and_then(|s| s.get_dht())
                .map(|d| d.with_routing_tables(|v4, v6| v4.len() + v6.len()))
                .unwrap_or(0);
            let bind = engine.bindings.lock().await;
            let (f, lp) = bind
                .get(&task.id)
                .map(|h| {
                    let st = h.stats();
                    let f = st.live.as_ref().map(|l| l.snapshot.fetched_bytes).unwrap_or(0);
                    let lp = st.live.as_ref().map(|l| l.snapshot.peer_stats.live).unwrap_or(0);
                    (f, lp)
                })
                .unwrap_or((0, 0));
            (f, lp, rt)
        };
        max_fetched = max_fetched.max(fetched);
        max_progress = max_progress.max(prog.downloaded_bytes);
        max_speed = max_speed.max(prog.download_speed);
        dht_nodes = dht_nodes.max(rt_nodes);
        if live_peers > 0 {
            saw_live_peer = true;
        }
        eprintln!(
            "tick={tick} state={} peers={} dht_nodes={} speed={}B/s fetched={}B verified={}B/{}B",
            prog.state, live_peers, rt_nodes, prog.download_speed, fetched, prog.downloaded_bytes, prog.total_bytes
        );
        if (max_fetched >= 1024 * 1024 || max_progress > 0) && dht_nodes > 0 && tick >= 4 {
            break;
        }
    }

    let out_folder = task.bt_meta.as_ref().and_then(|m| m.output_folder.clone()).unwrap();
    let video_path = std::path::Path::new(&out_folder).join("SONE-454-UC.mp4");
    eprintln!(
        "SUMMARY: video_exists={} dht_nodes={} saw_live_peer={} max_speed={}B/s max_fetched={}B max_verified={}B dht_json_exists={}",
        video_path.is_file(),
        dht_nodes,
        saw_live_peer,
        max_speed,
        max_fetched,
        max_progress,
        session_dir.join("dht.json").is_file()
    );
    let _ = engine.pause_task(&task.id).await;
    let _ = engine.shutdown().await;

    assert!(video_path.is_file(), "SONE-454-UC.mp4 must be created on disk");
    assert!(dht_nodes > 0, "DHT routing table must have > 0 nodes");
    assert!(saw_live_peer, "Must connect to at least 1 live peer");
    assert!(
        max_fetched > 0 || max_progress > 0,
        "Must download real video bytes (fetched={max_fetched}, verified={max_progress})"
    );
}
