//! 无写入的磁力元数据预览。
use super::BtEngine;
use crate::models::BtFileEntry;
use std::time::Duration;

impl BtEngine {
    pub async fn inspect_magnet(
        &self,
        magnet_url: &str,
        timeout_secs: u64,
    ) -> Result<crate::models::BtTorrentInspectResult, String> {
        let settings = self.last_settings.lock().await.clone().unwrap_or_default();
        let session = self.get_or_init_session(Some(&settings)).await?;
        let magnet_with_trackers = Self::enrich_magnet_url(magnet_url, &settings);

        let initial_peers = if timeout_secs >= 10 {
            if let Ok(info) = super::magnet::parse_magnet(magnet_url) {
                let peers = self
                    .fast_discover_dht_peers(
                        &session,
                        &info.info_hash,
                        &settings,
                        Duration::from_secs((timeout_secs / 2).clamp(4, 8)),
                    )
                    .await;
                (!peers.is_empty()).then_some(peers)
            } else {
                None
            }
        } else {
            None
        };

        let add_torrent = librqbit::AddTorrent::from_url(&magnet_with_trackers);
        let opts = librqbit::AddTorrentOptions {
            list_only: true,
            initial_peers,
            ..Default::default()
        };

        let fut = session.add_torrent(add_torrent, Some(opts));
        let response = match tokio::time::timeout(Duration::from_secs(timeout_secs), fut).await {
            Ok(Ok(resp)) => resp,
            Ok(Err(e)) => return Err(format!("获取磁力元数据失败: {e}")),
            Err(_) => {
                return Err("未能即时获取到磁力元数据（网络较慢或节点较少），建议直接点击【开始下载】，任务会在后台全速获取并开始下载".into())
            }
        };

        match response {
            librqbit::AddTorrentResponse::ListOnly(resp) => {
                let name = resp
                    .info
                    .name()
                    .map(|n| n.to_string())
                    .unwrap_or_else(|| "未命名种子".into());
                let mut files = Vec::new();
                let mut total_bytes = 0u64;
                for (idx, f) in resp.info.iter_file_details().enumerate() {
                    total_bytes += f.len;
                    files.push(BtFileEntry {
                        index: (idx + 1) as u32,
                        path: f.filename.to_string(),
                        length_bytes: f.len,
                        selected: true,
                        downloaded_bytes: 0,
                    });
                }
                Ok(crate::models::BtTorrentInspectResult {
                    info_hash: resp.info_hash.as_string(),
                    name,
                    total_bytes,
                    files,
                })
            }
            _ => Err("未能解析磁力元数据响应".into()),
        }
    }
}
