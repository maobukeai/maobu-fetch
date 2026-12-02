use super::{child, resolve, Parts, Xml, MAX_SEGMENTS};
use url::Url;

pub(super) fn duration(raw: &str) -> Result<f64, String> {
    let raw = raw.strip_prefix("PT").ok_or("无法识别 DASH 点播时长")?;
    let mut number = String::new();
    let mut seconds = 0.;
    for ch in raw.chars() {
        if ch.is_ascii_digit() || ch == '.' {
            number.push(ch);
            continue;
        }
        let unit = match ch {
            'H' => 3600.,
            'M' => 60.,
            'S' => 1.,
            _ => return Err("DASH 时长单位无效".into()),
        };
        seconds += number.parse::<f64>().map_err(|_| "DASH 时长数值无效")? * unit;
        number.clear();
    }
    if !number.is_empty() || !seconds.is_finite() || seconds <= 0. {
        return Err("DASH 时长无效".into());
    }
    Ok(seconds)
}

pub(super) fn expand(nodes: &[Xml<'_>], base: &Url, seconds: Option<f64>) -> Result<Parts, String> {
    let templates: Vec<_> = nodes
        .iter()
        .rev()
        .filter_map(|n| child(*n, "SegmentTemplate"))
        .collect();
    let attr = |key: &str| templates.iter().find_map(|n| n.attribute(key));
    let integer = |key: &str, fallback: u64| {
        attr(key)
            .map(|s| s.parse::<u64>().map_err(|_| format!("DASH {key} 数值无效")))
            .transpose()
            .map(|v| v.unwrap_or(fallback))
    };
    let rep = nodes.last().ok_or("DASH 缺少轨道")?;
    let format = |pattern: &str, number: u64, time: u64| -> Result<String, String> {
        let params = [
            (
                "RepresentationID",
                rep.attribute("id").unwrap_or("").to_owned(),
            ),
            (
                "Bandwidth",
                rep.attribute("bandwidth").unwrap_or("").to_owned(),
            ),
            ("Number", number.to_string()),
            ("Time", time.to_string()),
        ];
        Ok(resolve(base, &substitute(pattern, &params)?)?.to_string())
    };
    let media = attr("media").ok_or("DASH 模板缺少媒体地址")?;
    let init = attr("initialization")
        .map(|value| format(value, 0, 0).map(|url| (url, None)))
        .transpose()?;
    let scale = integer("timescale", 1)?;
    if scale == 0 {
        return Err("DASH 时间基准为零".into());
    }
    let offset = integer("presentationTimeOffset", 0)?;
    let ticks = seconds.map(|s| (s * scale as f64).ceil() as u64);
    let timeline = templates.iter().find_map(|n| child(*n, "SegmentTimeline"));
    let mut times = Vec::new();
    if let Some(timeline) = timeline {
        let entries: Vec<_> = timeline
            .children()
            .filter(|n| n.has_tag_name("S"))
            .collect();
        let mut cursor = 0u64;
        for (i, item) in entries.iter().enumerate() {
            if let Some(raw) = item.attribute("t") {
                cursor = raw.parse().map_err(|_| "DASH 分片时间无效")?;
            }
            let step = item
                .attribute("d")
                .and_then(|s| s.parse::<u64>().ok())
                .filter(|d| *d > 0)
                .ok_or("DASH 分片时长无效")?;
            let repeat = item
                .attribute("r")
                .unwrap_or("0")
                .parse::<i64>()
                .map_err(|_| "DASH 重复数无效")?;
            let count = if repeat == -1 {
                let end = entries
                    .get(i + 1)
                    .and_then(|n| n.attribute("t"))
                    .and_then(|t| t.parse().ok())
                    .or(ticks.and_then(|n| n.checked_add(offset)))
                    .ok_or("DASH 时间线缺少结束位置")?;
                end.checked_sub(cursor)
                    .ok_or("DASH 时间线倒退")?
                    .div_ceil(step)
            } else {
                u64::try_from(repeat).map_err(|_| "DASH 重复数无效")? + 1
            };
            if count == 0 || count > (MAX_SEGMENTS - times.len()) as u64 {
                return Err("DASH 时间线分片数量无效或过多".into());
            }
            for _ in 0..count {
                times.push(cursor);
                cursor = cursor.checked_add(step).ok_or("DASH 时间线越界")?;
            }
        }
    } else {
        let step = integer("duration", 0)?;
        if step == 0 {
            return Err("DASH 缺少分片时长".into());
        }
        let count = ticks.ok_or("DASH 缺少点播时长")?.div_ceil(step);
        if count == 0 || count > MAX_SEGMENTS as u64 {
            return Err("DASH 模板分片数量无效或过多".into());
        }
        for i in 0..count {
            times.push(
                i.checked_mul(step)
                    .and_then(|n| n.checked_add(offset))
                    .ok_or("DASH 时间越界")?,
            );
        }
    }
    let start = integer("startNumber", 1)?;
    let mut urls = Vec::new();
    for (i, time) in times.into_iter().enumerate() {
        urls.push((
            format(
                media,
                start.checked_add(i as u64).ok_or("DASH 序号越界")?,
                time,
            )?,
            None,
        ));
    }
    Ok((init, urls))
}

fn substitute(raw: &str, params: &[(&str, String)]) -> Result<String, String> {
    let mut input = raw;
    let mut out = String::new();
    while let Some((literal, rest)) = input.split_once('$') {
        out.push_str(literal);
        if let Some(after) = rest.strip_prefix('$') {
            out.push('$');
            input = after;
            continue;
        }
        let (key, after) = rest.split_once('$').ok_or("DASH 模板变量未闭合")?;
        let (name, pad) = key.split_once('%').unwrap_or((key, ""));
        let value = params
            .iter()
            .find(|(k, _)| *k == name)
            .map(|(_, v)| v)
            .filter(|v| !v.is_empty())
            .ok_or("DASH 模板变量无效")?;
        if pad.is_empty() {
            out.push_str(value);
        } else {
            let width = pad
                .strip_prefix('0')
                .and_then(|w| w.strip_suffix('d'))
                .and_then(|w| w.parse::<usize>().ok())
                .filter(|w| *w <= 20 && name != "RepresentationID")
                .ok_or("DASH 模板格式无效")?;
            for _ in value.len()..width {
                out.push('0');
            }
            out.push_str(value);
        }
        input = after;
        if out.len() > 8192 {
            return Err("DASH 分片地址过长".into());
        }
    }
    out.push_str(input);
    Ok(out)
}
