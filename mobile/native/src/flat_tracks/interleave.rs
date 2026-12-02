use super::{
    boxes::{io_error, running, COPY_BUFFER},
    input::{Sample, Track},
    Chunk,
};
use std::io::SeekFrom;
use tokio::{
    fs::File,
    io::{AsyncReadExt, AsyncSeekExt, AsyncWriteExt},
};
use tokio_util::sync::CancellationToken;

async fn copy_samples(
    file: &mut File,
    out: &mut File,
    samples: &[Sample],
    buf: &mut [u8],
    cancel: &CancellationToken,
) -> Result<u64, String> {
    let mut index = 0;
    let mut copied = 0u64;
    while index < samples.len() {
        let start = samples[index].offset;
        let mut end = start;
        while index < samples.len() && samples[index].offset == end {
            end = end
                .checked_add(u64::from(samples[index].size))
                .ok_or("MP4 样本偏移溢出")?;
            index += 1;
        }
        file.seek(SeekFrom::Start(start)).await.map_err(io_error)?;
        let mut left = end - start;
        while left > 0 {
            running(cancel)?;
            let n = left.min(buf.len() as u64) as usize;
            file.read_exact(&mut buf[..n]).await.map_err(io_error)?;
            out.write_all(&buf[..n]).await.map_err(io_error)?;
            left -= n as u64;
        }
        copied = copied.checked_add(end - start).ok_or("MP4 样本总长溢出")?;
    }
    Ok(copied)
}

/// Keep audio and video within about half a second on disk for sequential playback.
pub(super) async fn write(
    tracks: &[Track; 2],
    files: &mut [File; 2],
    out: &mut File,
    start: u64,
    cancel: &CancellationToken,
) -> Result<([Vec<Chunk>; 2], u64), String> {
    let mut chunks = [Vec::new(), Vec::new()];
    let mut indexes = [0usize; 2];
    let mut clocks = [tracks[0].start, tracks[1].start];
    let mut pos = start;
    let mut buffer = vec![0; COPY_BUFFER];
    while indexes[0] < tracks[0].samples.len() || indexes[1] < tracks[1].samples.len() {
        running(cancel)?;
        let video_first = u128::from(clocks[0]) * u128::from(tracks[1].scale)
            <= u128::from(clocks[1]) * u128::from(tracks[0].scale);
        let i = if indexes[1] == tracks[1].samples.len()
            || (indexes[0] < tracks[0].samples.len() && video_first)
        {
            0
        } else {
            1
        };
        let t = &tracks[i];
        let first = indexes[i];
        let until = clocks[i].saturating_add(u64::from(t.scale.div_ceil(2)));
        loop {
            let sample = &t.samples[indexes[i]];
            clocks[i] = clocks[i]
                .checked_add(u64::from(sample.duration))
                .ok_or("MP4 轨道时长溢出")?;
            indexes[i] += 1;
            if indexes[i] == t.samples.len() || clocks[i] >= until {
                break;
            }
        }
        let samples = &t.samples[first..indexes[i]];
        chunks[i].push(Chunk {
            offset: pos,
            count: u32::try_from(samples.len()).map_err(|_| "MP4 块采样数超限")?,
        });
        let size = copy_samples(&mut files[i], out, samples, &mut buffer, cancel).await?;
        pos = pos.checked_add(size).ok_or("MP4 输出长度溢出")?;
    }
    Ok((chunks, pos))
}
