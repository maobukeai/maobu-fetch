//! Android entry point for the shared transfer engine. Platform I/O is provided by the
//! foreground service. This crate does not start a desktop webview or a localhost server.
#![cfg(target_os = "android")]
#![allow(dead_code, unused_imports)]
extern crate self as tauri;
mod baidupan;
mod bt;
mod cloud_pagination;
mod cloud_request;
#[path = "../../mobile/native/src/dash.rs"]
mod dash;
#[cfg(target_os = "android")]
#[path = "../../mobile/native/src/hls_tracks.rs"]
mod hls_tracks;
#[path = "../../mobile/native/src/flat_tracks.rs"]
mod flat_tracks;
#[cfg(target_os = "android")]
#[path = "../../mobile/native/src/track_pair.rs"]
mod track_pair;
#[cfg(target_os = "android")]
#[path = "../../mobile/native/src/live_flv.rs"]
mod live_flv;
#[cfg(target_os = "android")]
#[path = "../../mobile/native/src/flv_remux.rs"]
mod flv_remux;
mod landisk_zip;
mod lanzou;
mod m3u8;
mod manager;
mod media;
mod media_cookies;
mod media_muxer;
mod media_platforms;
mod models;
mod pan123;
mod pikpak;
#[path = "../../mobile/native/src/platform.rs"]
mod platform;
mod proxy;
mod quark;
mod store;
mod task_file_actions;
mod task_transfer;
mod telegram_mtproto;
mod updater;
pub use manager::RateLimiter;
use platform::format_unix_seconds;
pub use platform::{android_tls, async_runtime, now_iso8601_utc, AppHandle, Emitter, Manager};
use platform::{
    autostart, desktop_completion, media_tools, portable, resolve_media_credentials,
    secure_storage, system_dirs,
};
#[path = "../../mobile/native/src/api.rs"]
mod api;
#[path = "../../mobile/native/src/cloud.rs"]
mod cloud;
#[path = "../../mobile/native/src/diagnostics.rs"]
mod diagnostics;
#[path = "../../mobile/native/src/xiaohongshu.rs"]
mod mobile_xiaohongshu;
#[path = "../../mobile/native/src/bridge.rs"]
mod mobile_bridge;
#[cfg(target_os = "android")]
#[path = "../../mobile/native/src/tracker_tls.rs"]
mod tracker_tls;
