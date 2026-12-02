//! Keep decoding, presentation, edit-list and movie times in their original time bases.
use super::super::{
    boxes::{boxed, put_u32, put_u64, u32_at},
    input::Track,
};

pub(super) struct Timing {
    pub media_end: u64,
    pub empty: u64,
    pub play: u64,
    pub total: u64,
}

impl Timing {
    pub fn new(track: &Track, movie_scale: u32) -> Result<Self, String> {
        if track.scale == 0 || movie_scale == 0 || track.samples.is_empty() {
            return Err("MP4 轨道缺少样本或有效时间基".into());
        }
        let mut decode_end = 0u64;
        let mut present_end = 0i128;
        for sample in &track.samples {
            decode_end = decode_end
                .checked_add(u64::from(sample.duration))
                .ok_or("MP4 解码时长溢出")?;
            present_end = present_end.max(i128::from(decode_end) + i128::from(sample.cts));
        }
        let media_end = decode_end.max(u64::try_from(present_end).map_err(|_| "MP4 显示时长溢出")?);
        let duration = media_end
            .checked_sub(track.edit_start.unwrap_or(0))
            .filter(|v| *v > 0)
            .ok_or("MP4 编辑起点超出媒体时长")?;
        let source_gap = match track.leading_edit {
            Some((span, scale)) => ticks(span, scale, movie_scale)?,
            None => 0,
        };
        let empty = source_gap
            .checked_add(ticks(track.start, track.scale, movie_scale)?)
            .ok_or("MP4 起始空白时长溢出")?;
        let play = match track.edit_duration {
            None => ticks(duration, track.scale, movie_scale)?,
            Some((segment, source_scale)) => {
                let available =
                    u64::try_from(present_end - i128::from(track.edit_start.unwrap_or(0)))
                        .map_err(|_| "MP4 编辑起点超出显示区间")?;
                if segment == 0 || segment > ticks(available, track.scale, source_scale)? {
                    return Err("MP4 有界编辑时长超出轨道显示区间".into());
                }
                ticks(segment, source_scale, movie_scale)?
            }
        };
        let total = empty.checked_add(play).ok_or("MP4 影片时长溢出")?;
        Ok(Self {
            media_end,
            empty,
            play,
            total,
        })
    }

    pub fn edits(&self, media_time: Option<u64>) -> Result<Vec<u8>, String> {
        if media_time.is_none() && self.empty == 0 {
            return Ok(Vec::new());
        }
        let mut data = Vec::with_capacity(48);
        data.extend([1, 0, 0, 0]); // version 1: 64-bit duration and signed media time
        data.extend((1 + u32::from(self.empty != 0)).to_be_bytes());
        if self.empty != 0 {
            data.extend(self.empty.to_be_bytes());
            data.extend((-1i64).to_be_bytes());
            data.extend(0x00010000u32.to_be_bytes());
        }
        data.extend(self.play.to_be_bytes());
        data.extend(
            i64::try_from(media_time.unwrap_or(0))
                .map_err(|_| "MP4 编辑起点超出范围")?
                .to_be_bytes(),
        );
        data.extend(0x00010000u32.to_be_bytes());
        boxed(b"edts", &boxed(b"elst", &data)?)
    }
}

fn ticks(time: u64, from: u32, to: u32) -> Result<u64, String> {
    if from == 0 || to == 0 {
        return Err("MP4 编辑时间基为零".into());
    }
    let result = (u128::from(time) * u128::from(to)).div_ceil(u128::from(from));
    u64::try_from(result).map_err(|_| "MP4 影片时长溢出".into())
}

/// tkhd and mdhd both begin with creation/modification times and a 32-bit
/// track ID or timescale. tkhd additionally has a reserved word before duration.
pub(super) fn header(
    kind: &[u8; 4],
    source: &[u8],
    id_or_scale: u32,
    duration: u64,
) -> Result<Vec<u8>, String> {
    let is_track = kind == b"tkhd";
    let version = *source.first().ok_or("MP4 时长头缺失")?;
    if version > 1 {
        return Err("MP4 时长头版本不受支持".into());
    }
    let field_offset = if version == 1 { 20 } else { 12 };
    let duration_offset = field_offset + if is_track { 8 } else { 4 };
    let duration_size = if version == 1 { 8 } else { 4 };
    let suffix = source
        .get(duration_offset + duration_size..)
        .ok_or("MP4 时长头截断")?;
    if !is_track && u32_at(source, field_offset)? != id_or_scale {
        return Err("MP4 轨道时间基不一致".into());
    }
    if version == 0 && duration > u64::from(u32::MAX) {
        let mut payload = vec![1];
        payload.extend_from_slice(&source[1..4]);
        payload.extend(u64::from(u32_at(source, 4)?).to_be_bytes());
        payload.extend(u64::from(u32_at(source, 8)?).to_be_bytes());
        payload.extend(id_or_scale.to_be_bytes());
        if is_track {
            payload.extend_from_slice(&source[16..20]);
        }
        payload.extend(duration.to_be_bytes());
        payload.extend_from_slice(suffix);
        return boxed(kind, &payload);
    }
    let mut payload = source.to_owned();
    put_u32(&mut payload, field_offset, id_or_scale)?;
    if version == 1 {
        put_u64(&mut payload, duration_offset, duration)?;
    } else {
        put_u32(&mut payload, duration_offset, duration as u32)?;
    }
    boxed(kind, &payload)
}
