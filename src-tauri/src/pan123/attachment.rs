use crate::cloud_request::CloudRequestContext;
use base64::{engine::general_purpose::STANDARD, Engine};
use reqwest::header::{CONTENT_DISPOSITION, CONTENT_RANGE, CONTENT_TYPE, LOCATION};
use reqwest::{Response, StatusCode};
use serde_json::Value;
use std::{net::Ipv4Addr, time::Duration};
use url::Url;

pub(super) const REFERER: &str = "https://www.123pan.com/";
const WRAPPER: &str = "web-pro2.cjjd18.com";
const GUEST_SELECTOR: &str = "guest-share-free-download-cdn.123295.com";
const FAILURE: &str = "123云盘未返回可验证的文件。请在 123 云盘官方分享页中选择下载。";
const MAX_SELECTOR_BYTES: usize = 16 * 1024;

pub(super) async fn verify(
    raw: &str,
    size: u64,
    network: &CloudRequestContext,
) -> Result<String, String> {
    let mut address = download_address(raw)?;
    let network = network.without_redirects();
    for _ in 0..=3 {
        let request = network
            .get(address.as_str())
            .header("Referer", REFERER)
            .header("Accept-Encoding", "identity")
            .timeout(Duration::from_secs(12));
        let request = if size > 0 {
            request.header("Range", "bytes=0-0")
        } else {
            request
        };
        let response = request.send().await?;
        match response.status().as_u16() {
            301 | 302 | 303 | 307 | 308 => {
                let location = response
                    .headers()
                    .get(LOCATION)
                    .and_then(|value| value.to_str().ok())
                    .ok_or(FAILURE)?;
                address = address.join(location).map_err(|_| FAILURE)?;
                validate_download_host(&address)?;
            }
            210 if address.host_str() == Some(GUEST_SELECTOR) => {
                address = guest_selection(response).await?;
            }
            200 | 206 if is_file_response(&response, size) => return Ok(address.into()),
            401 | 403 => {
                return Err(format!(
                    "网盘接口返回 HTTP {}，请在 123 云盘官方分享页检查下载权限",
                    response.status().as_u16()
                ));
            }
            _ => return Err(FAILURE.into()),
        }
    }
    Err(FAILURE.into())
}

fn download_address(raw: &str) -> Result<Url, String> {
    let address = Url::parse(raw).map_err(|_| FAILURE)?;
    if address.host_str() != Some(WRAPPER) {
        validate_download_host(&address)?;
        return Ok(address);
    }
    if !safe_https(&address) || !matches!(address.path(), "/download-v2" | "/download-v2/") {
        return Err(FAILURE.into());
    }
    // The provider's wrapper only unwraps the already allowed URL; never execute its script.
    let mut parameters = address.query_pairs().filter(|(key, _)| key == "params");
    let (_, encoded) = parameters.next().ok_or(FAILURE)?;
    if encoded.is_empty() || encoded.len() > MAX_SELECTOR_BYTES || parameters.next().is_some() {
        return Err(FAILURE.into());
    }
    let decoded = STANDARD.decode(encoded.as_bytes()).map_err(|_| FAILURE)?;
    let inner = std::str::from_utf8(&decoded).map_err(|_| FAILURE)?;
    let inner = Url::parse(inner).map_err(|_| FAILURE)?;
    validate_download_host(&inner)?;
    Ok(inner)
}

async fn guest_selection(mut response: Response) -> Result<Url, String> {
    if !content_type(&response).is_some_and(|mime| mime.eq_ignore_ascii_case("application/json"))
        || response
            .content_length()
            .is_some_and(|length| length > MAX_SELECTOR_BYTES as u64)
    {
        return Err(FAILURE.into());
    }
    let mut bytes = Vec::new();
    while let Some(chunk) = response.chunk().await.map_err(|_| FAILURE)? {
        if bytes.len() + chunk.len() > MAX_SELECTOR_BYTES {
            return Err(FAILURE.into());
        }
        bytes.extend_from_slice(&chunk);
    }
    let value: Value = serde_json::from_slice(&bytes).map_err(|_| FAILURE)?;
    if value.get("code").and_then(Value::as_i64) != Some(0) {
        return Err(FAILURE.into());
    }
    let destination = value
        .get("data")
        .and_then(|data| data.get("redirect_url"))
        .and_then(Value::as_str)
        .ok_or(FAILURE)?;
    let destination = Url::parse(destination).map_err(|_| FAILURE)?;
    validate_download_host(&destination)?;
    Ok(destination)
}

fn safe_https(address: &Url) -> bool {
    address.scheme() == "https"
        && address.port().is_none()
        && address.username().is_empty()
        && address.password().is_none()
        && address.fragment().is_none()
}

fn validate_download_host(address: &Url) -> Result<(), String> {
    if !safe_https(address) || address.path().trim_matches('/').is_empty() {
        return Err(FAILURE.into());
    }
    let host = address.host_str().ok_or(FAILURE)?;
    if host == GUEST_SELECTOR
        || super::is_pan123_host(host)
        || host.ends_with(".123panfile.com")
        || host.ends_with(".123clouddisk.com")
        || guest_cdn(host, address.path())
    {
        return Ok(());
    }
    Err(FAILURE.into())
}

fn guest_cdn(host: &str, path: &str) -> bool {
    host.strip_suffix("-v3.pd1.cjjd19.com")
        .is_some_and(|ip| ip.replace('-', ".").parse::<Ipv4Addr>().is_ok())
        && path
            .strip_prefix("/guest-share-free-download-cdn.123295.com/")
            .is_some_and(|key| !key.is_empty())
}

fn content_type(response: &Response) -> Option<&str> {
    response
        .headers()
        .get(CONTENT_TYPE)
        .and_then(|value| value.to_str().ok())
        .and_then(|value| value.split(';').next().map(str::trim))
}

fn is_file_response(response: &Response, expected: u64) -> bool {
    // Explicit attachment and the listed byte count allow legitimate HTML and JSON files too.
    let attachment = response
        .headers()
        .get(CONTENT_DISPOSITION)
        .and_then(|value| std::str::from_utf8(value.as_bytes()).ok())
        .and_then(|value| value.split(';').next())
        .is_some_and(|value| value.trim().eq_ignore_ascii_case("attachment"));
    if !attachment {
        return false;
    }
    if response.status() == StatusCode::PARTIAL_CONTENT {
        return expected > 0
            && response
                .headers()
                .get(CONTENT_RANGE)
                .and_then(|value| value.to_str().ok())
                .is_some_and(|value| value == format!("bytes 0-0/{expected}"))
            && response.content_length() == Some(1);
    }
    response.content_length() == Some(expected)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn wrappers_accept_only_the_official_path_and_https_download_hosts() {
        let wrapped = |base: &str, inner: &str| {
            let mut url = Url::parse(base).unwrap();
            url.query_pairs_mut()
                .append_pair("params", &STANDARD.encode(inner));
            url
        };
        let allowed = "https://guest-share-free-download-cdn.123295.com/file";
        let exact = "https://web-pro2.cjjd18.com/download-v2/";
        assert_eq!(
            download_address(wrapped(exact, allowed).as_str())
                .unwrap()
                .as_str(),
            allowed
        );
        for (wrapper, destination) in [
            ("https://web-pro2.cjjd18.com/other", allowed),
            (
                "https://web-pro2.cjjd18.com.foreign.invalid/download-v2/",
                allowed,
            ),
            ("http://web-pro2.cjjd18.com/download-v2/", allowed),
            (
                exact,
                "https://guest-share-free-download-cdn.123295.com.foreign.invalid/file",
            ),
            (
                exact,
                "https://guest-share-free-download-cdn.123295.com:8080/file",
            ),
            (
                exact,
                "https://guest@guest-share-free-download-cdn.123295.com/file",
            ),
            (
                exact,
                "https://203-0-113-1-v3.pd1.cjjd19.com/unrelated/file",
            ),
            (exact, "https://127.0.0.1/file"),
        ] {
            assert!(download_address(wrapped(wrapper, destination).as_str()).is_err());
        }
        let mut ambiguous = wrapped(exact, allowed);
        ambiguous
            .query_pairs_mut()
            .append_pair("params", &STANDARD.encode(allowed));
        assert!(download_address(ambiguous.as_str()).is_err());
    }
}
