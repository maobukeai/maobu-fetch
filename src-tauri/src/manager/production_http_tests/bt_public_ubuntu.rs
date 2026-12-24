//! 显式选择 Ubuntu 官方样本，经过真实任务调度、分片校验、暂停和会话恢复。
use super::super::*;
use super::harness::Harness;
use std::os::windows::fs::MetadataExt;
use tokio::io::{AsyncReadExt, AsyncSeekExt, SeekFrom};

const NAME: &str = "ubuntu-24.04.5-live-server-amd64.iso";
const TORRENT_SHA256: &str = "81d2234a304fbed595c78df9ec243ae7695263f591f3dabedcb808e5cd7615c8";
const DOWNLOAD_BPS: u64 = 24 * 1024;
const PAYLOAD_CAP: u64 = 2 * 1024 * 1024;
const DOWNLOAD_DEADLINE: Duration = Duration::from_secs(55);

pub(super) async fn run(app: &AppHandle) {
    let torrent = official_metadata().await;
    let info = librqbit::torrent_from_bytes(&torrent).unwrap();
    let info_hash = info.info_hash.as_string();
    let piece_length = u64::from(info.info.data.piece_length);
    assert_eq!(piece_length, 256 * 1024);
    let mut harness = Harness::new(app, Some(60)).await;
    configure(&harness).await;
    let task = add_paused_torrent(&harness, &torrent, &info_hash).await;
    let file = crate::bt::task_output_folder(&task)
        .await
        .unwrap()
        .join(NAME);
    make_sparse_output(&file);
    harness.resume(&task.id).await;
    let (verified, fetched) = match wait_verified_piece(&harness, &task.id, piece_length).await {
        Ok(progress) => progress,
        Err(error) => {
            let pause = harness.manager.bt.pause_task(&task.id).await;
            let shutdown = harness.manager.shutdown_bt().await;
            panic!("{error}; pause={pause:?}; shutdown={shutdown:?}");
        }
    };
    harness.pause(&task.id).await;
    let paused = harness.wait(&task.id, TaskStatus::Paused).await;
    assert!(!paused.bt_meta.as_ref().unwrap().seeding_requested);
    assert_eq!(harness.manager.bt.active_downloads().await, 0);

    let checkpoint = harness
        .data
        .join("session")
        .join(format!("{info_hash}.bitv"));
    let bitfield = fs::read(&checkpoint).await.unwrap();
    let index = first_verified_piece(&bitfield);
    let mut output = fs::File::open(&file).await.unwrap();
    assert_ne!(
        output.metadata().await.unwrap().file_attributes() & 0x200,
        0
    );
    let length = piece_length.min(paused.total_bytes - index as u64 * piece_length);
    assert_eq!(length, piece_length, "probe should verify a full piece");
    output
        .seek(SeekFrom::Start(index as u64 * piece_length))
        .await
        .unwrap();
    let mut piece = vec![0; length as usize];
    output.read_exact(&mut piece).await.unwrap();
    let piece_sha1 = sha1::Sha1::digest(&piece);
    assert_eq!(&piece_sha1[..], info.info.data.get_hash(index).unwrap());
    drop(output);

    harness.reopen(app).await;
    let restored = harness.row(&task.id).await;
    assert_eq!(restored.status, TaskStatus::Paused);
    verify_restored_progress(&harness, &restored, piece_length).await;
    assert_eq!(fs::read(&checkpoint).await.unwrap(), bitfield);
    assert_eq!(harness.manager.bt.active_downloads().await, 0);
    harness.manager.shutdown_bt().await.unwrap();
    eprintln!(
        "UBUNTU_NATIVE_PARTIAL info_hash={info_hash} verified={verified} fetched_observed={fetched} full_piece_size={piece_length} piece_index={index} piece_sha1={} restored=true seeding=false",
        hex::encode(piece_sha1),
    );
}

async fn official_metadata() -> Vec<u8> {
    let path =
        PathBuf::from(std::env::var_os("MAOBU_PUBLIC_TORRENT_PATH").expect("official probe path"))
            .canonicalize()
            .unwrap();
    assert!(path.starts_with(std::env::temp_dir().canonicalize().unwrap()));
    assert!(path
        .parent()
        .unwrap()
        .file_name()
        .unwrap()
        .to_string_lossy()
        .starts_with("maobu-public-bt-"));
    assert_eq!(
        path.file_name().unwrap(),
        format!("{NAME}.torrent").as_str()
    );
    assert!(fs::metadata(&path).await.unwrap().len() <= 1024 * 1024);
    let torrent = crate::bt::read_torrent_file_async(&path).await.unwrap();
    assert_eq!(hex::encode(Sha256::digest(&torrent)), TORRENT_SHA256);
    torrent
}

async fn configure(harness: &Harness) {
    let mut settings = harness.manager.settings().await;
    assert!(!settings.bt_seed_enabled, "seeding must default to off");
    settings.bt_dht_enabled = false;
    settings.speed_limit_kbps = DOWNLOAD_BPS / 1024;
    settings.bt_upload_limit_kbps = 1;
    harness.manager.save_settings(settings).await.unwrap();
}

async fn add_paused_torrent(harness: &Harness, torrent: &[u8], info_hash: &str) -> DownloadTask {
    use base64::Engine as _;
    let task = harness
        .manager
        .add_bt(crate::models::BtNewTaskRequest {
            source: format!("{NAME}.torrent"),
            source_data_base64: Some(base64::engine::general_purpose::STANDARD.encode(torrent)),
            selected_files: vec![1],
            start_paused: true,
            ..Default::default()
        })
        .await
        .unwrap();
    assert_eq!(task.bt_meta.as_ref().unwrap().info_hash, info_hash);
    harness
        .manager
        .update_task_options(&task.id, None, Some(DOWNLOAD_BPS), None)
        .await
        .unwrap()
}

fn make_sparse_output(path: &Path) {
    std::fs::OpenOptions::new()
        .write(true)
        .create_new(true)
        .open(path)
        .unwrap();
    let program =
        PathBuf::from(std::env::var_os("SystemRoot").unwrap()).join("System32/fsutil.exe");
    let status = std::process::Command::new(program)
        .args(["sparse", "setflag"])
        .arg(path)
        .status()
        .unwrap();
    assert!(
        status.success(),
        "NTFS sparse files are required by the bounded probe"
    );
}

async fn wait_verified_piece(
    harness: &Harness,
    id: &str,
    piece_length: u64,
) -> Result<(u64, u64), String> {
    let mut last = String::from("task progress not yet read");
    let result = tokio::time::timeout(DOWNLOAD_DEADLINE, async {
        loop {
            let row = harness.row(id).await;
            if row.status == TaskStatus::Failed {
                let error = row.error.as_deref().map(redact_sensitive);
                return Err(format!("BT task failed: {error:?}"));
            }
            // SQLite persists the verified bytes. Fetch counters and peer state
            // are live snapshots and are intentionally absent from task rows.
            match harness.manager.bt.status_of(id, &row.destination).await {
                Ok(runtime) => {
                    last = format!(
                        "status={:?} persisted={} checked={} fetched={} peers={} trackers={}",
                        row.status,
                        row.downloaded_bytes,
                        runtime.downloaded_bytes,
                        runtime.fetched_bytes,
                        runtime.live_peers,
                        runtime.tracker_count
                    );
                    if runtime.fetched_bytes > PAYLOAD_CAP {
                        return Err(format!("BT payload cap exceeded: {last}"));
                    }
                    if row.status == TaskStatus::Downloading
                        && row.downloaded_bytes >= piece_length
                        && runtime.downloaded_bytes >= piece_length
                        && runtime.fetched_bytes >= piece_length
                    {
                        return Ok((row.downloaded_bytes, runtime.fetched_bytes));
                    }
                }
                Err(error) => {
                    last = format!(
                        "status={:?} persisted={} live snapshot unavailable: {}",
                        row.status,
                        row.downloaded_bytes,
                        redact_sensitive(&error)
                    );
                }
            }
            tokio::time::sleep(Duration::from_millis(100)).await;
        }
    })
    .await;
    result.unwrap_or_else(|_| Err(format!("no verified piece within the probe budget: {last}")))
}

fn first_verified_piece(bitfield: &[u8]) -> u32 {
    let (index, byte) = bitfield
        .iter()
        .enumerate()
        .find(|(_, byte)| **byte != 0)
        .unwrap();
    (index * 8 + byte.leading_zeros() as usize)
        .try_into()
        .unwrap()
}

async fn verify_restored_progress(harness: &Harness, task: &DownloadTask, expected: u64) {
    tokio::time::timeout(Duration::from_secs(10), async {
        loop {
            let files = harness.manager.bt.files_for_task(task).await.unwrap();
            if files[0].downloaded_bytes >= expected {
                break;
            }
            tokio::time::sleep(Duration::from_millis(25)).await;
        }
    })
    .await
    .expect("native paused session must reload the verified piece");
}
