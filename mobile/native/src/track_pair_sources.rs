//! Each mirror is a complete rendition with its own credentials, ranges and journal.
use super::{cache, download_source, HlsOptions, PAUSED};
use serde::{Deserialize, Serialize};
use std::{
    collections::{HashMap, HashSet},
    path::{Path, PathBuf},
    sync::atomic::Ordering,
};
use tokio_util::sync::CancellationToken;

#[derive(Serialize, Deserialize)]
pub(super) struct Endpoint {
    pub url: String,
    #[serde(default)]
    pub headers: HashMap<String, String>,
}

impl Endpoint {
    fn validate(&self) -> Result<url::Url, String> {
        let url = url::Url::parse(&self.url).map_err(|_| "音视频来源地址无效")?;
        if !matches!(url.scheme(), "https" | "http")
            || url.host().is_none()
            || !url.username().is_empty()
            || url.password().is_some()
            || self.url.len() > 16_384
            || self.headers.len() > 10
        {
            return Err("音视频来源地址或请求信息不受支持".into());
        }
        for (name, value) in &self.headers {
            if !matches!(
                name.to_ascii_lowercase().as_str(),
                "cookie"
                    | "authorization"
                    | "referer"
                    | "user-agent"
                    | "accept"
                    | "accept-language"
            ) || value.len() > 16_384
                || reqwest::header::HeaderValue::from_str(value).is_err()
            {
                return Err("音视频来源请求头无效".into());
            }
        }
        Ok(url)
    }
}

#[derive(Serialize, Deserialize)]
pub(super) struct Source {
    #[serde(flatten)]
    primary: Endpoint,
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    alternates: Vec<Endpoint>,
}

#[derive(Serialize, Deserialize)]
pub(super) struct Pair {
    pub video: Source,
    pub audio: Source,
}

impl Pair {
    pub fn validate(&self) -> Result<(), String> {
        let mut seen = HashSet::new();
        for source in [&self.video, &self.audio] {
            if source.alternates.len() > 3 {
                return Err("音视频备用线路过多，请重新解析作品".into());
            }
            let primary = source.primary.validate()?;
            if !seen.insert(primary.clone()) {
                return Err("音视频轨道地址重复，请重新选择格式".into());
            }
            for mirror in &source.alternates {
                let url = mirror.validate()?;
                if primary.scheme() == "https" && url.scheme() != "https" {
                    return Err("音视频备用线路必须使用 HTTPS".into());
                }
                if !seen.insert(url) {
                    return Err("音视频轨道地址重复，请重新选择格式".into());
                }
            }
        }
        Ok(())
    }
}

type Candidate = (Endpoint, PathBuf);

impl Source {
    pub fn candidates(self, root: &Path, track: &str) -> Vec<Candidate> {
        std::iter::once(self.primary)
            .chain(self.alternates)
            .enumerate()
            .map(|(index, endpoint)| {
                // The primary keeps its historical path for pre-existing sealed tasks.
                let stem = if index == 0 {
                    format!("track-pair-{track}")
                } else {
                    format!("track-pair-{track}-mirror-{index}")
                };
                (endpoint, root.join(format!("{stem}.lumaget")))
            })
            .collect()
    }
}

pub(super) async fn verified(
    candidates: &[Candidate],
    cancel: &CancellationToken,
) -> Result<Option<PathBuf>, String> {
    for (source, path) in candidates {
        if cache::complete(path, &source.url, cancel).await? {
            return Ok(Some(path.clone()));
        }
    }
    Ok(None)
}

// The shared HLS transport also reports disk, journal, integrity and cancellation errors.
// Only remote transport failures may advance to a separate, independently verified copy.
fn can_switch(reason: &str) -> bool {
    if [
        "读取 M3U8 数据失败：",
        "M3U8 请求失败：",
        "M3U8 请求响应超时",
        "M3U8 媒体数据长时间无响应",
        "读取音视频失败：",
        "读取音视频超时",
        "音视频轨道长度不完整",
        "M3U8 校验失败：响应长度不完整",
    ]
    .iter()
    .any(|prefix| reason.starts_with(prefix))
    {
        return true;
    }
    let http = reason
        .strip_prefix("获取 M3U8 数据失败：HTTP ")
        .or_else(|| {
            reason
                .strip_prefix("M3U8 校验失败：服务器未正确响应 Range（HTTP ")
                .and_then(|status| status.strip_suffix("），不能拼接"))
        });
    matches!(
        http.and_then(|code| code.parse::<u16>().ok()),
        Some(404 | 408 | 410 | 429 | 500..=599)
    )
}

pub(super) async fn download(
    options: &HlsOptions,
    mut candidates: Vec<Candidate>,
    cached_path: Option<&Path>,
) -> Result<PathBuf, String> {
    // Revalidate the already finished track against its own origin before trying other mirrors.
    if let Some(index) = candidates
        .iter()
        .position(|(_, path)| Some(path.as_path()) == cached_path)
    {
        candidates[..=index].rotate_right(1);
    }
    let progress = &options.http.progress;
    let baseline = progress.saved_bytes.load(Ordering::Relaxed);
    let count = candidates.len();
    let mut remaining = candidates.into_iter().peekable();
    while let Some((source, path)) = remaining.next() {
        if options.http.cancel.is_cancelled() {
            return Err(PAUSED.into());
        }
        match download_source(options, source, &path, count > 1).await {
            Ok(()) => return Ok(path),
            Err(_) if options.http.cancel.is_cancelled() => return Err(PAUSED.into()),
            Err(reason) if !can_switch(&reason) => return Err(reason),
            Err(reason) if remaining.peek().is_none() => {
                if count > 1 {
                    return Err(format!("当前画质的 {count} 条下载线路均未能传完，请检查网络后重试。也可以重新分享作品以获取新线路。"));
                }
                return Err(reason);
            }
            Err(_) => {
                // All workers have joined. Exclude this rendition's abandoned bytes from the
                // result size while retaining the actual network traffic for rate measurement.
                progress.saved_bytes.store(baseline, Ordering::Relaxed);
            }
        }
    }
    Err("当前轨道没有可用线路，请重新解析作品".into())
}
