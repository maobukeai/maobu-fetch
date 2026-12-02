//! 平台标识规范化、URL/任务平台识别与按需自检样例链接。
use crate::models::DownloadTask;

const KNOWN_PLATFORMS: &[&str] = &[
    "baidupan", "bilibili", "douyin", "kuaishou", "lanzou", "pan123", "pikpak", "quark",
    "telegram", "tiktok", "twitter", "weibo", "xiaohongshu", "xigua", "youtube",
];

pub(crate) fn canonical_platform_key(raw: &str) -> Option<&'static str> {
    let key = raw.trim().to_ascii_lowercase();
    match key.as_str() {
        "baidupan" | "baidu" | "baidu-pan" => Some("baidupan"),
        "bilibili" | "bili" => Some("bilibili"),
        "douyin" => Some("douyin"),
        "kuaishou" => Some("kuaishou"),
        "lanzou" => Some("lanzou"),
        "pan123" | "123pan" => Some("pan123"),
        "pikpak" => Some("pikpak"),
        "quark" => Some("quark"),
        "telegram" | "tg" => Some("telegram"),
        "tiktok" => Some("tiktok"),
        "twitter" | "x" => Some("twitter"),
        "weibo" => Some("weibo"),
        "xiaohongshu" | "rednote" | "xhs" => Some("xiaohongshu"),
        "xigua" => Some("xigua"),
        "youtube" | "yt" => Some("youtube"),
        _ => None,
    }
}

fn host_matches(host: &str, suffix: &str) -> bool {
    host == suffix || host.ends_with(&format!(".{suffix}"))
}

fn is_lanzou_host(host: &str) -> bool {
    let labels: Vec<&str> = host.split('.').collect();
    if labels.len() < 2 || !labels.last().is_some_and(|tld| *tld == "com") {
        return false;
    }
    let Some(base) = labels.get(labels.len().saturating_sub(2)) else {
        return false;
    };
    if let Some(rest) = base.strip_prefix("lanzou") {
        return rest.is_empty() || (rest.len() == 1 && rest.bytes().all(|b| b.is_ascii_lowercase()));
    }
    if let Some(rest) = base.strip_prefix("lanzo") {
        return rest.is_empty() || (rest.len() == 1 && rest.bytes().all(|b| b.is_ascii_lowercase()));
    }
    false
}

pub(crate) fn detect_platform_key(url: &str) -> Option<&'static str> {
    let trimmed = url.trim();
    if trimmed.is_empty() {
        return None;
    }
    let lower = trimmed.to_ascii_lowercase();
    if lower.starts_with("tg://resolve?") || lower.starts_with("tg://privatepost?") {
        return Some("telegram");
    }
    let parsed = url::Url::parse(trimmed).ok()?;
    if !matches!(parsed.scheme(), "http" | "https") {
        return None;
    }
    let host = parsed.host_str()?.trim_end_matches('.').to_ascii_lowercase();
    if ["bilibili.com", "b23.tv", "bili2233.cn", "bilivideo.com", "bilivideo.cn"]
        .iter().any(|s| host_matches(&host, s)) { return Some("bilibili"); }
    if ["douyin.com", "iesdouyin.com", "douyinliving.com", "amemv.com", "douyinvod.com", "douyinpic.com"]
        .iter().any(|s| host_matches(&host, s)) { return Some("douyin"); }
    if ["twitter.com", "x.com", "t.co", "twimg.com"]
        .iter().any(|s| host_matches(&host, s)) { return Some("twitter"); }
    if ["youtube.com", "youtu.be", "googlevideo.com"]
        .iter().any(|s| host_matches(&host, s)) { return Some("youtube"); }
    if ["t.me", "telegram.me", "telegram.dog"]
        .iter().any(|s| host_matches(&host, s)) { return Some("telegram"); }
    if ["tiktok.com", "tiktokcdn.com"]
        .iter().any(|s| host_matches(&host, s)) { return Some("tiktok"); }
    if ["weibo.com", "weibo.cn", "t.cn", "weibocdn.com"]
        .iter().any(|s| host_matches(&host, s)) { return Some("weibo"); }
    if ["xiaohongshu.com", "rednote.com", "redbook.com", "xhslink.com", "xhslink.cn", "xhscdn.com"]
        .iter().any(|s| host_matches(&host, s)) { return Some("xiaohongshu"); }
    if ["kuaishou.com", "gifshow.com", "kwai.com", "chenzhongtech.com", "kwimgs.com"]
        .iter().any(|s| host_matches(&host, s)) { return Some("kuaishou"); }
    if host_matches(&host, "ixigua.com") { return Some("xigua"); }
    if ["pan.quark.cn", "drive.quark.cn", "quark.cn"]
        .iter().any(|s| host_matches(&host, s)) { return Some("quark"); }
    if ["pan.baidu.com", "yun.baidu.com", "baidupcs.com"]
        .iter().any(|s| host_matches(&host, s)) { return Some("baidupan"); }
    if is_lanzou_host(&host) { return Some("lanzou"); }
    if ["123pan.com", "123pan.cn", "123684.com", "123685.com", "123865.com", "123912.com", "123952.com"]
        .iter().any(|s| host_matches(&host, s)) { return Some("pan123"); }
    if ["mypikpak.com", "mypikpak.net", "pikpak.me"]
        .iter().any(|s| host_matches(&host, s)) { return Some("pikpak"); }
    None
}

pub(super) fn detect_platform_from_extractor(extractor: &str) -> Option<&'static str> {
    let lower = extractor.trim().to_ascii_lowercase();
    for key in KNOWN_PLATFORMS {
        if lower.contains(key) {
            return Some(*key);
        }
    }
    if lower.contains("fxembed") || lower.contains("twitter") || lower.contains("x-post") {
        return Some("twitter");
    }
    if lower.contains("bili") { return Some("bilibili"); }
    if lower.contains("rednote") || lower.contains("xhs") { return Some("xiaohongshu"); }
    None
}

pub(crate) fn detect_platform_key_for_task(task: &DownloadTask) -> Option<&'static str> {
    if let Some(cloud) = &task.cloud_refresh {
        if let Some(key) = canonical_platform_key(&cloud.platform) {
            return Some(key);
        }
    }
    if let Some(media) = &task.media {
        if let Some(url) = media.url.as_deref().and_then(detect_platform_key) {
            return Some(url);
        }
        if let Some(ext) = media.extractor.as_deref().and_then(detect_platform_from_extractor) {
            return Some(ext);
        }
    }
    if task.source == "telegram-authorized" || task.source.starts_with("telegram") {
        return Some("telegram");
    }
    detect_platform_key(&task.url)
        .or_else(|| task.final_url.as_deref().and_then(detect_platform_key))
}

pub(super) fn sample_probe_url(platform: &str) -> &'static str {
    match platform {
        "baidupan" => "https://pan.baidu.com/s/1sample",
        "bilibili" => "https://www.bilibili.com/video/BV1Sp4y1n7hn",
        "douyin" => "https://www.douyin.com/video/7504198396488551730",
        "kuaishou" => "https://www.kuaishou.com/short-video/sample",
        "lanzou" => "https://www.lanzouy.com/sample",
        "pan123" => "https://www.123pan.com/s/sample",
        "pikpak" => "https://mypikpak.com/s/sample",
        "quark" => "https://pan.quark.cn/s/sample",
        "telegram" => "https://t.me/xianni2/550",
        "tiktok" => "https://www.tiktok.com/@sample/video/1",
        "twitter" => "https://x.com/sample/status/1349794411333394432",
        "weibo" => "https://weibo.com/1/sample",
        "xiaohongshu" => "https://www.xiaohongshu.com/explore/sample",
        "xigua" => "https://www.ixigua.com/1",
        "youtube" => "https://www.youtube.com/watch?v=jNQXAC9IVRw",
        _ => "",
    }
}
