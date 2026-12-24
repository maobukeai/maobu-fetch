//! 无写入的磁力元数据预览。
use super::BtEngine;
use std::time::Duration;

impl BtEngine {
    pub async fn inspect_magnet(
        &self,
        magnet_url: &str,
        timeout_secs: u64,
    ) -> Result<crate::models::BtTorrentInspectResult, String> {
        let magnet = super::magnet::parse_magnet(magnet_url)?;
        let response = tokio::time::timeout(Duration::from_secs(timeout_secs), async {
            let session = self.get_or_init_session(None).await?;
            let settings = self.last_settings.lock().await.clone().unwrap_or_default();
            self.fetch_magnet_metadata(&session, &settings, magnet).await
        })
        .await
        .map_err(|_| "预览磁力元数据超时。可直接开始下载，在后台继续查找节点")??;

        match response {
            librqbit::AddTorrentResponse::ListOnly(resp) =>
                super::metainfo::inspect_metadata(&resp.info, resp.info_hash.as_string()),
            _ => Err("未能解析磁力元数据响应".into()),
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[tokio::test]
    async fn magnet_preview_deadline_includes_session_startup() {
        let temp = tempfile::tempdir().unwrap();
        let engine = BtEngine::with_data_dir(temp.path().join("session"));
        let _session_lock = engine.session.lock().await;
        let result = tokio::time::timeout(
            Duration::from_secs(3),
            engine.inspect_magnet("magnet:?xt=urn:btih:0123456789abcdef0123456789abcdef01234567", 1),
        ).await.unwrap().unwrap_err();
        assert!(result.contains("超时"));
    }

    #[tokio::test]
    async fn magnet_preview_timeout_closes_the_pending_peer_connection() {
        use tokio::io::AsyncReadExt;

        let temp = tempfile::tempdir().unwrap();
        let engine = BtEngine::with_data_dir(temp.path().join("session"));
        engine.get_or_init_session(None).await.unwrap();
        let blackhole = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
        let uri = format!("magnet:?xt=urn:btih:0123456789abcdef0123456789abcdef01234567&x.pe={}",
            blackhole.local_addr().unwrap());
        let peer = async {
            let (mut stream, _) = blackhole.accept().await.unwrap();
            let mut handshake = Vec::new();
            stream.read_to_end(&mut handshake).await.unwrap();
            assert!(!handshake.is_empty());
        };
        let (result, ()) = tokio::time::timeout(Duration::from_secs(5), async {
            tokio::join!(engine.inspect_magnet(&uri, 2), peer)
        }).await.unwrap();
        assert!(result.unwrap_err().contains("超时"));
        assert!(engine.bindings.lock().await.is_empty());
        engine.shutdown().await.unwrap();
    }
}
