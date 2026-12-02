#![allow(dead_code)]
#[path = "../../../src-tauri/src/m3u8/parser.rs"]
pub mod parser;
#[path = "../../../src-tauri/src/m3u8/media_parser.rs"]
mod media_parser;
mod m3u8 { pub use crate::parser; }
#[path = "../src/dash_manifest.rs"]
mod manifest;

const SOURCE: &str = "https://example.org/media/index.mpd";

#[test]
fn bounded_timeline_preserves_track_identity_and_formats_numbers() {
    let mpd = r#"<MPD mediaPresentationDuration="PT6S"><Period><AdaptationSet mimeType="video/mp4">
        <SegmentTemplate media="$RepresentationID$/$Number%03d$-$Time$.m4s" initialization="$RepresentationID$/init.mp4" timescale="10" startNumber="4">
        <SegmentTimeline><S t="0" d="20" r="-1"/></SegmentTimeline></SegmentTemplate>
        <Representation id="low" bandwidth="10"/><Representation id="high" bandwidth="100"/>
        </AdaptationSet><AdaptationSet mimeType="audio/mp4"><Representation><BaseURL>a.mp4</BaseURL></Representation></AdaptationSet></Period></MPD>"#;
    let tracks = manifest::parse(mpd.as_bytes(), SOURCE).unwrap();
    assert_eq!(tracks.len(), 2);
    let list = &tracks[0].playlist;
    assert_eq!(list.segments.len(), 3);
    assert_eq!(list.segments[2].url,"https://example.org/media/high/006-40.m4s");
    assert_eq!(list.segments[2].initialization.as_ref().unwrap().url,"https://example.org/media/high/init.mp4");
    assert!(tracks[1].audio);
}

#[test]
fn segment_list_resolves_ranges_and_rejects_invalid_offsets() {
    let mpd = r#"<MPD><Period><AdaptationSet mimeType="video/mp4"><Representation><BaseURL>a.mp4</BaseURL>
        <SegmentList><Initialization range="0-199"/><SegmentURL mediaRange="200-499"/></SegmentList>
        </Representation></AdaptationSet></Period></MPD>"#;
    let track = manifest::parse(mpd.as_bytes(), SOURCE).unwrap().remove(0);
    let seg = &track.playlist.segments[0];
    assert_eq!(seg.byte_range,Some((300,Some(200))));
    assert_eq!(seg.initialization.as_ref().unwrap().byte_range,Some((200,Some(0))));
    assert!(manifest::parse(mpd.replace("200-499","200-199").as_bytes(),SOURCE).is_err());
}

#[test]
fn drm_external_entities_and_oversized_templates_fail_before_any_media_requests() {
    let protected = manifest::parse(br#"<MPD><Period><ContentProtection/></Period></MPD>"#,SOURCE);
    assert!(matches!(protected, Err(error) if error.contains("保护")));
    let entity = br#"<!DOCTYPE MPD [<!ENTITY ext SYSTEM "file:///bad">]><MPD>&ext;</MPD>"#;
    assert!(manifest::parse(entity,SOURCE).is_err());
    let huge = br#"<MPD mediaPresentationDuration="PT9999999S"><Period><AdaptationSet mimeType="video/mp4"><SegmentTemplate duration="1" media="$Number$.m4s"/><Representation/></AdaptationSet></Period></MPD>"#;
    assert!(manifest::parse(huge,SOURCE).is_err());
}

