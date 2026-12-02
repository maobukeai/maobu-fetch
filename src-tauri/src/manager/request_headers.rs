use super::*;

/// 提取器把页面解析为 CDN 直链时，页面认证信息不能跟着跨站点发送。
pub(super) fn for_direct_url(
    headers: &HashMap<String, String>,
    source: &str,
    target: &str,
) -> HashMap<String, String> {
    retarget(headers, source, target)
        .into_iter()
        .filter_map(|(name, value)| {
            if name.eq_ignore_ascii_case("cookie") {
                let value = crate::media_cookies::header_for_url(&value, source, target);
                (!value.is_empty()).then_some((name, value))
            } else {
                Some((name, value))
            }
        })
        .collect()
}

/// 保留jar的域/路径信息；只有真正发送请求时才构造Cookie头。
pub(super) fn retarget(
    headers: &HashMap<String, String>,
    source: &str,
    target: &str,
) -> HashMap<String, String> {
    let same_origin = url::Url::parse(source)
        .ok()
        .zip(url::Url::parse(target).ok())
        .is_some_and(|(source, target)| source.origin() == target.origin());
    headers
        .iter()
        .filter(|(name, value)| {
            same_origin
                || !sensitive_name(name)
                || (name.eq_ignore_ascii_case("cookie")
                    && crate::media_cookies::is_netscape_format(value))
        })
        .map(|(name, value)| (name.clone(), value.clone()))
        .collect()
}

pub(super) fn sensitive_name(name: &str) -> bool {
    let lower = name.to_ascii_lowercase();
    matches!(lower.as_str(), "authorization" | "proxy-authorization" | "x-pin" | "x-luma-signature")
        || ["cookie", "token", "secret", "credential", "session", "csrf", "api-key", "apikey"]
            .iter().any(|part| lower.contains(part))
}

/// Apply explicitly supplied headers to the new URL; old credentials use the existing scope rules.
pub(super) fn merge_refresh_updates(
    headers: &mut HashMap<String, String>,
    updates: HashMap<String, String>,
    target: &Url,
) -> Result<(), String> {
    const MAX_VALUE_BYTES: usize = 16 * 1024;
    if updates.len() > 4 {
        return Err("刷新链接最多可更新四个请求头".into());
    }
    let mut validated = HashMap::new();
    for (key, value) in updates {
        let name = match key.to_ascii_lowercase().as_str() {
            "referer" => "Referer",
            "user-agent" => "User-Agent",
            "cookie" => "Cookie",
            "authorization" => "Authorization",
            _ => return Err("刷新链接只允许更新 Referer、User-Agent、Cookie 和 Authorization".into()),
        };
        if matches!(name, "Cookie" | "Authorization") && target.scheme() != "https" {
            return Err("请使用 HTTPS 下载链接来更新 Cookie 或 Authorization".into());
        }
        let trimmed = value.trim_matches([' ', '\t']);
        if trimmed.is_empty() || value.len() > MAX_VALUE_BYTES
            || value.bytes().any(|byte| byte.is_ascii_control())
            || reqwest::header::HeaderValue::from_str(trimmed).is_err()
            || validated.contains_key(name)
        {
            return Err(format!("{name} 请求头无效，请输入一行有效内容"));
        }
        validated.insert(name.to_owned(), trimmed.to_owned());
    }
    headers.retain(|key, _| !validated.keys().any(|name| key.eq_ignore_ascii_case(name)));
    headers.extend(validated);
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn refresh_updates_apply_only_valid_explicit_fields() {
        let source = "https://old.example/file";
        let target = Url::parse("https://new.example/file").unwrap();
        let mut headers = retarget(
            &HashMap::from([("Cookie".into(), "old=private".into()), ("Accept".into(), "*/*".into())]),
            source, target.as_str(),
        );
        assert!(!headers.contains_key("Cookie"));
        headers.insert("cookie".into(), "legacy=private".into());
        merge_refresh_updates(&mut headers, HashMap::from([("cookie".into(), "new=private".into())]), &target).unwrap();
        assert_eq!(headers.get("Cookie").unwrap(), "new=private");
        assert!(!headers.contains_key("cookie"));
        assert_eq!(headers.get("Accept").unwrap(), "*/*");
        let original = headers.clone();
        for invalid in [
            HashMap::from([("Cookie".into(), "sid=x\r\nInjected: y".into())]),
            HashMap::from([("Range".into(), "bytes=0-1".into())]),
            HashMap::from([("Cookie".into(), "a=b".into()), ("cookie".into(), "b=a".into())]),
        ] {
            assert!(merge_refresh_updates(&mut headers, invalid, &target).is_err());
            assert_eq!(headers, original);
        }
        let cleartext = Url::parse("http://new.example/file").unwrap();
        assert!(merge_refresh_updates(&mut headers, HashMap::from([("Authorization".into(), "value".into())]), &cleartext).is_err());
    }
    #[test]
    fn native_cdn_requests_keep_referer_but_not_page_credentials() {
        let headers = HashMap::from([
            ("Cookie".into(), "session=synthetic-session".into()),
            ("aUtHoRiZaTiOn".into(), "synthetic-bearer".into()),
            ("X-API-Key".into(), "synthetic-key".into()),
            ("Referer".into(), "https://page.example/video/1".into()),
            ("User-Agent".into(), "Synthetic".into()),
        ]);
        assert_eq!(
            for_direct_url(
                &headers,
                "https://page.example/video/1",
                "https://page.example/data"
            ),
            headers
        );
        let malformed = HashMap::from([("Cookie".into(), "synthetic-session".into())]);
        assert!(for_direct_url(
            &malformed,
            "https://page.example/video/1",
            "https://page.example/data"
        )
        .is_empty());
        for target in [
            "https://cdn.example/video",
            "http://page.example/video",
            "https://page.example:8443/video",
        ] {
            let scoped = for_direct_url(&headers, "https://page.example/video/1", target);
            assert_eq!(scoped.len(), 2);
            assert!(scoped.contains_key("Referer"));
            assert!(scoped.contains_key("User-Agent"));
        }
    }

    #[test]
    fn cookie_jar_remains_scoped_in_storage_and_is_formatted_only_for_its_target() {
        let jar="# Netscape HTTP Cookie File\ncdn.example\tFALSE\t/private\tTRUE\t0\tsid\tsynthetic-cdn\nother.example\tFALSE\t/\tTRUE\t0\tsid\tsynthetic-other";
        let headers = HashMap::from([("Cookie".into(), jar.into())]);
        let stored = retarget(
            &headers,
            "https://page.example/video",
            "https://cdn.example/private/file",
        );
        assert_eq!(stored.get("Cookie").unwrap(), jar);
        let sent = for_direct_url(
            &stored,
            "https://cdn.example/private/file",
            "https://cdn.example/private/file",
        );
        assert_eq!(sent.get("Cookie").unwrap(), "sid=synthetic-cdn");
        assert!(for_direct_url(
            &stored,
            "https://cdn.example/private/file",
            "https://cdn.example/public"
        )
        .is_empty());
        assert!(for_direct_url(
            &stored,
            "https://cdn.example/private/file",
            "http://cdn.example/private/file"
        )
        .is_empty());
    }
}
