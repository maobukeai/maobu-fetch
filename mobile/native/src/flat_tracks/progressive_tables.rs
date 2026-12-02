//! Resolve the bounded sample tables of a local, indexed MP4 track.
use super::super::boxes::*;
use super::Sample;
use tokio_util::sync::CancellationToken;

const MAX_SAMPLES: usize = 2_000_000;

struct Tables<'a> {
    data: &'a [u8],
    boxes: Vec<Child>,
}

impl<'a> Tables<'a> {
    fn optional(&self, name: &[u8; 4]) -> Result<Option<&'a [u8]>, String> {
        let mut fields = self.boxes.iter().filter(|field| &field.kind == name);
        let first = fields.next().map(|field| payload(self.data, *field));
        if fields.next().is_some() {
            return Err("MP4 样本索引包含重复的表".into());
        }
        Ok(first)
    }

    fn required(&self, name: &[u8; 4]) -> Result<&'a [u8], String> {
        self.optional(name)?
            .ok_or_else(|| "MP4 缺少必要的样本索引表".into())
    }
}

fn rows(data: &[u8], width: usize, signed_allowed: bool) -> Result<(u32, &[u8]), String> {
    let version = u32_at(data, 0)?;
    let count = u32_at(data, 4)? as usize;
    let data = &data[8..];
    if (version != 0 && !(signed_allowed && version == 0x01000000))
        || count > MAX_SAMPLES
        || data.len() != count * width
    {
        return Err("MP4 样本索引表的版本、数量或长度无效".into());
    }
    Ok((version, data))
}

enum SizeEntries<'a> {
    Constant(u32),
    Words(&'a [u8]),
    Compact { data: &'a [u8], bits: usize },
}

impl SizeEntries<'_> {
    fn size(&self, index: usize) -> Result<u32, String> {
        match self {
            Self::Constant(size) => Ok(*size),
            Self::Words(data) => u32_at(data, index * 4),
            Self::Compact { data, bits } => {
                let offset = index * bits / 8;
                let first = *data.get(offset).ok_or("MP4 紧凑样本长度表截断")?;
                Ok(match bits {
                    4 if index % 2 == 0 => u32::from(first >> 4),
                    4 => u32::from(first & 15),
                    8 => u32::from(first),
                    _ => {
                        (u32::from(first) << 8)
                            | u32::from(*data.get(offset + 1).ok_or("MP4 紧凑样本长度表截断")?)
                    }
                })
            }
        }
    }
}

fn sizes<'a>(tables: &Tables<'a>) -> Result<(usize, SizeEntries<'a>), String> {
    let (data, compact) = match (tables.optional(b"stsz")?, tables.optional(b"stz2")?) {
        (Some(data), None) => (data, false),
        (None, Some(data)) => (data, true),
        _ => return Err("MP4 必须恰好包含一个样本长度表".into()),
    };
    let version = u32_at(data, 0)?;
    let field = u32_at(data, 4)?;
    let count = u32_at(data, 8)? as usize;
    if version != 0 || !(1..=MAX_SAMPLES).contains(&count) {
        return Err("MP4 样本长度表的版本或样本数无效".into());
    }
    let data = &data[12..];
    let entries = match (compact, field) {
        (false, 0) if data.len() == count * 4 => SizeEntries::Words(data),
        (false, size) if size != 0 && data.is_empty() => SizeEntries::Constant(size),
        (true, bits @ (4 | 8 | 16)) if data.len() == (count * bits as usize).div_ceil(8) => {
            SizeEntries::Compact {
                data,
                bits: bits as usize,
            }
        }
        _ => return Err("MP4 样本长度表截断或字段无效".into()),
    };
    Ok((count, entries))
}

struct Runs<'a> {
    rows: &'a [u8],
    remaining: u32,
    value: u32,
}

impl<'a> Runs<'a> {
    fn new(rows: &'a [u8]) -> Self {
        Self {
            rows,
            remaining: 0,
            value: 0,
        }
    }

    fn next(&mut self) -> Result<u32, String> {
        if self.remaining == 0 {
            self.remaining = u32_at(self.rows, 0)?;
            self.value = u32_at(self.rows, 4)?;
            self.rows = &self.rows[8..];
            if self.remaining == 0 {
                return Err("MP4 样本时间表包含空区间".into());
            }
        }
        self.remaining -= 1;
        Ok(self.value)
    }

    fn exhausted(&self) -> bool {
        self.remaining == 0 && self.rows.is_empty()
    }
}

fn is_sync(keys: &mut Option<&[u8]>, ordinal: u32) -> Result<bool, String> {
    let Some(table) = keys else {
        return Ok(true);
    };
    if table.is_empty() {
        return Ok(false);
    }
    match u32_at(table, 0)?.cmp(&ordinal) {
        std::cmp::Ordering::Less => Err("MP4 关键帧序号重复或越界".into()),
        std::cmp::Ordering::Greater => Ok(false),
        std::cmp::Ordering::Equal => {
            *table = &table[4..];
            Ok(true)
        }
    }
}

fn chunk_limit(mdats: &mut &[BoxHeader], offset: u64) -> Result<u64, String> {
    while let Some((region, remaining)) = mdats.split_first() {
        let end = region
            .offset
            .checked_add(region.size)
            .ok_or("MP4 媒体数据范围溢出")?;
        if offset >= end {
            *mdats = remaining;
            continue;
        }
        let start = region
            .offset
            .checked_add(region.header as u64)
            .ok_or("MP4 媒体数据范围溢出")?;
        if region.kind == *b"mdat" && offset >= start {
            return Ok(end);
        }
        break;
    }
    Err("MP4 样本块超出媒体数据范围".into())
}

pub(super) fn samples(
    stbl: &[u8],
    mdats: &[BoxHeader],
    cancel: &CancellationToken,
) -> Result<Vec<Sample>, String> {
    running(cancel)?;
    let tables = Tables {
        data: stbl,
        boxes: children(stbl)?,
    };
    for child in &tables.boxes {
        if matches!(&child.kind, b"senc" | b"saiz" | b"saio" | b"pssh" | b"uuid") {
            return Err("DRM/加密样本索引不受支持".into());
        }
        if matches!(&child.kind, b"sgpd" | b"sbgp") {
            let kind = payload(stbl, *child)
                .get(4..8)
                .ok_or("MP4 样本分组缺少类型")?;
            if kind == b"seig" {
                return Err("DRM/加密样本索引不受支持".into());
            }
        }
    }

    let (count, sizes) = sizes(&tables)?;
    let mut durations = Runs::new(rows(tables.required(b"stts")?, 8, false)?.1);
    let mut presentation = tables
        .optional(b"ctts")?
        .map(|table| rows(table, 8, true))
        .transpose()?
        .map(|(version, table)| (version != 0, Runs::new(table)));
    let mut sync = tables
        .optional(b"stss")?
        .map(|table| rows(table, 4, false).map(|(_, r)| r))
        .transpose()?;
    let mut mappings = rows(tables.required(b"stsc")?, 12, false)?
        .1
        .chunks_exact(12)
        .peekable();
    let (width, offsets) = match (tables.optional(b"stco")?, tables.optional(b"co64")?) {
        (Some(data), None) => (4, rows(data, 4, false)?.1),
        (None, Some(data)) => (8, rows(data, 8, false)?.1),
        _ => return Err("MP4 必须恰好包含一个样本块偏移表".into()),
    };

    let mut samples = Vec::new();
    let mut previous_end = 0;
    let mut media = mdats;
    let mut samples_in_chunk = 0;
    for (index, offset) in offsets.chunks_exact(width).enumerate() {
        let number = (index + 1) as u32;
        if let Some(mapping) = mappings.peek() {
            let first = u32_at(mapping, 0)?;
            if first < number {
                return Err("MP4 样本块映射未按序排列".into());
            }
            if first == number {
                samples_in_chunk = u32_at(mapping, 4)? as usize;
                if samples_in_chunk == 0 || u32_at(mapping, 8)? != 1 {
                    return Err("MP4 样本块映射为空或引用其他采样描述".into());
                }
                mappings.next();
            }
        }
        if samples_in_chunk == 0 || samples_in_chunk > count - samples.len() {
            return Err("MP4 样本块与声明的样本数不一致".into());
        }
        let mut start = if width == 4 {
            u64::from(u32_at(offset, 0)?)
        } else {
            u64_at(offset, 0)?
        };
        if start < previous_end {
            return Err("MP4 样本块重叠或未按文件顺序排列".into());
        }
        let limit = chunk_limit(&mut media, start)?;
        if samples_in_chunk as u64 > limit - start {
            return Err("MP4 样本块超出媒体数据范围".into());
        }
        samples
            .try_reserve(samples_in_chunk)
            .map_err(|_| "MP4 样本索引内存不足")?;
        for _ in 0..samples_in_chunk {
            let index = samples.len();
            if index % 4096 == 0 {
                running(cancel)?;
            }
            let size = sizes.size(index)?;
            let duration = durations.next()?;
            let end = start
                .checked_add(u64::from(size))
                .ok_or("MP4 样本长度溢出")?;
            if size == 0 || duration == 0 || end > limit {
                return Err("MP4 样本为空、没有时长或超出媒体数据范围".into());
            }
            let cts = match &mut presentation {
                Some((true, table)) => i64::from(table.next()? as i32),
                Some((false, table)) => i64::from(table.next()?),
                None => 0,
            };
            samples.push(Sample {
                offset: start,
                duration,
                size,
                cts,
                sync: is_sync(&mut sync, index as u32 + 1)?,
            });
            start = end;
        }
        previous_end = start;
    }
    if samples.len() != count
        || mappings.next().is_some()
        || !durations.exhausted()
        || presentation.is_some_and(|(_, runs)| !runs.exhausted())
        || sync.is_some_and(|keys| !keys.is_empty())
    {
        return Err("MP4 时间或样本索引未完整覆盖声明的样本".into());
    }
    running(cancel)?;
    Ok(samples)
}

#[cfg(test)]
mod tests {
    use super::*;

    fn field(name: &[u8; 4], words: &[u32]) -> Vec<u8> {
        let data: Vec<_> = words.iter().flat_map(|word| word.to_be_bytes()).collect();
        boxed(name, &data).unwrap()
    }

    fn table(offsets: &[u32], sizes: &[u8]) -> Vec<u8> {
        [
            sizes.to_vec(),
            field(b"stts", &[0, 2, 2, 10, 2, 15]),
            field(b"ctts", &[0x01000000, 3, 1, 20, 1, (-20i32) as u32, 2, 0]),
            field(b"stsc", &[0, 1, 1, 2, 1]),
            field(b"stss", &[0, 2, 1, 4]),
            field(b"co64", offsets),
        ]
        .concat()
    }

    fn mdat(offset: u64) -> BoxHeader {
        BoxHeader {
            offset,
            size: 24,
            header: 8,
            kind: *b"mdat",
            zero: false,
        }
    }

    #[test]
    fn indexed_samples_preserve_decode_order_signed_cts_and_sync() {
        let start = 1u64 << 32;
        let sizes = field(b"stsz", &[0, 0, 4, 3, 4, 5, 6]);
        let data = table(&[0, 2, 1, 108, 1, 208], &sizes);
        let read = samples(
            &data,
            &[mdat(start + 100), mdat(start + 200)],
            &CancellationToken::new(),
        )
        .unwrap();
        let entries: Vec<_> = read
            .iter()
            .map(|s| (s.offset - start, s.duration, s.size, s.cts, s.sync))
            .collect();
        assert_eq!(
            entries,
            [
                (108, 10, 3, 20, true),
                (111, 10, 4, -20, false),
                (208, 15, 5, 0, false),
                (213, 15, 6, 0, true)
            ]
        );
        let mut compact = vec![0, 0, 0, 0, 0, 0, 0, 4, 0, 0, 0, 4];
        compact.extend([0x34, 0x56]);
        let compact = table(&[0, 2, 1, 108, 1, 208], &boxed(b"stz2", &compact).unwrap());
        let read = samples(
            &compact,
            &[mdat(start + 100), mdat(start + 200)],
            &CancellationToken::new(),
        )
        .unwrap();
        assert_eq!(
            read.iter().map(|s| s.size).collect::<Vec<_>>(),
            [3, 4, 5, 6]
        );
    }

    #[test]
    fn rejects_invalid_sample_ranges_and_encrypted_tables() {
        let sizes = field(b"stsz", &[0, 0, 4, 3, 4, 5, 6]);
        let cancel = CancellationToken::new();
        let media = [mdat(100), mdat(200)];
        for offsets in [
            [0, 2, 0, 108, 0, 114],
            [0, 2, 0, 104, 0, 208],
            [0, 2, 0, 108, 0, 214],
        ] {
            assert!(samples(&table(&offsets, &sizes), &media, &cancel).is_err());
        }
        let data = table(&[0, 2, 0, 108, 0, 208], &sizes);
        for prohibited in [
            boxed(b"senc", &[]).unwrap(),
            boxed(b"sbgp", b"\0\0\0\0seig").unwrap(),
        ] {
            assert!(samples(&[data.clone(), prohibited].concat(), &media, &cancel).is_err());
        }
        cancel.cancel();
        assert!(samples(&data, &media, &cancel).is_err());
    }
}
