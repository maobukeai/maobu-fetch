use super::super::boxes::*;
use super::{Defaults, Sample};
use tokio_util::sync::CancellationToken;

fn take(data: &[u8], at: &mut usize) -> Result<u32, String> {
    let value = u32_at(data, *at)?;
    *at += 4;
    Ok(value)
}
fn field(data: &[u8], at: &mut usize, present: bool, default: u32) -> Result<u32, String> {
    if present {
        take(data, at)
    } else {
        Ok(default)
    }
}
fn track_header(tfhd: &[u8], moof: u64, base: Defaults) -> Result<(u64, Defaults), String> {
    let flags = u32_at(tfhd, 0)?;
    if flags & !0x02003b != 0 || u32_at(tfhd, 4)? != base.id {
        return Err("片段轨道参数无效".into());
    }
    let mut at = 8;
    let origin = if flags & 1 != 0 {
        let value = u64_at(tfhd, at)?;
        at += 8;
        value
    } else {
        moof
    };
    if field(tfhd, &mut at, flags & 2 != 0, 1)? != 1 {
        return Err("不支持切换轨道采样描述".into());
    }
    let defaults = Defaults {
        id: base.id,
        duration: field(tfhd, &mut at, flags & 8 != 0, base.duration)?,
        size: field(tfhd, &mut at, flags & 16 != 0, base.size)?,
        flags: field(tfhd, &mut at, flags & 32 != 0, base.flags)?,
    };
    if at != tfhd.len() {
        return Err("片段参数截断".into());
    }
    Ok((origin, defaults))
}
fn decode_start(traf: &[u8], children: &[Child], expected: Option<u64>) -> Result<u64, String> {
    let first = children.iter().find(|item| item.kind == *b"tfdt");
    let start = if let Some(item) = first {
        let clock = payload(traf, *item);
        match u32_at(clock, 0)? {
            0 => u64::from(u32_at(clock, 4)?),
            0x01000000 => u64_at(clock, 4)?,
            _ => return Err("不支持该片段时间版本".into()),
        }
    } else {
        expected.unwrap_or(0)
    };
    if expected.is_some_and(|v| v != start) {
        return Err("音视频片段的解码时间不连续，已保留原始轨道".into());
    }
    Ok(start)
}

pub(super) fn append(
    moof: &[u8],
    offset: u64,
    media: &[BoxHeader],
    defaults: Defaults,
    expected: Option<u64>,
    samples: &mut Vec<Sample>,
    cancel: &CancellationToken,
) -> Result<(u64, u64), String> {
    let traf = payload(moof, only(moof, b"traf")?);
    let children = children(traf)?;
    let (origin, defaults) = track_header(payload(traf, only(traf, b"tfhd")?), offset, defaults)?;
    let start = decode_start(traf, &children, expected)?;
    let mut clock = start;
    let mut previous = None;
    for item in children.iter().filter(|entry| entry.kind == *b"trun") {
        let run = payload(traf, *item);
        let full = u32_at(run, 0)?;
        let flags = full & 0xffffff;
        let count = u32_at(run, 4)? as usize;
        if count == 0 || count > 2_000_000usize.saturating_sub(samples.len()) {
            return Err("音视频轨道样本数超出设备索引上限".into());
        }
        samples
            .try_reserve(count)
            .map_err(|_| "音视频样本索引内存不足")?;
        let mut at = 8;
        let mut pos = if flags & 1 != 0 {
            let delta = take(run, &mut at)? as i32;
            origin
                .checked_add_signed(i64::from(delta))
                .ok_or("片段源数据位置溢出")?
        } else {
            previous.unwrap_or(origin)
        };
        let range = media
            .iter()
            .find(|m| pos >= m.offset + m.header as u64 && pos < m.offset + m.size)
            .ok_or("片段采样位于媒体数据范围之外")?;
        if previous.is_some_and(|p| pos < p) {
            return Err("片段采样数据范围重叠".into());
        }
        let first_flags = field(run, &mut at, flags & 4 != 0, defaults.flags)?;
        for i in 0..count {
            if i % 4096 == 0 {
                running(cancel)?;
            }
            let duration = field(run, &mut at, flags & 0x100 != 0, defaults.duration)?;
            let size = field(run, &mut at, flags & 0x200 != 0, defaults.size)?;
            let sample_flags = field(
                run,
                &mut at,
                flags & 0x400 != 0,
                if i == 0 { first_flags } else { defaults.flags },
            )?;
            let offset_time = field(run, &mut at, flags & 0x800 != 0, 0)?;
            let cts = if full >> 24 == 1 {
                i64::from(offset_time as i32)
            } else {
                i64::from(offset_time)
            };
            let end = pos.checked_add(u64::from(size)).ok_or("样本长度溢出")?;
            if size == 0 || duration == 0 || end > range.offset + range.size {
                return Err("样本缺少时长或超出媒体数据范围".into());
            }
            samples.push(Sample {
                offset: pos,
                duration,
                size,
                cts,
                sync: sample_flags & 0x10000 == 0,
            });
            pos = end;
            clock = clock
                .checked_add(u64::from(duration))
                .ok_or("音视频轨道时长溢出")?;
        }
        if at != run.len() {
            return Err("片段采样字段长度不完整".into());
        }
        previous = Some(pos);
    }
    Ok((start, clock))
}
