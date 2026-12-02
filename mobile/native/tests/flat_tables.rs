//! Test the emitted ISO boxes using tiny tracks and fixed sample offsets; no media player is involved.
#![allow(dead_code)]
#[path = "../../../src-tauri/src/media_muxer/boxes.rs"]
mod boxes;
#[path = "../src/flat_tracks/tables.rs"]
mod tables;

#[path = "."]
mod input {
    #[path = "../src/flat_tracks/progressive_tables.rs"]
    mod progressive_tables;

    // Table generation consumes the index, independent of the fragmented-track reader.
    pub struct Sample {
        pub offset: u64,
        pub duration: u32,
        pub size: u32,
        pub cts: i64,
        pub sync: bool,
    }
    pub struct Track {
        pub moov: Vec<u8>,
        pub samples: Vec<Sample>,
        pub scale: u32,
        pub start: u64,
        pub edit_start: Option<u64>,
        pub edit_duration: Option<(u64, u32)>,
        pub leading_edit: Option<(u64, u32)>,
    }
}
pub struct Chunk {
    pub offset: u64,
    pub count: u32,
}
mod tests {
    tokio::task_local! {pub(super) static CANCEL_MDAT_AFTER: u64;}
}

use boxes::{boxed, children, only, payload, put_u32, u32_at, u64_at};
use input::{Sample, Track};

fn path<'a>(mut bytes: &'a [u8], names: &[&[u8; 4]]) -> &'a [u8] {
    for name in names {
        bytes = payload(bytes, only(bytes, name).unwrap());
    }
    bytes
}

fn track(cts: &[i64], duration: u32) -> Track {
    let mut desc = vec![0; 8];
    put_u32(&mut desc, 4, 1).unwrap();
    desc.extend(boxed(b"avc1", &[0; 78]).unwrap());
    let stsd = boxed(b"stsd", &desc).unwrap();
    let mut minf = boxed(b"dinf", b"preserved data-reference metadata").unwrap();
    minf.extend(boxed(b"stbl", &stsd).unwrap());
    let mut header = vec![0; 24];
    put_u32(&mut header, 12, 1000).unwrap();
    let mut media = boxed(b"mdhd", &header).unwrap();
    media.extend(boxed(b"minf", &minf).unwrap());
    let mut trak = boxed(b"tkhd", &[0; 84]).unwrap();
    trak.extend(boxed(b"mdia", &media).unwrap());
    let samples = cts
        .iter()
        .enumerate()
        .map(|(i, &cts)| Sample {
            offset: 0,
            duration,
            size: (5 + i) as u32,
            cts,
            sync: i == 0,
        })
        .collect();
    Track {
        moov: boxed(b"moov", &boxed(b"trak", &trak).unwrap()).unwrap(),
        scale: 1000,
        start: 0,
        edit_start: None,
        edit_duration: None,
        leading_edit: None,
        samples,
    }
}

#[test]
fn signed_composition_timing_empty_edit_and_64_bit_offsets_survive() {
    let mut t = track(&[40, -10, 0, 100], 40);
    t.start = 80;
    t.edit_start = Some(20);
    let base = 1u64 << 34;
    let out = tables::track_box(
        &t,
        3,
        1000,
        &[
            Chunk {
                offset: base,
                count: 3,
            },
            Chunk {
                offset: base + 40,
                count: 1,
            },
        ],
    )
    .unwrap();
    let samples = path(&out, &[b"trak", b"mdia", b"minf", b"stbl"]);
    let ctts = path(samples, &[b"ctts"]);
    assert_eq!(
        (
            ctts[0],
            u32_at(ctts, 4).unwrap(),
            u32_at(ctts, 20).unwrap() as i32
        ),
        (1, 4, -10)
    );
    let stts = path(samples, &[b"stts"]);
    assert_eq!(
        (
            u32_at(stts, 4).unwrap(),
            u32_at(stts, 8).unwrap(),
            u32_at(stts, 12).unwrap()
        ),
        (1, 4, 40)
    );
    let stsc = path(samples, &[b"stsc"]);
    assert_eq!(
        (
            u32_at(stsc, 4).unwrap(),
            u32_at(stsc, 12).unwrap(),
            u32_at(stsc, 20).unwrap(),
            u32_at(stsc, 24).unwrap()
        ),
        (2, 3, 2, 1)
    );
    let co64 = path(samples, &[b"co64"]);
    assert_eq!(
        (u64_at(co64, 8).unwrap(), u64_at(co64, 16).unwrap()),
        (base, base + 40)
    );
    assert_eq!(u32_at(path(samples, &[b"stsz"]), 24).unwrap(), 8);
    assert_eq!(u32_at(path(samples, &[b"stss"]), 8).unwrap(), 1);
    let elst = path(&out, &[b"trak", b"edts", b"elst"]);
    assert_eq!(
        (
            u32_at(elst, 4).unwrap(),
            u64_at(elst, 8).unwrap(),
            u64_at(elst, 16).unwrap()
        ),
        (2, 80, u64::MAX)
    );
    assert_eq!(
        (u64_at(elst, 28).unwrap(), u64_at(elst, 36).unwrap()),
        (240, 20)
    );
    assert_eq!(u32_at(path(&out, &[b"trak", b"tkhd"]), 12).unwrap(), 3);
    assert_eq!(
        u32_at(path(&out, &[b"trak", b"mdia", b"mdhd"]), 16).unwrap(),
        260
    );
    assert_eq!(u32_at(path(&out, &[b"trak", b"tkhd"]), 20).unwrap(), 320);
    assert_eq!(tables::movie_duration(&t, 1000).unwrap(), 320);
    assert_eq!(
        path(&out, &[b"trak", b"mdia", b"minf", b"dinf"]),
        b"preserved data-reference metadata"
    );
    assert_eq!(
        path(samples, &[b"stsd"]),
        path(
            &t.moov,
            &[b"moov", b"trak", b"mdia", b"minf", b"stbl", b"stsd"]
        )
    );
}

#[test]
fn unsigned_large_cts_and_duration_upgrade_legacy_headers() {
    let t = track(&[3_000_000_000], u32::MAX);
    let out = tables::track_box(
        &t,
        2,
        1000,
        &[Chunk {
            offset: 128,
            count: 1,
        }],
    )
    .unwrap();
    let mdhd = path(&out, &[b"trak", b"mdia", b"mdhd"]);
    let tkhd = path(&out, &[b"trak", b"tkhd"]);
    assert_eq!((mdhd[0], tkhd[0]), (1, 1));
    let length = u64::from(u32::MAX) + 3_000_000_000;
    assert_eq!(
        (u64_at(mdhd, 24).unwrap(), u64_at(tkhd, 28).unwrap()),
        (length, length)
    );
    let stbl = path(&out, &[b"trak", b"mdia", b"minf", b"stbl"]);
    let ctts = path(stbl, &[b"ctts"]);
    assert_eq!((ctts[0], u32_at(ctts, 12).unwrap()), (0, 3_000_000_000));
    assert!(children(stbl).unwrap().iter().all(|f| f.kind != *b"stss"));
    assert!(children(path(&out, &[b"trak"]))
        .unwrap()
        .iter()
        .all(|f| f.kind != *b"edts"));
    assert_eq!(u32_at(path(stbl, &[b"stsz"]), 4).unwrap(), 5);
}

#[test]
fn bounded_edit_keeps_full_index_and_clips_in_original_movie_time() {
    let mut t = track(&[0, 0, 0], 40);
    t.edit_start = Some(20);
    t.edit_duration = Some((2, 30)); // 2/30 second of the available 100 ms
    let chunks = [Chunk {
        offset: 500,
        count: 3,
    }];
    let bytes = tables::track_box(&t, 1, 90000, &chunks).unwrap();
    let elst = path(&bytes, &[b"trak", b"edts", b"elst"]);
    assert_eq!(
        (u64_at(elst, 8).unwrap(), u64_at(elst, 16).unwrap()),
        (6000, 20)
    );
    assert_eq!(u32_at(path(&bytes, &[b"trak", b"tkhd"]), 20).unwrap(), 6000);
    assert_eq!(
        u32_at(path(&bytes, &[b"trak", b"mdia", b"mdhd"]), 16).unwrap(),
        120
    );
    assert_eq!(
        u32_at(
            path(&bytes, &[b"trak", b"mdia", b"minf", b"stbl", b"stsz"]),
            8
        )
        .unwrap(),
        3
    );
    t.edit_start = Some(21);
    t.edit_duration = Some((3, 30)); // the input's integer movie ticks rounded 99 ms up to 100 ms
    assert_eq!(tables::movie_duration(&t, 1000).unwrap(), 100);
    t.edit_duration = Some((4, 30));
    assert!(tables::movie_duration(&t, 1000).is_err());
    t.edit_duration = Some((2, 0));
    assert!(tables::movie_duration(&t, 1000).is_err());
}

#[test]
fn leading_empty_movie_edit_keeps_its_own_time_base_and_both_media_boundaries() {
    let mut t = track(&[40, -10, 0], 40);
    t.leading_edit = Some((1, 60));
    t.edit_start = Some(20);
    t.edit_duration = Some((3, 60));
    let out = tables::track_box(
        &t,
        1,
        90000,
        &[Chunk {
            offset: 256,
            count: 3,
        }],
    )
    .unwrap();
    let elst = path(&out, &[b"trak", b"edts", b"elst"]);
    assert_eq!(
        (
            u32_at(elst, 4).unwrap(),
            u64_at(elst, 8).unwrap(),
            u64_at(elst, 16).unwrap()
        ),
        (2, 1500, u64::MAX)
    );
    assert_eq!(
        (u64_at(elst, 28).unwrap(), u64_at(elst, 36).unwrap()),
        (4500, 20)
    );
    assert_eq!(u32_at(path(&out, &[b"trak", b"tkhd"]), 20).unwrap(), 6000);
    assert_eq!(
        u32_at(path(&out, &[b"trak", b"mdia", b"mdhd"]), 16).unwrap(),
        120
    );
    assert_eq!(
        u32_at(
            path(&out, &[b"trak", b"mdia", b"minf", b"stbl", b"stsz"]),
            8
        )
        .unwrap(),
        3
    );
}

#[test]
fn reject_overlaps_missing_samples_and_unrepresentable_mixed_cts() {
    let t = track(&[0, 0], 1);
    assert!(tables::track_box(
        &t,
        1,
        1000,
        &[Chunk {
            offset: 50,
            count: 1
        }]
    )
    .is_err());
    assert!(tables::track_box(
        &t,
        1,
        1000,
        &[
            Chunk {
                offset: 50,
                count: 1
            },
            Chunk {
                offset: 53,
                count: 1
            }
        ]
    )
    .is_err());
    let mixed = track(&[-1, i64::from(u32::MAX)], 1);
    assert!(tables::track_box(
        &mixed,
        1,
        1000,
        &[Chunk {
            offset: 50,
            count: 2
        }]
    )
    .is_err());
}
