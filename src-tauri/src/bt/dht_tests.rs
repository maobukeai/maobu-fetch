//! 本地引导超时和辅助查询取消，整个测试不访问公共节点。
use super::{dht_bootstrap::fast_dht_get_peers, swarm_tests::local_swarm, BtEngine};
use crate::models::AppSettings;
use std::time::Duration;
use tokio::{
    io::{AsyncReadExt, AsyncWriteExt},
    net::{TcpListener, UdpSocket},
    time::timeout,
};

#[tokio::test]
async fn slow_bootstrap_preserves_clean_marker_and_direct_peer_preview_budget() {
    let temp = tempfile::tempdir().unwrap();
    let swarm = local_swarm(temp.path()).await;
    let hash = super::inspect_torrent_bytes(&swarm.torrent)
        .unwrap()
        .info_hash;
    let magnet = format!(
        "magnet:?xt=urn:btih:{hash}&x.pe={}",
        swarm.seeder.listen_addr().unwrap()
    );
    let tracker = TcpListener::bind("127.0.0.1:0").await.unwrap();
    let dir = temp.path().join("session");
    tokio::fs::create_dir(&dir).await.unwrap();
    let marker = dir.join("maobu-clean-shutdown");
    tokio::fs::write(&marker, b"1").await.unwrap();
    let settings = AppSettings {
        proxy_mode: "none".into(),
        ..Default::default()
    };
    let mut engine = BtEngine::with_data_dir_and_settings(dir, settings);
    engine.local_bootstrap_tracker =
        Some(format!("http://{}/announce", tracker.local_addr().unwrap()));

    let previews = async {
        let error = engine.inspect_magnet(&magnet, 1).await.unwrap_err();
        assert!(error.contains("超时"));
        assert!(!engine.is_running().await);
        assert!(marker.is_file());
        let preview = engine.inspect_magnet(&magnet, 4).await.unwrap();
        assert_eq!(preview.info_hash, hash);
        assert!(!marker.exists());
    };
    let stalled_tracker = async {
        for _ in 0..2 {
            let (mut stream, _) = tracker.accept().await.unwrap();
            let mut buf = [0; 2048];
            assert!(stream.read(&mut buf).await.unwrap() > 0);
            stream
                .write_all(b"HTTP/1.1 200 OK\r\nContent-Length: 50\r\n\r\nd")
                .await
                .unwrap();
            // 拖住正文，直到调用方取消请求。
            let mut tail = Vec::new();
            if let Err(e) = stream.read_to_end(&mut tail).await {
                assert_eq!(e.kind(), std::io::ErrorKind::ConnectionReset);
            }
        }
    };
    timeout(Duration::from_secs(8), async {
        tokio::join!(previews, stalled_tracker)
    })
    .await
    .unwrap();
    engine.shutdown().await.unwrap();
    assert!(marker.is_file());
}

#[tokio::test]
async fn cancelling_assisted_query_closes_udp_without_another_wave() {
    let mut nodes = Vec::new();
    for _ in 0..25 {
        nodes.push(UdpSocket::bind("127.0.0.1:0").await.unwrap());
    }
    // 第一轮只会向 24 个节点发包。第 25 个节点可识别被遗留的后台查询。
    let seeds = nodes
        .iter()
        .map(|node| node.local_addr().unwrap())
        .collect();
    let query = fast_dht_get_peers(
        "0123456789abcdef0123456789abcdef01234567",
        seeds,
        Duration::from_secs(6),
    );
    let mut packet = [0; 256];
    let (n, peer) = tokio::select! {
        _ = query => panic!("查询应等待节点回应"),
        got = timeout(Duration::from_secs(2), nodes[0].recv_from(&mut packet)) => got.unwrap().unwrap(),
    };
    assert!(packet[..n].windows(9).any(|p| p == b"get_peers"));
    let _rebound = UdpSocket::bind(peer)
        .await
        .expect("取消查询后应立即释放 UDP 端口");
    assert!(
        timeout(Duration::from_secs(2), nodes[24].recv_from(&mut packet))
            .await
            .is_err()
    );
}
