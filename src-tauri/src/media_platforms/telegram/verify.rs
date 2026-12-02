use super::{
    attachment::{Candidate, Kind},
    media, video_mime, REFERER, USER_AGENT,
};
use crate::manager::safe_name;
use reqwest::{header, Client, Response};
use serde::Serialize;
use std::time::Duration;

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

async fn read_prefix(mut response: Response) -> Option<(Vec<u8>, Option<u64>)> {
    let status = response.status().as_u16();
    let total = match status {
        206 => {
            let range = response
                .headers()
                .get(header::CONTENT_RANGE)?
                .to_str()
                .ok()?;
            let (span, size) = range.strip_prefix("bytes ")?.split_once('/')?;
            let (start, end) = span.split_once('-')?;
            if start != "0" {
                return None;
            }
            let end = end.parse::<u64>().ok()?;
            let total = size.parse::<u64>().ok()?;
            if end >= total || end > 31 {
                return None;
            }
            Some(total)
        }
        200 => response.content_length(),
        _ => return None,
    };
    let target = total.map_or(32usize, |n| n.min(32) as usize);
    if target < 4 {
        return None;
    }
    let mut bytes = Vec::with_capacity(target);
    while bytes.len() < target {
        let Some(chunk) = response.chunk().await.ok()? else {
            break;
        };
        bytes.extend(chunk.iter().take(target - bytes.len()));
    }
    (bytes.len() >= 4).then_some((bytes, total))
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
) -> Option<Attachment> {
    let response = client
        .get(item.url.clone())
        .header(header::USER_AGENT, USER_AGENT)
        .header(header::REFERER, REFERER)
        .header(header::RANGE, "bytes=0-31")
        .timeout(Duration::from_secs(8))
        .send()
        .await
        .ok()?;
    if !media(response.url()) {
        return None;
    }
    let mime = normalized(
        response
            .headers()
            .get(header::CONTENT_TYPE)?
            .to_str()
            .ok()?,
    )
    .to_ascii_lowercase();
    if !download_mime(&mime) {
        return None;
    }
    let preferred_name = item.name.or_else(|| header_filename(&response));
    let (bytes, size) = read_prefix(response).await?;
    let ext = real_extension(item.kind, &mime, &bytes, preferred_name.as_deref())?;
    let filename = resolve_filename(preferred_name, name, index, ext);
    Some(Attachment {
        url: item.url.to_string(),
        kind: item.kind,
        filename,
        bytes: size,
        identity: (peer.to_ascii_lowercase(), item.message),
    })
}
