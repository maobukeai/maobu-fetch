//! Pure-Rust lossless FLV (H.264/AVC or H.265/HEVC + AAC) to fast-start MP4 remuxer.
//! Zero external crates, zero runtime unwrap/expect, streams sample bytes without buffering media.

use std::{
    fs::{self, File, OpenOptions},
    io::{BufReader, BufWriter, Read, Seek, SeekFrom, Write},
    path::Path,
};

#[path = "flv_remux_mp4.rs"]
mod mp4;

const FLV_HEADER_LEN: usize = 13;
const TAG_HEADER_LEN: usize = 11;
const TAG_TRAILER_LEN: usize = 4;
const MAX_CONFIG_BYTES: usize = 64 * 1024;
pub(super) const DEFAULT_VIDEO_DELTA_MS: u32 = 33;
pub(super) const DEFAULT_AUDIO_DELTA_MS: u32 = 21;

#[derive(Clone)]
pub(super) enum VideoCodec {
    Avc(Vec<u8>),
    Hevc(Vec<u8>),
}

pub(super) struct Sample {
    pub file_offset: u64,
    pub size: u32,
    pub dts_ms: u32,
    pub cts_ms: i32,
    pub keyframe: bool,
}

pub(super) struct FlvIndex {
    pub video_codec: Option<VideoCodec>,
    pub video: Vec<Sample>,
    pub audio_config: Option<Vec<u8>>,
    pub audio: Vec<Sample>,
    pub width: u16,
    pub height: u16,
}

pub fn remux_flv_to_mp4(input: &Path, output: &Path) -> Result<(u32, u16, u16), String> {
    let mut reader = BufReader::new(File::open(input).map_err(|_| "无法打开待转封装的 FLV 文件")?);
    let file_len = reader.get_ref().metadata().map_err(|_| "无法读取 FLV 文件信息")?.len();
    let mut index = parse_flv(&mut reader, file_len)?;
    if index.video.is_empty() && index.audio.is_empty() {
        return Err("FLV 文件中未检测到可播放的 H.264/H.265 或 AAC 媒体帧".into());
    }
    if !index.video.is_empty() && index.video_codec.is_none() {
        return Err("FLV 缺少视频解码配置头（avcC/hvcC），无法重封装".into());
    }
    if !index.audio.is_empty() && index.audio_config.is_none() {
        index.audio.clear();
    }
    normalize_timestamps(&mut index);
    let duration_ms = mp4::compute_duration_ms(&index);
    write_faststart_mp4(&mut reader, &index, duration_ms, output)?;
    Ok((duration_ms, index.width, index.height))
}

fn parse_flv<R: Read + Seek>(reader: &mut R, file_len: u64) -> Result<FlvIndex, String> {
    if file_len < FLV_HEADER_LEN as u64 {
        return Err("FLV 文件头不完整".into());
    }
    let mut hdr = [0u8; FLV_HEADER_LEN];
    reader.read_exact(&mut hdr).map_err(|_| "读取 FLV 文件头失败")?;
    if &hdr[..4] != b"FLV\x01" {
        return Err("不是有效的 FLV 封装文件".into());
    }
    let data_offset = u32::from_be_bytes([hdr[5], hdr[6], hdr[7], hdr[8]]) as u64;
    let mut pos = data_offset.checked_add(4).ok_or("FLV 头偏移无效")?;
    if pos > file_len {
        return Err("FLV 数据起始偏移超出文件长度".into());
    }
    reader.seek(SeekFrom::Start(pos)).map_err(|_| "定位 FLV 标签失败")?;

    let mut index = FlvIndex {
        video_codec: None,
        video: Vec::new(),
        audio_config: None,
        audio: Vec::new(),
        width: 1280,
        height: 720,
    };

    while file_len.saturating_sub(pos) >= (TAG_HEADER_LEN + TAG_TRAILER_LEN) as u64 {
        let mut tag = [0u8; TAG_HEADER_LEN];
        if reader.read_exact(&mut tag).is_err() {
            break;
        }
        let kind = tag[0] & 0x1f;
        let data_size = u32::from_be_bytes([0, tag[1], tag[2], tag[3]]) as usize;
        let total = TAG_HEADER_LEN + data_size + TAG_TRAILER_LEN;
        if total as u64 > file_len.saturating_sub(pos) {
            break;
        }
        let dts_ms = u32::from_be_bytes([tag[7], tag[4], tag[5], tag[6]]);
        let payload_pos = pos + TAG_HEADER_LEN as u64;

        match kind {
            9 => parse_video_tag(reader, payload_pos, data_size, dts_ms, &mut index)?,
            8 => parse_audio_tag(reader, payload_pos, data_size, dts_ms, &mut index)?,
            _ => {
                reader.seek(SeekFrom::Start(payload_pos + data_size as u64)).map_err(|_| "跳过 FLV 标签失败")?;
            }
        }
        pos += total as u64;
        reader.seek(SeekFrom::Start(pos)).map_err(|_| "推进 FLV 标签失败")?;
    }
    Ok(index)
}

fn parse_video_tag<R: Read + Seek>(
    reader: &mut R,
    payload_pos: u64,
    data_size: usize,
    dts_ms: u32,
    index: &mut FlvIndex,
) -> Result<(), String> {
    if data_size < 5 {
        return Ok(());
    }
    let mut head = [0u8; 8];
    let head_len = head.len().min(data_size);
    reader.read_exact(&mut head[..head_len]).map_err(|_| "读取 FLV 视频头失败")?;
    let first = head[0];

    if first & 0x80 != 0 {
        // Enhanced FLV video (exHeader)
        let keyframe = ((first >> 4) & 0x07) == 1;
        let pkt_type = first & 0x0f;
        let fourcc = &head[1..5];
        let is_avc = fourcc == b"avc1";
        let is_hevc = fourcc == b"hvc1";
        if !is_avc && !is_hevc {
            return Ok(());
        }
        if pkt_type == 0 {
            let cfg = read_slice(reader, payload_pos + 5, data_size - 5)?;
            if !cfg.is_empty() && cfg.len() <= MAX_CONFIG_BYTES {
                index.video_codec = Some(if is_avc { VideoCodec::Avc(cfg) } else { VideoCodec::Hevc(cfg) });
            }
        } else if pkt_type == 1 && data_size > 8 {
            let cts = signed_i24(head[5], head[6], head[7]);
            let len = (data_size - 8) as u32;
            index.video.push(Sample { file_offset: payload_pos + 8, size: len, dts_ms, cts_ms: cts, keyframe });
        } else if pkt_type == 3 && data_size > 5 {
            let len = (data_size - 5) as u32;
            index.video.push(Sample { file_offset: payload_pos + 5, size: len, dts_ms, cts_ms: 0, keyframe });
        }
        return Ok(());
    }

    let keyframe = ((first >> 4) & 0x0f) == 1;
    let codec_id = first & 0x0f;
    if codec_id != 7 && codec_id != 12 {
        return Ok(());
    }
    let pkt_type = head[1];
    let cts = signed_i24(head[2], head[3], head[4]);
    if pkt_type == 0 {
        let cfg = read_slice(reader, payload_pos + 5, data_size - 5)?;
        if !cfg.is_empty() && cfg.len() <= MAX_CONFIG_BYTES {
            index.video_codec = Some(if codec_id == 7 { VideoCodec::Avc(cfg) } else { VideoCodec::Hevc(cfg) });
        }
    } else if pkt_type == 1 && data_size > 5 {
        let len = (data_size - 5) as u32;
        index.video.push(Sample { file_offset: payload_pos + 5, size: len, dts_ms, cts_ms: cts, keyframe });
    }
    Ok(())
}

fn parse_audio_tag<R: Read + Seek>(
    reader: &mut R,
    payload_pos: u64,
    data_size: usize,
    dts_ms: u32,
    index: &mut FlvIndex,
) -> Result<(), String> {
    if data_size < 2 {
        return Ok(());
    }
    let mut head = [0u8; 5];
    let head_len = head.len().min(data_size);
    reader.read_exact(&mut head[..head_len]).map_err(|_| "读取 FLV 音频头失败")?;
    let sound_format = head[0] >> 4;
    if sound_format == 10 {
        if head[1] == 0 {
            let asc = read_slice(reader, payload_pos + 2, data_size - 2)?;
            if !asc.is_empty() && asc.len() <= MAX_CONFIG_BYTES {
                index.audio_config = Some(asc);
            }
        } else if head[1] == 1 && data_size > 2 {
            index.audio.push(Sample {
                file_offset: payload_pos + 2,
                size: (data_size - 2) as u32,
                dts_ms,
                cts_ms: 0,
                keyframe: true,
            });
        }
    } else if sound_format == 9 && data_size >= 5 && &head[1..5] == b"mp4a" {
        let pkt_type = head[0] & 0x0f;
        if pkt_type == 0 {
            let asc = read_slice(reader, payload_pos + 5, data_size - 5)?;
            if !asc.is_empty() && asc.len() <= MAX_CONFIG_BYTES {
                index.audio_config = Some(asc);
            }
        } else if pkt_type == 1 && data_size > 5 {
            index.audio.push(Sample {
                file_offset: payload_pos + 5,
                size: (data_size - 5) as u32,
                dts_ms,
                cts_ms: 0,
                keyframe: true,
            });
        }
    }
    Ok(())
}

fn read_slice<R: Read + Seek>(reader: &mut R, offset: u64, len: usize) -> Result<Vec<u8>, String> {
    if len == 0 {
        return Ok(Vec::new());
    }
    let bounded = len.min(MAX_CONFIG_BYTES);
    reader.seek(SeekFrom::Start(offset)).map_err(|_| "定位解码配置头失败")?;
    let mut buf = vec![0u8; bounded];
    reader.read_exact(&mut buf).map_err(|_| "读取解码配置头失败")?;
    Ok(buf)
}

fn signed_i24(a: u8, b: u8, c: u8) -> i32 {
    let raw = ((a as u32) << 16) | ((b as u32) << 8) | (c as u32);
    if raw & 0x0080_0000 != 0 { (raw | 0xff00_0000) as i32 } else { raw as i32 }
}

fn normalize_timestamps(index: &mut FlvIndex) {
    let min_v = index.video.first().map(|s| s.dts_ms);
    let min_a = index.audio.first().map(|s| s.dts_ms);
    let origin = match (min_v, min_a) {
        (Some(v), Some(a)) => v.min(a),
        (Some(v), None) => v,
        (None, Some(a)) => a,
        (None, None) => 0,
    };
    for s in &mut index.video { s.dts_ms = s.dts_ms.saturating_sub(origin); }
    for s in &mut index.audio { s.dts_ms = s.dts_ms.saturating_sub(origin); }
}

fn write_faststart_mp4<R: Read + Seek>(
    reader: &mut R,
    index: &FlvIndex,
    duration_ms: u32,
    output: &Path,
) -> Result<(), String> {
    let ftyp = mp4::build_ftyp();
    let placeholder_moov = mp4::build_moov(index, duration_ms, 0)?;
    let data_start = (ftyp.len() + placeholder_moov.len() + 16) as u64;
    let moov = mp4::build_moov(index, duration_ms, data_start)?;
    if moov.len() != placeholder_moov.len() {
        return Err("MP4 索引块大小计算不一致".into());
    }
    let payload_total: u64 = index.video.iter().chain(index.audio.iter()).map(|s| u64::from(s.size)).sum();
    let mdat_size = payload_total.checked_add(16).ok_or("MP4 媒体体积溢出")?;

    let part = output.with_extension("mp4.part");
    if let Some(parent) = output.parent() {
        fs::create_dir_all(parent).map_err(|_| "无法创建转封装缓存目录")?;
    }
    let write_res = (|| -> Result<(), String> {
        let file = OpenOptions::new().create(true).truncate(true).write(true).open(&part)
            .map_err(|_| "无法创建 MP4 临时缓存文件")?;
        let mut out = BufWriter::with_capacity(131_072, file);
        out.write_all(&ftyp).map_err(|_| "写入 MP4 文件头失败")?;
        out.write_all(&moov).map_err(|_| "写入 MP4 索引失败")?;
        out.write_all(&[0, 0, 0, 1, b'm', b'd', b'a', b't']).map_err(|_| "写入 MP4 数据头失败")?;
        out.write_all(&mdat_size.to_be_bytes()).map_err(|_| "写入 MP4 数据长度失败")?;
        let mut copy_buf = vec![0u8; 65_536];
        for s in index.video.iter().chain(index.audio.iter()) {
            reader.seek(SeekFrom::Start(s.file_offset)).map_err(|_| "定位 FLV 帧数据失败")?;
            let mut rem = s.size as usize;
            while rem > 0 {
                let n = rem.min(copy_buf.len());
                reader.read_exact(&mut copy_buf[..n]).map_err(|_| "读取 FLV 帧数据失败")?;
                out.write_all(&copy_buf[..n]).map_err(|_| "写入 MP4 帧数据失败")?;
                rem -= n;
            }
        }
        out.flush().map_err(|_| "刷新 MP4 缓存失败")?;
        out.get_ref().sync_all().map_err(|_| "落盘 MP4 缓存失败")?;
        Ok(())
    })();
    if let Err(err) = write_res {
        let _ = fs::remove_file(&part);
        return Err(err);
    }
    if fs::rename(&part, output).is_err() {
        let _ = fs::remove_file(&part);
        return Err("发布转封装 MP4 缓存失败".into());
    }
    Ok(())
}
