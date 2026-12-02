use super::{media, public_post, widget, PublicPost};
use crate::manager::safe_name;
use serde::Serialize;
use std::collections::HashSet;
use url::Url;

#[derive(Clone, Copy, PartialEq, Eq, Serialize)]
#[serde(rename_all = "lowercase")]
pub(super) enum Kind {
    Video,
    Image,
    Audio,
    Document,
}

pub(super) struct Candidate {
    pub url: Url,
    pub kind: Kind,
    pub name: Option<String>,
    pub message: u32,
}

pub(super) struct Found {
    pub items: Vec<Candidate>,
    pub listed: usize,
    pub blocked: bool,
    pub too_big: bool,
    pub document: Option<String>,
    pub document_extra: Option<String>,
    pub snippet: Option<String>,
}

fn cdn(raw: &str) -> Option<Url> {
    let value = widget::html_value(raw);
    let url = Url::parse(value.trim()).ok()?;
    media(&url).then_some(url)
}

fn image(style: &str) -> Option<Url> {
    let lower = style.to_ascii_lowercase();
    let idx = lower.find("background-image")?;
    let rest = style.get(idx + "background-image".len()..)?;
    let (_, after_colon) = rest.split_once(':')?;
    let after_colon = after_colon.trim_start();
    let after_url = after_colon
        .get(..4)
        .filter(|prefix| prefix.eq_ignore_ascii_case("url("))
        .and_then(|_| after_colon.get(4..))?;
    let (part, _) = after_url.split_once(')')?;
    cdn(part.trim().trim_matches(['\'', '"']))
}

fn member_id(href: &str, post: &PublicPost<'_>, grouped: bool) -> Option<u32> {
    let url = Url::parse(&widget::html_value(href)).ok()?;
    if !super::official(&url) {
        return None;
    }
    let member = public_post(&url).ok()?;
    (member.username.eq_ignore_ascii_case(post.username)
        && (member.id == post.id || grouped && url.query_pairs().any(|(key, _)| key == "single")))
    .then_some(member.id)
}

struct Wrapper {
    kind: Kind,
    source: Option<Url>,
    name: Option<String>,
    message: u32,
}

fn emit(holder: &mut Option<Wrapper>, result: &mut Found) {
    let Some(route) = holder.take() else {
        return;
    };
    result.listed += 1;
    if route.kind == Kind::Document && result.document.is_none() {
        result.document = route.name.clone();
    }
    if let Some(url) = route.source {
        if !result.items.iter().any(|existing| existing.url == url) {
            result.items.push(Candidate {
                url,
                kind: route.kind,
                name: route.name,
                message: route.message,
            });
        } else {
            result.listed -= 1;
        }
    }
}

fn read_text(html: &str, start: usize) -> Option<String> {
    let tail = html.get(start..)?;
    let raw = tail.split('<').next()?.trim();
    if raw.is_empty() {
        return None;
    }
    Some(widget::html_value(raw))
}

fn is_media_too_big(html: &str, tag: &widget::Tag<'_>) -> bool {
    if !widget::class(tag.attrs, "message_media_not_supported_label") {
        return false;
    }
    read_text(html, tag.end)
        .map(|text| text.to_ascii_lowercase().contains("too big"))
        .unwrap_or(false)
}

pub(super) fn discover(html: &str, post: &PublicPost<'_>) -> Option<Found> {
    let mut matching = widget::messages(html).filter(|(identity, _)| post.matches(identity));
    let (_, tags) = matching.next()?;
    if matching.next().is_some() {
        return None;
    }
    let grouped = tags
        .iter()
        .any(|tag| !tag.close && widget::class(tag.attrs, "tgme_widget_message_grouped_wrap"));
    let mut result = Found {
        items: Vec::new(),
        listed: 0,
        blocked: false,
        too_big: false,
        document: None,
        document_extra: None,
        snippet: widget::message_snippet(html, &tags),
    };
    let mut holder: Option<Wrapper> = None;
    let mut group_ids = HashSet::new();
    let mut in_video = false;
    let mut in_audio = false;
    let mut audio_title: Option<String> = None;

    for tag in &tags {
        let attr = |name| widget::attr(tag.attrs, name);
        let class = |name| widget::class(tag.attrs, name);
        if tag.close {
            if tag.name.eq_ignore_ascii_case("video") {
                in_video = false;
            } else if tag.name.eq_ignore_ascii_case("audio") {
                in_audio = false;
            } else if tag.name.eq_ignore_ascii_case("a") {
                emit(&mut holder, &mut result);
            }
            continue;
        }
        if widget::protected(tag.attrs) {
            result.blocked = true;
            return Some(result);
        }
        if is_media_too_big(html, tag) {
            result.too_big = true;
        }
        if tag.name.eq_ignore_ascii_case("a") {
            emit(&mut holder, &mut result);
            let kind = if class("tgme_widget_message_video_player")
                || class("tgme_widget_message_roundvideo_player")
            {
                Some(Kind::Video)
            } else if class("tgme_widget_message_photo_wrap") {
                Some(Kind::Image)
            } else if class("tgme_widget_message_document_wrap") {
                Some(Kind::Document)
            } else if class("tgme_widget_message_voice_player")
                || class("tgme_widget_message_audio_player")
            {
                Some(Kind::Audio)
            } else {
                None
            };
            let is_member = grouped && class("grouped_media_wrap");
            if let Some(kind) = kind {
                let href = attr("href").unwrap_or_default();
                let link = (kind == Kind::Document).then(|| cdn(href)).flatten();
                if grouped && !is_member {
                    continue;
                }
                let Some(id) =
                    member_id(href, post, is_member).or_else(|| link.as_ref().map(|_| post.id))
                else {
                    continue;
                };
                if is_member && !group_ids.insert(id) {
                    continue;
                }
                let source = match kind {
                    Kind::Image => attr("style").and_then(image),
                    Kind::Audio => attr("src")
                        .or_else(|| attr("data-src"))
                        .or_else(|| attr("data-audio"))
                        .and_then(cdn),
                    Kind::Document => link,
                    Kind::Video => None,
                };
                holder = Some(Wrapper {
                    kind,
                    source,
                    name: None,
                    message: id,
                });
            }
        }
        if class("tgme_widget_message_document_title") {
            if let Some(title) = read_text(html, tag.end).map(|text| safe_name(&text)) {
                if !title.is_empty() {
                    if let Some(route) = &mut holder {
                        if matches!(route.kind, Kind::Document | Kind::Audio) {
                            route.name = Some(title.clone());
                        }
                    } else {
                        audio_title = Some(title);
                    }
                }
            }
        } else if class("tgme_widget_message_document_extra") && result.document_extra.is_none() {
            if let Some(extra) = read_text(html, tag.end) {
                let clean = extra.trim().to_owned();
                if !clean.is_empty() && clean.len() <= 48 {
                    result.document_extra = Some(clean);
                }
            }
        }
        if let Some(route) = &mut holder {
            match route.kind {
                Kind::Image if route.source.is_none() => {
                    if let Some(url) = attr("style").and_then(image).or_else(|| {
                        (tag.name.eq_ignore_ascii_case("img")
                            && class("tgme_widget_message_photo"))
                        .then(|| attr("src").and_then(cdn))
                        .flatten()
                    }) {
                        route.source = Some(url);
                    }
                }
                Kind::Video
                    if tag.name.eq_ignore_ascii_case("video")
                        && (class("tgme_widget_message_video")
                            || class("tgme_widget_message_roundvideo")) =>
                {
                    in_video = true;
                    route.source = attr("src").or_else(|| attr("data-src")).and_then(cdn);
                }
                Kind::Video
                    if in_video
                        && route.source.is_none()
                        && tag.name.eq_ignore_ascii_case("source") =>
                {
                    route.source = attr("src").and_then(cdn);
                }
                Kind::Audio
                    if tag.name.eq_ignore_ascii_case("audio")
                        && (class("tgme_widget_message_audio")
                            || class("tgme_widget_message_voice")) =>
                {
                    in_audio = true;
                    route.source = attr("src")
                        .or_else(|| attr("data-src"))
                        .or_else(|| attr("data-audio"))
                        .and_then(cdn);
                }
                Kind::Audio
                    if in_audio
                        && route.source.is_none()
                        && tag.name.eq_ignore_ascii_case("source") =>
                {
                    route.source = attr("src").and_then(cdn);
                }
                _ => (),
            }
            continue;
        }
        // Standalone video / audio / voice elements outside an outer <a> wrapper
        if tag.name.eq_ignore_ascii_case("video")
            && (class("tgme_widget_message_video") || class("tgme_widget_message_roundvideo"))
        {
            in_video = true;
            if let Some(source) = attr("src").or_else(|| attr("data-src")).and_then(cdn) {
                let mut video = Some(Wrapper {
                    kind: Kind::Video,
                    source: Some(source),
                    name: None,
                    message: post.id,
                });
                emit(&mut video, &mut result);
            }
        } else if in_video && tag.name.eq_ignore_ascii_case("source") {
            if let Some(source) = attr("src").and_then(cdn) {
                let mut video = Some(Wrapper {
                    kind: Kind::Video,
                    source: Some(source),
                    name: None,
                    message: post.id,
                });
                emit(&mut video, &mut result);
            }
        } else if (tag.name.eq_ignore_ascii_case("audio")
            && (class("tgme_widget_message_audio") || class("tgme_widget_message_voice")))
            || class("tgme_widget_message_voice_player")
            || class("tgme_widget_message_audio_player")
        {
            if tag.name.eq_ignore_ascii_case("audio") {
                in_audio = true;
            }
            let source = attr("src")
                .or_else(|| attr("data-src"))
                .or_else(|| attr("data-audio"))
                .and_then(cdn);
            if source.is_some() {
                let mut audio = Some(Wrapper {
                    kind: Kind::Audio,
                    source,
                    name: audio_title.take(),
                    message: post.id,
                });
                emit(&mut audio, &mut result);
            }
        } else if in_audio && tag.name.eq_ignore_ascii_case("source") {
            if let Some(source) = attr("src").and_then(cdn) {
                let mut audio = Some(Wrapper {
                    kind: Kind::Audio,
                    source: Some(source),
                    name: audio_title.take(),
                    message: post.id,
                });
                emit(&mut audio, &mut result);
            }
        }
    }
    emit(&mut holder, &mut result);
    Some(result)
}
