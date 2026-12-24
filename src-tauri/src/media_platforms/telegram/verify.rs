use super::{
    attachment::{Candidate, Kind},
    media, video_mime, REFERER, USER_AGENT,
};
use crate::manager::safe_name;
use reqwest::{header, Client, Response, StatusCode};
use serde::Serialize;
use std::time::Duration;
use url::Url;

#[cfg(test)]
mod tests;

const PREFIX_LIMIT: u64 = 32;
const PROBE_TIMEOUT: Duration = Duration::from_secs(8);
const RETRY_DELAY: Duration = Duration::from_millis(300);

#[derive(Debug, PartialEq, Eq)]
pub(super) enum ProbeFailure {
    Temporary,
    RetryLater,
    Rejected,
}

#[derive(Clone, Copy)]
enum ProbeKind {
    Attachment(Kind),
    PublicVideo,
}

impl ProbeKind {
    fn accepts_mime(self, mime: &str) -> bool {
        match self {
            Self::Attachment(_) => download_mime(mime),
            Self::PublicVideo => video_mime(mime),
        }
    }

    fn extension(self, mime: &str, bytes: &[u8], named: Option<&str>) -> Option<&'static str> {
        match self {
            Self::Attachment(kind) => real_extension(kind, mime, bytes, named),
            Self::PublicVideo => public_video_extension(mime, bytes),
        }
    }
}

#[derive(Debug)]
struct VerifiedPrefix {
    extension: &'static str,
    preferred_name: Option<String>,
    size: Option<u64>,
}

#[derive(Serialize)]
pub(super) struct Attachment {
    url: String,
    kind: Kind,
    filename: String,
    bytes: Option<u64>,
    #[serde(skip)]
    pub identity: (String, u32),
}

fn normalized(mime: &str) -> &str {
    mime.split(';').next().unwrap_or_default().trim()
}

/// Applied on every request, including resumed ranges.
pub(crate) fn download_mime(value: &str) -> bool {
    let mime = normalized(value).to_ascii_lowercase();
    video_mime(&mime)
        || matches!(
            mime.as_str(),
            "video/quicktime"
                | "video/webm"
                | "video/x-matroska"
                | "image/jpeg"
                | "image/png"
                | "image/webp"
                | "image/gif"
                | "image/avif"
                | "audio/mpeg"
                | "audio/mp4"
                | "audio/ogg"
                | "audio/opus"
                | "audio/wav"
                | "audio/x-wav"
                | "audio/flac"
                | "audio/aac"
                | "application/ogg"
                | "application/pdf"
                | "application/zip"
                | "application/x-zip-compressed"
                | "application/x-7z-compressed"
                | "application/x-rar-compressed"
                | "application/vnd.rar"
                | "application/gzip"
                | "application/x-gzip"
                | "application/epub+zip"
                | "application/vnd.android.package-archive"
                | "application/msword"
                | "application/vnd.ms-excel"
                | "application/vnd.ms-powerpoint"
                | "application/vnd.openxmlformats-officedocument.wordprocessingml.document"
                | "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet"
                | "application/vnd.openxmlformats-officedocument.presentationml.presentation"
        )
}

fn real_extension(
    kind: Kind,
    mime: &str,
    bytes: &[u8],
    named: Option<&str>,
) -> Option<&'static str> {
    let octet = mime == "application/octet-stream";
    match kind {
        Kind::Image if octet || mime.starts_with("image/") => {
            super::public_post_http::image_extension(bytes)
        }
        Kind::Video
            if (video_mime(mime) || mime == "video/quicktime")
                && bytes.get(4..8) == Some(b"ftyp") =>
        {
            Some(if mime == "video/quicktime" {
                "mov"
            } else {
                "mp4"
            })
        }
        Kind::Video
            if (octet || matches!(mime, "video/webm" | "video/x-matroska"))
                && bytes.starts_with(&[0x1a, 0x45, 0xdf, 0xa3]) =>
        {
            Some(if mime == "video/x-matroska" {
                "mkv"
            } else {
                "webm"
            })
        }
        Kind::Audio if octet || mime.starts_with("audio/") || mime == "application/ogg" => {
            audio_extension(mime, bytes)
        }
        Kind::Document if octet || mime.starts_with("application/") => {
            document_extension(bytes, named)
        }
        _ => None,
    }
}

fn public_video_extension(mime: &str, bytes: &[u8]) -> Option<&'static str> {
    if bytes.len() != PREFIX_LIMIT as usize {
        return None;
    }
    if bytes.get(4..8) == Some(b"ftyp") {
        Some("mp4")
    } else if bytes.starts_with(&[0x1a, 0x45, 0xdf, 0xa3]) {
        Some(if mime == "video/x-matroska" {
            "mkv"
        } else {
            "webm"
        })
    } else {
        None
    }
}

fn audio_extension(mime: &str, bytes: &[u8]) -> Option<&'static str> {
    if bytes.starts_with(b"OggS") {
        Some("ogg")
    } else if bytes.starts_with(b"ID3") || (mime == "audio/mpeg" && bytes.starts_with(&[0xff])) {
        Some("mp3")
    } else if bytes.starts_with(b"fLaC") {
        Some("flac")
    } else if bytes.starts_with(b"RIFF") && bytes.get(8..12) == Some(b"WAVE") {
        Some("wav")
    } else if bytes.get(4..8) == Some(b"ftyp") {
        Some("m4a")
    } else if mime == "audio/aac" && bytes.starts_with(&[0xff]) {
        Some("aac")
    } else {
        None
    }
}

fn document_extension(bytes: &[u8], name: Option<&str>) -> Option<&'static str> {
    if bytes.starts_with(b"%PDF-") {
        Some("pdf")
    } else if bytes.starts_with(b"PK\x03\x04") || bytes.starts_with(b"PK\x05\x06") {
        match name
            .and_then(|name| name.rsplit_once('.'))
            .map(|(_, ext)| ext.to_ascii_lowercase())
            .as_deref()
        {
            Some("docx") => Some("docx"),
            Some("xlsx") => Some("xlsx"),
            Some("pptx") => Some("pptx"),
            Some("epub") => Some("epub"),
            Some("apk") => Some("apk"),
            _ => Some("zip"),
        }
    } else if bytes.starts_with(b"Rar!\x1a\x07") {
        Some("rar")
    } else if bytes.starts_with(b"7z\xbc\xaf\x27\x1c") {
        Some("7z")
    } else if bytes.starts_with(&[0x1f, 0x8b]) {
        Some("gz")
    } else {
        None
    }
}

fn header_filename(response: &Response) -> Option<String> {
    let raw = response
        .headers()
        .get(header::CONTENT_DISPOSITION)?
        .to_str()
        .ok()?;
    for part in raw.split(';').map(str::trim) {
        if let Some(rest) = part.strip_prefix("filename=") {
            let clean = safe_name(rest.trim_matches('"').trim());
            if !clean.is_empty() {
                return Some(clean);
            }
        }
    }
    None
}

fn prefix_length(response: &Response) -> Option<(u64, Option<u64>)> {
    let length = response.content_length();
    match response.status() {
        StatusCode::PARTIAL_CONTENT => {
            let range = response
                .headers()
                .get(header::CONTENT_RANGE)?
                .to_str()
                .ok()?;
            let (end, size) = range.strip_prefix("bytes 0-")?.split_once('/')?;
            let end = end.parse::<u64>().ok()?;
            let total = size.parse::<u64>().ok()?;
            let promised = end.checked_add(1)?;
            (end < total
                && promised <= PREFIX_LIMIT
                && length.is_none_or(|length| length == promised))
            .then_some((promised, Some(total)))
        }
        StatusCode::OK if !response.headers().contains_key(header::CONTENT_RANGE) => {
            Some((length.unwrap_or(PREFIX_LIMIT).min(PREFIX_LIMIT), length))
        }
        _ => None,
    }
}

async fn read_prefix(mut response: Response) -> Result<(Vec<u8>, Option<u64>), ProbeFailure> {
    let (target, total) = prefix_length(&response).ok_or(ProbeFailure::Rejected)?;
    if target < 4 {
        return Err(ProbeFailure::Rejected);
    }
    let target = target as usize;
    let partial = response.status() == StatusCode::PARTIAL_CONTENT;
    let check_end = partial && response.content_length().is_none();
    let mut bytes = Vec::with_capacity(target);
    while bytes.len() < target {
        let Some(chunk) = response
            .chunk()
            .await
            .map_err(|_| ProbeFailure::Temporary)?
        else {
            break;
        };
        if partial && chunk.len() > target - bytes.len() {
            return Err(ProbeFailure::Rejected);
        }
        bytes.extend(chunk.iter().take(target - bytes.len()));
    }
    if total.is_some() && bytes.len() != target {
        return Err(ProbeFailure::Temporary);
    }
    if bytes.len() < 4 {
        return Err(ProbeFailure::Rejected);
    }
    if check_end
        && response
            .chunk()
            .await
            .map_err(|_| ProbeFailure::Temporary)?
            .is_some()
    {
        return Err(ProbeFailure::Rejected);
    }
    Ok((bytes, total))
}

fn resolve_filename(named: Option<String>, fallback_base: &str, index: usize, ext: &str) -> String {
    if let Some(filename) = named.filter(|value| !value.is_empty()) {
        if let Some((_, suffix)) = filename.rsplit_once('.') {
            if suffix.eq_ignore_ascii_case(ext) {
                return filename;
            }
        } else {
            return format!("{filename}.{ext}");
        }
    }
    format!("{fallback_base}-{}.{ext}", index + 1)
}

pub(super) async fn confirm(
    client: &Client,
    item: Candidate,
    name: &str,
    peer: &str,
    index: usize,
) -> Result<Attachment, ProbeFailure> {
    let verified = probe_prefix(
        client,
        &item.url,
        ProbeKind::Attachment(item.kind),
        item.name.as_deref(),
        media,
    )
    .await?;
    let filename = resolve_filename(verified.preferred_name, name, index, verified.extension);
    Ok(Attachment {
        url: item.url.to_string(),
        kind: item.kind,
        filename,
        bytes: verified.size,
        identity: (peer.to_ascii_lowercase(), item.message),
    })
}

pub(super) async fn public_video(
    client: &Client,
    url: &Url,
    allowed_origin: fn(&Url) -> bool,
) -> Result<(Option<u64>, &'static str), ProbeFailure> {
    let verified = probe_prefix(client, url, ProbeKind::PublicVideo, None, allowed_origin).await?;
    Ok((verified.size, verified.extension))
}

async fn probe_prefix(
    client: &Client,
    url: &Url,
    kind: ProbeKind,
    named: Option<&str>,
    allowed_origin: fn(&Url) -> bool,
) -> Result<VerifiedPrefix, ProbeFailure> {
    if !allowed_origin(url) {
        return Err(ProbeFailure::Rejected);
    }
    let attempt = || probe_once(client, url, kind, named, allowed_origin);
    match attempt().await {
        Err(ProbeFailure::Temporary) => {
            tokio::time::sleep(RETRY_DELAY).await;
            attempt().await
        }
        result => result,
    }
}

async fn probe_once(
    client: &Client,
    url: &Url,
    kind: ProbeKind,
    named: Option<&str>,
    allowed_origin: fn(&Url) -> bool,
) -> Result<VerifiedPrefix, ProbeFailure> {
    let response = client
        .get(url.clone())
        .header(header::USER_AGENT, USER_AGENT)
        .header(header::REFERER, REFERER)
        .header(header::ACCEPT_ENCODING, "identity")
        .header(header::RANGE, "bytes=0-31")
        .timeout(PROBE_TIMEOUT)
        .send()
        .await
        .map_err(|error| {
            if error.is_timeout() || error.is_connect() || error.is_body() {
                ProbeFailure::Temporary
            } else {
                ProbeFailure::Rejected
            }
        })?;
    if !allowed_origin(response.url()) {
        return Err(ProbeFailure::Rejected);
    }
    check_status(&response)?;
    let mime = normalized(
        response
            .headers()
            .get(header::CONTENT_TYPE)
            .and_then(|value| value.to_str().ok())
            .ok_or(ProbeFailure::Rejected)?,
    )
    .to_ascii_lowercase();
    if !kind.accepts_mime(&mime) {
        return Err(ProbeFailure::Rejected);
    }
    let preferred_name = named
        .map(str::to_owned)
        .or_else(|| header_filename(&response));
    let (bytes, size) = read_prefix(response).await?;
    let extension = kind
        .extension(&mime, &bytes, preferred_name.as_deref())
        .ok_or(ProbeFailure::Rejected)?;
    Ok(VerifiedPrefix {
        extension,
        preferred_name,
        size,
    })
}

fn check_status(response: &Response) -> Result<(), ProbeFailure> {
    if matches!(
        response.status(),
        StatusCode::OK | StatusCode::PARTIAL_CONTENT
    ) {
        return Ok(());
    }
    Err(match response.status() {
        StatusCode::TOO_MANY_REQUESTS => ProbeFailure::RetryLater,
        StatusCode::REQUEST_TIMEOUT
        | StatusCode::BAD_GATEWAY
        | StatusCode::SERVICE_UNAVAILABLE
        | StatusCode::GATEWAY_TIMEOUT => {
            if response.headers().contains_key(header::RETRY_AFTER) {
                ProbeFailure::RetryLater
            } else {
                ProbeFailure::Temporary
            }
        }
        _ => ProbeFailure::Rejected,
    })
}
