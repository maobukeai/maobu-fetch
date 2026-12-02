//! Separate HLS renditions share the task's connection, memory and bandwidth budgets.
use crate::flat_tracks::TrackLayout;
use crate::m3u8::{
    engine::{download_plan, HlsOptions, HlsOutcome, Rendition},
    resume::replace_owned_file,
};
use jni::{objects::JClass, sys::jboolean, JNIEnv};
use std::{
    cell::RefCell,
    path::{Path, PathBuf},
    sync::{atomic::Ordering, Arc},
    time::Duration,
};
use tokio::{
    fs,
    io::{AsyncReadExt, AsyncSeekExt},
    sync::Semaphore,
};
use tokio_util::sync::CancellationToken;

thread_local! {
    // MediaExtractor invokes the JNI callback on the same attached blocking worker.
    static MUX_CANCEL: RefCell<Option<CancellationToken>> = const { RefCell::new(None) };
}

#[no_mangle]
pub extern "system" fn Java_app_maobu_fetch_HlsTrackMuxer_running(
    _: JNIEnv,
    _: JClass,
) -> jboolean {
    MUX_CANCEL.with(|slot| slot.borrow().as_ref().is_some_and(|t| !t.is_cancelled())) as jboolean
}

pub(crate) async fn download_pair(
    options: &HlsOptions,
    output: &Path,
    video: Rendition,
    audio: Rendition,
) -> Result<HlsOutcome, String> {
    if video.playlist.is_endlist != audio.playlist.is_endlist {
        return Err("HLS 视频和音轨的直播状态不一致，请重新解析清单".into());
    }
    let video_path = PathBuf::from(format!("{}.hls-video", output.display()));
    let audio_path = PathBuf::from(format!("{}.hls-audio", output.display()));
    let expected = |r: &Rendition| {
        if r.playlist.is_endlist {
            r.playlist.segments.iter().map(|s| s.duration).sum::<f64>()
        } else {
            0.0
        }
    };
    let durations = [expected(&video), expected(&audio)];
    options
        .http
        .progress
        .rendition_connections
        .set(Semaphore::new(options.concurrency.clamp(1, 32)))
        .map_err(|_| "HLS 音视频下载会话重复启动")?;
    let mut shared = options.clone();
    shared.http.cancel = options.http.cancel.child_token();
    let (v, a) = tokio::join!(
        transfer(&shared, &video_path, video),
        transfer(&shared, &audio_path, audio)
    );
    if let Err(err) = &a {
        if err != crate::m3u8::request::PAUSED {
            return Err(err.clone());
        }
    }
    let (v, a) = (v?, a?);
    let stopped_live = v.stopped_live || a.stopped_live;
    let combined = output.with_file_name(format!(".maobu-hls-{}.mp4", uuid::Uuid::new_v4()));
    let cancel = if stopped_live {
        CancellationToken::new()
    } else {
        options.http.cancel.clone()
    };
    let mux = mux_pair(
        &video_path,
        &audio_path,
        &combined,
        durations,
        cancel.clone(),
    );
    tokio::pin!(mux);
    let result = if stopped_live {
        tokio::select! {
            result = &mut mux => result,
            _ = permission_revoked(options.finalize_live.clone()) => {
                cancel.cancel();
                let _ = (&mut mux).await;
                Err("直播保存已停止，分片已保留".into())
            }
        }
    } else {
        mux.await
    };
    if let Err(error) = result {
        match fs::remove_file(&combined).await {
            Ok(()) => {}
            Err(e) if e.kind() == std::io::ErrorKind::NotFound => {}
            Err(_) => return Err(format!("{error}；未能清理本次合并暂存文件")),
        }
        return Err(error);
    }
    let bytes = fs::metadata(&combined)
        .await
        .map_err(|_| "无法检查 HLS 输出")?
        .len();
    if bytes == 0 {
        return Err("HLS 合并输出为空".into());
    }
    replace_owned_file(&combined, output).await?;
    // Both journals and original tracks stay in the private task directory until atomic publication.
    Ok(HlsOutcome {
        bytes,
        stopped_live,
        verified_av_mp4: true,
    })
}

async fn transfer(
    options: &HlsOptions,
    path: &Path,
    track: Rendition,
) -> Result<HlsOutcome, String> {
    let result = download_plan(options, path, track.playlist, track.url).await;
    if result.is_err() {
        options.http.cancel.cancel();
    }
    result
}

async fn permission_revoked(permission: Arc<std::sync::atomic::AtomicBool>) {
    while permission.load(Ordering::Acquire) {
        tokio::time::sleep(Duration::from_millis(50)).await;
    }
}

async fn mp4_layout(path: &Path) -> Result<Option<TrackLayout>, String> {
    let mut file = fs::File::open(path)
        .await
        .map_err(|_| "无法打开 HLS 轨道")?;
    let length = file
        .metadata()
        .await
        .map_err(|_| "无法检查音视频轨道")?
        .len();
    let mut header = [0; 8];
    let mut offset = 0u64;
    for _ in 0..4096 {
        file.read_exact(&mut header)
            .await
            .map_err(|_| "音视频轨道不完整")?;
        let kind = &header[4..];
        if offset == 0 && kind != b"ftyp" {
            return Ok(None);
        }
        if kind == b"mdat" {
            return Ok(Some(TrackLayout::Progressive));
        }
        if kind == b"moof" {
            return Ok(Some(TrackLayout::Fragmented));
        }
        let mut size = u64::from(u32::from_be_bytes([
            header[0], header[1], header[2], header[3],
        ]));
        let min = if size == 1 {
            size = file.read_u64().await.map_err(|_| "MP4 box 长度无效")?;
            16
        } else {
            8
        };
        if size < min || size > length - offset {
            return Err("MP4 轨道结构不完整".into());
        }
        offset += size;
        file.seek(std::io::SeekFrom::Start(offset))
            .await
            .map_err(|_| "无法检查 MP4 轨道")?;
    }
    Err("MP4 轨道元数据过大".into())
}

pub(crate) async fn mux_pair(
    video: &Path,
    audio: &Path,
    output: &Path,
    durations: [f64; 2],
    cancel: CancellationToken,
) -> Result<(), String> {
    if mp4_layout(video).await? == Some(TrackLayout::Fragmented)
        && mp4_layout(audio).await? == Some(TrackLayout::Fragmented)
    {
        match crate::media_muxer::merge_fragmented_mp4_with_cancel(video, audio, output, &cancel)
            .await
        {
            Ok(()) => {
                return crate::media_muxer::validate_fragmented_mp4_with_cancel(output, &cancel)
                    .await
            }
            // Android's extractor follows bounded edit lists and applies their media times.
            // Other validation failures keep their original error, including encrypted or truncated fragments.
            Err(reason) if reason == crate::media_muxer::UNSUPPORTED_EDIT => {}
            Err(reason) => return Err(reason),
        }
    }
    system_mux(video, audio, output, durations, false, cancel).await
}

/// Preserve MP4 decode and composition timestamps when indexing downloaded tracks.
pub(crate) async fn mux_downloaded_tracks(
    video: &Path,
    audio: &Path,
    output: &Path,
    cancel: CancellationToken,
) -> Result<(), String> {
    let video_layout = mp4_layout(video).await?;
    let audio_layout = mp4_layout(audio).await?;
    if let (Some(video_layout), Some(audio_layout)) = (video_layout, audio_layout) {
        match crate::flat_tracks::merge((video, video_layout), (audio, audio_layout), output, &cancel)
            .await
        {
            Ok(()) => return Ok(()),
            Err(e) if e == crate::media_muxer::UNSUPPORTED_EDIT => {}
            Err(e) => return Err(e),
        }
    }
    for (track, layout) in [(video, video_layout), (audio, audio_layout)] {
        if layout == Some(TrackLayout::Fragmented) {
            match crate::media_muxer::validate_fragmented_mp4_with_cancel(track, &cancel).await {
                Ok(()) => {}
                Err(e) if e == crate::media_muxer::UNSUPPORTED_EDIT => {}
                Err(e) => return Err(e),
            }
        }
    }
    system_mux(video, audio, output, [0., 0.], true, cancel).await
}

async fn system_mux(
    video: &Path,
    audio: &Path,
    output: &Path,
    durations: [f64; 2],
    common_clock: bool,
    cancel: CancellationToken,
) -> Result<(), String> {
    let args = serde_json::json!({"video": video, "audio": audio, "output": output,
                                  "videoSeconds": durations[0], "audioSeconds": durations[1],
                                  "commonClock": common_clock})
    .to_string();
    tokio::task::spawn_blocking(move || {
        MUX_CANCEL.with(|slot| slot.replace(Some(cancel)));
        let result = crate::mobile_bridge::android_string("muxHlsTracks", &args);
        MUX_CANCEL.with(|slot| slot.replace(None));
        let error = result?;
        if error.is_empty() {
            Ok(())
        } else {
            Err(error)
        }
    })
    .await
    .map_err(|_| "系统音视频合并线程异常退出")?
}
