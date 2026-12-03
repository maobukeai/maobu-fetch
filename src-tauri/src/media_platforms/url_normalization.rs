const TWITTER_MIRROR_DOMAINS: &[&str] = &[
    "fxtwitter.com",
    "vxtwitter.com",
    "fixupx.com",
    "fixvx.com",
    "twittpr.com",
];

/// 判断 host 是否为 Twitter/X 第三方预览镜像域名（排除 `api.*` 后端接口域）。
pub(crate) fn is_twitter_mirror_host(host: &str) -> bool {
    let lower = host.to_ascii_lowercase();
    if lower.starts_with("api.") {
        return false;
    }
    TWITTER_MIRROR_DOMAINS.iter().any(|domain| {
        lower == *domain
            || lower
                .strip_suffix(domain)
                .and_then(|prefix| prefix.strip_suffix('.'))
                .is_some_and(|sub| matches!(sub, "www" | "m" | "mobile" | "d" | "g" | "c" | "dl"))
    })
}

fn is_valid_twitter_user(user: &str) -> bool {
    (1..=30).contains(&user.len())
        && user
            .bytes()
            .all(|byte| byte.is_ascii_alphanumeric() || byte == b'_')
}

fn is_valid_twitter_status_id(id: &str) -> bool {
    (1..=20).contains(&id.len())
        && !id.starts_with('0')
        && id.bytes().all(|byte| byte.is_ascii_digit())
}

/// 将 Twitter/X 第三方预览镜像链接归一化为标准 `https://x.com/<user>/status/<id>`。
pub fn normalize_twitter_mirror_url(input: &str) -> String {
    let Ok(url) = url::Url::parse(input.trim()) else {
        return input.into();
    };
    let Some(host) = url.host_str() else {
        return input.into();
    };
    if !matches!(url.scheme(), "https" | "http")
        || !is_twitter_mirror_host(host)
        || !url.username().is_empty()
        || url.password().is_some()
        || url.port().is_some()
    {
        return input.into();
    }
    let parts: Vec<&str> = url
        .path()
        .trim_matches('/')
        .split('/')
        .filter(|part| !part.is_empty())
        .collect();
    let extracted = match parts.as_slice() {
        ["i", "web", "status" | "statuses", id] if is_valid_twitter_status_id(id) => {
            Some(("i", *id))
        }
        [user, "status" | "statuses", id]
            if is_valid_twitter_user(user) && is_valid_twitter_status_id(id) =>
        {
            Some((*user, *id))
        }
        [user, "status" | "statuses", id, "photo" | "video", idx]
            if is_valid_twitter_user(user)
                && is_valid_twitter_status_id(id)
                && !idx.is_empty()
                && idx.bytes().all(|byte| byte.is_ascii_digit()) =>
        {
            Some((*user, *id))
        }
        [user, "status" | "statuses", id, lang]
            if is_valid_twitter_user(user)
                && is_valid_twitter_status_id(id)
                && lang.len() == 2
                && lang.bytes().all(|byte| byte.is_ascii_alphabetic()) =>
        {
            Some((*user, *id))
        }
        _ => None,
    };
    match extracted {
        Some((user, id)) => format!("https://x.com/{user}/status/{id}"),
        None => input.into(),
    }
}

/// Bilibili's verified localized and mobile video routes point to the same BV resource,
/// but older extractors treat localized/mobile pages as generic HTML players.
/// Preserve all business query and fragment data.
pub fn normalize_bilibili_video_url(input: &str) -> String {
    let Ok(mut url) = url::Url::parse(input) else {
        return input.into();
    };
    let Some(host) = url.host_str().map(str::to_ascii_lowercase) else {
        return input.into();
    };
    if url.scheme() != "https"
        || !matches!(
            host.as_str(),
            "www.bilibili.com" | "bilibili.com" | "m.bilibili.com"
        )
        || !url.username().is_empty()
        || url.password().is_some()
        || url.port().is_some()
    {
        return input.into();
    }
    let path = url.path();
    let (locale_prefix, rest) = if let Some(rest) = path.strip_prefix("/zh-Hans/video/") {
        (Some("/zh-Hans"), rest)
    } else if let Some(rest) = path.strip_prefix("/zh-Hant/video/") {
        (Some("/zh-Hant"), rest)
    } else if host == "m.bilibili.com" {
        let Some(rest) = path.strip_prefix("/video/") else {
            return input.into();
        };
        (None, rest)
    } else {
        return input.into();
    };
    let id = rest.strip_suffix('/').unwrap_or(rest);
    if id.len() != 12
        || !id.starts_with("BV")
        || !id.bytes().all(|byte| byte.is_ascii_alphanumeric())
    {
        return input.into();
    }
    let stripped_path = locale_prefix
        .map(|prefix| path.strip_prefix(prefix).unwrap_or(path).to_owned());
    if host == "m.bilibili.com" && url.set_host(Some("www.bilibili.com")).is_err() {
        return input.into();
    }
    if let Some(stripped) = stripped_path {
        url.set_path(&stripped);
    }
    url.to_string()
}

/// 统一执行平台 URL 归一化（B 站本地化/移动端路由、Twitter/X 第三方预览镜像）。
pub fn normalize_media_url(input: &str) -> String {
    let bilibili = normalize_bilibili_video_url(input);
    normalize_twitter_mirror_url(&bilibili)
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn verified_locale_route_keeps_bv_page_query_and_fragment() {
        assert_eq!(
            normalize_bilibili_video_url(
                "https://www.bilibili.com/zh-Hans/video/BV1VeHQ6tEaS/?p=2&session=synthetic#t=60"
            ),
            "https://www.bilibili.com/video/BV1VeHQ6tEaS/?p=2&session=synthetic#t=60"
        );
        assert_eq!(
            normalize_bilibili_video_url(
                "https://www.bilibili.com/zh-Hant/video/BV1VeHQ6tEaS/?p=3&vd_source=demo#t=12"
            ),
            "https://www.bilibili.com/video/BV1VeHQ6tEaS/?p=3&vd_source=demo#t=12"
        );
        assert_eq!(
            normalize_bilibili_video_url(
                "https://m.bilibili.com/video/BV1VeHQ6tEaS?p=2&session=synthetic#t=45"
            ),
            "https://www.bilibili.com/video/BV1VeHQ6tEaS?p=2&session=synthetic#t=45"
        );
        assert_eq!(
            normalize_bilibili_video_url(
                "https://m.bilibili.com/zh-Hant/video/BV1VeHQ6tEaS/?p=4#t=10"
            ),
            "https://www.bilibili.com/video/BV1VeHQ6tEaS/?p=4#t=10"
        );
        for input in [
            "https://evil.bilibili.com/zh-Hans/video/BV1VeHQ6tEaS/",
            "https://evil.bilibili.com/zh-Hant/video/BV1VeHQ6tEaS/",
            "https://www.bilibili.com/en/video/BV1VeHQ6tEaS/",
            "https://www.bilibili.com/zh-Hans/video/BVbad/",
            "https://www.bilibili.com/zh-Hant/video/BVbad/",
            "https://m.bilibili.com/video/BVbad/",
            "https://www.bilibili.com/zh-Hans/video/BV1VeHQ6tEaS/extra",
            "https://m.bilibili.com/video/BV1VeHQ6tEaS/extra",
            "https://www.bilibili.com/video/BV1VeHQ6tEaS/",
        ] {
            assert_eq!(normalize_bilibili_video_url(input), input);
        }
    }

    #[test]
    fn normalizes_twitter_preview_mirrors_to_x_com() {
        for input in [
            "https://fxtwitter.com/alice_01/status/1890123456789012345",
            "https://www.vxtwitter.com/alice_01/status/1890123456789012345/",
            "https://fixupx.com/alice_01/statuses/1890123456789012345?s=20",
            "https://fixvx.com/alice_01/status/1890123456789012345/photo/1",
            "https://twittpr.com/alice_01/status/1890123456789012345/en",
            "https://d.fxtwitter.com/alice_01/status/1890123456789012345",
        ] {
            assert_eq!(
                normalize_twitter_mirror_url(input),
                "https://x.com/alice_01/status/1890123456789012345",
                "failed for {input}"
            );
        }
        assert_eq!(
            normalize_twitter_mirror_url("https://fxtwitter.com/i/web/status/1890123456789012345"),
            "https://x.com/i/status/1890123456789012345"
        );
        for untouched in [
            "https://api.fxtwitter.com/status/1890123456789012345",
            "https://fxtwitter.com.evil.test/alice/status/1890123456789012345",
            "https://user@fxtwitter.com/alice/status/1890123456789012345",
            "https://fxtwitter.com:8443/alice/status/1890123456789012345",
            "https://fxtwitter.com/alice/status/012345",
            "https://fxtwitter.com/alice/status/notnumeric",
            "https://x.com/alice/status/1890123456789012345",
        ] {
            assert_eq!(normalize_twitter_mirror_url(untouched), untouched);
        }
    }
}
