//! Assemble validated, clear tracks into an indexed MP4 without decoding samples.
#[path = "../../../src-tauri/src/media_muxer/boxes.rs"]
mod boxes;
#[path = "flat_tracks/input.rs"]
mod input;
#[path = "flat_tracks/interleave.rs"]
mod interleave;
#[path = "flat_tracks/tables.rs"]
mod tables;

use boxes::{
    boxed, io_error, only, payload, put_u32, put_u64, read_header, read_small, running, u32_at,
};
use input::Track;
use std::path::Path;
use tokio::{
    fs::{File, OpenOptions},
    io::AsyncWriteExt,
};
use tokio_util::sync::CancellationToken;

pub(super) struct Chunk {
    pub offset: u64,
    pub count: u32,
}

#[derive(Clone, Copy, PartialEq, Eq)]
pub(crate) enum TrackLayout {
    Fragmented,
    Progressive,
}

fn movie_header(track: &Track, duration: u64, scale: u32) -> Result<Vec<u8>, String> {
    let raw = &track.moov;
    let root = only(raw, b"moov")?;
    let body = payload(raw, root);
    let hdr = payload(body, only(body, b"mvhd")?);
    let mut out = hdr.to_vec();
    match (out.first(), out.len()) {
        (Some(0), 100) if duration <= u64::from(u32::MAX) => {
            put_u32(&mut out, 12, scale)?;
            put_u32(&mut out, 16, duration as u32)?;
        }
        (Some(0), 100) => {
            out = vec![1, 0, 0, 0];
            out.extend_from_slice(&u64::from(u32_at(hdr, 4)?).to_be_bytes());
            out.extend_from_slice(&u64::from(u32_at(hdr, 8)?).to_be_bytes());
            out.extend_from_slice(&scale.to_be_bytes());
            out.extend_from_slice(&duration.to_be_bytes());
            out.extend_from_slice(&hdr[20..]);
        }
        (Some(1), 112) => {
            put_u32(&mut out, 20, scale)?;
            put_u64(&mut out, 24, duration)?;
        }
        _ => return Err("无法读取 MP4 影片头".into()),
    }
    let next = out.len() - 4;
    put_u32(&mut out, next, 3)?;
    boxed(b"mvhd", &out)
}

fn movie_scale(tracks: &[Track; 2]) -> u32 {
    let mut scale = 1u32;
    for track in tracks {
        for candidate in [
            Some(track.scale),
            track.edit_duration.map(|(_, scale)| scale),
            track.leading_edit.map(|(_, scale)| scale),
        ]
        .into_iter()
        .flatten()
        {
            let (mut a, mut b) = (scale, candidate);
            while b != 0 {
                (a, b) = (b, a % b);
            }
            // Some independent clocks have no exact common 32-bit timescale.
            let Some(common) = (scale / a).checked_mul(candidate) else {
                return tracks
                    .iter()
                    .find_map(|t| t.edit_duration.map(|(_, s)| s))
                    .unwrap_or(1_000_000);
            };
            scale = common;
        }
    }
    scale
}

fn movie(tracks: &[Track; 2], chunks: &[Vec<Chunk>; 2]) -> Result<Vec<u8>, String> {
    let scale = movie_scale(tracks);
    let duration =
        tables::movie_duration(&tracks[0], scale)?.max(tables::movie_duration(&tracks[1], scale)?);
    let mut data = movie_header(&tracks[0], duration, scale)?;
    for (i, track) in tracks.iter().enumerate() {
        data.extend(tables::track_box(track, i as u32 + 1, scale, &chunks[i])?);
    }
    boxed(b"moov", &data)
}

async fn file_type(file: &mut File, cancel: &CancellationToken) -> Result<Vec<u8>, String> {
    let len = file.metadata().await.map_err(io_error)?.len();
    let first = read_header(file, 0, len, cancel)
        .await?
        .ok_or("MP4 缺少文件头")?;
    if first.kind != *b"ftyp" {
        return Err("MP4 缺少 ftyp".into());
    }
    read_small(file, first, 4096, cancel).await
}

pub(crate) async fn merge(
    video: (&Path, TrackLayout),
    audio: (&Path, TrackLayout),
    output: &Path,
    cancel: &CancellationToken,
) -> Result<(), String> {
    let tracks = [
        input::read(video.0, video.1, cancel).await?,
        input::read(audio.0, audio.1, cancel).await?,
    ];
    let kinds = [*b"vide", *b"soun"];
    let mut bytes = 0u64;
    for (track, kind) in tracks.iter().zip(kinds) {
        let moov = payload(&track.moov, only(&track.moov, b"moov")?);
        let trak = payload(moov, only(moov, b"trak")?);
        let mdia = payload(trak, only(trak, b"mdia")?);
        if payload(mdia, only(mdia, b"hdlr")?).get(8..12) != Some(kind.as_slice()) {
            return Err("MP4 输入轨道类型不匹配".into());
        }
        for s in &track.samples {
            bytes = bytes
                .checked_add(u64::from(s.size))
                .ok_or("MP4 媒体长度溢出")?;
        }
    }
    let mut files = [
        File::open(video.0).await.map_err(io_error)?,
        File::open(audio.0).await.map_err(io_error)?,
    ];
    let ftyp = file_type(&mut files[0], cancel).await?;
    // A 64-bit mdat header allows files over 4 GB without shifting the indexed offsets.
    let mdat_size = bytes.checked_add(16).ok_or("MP4 媒体长度溢出")?;
    let start = ftyp.len() as u64 + 16;
    running(cancel)?;
    let mut out = OpenOptions::new()
        .create_new(true)
        .write(true)
        .open(output)
        .await
        .map_err(io_error)?;
    out.write_all(&ftyp).await.map_err(io_error)?;
    out.write_all(&[0, 0, 0, 1, b'm', b'd', b'a', b't'])
        .await
        .map_err(io_error)?;
    out.write_all(&mdat_size.to_be_bytes())
        .await
        .map_err(io_error)?;
    let (chunks, end) = interleave::write(&tracks, &mut files, &mut out, start, cancel).await?;
    if end - start != bytes {
        return Err("写出的 MP4 字节数与索引不一致".into());
    }
    let moov = movie(&tracks, &chunks)?;
    running(cancel)?;
    out.write_all(&moov).await.map_err(io_error)?;
    out.sync_all().await.map_err(io_error)?;
    if out.metadata().await.map_err(io_error)?.len()
        != end.checked_add(moov.len() as u64).ok_or("MP4 长度溢出")?
    {
        return Err("MP4 写入不完整，原始轨道已保留".into());
    }
    running(cancel)
}
