use super::*;
use axum::body::Body;
use axum::http::{header, HeaderMap, Response, StatusCode};
use axum::routing::get;
use axum::Router;
use sha2::{Digest, Sha256};
use std::time::Duration;
use zip::write::SimpleFileOptions;

fn write_zip(path: &Path, filenames: &[&str]) {
    let mut zip = zip::ZipWriter::new(File::create(path).unwrap());
    for name in filenames {
        zip.start_file(*name, SimpleFileOptions::default()).unwrap();
        zip.write_all(b"runtime").unwrap();
    }
    zip.finish().unwrap();
}

#[test]
fn accepts_only_the_expected_root_executable() {
    let tmp = tempfile::tempdir().unwrap();
    let archive = tmp.path().join(ARCHIVE);
    let candidate = tmp.path().join(EXECUTABLE);
    let token = CancellationToken::new();
    for entries in [
        vec!["nested/deno.exe"],
        vec!["../deno.exe"],
        vec!["C:/deno.exe"],
        vec!["deno.exe", "another.exe"],
    ] {
        write_zip(&archive, &entries);
        assert!(extract_executable(&archive, &candidate, 7, &token).is_err());
        assert!(!candidate.exists());
    }
    let mut zip = zip::ZipWriter::new(File::create(&archive).unwrap());
    zip.add_symlink("deno.exe", "runtime", SimpleFileOptions::default())
        .unwrap();
    zip.finish().unwrap();
    assert!(extract_executable(&archive, &candidate, 7, &token).is_err());
    assert!(!candidate.exists());

    write_zip(&archive, &["deno.exe"]);
    assert!(extract_executable(&archive, &candidate, 8, &token).is_err());
    extract_executable(&archive, &candidate, 7, &token).unwrap();
    assert_eq!(fs::read(candidate).unwrap(), b"runtime");
}

#[tokio::test]
async fn bad_inner_digest_keeps_old_executable_and_cleans_staging() {
    let tmp = tempfile::tempdir().unwrap();
    let root = tools_root(tmp.path(), true).unwrap();
    let staging = staging_directory(&root, true).unwrap();
    let archive = staging.join(ARCHIVE);
    write_zip(&archive, &[EXECUTABLE]);
    let bytes = fs::read(&archive).unwrap();
    let asset = ReleaseAsset {
        target: "unused",
        archive_bytes: bytes.len() as u64,
        archive_sha256: &hex::encode(Sha256::digest(bytes)),
        exe_bytes: 7,
        exe_sha256: WINDOWS_X64.exe_sha256,
    };
    let target = version_directory(&root, true).unwrap().join(EXECUTABLE);
    fs::write(&target, b"old executable").unwrap();

    let error = install_release(
        &reqwest::Client::new(),
        &asset,
        &root,
        &CancellationToken::new(),
        |_, _| async {},
    )
    .await
    .unwrap_err();
    assert!(error.starts_with("MEDIA_TOOLS_CHECKSUM:"), "{error}");
    assert_eq!(fs::read(target).unwrap(), b"old executable");
    assert!(!staging.exists());
}

async fn serve(router: Router) -> (String, tokio::task::JoinHandle<()>) {
    let listener = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
    let address = listener.local_addr().unwrap();
    let server = tokio::spawn(async move { axum::serve(listener, router).await.unwrap() });
    (format!("http://{address}/"), server)
}

#[tokio::test]
async fn resumes_only_the_expected_pinned_byte_range() {
    let tmp = tempfile::tempdir().unwrap();
    let archive = tmp.path().join(ARCHIVE);
    fs::write(&archive, b"run").unwrap();
    let router = Router::new()
        .route(
            "/",
            get(|headers: HeaderMap| async move {
                assert_eq!(headers[header::RANGE], "bytes=3-");
                assert_eq!(headers[header::ACCEPT_ENCODING], "identity");
                (
                    StatusCode::PARTIAL_CONTENT,
                    [(header::CONTENT_RANGE, "bytes 3-6/7")],
                    "time",
                )
            }),
        )
        .route(
            "/wrong",
            get(|| async {
                (
                    StatusCode::PARTIAL_CONTENT,
                    [(header::CONTENT_RANGE, "bytes 2-5/7")],
                    "bad!",
                )
            }),
        )
        .route("/full", get(|| async { "runtime" }));
    let (base, server) = serve(router).await;
    let client = reqwest::Client::builder().no_proxy().build().unwrap();
    let cancel = CancellationToken::new();
    let error = download(
        &client,
        &format!("{base}wrong"),
        &archive,
        &cancel,
        Some(7),
        |_| async {},
    )
    .await
    .unwrap_err();
    assert!(error.starts_with("MEDIA_TOOLS_ARCHIVE:"), "{error}");
    assert_eq!(fs::read(&archive).unwrap(), b"run");
    download(&client, &base, &archive, &cancel, Some(7), |_| async {})
        .await
        .unwrap();
    assert_eq!(fs::read(&archive).unwrap(), b"runtime");
    fs::write(&archive, b"bad").unwrap();
    download(
        &client,
        &format!("{base}full"),
        &archive,
        &cancel,
        Some(7),
        |_| async {},
    )
    .await
    .unwrap();
    assert_eq!(fs::read(archive).unwrap(), b"runtime");
    server.abort();
}

#[tokio::test]
async fn cancel_interrupts_a_stalled_archive_stream() {
    let tmp = tempfile::tempdir().unwrap();
    let router = Router::new().route(
        "/",
        get(|| async {
            let stream = futures_util::stream::unfold(false, |sent| async move {
                if sent {
                    std::future::pending().await
                } else {
                    Some((
                        Ok::<_, std::io::Error>(axum::body::Bytes::from_static(b"run")),
                        true,
                    ))
                }
            });
            Response::new(Body::from_stream(stream))
        }),
    );
    let (url, server) = serve(router).await;
    let client = reqwest::Client::builder().no_proxy().build().unwrap();
    let cancel = CancellationToken::new();
    let transfer = download(
        &client,
        &url,
        &tmp.path().join(ARCHIVE),
        &cancel,
        Some(7),
        |_| async {
            cancel.cancel();
        },
    )
    .await;
    assert_eq!(transfer.unwrap_err(), "已取消安装");
    server.abort();
}

#[cfg(target_os = "windows")]
#[tokio::test]
#[ignore = "downloads and executes the pinned official Deno in an isolated temporary directory"]
async fn installs_the_official_release_to_an_empty_data_directory() {
    let tmp = tempfile::tempdir().unwrap();
    let asset = release_asset().unwrap();
    let root = tools_root(tmp.path(), true).unwrap();
    ensure_space_at(&root, asset.archive_bytes, asset.exe_bytes, " Deno ").unwrap();
    assert!(resolve_managed_deno(tmp.path()).is_none());
    let client = client(&AppSettings::default()).unwrap();
    tokio::time::timeout(
        Duration::from_secs(90),
        install_release(
            &client,
            asset,
            &root,
            &CancellationToken::new(),
            |_, _| async {},
        ),
    )
    .await
    .unwrap()
    .unwrap();
    let installed = resolve_managed_deno(tmp.path()).unwrap();
    let cache = deno_cache_directory(tmp.path()).unwrap();
    assert!(cache.starts_with(&root));
    verify(&installed, asset.exe_sha256).await.unwrap();
    let output = super::super::create_hidden_tokio_command(installed)
        .env("DENO_NO_UPDATE_CHECK", "1")
        .env("DENO_DIR", cache)
        .arg("--version")
        .output()
        .await
        .unwrap();
    assert!(output.status.success());
    assert!(String::from_utf8_lossy(&output.stdout).starts_with("deno 2.9.8 "));
    assert!(staging_directory(&root, false).is_err());
    uninstall(tmp.path()).await.unwrap();
    assert!(resolve_managed_deno(tmp.path()).is_none());
}
