//! Two explicitly selected, clear media resources. Signed URLs and each origin's
//! credentials are sealed together, without exposing them as task names or headers.
use crate::{
    m3u8::{
        engine::{download_plan, HlsOptions, HlsOutcome},
        parser::{MediaPlaylist, MediaSegment},
        request::{validate_response, Validators, PAUSED},
        resume::replace_owned_file,
    },
    models::DownloadTask,
};
use futures_util::StreamExt;
use std::{path::Path, sync::atomic::Ordering, time::Duration};
use tokio::{fs, io::AsyncWriteExt};
#[path = "track_pair_cache.rs"]
mod cache;
#[path = "track_pair_ranges.rs"]
mod ranges;
#[path = "track_pair_sources.rs"]
mod sources;
use sources::{Endpoint, Pair};

const WINDOW: u64 = 4 * 1024 * 1024;

pub(crate) fn bilibili_task(task: &DownloadTask) -> bool {
    task.media
        .as_ref()
        .and_then(|media| media.extractor.as_deref())
        == Some("native-track-pair")
        && url::Url::parse(&task.url).is_ok_and(|url| {
            url.host_str()
                .is_some_and(|host| host == "bilibili.com" || host.ends_with(".bilibili.com"))
        })
}

pub fn seal(value: &serde_json::Value) -> Result<String, String> {
    let pair: Pair = serde_json::from_value(value.clone()).map_err(|_| "音视频轨道参数不完整")?;
    pair.validate()?;
    let data = serde_json::to_string(&pair).map_err(|_| "无法保存音视频轨道信息")?;
    Ok(format!(
        "tracks-v1:{}",
        crate::secure_storage::encrypt_password(&data)?
    ))
}

pub async fn transfer(
    options: &HlsOptions,
    output: &Path,
    task: &DownloadTask,
) -> Result<HlsOutcome, String> {
    let sealed = task
        .media
        .as_ref()
        .and_then(|m| m.url.as_deref())
        .and_then(|s| s.strip_prefix("tracks-v1:"))
        .ok_or("音视频来源信息已失效，请重新解析作品")?;
    let pair: Pair = serde_json::from_str(&crate::secure_storage::decrypt_password(sealed)?)
        .map_err(|_| "音视频来源信息损坏，请重新解析作品")?;
    let root = output.parent().ok_or("音视频临时目录无效")?;
    let video_sources = pair.video.candidates(root, "video");
    let audio_sources = pair.audio.candidates(root, "audio");
    let cached_video = sources::verified(&video_sources, &options.http.cancel).await?;
    let cached_audio = sources::verified(&audio_sources, &options.http.cancel).await?;
    let (video, audio) = match (cached_video, cached_audio) {
        (Some(video), Some(audio)) => (video, audio),
        (video, audio) => (
            sources::download(options, video_sources, video.as_deref()).await?,
            sources::download(options, audio_sources, audio.as_deref()).await?,
        ),
    };
    let merged = root.join(format!(".maobu-pair-{}.mp4", uuid::Uuid::new_v4()));
    if let Err(reason) = crate::hls_tracks::mux_downloaded_tracks(
        &video,
        &audio,
        &merged,
        options.http.cancel.clone(),
    )
    .await
    {
        match fs::remove_file(&merged).await {
            Ok(()) => {}
            Err(e) if e.kind() == std::io::ErrorKind::NotFound => {}
            Err(_) => return Err(format!("{reason}；无法清理本次合并临时文件")),
        }
        return Err(reason);
    }
    let bytes = fs::metadata(&merged)
        .await
        .map_err(|_| "无法读取合并后的音视频")?
        .len();
    if bytes == 0 || options.http.cancel.is_cancelled() {
        return Err("音视频合并已停止，分片已保留".into());
    }
    replace_owned_file(&merged, output).await?;
    Ok(HlsOutcome {
        bytes,
        stopped_live: false,
        verified_av_mp4: true,
    })
}

async fn download_source(
    options: &HlsOptions,
    source: Endpoint,
    output: &Path,
    mirrored: bool,
) -> Result<(), String> {
    let mut local = options.clone();
    local.http.source_url = source.url.clone();
    local.http.headers = source.headers;
    let sample = local
        .http
        .send(reqwest::Method::GET, &source.url, Some((1, Some(0))))
        .await?;
    let metadata = Validators::from_response(&sample);
    if sample.status() == reqwest::StatusCode::PARTIAL_CONTENT && metadata.usable() {
        validate_response(&sample, Some((1, Some(0))), 1)?;
        let total = sample
            .headers()
            .get(reqwest::header::CONTENT_RANGE)
            .and_then(|h| h.to_str().ok())
            .and_then(|h| h.split_once('/'))
            .and_then(|(_, total)| total.parse::<u64>().ok());
        if let Some(total) = total.filter(|n| *n > 0) {
            drop(sample);
            if mirrored
                && total > WINDOW
                && ranges::fresh(output).await?
                && !ranges::stable(&local.http, &source.url, &metadata, total).await?
            {
                let whole = local
                    .http
                    .send(reqwest::Method::GET, &source.url, None)
                    .await?;
                return stream_source(&local, whole, output, Some(total)).await;
            }
            local.http.track_validator = Some((metadata, total));
            let plan = range_plan(&source.url, total)?;
            download_plan(&local, output, plan, source.url).await?;
            return Ok(());
        }
    }
    // Without trustworthy byte ranges restart this particular track as one streaming response.
    let full = if sample.status() == reqwest::StatusCode::OK {
        sample
    } else {
        drop(sample);
        local
            .http
            .send(reqwest::Method::GET, &source.url, None)
            .await?
    };
    stream_source(&local, full, output, None).await
}

fn range_plan(url: &str, total: u64) -> Result<MediaPlaylist, String> {
    if total.div_ceil(WINDOW) > 20_000 {
        return Err("音视频轨道超出可恢复的分段数量".into());
    }
    let segments = (0..total.div_ceil(WINDOW))
        .map(|index| {
            let start = index * WINDOW;
            MediaSegment {
                index: index as usize,
                sequence: index,
                url: url.to_owned(),
                duration: 0.,
                key: None,
                byte_range: Some((WINDOW.min(total - start), Some(start))),
                is_init_segment: false,
                initialization: None,
                discontinuity: 0,
            }
        })
        .collect();
    Ok(MediaPlaylist {
        target_duration: None,
        media_sequence: 0,
        is_endlist: true,
        init_segment: None,
        segments,
    })
}

async fn stream_source(
    options: &HlsOptions,
    response: reqwest::Response,
    output: &Path,
    probed_total: Option<u64>,
) -> Result<(), String> {
    let declared = validate_response(&response, None, u64::MAX)?;
    if probed_total
        .zip(declared)
        .is_some_and(|(probed, full)| probed != full)
    {
        return Err("REMOTE_CHANGED:音视频完整响应与探测长度不同，已停止保存".into());
    }
    let expected = probed_total.or(declared);
    let partial = output.with_extension("streaming");
    if fs::symlink_metadata(&partial)
        .await
        .is_ok_and(|m| !m.is_file() || m.file_type().is_symlink())
    {
        return Err("音视频暂存路径无效".into());
    }
    let mut file = fs::File::create(&partial)
        .await
        .map_err(|_| "无法创建音视频暂存文件")?;
    let http = &options.http;
    let _active = crate::m3u8::request::ActiveRequest::new(http.progress.clone());
    let mut stream = response.bytes_stream();
    let mut bytes = 0u64;
    while let Some(chunk) = tokio::select! {
        biased;
        _ = http.cancel.cancelled() => return Err(PAUSED.into()),
        next = tokio::time::timeout(Duration::from_secs(30),stream.next()) => next.map_err(|_| "读取音视频超时")?,
    } {
        let chunk = chunk.map_err(|e| format!("读取音视频失败：{}", e.without_url()))?;
        bytes = bytes
            .checked_add(chunk.len() as u64)
            .ok_or("音视频文件大小越界")?;
        if expected.is_some_and(|n| n < bytes) {
            return Err("音视频文件超出声明长度".into());
        }
        (http.limit)(chunk.len() as u64, http.cancel.clone()).await;
        if http.cancel.is_cancelled() {
            return Err(PAUSED.into());
        }
        file.write_all(&chunk)
            .await
            .map_err(|_| "无法写入音视频文件，请检查空间")?;
        http.progress
            .network_bytes
            .fetch_add(chunk.len() as u64, Ordering::Relaxed);
        http.progress
            .saved_bytes
            .fetch_add(chunk.len() as u64, Ordering::Relaxed);
    }
    if bytes == 0 || expected.is_some_and(|n| n != bytes) {
        return Err("音视频轨道长度不完整".into());
    }
    file.sync_all().await.map_err(|_| "无法保存音视频文件")?;
    drop(file);
    replace_owned_file(&partial, output).await
}
