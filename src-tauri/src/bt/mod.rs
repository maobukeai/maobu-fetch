//! 纯 Rust BT/磁力下载引擎（基于 librqbit）
//!
//! 零外部进程依赖；原生会话、校验、速率限制与持久恢复通过 Tokio 异步调用。
//!
//! 强约束（AGENTS.md §3 BT/磁力内核）：做种默认关闭；
//! 元数据获取前不伪造文件名/大小；暂停/退出保持可恢复。

pub mod magnet;
pub mod status;

mod add;
mod control;
mod dht_bootstrap;
mod removal;
mod preparation;
pub use removal::BtRemovalGuard;
mod engine;
mod inspect;
mod limits;
mod magnet_metadata;
mod metainfo;
mod paths;
#[cfg(target_os = "android")]
mod preview;
#[cfg(target_os = "android")]
pub(crate) use preview::VerifiedBtPreview;
mod seed_policy;
mod seeding;
mod selection;
mod snapshot;
mod tracker_proxy;
mod worker;

pub use engine::BtEngine;
pub(crate) use metainfo::{decode_torrent_base64, read_torrent_file_async};
pub use metainfo::{
    inspect_torrent_bytes, inspect_torrent_file, validate_torrent_bytes, validate_torrent_file,
    validate_torrent_file_async,
};
pub use paths::{delete_task_files, prepare_task_output, task_content_path, task_output_folder};
pub use seed_policy::{request_seeding, sync_seeding_policy};
use std::time::Duration;
pub use worker::run_task;

/// BT 任务终态错误前缀：worker 收到后直接结束，不进入退避重试
pub const BT_TERMINAL_PREFIX: &str = "BT_TERMINAL: ";

/// 轮询间隔：真实状态 → 前端增量更新，1 秒与 HTTP 进度节奏一致
const POLL_INTERVAL: Duration = Duration::from_secs(1);

/// 默认公共 DHT 引导节点（配合 `dht_bootstrap` 的 Peer-Assisted 冷启动回退）。
pub const DEFAULT_DHT_BOOTSTRAP: &[&str] = &[
    "dht.transmissionbt.com:6881",
    "dht.libtorrent.org:25401",
    "router.bittorrent.com:6881",
    "router.utorrent.com:6881",
    "dht.aelitis.com:6881",
];

/// 默认公共 Trackers（实测高可用直连 HTTP/HTTPS + 国内/全球 UDP Public Trackers；已剔除失活与专有范围 Tracker）
pub const DEFAULT_PUBLIC_TRACKERS: &[&str] = &[
    // 高可用直连 HTTP / HTTPS Trackers（兼容代理与纯 IPv4/Fake-IP 环境）
    "http://tracker.opentrackr.org:1337/announce",
    "http://tracker.renfei.net:8080/announce",
    "http://t.overflow.biz:6969/announce",
    "http://tracker.dler.org:6969/announce",
    "http://tracker.dler.com:6969/announce",
    "http://tracker2.dler.org:80/announce",
    "http://004430.xyz:80/announce",
    "https://004430.xyz:443/announce",
    "http://tracker.dhitechnical.com:6969/announce",
    "http://tracker.qu.ax:6969/announce",
    "http://tracker.mywaifu.best:6969/announce",
    "http://tracker.23794.top:6969/announce",
    "http://1337.abcvg.info:80/announce",
    "https://1337.abcvg.info:443/announce",
    "https://tracker.pmman.tech:443/announce",
    "https://tracker.nekomi.cn:443/announce",
    "https://tracker.foreverpirates.co:443/announce",
    "https://tr.nyacat.pw:443/announce",
    "https://tracker.zhuqiy.com:443/announce",
    "https://ht.therarbg.to:443/announce",
    "http://retracker01-msk-virt.corbina.net:80/announce",
    "http://opentracker.lain.moscow:6969/announce",
    // 高可用国内/亚洲直连与全球主流 UDP Trackers
    "udp://tracker2.dler.org:80/announce",
    "udp://admin.52ywp.com:6969/announce",
    "udp://tracker.23794.top:6969/announce",
    "udp://tracker.cn.nyaa.net:6969/announce",
    "udp://v2.iperson.xyz:6969/announce",
    "udp://tracker.opentrackr.org:1337/announce",
    "udp://open.demonii.com:1337/announce",
    "udp://open.stealth.si:80/announce",
    "udp://tracker.torrent.eu.org:451/announce",
    "udp://exodus.desync.com:6969/announce",
    "udp://explodie.org:6969/announce",
];

#[cfg(test)]
mod crash_tests;
#[cfg(test)]
mod dht_tests;
#[cfg(test)]
pub(crate) mod bandwidth_fixture;
#[cfg(test)]
pub(crate) mod history_tests;
#[cfg(test)]
mod public_probe_tests;
#[cfg(test)]
pub(crate) mod lifecycle_tests;
#[cfg(test)]
mod metainfo_tests;
#[cfg(test)]
mod peer_order_tests;
#[cfg(test)]
mod proxy_tests;
#[cfg(test)]
mod regression_tests;
#[cfg(test)]
mod swarm_tests;
#[cfg(test)]
pub(crate) mod tests;
