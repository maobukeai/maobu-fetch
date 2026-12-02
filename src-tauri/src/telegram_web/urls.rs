use url::Url;

const WEB_HOST: &str = "web.telegram.org";

fn secure_host(url: &Url) -> bool {
    url.scheme() == "https"
        && url.host_str() == Some(WEB_HOST)
        && url.username().is_empty()
        && url.password().is_none()
        && url.port().is_none()
}

pub(super) fn navigation(url: &Url) -> bool {
    url.as_str() == "about:blank"
        || secure_host(url)
            && (matches!(url.path(), "/" | "/k" | "/k/" | "/a" | "/a/") || download(url))
}

pub(super) fn download(url: &Url) -> bool {
    if url.query().is_some() || url.fragment().is_some() {
        return false;
    }
    if url.scheme() == "blob" {
        return Url::parse(url.path()).is_ok_and(|origin| {
            secure_host(&origin)
                && origin.query().is_none()
                && origin.fragment().is_none()
                && origin.path().strip_prefix('/').is_some_and(|id| {
                    uuid::Uuid::parse_str(id).is_ok_and(|value| value.to_string() == id)
                })
        });
    }
    secure_host(url)
        && url.path().strip_prefix("/k/d/").is_some_and(|id| {
            id.len() <= 20
                && id
                    .strip_prefix('-')
                    .unwrap_or(id)
                    .bytes()
                    .all(|byte| byte.is_ascii_digit())
                && id.parse::<i64>().is_ok()
        })
}

pub(super) fn web_link(message: &Url) -> Result<Url, String> {
    let mut web =
        Url::parse("https://web.telegram.org/k/").map_err(|_| "无法打开 Telegram 官方网页")?;
    let encoded = url::form_urlencoded::Serializer::new(String::new())
        .append_pair("tgaddr", message.as_str())
        .finish();
    web.set_fragment(Some(&format!("?{encoded}")));
    Ok(web)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn only_official_transfer_origins_and_shapes_are_allowed() {
        for value in [
            "https://web.telegram.org/k/d/12345",
            "https://web.telegram.org/k/d/-9876543210123",
            "blob:https://web.telegram.org/00000000-0000-0000-0000-000000000000",
        ] {
            assert!(download(&Url::parse(value).unwrap()), "{value}");
        }
        for nav in [
            "https://web.telegram.org/",
            "https://web.telegram.org/k/",
            "https://web.telegram.org/a/",
        ] {
            assert!(navigation(&Url::parse(nav).unwrap()), "{nav}");
        }
        assert!(!navigation(&Url::parse("https://web.telegram.org/evil").unwrap()));
        for value in [
            "https://web.telegram.org.evil.invalid/k/d/12345",
            "https://web.telegram.org:444/k/d/12345",
            "https://fake@web.telegram.org/k/d/12345",
            "https://web.telegram.org/k/d/12345?file=ignored",
            "https://web.telegram.org/k/stream/12345",
            "https://web.telegram.org/k/d/12345/678",
            "blob:https://t.me/00000000-0000-0000-0000-000000000000",
            "blob:https://web.telegram.org/not-an-id",
            "file:///C:/example.txt",
        ] {
            assert!(!download(&Url::parse(value).unwrap()), "{value}");
        }
    }

    #[test]
    fn deep_link_uses_the_official_web_fragment() {
        let link = Url::parse("https://t.me/c/1234/567?single=1&thread=4").unwrap();
        let web = web_link(&link).unwrap();
        assert!(navigation(&web));
        assert_eq!(web.host_str(), Some(WEB_HOST));
        let args = web.fragment().unwrap().strip_prefix('?').unwrap();
        let pairs = url::form_urlencoded::parse(args.as_bytes()).collect::<Vec<_>>();
        assert_eq!(pairs, vec![("tgaddr".into(), link.as_str().into())]);
    }
}
