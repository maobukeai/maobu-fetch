//! Stable file identity that carries no authority to access a Telegram message.
use grammers_client::{peer::Peer, Client};
use grammers_session::{
    types::{PeerAuth, PeerId, PeerKind, PeerRef},
    Session,
};
use grammers_tl_types::enums::InputFileLocation;
use serde::{Deserialize, Serialize};
use sha2::{Digest, Sha256};

use super::{
    inspect::{self, ResolvedItem, TargetLink},
    redact_invocation_error,
    session_store::EncryptedSession,
};

#[derive(Clone, Debug, Deserialize, PartialEq, Eq, Serialize)]
pub(crate) struct AttachmentIdentity {
    peer: PeerId,
    message_id: i32,
    file: AttachmentFile,
    pub(super) bytes: u64,
}

#[derive(Clone, Debug, Deserialize, PartialEq, Eq, Serialize)]
#[serde(tag = "kind", rename_all = "snake_case")]
enum AttachmentFile {
    Document {
        id: i64,
        variant: String,
    },
    Photo {
        id: i64,
        variant: String,
        embedded_sha256: Option<String>,
    },
}

impl AttachmentIdentity {
    pub(crate) fn extract(item: &ResolvedItem) -> Result<Self, String> {
        let peer = item.peer_ref.map(|reference| reference.id);
        let file = file_identity(item);
        match (peer, file) {
            (Some(peer), Some(file)) if peer.bare_id().is_some() && item.message_id > 0 => {
                Ok(Self {
                    peer,
                    message_id: item.message_id,
                    file,
                    bytes: item.bytes,
                })
            }
            _ => Err("无法确认 Telegram 原消息附件的身份，请重新解析后选择文件".into()),
        }
    }

    pub(super) async fn resolve(
        &self,
        client: &Client,
        session: &EncryptedSession,
        message_url: &str,
    ) -> Result<ResolvedItem, String> {
        let peer = self.resolve_peer(client, session, message_url).await?;
        if peer.id() != self.peer {
            return Err("Telegram 会话地址已变化，请从原消息重新选择附件".into());
        }
        let item = inspect::fetch_exact_item(client, peer, self.message_id, message_url, 0).await?;
        if Self::extract(&item)? != *self {
            return Err(
                "Telegram 原消息中的附件已变化，已保留原分片，请从原消息重新选择附件".into(),
            );
        }
        Ok(item)
    }

    async fn resolve_peer(
        &self,
        client: &Client,
        session: &EncryptedSession,
        message_url: &str,
    ) -> Result<Peer, String> {
        let id = self.peer.bare_id().ok_or("Telegram 会话编号无效")?;
        if self.peer.kind() == PeerKind::Chat {
            return client
                .resolve_peer(PeerRef {
                    id: self.peer,
                    auth: PeerAuth::default(),
                })
                .await
                .map_err(redact_invocation_error);
        }
        if let Some(auth) = session
            .peer(self.peer)
            .await
            .map_err(|_| "无法读取 Telegram 会话，请检查登录状态")?
            .and_then(|info| info.auth())
        {
            // The access authority comes from the currently authorized session.
            return client
                .resolve_peer(PeerRef {
                    id: self.peer,
                    auth,
                })
                .await
                .map_err(redact_invocation_error);
        }
        if let Ok((TargetLink::Public { username, .. }, _)) =
            inspect::parse_target_link(message_url)
        {
            return client
                .resolve_username(&username)
                .await
                .map_err(redact_invocation_error)?
                .ok_or_else(|| "Telegram 会话地址已失效，请从原消息重新选择附件".into());
        }
        if self.peer.kind() == PeerKind::Channel {
            return inspect::resolve_private_channel(client, session, id).await;
        }
        Err("当前 Telegram 账号无法定位原会话，请使用有权访问原消息的账号".into())
    }
}

pub(super) fn same_file(original: &ResolvedItem, fresh: &ResolvedItem) -> bool {
    if original.bytes != fresh.bytes || original.message_id != fresh.message_id {
        return false;
    }
    file_identity(original).is_some_and(|file| file_identity(fresh).as_ref() == Some(&file))
}

fn file_identity(item: &ResolvedItem) -> Option<AttachmentFile> {
    match &item.location {
        InputFileLocation::InputDocumentFileLocation(location) => Some(AttachmentFile::Document {
            id: location.id,
            variant: location.thumb_size.clone(),
        }),
        InputFileLocation::InputPhotoFileLocation(location) => Some(AttachmentFile::Photo {
            id: location.id,
            variant: location.thumb_size.clone(),
            embedded_sha256: item
                .embedded_bytes
                .as_ref()
                .map(|bytes| hex::encode(Sha256::digest(bytes))),
        }),
        _ => None,
    }
}

#[cfg(test)]
pub(crate) fn fixture_item(bytes: u64) -> ResolvedItem {
    ResolvedItem {
        id: 0,
        message_id: 91,
        message_url: "https://t.me/TelegramTips/91".into(),
        peer_ref: Some(PeerRef {
            id: PeerId::channel(91).unwrap(),
            auth: PeerAuth::from_hash(946),
        }),
        kind: "document",
        filename: "report.pdf".into(),
        mime: "application/pdf".into(),
        bytes,
        dc_id: Some(2),
        location: grammers_tl_types::types::InputDocumentFileLocation {
            id: 721,
            access_hash: 925,
            file_reference: vec![29, 41, 59],
            thumb_size: String::new(),
        }
        .into(),
        embedded_bytes: None,
        date: None,
    }
}
