use super::{header_string, parse_content_range, remote_resource_changed, DownloadTask};
use reqwest::{header::{ETAG, LAST_MODIFIED}, Response, StatusCode};
use tokio_util::sync::CancellationToken;

pub(super) async fn send_with_cancel(request: reqwest::RequestBuilder, token: &CancellationToken) -> Result<Response, String> {
    tokio::select! {
        biased;
        _ = token.cancelled() => Err("任务已暂停".into()),
        response = request.send() => response.map_err(super::friendly_reqwest),
    }
}

#[derive(Debug)]
pub(super) struct ResponsePlan {
    pub append: bool,
    pub initial_bytes: u64,
    pub response_bytes: Option<u64>,
    pub total_bytes: u64,
}

pub(super) fn if_range_validator(task: &DownloadTask) -> Option<&str> {
    task.etag.as_deref()
        .filter(|value| value.starts_with('"') && value.ends_with('"'))
        .or(task.last_modified.as_deref())
}

/// 按 RFC 9110 校验 `Content-Encoding`：仅允许省略、空值或 ASCII 大小写不敏感的 `identity`。
pub(crate) fn is_identity_content_encoding(headers: &reqwest::header::HeaderMap) -> bool {
    for value in headers.get_all(reqwest::header::CONTENT_ENCODING) {
        let Ok(text) = value.to_str() else {
            return false;
        };
        for coding in text
            .split(',')
            .map(str::trim)
            .filter(|token| !token.is_empty())
        {
            if !coding.eq_ignore_ascii_case("identity") {
                return false;
            }
        }
    }
    true
}

fn friendly_http_status_error(status: StatusCode) -> String {
    match status.as_u16() {
        401 | 403 => format!(
            "服务器返回 HTTP {status}，下载直链可能已过期或需要权限验证，已保留已有临时文件，请刷新链接或更新凭证后重试"
        ),
        404 | 410 => format!(
            "服务器返回 HTTP {status}，资源不存在或下载直链已失效，已保留已有临时文件"
        ),
        416 => format!(
            "服务器返回 HTTP {status}，续传字节范围无效或远端文件已变化，已保留已有临时文件"
        ),
        429 => format!(
            "服务器返回 HTTP {status}，请求过于频繁被服务器限流，已保留已有临时文件，请稍后重试"
        ),
        _ => format!("服务器返回 HTTP {status}，已保留已有临时文件"),
    }
}

/// 在打开/截断本地文件之前验证实际数据响应，而非仅相信 HEAD 探针。
pub(super) fn response_plan(task: &DownloadTask, response: &Response, requested_start: u64) -> Result<ResponsePlan, String> {
    super::cloud_content::validate_response(task, response)?;
    if !is_identity_content_encoding(response.headers()) {
        return Err("服务器对下载数据使用了非 identity 内容编码，不能安全校验字节范围，请更换下载源".into());
    }
    if !response.status().is_success() {
        return Err(friendly_http_status_error(response.status()));
    }
    if remote_resource_changed(
        task.etag.as_deref(), header_string(response, ETAG).as_deref(),
        task.last_modified.as_deref(), header_string(response, LAST_MODIFIED).as_deref(),
    ) {
        return Err("REMOTE_CHANGED:实际下载响应与已记录的资源验证器不符，已保留已有数据，请确认后重新下载".into());
    }
    if response.status() == StatusCode::PARTIAL_CONTENT {
        let (start, end, total) = parse_content_range(response)
            .ok_or("续传响应缺少或包含无效 Content-Range，已保留旧分片")?;
        if start != requested_start || (task.total_bytes > 0 && total != task.total_bytes) {
            return Err("续传响应的起始偏移或资源总长度不匹配，已保留旧分片".into());
        }
        let length = end - start + 1;
        if response.content_length().is_some_and(|value| value != length) {
            return Err("续传响应长度与 Content-Range 不匹配，已保留旧分片".into());
        }
        return Ok(ResponsePlan { append: requested_start > 0, initial_bytes: start,
            response_bytes: Some(length), total_bytes: total });
    }
    if response.status() != StatusCode::OK {
        return Err(format!("不支持的数据响应 HTTP {}", response.status()));
    }
    let total = response.content_length().unwrap_or(task.total_bytes);
    if task.total_bytes > 0 && total > 0 && total != task.total_bytes {
        return Err("REMOTE_CHANGED:实际响应的资源长度已变化，请确认后重新下载".into());
    }
    // 服务器忽略 Range 时只允许从零重写完整实体，绝不追加 200 body。
    Ok(ResponsePlan { append: false, initial_bytes: 0,
        response_bytes: response.content_length().or((total > 0).then_some(total)), total_bytes: total })
}

#[cfg(test)]
mod tests {
    use super::*;
    use reqwest::header::{HeaderMap, HeaderValue, CONTENT_ENCODING};

    #[test]
    fn content_encoding_identity_check_follows_rfc9110_case_insensitively() {
        let mut headers = HeaderMap::new();
        assert!(is_identity_content_encoding(&headers));
        for valid in ["identity", "Identity", "IDENTITY", " identity ", "identity, Identity", ""] {
            headers.insert(CONTENT_ENCODING, HeaderValue::from_str(valid).unwrap());
            assert!(is_identity_content_encoding(&headers), "rejected {valid}");
        }
        for invalid in ["gzip", "br", "deflate", "identity, gzip", "zstd"] {
            headers.insert(CONTENT_ENCODING, HeaderValue::from_str(invalid).unwrap());
            assert!(!is_identity_content_encoding(&headers), "accepted {invalid}");
        }
        headers.clear();
        headers.append(CONTENT_ENCODING, HeaderValue::from_static("Identity"));
        headers.append(CONTENT_ENCODING, HeaderValue::from_static("gzip"));
        assert!(!is_identity_content_encoding(&headers));
    }

    #[test]
    fn friendly_status_errors_preserve_prefix_and_explain_expiry() {
        let unauthorized = friendly_http_status_error(StatusCode::UNAUTHORIZED);
        assert!(unauthorized.starts_with("服务器返回 HTTP 401"));
        assert!(unauthorized.contains("过期"));
        let forbidden = friendly_http_status_error(StatusCode::FORBIDDEN);
        assert!(forbidden.starts_with("服务器返回 HTTP 403"));
        let gone = friendly_http_status_error(StatusCode::GONE);
        assert!(gone.starts_with("服务器返回 HTTP 410"));
        assert!(gone.contains("失效"));
        let too_many = friendly_http_status_error(StatusCode::TOO_MANY_REQUESTS);
        assert!(too_many.starts_with("服务器返回 HTTP 429"));
        assert!(too_many.contains("限流"));
    }
}
