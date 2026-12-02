//! Clear, static MPEG-DASH. MPD parsing supplies verified segment plans to the shared
//! HLS transport. Separate fragmented MP4 tracks use the same muxer as the desktop.
use crate::{
    m3u8::{
        downloader::{cleanup_completed_parts, download_with},
        engine::{download_plan, HlsOptions, HlsOutcome},
        resume::replace_owned_file,
    },
    manager::{DownloadManager, RateLimiter},
    models::DownloadTask,
};
use std::{
    path::{Path, PathBuf},
    sync::Arc,
};
use tokio::fs;
use tokio_util::sync::CancellationToken;

#[path = "dash_manifest.rs"]
mod manifest;

pub(crate) async fn download(
    manager: &DownloadManager,
    task: DownloadTask,
    client: &reqwest::Client,
    temp: &Path,
    token: CancellationToken,
    limiter: Arc<RateLimiter>,
) -> Result<(DownloadTask, bool), String> {
    download_with(
        manager,
        task,
        client,
        temp,
        token,
        limiter,
        false,
        |options, path, _| Box::pin(transfer(options, path)),
    )
    .await
}

async fn transfer(options: &HlsOptions, output: &Path) -> Result<HlsOutcome, String> {
    if !output.is_absolute() {
        return Err("DASH 暂存路径无效".into());
    }
    let body = options
        .http
        .fetch(&options.http.source_url, None, 4 * 1024 * 1024)
        .await?;
    let tracks = manifest::parse(&body.bytes, &body.final_url)?;
    let separate = tracks.len() > 1;
    let mut completed = Vec::new();
    for track in tracks {
        let suffix = if track.audio {
            ".dash-audio"
        } else {
            ".dash-video"
        };
        let path = if separate {
            PathBuf::from(format!("{}{suffix}", output.display()))
        } else {
            output.to_owned()
        };
        download_plan(
            options,
            &path,
            track.playlist,
            body.final_url.clone(),
        )
        .await?;
        completed.push(path);
    }
    if separate {
        let combined = PathBuf::from(format!(
            "{}.dash-{}",
            output.display(),
            uuid::Uuid::new_v4()
        ));
        crate::media_muxer::merge_fragmented_mp4_with_cancel(
            &completed[0],
            &completed[1],
            &combined,
            &options.user_cancel,
        )
        .await?;
        replace_owned_file(&combined, output).await?;
        for track in &completed {
            cleanup_completed_parts(track).await?;
            fs::remove_file(track)
                .await
                .map_err(|_| "DASH 合并完成，但轨道暂存文件清理失败")?;
        }
    }
    if options.user_cancel.is_cancelled() {
        return Err("任务已暂停".into());
    }
    let size = fs::metadata(output)
        .await
        .map_err(|_| "无法检查 DASH 输出文件")?
        .len();
    if size == 0 {
        return Err("DASH 输出为空".into());
    }
    Ok(HlsOutcome {
        bytes: size,
        stopped_live: false,
        verified_av_mp4: false,
    })
}
