//! MP4 (ISO BMFF) fast-start box builders for `flv_remux`.

use super::{FlvIndex, Sample, VideoCodec, DEFAULT_AUDIO_DELTA_MS, DEFAULT_VIDEO_DELTA_MS};

const SAMPLE_RATES: [u32; 13] = [
    96000, 88200, 64000, 48000, 44100, 32000, 24000, 22050, 16000, 12000, 11025, 8000, 7350,
];

pub(super) fn track_deltas(samples: &[Sample], fallback: u32) -> (Vec<u32>, u32) {
    if samples.is_empty() {
        return (Vec::new(), 0);
    }
    let mut deltas = Vec::with_capacity(samples.len());
    let mut last_delta = fallback;
    let mut total = 0u32;
    for i in 0..samples.len() {
        let d = if i + 1 < samples.len() {
            let diff = samples[i + 1].dts_ms.saturating_sub(samples[i].dts_ms);
            if diff > 0 && diff < 10_000 { last_delta = diff; diff } else { last_delta }
        } else {
            last_delta
        };
        deltas.push(d);
        total = total.saturating_add(d);
    }
    (deltas, total)
}

pub(super) fn compute_duration_ms(index: &FlvIndex) -> u32 {
    let (_, vd) = track_deltas(&index.video, DEFAULT_VIDEO_DELTA_MS);
    let (_, ad) = track_deltas(&index.audio, DEFAULT_AUDIO_DELTA_MS);
    vd.max(ad).max(1)
}

pub(super) fn build_ftyp() -> Vec<u8> {
    mp4_box(b"ftyp", &[
        b'i', b's', b'o', b'm', 0, 0, 2, 0,
        b'i', b's', b'o', b'm', b'i', b's', b'o', b'2', b'm', b'p', b'4', b'1',
    ])
}

pub(super) fn build_moov(index: &FlvIndex, duration_ms: u32, data_start: u64) -> Result<Vec<u8>, String> {
    let mut body = Vec::new();
    let next_track_id = if !index.video.is_empty() && !index.audio.is_empty() { 3 } else { 2 };
    body.extend(build_mvhd(duration_ms, next_track_id));
    let mut offset = data_start;
    let mut track_id = 1u32;
    if let Some(codec) = index.video_codec.as_ref().filter(|_| !index.video.is_empty()) {
        let (offsets, next_off) = sample_offsets(&index.video, offset);
        offset = next_off;
        body.extend(build_video_trak(track_id, codec, &index.video, &offsets, index.width, index.height));
        track_id += 1;
    }
    if let Some(asc) = index.audio_config.as_ref().filter(|_| !index.audio.is_empty()) {
        let (offsets, _) = sample_offsets(&index.audio, offset);
        body.extend(build_audio_trak(track_id, asc, &index.audio, &offsets));
    }
    Ok(mp4_box(b"moov", &body))
}

fn sample_offsets(samples: &[Sample], mut cursor: u64) -> (Vec<u64>, u64) {
    let mut offsets = Vec::with_capacity(samples.len());
    for s in samples {
        offsets.push(cursor);
        cursor = cursor.saturating_add(u64::from(s.size));
    }
    (offsets, cursor)
}

fn build_mvhd(duration_ms: u32, next_track_id: u32) -> Vec<u8> {
    let mut b = vec![0u8; 100];
    b[12..16].copy_from_slice(&1000u32.to_be_bytes());
    b[16..20].copy_from_slice(&duration_ms.to_be_bytes());
    b[20..24].copy_from_slice(&0x0001_0000u32.to_be_bytes());
    b[24..26].copy_from_slice(&0x0100u16.to_be_bytes());
    b[36..40].copy_from_slice(&0x0001_0000u32.to_be_bytes());
    b[52..56].copy_from_slice(&0x0001_0000u32.to_be_bytes());
    b[68..72].copy_from_slice(&0x4000_0000u32.to_be_bytes());
    b[96..100].copy_from_slice(&next_track_id.to_be_bytes());
    mp4_box(b"mvhd", &b)
}

fn build_video_trak(
    track_id: u32,
    codec: &VideoCodec,
    samples: &[Sample],
    offsets: &[u64],
    width: u16,
    height: u16,
) -> Vec<u8> {
    let (deltas, duration) = track_deltas(samples, DEFAULT_VIDEO_DELTA_MS);
    let mut stsd_entry = vec![0u8; 78];
    stsd_entry[6..8].copy_from_slice(&1u16.to_be_bytes());
    stsd_entry[24..26].copy_from_slice(&width.to_be_bytes());
    stsd_entry[26..28].copy_from_slice(&height.to_be_bytes());
    stsd_entry[28..32].copy_from_slice(&0x0048_0000u32.to_be_bytes());
    stsd_entry[32..36].copy_from_slice(&0x0048_0000u32.to_be_bytes());
    stsd_entry[40..42].copy_from_slice(&1u16.to_be_bytes());
    stsd_entry[74..76].copy_from_slice(&0x0018u16.to_be_bytes());
    stsd_entry[76..78].copy_from_slice(&0xffffu16.to_be_bytes());
    let sample_entry = match codec {
        VideoCodec::Avc(cfg) => { stsd_entry.extend(mp4_box(b"avcC", cfg)); mp4_box(b"avc1", &stsd_entry) }
        VideoCodec::Hevc(cfg) => { stsd_entry.extend(mp4_box(b"hvcC", cfg)); mp4_box(b"hvc1", &stsd_entry) }
    };
    let stbl = build_stbl(&sample_entry, samples, &deltas, offsets, true);
    build_trak_shell(track_id, duration, true, width, height, &stbl)
}

fn build_audio_trak(track_id: u32, asc: &[u8], samples: &[Sample], offsets: &[u64]) -> Vec<u8> {
    let (deltas, duration) = track_deltas(samples, DEFAULT_AUDIO_DELTA_MS);
    let (sample_rate, channels) = parse_aac_config(asc);
    let mut entry = vec![0u8; 28];
    entry[6..8].copy_from_slice(&1u16.to_be_bytes());
    entry[16..18].copy_from_slice(&channels.to_be_bytes());
    entry[18..20].copy_from_slice(&16u16.to_be_bytes());
    entry[24..28].copy_from_slice(&((sample_rate as u32) << 16).to_be_bytes());
    entry.extend(build_esds(asc));
    let stbl = build_stbl(&mp4_box(b"mp4a", &entry), samples, &deltas, offsets, false);
    build_trak_shell(track_id, duration, false, 0, 0, &stbl)
}

fn parse_aac_config(asc: &[u8]) -> (u16, u16) {
    if asc.len() < 2 { return (44100, 2); }
    let sr_idx = (((asc[0] & 0x07) << 1) | (asc[1] >> 7)) as usize;
    let ch = ((asc[1] >> 3) & 0x0f) as u16;
    let sr = SAMPLE_RATES.get(sr_idx).copied().unwrap_or(44100).min(65535) as u16;
    (sr, if ch == 0 { 2 } else { ch })
}

fn build_esds(asc: &[u8]) -> Vec<u8> {
    let dsi_len = asc.len().min(100) as u8;
    let dec_cfg_len = 13u8.saturating_add(2).saturating_add(dsi_len);
    let es_len = 3u8.saturating_add(2).saturating_add(dec_cfg_len).saturating_add(3);
    let mut b = vec![0, 0, 0, 0, 0x03, es_len, 0x00, 0x02, 0x00, 0x04, dec_cfg_len, 0x40, 0x15, 0, 0, 0];
    b.extend_from_slice(&128_000u32.to_be_bytes());
    b.extend_from_slice(&128_000u32.to_be_bytes());
    b.push(0x05);
    b.push(dsi_len);
    b.extend_from_slice(&asc[..dsi_len as usize]);
    b.extend_from_slice(&[0x06, 0x01, 0x02]);
    mp4_box(b"esds", &b)
}

fn build_trak_shell(id: u32, duration: u32, video: bool, w: u16, h: u16, stbl: &[u8]) -> Vec<u8> {
    let mut tkhd = vec![0u8; 84];
    tkhd[3] = 3; // enabled | in_movie
    tkhd[12..16].copy_from_slice(&id.to_be_bytes());
    tkhd[20..24].copy_from_slice(&duration.to_be_bytes());
    if !video { tkhd[36..38].copy_from_slice(&0x0100u16.to_be_bytes()); }
    tkhd[40..44].copy_from_slice(&0x0001_0000u32.to_be_bytes());
    tkhd[56..60].copy_from_slice(&0x0001_0000u32.to_be_bytes());
    tkhd[72..76].copy_from_slice(&0x4000_0000u32.to_be_bytes());
    tkhd[76..80].copy_from_slice(&((u32::from(w)) << 16).to_be_bytes());
    tkhd[80..84].copy_from_slice(&((u32::from(h)) << 16).to_be_bytes());

    let mut mdhd = vec![0u8; 24];
    mdhd[12..16].copy_from_slice(&1000u32.to_be_bytes());
    mdhd[16..20].copy_from_slice(&duration.to_be_bytes());
    mdhd[20..22].copy_from_slice(&0x55c4u16.to_be_bytes());

    let mut hdlr = vec![0u8; 25];
    hdlr[8..12].copy_from_slice(if video { b"vide" } else { b"soun" });

    let media_hdr = if video { mp4_box(b"vmhd", &[0, 0, 0, 1, 0, 0, 0, 0, 0, 0, 0, 0]) }
        else { mp4_box(b"smhd", &[0; 8]) };
    let url_box = mp4_box(b"url ", &[0, 0, 0, 1]);
    let mut dref = vec![0, 0, 0, 0, 0, 0, 0, 1];
    dref.extend(url_box);
    let dinf = mp4_box(b"dinf", &mp4_box(b"dref", &dref));
    let mut minf = media_hdr;
    minf.extend(dinf);
    minf.extend_from_slice(stbl);
    let mut mdia = mp4_box(b"mdhd", &mdhd);
    mdia.extend(mp4_box(b"hdlr", &hdlr));
    mdia.extend(mp4_box(b"minf", &minf));
    let mut trak = mp4_box(b"tkhd", &tkhd);
    trak.extend(mp4_box(b"mdia", &mdia));
    mp4_box(b"trak", &trak)
}

fn build_stbl(entry: &[u8], samples: &[Sample], deltas: &[u32], offsets: &[u64], video: bool) -> Vec<u8> {
    let mut stsd = vec![0, 0, 0, 0, 0, 0, 0, 1];
    stsd.extend_from_slice(entry);
    let mut stbl = mp4_box(b"stsd", &stsd);
    stbl.extend(build_stts(deltas));
    if video && samples.iter().any(|s| s.cts_ms != 0) {
        stbl.extend(build_ctts(samples));
    }
    if video {
        let mut stss = vec![0u8; 8];
        let mut count = 0u32;
        for (i, s) in samples.iter().enumerate() {
            if s.keyframe { count += 1; stss.extend_from_slice(&((i as u32) + 1).to_be_bytes()); }
        }
        if count > 0 {
            stss[4..8].copy_from_slice(&count.to_be_bytes());
            stbl.extend(mp4_box(b"stss", &stss));
        }
    }
    let stsc = [0, 0, 0, 0, 0, 0, 0, 1, 0, 0, 0, 1, 0, 0, 0, 1, 0, 0, 0, 1];
    stbl.extend(mp4_box(b"stsc", &stsc));
    let mut stsz = vec![0u8; 12];
    stsz[8..12].copy_from_slice(&(samples.len() as u32).to_be_bytes());
    for s in samples { stsz.extend_from_slice(&s.size.to_be_bytes()); }
    stbl.extend(mp4_box(b"stsz", &stsz));
    let mut co64 = vec![0u8; 8];
    co64[4..8].copy_from_slice(&(offsets.len() as u32).to_be_bytes());
    for &off in offsets { co64.extend_from_slice(&off.to_be_bytes()); }
    stbl.extend(mp4_box(b"co64", &co64));
    mp4_box(b"stbl", &stbl)
}

fn build_stts(deltas: &[u32]) -> Vec<u8> {
    let mut runs: Vec<(u32, u32)> = Vec::new();
    for &d in deltas {
        if let Some(last) = runs.last_mut().filter(|(_, v)| *v == d) { last.0 += 1; }
        else { runs.push((1, d)); }
    }
    let mut b = vec![0u8; 8];
    b[4..8].copy_from_slice(&(runs.len() as u32).to_be_bytes());
    for (c, d) in runs { b.extend_from_slice(&c.to_be_bytes()); b.extend_from_slice(&d.to_be_bytes()); }
    mp4_box(b"stts", &b)
}

fn build_ctts(samples: &[Sample]) -> Vec<u8> {
    let signed = samples.iter().any(|s| s.cts_ms < 0);
    let mut runs: Vec<(u32, i32)> = Vec::new();
    for s in samples {
        if let Some(last) = runs.last_mut().filter(|(_, v)| *v == s.cts_ms) { last.0 += 1; }
        else { runs.push((1, s.cts_ms)); }
    }
    let mut b = vec![if signed { 1 } else { 0 }, 0, 0, 0, 0, 0, 0, 0];
    b[4..8].copy_from_slice(&(runs.len() as u32).to_be_bytes());
    for (c, o) in runs { b.extend_from_slice(&c.to_be_bytes()); b.extend_from_slice(&o.to_be_bytes()); }
    mp4_box(b"ctts", &b)
}

fn mp4_box(kind: &[u8; 4], payload: &[u8]) -> Vec<u8> {
    let total = (payload.len() + 8) as u32;
    let mut out = Vec::with_capacity(total as usize);
    out.extend_from_slice(&total.to_be_bytes());
    out.extend_from_slice(kind);
    out.extend_from_slice(payload);
    out
}
