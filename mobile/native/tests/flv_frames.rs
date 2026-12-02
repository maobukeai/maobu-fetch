#[path = "../src/flv_frames.rs"]
mod frames;
use std::io::Cursor;

fn header() -> Vec<u8> {
    b"FLV\x01\x05\0\0\0\x09\0\0\0\0".to_vec()
}

fn tag(kind: u8, time: u32) -> Vec<u8> {
    let [hi, a, b, c] = time.to_be_bytes();
    vec![kind, 0, 0, 3, a, b, c, hi, 0, 0, 0, 17, 23, 42, 0, 0, 0, 14]
}

#[test]
fn complete_prefix_survives_interrupted_writes() {
    let mut input = header();
    input.extend(tag(18, 0));
    input.extend(tag(9, 110));
    let committed = input.len();
    for end in 0..17 {
        let mut bytes = input.clone();
        bytes.extend(&tag(8, 120)[..end]);
        let saved = frames::recover(Cursor::new(&bytes), bytes.len() as u64, || false).unwrap();
        assert_eq!(saved.bytes, committed as u64);
        assert!(saved.media);
        assert_eq!(saved.last_time, 110);
    }
}

#[test]
fn corrupted_or_encrypted_tags_and_wrong_stream_ids_are_rejected() {
    for (offset, value) in [(0, 0x29), (0, 32), (10, 1), (16, 13)] {
        let mut bytes = header();
        let mut flv = tag(9, 100);
        flv[offset] = value;
        bytes.extend(flv);
        assert!(frames::recover(Cursor::new(&bytes), bytes.len() as u64, || false).is_err());
    }
}

#[test]
fn resume_rebases_timestamp_and_does_not_join_session_headers() {
    let mut previous = header();
    previous.extend(tag(9, 420));
    let saved = frames::recover(Cursor::new(&previous), previous.len() as u64, || false).unwrap();
    let mut timeline = frames::Timeline::after(&saved);
    for (kind, source, expected) in [(18, 0, 421u32), (8, 72900, 421), (8, 73000, 521)] {
        let mut media = tag(kind, source);
        timeline.apply(&mut media).unwrap();
        assert_eq!(
            u32::from_be_bytes([media[7], media[4], media[5], media[6]]),
            expected
        );
    }
}

#[test]
fn first_frame_at_zero_preserves_audio_and_video_intervals() {
    let mut timeline = frames::Timeline::after(&frames::Saved::default());
    assert!(!frames::media_payload(8, &[0xaf, 0]));
    assert!(!frames::media_payload(9, &[0x17, 0]));
    assert!(frames::media_payload(9, &[0x17, 1]));
    for time in [0, 28, 40] {
        let mut frame = tag(8, time);
        timeline.apply(&mut frame).unwrap();
        assert_eq!(
            u32::from_be_bytes([frame[7], frame[4], frame[5], frame[6]]),
            time
        );
    }
}

#[test]
fn reconnect_starts_after_preceding_reordered_video_pictures() {
    let mut recording = header();
    for prefix in [
        vec![0x17, 1, 0, 0, 200],
        vec![0x91, b'h', b'v', b'c', b'1', 0, 0, 205],
        vec![0x27, 1, 0xff, 0xff, 0xff],
    ] {
        let mut f = tag(9, 1000);
        f.truncate(frames::TAG_HEADER);
        f[3] = prefix.len() as u8;
        f.extend(&prefix);
        f.extend(((frames::TAG_HEADER + prefix.len()) as u32).to_be_bytes());
        recording.extend(f);
    }
    let saved = frames::recover(Cursor::new(&recording), recording.len() as u64, || false).unwrap();
    assert_eq!(saved.last_time, 1205);
    let mut next = tag(8, 700);
    frames::Timeline::after(&saved).apply(&mut next).unwrap();
    assert_eq!(
        u32::from_be_bytes([next[7], next[4], next[5], next[6]]),
        1206
    );
}

#[test]
fn gop_zero_jump_and_midstream_clock_reset_rebase_smoothly() {
    let mut timeline = frames::Timeline::after(&frames::Saved::default());
    let mut gop_keyframe = tag(9, 0);
    timeline.apply(&mut gop_keyframe).unwrap();
    assert_eq!(
        u32::from_be_bytes([gop_keyframe[7], gop_keyframe[4], gop_keyframe[5], gop_keyframe[6]]),
        0
    );
    // Live clock jumps from 0ms GOP cache to 1 hour into broadcast.
    let mut live_audio = tag(8, 3_600_000);
    timeline.apply(&mut live_audio).unwrap();
    assert_eq!(
        u32::from_be_bytes([live_audio[7], live_audio[4], live_audio[5], live_audio[6]]),
        1
    );
    let mut live_video = tag(9, 3_600_040);
    timeline.apply(&mut live_video).unwrap();
    assert_eq!(
        u32::from_be_bytes([live_video[7], live_video[4], live_video[5], live_video[6]]),
        41
    );
    // Mid-stream metadata tag with ts=0 must not corrupt source clock tracking.
    let mut meta = tag(18, 0);
    timeline.apply(&mut meta).unwrap();
    assert_eq!(u32::from_be_bytes([meta[7], meta[4], meta[5], meta[6]]), 41);
    // Normal small backward interleave stays continuous without rebasing.
    let mut interleaved = tag(8, 3_600_020);
    timeline.apply(&mut interleaved).unwrap();
    assert_eq!(
        u32::from_be_bytes([interleaved[7], interleaved[4], interleaved[5], interleaved[6]]),
        21
    );
    // Broadcaster reconnect resets source clock back to 0.
    let mut reset_frame = tag(9, 0);
    timeline.apply(&mut reset_frame).unwrap();
    assert_eq!(
        u32::from_be_bytes([reset_frame[7], reset_frame[4], reset_frame[5], reset_frame[6]]),
        42
    );
    let mut after_reset = tag(9, 33);
    timeline.apply(&mut after_reset).unwrap();
    assert_eq!(
        u32::from_be_bytes([after_reset[7], after_reset[4], after_reset[5], after_reset[6]]),
        75
    );
    assert_eq!(timeline.last_output(), 75);
}

#[test]
fn enhanced_audio_sequence_start_is_not_counted_as_media_payload() {
    assert!(!frames::media_payload(8, &[0x90, b'O', b'p', b'u', b's']));
    assert!(!frames::media_payload(8, &[0x92]));
    assert!(frames::media_payload(8, &[0x91, b'O', b'p', b'u', b's']));
}
