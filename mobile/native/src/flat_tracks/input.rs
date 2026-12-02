//! Read original decode times, composition offsets and byte ranges without a platform demuxer.
use super::boxes::*;
use super::TrackLayout;
use std::path::Path;
use tokio::fs::File;
use tokio_util::sync::CancellationToken;

#[path = "runs.rs"]
mod runs;
#[path = "progressive_tables.rs"]
mod progressive_tables;

pub(super) struct Track {
    pub moov: Vec<u8>,
    pub scale: u32,
    pub start: u64,
    pub edit_start: Option<u64>,
    pub edit_duration: Option<(u64, u32)>,
    pub leading_edit: Option<(u64, u32)>,
    pub samples: Vec<Sample>,
}
pub(super) struct Sample {
    pub offset: u64,
    pub duration: u32,
    pub size: u32,
    pub cts: i64,
    pub sync: bool,
}
#[derive(Clone, Copy)]
struct Defaults {
    id: u32,
    duration: u32,
    size: u32,
    flags: u32,
}

fn metadata(moov: Vec<u8>, header: usize) -> Result<Track, String> {
    let movie = &moov[header..];
    let trak = payload(movie, only(movie, b"trak")?);
    let mdia = payload(trak, only(trak, b"mdia")?);
    let mdhd = payload(mdia, only(mdia, b"mdhd")?);
    let scale = match mdhd.first() {
        Some(0) => u32_at(mdhd, 12)?,
        Some(1) => u32_at(mdhd, 20)?,
        _ => return Err("不支持该 MP4 媒体时间版本".into()),
    };
    if scale == 0 {
        return Err("MP4 媒体时间刻度为零".into());
    }
    let mvhd = payload(movie, only(movie, b"mvhd")?);
    let movie_scale = u32_at(mvhd, if mvhd.first() == Some(&1) { 20 } else { 12 })?;
    if movie_scale == 0 {
        return Err("MP4 影片时间刻度为零".into());
    }
    let edit = children(trak)?
        .iter()
        .find(|c| c.kind == *b"edts")
        .map(|edts| crate::media_muxer::indexed_edit(payload(trak, *edts)))
        .transpose()?;
    Ok(Track {
        moov,
        scale,
        start: 0,
        edit_start: edit.map(|e| e.start),
        edit_duration: edit
            .filter(|e| e.duration > 0)
            .map(|e| (e.duration, movie_scale)),
        leading_edit: edit
            .filter(|e| e.leading > 0)
            .map(|e| (e.leading, movie_scale)),
        samples: Vec::new(),
    })
}

pub(super) async fn read(path: &Path, layout: TrackLayout, cancel: &CancellationToken) -> Result<Track, String> {
    match layout {
        TrackLayout::Fragmented => read_fragments(path, cancel).await,
        TrackLayout::Progressive => read_progressive(path, cancel).await,
    }
}

fn fragment_defaults(movie: &[u8]) -> Result<Defaults, String> {
    let mvex = payload(movie, only(movie, b"mvex")?);
    let trex = payload(mvex, only(mvex, b"trex")?);
    Ok(Defaults {
        id: u32_at(trex, 4)?,
        duration: u32_at(trex, 12)?,
        size: u32_at(trex, 16)?,
        flags: u32_at(trex, 20)?,
    })
}

async fn read_fragments(path: &Path, cancel: &CancellationToken) -> Result<Track, String> {
    // Keep the existing DRM, edit-list, sample-description and complete-fragment checks.
    crate::media_muxer::validate_indexed_track_input(path, cancel).await?;
    let mut file = File::open(path).await.map_err(io_error)?;
    let length = file.metadata().await.map_err(io_error)?.len();
    let mut offset = 0;
    let (mut track, defaults) = loop {
        let item = read_header(&mut file, offset, length, cancel)
            .await?
            .ok_or("音视频缺少 moov")?;
        offset += item.size;
        if item.kind == *b"moov" {
            let moov = read_small(&mut file, item, MAX_METADATA, cancel).await?;
            let defaults = fragment_defaults(&moov[item.header..])?;
            break (metadata(moov, item.header)?, defaults);
        }
    };
    let mut next_dts = None;
    while let Some(item) = read_header(&mut file, offset, length, cancel).await? {
        offset += item.size;
        if item.kind != *b"moof" {
            continue;
        }
        let bytes = read_small(&mut file, item, MAX_FRAGMENT, cancel).await?;
        let mut media = Vec::new();
        while let Some(data) = read_header(&mut file, offset, length, cancel).await? {
            if data.kind != *b"mdat" {
                break;
            }
            media.push(data);
            offset += data.size;
        }
        let (start, end) = runs::append(
            &bytes[item.header..],
            item.offset,
            &media,
            defaults,
            next_dts,
            &mut track.samples,
            cancel,
        )?;
        if next_dts.is_none() {
            if start != 0 && track.leading_edit.is_some() {
                return Err(crate::media_muxer::UNSUPPORTED_EDIT.into());
            }
            track.start = start;
        }
        next_dts = Some(end);
    }
    if track.samples.is_empty() {
        return Err("音视频轨道没有可索引的样本".into());
    }
    Ok(track)
}

async fn read_progressive(path: &Path, cancel: &CancellationToken) -> Result<Track, String> {
    ordinary(path).await?;
    let mut file = File::open(path).await.map_err(io_error)?;
    let length = file.metadata().await.map_err(io_error)?.len();
    let ftyp = read_header(&mut file, 0, length, cancel).await?.ok_or("MP4 缺少文件头")?;
    if ftyp.kind != *b"ftyp" || !(16..=4096).contains(&ftyp.size) {
        return Err("渐进式 MP4 文件头无效".into());
    }
    let mut offset = ftyp.size;
    let mut moov = None;
    let mut media = Vec::new();
    let mut count = 0;
    while let Some(item) = read_header(&mut file, offset, length, cancel).await? {
        count += 1;
        if count > 4096 {
            return Err("渐进式 MP4 的 box 数量超限".into());
        }
        match &item.kind {
            b"moov" if moov.is_none() => moov = Some(item),
            b"mdat" if item.size > item.header as u64 => media.push(item),
            b"free" | b"skip" | b"wide" => {}
            b"pssh" => return Err("DRM/加密 MP4 不受支持".into()),
            _ => return Err("渐进式 MP4 的顶层结构不完整或不受支持".into()),
        }
        offset += item.size;
    }
    let moov = moov.ok_or("音视频缺少 moov")?;
    let bytes = read_small(&mut file, moov, MAX_METADATA, cancel).await?;
    crate::media_muxer::validate_progressive_track(&bytes)?;
    let mut track = metadata(bytes, moov.header)?;
    let data = &track.moov[moov.header..];
    let trak = payload(data, only(data, b"trak")?);
    let mdia = payload(trak, only(trak, b"mdia")?);
    let minf = payload(mdia, only(mdia, b"minf")?);
    let stbl = payload(minf, only(minf, b"stbl")?);
    track.samples = progressive_tables::samples(stbl, &media, cancel)?;
    Ok(track)
}
