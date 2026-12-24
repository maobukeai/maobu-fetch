//! Desktop media sites first use their public endpoints. Cookie scopes never follow share aliases.
use crate::media_platforms::{detect_platform, MediaPlatform};
use crate::models::AppSettings;
use crate::store::Store;
use std::sync::Arc;
use url::Url;

fn roots(platform: MediaPlatform) -> &'static [&'static str] {
    use MediaPlatform::*;
    match platform {
        Douyin => &["douyin.com", "iesdouyin.com"],
        TikTok => &["tiktok.com"],
        Twitter => &["x.com", "twitter.com"],
        YouTube => &["youtube.com"],
        Bilibili => &["bilibili.com"],
        Weibo => &["weibo.com", "weibo.cn"],
        Xiaohongshu => &["xiaohongshu.com", "rednote.com", "redbook.com"],
        Kuaishou => &["kuaishou.com", "gifshow.com", "kwai.com"],
        Xigua => &["ixigua.com"],
        _ => &[],
    }
}

pub(crate) fn applies(source: &str) -> bool {
    !cfg!(target_os = "android") && !roots(detect_platform(source)).is_empty()
}

pub(crate) fn transfer(task: &crate::models::DownloadTask) -> bool {
    applies(&task.url) || task.media.is_some() && task.final_url.as_deref().is_some_and(applies)
}

pub(crate) fn public_cdn(source: &str) -> bool {
    if Url::parse(source).is_ok_and(|url| {
        crate::media_platforms::xigua_public::cdn(&url) || crate::media_platforms::weibo_public::cdn(&url)
    }) {
        return true;
    }
    Url::parse(source)
        .ok()
        .and_then(|u| u.host_str().map(str::to_owned))
        .is_some_and(|host| {
            [
                "twimg.com",
                "douyinvod.com",
                "idouyinvod.com",
                "douyincdn.com",
                "douyinpic.com",
                "byteimg.com",
                "bytecdn.cn",
                "bytecdn.com",
                "byteplusvod.com",
                "ibytedtos.com",
                "zjcdn.com",
                "snssdk.com",
                "amemv.com",
                "pstatp.com",
                "bilivideo.com",
                "bilivideo.cn",
                "hdslb.com",
                "googlevideo.com",
                "ytimg.com",
                "sinaimg.cn",
                "xhscdn.com",
                "rednotecdn.com",
                "tiktokcdn.com",
                "tiktokcdn-us.com",
                "kwaicdn.com",
                "yximgs.com",
                "kwimgs.com",
                "kuaicdn.com",
            ]
            .iter()
            .any(|root| owns(&host, root))
        })
}

fn owns(host: &str, root: &str) -> bool {
    host == root
        || host
            .strip_suffix(root)
            .is_some_and(|prefix| prefix.ends_with('.'))
}

pub(crate) fn permission(error: &str) -> bool {
    !is_drm(error)
        && (error.contains("DOUYIN_ACCESS:")
            || error.contains("MEDIA_ACCESS_REQUIRED:")
            || error.starts_with("服务器返回 HTTP 401")
            || error.starts_with("服务器返回 HTTP 403"))
}

pub(super) fn tool_error(platform: MediaPlatform, safe: &str) -> String {
    use crate::manager::diagnose::{
        classify_platform_error, platform_error_to_chinese_with_evidence, MediaPlatformError,
    };
    let kind = classify_platform_error(platform, safe);
    let message = platform_error_to_chinese_with_evidence(kind, platform, safe);
    if kind == MediaPlatformError::DrmProtected {
        return format!("MEDIA_DRM_PROTECTED: {message}");
    }
    let lower = safe.to_ascii_lowercase();
    if platform == MediaPlatform::Twitter {
        if lower.contains("twitter space ended and replay is disabled") {
            return "这场 X Spaces 已结束，主持人未开放回放".into();
        }
        if lower.contains("twitter space not started yet") {
            return "这场 X Spaces 还未开始".into();
        }
    }
    // A generic diagnostic may mention cookies in troubleshooting instructions after a network failure.
    let access = [
        "http error 401",
        "http error 403",
        "http error 412",
        "401 unauthorized",
        "403 forbidden",
        "fresh cookies",
        "cookies are needed",
        "cookies (not necessarily logged in)",
        "cookies required",
        "requires cookies",
        "cookie is required",
        "authentication required",
        "login required",
        "login is required",
        "requires login",
        "please log in",
        "must log in",
        "log in to",
        "sign in to",
        "age-restricted",
        "age restricted",
        "premium only",
        "members-only",
        "private video",
        "private account",
        "需要登录",
        "请先登录",
        "仅对会员",
    ]
    .iter()
    .any(|p| lower.contains(p));
    if kind == MediaPlatformError::LoginExpired && access {
        format!("MEDIA_ACCESS_REQUIRED: {message}")
    } else {
        message
    }
}

async fn guest_then_account<T, F, A>(
    public: impl std::future::Future<Output = Result<T, String>>,
    account: F,
) -> Result<T, String>
where
    F: FnOnce() -> A,
    A: std::future::Future<Output = Option<Result<T, String>>>,
{
    let result = public.await;
    if result.as_ref().is_err_and(|e| permission(e)) {
        if let Some(retried) = account().await {
            return retried;
        }
    }
    result
}

pub(crate) fn is_drm(error: &str) -> bool {
    error.to_ascii_lowercase().contains("drm") || error.contains("数字版权保护")
}

pub(crate) fn guest_settings(settings: &AppSettings) -> AppSettings {
    let mut guest = settings.clone();
    guest.youtube_po_token.clear();
    guest
}

pub(crate) fn youtube_token(settings: &AppSettings, source: &str) -> bool {
    detect_platform(source) == MediaPlatform::YouTube
        && !settings.youtube_po_token.trim().is_empty()
}

fn cookie_jar(
    value: &str,
    domain: &str,
    platform: MediaPlatform,
    from_store: bool,
) -> Option<String> {
    let allowed = if platform == MediaPlatform::Xiaohongshu {
        if owns(domain.trim_start_matches('.'), "rednote.com") {
            &["rednote.com"][..]
        } else {
            &["xiaohongshu.com"][..]
        }
    } else {
        roots(platform)
    };
    if crate::media_cookies::is_netscape_format(value) {
        let mut jar = String::from("# Netscape HTTP Cookie File\n");
        let mut has_rows = false;
        for line in value.lines() {
            let row = line.strip_prefix("#HttpOnly_").unwrap_or(line);
            let fields: Vec<_> = row.split('\t').collect();
            if fields.len() != 7 || row.starts_with('#') {
                continue;
            }
            let host = fields[0].trim_start_matches('.').to_ascii_lowercase();
            if allowed.iter().any(|root| owns(&host, root)) {
                jar.push_str(line);
                jar.push('\n');
                has_rows = true;
            }
        }
        return has_rows.then_some(jar);
    }
    let host = domain.trim_start_matches('.').to_ascii_lowercase();
    if !allowed.iter().any(|root| owns(&host, root)) || value.chars().any(char::is_control) {
        return None;
    }
    let pairs = crate::media_cookies::parse_cookie_header(value);
    if pairs.is_empty() {
        return None;
    }
    // A site-wide stored credential may authorize its own subdomains. A pasted header is host-only.
    let domain = if from_store && allowed.contains(&host.as_str()) {
        format!(".{host}")
    } else {
        host
    };
    Some(crate::media_cookies::build_netscape_content(
        &pairs, &domain, true,
    ))
}

pub(crate) type Credentials = (Option<String>, Option<String>, Option<String>);

pub(crate) async fn credentials(
    source: &str,
    explicit: Credentials,
    store: &Arc<Store>,
) -> Credentials {
    let (cookie, referer, ua) = explicit;
    if public_cdn(source) {
        return (None, None, None);
    }
    let Some(url) = Url::parse(source).ok().filter(|u| {
        u.scheme() == "https"
            && u.username().is_empty()
            && u.password().is_none()
            && u.port().is_none()
    }) else {
        return (None, None, None);
    };
    let Some(host) = url.host_str() else {
        return (None, None, None);
    };
    let platform = detect_platform(source);
    let safe_referer = |value: Option<String>| {
        value.and_then(|s| {
            let u = Url::parse(&s).ok()?;
            if u.scheme() != "https"
                || u.port().is_some()
                || !u.username().is_empty()
                || u.password().is_some()
                || !roots(platform)
                    .iter()
                    .any(|r| u.host_str().is_some_and(|h| owns(h, r)))
            {
                return None;
            }
            Some(format!("{}/", u.origin().ascii_serialization()))
        })
    };
    if let Some(jar) = cookie
        .as_deref()
        .and_then(|v| cookie_jar(v, host, platform, false))
    {
        return (Some(jar), safe_referer(referer), ua);
    }
    let stored = store
        .media_credential_get_matching(host)
        .await
        .ok()
        .flatten();
    if let Some(stored) = stored {
        if let Some(jar) = cookie_jar(&stored.cookie, &stored.domain, platform, true) {
            return (
                Some(jar),
                safe_referer(referer.or(stored.referer)),
                ua.or(stored.user_agent),
            );
        }
    }
    if platform == MediaPlatform::Kuaishou
        && (matches!(host, "v.kuaishou.com" | "m.gifshow.com" | "v.m.chenzhongtech.com" | "chenzhongtech.com")
            || crate::media_platforms::kuaishou_public::share_alias(host))
    {
        if let Ok(Some(stored)) = store.media_credential_get_matching("www.kuaishou.com").await {
            if let Some(jar) = cookie_jar(&stored.cookie, &stored.domain, platform, true) {
                return (
                    Some(jar),
                    safe_referer(referer.or(stored.referer)),
                    ua.or(stored.user_agent),
                );
            }
        }
    }
    (None, safe_referer(referer), ua)
}

pub async fn probe_with_store(
    app: &tauri::AppHandle,
    settings: &AppSettings,
    url: &str,
    explicit: Credentials,
    include_collection: bool,
    store: &Arc<Store>,
) -> Result<crate::models::MediaProbeResult, String> {
    let extracted = crate::media_platforms::extract_url_from_share_text(url);
    let url = extracted.as_deref().unwrap_or(url);
    let lookup = |s, c: Credentials| async move {
        super::probe_runtime::probe_with_options(
            app,
            s,
            url,
            c.0.as_deref(),
            c.1.as_deref(),
            c.2.as_deref(),
            include_collection,
            store.data_dir(),
        )
        .await
    };
    if !applies(url) {
        let (c, r, u) = explicit;
        return lookup(
            settings,
            crate::resolve_media_credentials(url, c, r, u, store).await,
        )
        .await;
    }
    let guest = guest_settings(settings);
    guest_then_account(lookup(&guest, (None, None, None)), || async {
        let auth = credentials(url, explicit, store).await;
        if auth.0.is_none() && !youtube_token(settings, url) {
            return None;
        }
        Some(lookup(settings, auth).await)
    })
    .await
}

#[cfg(test)]
mod tests;
