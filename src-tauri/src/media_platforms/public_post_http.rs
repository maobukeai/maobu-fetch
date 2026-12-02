use reqwest::{header, Response};
use url::Url;

pub(super) fn secure(url: &Url) -> bool {
    url.scheme() == "https"
        && url.username().is_empty()
        && url.password().is_none()
        && url.port_or_known_default() == Some(443)
        && url.fragment().is_none()
}

pub(super) fn image_extension(bytes: &[u8]) -> Option<&'static str> {
    if bytes.starts_with(&[255, 216, 255]) {
        Some("jpg")
    } else if bytes.starts_with(b"\x89PNG\r\n\x1a\n") {
        Some("png")
    } else if bytes.starts_with(b"RIFF") && bytes.get(8..12) == Some(b"WEBP") {
        Some("webp")
    } else if bytes.starts_with(b"GIF87a") || bytes.starts_with(b"GIF89a") {
        Some("gif")
    } else if bytes.get(4..8) == Some(b"ftyp")
        && matches!(bytes.get(8..12), Some(b"avif" | b"avis"))
    {
        Some("avif")
    } else {
        None
    }
}

/// Read at most the requested signature from a validated first-party response.
pub(super) async fn prefix(
    mut response: Response,
    expected: Option<u64>,
) -> Option<(Vec<u8>, Option<u64>)> {
    let length = response.content_length();
    let total = match response.status().as_u16() {
        206 if length.is_none_or(|n| n == 32) => Some(
            response
                .headers()
                .get(header::CONTENT_RANGE)?
                .to_str()
                .ok()?
                .strip_prefix("bytes 0-31/")?
                .parse::<u64>()
                .ok()?,
        ),
        200 => length,
        _ => return None,
    };
    if total.is_some_and(|n| n < 32 || expected.is_some_and(|e| n != e)) {
        return None;
    }
    let mut bytes = Vec::with_capacity(32);
    while bytes.len() < 32 {
        let chunk = response.chunk().await.ok()??;
        bytes.extend(chunk.iter().take(32 - bytes.len()));
    }
    Some((bytes, total))
}

pub(super) async fn html(mut response: Response, limit: usize) -> Option<String> {
    if !response.status().is_success()
        || response.content_length().is_some_and(|n| n > limit as u64)
    {
        return None;
    }
    let mut bytes = Vec::new();
    loop {
        match response.chunk().await {
            Ok(Some(chunk)) if chunk.len() <= limit - bytes.len() => {
                bytes.extend_from_slice(&chunk)
            }
            Ok(None) => return String::from_utf8(bytes).ok(),
            _ => return None,
        }
    }
}
