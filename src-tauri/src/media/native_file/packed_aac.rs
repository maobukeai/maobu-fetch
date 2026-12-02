use std::path::{Path, PathBuf};
use tokio::fs::{self, File, OpenOptions};
use tokio::io::{AsyncReadExt, AsyncSeekExt, AsyncWriteExt, BufReader, BufWriter, SeekFrom};
use tokio_util::sync::CancellationToken;

const INVALID: &str = "AAC 音频帧或时间标签不完整，原始切片已保留";
const OUTPUT: &str = "无法保存 AAC 音频，原始切片已保留";

pub(super) async fn prepare(
    source: &Path,
    cancel: &CancellationToken,
) -> Result<Option<PathBuf>, String> {
    let mut input = BufReader::new(File::open(source).await.map_err(|_| INVALID)?);
    let length = input.get_ref().metadata().await.map_err(|_| INVALID)?.len();
    let mut prefix = [0; 3];
    if length < 7 {
        return Ok(None);
    }
    input.read_exact(&mut prefix).await.map_err(|_| INVALID)?;
    if &prefix != b"ID3" && !adts_sync(&prefix) {
        return Ok(None);
    }
    input.rewind().await.map_err(|_| INVALID)?;
    let path = source.with_file_name(format!(
        ".maobu-packed-{}.aac",
        uuid::Uuid::new_v4().simple()
    ));
    let mut output = BufWriter::new(
        OpenOptions::new()
            .write(true)
            .create_new(true)
            .open(&path)
            .await
            .map_err(|_| OUTPUT)?,
    );
    let result = copy_frames(&mut input, &mut output, length, cancel).await;
    drop(output);
    if let Err(error) = result {
        let _ = fs::remove_file(&path).await;
        return Err(error);
    }
    Ok(Some(path))
}

fn adts_sync(header: &[u8]) -> bool {
    header[0] == 0xff && header[1] & 0xf6 == 0xf0
}

async fn copy_frames(
    input: &mut BufReader<File>,
    output: &mut BufWriter<File>,
    length: u64,
    cancel: &CancellationToken,
) -> Result<(), String> {
    let mut offset = 0u64;
    let mut configuration = None;
    let mut header = [0u8; 10];
    let mut payload = [0u8; 8192];
    while offset < length {
        if cancel.is_cancelled() {
            return Err("任务已暂停".into());
        }
        input
            .read_exact(&mut header[..3])
            .await
            .map_err(|_| INVALID)?;
        if &header[..3] == b"ID3" {
            input
                .read_exact(&mut header[3..])
                .await
                .map_err(|_| INVALID)?;
            offset += tag_length(&header)
                .filter(|size| *size <= length - offset)
                .ok_or(INVALID)?;
            input
                .seek(SeekFrom::Start(offset))
                .await
                .map_err(|_| INVALID)?;
            continue;
        }
        input
            .read_exact(&mut header[3..7])
            .await
            .map_err(|_| INVALID)?;
        let (frame, config) = frame_layout(&header).ok_or(INVALID)?;
        if frame as u64 > length - offset
            || configuration.is_some_and(|previous| previous != config)
        {
            return Err(INVALID.into());
        }
        configuration = Some(config);
        input
            .read_exact(&mut payload[..frame - 7])
            .await
            .map_err(|_| INVALID)?;
        output.write_all(&header[..7]).await.map_err(|_| OUTPUT)?;
        output
            .write_all(&payload[..frame - 7])
            .await
            .map_err(|_| OUTPUT)?;
        offset += frame as u64;
    }
    if configuration.is_none() {
        return Err(INVALID.into());
    }
    output.flush().await.map_err(|_| OUTPUT)?;
    output.get_ref().sync_all().await.map_err(|_| OUTPUT)?;
    Ok(())
}

fn tag_length(header: &[u8; 10]) -> Option<u64> {
    let version = header[3];
    let allowed_flags = if version == 4 { 0xf0 } else { 0xe0 };
    if !matches!(version, 3 | 4)
        || header[4] == 255
        || header[5] & !allowed_flags != 0
        || header[6..].iter().any(|byte| byte & 0x80 != 0)
    {
        return None;
    }
    let body = header[6..]
        .iter()
        .fold(0u64, |size, byte| size * 128 + u64::from(*byte));
    (body <= 1024 * 1024).then_some(body + 10 + if header[5] & 0x10 == 0 { 0 } else { 10 })
}

fn frame_layout(header: &[u8; 10]) -> Option<(usize, (u8, u8, u8, u8))> {
    let sample_rate = (header[2] >> 2) & 15;
    let channels = (header[2] & 1) * 4 + (header[3] >> 6);
    let crc_bytes = if header[1] & 1 == 0 { 2 } else { 0 };
    let length = usize::from(header[3] & 3) * 2048
        + usize::from(header[4]) * 8
        + usize::from(header[5] >> 5);
    (adts_sync(header) && sample_rate <= 12 && length > 7 + crc_bytes).then_some((
        length,
        (header[1] & 8, header[2] >> 6, sample_rate, channels),
    ))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[tokio::test]
    async fn strips_hls_timestamp_tags_but_keeps_every_adts_byte() {
        let root = tempfile::tempdir().unwrap();
        let source = root.path().join("source");
        let tag = b"ID3\x04\0\0\0\0\0\x03foo";
        let first = [0xff, 0xf1, 0x50, 0x80, 0x01, 0x1f, 0xfc, 0x41];
        let second = [0xff, 0xf1, 0x50, 0x80, 0x01, 0x1f, 0xfc, 0x42];
        let original = [tag.as_slice(), &first, tag, &second].concat();
        fs::write(&source, &original).await.unwrap();
        let cancel = CancellationToken::new();
        let prepared = prepare(&source, &cancel).await.unwrap().unwrap();
        assert_eq!(fs::read(prepared).await.unwrap(), [first, second].concat());
        assert_eq!(fs::read(&source).await.unwrap(), original);
        let truncated = [tag.as_slice(), &first[..7]].concat();
        fs::write(&source, &truncated).await.unwrap();
        assert!(prepare(&source, &cancel).await.is_err());
        assert_eq!(fs::read(&source).await.unwrap(), truncated);
        cancel.cancel();
        assert_eq!(prepare(&source, &cancel).await.unwrap_err(), "任务已暂停");
    }
}
