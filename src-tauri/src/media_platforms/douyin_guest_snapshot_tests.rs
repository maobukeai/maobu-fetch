use super::*;

fn atom(kind: &[u8; 4], body: &[u8]) -> Vec<u8> {
    [
        ((body.len() + 8) as u32).to_be_bytes().as_slice(),
        kind,
        body,
    ]
    .concat()
}

fn movie(audio: Option<&[u8; 4]>, chunk: u32) -> Vec<u8> {
    let track = |handler: &[u8; 4], codec: &[u8; 4], payload: &[u8]| {
        let desc = atom(
            b"stsd",
            &[[0, 0, 0, 0, 0, 0, 0, 1].as_slice(), &atom(codec, payload)].concat(),
        );
        let sizes = atom(b"stsz", &[0, 0, 0, 0, 0, 0, 0, 1, 0, 0, 0, 1]);
        let offsets = atom(
            b"stco",
            &[[0, 0, 0, 0, 0, 0, 0, 1].as_slice(), &chunk.to_be_bytes()].concat(),
        );
        let table = atom(b"minf", &atom(b"stbl", &[desc, sizes, offsets].concat()));
        let hdlr = atom(b"hdlr", &[[0; 8].as_slice(), handler].concat());
        atom(b"trak", &atom(b"mdia", &[hdlr, table].concat()))
    };
    let mut video = [0; 78];
    video[24..26].copy_from_slice(&1280u16.to_be_bytes());
    video[26..28].copy_from_slice(&720u16.to_be_bytes());
    let mvhd = atom(
        b"mvhd",
        &[
            [0; 12].as_slice(),
            &1000u32.to_be_bytes(),
            &12000u32.to_be_bytes(),
        ]
        .concat(),
    );
    let mut tracks = vec![mvhd, track(b"vide", b"avc1", &video)];
    if let Some(codec) = audio {
        tracks.push(track(b"soun", codec, &[0; 24]));
    }
    [
        atom(b"ftyp", b"isom"),
        atom(b"moov", &tracks.concat()),
        atom(b"mdat", &[42; 8]),
    ]
    .concat()
}

#[test]
fn recognizes_complete_public_movie_and_does_not_invent_an_audio_track() {
    for audio in [Some(b"mp4a"), None] {
        let size = movie(audio, 1).len();
        let bytes = movie(audio, (size - 8) as u32);
        let f = json!({"height":360,"width":640,"ext":"mp4","acodec":"erroneous"});
        let result = verified_format(&bytes, size as u64, 12000, f.clone())
            .unwrap()
            .unwrap();
        assert_eq!(result["width"], 1280);
        assert_eq!(result["height"], 720);
        assert_eq!(result["acodec"].as_str(), audio.map(|_| "mp4a"));
        assert_eq!(result["vcodec"], "h264");
        assert!(verified_format(&bytes, size as u64, 90000, f.clone())
            .unwrap()
            .is_none());
        assert!(
            verified_format(&bytes[..size - 13], size as u64, 12000, f.clone())
                .unwrap()
                .is_none()
        );
        assert!(verified_format(&movie(audio, 1), size as u64, 12000, f)
            .unwrap()
            .is_none());
    }
    let protected = movie(Some(b"enca"), 1000);
    assert_eq!(
        verified_format(&protected, protected.len() as u64, 12000, json!({})).unwrap_err(),
        DRM
    );
}

#[test]
fn requires_exact_work_full_duration_positive_download_and_no_explicit_restriction() {
    let item = json!({"aweme_id":"wanted","aweme_control":{"can_download":true},"video":{"duration":12000}});
    assert_eq!(candidate_duration(&item, "wanted"), Some(12000));
    assert_eq!(candidate_duration(&item, "other"), None);
    for (field, val, expected) in [
        ("prevent_download", json!(1), DENIED),
        ("aweme_control", json!({"can_download":false}), DENIED),
        ("status", json!({"private_status":1}), ACCESS),
        ("charge_info", json!({"is_charge":true}), ACCESS),
        ("is_paid", json!(true), ACCESS),
        ("is_preview", json!(1), ACCESS),
        ("video", json!({"is_drm":true}), DRM),
        ("status", json!({"is_delete":true}), DENIED),
    ] {
        let mut v = item.clone();
        v[field] = val;
        assert_eq!(permissions(&v).unwrap_err(), expected);
    }
    let mut preview = item.clone();
    preview["duration"] = 120000.into();
    assert_eq!(candidate_duration(&preview, "wanted"), None);
    let mut unknown = item;
    unknown["aweme_control"] = Value::Null;
    assert_eq!(candidate_duration(&unknown, "wanted"), None);
    unknown["video_control"] = json!({"allow_download":true, "prevent_download_type":0});
    assert_eq!(candidate_duration(&unknown, "wanted"), Some(12000));
    unknown["video_control"]["prevent_download_type"] = 2.into();
    assert_eq!(permissions(&unknown).unwrap_err(), DENIED);
    assert!(eligible_error(EMPTY) && eligible_error(PLAYER_INIT));
    for error in [
        ACCESS,
        DENIED,
        DRM,
        NETWORK,
        "DOUYIN_OFFLINE:已下播",
        "任务已暂停",
    ] {
        assert!(!eligible_error(error));
    }
}
