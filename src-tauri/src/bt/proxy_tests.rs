//! The saved proxy and subsequent changes must affect real tracker requests.
use super::{swarm_tests::local_swarm, BtEngine};
use crate::{models::AppSettings, store::Store};
use std::{path::PathBuf, process::Stdio, sync::Arc, time::Duration};
use tokio::{
    io::{AsyncBufReadExt, AsyncWriteExt, BufReader},
    net::{TcpListener, TcpStream},
    process::Command,
};

const TEST_NAME: &str = "bt::proxy_tests::first_magnet_preview_obeys_saved_tracker_proxy_mode";
const MODE_ENV: &str = "MAOBU_BT_TRACKER_TEST_MODE";
const MAGNET_ENV: &str = "MAOBU_BT_TRACKER_TEST_MAGNET";

fn modes(first: &str) -> [&str; 3] {
    [
        first,
        if first == "system" { "none" } else { "system" },
        first,
    ]
}

#[tokio::test]
async fn first_magnet_preview_obeys_saved_tracker_proxy_mode() {
    if let Ok(mode) = std::env::var(MODE_ENV) {
        let temp = tempfile::tempdir().unwrap();
        let data_dir = temp.path().join("data");
        let store = open_store(data_dir.clone()).await;
        let settings = AppSettings {
            proxy_mode: mode.clone(),
            ..Default::default()
        };
        store.save_settings(&settings).await.unwrap();
        drop(store);
        let store = open_store(data_dir.clone()).await;
        let saved = store.get_settings().await.unwrap();
        let engine = BtEngine::with_data_dir_and_settings(data_dir.join("session"), saved);
        let magnet = std::env::var(MAGNET_ENV).unwrap();
        let expected = super::magnet::parse_magnet(&magnet).unwrap().info_hash;
        let mut original = None;
        for (i, mode) in modes(&mode).into_iter().enumerate() {
            if i != 0 {
                let mut changed = settings.clone();
                changed.proxy_mode = mode.into();
                engine.apply_settings(&changed).await.unwrap();
                // A worker queued before the switch must not reset the proxy.
                engine.task_session(&settings).await.unwrap();
            }
            let result = engine.inspect_magnet(&magnet, 8).await.unwrap();
            assert_eq!(result.info_hash, expected);
            assert_eq!(result.files[0].path, "payload.bin");
            assert!(engine.bindings.lock().await.is_empty());
            let session = engine.get_or_init_session(None).await.unwrap();
            assert!(Arc::ptr_eq(
                original.get_or_insert_with(|| session.clone()),
                &session
            ));
        }
        engine.shutdown().await.unwrap();
        return;
    }

    let temp = tempfile::tempdir().unwrap();
    let swarm = local_swarm(temp.path()).await;
    let info_hash = super::inspect_torrent_bytes(&swarm.torrent)
        .unwrap()
        .info_hash;
    let seed = swarm.seeder.listen_addr().unwrap();
    let mut reply = b"d8:intervali3600e5:peers6:".to_vec();
    reply.extend_from_slice(&[127, 0, 0, 1]);
    reply.extend_from_slice(&seed.port().to_be_bytes());
    reply.push(b'e');

    for mode in ["none", "system"] {
        check_preview_route(mode, &info_hash, &reply).await;
    }
}

async fn open_store(path: PathBuf) -> Store {
    tokio::task::spawn_blocking(move || Store::open(path))
        .await
        .unwrap()
        .unwrap()
}

async fn check_preview_route(mode: &str, info_hash: &str, reply: &[u8]) {
    let tracker = TcpListener::bind("127.0.0.1:0").await.unwrap();
    let proxy = TcpListener::bind("127.0.0.1:0").await.unwrap();
    let tracker_url = format!("http://{}/announce", tracker.local_addr().unwrap());
    let proxy_url = format!(
        "http://fixture-user:fixture-pass@{}",
        proxy.local_addr().unwrap()
    );
    let tracker_param: String =
        url::form_urlencoded::byte_serialize(tracker_url.as_bytes()).collect();
    let magnet = format!("magnet:?xt=urn:btih:{info_hash}&tr={tracker_param}");
    let child = Command::new(std::env::current_exe().unwrap())
        .args(["--exact", TEST_NAME, "--nocapture"])
        .env(MODE_ENV, mode)
        .env(MAGNET_ENV, magnet)
        .env("HTTP_PROXY", &proxy_url)
        .env("http_proxy", &proxy_url)
        .env("ALL_PROXY", &proxy_url)
        .env("all_proxy", &proxy_url)
        .env("NO_PROXY", "no-proxy-match.invalid")
        .env("no_proxy", "no-proxy-match.invalid")
        .env_remove("REQUEST_METHOD")
        .stdout(Stdio::piped())
        .stderr(Stdio::piped())
        .kill_on_drop(true)
        .spawn()
        .unwrap();

    tokio::time::timeout(Duration::from_secs(15), async {
        let exit = child.wait_with_output();
        tokio::pin!(exit);
        for expected in modes(mode) {
            let (stream, proxied) = tokio::select! {
                connection = tracker.accept() => (connection.unwrap().0, false),
                connection = proxy.accept() => (connection.unwrap().0, true),
                outcome = &mut exit => {
                    let outcome = outcome.unwrap();
                    panic!("{expected} preview exited before contacting the tracker: {}", String::from_utf8_lossy(&outcome.stderr));
                }
            };
            assert_eq!(proxied, expected == "system", "unexpected tracker route for {expected}");
            serve_tracker_response(stream, proxied, &tracker_url, reply).await;
        }
        let outcome = exit.await.unwrap();
        assert!(outcome.status.success(), "{mode} preview failed: {}", String::from_utf8_lossy(&outcome.stderr));
    })
    .await
    .expect("local tracker route test timed out");
}

#[tokio::test]
async fn in_flight_tracker_lookup_switches_to_manual_proxy() {
    let temp = tempfile::tempdir().unwrap();
    let swarm = local_swarm(temp.path()).await;
    let info = super::inspect_torrent_bytes(&swarm.torrent).unwrap();
    let tracker = TcpListener::bind("127.0.0.1:0").await.unwrap();
    let proxy = TcpListener::bind("127.0.0.1:0").await.unwrap();
    let tracker_url = format!("http://{}/announce", tracker.local_addr().unwrap());
    let magnet = format!("magnet:?xt=urn:btih:{}&tr={tracker_url}", info.info_hash);
    let mut settings = AppSettings {
        proxy_mode: "none".into(),
        ..Default::default()
    };
    let engine =
        BtEngine::with_data_dir_and_settings(temp.path().join("session"), settings.clone());
    let switch = async {
        let (_pending, _) = tracker.accept().await.unwrap();
        settings.proxy_mode = "manual".into();
        settings.proxy_url = format!("http://{}", proxy.local_addr().unwrap());
        settings.proxy_username = "fixture-user".into();
        settings.proxy_password = "fixture-pass".into();
        engine.apply_settings(&settings).await.unwrap();
        let (stream, _) = proxy.accept().await.unwrap();
        let mut reply = b"d8:intervali3600e5:peers6:".to_vec();
        reply.extend_from_slice(&[127, 0, 0, 1]);
        reply.extend_from_slice(&swarm.seeder.listen_addr().unwrap().port().to_be_bytes());
        reply.push(b'e');
        serve_tracker_response(stream, true, &tracker_url, &reply).await;
    };
    let (result, ()) = tokio::time::timeout(Duration::from_secs(10), async {
        tokio::join!(engine.inspect_magnet(&magnet, 8), switch)
    })
    .await
    .unwrap();
    assert_eq!(result.unwrap().info_hash, info.info_hash);
    engine.shutdown().await.unwrap();
}

async fn serve_tracker_response(stream: TcpStream, proxied: bool, tracker_url: &str, reply: &[u8]) {
    let mut socket = BufReader::new(stream);
    let mut line = String::new();
    socket.read_line(&mut line).await.unwrap();
    let target = if proxied { tracker_url } else { "/announce" };
    assert!(line.starts_with(&format!("GET {target}?")));
    let mut has_proxy_authorization = false;
    loop {
        line.clear();
        let length = socket.read_line(&mut line).await.unwrap();
        assert_ne!(length, 0, "incomplete request headers");
        if line == "\r\n" {
            break;
        }
        has_proxy_authorization |= line
            .to_ascii_lowercase()
            .starts_with("proxy-authorization:");
    }
    assert_eq!(has_proxy_authorization, proxied);
    let headers = format!(
        "HTTP/1.1 200 OK\r\nContent-Length: {}\r\nConnection: close\r\n\r\n",
        reply.len()
    );
    socket.write_all(headers.as_bytes()).await.unwrap();
    socket.write_all(reply).await.unwrap();
    socket.shutdown().await.unwrap();
}
