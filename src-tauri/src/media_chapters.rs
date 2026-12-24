//! 纯 Rust 本地视频容器内嵌章节解析器（支持 MKV / WebM 与 MP4 / M4V / MOV）。
//!
//! 设计约束（AGENTS.md §6 §7 §8）：
//! - 零外部进程依赖（不调用 FFprobe / FFmpeg），毫秒级按需定位读取，不加载整部视频；
//! - 严格限制读取字节数、箱体/元素迭代次数与章节上限，对截断、损坏或畸形文件安全返回空列表，绝不 panic；
//! - 完整支持：
//!   1. Matroska / WebM（EBML `SeekHead` 直达 `Chapters` 或顶层扫描 `EditionEntry -> ChapterAtom`）；
//!   2. MP4 / M4V / MOV Nero 章节（`moov -> udta -> chpl`，FFmpeg / yt-dlp / HandBrake 常用）；
//!   3. MP4 / MOV QuickTime 文本章节轨（`tref -> chap` + `stts / stsz / stsc / stco / co64`）。

use serde::Serialize;
use std::fs::File;
use std::io::{Read, Seek, SeekFrom};
use std::path::Path;

const MAX_CHAPTERS: usize = 256;
const MAX_CHAPTER_PAYLOAD_BYTES: usize = 2 * 1024 * 1024;
const MAX_MOOV_BYTES: usize = 16 * 1024 * 1024;
const MAX_TOP_LEVEL_ELEMENTS: usize = 256;
const MAX_CHAPTER_TITLE_BYTES: usize = 512;

/// 单个容器内嵌章节条目（时间单位：秒）。
#[derive(Debug, Clone, Serialize, PartialEq)]
pub struct MediaChapter {
    pub title: String,
    pub start_seconds: f64,
    pub end_seconds: Option<f64>,
}

/// 读取本地视频文件的内嵌章节列表；无章节、格式不支持或文件异常时返回空列表。
pub fn read_chapters_from_path(path: &Path) -> Result<Vec<MediaChapter>, String> {
    if !path.is_file() {
        return Ok(Vec::new());
    }
    let mut file = File::open(path).map_err(|e| format!("无法打开视频文件读取章节：{e}"))?;
    let file_len = file
        .metadata()
        .map_err(|e| format!("无法读取视频文件大小：{e}"))?
        .len();
    if file_len < 16 {
        return Ok(Vec::new());
    }

    let mut head = [0u8; 16];
    if file.read_exact(&mut head).is_err() {
        return Ok(Vec::new());
    }
    if file.seek(SeekFrom::Start(0)).is_err() {
        return Ok(Vec::new());
    }

    let mut chapters = if head.starts_with(&[0x1A, 0x45, 0xDF, 0xA3]) {
        parse_mkv_chapters(&mut file, file_len)
    } else if looks_like_mp4(&head) {
        parse_mp4_chapters(&mut file, file_len)
    } else {
        Vec::new()
    };

    finalize_chapters(&mut chapters);
    Ok(chapters)
}

fn looks_like_mp4(head: &[u8; 16]) -> bool {
    matches!(
        &head[4..8],
        b"ftyp" | b"moov" | b"mdat" | b"free" | b"skip" | b"wide" | b"pnot"
    )
}

fn finalize_chapters(chapters: &mut Vec<MediaChapter>) {
    chapters.retain(|c| c.start_seconds.is_finite() && c.start_seconds >= 0.0);
    chapters.sort_by(|a, b| a.start_seconds.total_cmp(&b.start_seconds));
    chapters.truncate(MAX_CHAPTERS);

    for i in 0..chapters.len() {
        if chapters[i].end_seconds.is_none() {
            if let Some(next) = chapters.get(i + 1) {
                if next.start_seconds > chapters[i].start_seconds {
                    chapters[i].end_seconds = Some(next.start_seconds);
                }
            }
        } else if let Some(end) = chapters[i].end_seconds {
            if !end.is_finite() || end <= chapters[i].start_seconds {
                chapters[i].end_seconds = None;
            }
        }
    }
}

// ============================================================================
// 1. Matroska / WebM (EBML) 章节解析
// ============================================================================

const EBML_SEGMENT_ID: u32 = 0x18538067;
const EBML_SEEK_HEAD_ID: u32 = 0x114D9B74;
const EBML_SEEK_ID: u32 = 0x4DBB;
const EBML_SEEK_TARGET_ID: u32 = 0x53AB;
const EBML_SEEK_POS_ID: u32 = 0x53AC;
const EBML_CHAPTERS_ID: u32 = 0x1043A770;
const EBML_CLUSTER_ID: u32 = 0x1F43B675;
const EBML_EDITION_ENTRY_ID: u32 = 0x45B9;
const EBML_EDITION_DEFAULT_ID: u32 = 0x45DB;
const EBML_CHAPTER_ATOM_ID: u32 = 0xB6;
const EBML_CHAPTER_TIME_START_ID: u32 = 0x91;
const EBML_CHAPTER_TIME_END_ID: u32 = 0x92;
const EBML_CHAPTER_HIDDEN_ID: u32 = 0x98;
const EBML_CHAPTER_DISPLAY_ID: u32 = 0x80;
const EBML_CHAP_STRING_ID: u32 = 0x85;

fn read_vint_id_file(file: &mut File, pos: &mut u64, end: u64) -> Option<u32> {
    if *pos >= end {
        return None;
    }
    let mut first = [0u8; 1];
    file.read_exact(&mut first).ok()?;
    let b0 = first[0];
    if b0 == 0 {
        return None;
    }
    let len = b0.leading_zeros() as usize + 1;
    if len > 4 || *pos + len as u64 > end {
        return None;
    }
    let mut val = u32::from(b0);
    if len > 1 {
        let mut rest = [0u8; 3];
        file.read_exact(&mut rest[..len - 1]).ok()?;
        for &b in &rest[..len - 1] {
            val = (val << 8) | u32::from(b);
        }
    }
    *pos += len as u64;
    Some(val)
}

fn read_vint_size_file(file: &mut File, pos: &mut u64, end: u64) -> Option<Option<u64>> {
    if *pos >= end {
        return None;
    }
    let mut first = [0u8; 1];
    file.read_exact(&mut first).ok()?;
    let b0 = first[0];
    if b0 == 0 {
        return None;
    }
    let len = b0.leading_zeros() as usize + 1;
    if len > 8 || *pos + len as u64 > end {
        return None;
    }
    let mask = if len == 8 { 0u8 } else { (1u8 << (8 - len)) - 1 };
    let mut val = u64::from(b0 & mask);
    let mut all_ones = (b0 & mask) == mask;
    if len > 1 {
        let mut rest = [0u8; 7];
        file.read_exact(&mut rest[..len - 1]).ok()?;
        for &b in &rest[..len - 1] {
            if b != 0xFF {
                all_ones = false;
            }
            val = (val << 8) | u64::from(b);
        }
    }
    *pos += len as u64;
    if all_ones {
        Some(None) // unknown streaming size
    } else {
        Some(Some(val))
    }
}

fn read_vint_id_slice(buf: &[u8], pos: &mut usize) -> Option<u32> {
    let b0 = *buf.get(*pos)?;
    if b0 == 0 {
        return None;
    }
    let len = b0.leading_zeros() as usize + 1;
    if len > 4 || *pos + len > buf.len() {
        return None;
    }
    let mut val = u32::from(b0);
    for &b in &buf[*pos + 1..*pos + len] {
        val = (val << 8) | u32::from(b);
    }
    *pos += len;
    Some(val)
}

fn read_vint_size_slice(buf: &[u8], pos: &mut usize) -> Option<Option<usize>> {
    let b0 = *buf.get(*pos)?;
    if b0 == 0 {
        return None;
    }
    let len = b0.leading_zeros() as usize + 1;
    if len > 8 || *pos + len > buf.len() {
        return None;
    }
    let mask = if len == 8 { 0u8 } else { (1u8 << (8 - len)) - 1 };
    let mut val = u64::from(b0 & mask);
    let mut all_ones = (b0 & mask) == mask;
    for &b in &buf[*pos + 1..*pos + len] {
        if b != 0xFF {
            all_ones = false;
        }
        val = (val << 8) | u64::from(b);
    }
    *pos += len;
    if all_ones {
        Some(None)
    } else {
        Some(usize::try_from(val).ok())
    }
}

fn read_ebml_uint(bytes: &[u8]) -> Option<u64> {
    if bytes.is_empty() || bytes.len() > 8 {
        return None;
    }
    let mut val = 0u64;
    for &b in bytes {
        val = (val << 8) | u64::from(b);
    }
    Some(val)
}

fn parse_mkv_chapters(file: &mut File, file_len: u64) -> Vec<MediaChapter> {
    let mut pos = 0u64;
    let mut seg_data_start = None;
    let mut seg_end = file_len;

    for _ in 0..16 {
        let Some(id) = read_vint_id_file(file, &mut pos, file_len) else {
            break;
        };
        let Some(size_opt) = read_vint_size_file(file, &mut pos, file_len) else {
            break;
        };
        if id == EBML_SEGMENT_ID {
            seg_data_start = Some(pos);
            if let Some(sz) = size_opt {
                seg_end = pos.saturating_add(sz).min(file_len);
            }
            break;
        }
        let Some(sz) = size_opt else {
            break;
        };
        pos = pos.saturating_add(sz);
        if pos >= file_len || file.seek(SeekFrom::Start(pos)).is_err() {
            break;
        }
    }

    let Some(segment_start) = seg_data_start else {
        return Vec::new();
    };

    let mut seek_targets: Vec<u64> = Vec::new();
    let mut seek_head_targets: Vec<u64> = Vec::new();
    let mut cur = segment_start;

    // 扫描 Segment 头部顶层元素（遇到首个 Cluster 即停，避免遍历整部大文件）
    for _ in 0..MAX_TOP_LEVEL_ELEMENTS {
        if cur >= seg_end || file.seek(SeekFrom::Start(cur)).is_err() {
            break;
        }
        let Some(id) = read_vint_id_file(file, &mut cur, seg_end) else {
            break;
        };
        let Some(size_opt) = read_vint_size_file(file, &mut cur, seg_end) else {
            break;
        };
        if id == EBML_CLUSTER_ID {
            break;
        }
        let Some(sz) = size_opt else {
            break;
        };
        let elem_end = cur.saturating_add(sz).min(seg_end);

        if id == EBML_CHAPTERS_ID && sz <= MAX_CHAPTER_PAYLOAD_BYTES as u64 {
            let mut buf = vec![0u8; sz as usize];
            if file.read_exact(&mut buf).is_ok() {
                let parsed = parse_ebml_chapters_payload(&buf);
                if !parsed.is_empty() {
                    return parsed;
                }
            }
        } else if id == EBML_SEEK_HEAD_ID && sz <= 256 * 1024 {
            let mut buf = vec![0u8; sz as usize];
            if file.read_exact(&mut buf).is_ok() {
                collect_seek_head_entries(&buf, &mut seek_targets, &mut seek_head_targets);
            }
        }
        cur = elem_end;
    }

    // 处理链式二级 SeekHead（部分 MKV 混流器将 Chapters 放在文件末尾，由尾部 SeekHead 索引）
    let mut visited_heads = 0usize;
    while let Some(rel_pos) = seek_head_targets.pop() {
        if visited_heads >= 4 || !seek_targets.is_empty() {
            break;
        }
        visited_heads += 1;
        let abs = segment_start.saturating_add(rel_pos);
        if abs >= seg_end || file.seek(SeekFrom::Start(abs)).is_err() {
            continue;
        }
        let mut head_pos = abs;
        let Some(id) = read_vint_id_file(file, &mut head_pos, seg_end) else {
            continue;
        };
        let Some(Some(sz)) = read_vint_size_file(file, &mut head_pos, seg_end) else {
            continue;
        };
        if id == EBML_SEEK_HEAD_ID && sz <= 256 * 1024 {
            let mut buf = vec![0u8; sz as usize];
            if file.read_exact(&mut buf).is_ok() {
                collect_seek_head_entries(&buf, &mut seek_targets, &mut seek_head_targets);
            }
        }
    }

    // 沿 SeekHead 直接定位到 Chapters 元素
    for rel_pos in seek_targets.into_iter().take(4) {
        let abs = segment_start.saturating_add(rel_pos);
        if abs >= seg_end || file.seek(SeekFrom::Start(abs)).is_err() {
            continue;
        }
        let mut chap_pos = abs;
        let Some(id) = read_vint_id_file(file, &mut chap_pos, seg_end) else {
            continue;
        };
        let Some(Some(sz)) = read_vint_size_file(file, &mut chap_pos, seg_end) else {
            continue;
        };
        if id == EBML_CHAPTERS_ID && sz <= MAX_CHAPTER_PAYLOAD_BYTES as u64 {
            let mut buf = vec![0u8; sz as usize];
            if file.read_exact(&mut buf).is_ok() {
                let parsed = parse_ebml_chapters_payload(&buf);
                if !parsed.is_empty() {
                    return parsed;
                }
            }
        }
    }

    Vec::new()
}

fn collect_seek_head_entries(
    buf: &[u8],
    chapter_positions: &mut Vec<u64>,
    seek_head_positions: &mut Vec<u64>,
) {
    let mut pos = 0usize;
    while pos < buf.len() {
        let Some(id) = read_vint_id_slice(buf, &mut pos) else {
            break;
        };
        let Some(Some(sz)) = read_vint_size_slice(buf, &mut pos) else {
            break;
        };
        let end = pos.saturating_add(sz).min(buf.len());
        if id == EBML_SEEK_ID {
            let mut inner = pos;
            let mut target_id: Option<u32> = None;
            let mut target_pos: Option<u64> = None;
            while inner < end {
                let Some(sub_id) = read_vint_id_slice(buf, &mut inner) else {
                    break;
                };
                let Some(Some(sub_sz)) = read_vint_size_slice(buf, &mut inner) else {
                    break;
                };
                let sub_end = inner.saturating_add(sub_sz).min(end);
                let data = &buf[inner..sub_end];
                if sub_id == EBML_SEEK_TARGET_ID && data.len() <= 4 {
                    if let Some(v) = read_ebml_uint(data) {
                        target_id = Some(v as u32);
                    }
                } else if sub_id == EBML_SEEK_POS_ID {
                    target_pos = read_ebml_uint(data);
                }
                inner = sub_end;
            }
            if let (Some(tid), Some(tpos)) = (target_id, target_pos) {
                if tid == EBML_CHAPTERS_ID {
                    chapter_positions.push(tpos);
                } else if tid == EBML_SEEK_HEAD_ID {
                    seek_head_positions.push(tpos);
                }
            }
        }
        pos = end;
    }
}

fn parse_ebml_chapters_payload(buf: &[u8]) -> Vec<MediaChapter> {
    let mut pos = 0usize;
    let mut fallback: Option<Vec<MediaChapter>> = None;

    while pos < buf.len() {
        let Some(id) = read_vint_id_slice(buf, &mut pos) else {
            break;
        };
        let Some(Some(sz)) = read_vint_size_slice(buf, &mut pos) else {
            break;
        };
        let end = pos.saturating_add(sz).min(buf.len());
        if id == EBML_EDITION_ENTRY_ID {
            let (is_default, atoms) = parse_edition_entry(&buf[pos..end]);
            if !atoms.is_empty() {
                if is_default {
                    return atoms;
                }
                if fallback.is_none() {
                    fallback = Some(atoms);
                }
            }
        }
        pos = end;
    }

    fallback.unwrap_or_default()
}

fn parse_edition_entry(buf: &[u8]) -> (bool, Vec<MediaChapter>) {
    let mut pos = 0usize;
    let mut is_default = false;
    let mut chapters = Vec::new();

    while pos < buf.len() && chapters.len() < MAX_CHAPTERS {
        let Some(id) = read_vint_id_slice(buf, &mut pos) else {
            break;
        };
        let Some(Some(sz)) = read_vint_size_slice(buf, &mut pos) else {
            break;
        };
        let end = pos.saturating_add(sz).min(buf.len());
        let data = &buf[pos..end];
        if id == EBML_EDITION_DEFAULT_ID {
            is_default = read_ebml_uint(data).is_some_and(|v| v != 0);
        } else if id == EBML_CHAPTER_ATOM_ID {
            if let Some(chapter) = parse_chapter_atom(data) {
                chapters.push(chapter);
            }
        }
        pos = end;
    }

    (is_default, chapters)
}

fn parse_chapter_atom(buf: &[u8]) -> Option<MediaChapter> {
    let mut pos = 0usize;
    let mut start_ns: Option<u64> = None;
    let mut end_ns: Option<u64> = None;
    let mut hidden = false;
    let mut title: Option<String> = None;

    while pos < buf.len() {
        let id = read_vint_id_slice(buf, &mut pos)?;
        let sz = read_vint_size_slice(buf, &mut pos)??;
        let end = pos.saturating_add(sz).min(buf.len());
        let data = &buf[pos..end];
        match id {
            EBML_CHAPTER_TIME_START_ID => start_ns = read_ebml_uint(data),
            EBML_CHAPTER_TIME_END_ID => end_ns = read_ebml_uint(data),
            EBML_CHAPTER_HIDDEN_ID => hidden = read_ebml_uint(data).is_some_and(|v| v != 0),
            EBML_CHAPTER_DISPLAY_ID if title.is_none() => {
                title = parse_chapter_display(data);
            }
            _ => {}
        }
        pos = end;
    }

    if hidden {
        return None;
    }
    let start_seconds = start_ns? as f64 / 1_000_000_000.0;
    let end_seconds = end_ns.map(|ns| ns as f64 / 1_000_000_000.0);
    Some(MediaChapter {
        title: title.unwrap_or_default(),
        start_seconds,
        end_seconds,
    })
}

fn parse_chapter_display(buf: &[u8]) -> Option<String> {
    let mut pos = 0usize;
    while pos < buf.len() {
        let id = read_vint_id_slice(buf, &mut pos)?;
        let sz = read_vint_size_slice(buf, &mut pos)??;
        let end = pos.saturating_add(sz).min(buf.len());
        if id == EBML_CHAP_STRING_ID {
            let slice = &buf[pos..end.min(pos + MAX_CHAPTER_TITLE_BYTES)];
            let text = String::from_utf8_lossy(slice).trim().to_string();
            if !text.is_empty() {
                return Some(text);
            }
        }
        pos = end;
    }
    None
}

// ============================================================================
// 2. MP4 / M4V / MOV (ISOBMFF) 章节解析
// ============================================================================

fn parse_mp4_chapters(file: &mut File, file_len: u64) -> Vec<MediaChapter> {
    let Some(moov) = read_top_level_box(file, file_len, *b"moov", MAX_MOOV_BYTES) else {
        return Vec::new();
    };

    // 1. 优先解析 Nero 章节（moov -> udta -> chpl）
    for (fourcc, udta) in iter_mp4_boxes(&moov) {
        if fourcc == *b"udta" {
            for (sub_cc, payload) in iter_mp4_boxes(udta) {
                if sub_cc == *b"chpl" {
                    let nero = parse_chpl_box(payload);
                    if !nero.is_empty() {
                        return nero;
                    }
                }
            }
        }
    }

    // 2. 次选解析 QuickTime / Apple 文本章节轨（tref -> chap）
    parse_quicktime_chap_track(file, file_len, &moov)
}

fn read_top_level_box(
    file: &mut File,
    file_len: u64,
    target: [u8; 4],
    max_bytes: usize,
) -> Option<Vec<u8>> {
    let mut pos = 0u64;
    for _ in 0..MAX_TOP_LEVEL_ELEMENTS {
        if pos + 8 > file_len || file.seek(SeekFrom::Start(pos)).is_err() {
            break;
        }
        let mut header = [0u8; 8];
        file.read_exact(&mut header).ok()?;
        let size32 = u32::from_be_bytes([header[0], header[1], header[2], header[3]]);
        let fourcc = [header[4], header[5], header[6], header[7]];
        let (box_size, header_len) = if size32 == 1 {
            if pos + 16 > file_len {
                break;
            }
            let mut ext = [0u8; 8];
            file.read_exact(&mut ext).ok()?;
            let sz = u64::from_be_bytes(ext);
            if sz < 16 {
                break;
            }
            (sz, 16u64)
        } else if size32 == 0 {
            (file_len - pos, 8u64)
        } else if size32 < 8 {
            break;
        } else {
            (u64::from(size32), 8u64)
        };

        let payload_len = box_size.saturating_sub(header_len);
        if fourcc == target {
            if payload_len > max_bytes as u64 || pos + box_size > file_len {
                return None;
            }
            let mut buf = vec![0u8; payload_len as usize];
            file.read_exact(&mut buf).ok()?;
            return Some(buf);
        }

        pos = pos.saturating_add(box_size);
    }
    None
}

fn iter_mp4_boxes(buf: &[u8]) -> Vec<([u8; 4], &[u8])> {
    let mut out = Vec::new();
    let mut pos = 0usize;
    while pos + 8 <= buf.len() {
        let size32 = u32::from_be_bytes([buf[pos], buf[pos + 1], buf[pos + 2], buf[pos + 3]]);
        let fourcc = [buf[pos + 4], buf[pos + 5], buf[pos + 6], buf[pos + 7]];
        let (box_size, header_len) = if size32 == 1 {
            if pos + 16 > buf.len() {
                break;
            }
            let sz = u64::from_be_bytes([
                buf[pos + 8],
                buf[pos + 9],
                buf[pos + 10],
                buf[pos + 11],
                buf[pos + 12],
                buf[pos + 13],
                buf[pos + 14],
                buf[pos + 15],
            ]);
            let Ok(sz_usize) = usize::try_from(sz) else {
                break;
            };
            if sz_usize < 16 {
                break;
            }
            (sz_usize, 16usize)
        } else if size32 == 0 {
            (buf.len() - pos, 8usize)
        } else if size32 < 8 {
            break;
        } else {
            (size32 as usize, 8usize)
        };
        let end = pos.saturating_add(box_size).min(buf.len());
        if end < pos + header_len {
            break;
        }
        out.push((fourcc, &buf[pos + header_len..end]));
        if end == pos {
            break;
        }
        pos = end;
    }
    out
}

fn parse_chpl_box(payload: &[u8]) -> Vec<MediaChapter> {
    if payload.len() < 5 {
        return Vec::new();
    }
    let version = payload[0];
    let (count, mut pos) = if version == 1 {
        if payload.len() < 12 {
            return Vec::new();
        }
        // FullBox header (4B) + reserved (4B) + entry_count (4B)
        let cnt = u32::from_be_bytes([payload[8], payload[9], payload[10], payload[11]]) as usize;
        (cnt, 12usize)
    } else {
        // version 0: FullBox header (4B) + entry_count (1B)
        (usize::from(payload[4]), 5usize)
    };

    let mut chapters = Vec::new();
    for _ in 0..count.min(MAX_CHAPTERS) {
        if pos + 9 > payload.len() {
            break;
        }
        let ts_100ns = u64::from_be_bytes([
            payload[pos],
            payload[pos + 1],
            payload[pos + 2],
            payload[pos + 3],
            payload[pos + 4],
            payload[pos + 5],
            payload[pos + 6],
            payload[pos + 7],
        ]);
        let title_len = usize::from(payload[pos + 8]);
        pos += 9;
        if pos + title_len > payload.len() {
            break;
        }
        let title = String::from_utf8_lossy(&payload[pos..pos + title_len])
            .trim()
            .to_string();
        pos += title_len;
        chapters.push(MediaChapter {
            title,
            start_seconds: ts_100ns as f64 / 10_000_000.0,
            end_seconds: None,
        });
    }
    chapters
}

fn parse_quicktime_chap_track(file: &mut File, file_len: u64, moov: &[u8]) -> Vec<MediaChapter> {
    let mut chap_track_id: Option<u32> = None;
    let mut traks: Vec<&[u8]> = Vec::new();

    for (fourcc, payload) in iter_mp4_boxes(moov) {
        if fourcc == *b"trak" {
            traks.push(payload);
            if chap_track_id.is_none() {
                for (sub_cc, sub_data) in iter_mp4_boxes(payload) {
                    if sub_cc == *b"tref" {
                        for (ref_cc, ref_data) in iter_mp4_boxes(sub_data) {
                            if ref_cc == *b"chap" && ref_data.len() >= 4 {
                                chap_track_id = Some(u32::from_be_bytes([
                                    ref_data[0],
                                    ref_data[1],
                                    ref_data[2],
                                    ref_data[3],
                                ]));
                            }
                        }
                    }
                }
            }
        }
    }

    let Some(target_id) = chap_track_id else {
        return Vec::new();
    };

    let Some(chap_trak) = traks.into_iter().find(|t| parse_tkhd_id(t) == Some(target_id)) else {
        return Vec::new();
    };

    let Some(mdia) = find_box(chap_trak, *b"mdia") else {
        return Vec::new();
    };
    let timescale = find_box(mdia, *b"mdhd")
        .and_then(parse_mdhd_timescale)
        .filter(|&ts| ts > 0)
        .unwrap_or(1000);
    let Some(minf) = find_box(mdia, *b"minf") else {
        return Vec::new();
    };
    let Some(stbl) = find_box(minf, *b"stbl") else {
        return Vec::new();
    };

    let durations = find_box(stbl, *b"stts")
        .map(parse_stts)
        .unwrap_or_default();
    let sample_sizes = find_box(stbl, *b"stsz")
        .map(parse_stsz)
        .unwrap_or_default();
    let chunk_offsets = find_box(stbl, *b"stco")
        .map(parse_stco)
        .or_else(|| find_box(stbl, *b"co64").map(parse_co64))
        .unwrap_or_default();
    let stsc = find_box(stbl, *b"stsc")
        .map(parse_stsc)
        .unwrap_or_default();

    let sample_count = durations.len().min(sample_sizes.len()).min(MAX_CHAPTERS);
    if sample_count == 0 || chunk_offsets.is_empty() {
        return Vec::new();
    }

    let sample_offsets = resolve_sample_offsets(&sample_sizes[..sample_count], &chunk_offsets, &stsc);
    let mut chapters = Vec::with_capacity(sample_count);
    let mut cur_ticks = 0u64;

    for i in 0..sample_count {
        let start_seconds = cur_ticks as f64 / f64::from(timescale);
        let dur_ticks = u64::from(durations[i]);
        cur_ticks = cur_ticks.saturating_add(dur_ticks);
        let end_seconds = if dur_ticks > 0 {
            Some(cur_ticks as f64 / f64::from(timescale))
        } else {
            None
        };

        let title = if let Some(&offset) = sample_offsets.get(i) {
            read_qt_text_sample(file, file_len, offset, sample_sizes[i]).unwrap_or_default()
        } else {
            String::new()
        };

        chapters.push(MediaChapter {
            title,
            start_seconds,
            end_seconds,
        });
    }

    chapters
}

fn find_box<'a>(parent: &'a [u8], target: [u8; 4]) -> Option<&'a [u8]> {
    iter_mp4_boxes(parent)
        .into_iter()
        .find(|(cc, _)| *cc == target)
        .map(|(_, data)| data)
}

fn parse_tkhd_id(trak: &[u8]) -> Option<u32> {
    let tkhd = find_box(trak, *b"tkhd")?;
    if tkhd.len() < 16 {
        return None;
    }
    let version = tkhd[0];
    let offset = if version == 1 { 20 } else { 12 };
    if tkhd.len() < offset + 4 {
        return None;
    }
    Some(u32::from_be_bytes([
        tkhd[offset],
        tkhd[offset + 1],
        tkhd[offset + 2],
        tkhd[offset + 3],
    ]))
}

fn parse_mdhd_timescale(mdhd: &[u8]) -> Option<u32> {
    if mdhd.len() < 16 {
        return None;
    }
    let version = mdhd[0];
    let offset = if version == 1 { 20 } else { 12 };
    if mdhd.len() < offset + 4 {
        return None;
    }
    Some(u32::from_be_bytes([
        mdhd[offset],
        mdhd[offset + 1],
        mdhd[offset + 2],
        mdhd[offset + 3],
    ]))
}

fn parse_stts(stts: &[u8]) -> Vec<u32> {
    if stts.len() < 8 {
        return Vec::new();
    }
    let entry_count = u32::from_be_bytes([stts[4], stts[5], stts[6], stts[7]]) as usize;
    let mut out = Vec::new();
    let mut pos = 8usize;
    for _ in 0..entry_count {
        if pos + 8 > stts.len() || out.len() >= MAX_CHAPTERS {
            break;
        }
        let count = u32::from_be_bytes([stts[pos], stts[pos + 1], stts[pos + 2], stts[pos + 3]]) as usize;
        let delta = u32::from_be_bytes([stts[pos + 4], stts[pos + 5], stts[pos + 6], stts[pos + 7]]);
        pos += 8;
        let take = count.min(MAX_CHAPTERS - out.len());
        out.extend(std::iter::repeat_n(delta, take));
    }
    out
}

fn parse_stsz(stsz: &[u8]) -> Vec<u32> {
    if stsz.len() < 12 {
        return Vec::new();
    }
    let default_size = u32::from_be_bytes([stsz[4], stsz[5], stsz[6], stsz[7]]);
    let count = u32::from_be_bytes([stsz[8], stsz[9], stsz[10], stsz[11]]) as usize;
    let capped = count.min(MAX_CHAPTERS);
    if default_size != 0 {
        return vec![default_size; capped];
    }
    let mut out = Vec::with_capacity(capped);
    let mut pos = 12usize;
    for _ in 0..capped {
        if pos + 4 > stsz.len() {
            break;
        }
        out.push(u32::from_be_bytes([
            stsz[pos],
            stsz[pos + 1],
            stsz[pos + 2],
            stsz[pos + 3],
        ]));
        pos += 4;
    }
    out
}

fn parse_stco(stco: &[u8]) -> Vec<u64> {
    if stco.len() < 8 {
        return Vec::new();
    }
    let count = u32::from_be_bytes([stco[4], stco[5], stco[6], stco[7]]) as usize;
    let capped = count.min(MAX_CHAPTERS);
    let mut out = Vec::with_capacity(capped);
    let mut pos = 8usize;
    for _ in 0..capped {
        if pos + 4 > stco.len() {
            break;
        }
        out.push(u64::from(u32::from_be_bytes([
            stco[pos],
            stco[pos + 1],
            stco[pos + 2],
            stco[pos + 3],
        ])));
        pos += 4;
    }
    out
}

fn parse_co64(co64: &[u8]) -> Vec<u64> {
    if co64.len() < 8 {
        return Vec::new();
    }
    let count = u32::from_be_bytes([co64[4], co64[5], co64[6], co64[7]]) as usize;
    let capped = count.min(MAX_CHAPTERS);
    let mut out = Vec::with_capacity(capped);
    let mut pos = 8usize;
    for _ in 0..capped {
        if pos + 8 > co64.len() {
            break;
        }
        out.push(u64::from_be_bytes([
            co64[pos],
            co64[pos + 1],
            co64[pos + 2],
            co64[pos + 3],
            co64[pos + 4],
            co64[pos + 5],
            co64[pos + 6],
            co64[pos + 7],
        ]));
        pos += 8;
    }
    out
}

fn parse_stsc(stsc: &[u8]) -> Vec<(u32, u32)> {
    if stsc.len() < 8 {
        return Vec::new();
    }
    let count = u32::from_be_bytes([stsc[4], stsc[5], stsc[6], stsc[7]]) as usize;
    let mut out = Vec::with_capacity(count.min(MAX_CHAPTERS));
    let mut pos = 8usize;
    for _ in 0..count.min(MAX_CHAPTERS) {
        if pos + 12 > stsc.len() {
            break;
        }
        let first_chunk = u32::from_be_bytes([stsc[pos], stsc[pos + 1], stsc[pos + 2], stsc[pos + 3]]);
        let samples_per_chunk =
            u32::from_be_bytes([stsc[pos + 4], stsc[pos + 5], stsc[pos + 6], stsc[pos + 7]]);
        pos += 12;
        if first_chunk >= 1 && samples_per_chunk >= 1 {
            out.push((first_chunk, samples_per_chunk));
        }
    }
    out
}

fn resolve_sample_offsets(
    sample_sizes: &[u32],
    chunk_offsets: &[u64],
    stsc: &[(u32, u32)],
) -> Vec<u64> {
    let mut offsets = Vec::with_capacity(sample_sizes.len());
    if stsc.is_empty() {
        for (i, &off) in chunk_offsets.iter().enumerate() {
            if i >= sample_sizes.len() {
                break;
            }
            offsets.push(off);
        }
        return offsets;
    }

    let mut sample_idx = 0usize;
    for (chunk_zero_idx, &chunk_base) in chunk_offsets.iter().enumerate() {
        let chunk_num = (chunk_zero_idx + 1) as u32;
        let samples_in_chunk = stsc
            .iter()
            .rev()
            .find(|(first, _)| chunk_num >= *first)
            .map(|(_, spc)| *spc as usize)
            .unwrap_or(1);
        let mut cur = chunk_base;
        for _ in 0..samples_in_chunk {
            if sample_idx >= sample_sizes.len() {
                return offsets;
            }
            offsets.push(cur);
            cur = cur.saturating_add(u64::from(sample_sizes[sample_idx]));
            sample_idx += 1;
        }
    }
    offsets
}

fn read_qt_text_sample(file: &mut File, file_len: u64, offset: u64, size: u32) -> Option<String> {
    if size < 2 || offset + u64::from(size) > file_len {
        return None;
    }
    let read_len = (size as usize).min(MAX_CHAPTER_TITLE_BYTES + 2);
    file.seek(SeekFrom::Start(offset)).ok()?;
    let mut buf = vec![0u8; read_len];
    file.read_exact(&mut buf).ok()?;
    let text_len = usize::from(u16::from_be_bytes([buf[0], buf[1]]));
    let end = (2 + text_len).min(buf.len());
    let text = String::from_utf8_lossy(&buf[2..end]).trim().to_string();
    Some(text)
}

#[cfg(test)]
mod tests {
    use super::*;

    fn ebml_vint_size(val: usize) -> Vec<u8> {
        if val < 0x7F {
            vec![0x80 | (val as u8)]
        } else if val < 0x3FFF {
            vec![0x40 | ((val >> 8) as u8), (val & 0xFF) as u8]
        } else {
            vec![
                0x20 | ((val >> 16) as u8),
                ((val >> 8) & 0xFF) as u8,
                (val & 0xFF) as u8,
            ]
        }
    }

    fn ebml_elem(id: &[u8], payload: &[u8]) -> Vec<u8> {
        let mut out = Vec::new();
        out.extend_from_slice(id);
        out.extend_from_slice(&ebml_vint_size(payload.len()));
        out.extend_from_slice(payload);
        out
    }

    fn mp4_box(fourcc: &[u8; 4], payload: &[u8]) -> Vec<u8> {
        let len = (8 + payload.len()) as u32;
        let mut out = Vec::with_capacity(len as usize);
        out.extend_from_slice(&len.to_be_bytes());
        out.extend_from_slice(fourcc);
        out.extend_from_slice(payload);
        out
    }

    #[test]
    fn parses_mkv_chapters_via_seek_head_after_cluster() {
        let atom1 = {
            let mut p = Vec::new();
            p.extend_from_slice(&ebml_elem(&[0x91], &(90_000_000_000u64).to_be_bytes()));
            p.extend_from_slice(&ebml_elem(&[0x92], &(180_000_000_000u64).to_be_bytes()));
            let disp = ebml_elem(&[0x85], "OP - 勇者".as_bytes());
            p.extend_from_slice(&ebml_elem(&[0x80], &disp));
            ebml_elem(&[0xB6], &p)
        };
        let atom2 = {
            let mut p = Vec::new();
            p.extend_from_slice(&ebml_elem(&[0x91], &(1320_000_000_000u64).to_be_bytes()));
            let disp = ebml_elem(&[0x85], "ED".as_bytes());
            p.extend_from_slice(&ebml_elem(&[0x80], &disp));
            ebml_elem(&[0xB6], &p)
        };
        let mut edition = Vec::new();
        edition.extend_from_slice(&ebml_elem(&[0x45, 0xDB], &[1]));
        edition.extend_from_slice(&atom1);
        edition.extend_from_slice(&atom2);
        let chapters_box = ebml_elem(&[0x10, 0x43, 0xA7, 0x70], &ebml_elem(&[0x45, 0xB9], &edition));

        let fake_cluster = ebml_elem(&[0x1F, 0x43, 0xB6, 0x75], &[0u8; 64]);

        // 构造带 SeekHead 指向 Cluster 之后 Chapters 的真实结构
        let dummy_seek = {
            let mut s = Vec::new();
            s.extend_from_slice(&ebml_elem(&[0x53, 0xAB], &[0x10, 0x43, 0xA7, 0x70]));
            s.extend_from_slice(&ebml_elem(&[0x53, 0xAC], &0u16.to_be_bytes()));
            ebml_elem(&[0x11, 0x4D, 0x9B, 0x74], &ebml_elem(&[0x4D, 0xBB], &s))
        };
        let chapters_rel_pos = (dummy_seek.len() + fake_cluster.len()) as u16;
        let seek_head = {
            let mut s = Vec::new();
            s.extend_from_slice(&ebml_elem(&[0x53, 0xAB], &[0x10, 0x43, 0xA7, 0x70]));
            s.extend_from_slice(&ebml_elem(&[0x53, 0xAC], &chapters_rel_pos.to_be_bytes()));
            ebml_elem(&[0x11, 0x4D, 0x9B, 0x74], &ebml_elem(&[0x4D, 0xBB], &s))
        };
        assert_eq!(seek_head.len(), dummy_seek.len());

        let mut seg_payload = Vec::new();
        seg_payload.extend_from_slice(&seek_head);
        seg_payload.extend_from_slice(&fake_cluster);
        seg_payload.extend_from_slice(&chapters_box);

        let mut mkv = Vec::new();
        mkv.extend_from_slice(&ebml_elem(&[0x1A, 0x45, 0xDF, 0xA3], &[0x42, 0x86, 0x81, 0x01]));
        mkv.extend_from_slice(&ebml_elem(&[0x18, 0x53, 0x80, 0x67], &seg_payload));

        let dir = tempfile::tempdir().unwrap();
        let path = dir.path().join("episode.mkv");
        std::fs::write(&path, mkv).unwrap();

        let chapters = read_chapters_from_path(&path).unwrap();
        assert_eq!(chapters.len(), 2);
        assert_eq!(chapters[0].title, "OP - 勇者");
        assert!((chapters[0].start_seconds - 90.0).abs() < 0.01);
        assert_eq!(chapters[0].end_seconds, Some(180.0));
        assert_eq!(chapters[1].title, "ED");
        assert!((chapters[1].start_seconds - 1320.0).abs() < 0.01);
    }

    #[test]
    fn parses_mp4_nero_chpl_chapters() {
        let mut chpl = Vec::new();
        chpl.extend_from_slice(&[1, 0, 0, 0]); // version=1, flags=0
        chpl.extend_from_slice(&0u32.to_be_bytes()); // reserved
        chpl.extend_from_slice(&3u32.to_be_bytes()); // count=3

        let entries: &[(u64, &str)] = &[
            (0, "Opening"),
            (88 * 10_000_000, "正片"),
            (1310 * 10_000_000, "片尾曲"),
        ];
        for (ts, title) in entries {
            chpl.extend_from_slice(&ts.to_be_bytes());
            let bytes = title.as_bytes();
            chpl.push(bytes.len() as u8);
            chpl.extend_from_slice(bytes);
        }

        let udta = mp4_box(b"udta", &mp4_box(b"chpl", &chpl));
        let moov = mp4_box(b"moov", &udta);
        let ftyp = mp4_box(b"ftyp", b"isom\0\0\x02\0isommp41");
        let mdat = mp4_box(b"mdat", &[0u8; 32]);

        let mut mp4 = Vec::new();
        mp4.extend_from_slice(&ftyp);
        mp4.extend_from_slice(&mdat);
        mp4.extend_from_slice(&moov);

        let dir = tempfile::tempdir().unwrap();
        let path = dir.path().join("episode.mp4");
        std::fs::write(&path, mp4).unwrap();

        let chapters = read_chapters_from_path(&path).unwrap();
        assert_eq!(chapters.len(), 3);
        assert_eq!(chapters[0].title, "Opening");
        assert_eq!(chapters[0].start_seconds, 0.0);
        assert_eq!(chapters[0].end_seconds, Some(88.0));
        assert_eq!(chapters[2].title, "片尾曲");
        assert_eq!(chapters[2].start_seconds, 1310.0);
    }

    #[test]
    fn malformed_or_plain_files_return_empty_without_panicking() {
        let dir = tempfile::tempdir().unwrap();
        let path = dir.path().join("broken.mkv");
        std::fs::write(&path, [0x1A, 0x45, 0xDF, 0xA3, 0xFF, 0xFF, 0x00, 0x00, 1, 2, 3, 4, 5, 6, 7, 8]).unwrap();
        assert!(read_chapters_from_path(&path).unwrap().is_empty());

        let mp4_path = dir.path().join("broken.mp4");
        std::fs::write(&mp4_path, b"\0\0\0\x08ftyp\0\0\0\x01moov").unwrap();
        assert!(read_chapters_from_path(&mp4_path).unwrap().is_empty());
    }
}
