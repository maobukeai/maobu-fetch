use super::{media, PublicPost};
use regex::Regex;
use std::sync::LazyLock;
use url::Url;

pub(super) enum Video {
    Original(Url),
    Protected,
    NoVideo,
    Unavailable,
}

// Skip raw HTML comments and script/style bodies. Only the official widget's own
// message and video classes are meaningful to the parser.
static TAG: LazyLock<Option<Regex>> = LazyLock::new(|| {
    Regex::new(r#"(?is)<!--.*?-->|<(?:script|style)\b[^>]*>.*?</(?:script|style)\s*>|<(/?)([a-z][a-z0-9:-]*)((?:[^<>"']|"[^"]*"|'[^']*')*)>"#).ok()
});
static ATTR: LazyLock<Option<Regex>> = LazyLock::new(|| {
    Regex::new(r#"(?is)([^\s=<>"'/]+)(?:\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s"'=<>`]+)))?"#).ok()
});

fn attrs(source: &str) -> impl Iterator<Item = (&str, &str)> {
    ATTR.iter().flat_map(move |pattern| {
        pattern.captures_iter(source).filter_map(|item| {
            let name = item.get(1)?.as_str();
            let value = (2..=4)
                .find_map(|index| item.get(index))
                .map_or("", |value| value.as_str());
            Some((name, value))
        })
    })
}

pub(super) fn attr<'a>(source: &'a str, name: &str) -> Option<&'a str> {
    attrs(source).find_map(|(key, value)| key.eq_ignore_ascii_case(name).then_some(value))
}

pub(super) fn class(source: &str, name: &str) -> bool {
    attr(source, "class")
        .is_some_and(|value| value.split_ascii_whitespace().any(|word| word == name))
}

pub(super) fn protected(source: &str) -> bool {
    [
        "tgme_widget_message_protected",
        "tgme_widget_message_media_protected",
        "tgme_widget_message_noforwards",
        "js-message_protected",
    ]
    .iter()
    .any(|marker| class(source, marker))
        || attrs(source).any(|(name, value)| {
            [
                "data-noforwards",
                "data-protected-content",
                "data-restricted-saving",
            ]
            .iter()
            .any(|marker| name.eq_ignore_ascii_case(marker))
                && !matches!(value, "0" | "false")
        })
}

pub(super) struct Tag<'a> {
    pub name: &'a str,
    pub attrs: &'a str,
    pub close: bool,
    pub start: usize,
    pub end: usize,
}

pub(super) fn tags(html: &str) -> impl Iterator<Item = Tag<'_>> {
    TAG.iter().flat_map(move |re| {
        re.captures_iter(html).filter_map(|item| {
            let full = item.get(0)?;
            Some(Tag {
                name: item.get(2)?.as_str(),
                attrs: item.get(3)?.as_str(),
                close: item.get(1)?.as_str() == "/",
                start: full.start(),
                end: full.end(),
            })
        })
    })
}

/// Each post's own tags, without surrounding cards or caption HTML from adjacent messages.
pub(super) fn messages(html: &str) -> impl Iterator<Item = (&str, Vec<Tag<'_>>)> {
    let mut tags = tags(html);
    std::iter::from_fn(move || {
        let root = tags.find(|tag| {
            !tag.close
                && tag.name.eq_ignore_ascii_case("div")
                && class(tag.attrs, "tgme_widget_message")
                && attr(tag.attrs, "data-post").is_some()
        })?;
        let identity = attr(root.attrs, "data-post")?;
        let mut depth = 1u32;
        let mut children = vec![root];
        for tag in tags.by_ref() {
            if tag.name.eq_ignore_ascii_case("div") {
                if tag.close {
                    depth -= 1;
                } else {
                    depth += 1;
                }
            }
            if depth == 0 {
                return Some((identity, children));
            }
            children.push(tag);
        }
        None
    })
}

pub(super) fn html_value(raw: &str) -> String {
    raw.replace("&quot;", "\"")
        .replace("&#39;", "'")
        .replace("&#x27;", "'")
        .replace("&lt;", "<")
        .replace("&gt;", ">")
        .replace("&nbsp;", " ")
        .replace("&amp;", "&")
}

/// Extracts a concise plain-text preview from `tgme_widget_message_text` for display.
pub(super) fn message_snippet(html: &str, tags: &[Tag<'_>]) -> Option<String> {
    let mut index = 0usize;
    while index < tags.len() {
        let tag = &tags[index];
        if !tag.close
            && tag.name.eq_ignore_ascii_case("div")
            && class(tag.attrs, "tgme_widget_message_text")
        {
            let mut depth = 1u32;
            let mut text = String::new();
            let mut cursor = tag.end;
            for inner in &tags[index + 1..] {
                if let Some(chunk) = html.get(cursor..inner.start) {
                    text.push_str(chunk);
                }
                if inner.name.eq_ignore_ascii_case("br") {
                    text.push(' ');
                } else if inner.name.eq_ignore_ascii_case("div") {
                    if inner.close {
                        depth -= 1;
                        if depth == 0 {
                            break;
                        }
                    } else {
                        depth += 1;
                    }
                }
                cursor = inner.end;
            }
            let decoded = html_value(&text);
            let compact: String = decoded.split_whitespace().collect::<Vec<_>>().join(" ");
            if compact.is_empty() {
                return None;
            }
            let mut chars = compact.chars();
            let preview: String = chars.by_ref().take(48).collect();
            return Some(if chars.next().is_some() {
                format!("{preview}…")
            } else {
                preview
            });
        }
        index += 1;
    }
    None
}

pub(super) fn video(html: &str, post: &PublicPost<'_>) -> Video {
    let Some(tags) = TAG.as_ref() else {
        return Video::Unavailable;
    };
    let mut found = false;
    let mut depth = 0u32;
    let mut in_video = false;
    let mut original = None;
    for element in tags.captures_iter(html) {
        let (Some(close), Some(tag), Some(attributes)) =
            (element.get(1), element.get(2), element.get(3))
        else {
            continue;
        };
        let div = tag.as_str().eq_ignore_ascii_case("div");
        let attributes = attributes.as_str();
        let message = div && class(attributes, "tgme_widget_message");
        if close.as_str() == "/" {
            if tag.as_str().eq_ignore_ascii_case("video") {
                in_video = false;
            } else if div {
                depth = depth.saturating_sub(1);
            }
            continue;
        }
        if message && attr(attributes, "data-post").is_some_and(|value| post.matches(value)) {
            if found {
                return Video::Unavailable;
            }
            found = true;
            depth = 1;
        } else if depth == 0 {
            continue;
        } else if message {
            return Video::Unavailable;
        } else if div {
            depth += 1;
        }
        if protected(attributes) {
            return Video::Protected;
        }
        let is_video = tag.as_str().eq_ignore_ascii_case("video")
            && (class(attributes, "tgme_widget_message_video")
                || class(attributes, "tgme_widget_message_roundvideo"));
        let is_source = in_video && tag.as_str().eq_ignore_ascii_case("source");
        if is_video {
            in_video = true;
        }
        if is_video || is_source {
            let url = attr(attributes, "src")
                .or_else(|| is_video.then(|| attr(attributes, "data-src")).flatten())
                .and_then(|src| Url::parse(&html_value(src)).ok())
                .filter(media);
            if url.is_some() && original.is_some() {
                return Video::Unavailable;
            }
            if url.is_some() {
                original = url;
            }
        }
    }
    if !found || depth != 0 {
        return Video::Unavailable;
    }
    original.map_or(Video::NoVideo, Video::Original)
}
