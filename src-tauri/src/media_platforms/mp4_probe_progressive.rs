use super::{child, next_box, samples};

/// Accept a complete, nonfragmented video index with a sample in the real media data box.
/// This rejects initialization segments and short index-only responses.
pub(crate) fn progressive_duration_ms(bytes: &[u8], total: u64) -> Option<u64> {
    if bytes.len() as u64 > total || bytes.get(4..8) != Some(b"ftyp") {
        return None;
    }
    let mut offset = 0usize;
    let mut movie = None;
    while let Some(rest) = bytes.get(offset..) {
        let (mut header, mut size) = (
            8,
            u32::from_be_bytes(rest.get(..4)?.try_into().ok()?) as u64,
        );
        if size == 1 {
            header = 16;
            size = u64::from_be_bytes(rest.get(8..16)?.try_into().ok()?);
        } else if size == 0 {
            size = total.checked_sub(offset as u64)?;
        }
        let end = (offset as u64).checked_add(size)?;
        if size < header || end > total {
            return None;
        }
        match rest.get(4..8)? {
            b"moov" => movie = Some(rest.get(header as usize..usize::try_from(size).ok()?)?),
            b"pssh" | b"moof" => return None,
            b"mdat" => {
                let movie = movie?;
                if child(movie, b"mvex").is_some()
                    || !clear_video_chunk(movie, offset as u64 + header, end)?
                {
                    return None;
                }
                return movie_duration(movie);
            }
            _ => {}
        }
        offset = usize::try_from(end).ok()?;
    }
    None
}

fn clear_video_chunk(mut movie: &[u8], start: u64, end: u64) -> Option<bool> {
    let mut found = false;
    while let Some((kind, track)) = next_box(&mut movie) {
        if &kind == b"pssh" {
            return None;
        }
        if &kind != b"trak" {
            continue;
        }
        let mdia = child(track, b"mdia")?;
        let table = child(child(mdia, b"minf")?, b"stbl")?;
        if samples(child(table, b"stsd")?).any(|(kind, _)| matches!(&kind, b"encv" | b"enca")) {
            return None;
        }
        if child(mdia, b"hdlr")?.get(8..12)? != b"vide" {
            continue;
        }
        let sizes = child(table, b"stsz").or_else(|| child(table, b"stz2"))?;
        if u32::from_be_bytes(sizes.get(8..12)?.try_into().ok()?) == 0 {
            return None;
        }
        let read = |kind, len: usize| {
            let chunk = child(table, kind)?;
            let entries = u32::from_be_bytes(chunk.get(4..8)?.try_into().ok()?);
            if entries == 0 {
                return None;
            }
            let first = chunk.get(8..8 + len)?;
            if len == 4 {
                Some(u32::from_be_bytes(first.try_into().ok()?) as u64)
            } else {
                Some(u64::from_be_bytes(first.try_into().ok()?))
            }
        };
        let position = read(b"stco", 4).or_else(|| read(b"co64", 8))?;
        found |= (start..end).contains(&position);
    }
    Some(found)
}

fn movie_duration(movie: &[u8]) -> Option<u64> {
    let mvhd = child(movie, b"mvhd")?;
    let (scale, duration) = match *mvhd.first()? {
        0 => (
            mvhd.get(12..16)?,
            u32::from_be_bytes(mvhd.get(16..20)?.try_into().ok()?) as u64,
        ),
        1 => (
            mvhd.get(20..24)?,
            u64::from_be_bytes(mvhd.get(24..32)?.try_into().ok()?),
        ),
        _ => return None,
    };
    duration
        .checked_mul(1000)?
        .checked_div(u32::from_be_bytes(scale.try_into().ok()?) as u64)
        .filter(|n| *n > 0)
}
