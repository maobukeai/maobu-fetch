//! Telegram MTProto group/channel dialog listing and batch media history scanner.
//!
//! Enforces mandatory `noforwards` content protection at BOTH chat/channel level and
//! individual message level (`AGENTS.md §6`).
use super::{
    inspect::{
        check_peer_noforwards, check_raw_message_noforwards, extract_downloadable,
        message_date_iso, message_timestamp, resolve_private_channel, MtprotoAttachmentView,
        ResolvedItem,
    },
    redact_invocation_error,
    session_store::EncryptedSession,
};
use crate::media_platforms::telegram as public_tg;
use grammers_client::{message::Message, peer::Peer, Client};
use grammers_session::types::PeerRef;
use grammers_tl_types as tl;
use serde::{Deserialize, Serialize};

const MAX_DIALOGS: usize = 150;
const DEFAULT_LIMIT: usize = 40;
const MAX_LIMIT: usize = 100;
pub(super) const MAX_BATCH_CACHE_ITEMS: usize = 500;

#[derive(Debug, Clone, PartialEq, Eq)]
pub(crate) enum ChatTarget {
    Public { username: String },
    PrivateChannel { channel_id: i64 },
    BasicChat { chat_id: i64 },
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub(crate) enum MediaFilterKind {
    All,
    Video,
    Image,
    Audio,
    Document,
}

impl MediaFilterKind {
    pub(crate) fn matches(self, kind: &str) -> bool {
        match self {
            Self::All => true,
            Self::Video => kind == "video",
            Self::Image => kind == "image",
            Self::Audio => kind == "audio",
            Self::Document => kind == "document",
        }
    }

    fn server_filter(self) -> Option<tl::enums::MessagesFilter> {
        match self {
            Self::Video => Some(tl::enums::MessagesFilter::InputMessagesFilterVideo),
            Self::Image => Some(tl::enums::MessagesFilter::InputMessagesFilterPhotos),
            Self::Document => Some(tl::enums::MessagesFilter::InputMessagesFilterDocument),
            Self::All | Self::Audio => None,
        }
    }
}

#[derive(Clone, Serialize)]
pub(crate) struct MtprotoDialogView {
    pub peer_id: i64,
    pub peer_kind: &'static str,
    pub title: String,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub username: Option<String>,
    pub target: String,
    pub protected: bool,
}

#[derive(Debug, Clone, Deserialize)]
pub(crate) struct MtprotoChatScanRequest {
    pub target: String,
    #[serde(default)]
    pub limit: Option<usize>,
    #[serde(default)]
    pub before_id: Option<i32>,
    #[serde(default)]
    pub date_from: Option<String>,
    #[serde(default)]
    pub date_to: Option<String>,
    #[serde(default)]
    pub utc_offset_minutes: Option<i32>,
    #[serde(default)]
    pub media_filter: Option<String>,
    #[serde(default)]
    pub append_key: Option<String>,
}

#[derive(Clone, Serialize)]
pub(crate) struct MtprotoChatScanResult {
    pub key: String,
    pub target: String,
    pub title: String,
    pub attachments: Vec<MtprotoAttachmentView>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub next_before_id: Option<i32>,
    pub scanned_messages: usize,
    pub skipped_protected: usize,
    pub has_more: bool,
}

pub(crate) fn parse_media_filter(raw: Option<&str>) -> Result<MediaFilterKind, String> {
    match raw.map(str::trim).filter(|s| !s.is_empty()) {
        None | Some("all") => Ok(MediaFilterKind::All),
        Some("video") => Ok(MediaFilterKind::Video),
        Some("image") => Ok(MediaFilterKind::Image),
        Some("audio") => Ok(MediaFilterKind::Audio),
        Some("document") => Ok(MediaFilterKind::Document),
        Some(_) => Err("不支持的媒体类型筛选（可选：all / video / image / audio / document）".into()),
    }
}

fn is_leap_year(year: i32) -> bool {
    (year % 4 == 0 && year % 100 != 0) || year % 400 == 0
}

fn days_in_month(year: i32, month: u32) -> u32 {
    match month {
        1 | 3 | 5 | 7 | 8 | 10 | 12 => 31,
        4 | 6 | 9 | 11 => 30,
        2 if is_leap_year(year) => 29,
        2 => 28,
        _ => 0,
    }
}

/// Howard Hinnant's algorithm: Gregorian `(year, month, day)` -> days since 1970-01-01.
fn days_from_civil(year: i32, month: u32, day: u32) -> i64 {
    let y = i64::from(year) - if month <= 2 { 1 } else { 0 };
    let era = if y >= 0 { y } else { y - 399 } / 400;
    let yoe = y - era * 400;
    let m = i64::from(month);
    let doy = (153 * (m + if m > 2 { -3 } else { 9 }) + 2) / 5 + i64::from(day) - 1;
    let doe = yoe * 365 + yoe / 4 - yoe / 100 + doy;
    era * 146_097 + doe - 719_468
}

fn parse_ymd(raw: &str, label: &str) -> Result<(i32, u32, u32), String> {
    let s = raw.trim();
    let bytes = s.as_bytes();
    if bytes.len() != 10
        || bytes[4] != b'-'
        || bytes[7] != b'-'
        || !bytes
            .iter()
            .enumerate()
            .all(|(i, b)| i == 4 || i == 7 || b.is_ascii_digit())
    {
        return Err(format!("{label}格式无效，请使用 YYYY-MM-DD"));
    }
    let year: i32 = s[0..4]
        .parse()
        .map_err(|_| format!("{label}格式无效，请使用 YYYY-MM-DD"))?;
    let month: u32 = s[5..7]
        .parse()
        .map_err(|_| format!("{label}格式无效，请使用 YYYY-MM-DD"))?;
    let day: u32 = s[8..10]
        .parse()
        .map_err(|_| format!("{label}格式无效，请使用 YYYY-MM-DD"))?;
    let max_day = days_in_month(year, month);
    if year < 1970 || !(1..=12).contains(&month) || day == 0 || day > max_day {
        return Err(format!("{label}格式无效，请使用 YYYY-MM-DD"));
    }
    Ok((year, month, day))
}

/// Converts optional local `YYYY-MM-DD` date bounds into inclusive UTC Unix timestamps `(min_ts, max_ts)`.
pub(crate) fn parse_date_bounds(
    date_from: Option<&str>,
    date_to: Option<&str>,
    utc_offset_minutes: i32,
) -> Result<(Option<i64>, Option<i64>), String> {
    if !(-720..=840).contains(&utc_offset_minutes) {
        return Err("本地时区偏移超出有效范围".into());
    }
    let from_date = match date_from.map(str::trim).filter(|s| !s.is_empty()) {
        Some(s) => Some(parse_ymd(s, "开始日期")?),
        None => None,
    };
    let to_date = match date_to.map(str::trim).filter(|s| !s.is_empty()) {
        Some(s) => Some(parse_ymd(s, "结束日期")?),
        None => None,
    };
    if let (Some(f), Some(t)) = (from_date, to_date) {
        if f > t {
            return Err("开始日期必须早于或等于结束日期".into());
        }
    }
    let offset_secs = i64::from(utc_offset_minutes) * 60;
    let min_ts = from_date.map(|(y, m, d)| days_from_civil(y, m, d) * 86_400 - offset_secs);
    let max_ts = to_date.map(|(y, m, d)| days_from_civil(y, m, d) * 86_400 + 86_399 - offset_secs);
    Ok((min_ts, max_ts))
}

fn is_valid_username(value: &str) -> bool {
    let bytes = value.as_bytes();
    if bytes.is_empty() || bytes.len() > 32 || !bytes[0].is_ascii_alphabetic() {
        return false;
    }
    if !bytes
        .iter()
        .all(|b| b.is_ascii_alphanumeric() || *b == b'_')
    {
        return false;
    }
    !matches!(
        value.to_ascii_lowercase().as_str(),
        "addemoji"
            | "addlist"
            | "addstickers"
            | "auth"
            | "c"
            | "contact"
            | "invoice"
            | "joinchat"
            | "login"
            | "proxy"
            | "s"
            | "share"
            | "socks"
    )
}

/// Parses a Telegram group/channel target from a URL, message link, `@username`, or `tg://chat/<id>`.
pub(crate) fn parse_chat_target(raw: &str) -> Result<(ChatTarget, String), String> {
    let trimmed = raw.trim();
    if trimmed.is_empty() || trimmed.len() > 2048 {
        return Err("请粘贴 Telegram 群组、频道链接或 @用户名".into());
    }
    if let Some(rest) = trimmed.strip_prefix('@') {
        if is_valid_username(rest) {
            return Ok((
                ChatTarget::Public {
                    username: rest.to_owned(),
                },
                format!("https://t.me/{rest}"),
            ));
        }
        return Err("Telegram @用户名格式无效".into());
    }
    if let Some(rest) = trimmed
        .strip_prefix("tg://chat/")
        .or_else(|| trimmed.strip_prefix("TG://chat/"))
    {
        let clean = rest.split(['/', '?', '#']).next().unwrap_or("");
        let chat_id = clean
            .parse::<i64>()
            .ok()
            .filter(|v| *v > 0)
            .ok_or_else(|| "Telegram 群组编号无效".to_owned())?;
        return Ok((ChatTarget::BasicChat { chat_id }, format!("tg://chat/{chat_id}")));
    }
    let url = public_tg::normalize_official_url(trimmed)
        .ok_or_else(|| "请粘贴有效的 Telegram 群组/频道链接（支持 t.me/群名、t.me/c/编号 与 @用户名）".to_owned())?;
    let parts: Vec<&str> = url
        .path()
        .trim_matches('/')
        .split('/')
        .filter(|s| !s.is_empty())
        .collect();
    match parts.as_slice() {
        ["c", ch] | ["c", ch, _] | ["c", ch, _, _] => {
            let channel_id = ch
                .parse::<i64>()
                .ok()
                .filter(|v| *v > 0)
                .ok_or_else(|| "Telegram 私有频道/群组编号无效".to_owned())?;
            Ok((
                ChatTarget::PrivateChannel { channel_id },
                format!("https://t.me/c/{channel_id}"),
            ))
        }
        ["s", user] | ["s", user, _] | ["s", user, _, _] if is_valid_username(user) => Ok((
            ChatTarget::Public {
                username: (*user).to_owned(),
            },
            format!("https://t.me/{user}"),
        )),
        [user] | [user, _] | [user, _, _] if is_valid_username(user) => Ok((
            ChatTarget::Public {
                username: (*user).to_owned(),
            },
            format!("https://t.me/{user}"),
        )),
        _ => Err("暂不支持邀请链接，请先在 Telegram 加入群组后再粘贴群链接或从会话列表选择".into()),
    }
}

pub(crate) async fn list_dialogs(client: &Client) -> Result<Vec<MtprotoDialogView>, String> {
    let mut dialogs = client.iter_dialogs();
    let mut out = Vec::new();
    let mut scanned = 0usize;
    while let Some(dialog) = dialogs
        .next()
        .await
        .map_err(redact_invocation_error)?
    {
        scanned += 1;
        let peer = dialog.peer();
        let Some(bare_id) = peer.id().bare_id() else {
            if scanned >= MAX_DIALOGS * 2 {
                break;
            }
            continue;
        };
        let (peer_kind, target) = match peer {
            Peer::Channel(ch) => {
                let target = ch
                    .username()
                    .filter(|u| is_valid_username(u))
                    .map(|u| format!("https://t.me/{u}"))
                    .unwrap_or_else(|| format!("https://t.me/c/{bare_id}"));
                let kind = if ch.raw.megagroup { "group" } else { "channel" };
                (kind, target)
            }
            Peer::Group(g) => {
                let target = match &g.raw {
                    tl::enums::Chat::Channel(ch) => ch
                        .username
                        .as_deref()
                        .filter(|u| is_valid_username(u))
                        .map(|u| format!("https://t.me/{u}"))
                        .unwrap_or_else(|| format!("https://t.me/c/{bare_id}")),
                    _ => format!("tg://chat/{bare_id}"),
                };
                ("group", target)
            }
            _ => {
                if scanned >= MAX_DIALOGS * 2 {
                    break;
                }
                continue;
            }
        };
        let title = peer
            .name()
            .map(str::trim)
            .filter(|s| !s.is_empty())
            .unwrap_or("未命名群组/频道")
            .to_owned();
        let username = peer
            .username()
            .filter(|u| !u.trim().is_empty())
            .map(str::to_owned);
        let protected = check_peer_noforwards(peer).is_err();
        out.push(MtprotoDialogView {
            peer_id: bare_id,
            peer_kind,
            title,
            username,
            target,
            protected,
        });
        if out.len() >= MAX_DIALOGS || scanned >= MAX_DIALOGS * 2 {
            break;
        }
    }
    Ok(out)
}

async fn resolve_chat_peer(
    client: &Client,
    session: &EncryptedSession,
    target: &ChatTarget,
) -> Result<(Peer, PeerRef, String), String> {
    let peer = match target {
        ChatTarget::Public { username } => client
            .resolve_username(username)
            .await
            .map_err(redact_invocation_error)?
            .ok_or_else(|| format!("未找到 Telegram 频道或群组 @{username}"))?,
        ChatTarget::PrivateChannel { channel_id } => {
            resolve_private_channel(client, session, *channel_id).await?
        }
        ChatTarget::BasicChat { chat_id } => resolve_basic_chat(client, *chat_id).await?,
    };
    check_peer_noforwards(&peer)?;
    let pref = peer
        .to_ref()
        .await
        .map_err(|_| "无法获取该群组或频道的访问引用".to_owned())?
        .ok_or_else(|| "无法获取该群组或频道的访问引用".to_owned())?;
    let title = peer
        .name()
        .map(str::trim)
        .filter(|s| !s.is_empty())
        .map(str::to_owned)
        .unwrap_or_else(|| match target {
            ChatTarget::Public { username } => format!("@{username}"),
            ChatTarget::PrivateChannel { channel_id } => format!("私有频道 {channel_id}"),
            ChatTarget::BasicChat { chat_id } => format!("群组 {chat_id}"),
        });
    Ok((peer, pref, title))
}

async fn resolve_basic_chat(client: &Client, chat_id: i64) -> Result<Peer, String> {
    let mut dialogs = client.iter_dialogs();
    let mut scanned = 0usize;
    while let Some(dialog) = dialogs
        .next()
        .await
        .map_err(redact_invocation_error)?
    {
        let peer = dialog.peer();
        if peer.id().bare_id() == Some(chat_id) {
            return Ok(peer.clone());
        }
        scanned += 1;
        if scanned >= 400 {
            break;
        }
    }
    Err("未在当前账号的会话列表中找到该群组，请先在 Telegram 加入后再试".into())
}

fn message_url_for(target: &ChatTarget, msg_id: i32) -> String {
    match target {
        ChatTarget::Public { username } => format!("https://t.me/{username}/{msg_id}"),
        ChatTarget::PrivateChannel { channel_id } => {
            format!("https://t.me/c/{channel_id}/{msg_id}")
        }
        ChatTarget::BasicChat { chat_id } => format!("tg://chat/{chat_id}/{msg_id}"),
    }
}

pub(crate) struct ChatScanBatch {
    pub canonical_target: String,
    pub title: String,
    pub items: Vec<ResolvedItem>,
    pub next_before_id: Option<i32>,
    pub scanned_messages: usize,
    pub skipped_protected: usize,
    pub has_more: bool,
}

pub(crate) async fn scan_chat_history(
    client: &Client,
    session: &EncryptedSession,
    req: &MtprotoChatScanRequest,
    starting_id: usize,
) -> Result<ChatScanBatch, String> {
    let (target, canonical_target) = parse_chat_target(&req.target)?;
    let filter_kind = parse_media_filter(req.media_filter.as_deref())?;
    let utc_offset = req.utc_offset_minutes.unwrap_or(0);
    let (min_ts, max_ts) =
        parse_date_bounds(req.date_from.as_deref(), req.date_to.as_deref(), utc_offset)?;
    let limit = req.limit.unwrap_or(DEFAULT_LIMIT).clamp(1, MAX_LIMIT);
    let before_id = req.before_id.filter(|v| *v > 0);
    let max_scan = (limit.saturating_mul(5)).clamp(120, 400);

    let (_peer, peer_ref, peer_title) = resolve_chat_peer(client, session, &target).await?;

    let mut items = Vec::new();
    let mut scanned_messages = 0usize;
    let mut skipped_protected = 0usize;
    let mut last_seen_id: Option<i32> = None;
    let mut reached_end = false;
    let mut reached_min_date = false;

    let mut process_msg = |msg: Message| -> bool {
        scanned_messages += 1;
        let msg_id = msg.id();
        last_seen_id = Some(last_seen_id.map_or(msg_id, |prev| prev.min(msg_id)));
        let ts = message_timestamp(&msg.raw);
        if let Some(upper) = max_ts {
            if ts > upper {
                return scanned_messages < max_scan;
            }
        }
        if let Some(lower) = min_ts {
            if ts < lower {
                reached_min_date = true;
                return false;
            }
        }
        if check_raw_message_noforwards(&msg.raw).is_err() {
            skipped_protected += 1;
            return scanned_messages < max_scan;
        }
        let msg_url = message_url_for(&target, msg_id);
        let item_id = starting_id + items.len();
        if let Some(mut item) = extract_downloadable(&msg, &peer_title, &msg_url, item_id) {
            if filter_kind.matches(item.kind) {
                item.peer_ref = Some(peer_ref);
                item.date = message_date_iso(&msg);
                items.push(item);
            }
        }
        items.len() < limit && scanned_messages < max_scan
    };

    if let (Some(tl_filter), None) = (filter_kind.server_filter(), max_ts) {
        let mut iter = client
            .search_messages(peer_ref)
            .filter(tl_filter)
            .limit(max_scan);
        if let Some(offset) = before_id {
            iter = iter.offset_id(offset);
        }
        loop {
            match iter.next().await.map_err(redact_invocation_error)? {
                Some(msg) => {
                    if !process_msg(msg) {
                        break;
                    }
                }
                None => {
                    reached_end = true;
                    break;
                }
            }
        }
    } else {
        let mut iter = client.iter_messages(peer_ref).limit(max_scan);
        if let Some(offset) = before_id {
            iter = iter.offset_id(offset);
        } else if let Some(upper) = max_ts {
            let offset_date = i32::try_from(upper.saturating_add(1)).unwrap_or(i32::MAX);
            iter = iter.offset_date(offset_date);
        }
        loop {
            match iter.next().await.map_err(redact_invocation_error)? {
                Some(msg) => {
                    if !process_msg(msg) {
                        break;
                    }
                }
                None => {
                    reached_end = true;
                    break;
                }
            }
        }
    }

    let has_more = !reached_end && !reached_min_date && last_seen_id.is_some_and(|id| id > 1);
    let next_before_id = has_more.then_some(last_seen_id).flatten();

    Ok(ChatScanBatch {
        canonical_target,
        title: peer_title,
        items,
        next_before_id,
        scanned_messages,
        skipped_protected,
        has_more,
    })
}
