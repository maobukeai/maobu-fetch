use super::*;
use crate::{media::execution_fixtures::find_tool, models::TaskStatus};
use serde_json::Value;
use url::Url;

pub(super) async fn verify(
    app: &AppHandle,
    harness: &Harness,
    room: &str,
    proxy: &str,
    cancel: &CancellationToken,
) -> Result<(), String> {
    let room = room_address(room)?;
    let mut settings = harness.manager.settings().await;
    settings.yt_dlp_path = find_tool("yt-dlp")
        .ok_or("需要已有的 yt-dlp")?
        .to_string_lossy()
        .into_owned();
    settings.default_retry_policy.connection_timeout_secs = 12;
    harness.manager.save_settings(settings.clone()).await?;
    let mut task = sample_task(harness, room.as_str(), "bilibili-live-audit.mp4", proxy);
    let probe = media::probe_for_task(app, &settings, &task, cancel, &harness.manager)
        .await
        .map_err(|_| "B站生产解析未能读取公开直播间")?;
    if !probe.is_live || probe.drm {
        return Err("B站房间当前未开放无 DRM 直播".into());
    }
    let format = probe
        .formats
        .iter()
        .find(|candidate| {
            !candidate.requires_ffmpeg
                && candidate
                    .url
                    .as_deref()
                    .and_then(|address| Url::parse(address).ok())
                    .is_some_and(|address| {
                        address.scheme() == "https" && address.path().ends_with(".m3u8")
                    })
        })
        .ok_or("没有公开原画 HLS 格式")?;
    eprintln!(
        "BILIBILI_HLS_FORMAT id={} video_height={:?}",
        format.id, format.height
    );
    task.media = Some(MediaSelection {
        extractor: probe.extractor,
        format_id: Some(format.id.clone()),
        is_live: true,
        ..MediaSelection::default()
    });
    let id = task.id.clone();
    task.status = TaskStatus::Queued;
    harness.manager.store.upsert_task(&task).await?;
    harness.manager.dispatch_once().await?;
    let recording = finish(harness, &id).await;
    harness.manager.settle_public_audit_task(&id).await?;
    let completed = recording?;
    let file =
        tokio::fs::canonicalize(Path::new(&completed.destination).join(&completed.file_name))
            .await
            .map_err(|_| "保存后的录像不存在")?;
    let output = tokio::fs::canonicalize(&harness.output)
        .await
        .map_err(|_| "测试输出目录不可用")?;
    if file.parent() != Some(output.as_path()) {
        return Err("拒绝读取或移除测试目录外的录像".into());
    }
    let inspected = check_audio_video(&file, room.path() == "/9196015").await;
    tokio::fs::remove_file(&file)
        .await
        .map_err(|_| "无法清理仅用于校验的直播文件")?;
    inspected
}

fn room_address(input: &str) -> Result<Url, String> {
    let url = Url::parse(input).map_err(|_| "直播测试要求使用B站房间链接")?;
    let room_id = url.path().trim_matches('/');
    if url.scheme() != "https"
        || url.host_str() != Some("live.bilibili.com")
        || !url.username().is_empty()
        || url.password().is_some()
        || url.port().is_some()
        || !room_id.bytes().all(|byte| byte.is_ascii_digit())
        || room_id.parse::<u64>().ok().filter(|id| *id > 0).is_none()
    {
        return Err("直播测试仅接受B站的具体公开房间".into());
    }
    Ok(Url::parse(&format!("https://live.bilibili.com/{room_id}"))
        .expect("validated numeric room ID"))
}

async fn finish(harness: &Harness, id: &str) -> Result<DownloadTask, String> {
    tokio::time::timeout(Duration::from_secs(40), async {
        loop {
            let row = harness
                .manager
                .store
                .get_task(id)
                .await?
                .ok_or("录像任务丢失")?;
            if row.status == TaskStatus::Downloading && row.downloaded_bytes >= 192 * 1024 {
                harness
                    .manager
                    .action(id, "finish-recording")
                    .await
                    .map_err(|_| "B站直播流停止保存失败")?;
                let completed = harness
                    .manager
                    .store
                    .get_task(id)
                    .await?
                    .ok_or("保存后的录像任务丢失")?;
                return if completed.status == TaskStatus::Completed {
                    Ok(completed)
                } else {
                    Err("直播未完成保存".into())
                };
            }
            if matches!(
                row.status,
                TaskStatus::Failed | TaskStatus::Paused | TaskStatus::Cancelled
            ) {
                return Err("B站直播流未持续下载".into());
            }
            tokio::time::sleep(Duration::from_millis(80)).await;
        }
    })
    .await
    .map_err(|_| "公开直播未在限时内提供完整媒体片段")?
}

async fn check_audio_video(file: &Path, expect_hd: bool) -> Result<(), String> {
    let ffprobe = find_tool("ffprobe").ok_or("需要已有的 FFprobe")?;
    let mut command = crate::media_tools::create_hidden_tokio_command(ffprobe);
    command
        .kill_on_drop(true)
        .args([
            "-v",
            "error",
            "-protocol_whitelist",
            "file,pipe",
            "-show_entries",
            "stream=codec_type,codec_name,width,height:format=duration,size",
            "-of",
            "json",
            "-i",
        ])
        .arg(file);
    let result = tokio::time::timeout(Duration::from_secs(10), command.output())
        .await
        .map_err(|_| "录制样本分析超时")?
        .map_err(|_| "无法启动 FFprobe 读取录制样本")?;
    let parsed: Value =
        serde_json::from_slice(&result.stdout).map_err(|_| "录制输出不是可读的视频容器")?;
    let streams = parsed["streams"].as_array().ok_or("录制样本没有轨道")?;
    let video = streams
        .iter()
        .find(|stream| stream["codec_type"] == "video")
        .ok_or("录像缺少视频轨")?;
    let audio = streams
        .iter()
        .find(|stream| stream["codec_type"] == "audio")
        .ok_or("录像缺少音频轨")?;
    let seconds = parsed["format"]["duration"]
        .as_str()
        .and_then(|value| value.parse::<f64>().ok());
    if !result.status.success()
        || expect_hd && video["height"] != 720
        || !seconds.is_some_and(|number| (0.1..=40.0).contains(&number))
    {
        return Err("录像容器、画质或有限时长未通过校验".into());
    }
    eprintln!(
        "BILIBILI_HLS_MEDIA video={video} audio={audio} format={}",
        parsed["format"]
    );
    Ok(())
}
