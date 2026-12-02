#[path = "../src/flv_remux.rs"]
mod flv_remux;

use std::fs;

fn flv_header() -> Vec<u8> {
    b"FLV\x01\x05\0\0\0\x09\0\0\0\0".to_vec()
}

fn flv_tag(kind: u8, ts_ms: u32, payload: &[u8]) -> Vec<u8> {
    let len = payload.len() as u32;
    let [hi, a, b, c] = ts_ms.to_be_bytes();
    let mut out = Vec::with_capacity(11 + payload.len() + 4);
    out.push(kind);
    out.extend_from_slice(&len.to_be_bytes()[1..4]);
    out.extend_from_slice(&[a, b, c, hi, 0, 0, 0]);
    out.extend_from_slice(payload);
    out.extend_from_slice(&((11 + payload.len()) as u32).to_be_bytes());
    out
}

fn has_fourcc(haystack: &[u8], fourcc: &[u8; 4]) -> bool {
    haystack.windows(4).any(|w| w == fourcc)
}

#[test]
fn remuxes_h264_and_aac_flv_into_faststart_mp4() {
    let dir = std::env::temp_dir().join(format!("maobu-flv-h264-{}", std::process::id()));
    let _ = fs::create_dir_all(&dir);
    let flv_path = dir.join("live_h264.flv");
    let mp4_path = dir.join("live_h264.mp4");

    let mut flv = flv_header();
    // AVC sequence header (avcC)
    let mut avc_seq = vec![0x17, 0x00, 0, 0, 0];
    avc_seq.extend_from_slice(&[1, 0x64, 0, 0x1f, 0xff, 0xe1, 0, 4, 0x67, 0x64, 0, 0x1f, 1, 0, 2, 0x68, 0xee]);
    flv.extend(flv_tag(9, 1000, &avc_seq));
    // AAC sequence header (48kHz stereo LC)
    flv.extend(flv_tag(8, 1000, &[0xaf, 0x00, 0x11, 0x90]));
    // Keyframe + B-frame (with positive CTS) + AAC frames
    flv.extend(flv_tag(9, 1000, &[0x17, 0x01, 0, 0, 40, 0, 0, 0, 2, 0x65, 0x88]));
    flv.extend(flv_tag(8, 1000, &[0xaf, 0x01, 0x21, 0x10, 0x04]));
    flv.extend(flv_tag(9, 1040, &[0x27, 0x01, 0, 0, 0, 0, 0, 0, 2, 0x41, 0x9a]));
    flv.extend(flv_tag(8, 1021, &[0xaf, 0x01, 0x21, 0x10, 0x05]));
    fs::write(&flv_path, &flv).unwrap();

    let (dur, _, _) = flv_remux::remux_flv_to_mp4(&flv_path, &mp4_path).unwrap();
    assert!(dur >= 40);
    let mp4 = fs::read(&mp4_path).unwrap();
    assert_eq!(&mp4[4..8], b"ftyp");
    let ftyp_len = u32::from_be_bytes([mp4[0], mp4[1], mp4[2], mp4[3]]) as usize;
    assert_eq!(&mp4[ftyp_len + 4..ftyp_len + 8], b"moov", "fast-start MP4 must place moov before mdat");
    assert!(has_fourcc(&mp4, b"avc1"));
    assert!(has_fourcc(&mp4, b"avcC"));
    assert!(has_fourcc(&mp4, b"mp4a"));
    assert!(has_fourcc(&mp4, b"esds"));
    assert!(has_fourcc(&mp4, b"ctts"));
    assert!(has_fourcc(&mp4, b"mdat"));
    let _ = fs::remove_dir_all(&dir);
}

#[test]
fn remuxes_enhanced_and_legacy_hevc_flv_into_hvc1_mp4() {
    let dir = std::env::temp_dir().join(format!("maobu-flv-hevc-{}", std::process::id()));
    let _ = fs::create_dir_all(&dir);
    for (name, seq_tag, frame_tag) in [
        (
            "enhanced",
            vec![0x90, b'h', b'v', b'c', b'1', 1, 1, 0x60, 0, 0, 0, 0, 0x90, 0, 0, 0, 0, 0, 0x78],
            vec![0x91, b'h', b'v', b'c', b'1', 0xff, 0xff, 0xe0, 0, 0, 0, 3, 0x26, 0x01, 0xaf],
        ),
        (
            "legacy12",
            vec![0x1c, 0x00, 0, 0, 0, 1, 1, 0x60, 0, 0, 0, 0, 0x90, 0, 0, 0, 0, 0, 0x78],
            vec![0x1c, 0x01, 0, 0, 33, 0, 0, 0, 3, 0x26, 0x01, 0xaf],
        ),
    ] {
        let flv_path = dir.join(format!("{name}.flv"));
        let mp4_path = dir.join(format!("{name}.mp4"));
        let mut flv = flv_header();
        flv.extend(flv_tag(9, 0, &seq_tag));
        flv.extend(flv_tag(8, 0, &[0xaf, 0x00, 0x12, 0x10]));
        flv.extend(flv_tag(9, 0, &frame_tag));
        flv.extend(flv_tag(8, 0, &[0xaf, 0x01, 0x21, 0x10, 0x01]));
        flv.extend(flv_tag(9, 33, &frame_tag));
        fs::write(&flv_path, &flv).unwrap();

        let (dur, _, _) = flv_remux::remux_flv_to_mp4(&flv_path, &mp4_path).unwrap();
        assert!(dur >= 33);
        let mp4 = fs::read(&mp4_path).unwrap();
        assert!(has_fourcc(&mp4, b"hvc1"));
        assert!(has_fourcc(&mp4, b"hvcC"));
        assert!(has_fourcc(&mp4, b"mp4a"));
    }
    let _ = fs::remove_dir_all(&dir);
}

#[test]
fn rejects_non_flv_or_headerless_streams_cleanly() {
    let dir = std::env::temp_dir().join(format!("maobu-flv-bad-{}", std::process::id()));
    let _ = fs::create_dir_all(&dir);
    let bad = dir.join("not.flv");
    fs::write(&bad, b"NOT_AN_FLV_FILE_123456").unwrap();
    assert!(flv_remux::remux_flv_to_mp4(&bad, &dir.join("out.mp4")).is_err());
    let _ = fs::remove_dir_all(&dir);
}
