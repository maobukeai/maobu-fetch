//! Build a regular (non-fragmented) track from already verified samples and output chunks.
use super::{
    boxes::{boxed, children, only, payload, put_u32, u32_at, MAX_METADATA},
    input::Track,
    Chunk,
};
#[path = "tables_timing.rs"]
mod timing;

pub(super) fn movie_duration(track: &Track, movie_scale: u32) -> Result<u64, String> {
    Ok(timing::Timing::new(track, movie_scale)?.total)
}

fn body<'a>(data: &'a [u8], kind: &[u8; 4]) -> Result<&'a [u8], String> {
    Ok(payload(data, only(data, kind)?))
}

fn replace(data: &[u8], kind: &[u8; 4], new_box: &[u8]) -> Result<Vec<u8>, String> {
    let field = only(data, kind)?;
    let size = (data.len() - field.size)
        .checked_add(new_box.len())
        .ok_or("MP4 元数据溢出")?;
    if size as u64 > 2 * MAX_METADATA {
        return Err("MP4 轨道元数据过大".into());
    }
    let mut result = Vec::with_capacity(size);
    result.extend_from_slice(&data[..field.offset]);
    result.extend_from_slice(new_box);
    result.extend_from_slice(&data[field.offset + field.size..]);
    Ok(result)
}

pub(super) fn track_box(
    track: &Track,
    new_id: u32,
    movie_scale: u32,
    chunks: &[Chunk],
) -> Result<Vec<u8>, String> {
    if new_id == 0 {
        return Err("MP4 轨道编号不能为零".into());
    }
    let moov = body(&track.moov, b"moov")?;
    let trak = body(moov, b"trak")?;
    let mdia = body(trak, b"mdia")?;
    let minf = body(mdia, b"minf")?;
    let stbl = sample_table(track, body(minf, b"stbl")?, chunks)?;
    let minf = boxed(b"minf", &replace(minf, b"stbl", &stbl)?)?;
    let times = timing::Timing::new(track, movie_scale)?;
    let mdhd = timing::header(b"mdhd", body(mdia, b"mdhd")?, track.scale, times.media_end)?;
    let mdia = replace(&replace(mdia, b"mdhd", &mdhd)?, b"minf", &minf)?;
    let tkhd = timing::header(b"tkhd", body(trak, b"tkhd")?, new_id, times.total)?;
    let edits = times.edits(track.edit_start)?;
    let mut rebuilt = replace(trak, b"mdia", &boxed(b"mdia", &mdia)?)?;
    let fields = children(&rebuilt)?;
    if fields.iter().any(|f| f.kind == *b"tref") {
        return Err("MP4 轨道引用了其他轨道，无法安全重建编号".into());
    }
    if fields.iter().any(|f| f.kind == *b"edts") {
        rebuilt = replace(&rebuilt, b"edts", &[])?;
    }
    let mut beginning = tkhd;
    beginning.extend(edits);
    boxed(b"trak", &replace(&rebuilt, b"tkhd", &beginning)?)
}

fn sample_table(track: &Track, stbl: &[u8], chunks: &[Chunk]) -> Result<Vec<u8>, String> {
    let stsd = only(stbl, b"stsd")?;
    if u32_at(payload(stbl, stsd), 4)? != 1 {
        return Err("MP4 含多个样本描述，无法安全重建轨道".into());
    }
    let mut result = stbl[stsd.offset..stsd.offset + stsd.size].to_vec();
    let append = |out: &mut Vec<u8>, data: &[u8]| -> Result<(), String> {
        if out.len().saturating_add(data.len()) as u64 > 2 * MAX_METADATA {
            return Err("MP4 样本表过大".into());
        }
        out.extend_from_slice(data);
        Ok(())
    };
    for field in children(stbl)? {
        match &field.kind {
            b"stsd" | b"stts" | b"ctts" | b"stsc" | b"stsz" | b"stz2" | b"stco" | b"co64"
            | b"stss" => continue,
            b"saio" | b"saiz" | b"senc" => return Err("含加密辅助数据的 MP4 无法合并".into()),
            _ => append(&mut result, &stbl[field.offset..field.offset + field.size])?,
        }
    }
    append(
        &mut result,
        &runs(b"stts", 0, track.samples.iter().map(|s| Ok(s.duration)))?,
    )?;
    if track.samples.iter().any(|s| s.cts != 0) {
        let signed = track.samples.iter().any(|s| s.cts < 0);
        let offsets = track.samples.iter().map(|s| {
            if signed {
                i32::try_from(s.cts).map(|v| v as u32)
            } else {
                u32::try_from(s.cts)
            }
            .map_err(|_| "MP4 显示时间偏移超出范围".to_string())
        });
        append(&mut result, &runs(b"ctts", u8::from(signed), offsets)?)?;
    }
    append(&mut result, &sample_sizes(track)?)?;
    let (sc, offsets) = chunk_tables(track, chunks)?;
    append(&mut result, &sc)?;
    append(&mut result, &offsets)?;
    if !track.samples.iter().all(|s| s.sync) {
        let mut keys = Entries::new(0);
        for (i, s) in track.samples.iter().enumerate() {
            if s.sync {
                keys.words(&[ordinal(i)?])?;
            }
        }
        append(&mut result, &keys.finish(b"stss")?)?;
    }
    boxed(b"stbl", &result)
}

fn ordinal(index: usize) -> Result<u32, String> {
    u32::try_from(index)
        .ok()
        .and_then(|i| i.checked_add(1))
        .ok_or_else(|| "MP4 样本序号溢出".into())
}

struct Entries {
    bytes: Vec<u8>,
    count: u32,
}
impl Entries {
    fn new(version: u8) -> Self {
        Self {
            bytes: vec![version, 0, 0, 0, 0, 0, 0, 0],
            count: 0,
        }
    }
    fn words(&mut self, words: &[u32]) -> Result<(), String> {
        if self.bytes.len().saturating_add(words.len() * 4) as u64 > 2 * MAX_METADATA {
            return Err("MP4 索引超过内存上限".into());
        }
        for w in words {
            self.bytes.extend(w.to_be_bytes());
        }
        self.count = self.count.checked_add(1).ok_or("MP4 索引项太多")?;
        Ok(())
    }
    fn finish(mut self, kind: &[u8; 4]) -> Result<Vec<u8>, String> {
        put_u32(&mut self.bytes, 4, self.count)?;
        boxed(kind, &self.bytes)
    }
}

fn runs(
    kind: &[u8; 4],
    version: u8,
    values: impl Iterator<Item = Result<u32, String>>,
) -> Result<Vec<u8>, String> {
    let mut table = Entries::new(version);
    let mut last = 0;
    let mut count = 0u32;
    for next in values {
        let value = next?;
        if count != 0 && last != value {
            table.words(&[count, last])?;
            count = 0;
        }
        last = value;
        count = count.checked_add(1).ok_or("MP4 连续样本计数溢出")?;
    }
    if count > 0 {
        table.words(&[count, last])?;
    }
    table.finish(kind)
}

fn sample_sizes(track: &Track) -> Result<Vec<u8>, String> {
    let n = u32::try_from(track.samples.len()).map_err(|_| "MP4 样本数量溢出")?;
    let first = track.samples.first().ok_or("MP4 没有样本")?.size;
    let fixed = if first > 0 && track.samples.iter().all(|s| s.size == first) {
        first
    } else {
        0
    };
    let mut data = vec![0u8; 4];
    data.extend(fixed.to_be_bytes());
    data.extend(n.to_be_bytes());
    if fixed == 0 {
        if u64::from(n) * 4 + 12 > 2 * MAX_METADATA {
            return Err("MP4 样本大小表过大".into());
        }
        for s in &track.samples {
            data.extend(s.size.to_be_bytes());
        }
    }
    boxed(b"stsz", &data)
}

fn chunk_tables(track: &Track, chunks: &[Chunk]) -> Result<(Vec<u8>, Vec<u8>), String> {
    let mut sizes = Entries::new(0);
    let mut offsets = Entries::new(0);
    let mut consumed = 0usize;
    let mut last_count = 0;
    let mut previous_end = 0;
    for (i, chunk) in chunks.iter().enumerate() {
        if chunk.count == 0 || chunk.offset < previous_end {
            return Err("MP4 媒体块为空或重叠".into());
        }
        let end = consumed
            .checked_add(chunk.count as usize)
            .ok_or("MP4 媒体块样本数溢出")?;
        let samples = track
            .samples
            .get(consumed..end)
            .ok_or("MP4 媒体块超出样本表")?;
        previous_end = samples
            .iter()
            .try_fold(chunk.offset, |p, s| p.checked_add(u64::from(s.size)))
            .ok_or("MP4 媒体偏移溢出")?;
        if last_count != chunk.count {
            sizes.words(&[ordinal(i)?, chunk.count, 1])?;
            last_count = chunk.count;
        }
        offsets.words(&[(chunk.offset >> 32) as u32, chunk.offset as u32])?;
        consumed = end;
    }
    if consumed != track.samples.len() {
        return Err("MP4 媒体块没有完整覆盖样本".into());
    }
    Ok((sizes.finish(b"stsc")?, offsets.finish(b"co64")?))
}
