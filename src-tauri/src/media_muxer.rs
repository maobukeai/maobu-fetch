//! Bounded streaming merger for two explicitly identified, clear fMP4 tracks.
use std::path::Path;
use tokio_util::sync::CancellationToken;
pub(crate) const UNSUPPORTED_EDIT: &str = "此 MP4 编辑列表包含剪辑、变速或多个时段，无法内置合并";
#[path = "media_muxer/boxes.rs"]
mod boxes;
#[path = "media_muxer/fragments.rs"]
mod fragments;
#[cfg(test)]
#[path = "media_muxer/legacy_boxes.rs"]
mod legacy_boxes;
#[cfg(test)]
#[path = "media_muxer/legacy_tests.rs"]
mod legacy_tests;
#[path = "media_muxer/metadata.rs"]
mod metadata;
#[path = "media_muxer/streaming.rs"]
mod streaming;
#[cfg(test)]
#[path = "media_muxer/tests.rs"]
mod tests;
#[path = "media_muxer/validation.rs"]
mod validation;
pub use metadata::TrackKind;
pub(crate) use metadata::indexed_edit;
#[cfg(target_os = "android")]
pub(crate) use metadata::validate_progressive_track;

pub async fn validate_fragmented_mp4_with_cancel(
    path: &Path,
    cancel: &CancellationToken,
) -> Result<(), String> {
    validation::validate(path, cancel).await
}

/// Indexed MP4 preserves the declared duration for a single 1× edit.
pub(crate) async fn validate_indexed_track_input(path: &Path, cancel: &CancellationToken) -> Result<(), String> {
    validation::validate_edits(path, cancel, true).await
}

pub async fn merge_fragmented_mp4(video: &Path, audio: &Path, output: &Path) -> Result<(), String> {
    merge_fragmented_mp4_with_cancel(video, audio, output, &CancellationToken::new()).await
}
pub async fn merge_fragmented_mp4_with_cancel(
    video: &Path,
    audio: &Path,
    output: &Path,
    cancel: &CancellationToken,
) -> Result<(), String> {
    streaming::merge(video, audio, output, cancel).await
}
pub async fn probe_fragmented_mp4_track_kind(path: &Path) -> Result<TrackKind, String> {
    probe_fragmented_mp4_track_kind_with_cancel(path, &CancellationToken::new()).await
}
pub async fn probe_fragmented_mp4_track_kind_with_cancel(
    path: &Path,
    cancel: &CancellationToken,
) -> Result<TrackKind, String> {
    Ok(metadata::Input::open(path, cancel).await?.metadata.kind)
}
