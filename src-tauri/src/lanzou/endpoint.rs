//! Read only the AJAX address declaration; never execute a sharing page's JavaScript.
use regex::Regex;
use std::collections::HashMap;

pub(super) fn share_page(source: &str, address: &str, file_id: bool) -> Result<String, String> {
    let source = url::Url::parse(source).map_err(|_| "蓝奏云分享地址无效")?;
    let root = source.join("/").map_err(|_| "蓝奏云分享地址无效")?;
    let base = if file_id { &root } else { &source };
    let url = base.join(address).map_err(|_| "蓝奏云文件地址无效")?;
    if address.is_empty()
        || address.chars().any(char::is_control)
        || url.origin() != source.origin()
        || !url.username().is_empty()
        || url.password().is_some()
    {
        return Err("蓝奏云文件或内嵌页面地址与原分享不符，请在官方分享页选择文件".into());
    }
    Ok(url.to_string())
}

pub(super) async fn file_response(
    network: &crate::cloud_request::CloudRequestContext,
    address: &str,
    referer: &str,
) -> Result<String, String> {
    let mut current = url::Url::parse(address).map_err(|_| "蓝奏云返回的文件地址无效")?;
    for _ in 0..6 {
        if current.scheme() != "https"
            || current.port().is_some()
            || !current.username().is_empty()
            || current.password().is_some()
            || !matches!(current.host(), Some(url::Host::Domain(h)) if h.contains('.') && !h.ends_with(".localhost") && !h.ends_with(".local"))
        {
            return Err("蓝奏云返回的文件地址无效，请在官方分享页重新选择文件".into());
        }
        let response = network
            .no_redirect_get(current.as_str())
            .header("Referer", referer)
            .header("Range", "bytes=0-0")
            .send()
            .await?;
        if response.status().is_redirection() {
            let location = response
                .headers()
                .get(reqwest::header::LOCATION)
                .and_then(|v| v.to_str().ok())
                .ok_or("蓝奏云文件跳转缺少地址")?;
            current = current
                .join(location)
                .map_err(|_| "蓝奏云文件跳转地址无效")?;
            continue;
        }
        if !matches!(
            response.status(),
            reqwest::StatusCode::OK | reqwest::StatusCode::PARTIAL_CONTENT
        ) {
            return Err(format!(
                "蓝奏云文件服务器返回 HTTP {}，请在官方分享页检查下载状态",
                response.status().as_u16()
            ));
        }
        let mime = response
            .headers()
            .get(reqwest::header::CONTENT_TYPE)
            .and_then(|v| v.to_str().ok())
            .unwrap_or_default()
            .split(';')
            .next()
            .unwrap_or_default()
            .trim()
            .to_ascii_lowercase();
        let attachment = response
            .headers()
            .get(reqwest::header::CONTENT_DISPOSITION)
            .and_then(|v| std::str::from_utf8(v.as_bytes()).ok())
            .is_some_and(|v| {
                v.split(';')
                    .next()
                    .is_some_and(|kind| kind.trim().eq_ignore_ascii_case("attachment"))
            });
        if !attachment
            && matches!(
                mime.as_str(),
                "text/html" | "application/xhtml+xml" | "application/json"
            )
        {
            return Err(
                "蓝奏云返回了下载网页。请在官方分享页点下载，再将浏览器的文件下载交给猫步。".into(),
            );
        }
        return Ok(current.to_string());
    }
    Err("蓝奏云文件跳转过多，请重新打开官方分享页".into())
}

pub(super) fn ajax_url(
    html: &str,
    variables: &HashMap<String, String>,
    base: &str,
) -> Result<String, String> {
    let address = Regex::new(r#"url\s*:\s*([^,\r\n]+)"#).map_err(|_| "蓝奏云解析规则无效")?;
    let expression = address.captures(html).and_then(|cap| cap.get(1));
    let expression = expression.map(|value| value.as_str().trim());
    let value = match expression {
        None => "/ajaxm.php".to_owned(),
        Some(expression) if expression.starts_with(['\'', '"']) => {
            let quote = expression.as_bytes()[0] as char;
            let end = expression[1..]
                .find(quote)
                .ok_or("蓝奏云直链接口声明不完整，请重新解析分享")?
                + 1;
            let tail = expression[end + 1..].trim();
            if !tail.is_empty() && !tail.starts_with([';', '}', ')']) {
                return Err("蓝奏云直链接口包含未识别的动态地址，请在浏览器中检查分享".into());
            }
            expression[1..end].to_owned()
        }
        Some(name) => variables
            .get(name)
            .cloned()
            .or_else(|| default_ajax_variable(html, name, variables))
            .ok_or("蓝奏云直链接口变量无法静态识别，请重新解析分享")?,
    };
    let base = url::Url::parse(base).map_err(|_| "蓝奏云页面地址无效")?;
    let target = base.join(&value).map_err(|_| "蓝奏云直链接口地址无效")?;
    let official_api = target.scheme() == "https"
        && match target.host_str() {
            Some("apifile.lanzouw.com" | "apifile.woozooo.com") => true,
            Some("apifile2.woozooo.com") => {
                target.port().is_none() && target.path() == "/ajaxfile.php"
            }
            _ => false,
        };
    if !matches!(target.scheme(), "https" | "http")
        || !target.username().is_empty()
        || target.password().is_some()
        || value.chars().any(char::is_control)
        || !target.path().starts_with("/ajax")
        || !(target.origin() == base.origin() || official_api)
    {
        return Err("蓝奏云直链接口地址不安全或不属于支持的服务，请在浏览器中检查分享".into());
    }
    Ok(target.to_string())
}

fn default_ajax_variable(
    html: &str,
    name: &str,
    variables: &HashMap<String, String>,
) -> Option<String> {
    // Current official pages use this explicit default when the optional browser DNS helper is absent.
    let pattern = format!(
        r#"if\s*\(\s*typeof\s*\(\s*killdnsweb\s*\)\s*==\s*['"]undefined['"]\s*\)\s*\{{\s*{}\s*=\s*([a-zA-Z_$][a-zA-Z0-9_$]*)\s*;"#,
        regex::escape(name)
    );
    let selected = Regex::new(&pattern).ok()?.captures(html)?;
    variables.get(selected.get(1)?.as_str()).cloned()
}

#[cfg(test)]
#[path = "endpoint_tests.rs"]
mod tests;
