//! Telegram MTProto message resolver and mandatory `noforwards` content-protection guard.
use super::session_store::EncryptedSession;
use crate::manager::safe_name;
use crate::media_platforms::telegram as public_tg;
use grammers_client::{
    media::{Downloadable, Media},
    message::Message,
    peer::Peer,
    Client,
};
use grammers_session::types::{PeerAuth, PeerId, PeerInfo, PeerRef};
use grammers_tl_types as tl;
use serde::Serialize;

pub(crate) const PROTECTED_ERROR: &str = "MEDIA_DRM_PROTECTED: Telegram 已限制保存这条消息的媒体。";

#[derive(Debug, Clone, PartialEq, Eq)]
pub(crate) enum TargetLink {
    Public { username: String, message_id: i32 },
    PrivateChannel { channel_id: i64, message_id: i32 },
}

#[derive(Clone)]
pub(crate) struct ResolvedItem {
    pub id: usize,
    pub message_id: i32,
    pub message_url: String,
    pub peer_ref: Option<PeerRef>,
    pub kind: &'static str,
    pub filename: String,
    pub mime: String,
    pub bytes: u64,
    pub dc_id: Option<i32>,
    pub location: tl::enums::InputFileLocation,
    pub embedded_bytes: Option<Vec<u8>>,
    pub date: Option<String>,
}

#[derive(Clone, Serialize)]
pub(crate) struct MtprotoAttachmentView {
    pub id: usize,
    pub message_id: i32,
    pub kind: &'static str,
    pub filename: String,
    pub mime: String,
    pub bytes: u64,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub date: Option<String>,
}

#[derive(Clone, Serialize)]
pub(crate) struct MtprotoInspectResult {
    pub key: String,
    pub url: String,
    pub title: String,
    pub attachments: Vec<MtprotoAttachmentView>,
}

/// Parses public (`t.me/<user>/<id>`, `t.me/s/<user>/<id>`, forum topic) and private
/// (`t.me/c/<channel_id>/<id>`, `tg://privatepost?...`, `tg://resolve?...`) links.
pub(crate) fn parse_target_link(raw: &str) -> Result<(TargetLink, String), String> {
    let url = public_tg::normalize_official_url(raw).ok_or_else(|| {
        "请粘贴有效的 Telegram 消息链接（支持公开频道、私有群组 t.me/c/... 与 tg:// 链接）"
            .to_owned()
    })?;
    let parts: Vec<&str> = url
        .path()
        .trim_matches('/')
        .split('/')
        .filter(|s| !s.is_empty())
        .collect();
    let parse_msg_id = |s: &str| -> Option<i32> {
        let id = s.parse::<i32>().ok()?;
        (id > 0).then_some(id)
    };
    let canonical = url.to_string();
    match parts.as_slice() {
        ["c", ch, post] | ["c", ch, _, post] => {
            let channel_id = ch
                .parse::<i64>()
                .ok()
                .filter(|v| *v > 0)
                .ok_or_else(|| "Telegram 私有频道编号无效".to_owned())?;
            let message_id =
                parse_msg_id(post).ok_or_else(|| "Telegram 消息编号无效".to_owned())?;
            Ok((
                TargetLink::PrivateChannel {
                    channel_id,
                    message_id,
                },
                canonical,
            ))
        }
        ["s", user, post] | [user, post] => {
            let message_id =
                parse_msg_id(post).ok_or_else(|| "Telegram 消息编号无效".to_owned())?;
            Ok((
                TargetLink::Public {
                    username: (*user).to_owned(),
                    message_id,
                },
                canonical,
            ))
        }
        ["s", user, topic, post] | [user, topic, post] if parse_msg_id(topic).is_some() => {
            let message_id =
                parse_msg_id(post).ok_or_else(|| "Telegram 消息编号无效".to_owned())?;
            Ok((
                TargetLink::Public {
                    username: (*user).to_owned(),
                    message_id,
                },
                canonical,
            ))
        }
        _ => Err(
            "请复制具体消息链接（例如 https://t.me/频道名/123 或 https://t.me/c/123456/789）"
                .into(),
        ),
    }
}

/// Enforces `AGENTS.md §6` & `docs/telegram-mtproto-sidecar-spec.md §5`:
/// if the owning chat/channel OR any message sets `noforwards = true`, abort immediately.
pub(crate) fn check_peer_noforwards(peer: &Peer) -> Result<(), String> {
    let blocked = match peer {
        Peer::Channel(ch) => ch.raw.noforwards,
        Peer::Group(g) => match &g.raw {
            tl::enums::Chat::Chat(c) => c.noforwards,
            tl::enums::Chat::Channel(c) => c.noforwards,
            _ => false,
        },
        Peer::User(_) | Peer::Community(_) => false,
    };
    if blocked {
        Err(PROTECTED_ERROR.into())
    } else {
        Ok(())
    }
}

pub(crate) fn check_raw_message_noforwards(raw: &tl::enums::Message) -> Result<(), String> {
    if matches!(raw, tl::enums::Message::Message(m) if m.noforwards) {
        Err(PROTECTED_ERROR.into())
    } else {
        Ok(())
    }
}

pub(crate) async fn inspect_message(
    client: &Client,
    session: &EncryptedSession,
    raw_url: &str,
) -> Result<(String, String, Vec<ResolvedItem>), String> {
    let (target, canonical) = parse_target_link(raw_url)?;
    let (peer_ref, peer_title, msg_id) = match &target {
        TargetLink::Public {
            username,
            message_id,
        } => {
            let peer = client
                .resolve_username(username)
                .await
                .map_err(super::redact_invocation_error)?
                .ok_or_else(|| format!("未找到 Telegram 频道或群组 @{username}"))?;
            check_peer_noforwards(&peer)?;
            let pref = peer
                .to_ref()
                .await
                .map_err(|_| "无法获取该频道的访问引用".to_owned())?
                .ok_or_else(|| "无法获取该频道的访问引用".to_owned())?;
            let title = peer.name().unwrap_or(username).to_owned();
            (pref, title, *message_id)
        }
        TargetLink::PrivateChannel {
            channel_id,
            message_id,
        } => {
            let peer = resolve_private_channel(client, session, *channel_id).await?;
            check_peer_noforwards(&peer)?;
            let pref = peer
                .to_ref()
                .await
                .map_err(|_| "无法获取该私有频道的访问引用".to_owned())?
                .ok_or_else(|| "无法获取该私有频道的访问引用".to_owned())?;
            let title = peer
                .name()
                .map(str::to_owned)
                .unwrap_or_else(|| format!("私有频道 {channel_id}"));
            (pref, title, *message_id)
        }
    };

    let fetched = client
        .get_messages_by_id(peer_ref, &[msg_id])
        .await
        .map_err(super::redact_invocation_error)?;
    let primary = fetched
        .into_iter()
        .flatten()
        .next()
        .ok_or_else(|| "未找到该消息，请确认当前登录账号已加入目标群组或频道".to_owned())?;

    check_raw_message_noforwards(&primary.raw)?;

    let mut messages = vec![primary.clone()];
    if let Some(group_id) = primary.grouped_id() {
        let start = (msg_id - 9).max(1);
        let ids: Vec<i32> = (start..=msg_id.saturating_add(9))
            .filter(|id| *id != msg_id)
            .collect();
        if let Ok(neighbors) = client.get_messages_by_id(peer_ref, &ids).await {
            for msg in neighbors.into_iter().flatten() {
                if msg.grouped_id() == Some(group_id) {
                    check_raw_message_noforwards(&msg.raw)?;
                    messages.push(msg);
                }
            }
            messages.sort_by_key(|m| m.id());
            messages.dedup_by_key(|m| m.id());
        }
    }

    let mut items = Vec::new();
    for msg in &messages {
        if let Some(mut item) = extract_downloadable(msg, &peer_title, &canonical, items.len()) {
            item.peer_ref = Some(peer_ref);
            items.push(item);
        }
    }
    if items.is_empty() {
        return Err("该 Telegram 消息不包含可下载的文件、视频、图片或音频附件".into());
    }
    let title = format!("Telegram · {peer_title} #{msg_id}");
    Ok((canonical, title, items))
}

/// Recheck both protection markers and resolve the exact attachment the user selected.
pub(crate) async fn revalidate_item(
    client: &Client,
    session: &EncryptedSession,
    item: &ResolvedItem,
) -> Result<ResolvedItem, String> {
    let fresh = if let Some(peer_ref) = item.peer_ref {
        let peer = client
            .resolve_peer(peer_ref)
            .await
            .map_err(super::redact_invocation_error)?;
        Some(fetch_exact_item(client, peer, item.message_id, &item.message_url, item.id).await?)
    } else {
        let (_, _, items) = inspect_message(client, session, &item.message_url).await?;
        items
            .into_iter()
            .find(|cand| cand.message_id == item.message_id)
    };
    let mut fresh = fresh.ok_or("Telegram 原消息已删除或移除附件，请重新解析原消息")?;
    if !same_attachment(item, &fresh) {
        return Err("Telegram 原消息中的附件已变化，请重新解析后选择文件".into());
    }
    fresh.peer_ref = item.peer_ref.or(fresh.peer_ref);
    Ok(fresh)
}

pub(super) fn same_attachment(original: &ResolvedItem, fresh: &ResolvedItem) -> bool {
    super::attachment_identity::same_file(original, fresh)
}

pub(super) async fn fetch_exact_item(
    client: &Client,
    peer: Peer,
    message_id: i32,
    message_url: &str,
    index: usize,
) -> Result<ResolvedItem, String> {
    check_peer_noforwards(&peer)?;
    let peer_ref = peer
        .to_ref()
        .await
        .map_err(|_| "无法获取 Telegram 原会话的访问引用")?
        .ok_or("无法获取 Telegram 原会话的访问引用")?;
    let messages = client
        .get_messages_by_id(peer_ref, &[message_id])
        .await
        .map_err(super::redact_invocation_error)?;
    let message = messages
        .into_iter()
        .flatten()
        .find(|msg| msg.id() == message_id)
        .ok_or("Telegram 原消息已删除或当前账号无权访问")?;
    check_raw_message_noforwards(&message.raw)?;
    let mut item = extract_downloadable(&message, "", message_url, index)
        .ok_or("Telegram 原消息已移除附件，请重新解析原消息")?;
    item.peer_ref = Some(peer_ref);
    Ok(item)
}

pub(super) async fn resolve_private_channel(
    client: &Client,
    session: &EncryptedSession,
    channel_id: i64,
) -> Result<Peer, String> {
    if let Some(PeerInfo::Channel {
        id,
        auth: Some(auth),
        ..
    }) = session.find_channel_peer(channel_id)
    {
        let input = tl::enums::InputChannel::Channel(tl::types::InputChannel {
            channel_id: id,
            access_hash: auth.hash(),
        });
        if let Ok(tl::enums::messages::Chats::Chats(chats)) = client
            .invoke(&tl::functions::channels::GetChannels { id: vec![input] })
            .await
        {
            if let Some(chat) = chats.chats.into_iter().next() {
                return Ok(Peer::from_raw(client, chat));
            }
        }
    }
    let mut dialogs = client.iter_dialogs();
    let mut scanned = 0usize;
    while let Some(dialog) = dialogs
        .next()
        .await
        .map_err(super::redact_invocation_error)?
    {
        let peer = dialog.peer();
        if peer.id() == PeerId::channel(channel_id).ok_or("Telegram 频道编号无效")? {
            return Ok(peer.clone());
        }
        scanned += 1;
        if scanned >= 400 {
            break;
        }
    }
    Err("未在当前账号的会话列表中找到该私有频道/群组，请先在 Telegram 加入后再试".into())
}

pub(super) fn message_timestamp(raw: &tl::enums::Message) -> i64 {
    match raw {
        tl::enums::Message::Message(m) => i64::from(m.date),
        tl::enums::Message::Service(m) => i64::from(m.date),
        tl::enums::Message::Empty(_) => 0,
    }
}

pub(super) fn message_date_iso(msg: &Message) -> Option<String> {
    let ts = message_timestamp(&msg.raw);
    if ts <= 0 {
        return None;
    }
    let days = ts.div_euclid(86_400);
    let secs = ts.rem_euclid(86_400);
    let z = days + 719_468;
    let era = if z >= 0 { z } else { z - 146_096 } / 146_097;
    let doe = z - era * 146_097;
    let yoe = (doe - doe / 1460 + doe / 36_524 - doe / 146_096) / 365;
    let y = yoe + era * 400;
    let doy = doe - (365 * yoe + yoe / 4 - yoe / 100);
    let mp = (5 * doy + 2) / 153;
    let d = doy - (153 * mp + 2) / 5 + 1;
    let m = mp + if mp < 10 { 3 } else { -9 };
    let year = y + if m <= 2 { 1 } else { 0 };
    let hour = secs / 3600;
    let min = (secs % 3600) / 60;
    let sec = secs % 60;
    Some(format!(
        "{year:04}-{m:02}-{d:02}T{hour:02}:{min:02}:{sec:02}Z"
    ))
}

pub(super) fn extract_downloadable(
    msg: &Message,
    peer_title: &str,
    message_url: &str,
    index: usize,
) -> Option<ResolvedItem> {
    let media = msg.media()?;
    match media {
        Media::Document(doc) => {
            let raw_doc = match &doc.raw.document {
                Some(tl::enums::Document::Document(d)) => d,
                _ => return None,
            };
            let location = doc.to_raw_input_location()?;
            let bytes = raw_doc.size.max(0) as u64;
            let mime = raw_doc.mime_type.clone();
            let (kind, fallback_ext, attr_name) =
                inspect_document_attrs(&raw_doc.attributes, &mime);
            let filename = attr_name
                .map(|n| safe_name(&n))
                .filter(|n| !n.is_empty())
                .unwrap_or_else(|| {
                    safe_name(&format!(
                        "{}-{}-{}.{}",
                        peer_title,
                        msg.id(),
                        index + 1,
                        fallback_ext
                    ))
                });
            Some(ResolvedItem {
                id: index,
                message_id: msg.id(),
                message_url: message_url.to_owned(),
                peer_ref: None,
                kind,
                filename,
                mime,
                bytes,
                dc_id: Some(raw_doc.dc_id),
                location,
                embedded_bytes: None,
                date: message_date_iso(msg),
            })
        }
        Media::Photo(photo) => {
            let embedded = photo.to_data();
            let location = photo.to_raw_input_location();
            if embedded.is_none() && location.is_none() {
                return None;
            }
            let bytes = embedded
                .as_ref()
                .map(|b| b.len() as u64)
                .or_else(|| photo.size().map(|s| s as u64))
                .unwrap_or(0);
            let filename = safe_name(&format!("{}-{}-{}.jpg", peer_title, msg.id(), index + 1));
            Some(ResolvedItem {
                id: index,
                message_id: msg.id(),
                message_url: message_url.to_owned(),
                peer_ref: None,
                kind: "image",
                filename,
                mime: "image/jpeg".into(),
                bytes,
                dc_id: photo.dc_id(),
                location: location.unwrap_or_else(|| {
                    tl::enums::InputFileLocation::InputPhotoFileLocation(
                        tl::types::InputPhotoFileLocation {
                            id: 0,
                            access_hash: 0,
                            file_reference: Vec::new(),
                            thumb_size: String::new(),
                        },
                    )
                }),
                embedded_bytes: embedded,
                date: message_date_iso(msg),
            })
        }
        _ => None,
    }
}

fn inspect_document_attrs(
    attrs: &[tl::enums::DocumentAttribute],
    mime: &str,
) -> (&'static str, &'static str, Option<String>) {
    let mut name = None;
    let mut is_video = false;
    let mut is_audio = false;
    let mut is_image = false;
    for attr in attrs {
        match attr {
            tl::enums::DocumentAttribute::Filename(f) if !f.file_name.trim().is_empty() => {
                name = Some(f.file_name.clone());
            }
            tl::enums::DocumentAttribute::Video(_) | tl::enums::DocumentAttribute::Animated => {
                is_video = true;
            }
            tl::enums::DocumentAttribute::Audio(_) => is_audio = true,
            tl::enums::DocumentAttribute::ImageSize(_) => is_image = true,
            _ => {}
        }
    }
    let kind = if is_video || mime.starts_with("video/") {
        "video"
    } else if is_audio || mime.starts_with("audio/") {
        "audio"
    } else if is_image || mime.starts_with("image/") {
        "image"
    } else {
        "document"
    };
    let ext = match mime {
        "video/mp4" => "mp4",
        "video/x-matroska" => "mkv",
        "video/webm" => "webm",
        "video/quicktime" => "mov",
        "audio/mpeg" => "mp3",
        "audio/ogg" | "application/ogg" => "ogg",
        "audio/flac" => "flac",
        "audio/mp4" => "m4a",
        "image/png" => "png",
        "image/webp" => "webp",
        "image/gif" => "gif",
        "image/jpeg" => "jpg",
        "application/pdf" => "pdf",
        "application/zip" => "zip",
        "application/vnd.android.package-archive" => "apk",
        _ => match kind {
            "video" => "mp4",
            "audio" => "ogg",
            "image" => "jpg",
            _ => "bin",
        },
    };
    (kind, ext, name)
}

#[allow(dead_code)]
fn _peer_ref_helper(id: PeerId, auth: PeerAuth) -> PeerRef {
    PeerRef { id, auth }
}
