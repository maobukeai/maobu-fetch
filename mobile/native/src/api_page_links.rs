use regex::RegexBuilder;
use serde_json::Value;

pub(super) fn filter(params: &Value) -> Result<Value, String> {
    let pattern = super::required(params, "pattern")?;
    let subjects = params["subjects"]
        .as_array()
        .filter(|items| items.len() <= 200)
        .ok_or("网页链接数量超过筛选上限")?;
    if pattern.len() > 512 {
        return Err("正则表达式过长，请缩短后重试".into());
    }
    let expression = RegexBuilder::new(pattern)
        .case_insensitive(true)
        .size_limit(256 * 1024)
        .build()
        .map_err(|_| "正则表达式无效或过于复杂，请检查语法")?;
    let mut matched = Vec::new();
    let mut size = 0usize;
    for (index, subject) in subjects.iter().enumerate() {
        let text = subject.as_str().ok_or("网页链接格式无效")?;
        size += text.len();
        if text.len() > 4608 || size > 160_000 {
            return Err("网页链接内容超过筛选上限".into());
        }
        if expression.is_match(text) {
            matched.push(index);
        }
    }
    super::encoded(matched)
}
