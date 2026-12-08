use super::{
    message_id, normalize_official_url,
    scan::{get_html, Post, MAX_POSTS},
    username, widget, ACCESS, REFERER,
};
use reqwest::Client;
use serde_json::{json, Value};

const PAGE_LIMIT: usize = 8;
const HTML_LIMIT: usize = 1024 * 1024;

#[derive(Clone, Copy, Debug, PartialEq, Eq, PartialOrd, Ord)]
struct Date {
    year: i32,
    month: u32,
    day: u32,
}

impl Date {
    fn parse(input: &str) -> Option<Self> {
        let nums = input.as_bytes();
        if nums.len() != 10
            || nums[4] != b'-'
            || nums[7] != b'-'
            || !nums
                .iter()
                .enumerate()
                .all(|(i, b)| i == 4 || i == 7 || b.is_ascii_digit())
        {
            return None;
        }
        let parts = Self {
            year: input[..4].parse().ok()?,
            month: input[5..7].parse().ok()?,
            day: input[8..].parse().ok()?,
        };
        (parts.year >= 1 && (1..=parts.days_in_month()).contains(&parts.day)).then_some(parts)
    }

    fn days_in_month(self) -> u32 {
        match self.month {
            1 | 3 | 5 | 7 | 8 | 10 | 12 => 31,
            4 | 6 | 9 | 11 => 30,
            2 if self.year % 4 == 0 && (self.year % 100 != 0 || self.year % 400 == 0) => 29,
            2 => 28,
            _ => 0,
        }
    }

    fn shift(mut self, day: i32) -> Self {
        if day > 0 {
            self.day += 1;
            if self.day > self.days_in_month() {
                self.day = 1;
                self.month += 1;
            }
            if self.month > 12 {
                self.month = 1;
                self.year += 1;
            }
        } else if day < 0 {
            if self.day == 1 {
                self.month = if self.month > 1 {
                    self.month - 1
                } else {
                    self.year -= 1;
                    12
                };
                self.day = self.days_in_month();
            } else {
                self.day -= 1;
            }
        }
        self
    }
}

fn parse_iso_offset(tail: &str) -> Option<i32> {
    if tail == "Z" {
        return Some(0);
    }
    let bytes = tail.as_bytes();
    if bytes.len() != 6 || bytes[3] != b':' || !matches!(bytes[0], b'+' | b'-') {
        return None;
    }
    let hours: i32 = tail.get(1..3)?.parse().ok()?;
    let mins: i32 = tail.get(4..6)?.parse().ok()?;
    if !(0..=14).contains(&hours) || !(0..60).contains(&mins) {
        return None;
    }
    let total = hours * 60 + mins;
    Some(if bytes[0] == b'-' { -total } else { total })
}

fn local_date(stamp: &str, offset: i32) -> Option<Date> {
    let date = Date::parse(stamp.get(..10)?)?;
    let hour: i32 = stamp.get(11..13)?.parse().ok()?;
    let mins: i32 = stamp.get(14..16)?.parse().ok()?;
    if stamp.as_bytes().get(10) != Some(&b'T')
        || stamp.as_bytes().get(13) != Some(&b':')
        || !(0..24).contains(&hour)
        || !(0..60).contains(&mins)
    {
        return None;
    }
    let source_offset = parse_iso_offset(stamp.get(19..)?)?;
    let utc_mins = hour * 60 + mins - source_offset;
    Some(date.shift((utc_mins + offset).div_euclid(1440)))
}

fn scope(input: &str) -> Option<(String, Option<u32>)> {
    if input.len() > 2048 {
        return None;
    }
    let url = normalize_official_url(input)?;
    let parts: Vec<_> = url.path().trim_matches('/').split('/').collect();
    match parts.as_slice() {
        [name] | ["s", name] if username(name) => Some(((*name).into(), None)),
        [name, post] | ["s", name, post] if username(name) => {
            Some(((*name).into(), Some(message_id(post)?)))
        }
        [name, topic, post] | ["s", name, topic, post]
            if username(name) && message_id(topic).is_some() =>
        {
            Some(((*name).into(), Some(message_id(post)?)))
        }
        _ => None,
    }
}

struct Row<'a> {
    id: u32,
    date: Date,
    stamp: &'a str,
    available: bool,
    snippet: Option<String>,
}

fn rows<'a>(html: &'a str, name: &str, offset: i32) -> Vec<Row<'a>> {
    widget::messages(html)
        .filter_map(|(post, tags)| {
            let (peer, id) = post.split_once('/')?;
            if !peer.eq_ignore_ascii_case(name) {
                return None;
            }
            let id = message_id(id)?;
            let stamp = tags
                .iter()
                .filter(|tag| !tag.close && tag.name.eq_ignore_ascii_case("time"))
                .find_map(|tag| widget::attr(tag.attrs, "datetime"))?;
            let available = !tags
                .iter()
                .any(|tag| !tag.close && widget::protected(tag.attrs))
                && tags.iter().any(|tag| {
                    !tag.close
                        && [
                            "tgme_widget_message_photo_wrap",
                            "tgme_widget_message_grouped_wrap",
                            "tgme_widget_message_video_player",
                            "tgme_widget_message_roundvideo_player",
                            "tgme_widget_message_roundvideo",
                            "tgme_widget_message_document_wrap",
                            "tgme_widget_message_voice",
                            "tgme_widget_message_audio",
                            "tgme_widget_message_voice_player",
                            "tgme_widget_message_audio_player",
                        ]
                        .iter()
                        .any(|class| widget::class(tag.attrs, class))
                });
            let snippet = available
                .then(|| widget::message_snippet(html, &tags))
                .flatten();
            Some(Row {
                id,
                date: local_date(stamp, offset)?,
                stamp,
                available,
                snippet,
            })
        })
        .collect()
}

fn cursor(html: &str) -> Option<u32> {
    widget::tags(html).find_map(|tag| {
        (!tag.close
            && tag.name.eq_ignore_ascii_case("a")
            && widget::class(tag.attrs, "js-messages_more"))
        .then(|| widget::attr(tag.attrs, "data-before").and_then(message_id))
        .flatten()
    })
}

pub(super) async fn list(client: &Client, input: &Value) -> Result<Value, String> {
    let (name, anchor) = input["scope_url"]
        .as_str()
        .and_then(scope)
        .ok_or("请粘贴有公开网页历史记录的 Telegram 群组或频道链接")?;
    let from = input["date_from"]
        .as_str()
        .and_then(Date::parse)
        .ok_or("请选择有效的开始日期")?;
    let to = input["date_to"]
        .as_str()
        .and_then(Date::parse)
        .ok_or("请选择有效的结束日期")?;
    if from > to {
        return Err("开始日期必须早于或等于结束日期".into());
    }
    let offset = input["utc_offset_minutes"].as_i64().unwrap_or_default();
    let offset = i32::try_from(offset)
        .ok()
        .filter(|n| (-720..=840).contains(n))
        .ok_or("本地时区不受支持")?;
    let mut before = match input.get("before") {
        Some(value) => Some(
            value
                .as_u64()
                .and_then(|id| u32::try_from(id).ok())
                .filter(|id| (1..=i32::MAX as u32).contains(id))
                .ok_or("历史页签已失效，请重新查询")?,
        ),
        None => anchor.filter(|id| *id < i32::MAX as u32).map(|id| id + 1),
    };
    let mut found = Vec::new();
    for _ in 0..PAGE_LIMIT {
        let page = before.map_or_else(
            || format!("{REFERER}s/{name}"),
            |id| format!("{REFERER}s/{name}?before={id}"),
        );
        let html =
            match get_html(client, &page, HTML_LIMIT).await {
                Ok(html) => html,
                Err(reason) if reason == ACCESS => return Err(
                    "Telegram 未开放这个群组或频道的匿名公开历史消息。请点击「网页授权下载」或展开「MTProto 原生多连接直连」登录后扫描。"
                        .into(),
                ),
                Err(reason) => {
                    return Err(reason
                        .split_once(": ")
                        .map_or(reason, |(_, message)| message)
                        .into())
                }
            };
        let mut matches = rows(&html, &name, offset);
        if matches.is_empty() {
            if found.is_empty() && !html.contains("tgme_channel_history") {
                return Err(
                    "Telegram 未开放这个群组或频道的匿名公开历史消息。请点击「网页授权下载」或展开「MTProto 原生多连接直连」登录后扫描。"
                        .into(),
                );
            }
            before = None;
            break;
        }
        matches.sort_unstable_by_key(|row| std::cmp::Reverse(row.id));
        matches.dedup_by_key(|row| row.id);
        let min_id = matches.last().map(|row| row.id);
        let oldest = matches.iter().map(|row| row.date).min();
        for row in matches.into_iter().filter(|row| {
            row.available && (from..=to).contains(&row.date) && before.is_none_or(|id| row.id < id)
        }) {
            if found.len() == MAX_POSTS {
                return Ok(json!({"posts":found,"next_before":row.id+1,"truncated":true}));
            }
            let title = match row.snippet {
                Some(snippet) => format!("Telegram {name}-{} · {snippet}", row.id),
                None => format!("Telegram {name}-{}", row.id),
            };
            let mut post = Post::empty(format!("{REFERER}{name}/{}", row.id), title);
            post.date = Some(row.stamp.into());
            found.push(post);
        }
        before = cursor(&html).filter(|id| {
            before.is_none_or(|prev| *id < prev) && min_id.is_some_and(|min| *id <= min)
        });
        if oldest.is_some_and(|date| date < from) || before.is_none() {
            before = None;
            break;
        }
    }
    Ok(json!({"posts":found,"next_before":before,"truncated":before.is_some()}))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn validates_dates_and_uses_local_midnight() {
        assert!(Date::parse("2024-02-29").is_some());
        assert!(Date::parse("2026-02-29").is_none());
        assert_eq!(
            local_date("2021-12-31T16:15:09+00:00", 480),
            Date::parse("2022-01-01")
        );
        assert_eq!(
            local_date("2020-03-01T01:00:00Z", -240),
            Date::parse("2020-02-29")
        );
        assert_eq!(
            local_date("2024-05-01T01:30:00+08:00", 0),
            Date::parse("2024-04-30")
        );
        assert_eq!(
            scope("http://www.t.me/s/TelegramTips/12/298"),
            Some(("TelegramTips".into(), Some(298)))
        );
        assert_eq!(
            scope("tg://resolve?domain=TelegramTips"),
            Some(("TelegramTips".into(), None))
        );
    }

    #[test]
    fn selects_only_history_from_requested_chat_and_ignores_protected_rows() {
        let html = r#"<a class="tme_messages_more js-messages_more" data-before="298"></a>
            <div class="tgme_widget_message" data-post="TelegramTips/298"><div class="tgme_widget_message_roundvideo_player"></div><div class="tgme_widget_message_text">圆视频说明</div><time datetime="2021-09-23T12:19:39+00:00"></time></div>
            <div class="tgme_widget_message" data-post="TelegramTips/299" data-noforwards><div class="tgme_widget_message_document_wrap"></div><time datetime="2021-09-23T12:19:39+00:00"></time></div>
            <div class="tgme_widget_message" data-post="Other/300"><div class="tgme_widget_message_document_wrap"></div><time datetime="2021-09-23T12:19:39+00:00"></time></div>"#;
        let found = rows(html, "telegramtips", 480);
        assert_eq!(found.len(), 2);
        assert!(found[0].available && !found[1].available);
        assert_eq!(found[0].snippet.as_deref(), Some("圆视频说明"));
        assert_eq!(cursor(html), Some(298));
    }
}
