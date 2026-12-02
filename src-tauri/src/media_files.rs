use std::path::Path;
use tokio::io::AsyncReadExt;

#[derive(PartialEq, Eq, PartialOrd, Ord)]
pub(super) enum NamePart {
    Text(String),
    // 按有效数字的位数、数值、原位数排序，无整数溢出，2 排在 02 和 10 前面。
    Number(usize, String, usize),
}

pub(super) fn natural_sort_key(mut name: &str) -> Vec<NamePart> {
    let mut key = Vec::new();
    while !name.is_empty() {
        let numeric = name.as_bytes()[0].is_ascii_digit();
        let end = name
            .find(|c: char| c.is_ascii_digit() != numeric)
            .unwrap_or(name.len());
        let (value, rest) = name.split_at(end);
        if numeric {
            let digits = value.trim_start_matches('0');
            key.push(NamePart::Number(
                digits.len(),
                digits.to_owned(),
                value.len(),
            ));
        } else {
            key.push(NamePart::Text(value.to_lowercase()));
        }
        name = rest;
    }
    key
}

const MAX_SUBTITLE_BYTES: u64 = 10 * 1024 * 1024;

pub(super) async fn read_subtitle(path: &Path) -> Result<String, String> {
    let file = tokio::fs::File::open(path)
        .await
        .map_err(|e| format!("打开字幕失败：{e}"))?;
    let mut bytes = Vec::new();
    file.take(MAX_SUBTITLE_BYTES + 1)
        .read_to_end(&mut bytes)
        .await
        .map_err(|e| format!("读取字幕失败：{e}"))?;
    if bytes.len() as u64 > MAX_SUBTITLE_BYTES {
        return Err("字幕文件超过 10 MB，请选择较小的字幕文件".into());
    }
    Ok(String::from_utf8_lossy(&bytes)
        .trim_start_matches('\u{feff}')
        .to_owned())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn media_entries_sort_by_episode_and_frame_numbers_even_beyond_u64() {
        let mut names = [
            "第10集2.png",
            "第0002集2.png",
            "第2集10.png",
            "第2集2.png",
            "第20000000000000000000集1.png",
        ];
        names.sort_by_cached_key(|name| natural_sort_key(name));
        assert_eq!(
            names,
            [
                "第2集2.png",
                "第2集10.png",
                "第0002集2.png",
                "第10集2.png",
                "第20000000000000000000集1.png"
            ]
        );
    }

    #[tokio::test]
    async fn subtitle_limit_and_unicode_bom() {
        let root = tempfile::tempdir().unwrap();
        let path = root.path().join("字幕.srt");
        tokio::fs::write(&path, "\u{feff}第一幕").await.unwrap();
        assert_eq!(read_subtitle(&path).await.unwrap(), "第一幕");
        let file = tokio::fs::OpenOptions::new()
            .write(true)
            .open(&path)
            .await
            .unwrap();
        file.set_len(MAX_SUBTITLE_BYTES + 1).await.unwrap();
        assert!(read_subtitle(&path).await.unwrap_err().contains("10 MB"));
    }
}
