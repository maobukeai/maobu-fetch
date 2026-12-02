//! BT 进度与状态模型（纯函数，AGENTS.md §9 可无网络测试）。
//!
//! 展示约束（§3 BT/磁力内核）：磁力元数据获取阶段不提供真实文件名/大小，
//! 映射结果保留 `metadata_fetching = true`，由 UI 显示“待获取”。

use crate::models::BtFileEntry;

/// BT 任务进度与运行时状态快照。
#[derive(Clone, Debug, Default, PartialEq)]
pub struct BtProgress {
    /// 运行状态："active", "complete", "paused", "error", "removed"
    pub state: String,
    /// 元数据获取阶段此值可能为 0，UI 不得显示为“0 字节文件”。
    pub total_bytes: u64,
    pub downloaded_bytes: u64,
    pub download_speed: u64,
    pub upload_speed: u64,
    /// 累计上传字节，用于分享率展示。
    pub uploaded_bytes: u64,
    pub num_seeds: u32,
    pub seeds_known: bool,
    pub num_peers: u32,
    /// 当前 DHT 路由表节点数。
    pub dht_nodes: u32,
    /// 当前活跃 peer 数。
    pub live_peers: u32,
    /// 排队等待拨号的 peer 数。
    pub queued_peers: u32,
    /// 正在握手连接中的 peer 数。
    pub connecting_peers: u32,
    /// 原始已拉取分片缓冲字节（未通过哈希校验，不得计入 `downloaded_bytes`）。
    pub fetched_bytes: u64,
    /// 已配置 Tracker 数量。
    pub tracker_count: u32,
    /// 是否处于做种状态。
    pub seeder: bool,
    pub metadata_fetching: bool,
    pub info_hash: String,
    /// 种子显示名称，元数据未就绪时为 None。
    pub display_name: Option<String>,
    pub files: Vec<BtFileEntry>,
    pub output_folder: Option<String>,
    pub error: Option<String>,
}

/// 由已下载字节与速度估算剩余秒数；速度为 0 或元数据阶段返回 None。
pub fn estimate_eta(progress: &BtProgress) -> Option<u64> {
    if progress.metadata_fetching || progress.download_speed == 0 {
        return None;
    }
    progress
        .total_bytes
        .checked_sub(progress.downloaded_bytes)
        .map(|remaining| remaining / progress.download_speed)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn estimate_eta_calculates_remaining_seconds() {
        let progress = BtProgress {
            total_bytes: 1000,
            downloaded_bytes: 400,
            download_speed: 100,
            metadata_fetching: false,
            ..Default::default()
        };
        assert_eq!(estimate_eta(&progress), Some(6));
    }

    #[test]
    fn estimate_eta_zero_speed_returns_none() {
        let progress = BtProgress {
            total_bytes: 1000,
            downloaded_bytes: 400,
            download_speed: 0,
            metadata_fetching: false,
            ..Default::default()
        };
        assert_eq!(estimate_eta(&progress), None);
    }

    #[test]
    fn estimate_eta_metadata_fetching_returns_none() {
        let progress = BtProgress {
            total_bytes: 1000,
            downloaded_bytes: 0,
            download_speed: 100,
            metadata_fetching: true,
            ..Default::default()
        };
        assert_eq!(estimate_eta(&progress), None);
    }
}
