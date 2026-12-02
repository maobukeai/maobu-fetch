use super::*;
use crate::models::MediaType;
use url::Url;

pub(super) async fn verify(
    app: &AppHandle,
    harness: &Harness,
    proxy: &str,
    cancel: &CancellationToken,
) -> Result<(), String> {
    let path =
        std::env::var_os("MAOBU_TEST_PUBLIC_REDNOTE_SAMPLE_FILE").ok_or("缺少公开分享样本文件")?;
    let raw = tokio::fs::read_to_string(path)
        .await
        .map_err(|_| "无法读取公开分享样本")?;
    let sample = Url::parse(raw.trim()).map_err(|_| "样本必须是单个公开分享链接")?;
    if sample.scheme() != "https"
        || !media_platforms::rednote_host(&sample)
        || !sample.username().is_empty()
        || sample.password().is_some()
        || sample.port().is_some()
    {
        return Err("样本必须是 RedNote 官方页面".into());
    }
    let expected_hash = std::env::var("MAOBU_TEST_PUBLIC_REDNOTE_SAMPLE_SHA256")
        .ok()
        .filter(|hash| hash.len() == 64 && hash.bytes().all(|byte| byte.is_ascii_hexdigit()))
        .ok_or("缺少首张图的预期 SHA-256")?;
    let mut task = sample_task(harness, sample.as_str(), "rednote-first.webp", proxy);
    let settings = harness.manager.settings().await;
    let probe = media::probe_for_task(app, &settings, &task, cancel, &harness.manager)
        .await
        .map_err(|reason| format!("RedNote 官方公开分享解析失败，{}", without_urls(&reason)))?;
    if probe.extractor.as_deref() != Some("Xiaohongshu") || probe.media_type != MediaType::Gallery {
        return Err("未得到对应原帖的完整图集".into());
    }
    let images: Vec<_> = probe
        .formats
        .iter()
        .filter_map(|format| format.image_url.as_deref())
        .collect();
    if images.len() != 18 {
        return Err(format!("本次公开样本预期18张，实际{}张", images.len()));
    }
    eprintln!("REDNOTE_GALLERY_PROBE images={}", images.len());
    let first = images[0];
    let media = media_platforms::xhs_media_address(first).ok_or("首张图片地址无效")?;
    task.url = media.to_owned();
    task.headers.insert(
        "Referer".into(),
        media_platforms::xhs_media_referer(media).into(),
    );
    let (bytes, digest) = verify_transfer(harness, task, cancel, Some(170_398), |bytes| {
        bytes.starts_with(b"RIFF") && bytes.get(8..12) == Some(b"WEBP")
    })
    .await
    .map_err(|reason| format!("无法保存或校验 RedNote 图集原图，{}", without_urls(&reason)))?;
    if !digest.eq_ignore_ascii_case(&expected_hash) {
        return Err("原图 SHA-256 与在官方页面下载的样本不一致".into());
    }
    eprintln!(
        "REDNOTE_GALLERY images={} first_bytes={bytes} first_sha256={digest}",
        images.len()
    );
    Ok(())
}

fn without_urls(reason: &str) -> String {
    let urls = regex::Regex::new(r#"(?i)https?://[^\s"'<>]+"#).expect("static URL expression");
    crate::manager::redact_sensitive(&urls.replace_all(reason, "[媒体地址]"))
}
