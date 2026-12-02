use crate::m3u8::parser::{MediaPlaylist, MediaSegment};
use roxmltree::{Document, Node, ParsingOptions};
use url::Url;

#[path = "dash_template.rs"]
mod template;
pub(super) const MAX_SEGMENTS: usize = 20_000;
type Xml<'a> = Node<'a, 'a>;

pub(super) struct Track {
    pub audio: bool,
    pub playlist: MediaPlaylist,
}

pub(super) fn parse(bytes: &[u8], manifest: &str) -> Result<Vec<Track>, String> {
    let text = std::str::from_utf8(bytes).map_err(|_| "DASH 清单编码无效")?;
    let xml = Document::parse_with_options(
        text,
        ParsingOptions {
            nodes_limit: 100_000,
            ..Default::default()
        },
    )
    .map_err(|_| "DASH 清单不是有效 XML，或清单过大")?;
    let root = xml.root_element();
    if !root.has_tag_name("MPD") {
        return Err("未找到 DASH MPD".into());
    }
    if root
        .descendants()
        .any(|n| n.has_tag_name("ContentProtection"))
    {
        return Err("此 DASH 媒体标记了内容保护，无法下载".into());
    }
    if root.attribute("type") == Some("dynamic") {
        return Err("此地址是动态 DASH 直播，请使用来源提供的 HLS 直播地址录制".into());
    }
    let mut periods = root.children().filter(|n| n.has_tag_name("Period"));
    let period = periods.next().ok_or("DASH 清单缺少时间段")?;
    if periods.next().is_some() {
        return Err("暂不支持多时段 DASH，请选择来源提供的单文件或 HLS 版本".into());
    }
    let duration = period
        .attribute("duration")
        .or(root.attribute("mediaPresentationDuration"))
        .map(template::duration)
        .transpose()?;
    let url = Url::parse(manifest).map_err(|_| "DASH 清单地址无效")?;
    let mut selected = Vec::new();
    for kind in ["video", "audio"] {
        let mut candidate = None;
        let mut has_kind = false;
        for set in period
            .children()
            .filter(|n| n.has_tag_name("AdaptationSet"))
        {
            for rep in set.children().filter(|n| n.has_tag_name("Representation")) {
                let mime = rep
                    .attribute("mimeType")
                    .or(set.attribute("mimeType"))
                    .unwrap_or("");
                let content = rep
                    .attribute("contentType")
                    .or(set.attribute("contentType"))
                    .unwrap_or("");
                if content != kind && mime.split('/').next() != Some(kind) {
                    continue;
                }
                has_kind = true;
                if !mime.is_empty() && !mime.ends_with("/mp4") {
                    continue;
                }
                let rate = rep
                    .attribute("bandwidth")
                    .and_then(|v| v.parse::<u64>().ok())
                    .unwrap_or(0);
                if candidate.is_none_or(|(old, _, _)| rate > old) {
                    candidate = Some((rate, set, rep));
                }
            }
        }
        if let Some((_, set, rep)) = candidate {
            let nodes = [root, period, set, rep];
            selected.push(Track {
                audio: kind == "audio",
                playlist: playlist(&nodes, &url, duration)?,
            });
        } else if has_kind {
            return Err(format!(
                "DASH {kind} 轨道没有可用的 MP4 格式，请选择其他播放地址"
            ));
        }
    }
    if selected.is_empty() {
        return Err("DASH 清单缺少音视频轨道".into());
    }
    Ok(selected)
}

fn playlist(
    nodes: &[Xml<'_>],
    manifest: &Url,
    duration: Option<f64>,
) -> Result<MediaPlaylist, String> {
    let mut base = manifest.clone();
    for node in nodes {
        if let Some(raw) = child(*node, "BaseURL").and_then(|n| n.text()) {
            base = resolve(&base, raw.trim())?;
        }
    }
    let mut segments = Vec::new();
    let (init, urls) = if let Some(list) = nodes.iter().rev().find_map(|n| child(*n, "SegmentList"))
    {
        let init = child(list, "Initialization")
            .map(|n| part(n, "sourceURL", "range", &base))
            .transpose()?;
        let urls = list
            .children()
            .filter(|n| n.has_tag_name("SegmentURL"))
            .take(MAX_SEGMENTS + 1)
            .map(|n| part(n, "media", "mediaRange", &base))
            .collect::<Result<Vec<_>, _>>()?;
        (init, urls)
    } else if nodes.iter().any(|n| child(*n, "SegmentTemplate").is_some()) {
        template::expand(nodes, &base, duration)?
    } else if &base != manifest && !base.path().ends_with('/') {
        // SegmentBase and index ranges describe a single downloadable MP4 resource.
        (None, vec![(base.to_string(), None)])
    } else {
        return Err("DASH 轨道缺少分片地址".into());
    };
    if urls.is_empty() || urls.len() > MAX_SEGMENTS {
        return Err("DASH 分片数量无效或过多".into());
    }
    let init = init.map(|part| make_segment(0, part, true));
    for (index, part) in urls.into_iter().enumerate() {
        let mut segment = make_segment(index, part, false);
        segment.initialization = init.clone().map(Box::new);
        segments.push(segment);
    }
    Ok(MediaPlaylist {
        target_duration: None,
        media_sequence: 0,
        is_endlist: true,
        init_segment: init,
        segments,
    })
}

type Part = (String, Option<(u64, Option<u64>)>);
type Parts = (Option<Part>, Vec<Part>);

fn make_segment(index: usize, (url, byte_range): Part, init: bool) -> MediaSegment {
    MediaSegment {
        index,
        sequence: index as u64,
        url,
        byte_range,
        duration: 0.,
        is_init_segment: init,
        discontinuity: 0,
        initialization: None,
        key: None,
    }
}

fn child<'a>(n: Xml<'a>, name: &str) -> Option<Xml<'a>> {
    n.children().find(|v| v.has_tag_name(name))
}

fn resolve(base: &Url, value: &str) -> Result<Url, String> {
    let url = base.join(value).map_err(|_| "DASH 分片地址无效")?;
    if !matches!(url.scheme(), "http" | "https")
        || !url.username().is_empty()
        || url.password().is_some()
    {
        return Err("DASH 分片地址必须使用 HTTP 或 HTTPS".into());
    }
    Ok(url)
}

fn part(node: Xml<'_>, url_key: &str, range_key: &str, base: &Url) -> Result<Part, String> {
    let url = resolve(base, node.attribute(url_key).unwrap_or(""))?;
    let range = node
        .attribute(range_key)
        .map(|raw| -> Result<_, String> {
            let (first, last) = raw.split_once('-').ok_or("DASH 字节范围格式无效")?;
            let first = first.parse::<u64>().map_err(|_| "DASH 字节起点无效")?;
            let last = last.parse::<u64>().map_err(|_| "DASH 字节终点无效")?;
            let size = last
                .checked_sub(first)
                .and_then(|n| n.checked_add(1))
                .ok_or("DASH 字节范围越界")?;
            Ok((size, Some(first)))
        })
        .transpose()?;
    Ok((url.to_string(), range))
}
