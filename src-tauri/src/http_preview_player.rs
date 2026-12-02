use crate::manager::http_preview::{Reader, MAX_READ};
use crate::media_protocol::parse_range_header;
use std::sync::{Arc, Mutex};
use std::time::Duration;
use tauri::http::{header, request::Parts, HeaderValue, Method, Response, StatusCode};
use tokio_util::sync::CancellationToken;

pub(crate) const PREFIX: &str = "maobu-http-preview-";
const RESPONSE_LIMIT: u64 = 1024 * 1024;
const READ_TIMEOUT: Duration = Duration::from_secs(2);

#[derive(Default)]
pub(crate) struct PlayerPreview(Mutex<Option<Arc<Session>>>);

pub(crate) struct Session {
    source: String,
    mime: &'static str,
    reader: Arc<Reader>,
    closed: CancellationToken,
}

impl PlayerPreview {
    pub(crate) fn replace(
        &self,
        reader: Arc<Reader>,
        mime: &'static str,
    ) -> Result<String, String> {
        let source = format!("{PREFIX}{}", uuid::Uuid::new_v4().simple());
        let session = Session {
            source: source.clone(),
            mime,
            reader,
            closed: CancellationToken::new(),
        };
        let mut current = self.0.lock().map_err(|_| "预览播放器暂时不可用")?;
        if let Some(previous) = current.replace(Arc::new(session)) {
            previous.closed.cancel();
        }
        Ok(source)
    }

    pub(crate) fn close(&self, source: Option<&str>) {
        if let Ok(mut current) = self.0.lock() {
            if current
                .as_ref()
                .is_some_and(|session| source.is_none_or(|value| session.source == value))
            {
                if let Some(session) = current.take() {
                    session.closed.cancel();
                }
            }
        }
    }

    pub(crate) fn authorize(&self, webview: &str, source: &str) -> Option<Arc<Session>> {
        if webview != "player" {
            return None;
        }
        let token = source.strip_prefix(PREFIX)?;
        if token.len() != 32
            || !token
                .bytes()
                .all(|byte| byte.is_ascii_hexdigit() && !byte.is_ascii_uppercase())
        {
            return None;
        }
        self.0
            .lock()
            .ok()?
            .as_ref()
            .filter(|session| session.source == source)
            .cloned()
    }
}

pub(crate) fn empty(status: StatusCode) -> Response<Vec<u8>> {
    Response::builder()
        .status(status)
        .body(Vec::new())
        .unwrap_or_default()
}

fn allowed_origin(origin: &HeaderValue, dev_origin: Option<&str>) -> bool {
    origin.to_str().ok().is_some_and(|value| {
        matches!(
            value,
            "http://tauri.localhost" | "https://tauri.localhost" | "tauri://localhost"
        ) || dev_origin == Some(value)
    })
}

pub(crate) async fn respond(
    session: Arc<Session>,
    request: Parts,
    dev_origin: Option<String>,
) -> Response<Vec<u8>> {
    let origin = request.headers.get(header::ORIGIN);
    if request.uri.query().is_some()
        || origin.is_some_and(|value| !allowed_origin(value, dev_origin.as_deref()))
    {
        return empty(StatusCode::FORBIDDEN);
    }

    let mut response = match request.method {
        Method::GET => get(&session, request.headers.get(header::RANGE)).await,
        Method::HEAD => Response::builder()
            .header(header::CONTENT_LENGTH, session.reader.size)
            .body(Vec::new())
            .unwrap_or_default(),
        Method::OPTIONS => Response::builder()
            .status(StatusCode::NO_CONTENT)
            .header(header::ACCESS_CONTROL_ALLOW_METHODS, "GET, HEAD, OPTIONS")
            .header(header::ACCESS_CONTROL_ALLOW_HEADERS, "Range")
            .body(Vec::new())
            .unwrap_or_default(),
        _ => empty(StatusCode::METHOD_NOT_ALLOWED),
    };
    if session.closed.is_cancelled() {
        return empty(StatusCode::NOT_FOUND);
    }
    let headers = response.headers_mut();
    headers.insert(header::ACCEPT_RANGES, HeaderValue::from_static("bytes"));
    headers.insert(header::CONTENT_TYPE, HeaderValue::from_static(session.mime));
    headers.insert(header::CACHE_CONTROL, HeaderValue::from_static("no-store"));
    headers.insert(header::VARY, HeaderValue::from_static("Origin"));
    if let Some(origin) = origin {
        headers.insert(header::ACCESS_CONTROL_ALLOW_ORIGIN, origin.clone());
        headers.insert(
            header::ACCESS_CONTROL_EXPOSE_HEADERS,
            HeaderValue::from_static("Accept-Ranges, Content-Range"),
        );
    }
    response
}

async fn get(session: &Session, range: Option<&HeaderValue>) -> Response<Vec<u8>> {
    let size = session.reader.size;
    let requested = match range {
        None => Some((0, size - 1)),
        Some(value) => value
            .to_str()
            .ok()
            .filter(|value| !value.contains(',') && value.matches('-').count() == 1)
            .and_then(|value| parse_range_header(value, size)),
    };
    let Some((start, end)) = requested else {
        return Response::builder()
            .status(StatusCode::RANGE_NOT_SATISFIABLE)
            .header(header::CONTENT_RANGE, format!("bytes */{size}"))
            .body(Vec::new())
            .unwrap_or_default();
    };
    let limit = (end - start + 1).min(RESPONSE_LIMIT) as usize;
    let mut body = Vec::with_capacity(limit);
    let deadline = tokio::time::Instant::now() + READ_TIMEOUT;
    while body.len() < limit {
        let offset = start + body.len() as u64;
        let length = (limit - body.len()).min(MAX_READ);
        let chunk = tokio::select! {
            biased;
            _ = session.closed.cancelled() => return empty(StatusCode::NOT_FOUND),
            read = tokio::time::timeout_at(deadline, session.reader.read_at(offset, length)) => read,
        };
        match chunk {
            Ok(Ok(Some(bytes))) if !bytes.is_empty() => body.extend(bytes),
            Err(_) if !body.is_empty() => break,
            _ => {
                return Response::builder()
                    .status(StatusCode::SERVICE_UNAVAILABLE)
                    .header(header::RETRY_AFTER, "1")
                    .body(Vec::new())
                    .unwrap_or_default()
            }
        }
    }
    let mut response = Response::builder().header(header::CONTENT_LENGTH, body.len());
    if range.is_some() || body.len() as u64 != size {
        let last = start + body.len() as u64 - 1;
        response = response.status(StatusCode::PARTIAL_CONTENT).header(
            header::CONTENT_RANGE,
            format!("bytes {start}-{last}/{size}"),
        );
    }
    response.body(body).unwrap_or_default()
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn origins_are_limited_to_the_tauri_app_or_configured_development_origin() {
        let allowed =
            |origin, dev_origin| allowed_origin(&HeaderValue::from_static(origin), dev_origin);
        assert!(allowed("http://tauri.localhost", None));
        assert!(allowed("https://tauri.localhost", None));
        assert!(allowed(
            "http://localhost:1421",
            Some("http://localhost:1421")
        ));
        assert!(!allowed("http://localhost:1421", None));
        assert!(!allowed("https://tauri.localhost.example", None));
        assert!(!allowed("null", None));
    }
}
