//! Read only track metadata present in a bounded prefix of an ISO media file.

// The prefix can end inside moov, trak or mdia. Do not read beyond their declared bounds.
fn next_box<'a>(bytes: &mut &'a [u8]) -> Option<([u8; 4], &'a [u8])> {
    let size = u32::from_be_bytes(bytes.get(..4)?.try_into().ok()?) as usize;
    let kind = bytes.get(4..8)?.try_into().ok()?;
    let (header, size) = match size {
        0 => return None,
        1 => (
            16,
            usize::try_from(u64::from_be_bytes(bytes.get(8..16)?.try_into().ok()?)).ok()?,
        ),
        n => (8, n),
    };
    if size < header {
        return None;
    }
    let end = size.min(bytes.len());
    let data = bytes.get(header..end)?;
    *bytes = &bytes[end..];
    Some((kind, data))
}

fn child<'a>(mut bytes: &'a [u8], name: &[u8; 4]) -> Option<&'a [u8]> {
    while let Some((kind, data)) = next_box(&mut bytes) {
        if &kind == name {
            return Some(data);
        }
    }
    None
}

fn descriptions<'a>(bytes: &'a [u8], handler: &[u8; 4]) -> Option<&'a [u8]> {
    child(bytes, b"ftyp")?;
    let mut movie = child(bytes, b"moov")?;
    while let Some((kind, track)) = next_box(&mut movie) {
        if &kind != b"trak" {
            continue;
        }
        let Some(mdia) = child(track, b"mdia") else {
            continue;
        };
        if child(mdia, b"hdlr").and_then(|h| h.get(8..12)) == Some(handler) {
            return child(child(child(mdia, b"minf")?, b"stbl")?, b"stsd");
        }
    }
    None
}

fn samples(stsd: &[u8]) -> impl Iterator<Item = ([u8; 4], &[u8])> {
    let count = stsd
        .get(4..8)
        .and_then(|value| value.try_into().ok())
        .map(u32::from_be_bytes)
        .unwrap_or(0);
    let mut entries = stsd.get(8..).unwrap_or_default();
    std::iter::from_fn(move || next_box(&mut entries)).take(count.min(64) as usize)
}

pub(super) fn audio_codec(bytes: &[u8]) -> Option<&'static str> {
    samples(descriptions(bytes, b"soun")?).find_map(|(kind, _)| match &kind {
        b"mp4a" => Some("mp4a"),
        b"Opus" => Some("opus"),
        b"ac-3" => Some("ac3"),
        b"ec-3" => Some("eac3"),
        b"fLaC" => Some("flac"),
        b"alac" => Some("alac"),
        _ => None,
    })
}

pub(super) fn video_size(bytes: &[u8]) -> Option<(u16, u16)> {
    video_track(bytes).map(|(w, h, _)| (w, h))
}

pub(super) fn video_track(bytes: &[u8]) -> Option<(u16, u16, &'static str)> {
    samples(descriptions(bytes, b"vide")?).find_map(|(kind, data)| {
        let codec = match &kind {
            b"avc1" | b"avc3" => "h264",
            b"hev1" | b"hvc1" => "hevc",
            b"av01" => "av1",
            b"vp09" => "vp9",
            b"mp4v" => "mpeg4",
            _ => return None,
        };
        let width = u16::from_be_bytes(data.get(24..26)?.try_into().ok()?);
        let height = u16::from_be_bytes(data.get(26..28)?.try_into().ok()?);
        (width > 0 && height > 0).then_some((width, height, codec))
    })
}

pub(super) fn encrypted(bytes: &[u8]) -> bool {
    child(bytes, b"moov").is_some_and(|movie| child(movie, b"pssh").is_some())
        || [b"vide", b"soun"].into_iter().any(|handler| {
            descriptions(bytes, handler).is_some_and(|stsd| {
                samples(stsd).any(|(kind, _)| matches!(&kind, b"encv" | b"enca"))
            })
        })
}

#[path = "mp4_probe_progressive.rs"]
mod progressive;
pub(super) use progressive::progressive_duration_ms;

#[cfg(test)]
mod tests {
    use super::*;

    fn atom(name: &[u8; 4], payload: &[u8]) -> Vec<u8> {
        [
            ((payload.len() + 8) as u32).to_be_bytes().as_slice(),
            name,
            payload,
        ]
        .concat()
    }

    fn track(handler: &[u8; 4], entry: &[u8; 4], data: &[u8]) -> Vec<u8> {
        let hdlr = atom(b"hdlr", &[[0; 8].as_slice(), handler].concat());
        let stsd = atom(
            b"stsd",
            &[[0, 0, 0, 0, 0, 0, 0, 1].as_slice(), &atom(entry, data)].concat(),
        );
        atom(
            b"trak",
            &atom(
                b"mdia",
                &[hdlr, atom(b"minf", &atom(b"stbl", &stsd))].concat(),
            ),
        )
    }

    #[test]
    fn detects_dimensions_and_encryption_only_from_track_boxes() {
        let mut video = [0; 78];
        video[24..26].copy_from_slice(&720_u16.to_be_bytes());
        video[26..28].copy_from_slice(&360_u16.to_be_bytes());
        let file = |kind| {
            [
                atom(b"ftyp", b"isom"),
                atom(b"moov", &track(b"vide", kind, &video)),
            ]
            .concat()
        };
        assert_eq!(video_size(&file(b"avc1")), Some((720, 360)));
        assert!(!encrypted(&file(b"avc1")));
        assert_eq!(video_size(&file(b"encv")), None);
        assert!(encrypted(&file(b"encv")));
        assert_eq!(video_size(b"ftypvideavc1"), None);
    }
}
