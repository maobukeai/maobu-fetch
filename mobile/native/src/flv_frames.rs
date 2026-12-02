//! FLV file header, tag boundaries and persisted timeline for a stop/resume recording.
use std::io::{Read, Seek, SeekFrom};

pub const HEADER: usize = 13;
pub const TAG_HEADER: usize = 11;
pub const TAG_TRAILER: usize = 4;

pub fn flags(header: &[u8]) -> Result<u8, String> {
    if header.len() != HEADER
        || &header[..4] != b"FLV\x01"
        || header[4] == 0
        || header[4] & !5 != 0
        || header[5..] != [0, 0, 0, 9, 0, 0, 0, 0]
    {
        return Err("来源未返回可录制的 FLV 媒体流".into());
    }
    Ok(header[4])
}

pub fn size(header: &[u8]) -> Result<usize, String> {
    if header.len() < TAG_HEADER || !matches!(header[0], 8 | 9 | 18) || header[8..11] != [0, 0, 0] {
        return Err("FLV 标签受保护或格式不受支持".into());
    }
    Ok(
        u32::from_be_bytes([0, header[1], header[2], header[3]]) as usize
            + TAG_HEADER
            + TAG_TRAILER,
    )
}

pub fn check_trailer(trailer: &[u8], size: usize) -> Result<(), String> {
    if trailer != ((size - TAG_TRAILER) as u32).to_be_bytes() {
        return Err("FLV 标签长度不一致，已保留完整的录制片段".into());
    }
    Ok(())
}

fn timestamp(tag: &[u8]) -> u32 {
    u32::from_be_bytes([tag[7], tag[4], tag[5], tag[6]])
}

// B pictures can be displayed after a frame with a later decoding timestamp.
// At a reconnect, the next session must start beyond both prior clocks.
fn last_frame_time(dts: u32, kind: u8, prefix: &[u8]) -> u32 {
    if kind != 9 || prefix.len() < 5 {
        return dts;
    }
    let first = prefix[0];
    let offset = if first & 0x80 == 0 && matches!(first & 0x0f, 7 | 12) && prefix[1] == 1 {
        &prefix[2..5]
    } else if first & 0x80 != 0
        && first & 0x0f == 1
        && prefix.len() >= 8
        && matches!(&prefix[1..5], b"avc1" | b"hvc1" | b"vvc1")
    {
        &prefix[5..8]
    } else {
        return dts;
    };
    // A negative signed 24-bit composition offset has PTS < DTS.
    if offset[0] & 0x80 != 0 {
        return dts;
    }
    dts.saturating_add(u32::from_be_bytes([0, offset[0], offset[1], offset[2]]))
}

pub fn media_payload(kind: u8, payload: &[u8]) -> bool {
    let Some(&first) = payload.first() else {
        return false;
    };
    match kind {
        8 if first >> 4 == 9 => matches!(first & 0x0f, 1 | 5), // Enhanced FLV coded audio
        8 if first >> 4 == 10 => payload.get(1) == Some(&1),   // AAC raw packet
        9 if first & 0x80 != 0 => matches!(first & 0x0f, 1 | 3), // Enhanced FLV coded frames
        9 if matches!(first & 0x0f, 7 | 12) => payload.get(1) == Some(&1), // AVC/HEVC NAL units
        8 | 9 => true,
        _ => false,
    }
}

#[derive(Default)]
pub struct Saved {
    pub bytes: u64,
    pub flags: Option<u8>,
    pub last_time: u32,
    pub media: bool,
}

/// Only the final incomplete write can be discarded after process death. A bad
/// checksum field or tag type in the committed prefix makes recovery fail.
pub fn recover<R: Read + Seek>(
    mut source: R,
    length: u64,
    cancelled: impl Fn() -> bool,
) -> Result<Saved, String> {
    let mut saved = Saved::default();
    if length < HEADER as u64 {
        return Ok(saved);
    }
    let mut header = [0; HEADER];
    source
        .read_exact(&mut header)
        .map_err(|_| "读取 FLV 文件头失败")?;
    saved.flags = Some(flags(&header)?);
    saved.bytes = HEADER as u64;
    while length - saved.bytes >= (TAG_HEADER + TAG_TRAILER) as u64 {
        if cancelled() {
            return Err("任务已暂停".into());
        }
        let mut tag = [0; TAG_HEADER];
        source
            .read_exact(&mut tag)
            .map_err(|_| "读取录制标签失败")?;
        let size = size(&tag)?;
        if size as u64 > length - saved.bytes {
            break;
        }
        let payload_size = size - TAG_HEADER - TAG_TRAILER;
        let mut prefix = [0; 8];
        let read = prefix.len().min(payload_size);
        source
            .read_exact(&mut prefix[..read])
            .map_err(|_| "读取 FLV 媒体信息失败")?;
        source
            .seek(SeekFrom::Current((payload_size - read) as i64))
            .map_err(|_| "读取 FLV 文件失败")?;
        let mut trailer = [0; TAG_TRAILER];
        source
            .read_exact(&mut trailer)
            .map_err(|_| "读取 FLV 标签长度失败")?;
        check_trailer(&trailer, size)?;
        saved.media |= media_payload(tag[0], &prefix[..read]);
        saved.last_time =
            saved
                .last_time
                .max(last_frame_time(timestamp(&tag), tag[0], &prefix[..read]));
        saved.bytes += size as u64;
    }
    Ok(saved)
}

const MAX_FORWARD_JUMP_MS: u32 = 30_000;
const MAX_BACKWARD_JUMP_MS: u32 = 5_000;

pub struct Timeline {
    base: u32,
    origin: Option<u32>,
    last_source: Option<u32>,
    last_output: u32,
}

impl Timeline {
    pub fn after(saved: &Saved) -> Self {
        let base = if saved.media {
            saved.last_time.saturating_add(1)
        } else {
            0
        };
        Self {
            base,
            origin: None,
            last_source: None,
            last_output: saved.last_time,
        }
    }

    pub fn last_output(&self) -> u32 {
        self.last_output
    }

    pub fn apply(&mut self, tag: &mut [u8]) -> Result<(), String> {
        let source_time = timestamp(tag);
        let data = &tag[TAG_HEADER..tag.len() - TAG_TRAILER];
        let is_media = media_payload(tag[0], data);
        let out = if !is_media {
            if self.origin.is_none() {
                self.base
            } else {
                self.last_output
            }
        } else {
            if let Some(prev) = self.last_source {
                let forward_jump = source_time > prev && source_time - prev > MAX_FORWARD_JUMP_MS;
                let backward_jump = prev > source_time && prev - source_time > MAX_BACKWARD_JUMP_MS;
                if forward_jump || backward_jump {
                    self.base = self.last_output.saturating_add(1);
                    self.origin = Some(source_time);
                }
            }
            let origin = *self.origin.get_or_insert(source_time);
            let elapsed = source_time.saturating_sub(origin);
            let out = self
                .base
                .checked_add(elapsed)
                .ok_or("录制时长超出 FLV 容器范围")?;
            self.last_source = Some(source_time);
            self.last_output = self.last_output.max(last_frame_time(out, tag[0], data));
            out
        };
        let bytes = out.to_be_bytes();
        tag[4..7].copy_from_slice(&bytes[1..]);
        tag[7] = bytes[0];
        Ok(())
    }
}
