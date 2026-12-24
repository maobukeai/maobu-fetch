//! A single metadata lookup combines native discovery with supplemental peer hints.
use super::{magnet::{self, MagnetInfo, PeerHint}, BtEngine};
use crate::models::AppSettings;
use futures_util::{stream, Stream, StreamExt};
use librqbit::{AddTorrent, AddTorrentOptions, AddTorrentResponse, Session};
use std::{net::SocketAddr, sync::Arc, time::Duration};
use tokio::sync::oneshot;

pub(super) const DOWNLOAD_METADATA_TIMEOUT: Duration = Duration::from_secs(120);
const PEER_DNS_TIMEOUT: Duration = Duration::from_secs(2);

impl BtEngine {
    pub(super) async fn fetch_magnet_metadata(
        &self,
        session: &Arc<Session>,
        settings: &AppSettings,
        magnet: MagnetInfo,
    ) -> Result<AddTorrentResponse, String> {
        let use_assisted_dht = self.live_network_enabled() && settings.bt_dht_enabled;
        let uri = if self.live_network_enabled() {
            Self::magnet_uri_with_trackers(&magnet, settings)
        } else {
            magnet.to_uri()
        };
        let (send, recv) = oneshot::channel::<Vec<SocketAddr>>();
        let direct = direct_peers(magnet.peer_hints);
        let assisted = stream::once(async move { recv.await.unwrap_or_default() })
            .flat_map(stream::iter);
        let mut lookup = session.add_torrent_with_metadata_peers(
            AddTorrent::from_url(uri),
            Some(AddTorrentOptions { list_only: true, paused: true, ..Default::default() }),
            Some(stream::select(direct, assisted).boxed()),
        );
        let result = if use_assisted_dht {
            tokio::select! {
                biased;
                result = &mut lookup => result,
                peers = self.discover_metadata_peers(session, &magnet.info_hash, settings) => {
                    let _ = send.send(peers);
                    lookup.await
                }
            }
        } else {
            drop(send);
            lookup.await
        };
        result.map_err(|e| format!("获取磁力元数据失败：{e}。请检查 Tracker、节点或网络连接后重试"))
    }

    async fn discover_metadata_peers(
        &self,
        session: &Session,
        info_hash: &str,
        settings: &AppSettings,
    ) -> Vec<SocketAddr> {
        // 常用 Tracker 或直连节点可能已返回，延迟启动补充探测。
        tokio::time::sleep(Duration::from_secs(2)).await;
        self.fast_discover_dht_peers(session, info_hash, settings, Duration::from_secs(8)).await
    }

    fn magnet_uri_with_trackers(magnet: &MagnetInfo, settings: &AppSettings) -> String {
        let mut uri = magnet.to_uri();
        for tracker in Self::public_tracker_list(settings) {
            if !magnet.trackers.iter().any(|existing| existing.eq_ignore_ascii_case(&tracker)) {
                magnet::append_uri_parameter(&mut uri, "tr", &tracker);
            }
        }
        uri
    }

    #[cfg(test)]
    pub(super) fn enrich_magnet_url(original: &str, settings: &AppSettings) -> String {
        match magnet::parse_magnet(original) {
            Ok(magnet) => Self::magnet_uri_with_trackers(&magnet, settings),
            Err(_) => magnet::clean_magnet_input(original),
        }
    }
}

pub(super) fn direct_peers(mut hints: Vec<PeerHint>) -> impl Stream<Item = SocketAddr> {
    // Give literal addresses the first slots so slow DNS cannot delay those connections.
    hints.sort_by_key(|hint| matches!(hint, PeerHint::Host { .. }));
    stream::iter(hints)
        .map(resolve_peer_hint)
        .buffer_unordered(4)
        .flat_map(stream::iter)
        .take(magnet::MAX_PEER_HINTS)
}

async fn resolve_peer_hint(hint: PeerHint) -> Vec<SocketAddr> {
    match hint {
        PeerHint::Address(address) => vec![address],
        PeerHint::Host { name, port } => {
            match tokio::time::timeout(PEER_DNS_TIMEOUT, tokio::net::lookup_host((name.as_str(), port))).await {
                Ok(Ok(addresses)) => addresses.filter(|&address| magnet::peer_hint_allowed(address)).take(4).collect(),
                _ => Vec::new(),
            }
        }
    }
}
