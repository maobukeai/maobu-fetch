//! A live response starts a new FLV session at the current broadcast time.
//! Persist complete tags only. Pausing and explicitly publishing share the task manager's lease.
use crate::m3u8::{
    engine::{HlsOptions, HlsOutcome},
    request::PAUSED,
};
use crate::manager::http_cooldown;
use futures_util::StreamExt;
use std::{io::BufReader, path::Path, sync::atomic::Ordering, time::Duration};
use tokio::{fs, io::AsyncWriteExt};
use tokio_util::sync::CancellationToken;

#[path = "flv_frames.rs"]
mod frames;

const MAX_RECONNECT_FAILURES: u32 = 6;
const STREAM_READ_TIMEOUT: Duration = Duration::from_secs(30);

enum SessionEnd {
    Done,
    Cancelled,
    Reconnect(String),
    Fatal(String),
}

async fn open(path: &Path, options: &HlsOptions) -> Result<(fs::File, frames::Saved), String> {
    let path = path.to_owned();
    let cancel = options.http.cancel.clone();
    let (file, saved) = tokio::task::spawn_blocking(move || {
        if std::fs::symlink_metadata(&path)
            .is_ok_and(|m| !m.is_file() || m.file_type().is_symlink())
        {
            return Err("FLV 暂存文件路径无效".to_string());
        }
        let mut file = std::fs::OpenOptions::new()
            .read(true)
            .append(true)
            .create(true)
            .open(path)
            .map_err(|_| "无法打开 FLV 暂存文件")?;
        let length = file
            .metadata()
            .map_err(|_| "无法读取 FLV 暂存文件信息")?
            .len();
        let saved = frames::recover(BufReader::new(&mut file), length, || cancel.is_cancelled())?;
        if saved.bytes < length {
            file.set_len(saved.bytes)
                .map_err(|_| "无法恢复 FLV 末尾片段")?;
        }
        Ok((file, saved))
    })
    .await
    .map_err(|_| "FLV 恢复任务已结束")??;
    Ok((fs::File::from_std(file), saved))
}

/// Validates and trims any trailing partial tag of an already-saved FLV recording on disk.
pub(crate) async fn recover_saved(path: &Path, cancel: CancellationToken) -> Result<u64, String> {
    let path = path.to_owned();
    tokio::task::spawn_blocking(move || {
        let meta = std::fs::symlink_metadata(&path)
            .map_err(|_| "录制暂存文件不存在，无法保存".to_string())?;
        if !meta.is_file() || meta.file_type().is_symlink() {
            return Err("FLV 暂存文件路径无效".to_string());
        }
        let mut file = std::fs::OpenOptions::new()
            .read(true)
            .write(true)
            .open(&path)
            .map_err(|_| "无法打开 FLV 暂存文件")?;
        let length = file
            .metadata()
            .map_err(|_| "无法读取 FLV 暂存文件信息")?
            .len();
        let saved = frames::recover(BufReader::new(&mut file), length, || cancel.is_cancelled())?;
        if !saved.media || saved.bytes <= frames::HEADER as u64 {
            return Err("录制尚未产生可保存的完整媒体片段，无法保存".into());
        }
        if saved.bytes < length {
            file.set_len(saved.bytes)
                .map_err(|_| "无法修复 FLV 末尾片段")?;
        }
        file.sync_all()
            .map_err(|_| "保存 FLV 录制失败，请检查存储空间")?;
        Ok(saved.bytes)
    })
    .await
    .map_err(|_| "FLV 恢复校验任务已结束")?
}

fn is_transient_status(status: reqwest::StatusCode) -> bool {
    status.is_server_error()
        || status == reqwest::StatusCode::REQUEST_TIMEOUT
        || status == reqwest::StatusCode::TOO_MANY_REQUESTS
}

async fn stream_session(
    file: &mut fs::File,
    saved: &mut frames::Saved,
    options: &HlsOptions,
    session_media: &mut bool,
) -> SessionEnd {
    let http = &options.http;
    let (response, _active) = match http.send(reqwest::Method::GET, &http.source_url, None).await {
        Ok(response) => response,
        Err(_) if http.cancel.is_cancelled() => return SessionEnd::Cancelled,
        Err(error)
            if error.starts_with("M3U8 校验失败")
                || http_cooldown::deferred_message(&error).is_some() =>
        {
            return SessionEnd::Fatal(error)
        }
        Err(error) => return SessionEnd::Reconnect(error),
    };
    if response.status() != reqwest::StatusCode::OK {
        let msg = format!(
            "直播来源返回 HTTP {}，请重新解析直播间",
            response.status().as_u16()
        );
        return if is_transient_status(response.status()) {
            SessionEnd::Reconnect(msg)
        } else {
            SessionEnd::Fatal(msg)
        };
    }
    let mut stream = response.bytes_stream();
    let mut pending = Vec::new();
    let mut session_header = false;
    let mut timeline = frames::Timeline::after(saved);
    loop {
        let chunk = tokio::select! {
            biased;
            _ = http.cancel.cancelled() => return SessionEnd::Cancelled,
            value = tokio::time::timeout(STREAM_READ_TIMEOUT, stream.next()) => match value {
                Ok(chunk) => chunk,
                Err(_) => return SessionEnd::Reconnect("直播连接超时，已保留录制片段".into()),
            },
        };
        let Some(chunk) = chunk else {
            if !pending.is_empty() || !*session_media {
                return SessionEnd::Reconnect("直播连接中断，已保留完整标签，请恢复录制".into());
            }
            return SessionEnd::Done;
        };
        let chunk = match chunk {
            Ok(chunk) => chunk,
            Err(error) => {
                return SessionEnd::Reconnect(format!("直播连接中断：{}", error.without_url()))
            }
        };
        (http.limit)(chunk.len() as u64, http.cancel.clone()).await;
        if http.cancel.is_cancelled() {
            return SessionEnd::Cancelled;
        }
        http.progress
            .network_bytes
            .fetch_add(chunk.len() as u64, Ordering::Relaxed);
        pending.extend_from_slice(&chunk);
        if !session_header {
            if pending.len() < frames::HEADER {
                continue;
            }
            let flags = match frames::flags(&pending[..frames::HEADER]) {
                Ok(flags) => flags,
                Err(error) => return SessionEnd::Fatal(error),
            };
            if saved.flags.is_some_and(|old| old != flags) {
                return SessionEnd::Fatal("直播音视频轨道已变化，请将当前直播作为新任务录制".into());
            }
            if saved.flags.is_none() {
                if file.write_all(&pending[..frames::HEADER]).await.is_err() {
                    return SessionEnd::Fatal("无法写入 FLV 文件头".into());
                }
                saved.bytes += frames::HEADER as u64;
            }
            saved.flags = Some(flags);
            pending.drain(..frames::HEADER);
            session_header = true;
        }
        let mut end = 0;
        let mut batch_media = false;
        while pending.len() - end >= frames::TAG_HEADER {
            let size = match frames::size(&pending[end..]) {
                Ok(size) => size,
                Err(error) => return SessionEnd::Fatal(error),
            };
            if pending.len() - end < size {
                break;
            }
            let tag = &mut pending[end..end + size];
            if let Err(error) = frames::check_trailer(&tag[size - frames::TAG_TRAILER..], size) {
                return SessionEnd::Fatal(error);
            }
            if let Err(error) = timeline.apply(tag) {
                return SessionEnd::Fatal(error);
            }
            batch_media |=
                frames::media_payload(tag[0], &tag[frames::TAG_HEADER..size - frames::TAG_TRAILER]);
            end += size;
        }
        if end > 0 {
            if file.write_all(&pending[..end]).await.is_err() {
                return SessionEnd::Fatal("写入直播录制失败，请检查存储空间".into());
            }
            saved.bytes += end as u64;
            saved.last_time = saved.last_time.max(timeline.last_output());
            if batch_media {
                *session_media = true;
                saved.media = true;
                http.progress.is_live.store(true, Ordering::Release);
            }
            http.progress
                .saved_bytes
                .store(saved.bytes, Ordering::Relaxed);
            pending.drain(..end);
        }
    }
}

pub async fn transfer(options: &HlsOptions, path: &Path) -> Result<HlsOutcome, String> {
    let (mut file, mut saved) = open(path, options).await?;
    let http = &options.http;
    http.progress
        .saved_bytes
        .store(saved.bytes, Ordering::Relaxed);
    if saved.media {
        http.progress.is_live.store(true, Ordering::Release);
    }
    let mut consecutive_failures = 0u32;
    loop {
        if http.cancel.is_cancelled() {
            break;
        }
        let mut session_media = false;
        match stream_session(&mut file, &mut saved, options, &mut session_media).await {
            SessionEnd::Done | SessionEnd::Cancelled => break,
            SessionEnd::Fatal(error) => {
                let _ = file.sync_all().await;
                if options.user_cancel.is_cancelled()
                    && options.finalize_live.load(Ordering::Acquire)
                    && saved.media
                {
                    break;
                }
                return Err(error);
            }
            SessionEnd::Reconnect(error) => {
                let _ = file.sync_all().await;
                if session_media {
                    consecutive_failures = 0;
                } else {
                    consecutive_failures += 1;
                }
                if consecutive_failures > MAX_RECONNECT_FAILURES {
                    if options.user_cancel.is_cancelled()
                        && options.finalize_live.load(Ordering::Acquire)
                        && saved.media
                    {
                        break;
                    }
                    return Err(error);
                }
                let backoff_ms = if session_media {
                    500
                } else {
                    u64::from(consecutive_failures.min(5)) * 1_500
                };
                tokio::select! {
                    biased;
                    _ = http.cancel.cancelled() => break,
                    _ = tokio::time::sleep(Duration::from_millis(backoff_ms)) => {}
                }
            }
        }
    }
    file.sync_all()
        .await
        .map_err(|_| "保存 FLV 录制失败，请检查存储空间")?;
    drop(file);
    let stopped =
        options.user_cancel.is_cancelled() && options.finalize_live.load(Ordering::Acquire);
    if http.cancel.is_cancelled() && !stopped {
        return Err(PAUSED.into());
    }
    if !saved.media {
        return Err("直播尚未收到完整的媒体标签".into());
    }
    #[cfg(target_os = "android")]
    if should_auto_remux_mp4().await {
        if let Some(mp4_bytes) = try_auto_remux_to_mp4(path).await {
            http.progress.saved_bytes.store(mp4_bytes, Ordering::Relaxed);
            return Ok(HlsOutcome {
                bytes: mp4_bytes,
                stopped_live: stopped,
                verified_av_mp4: true,
            });
        }
    }
    Ok(HlsOutcome {
        bytes: saved.bytes,
        stopped_live: stopped,
        verified_av_mp4: false,
    })
}

#[cfg(target_os = "android")]
async fn should_auto_remux_mp4() -> bool {
    match crate::platform::ENGINE.get() { Some(m) => m.settings().await.live_remux_mp4, None => true }
}

#[cfg(target_os = "android")]
async fn try_auto_remux_to_mp4(path: &Path) -> Option<u64> {
    let target = path.to_owned();
    tokio::task::spawn_blocking(move || remux_temp_flv_in_place_with(&target, crate::flv_remux::remux_flv_to_mp4))
        .await.ok().and_then(Result::ok)
}

#[cfg(any(target_os = "android", test))]
fn remux_temp_flv_in_place_with<F>(path: &Path, remux_fn: F) -> Result<u64, String>
where F: FnOnce(&Path, &Path) -> Result<(u32, u16, u16), String> {
    use std::io::Read;
    let meta = std::fs::symlink_metadata(path).map_err(|_| "FLV 暂存文件不存在")?;
    if !meta.is_file() || meta.file_type().is_symlink() || meta.len() == 0 { return Err("FLV 暂存文件无效".into()); }
    let parent = path.parent().ok_or("FLV 暂存目录无效")?;
    let stem = path.file_name().and_then(|n| n.to_str()).ok_or("FLV 暂存文件名无效")?;
    let tmp = parent.join(format!(".{stem}.mp4.tmp.{}", std::process::id()));
    let _ = std::fs::remove_file(&tmp);
    let result = remux_fn(path, &tmp).and_then(|_| {
        let out_meta = std::fs::symlink_metadata(&tmp).map_err(|_| "MP4 产物缺失")?;
        if !out_meta.is_file() || out_meta.file_type().is_symlink() || out_meta.len() < 16 { return Err("MP4 产物无效".into()); }
        let mut hdr = [0u8; 8];
        std::fs::File::open(&tmp).and_then(|mut f| f.read_exact(&mut hdr)).map_err(|_| "读取 MP4 文件头失败")?;
        if &hdr[4..8] != b"ftyp" { return Err("MP4 产物缺少有效 ftyp 头".into()); }
        replace_file_atomically(&tmp, path)?;
        Ok(out_meta.len())
    });
    if result.is_err() { let _ = std::fs::remove_file(&tmp); }
    result
}

#[cfg(any(target_os = "android", test))]
fn replace_file_atomically(tmp: &Path, dst: &Path) -> Result<(), String> {
    #[cfg(unix)] { std::fs::rename(tmp, dst).map_err(|_| "原子替换 MP4 产物失败".into()) }
    #[cfg(not(unix))] {
        let bak = dst.with_extension("flv.bak");
        let _ = std::fs::remove_file(&bak);
        std::fs::rename(dst, &bak).map_err(|_| "备份原 FLV 失败")?;
        if let Err(err) = std::fs::rename(tmp, dst) { let _ = std::fs::rename(&bak, dst); return Err(format!("替换 MP4 产物失败：{err}")); }
        let _ = std::fs::remove_file(&bak);
        Ok(())
    }
}

#[cfg(all(test, not(target_os = "android")))]
#[path = "flv_remux.rs"]
mod test_flv_remux;

#[cfg(all(test, not(target_os = "android")))]
mod auto_remux_tests {
    use super::*;
    fn flv_tag(kind: u8, dts: u32, payload: &[u8]) -> Vec<u8> {
        let n = payload.len();
        let mut out = vec![kind, (n >> 16) as u8, (n >> 8) as u8, n as u8,
            ((dts >> 16) & 0xff) as u8, ((dts >> 8) & 0xff) as u8, (dts & 0xff) as u8, ((dts >> 24) & 0xff) as u8, 0, 0, 0];
        out.extend_from_slice(payload);
        out.extend_from_slice(&((11 + n) as u32).to_be_bytes());
        out
    }
    #[test]
    fn auto_remux_converts_valid_flv_and_fallback_preserves_broken_flv() {
        let dir = std::env::temp_dir().join(format!("maobu-live-remux-{}", std::process::id()));
        let _ = std::fs::create_dir_all(&dir);
        let mut flv = vec![b'F', b'L', b'V', 1, 5, 0, 0, 0, 9, 0, 0, 0, 0];
        let avcc = [0x17, 0, 0, 0, 0, 1, 0x64, 0, 0x1f, 0xff, 0xe1, 0, 4, 0x67, 0x64, 0, 0x1f, 1, 0, 4, 0x68, 0xee, 0x3c, 0x80];
        flv.extend_from_slice(&flv_tag(9, 0, &avcc));
        flv.extend_from_slice(&flv_tag(8, 0, &[0xaf, 0, 0x12, 0x10]));
        flv.extend_from_slice(&flv_tag(9, 0, &[0x17, 1, 0, 0, 0, 0, 0, 0, 2, 0x65, 0x88]));
        flv.extend_from_slice(&flv_tag(8, 0, &[0xaf, 1, 0x21, 0x10, 0x04]));
        flv.extend_from_slice(&flv_tag(9, 33, &[0x27, 1, 0, 0, 0, 0, 0, 0, 2, 0x41, 0x9a]));
        let ok_path = dir.join("stream.flv");
        std::fs::write(&ok_path, flv).expect("write flv");
        let len = remux_temp_flv_in_place_with(&ok_path, test_flv_remux::remux_flv_to_mp4).expect("remux ok");
        let data = std::fs::read(&ok_path).expect("read mp4");
        assert_eq!(data.len() as u64, len);
        assert_eq!(&data[4..8], b"ftyp");
        assert!(data.windows(4).any(|w| w == b"moov"));
        assert!(!dir.join(format!(".stream.flv.mp4.tmp.{}", std::process::id())).exists());
        let err_path = dir.join("broken.flv");
        let raw = b"FLV\x01\x05\0\0\0\x09\0\0\0\0not-valid-avc-stream".to_vec();
        std::fs::write(&err_path, &raw).expect("write broken");
        assert!(remux_temp_flv_in_place_with(&err_path, test_flv_remux::remux_flv_to_mp4).is_err());
        assert_eq!(std::fs::read(&err_path).expect("preserved flv"), raw);
        assert!(!dir.join(format!(".broken.flv.mp4.tmp.{}", std::process::id())).exists());
        let _ = std::fs::remove_dir_all(&dir);
    }
}
