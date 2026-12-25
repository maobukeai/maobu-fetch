use axum::{
    body::Body,
    extract::State,
    http::{HeaderMap, Method, StatusCode, Uri},
    response::Response,
    routing::any,
    Router,
};
use std::{
    io,
    sync::{
        atomic::{AtomicBool, AtomicU64, AtomicUsize, Ordering},
        Arc, Mutex,
    },
    time::{Duration, Instant},
};
use tokio_util::sync::CancellationToken;

pub const LENGTH: usize = 8 * 1024 * 1024 + 137;

#[derive(Clone, Copy, Debug)]
pub enum Mode {
    Good,
    CappedRange(u64),
    SuggestedFilename,
    Ignore,
    WrongRange,
    Range416,
    Unknown,
    SilentHeaders,
    SilentBody,
    LateExtra,
    StreamValidatorDrift,
    NoValidatorBody,
    InterruptedRange { validator: bool, change: bool },
    Backpressure(ThrottlePhase, &'static str),
    NetworkThenBusy,
    QuarkRefresh,
    UnknownProbeTotal,
}

#[derive(Clone, Copy, Debug)]
pub enum ThrottlePhase {
    Probe,
    Stream,
    Range,
}

#[derive(Clone, Debug)]
pub struct RequestedRange {
    pub start: u64,
    pub end: u64,
    pub probe: bool,
    pub status: u16,
    pub if_range: Option<String>,
    pub at: Instant,
}

pub struct FixtureState {
    pub mode: Mode,
    pub data: Arc<Vec<u8>>,
    pub requests: Mutex<Vec<RequestedRange>>,
    pub hits: AtomicUsize,
    pub slow: AtomicBool,
    pub version: AtomicU64,
    pub active: AtomicUsize,
    pub peak: AtomicUsize,
    pub expected_parallel: AtomicUsize,
    pub sent: AtomicU64,
    pub link_expired: AtomicBool,
    pub link_requests: AtomicUsize,
    pub backpressure_at: Mutex<Option<Instant>>,
    disconnected: AtomicBool,
    cancelled: CancellationToken,
}

pub struct Fixture {
    pub origin: String,
    pub url: String,
    pub state: Arc<FixtureState>,
    handle: tokio::task::JoinHandle<()>,
}
impl Fixture {
    pub async fn new(mode: Mode) -> Self {
        Self::with_length(mode, LENGTH).await
    }
    pub async fn with_length(mode: Mode, length: usize) -> Self {
        let state = Arc::new(FixtureState {
            mode,
            data: Arc::new(
                (0..length)
                    .map(|at| ((at * 31 + (at >> 7) + 17) % 251) as u8)
                    .collect(),
            ),
            requests: Mutex::new(Vec::new()),
            hits: AtomicUsize::new(0),
            slow: AtomicBool::new(matches!(
                mode,
                Mode::SilentHeaders | Mode::SilentBody | Mode::NoValidatorBody | Mode::QuarkRefresh
            )),
            version: AtomicU64::new(1),
            active: AtomicUsize::new(0),
            peak: AtomicUsize::new(0),
            expected_parallel: AtomicUsize::new(1),
            sent: AtomicU64::new(0),
            link_expired: AtomicBool::new(false),
            link_requests: AtomicUsize::new(0),
            backpressure_at: Mutex::new(None),
            disconnected: AtomicBool::new(false),
            cancelled: CancellationToken::new(),
        });
        let listener = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
        let address = listener.local_addr().unwrap();
        let mut router = Router::new().route("/fixture.bin", any(respond));
        if matches!(mode, Mode::QuarkRefresh) {
            router = super::quark_refresh_case::mock_metadata_routes(router)
                .route("/cdn.quark.invalid/old", any(respond))
                .route("/cdn.quark.invalid/new", any(respond));
        }
        let router = router.with_state(state.clone());
        let handle = tokio::spawn(async move {
            axum::serve(listener, router).await.unwrap();
        });
        Self {
            origin: format!("http://{address}"),
            url: format!("http://{address}/fixture.bin"),
            state,
            handle,
        }
    }
    pub fn expected(&self) -> Vec<u8> {
        let mask = if self.state.version.load(Ordering::Acquire) == 1 {
            0
        } else {
            0x5a
        };
        self.state.data.iter().map(|byte| byte ^ mask).collect()
    }
    pub fn resume(&self) {
        self.state.slow.store(false, Ordering::Release);
    }
    pub fn stop_serving(&self) {
        self.handle.abort();
    }
}
impl Drop for Fixture {
    fn drop(&mut self) {
        self.state.cancelled.cancel();
        self.handle.abort();
    }
}

struct ActiveBody(Arc<FixtureState>);
impl ActiveBody {
    fn new(state: Arc<FixtureState>) -> Self {
        let active = state.active.fetch_add(1, Ordering::AcqRel) + 1;
        state.peak.fetch_max(active, Ordering::AcqRel);
        Self(state)
    }
}
impl Drop for ActiveBody {
    fn drop(&mut self) {
        self.0.active.fetch_sub(1, Ordering::AcqRel);
    }
}

fn throttle_fixture(
    state: &FixtureState,
    method: &Method,
    start: u64,
    partial: bool,
    probe: bool,
    at: Instant,
) -> Option<(u16, &'static str)> {
    let response = match state.mode {
        Mode::Backpressure(ThrottlePhase::Probe, delay) if *method == Method::GET && probe => (429, delay),
        Mode::Backpressure(ThrottlePhase::Stream, delay) if *method == Method::GET && !partial => (503, delay),
        Mode::Backpressure(ThrottlePhase::Range, delay) if *method == Method::GET && !probe && partial && start == 0 => (429, delay),
        Mode::NetworkThenBusy if *method == Method::HEAD => (503, "1"),
        _ => return None,
    };
    let mut since = state.backpressure_at.lock().unwrap();
    if since.is_some() && !matches!(state.mode, Mode::NetworkThenBusy) {
        return None;
    }
    since.get_or_insert(at);
    Some(response)
}

async fn respond(
    State(state): State<Arc<FixtureState>>,
    method: Method,
    uri: Uri,
    headers: HeaderMap,
) -> Response {
    state.hits.fetch_add(1, Ordering::AcqRel);
    if matches!(state.mode, Mode::QuarkRefresh) && uri.path().ends_with("/old")
        && state.link_expired.load(Ordering::Acquire)
    {
        return Response::builder().status(StatusCode::FORBIDDEN).body(Body::empty()).unwrap();
    }
    if matches!(state.mode, Mode::SilentHeaders) && state.slow.load(Ordering::Acquire) {
        tokio::select! { _ = state.cancelled.cancelled() => {}, _ = tokio::time::sleep(Duration::from_secs(60)) => {} }
    }
    let total = state.data.len() as u64;
    let parsed = headers
        .get("range")
        .and_then(|value| value.to_str().ok())
        .and_then(parse_range);
    let probe = parsed == Some((0, Some(0)));
    let ignore = matches!(state.mode, Mode::Ignore | Mode::Unknown);
    let (start, end, partial) = if ignore {
        (0, total - 1, false)
    } else if let Some((start, end)) = parsed {
        let mut requested_end = end.unwrap_or(total - 1).min(total - 1);
        if !probe {
            if let Mode::CappedRange(cap) = state.mode {
                requested_end = requested_end.min(start.saturating_add(cap.saturating_sub(1)));
            }
        }
        (start, requested_end, true)
    } else {
        (0, total - 1, false)
    };
    if matches!(state.mode, Mode::NetworkThenBusy)
        && method == Method::GET
        && !state.disconnected.swap(true, Ordering::AcqRel)
    {
        state.cancelled.cancelled().await;
        return Response::new(Body::empty());
    }
    let at = Instant::now();
    let throttle = throttle_fixture(&state, &method, start, partial, probe, at);
    let status = if let Some((code, _)) = throttle {
        code
    } else if start >= total || (!probe && matches!(state.mode, Mode::Range416)) {
        416
    } else if partial {
        206
    } else {
        200
    };
    if method != Method::HEAD {
        state.requests.lock().unwrap().push(RequestedRange {
            start,
            end,
            probe: probe && status == 206,
            status,
            if_range: headers
                .get("if-range")
                .and_then(|value| value.to_str().ok())
                .map(str::to_owned),
            at,
        });
    }
    let changed_on_resume = matches!(state.mode, Mode::InterruptedRange { change: true, .. })
        && headers.contains_key("if-range");
    let changed_on_full_get = matches!(state.mode, Mode::StreamValidatorDrift)
        && method == Method::GET && !partial;
    let version = if changed_on_resume || changed_on_full_get
    {
        // Only the reconnect response changes. Other workers can receive their
        // first headers in either order without preempting this resume check.
        2
    } else {
        state.version.load(Ordering::Acquire)
    };
    let mut response = Response::builder().status(StatusCode::from_u16(status).unwrap());
    if let Some((_, delay)) = throttle {
        return response.header("retry-after", delay).body(Body::empty()).unwrap();
    }
    if matches!(state.mode, Mode::SuggestedFilename) {
        response = response.header("content-disposition", "attachment; filename=server-filename.bin");
    }
    if !matches!(
        state.mode,
        Mode::NoValidatorBody
            | Mode::InterruptedRange {
                validator: false,
                ..
            }
    ) {
        response = response
            .header("etag", if version == 1 { "\"ABC\"" } else { "\"abc\"" })
            .header("last-modified", "Wed, 21 Oct 2015 07:28:00 GMT");
    }
    if status == 416 {
        return response
            .header("content-range", format!("bytes */{total}"))
            .body(Body::empty())
            .unwrap();
    }
    if partial {
        let declared_start = if !probe && matches!(state.mode, Mode::WrongRange) {
            start + 1
        } else {
            start
        };
        let content_range = if probe && matches!(state.mode, Mode::UnknownProbeTotal) {
            "bytes 0-0/*".into()
        } else {
            format!("bytes {declared_start}-{end}/{total}")
        };
        response = response.header("content-range", content_range);
    }
    let length = end - start + 1;
    if !matches!(state.mode, Mode::Unknown) && (probe || !matches!(state.mode, Mode::LateExtra)) {
        response = response.header("content-length", length);
    }
    if method == Method::HEAD {
        return response.body(Body::empty()).unwrap();
    }
    let mask = if version == 1 { 0 } else { 0x5a };
    let cut = !probe && start == 0 && matches!(state.mode, Mode::InterruptedRange { .. });
    let slow = !probe
        && (matches!(state.mode, Mode::SilentBody | Mode::NoValidatorBody)
            || matches!(state.mode, Mode::QuarkRefresh) && uri.path().ends_with("/old"))
        && state.slow.load(Ordering::Acquire);
    let guard = if probe {
        None
    } else {
        Some(ActiveBody::new(state.clone()))
    };
    // Hold successful data responses until all configured connections arrive.
    // A sequential implementation cannot pass the bounded concurrency assertion.
    if !probe && matches!(state.mode, Mode::Good) {
        let _ = tokio::time::timeout(Duration::from_secs(2), async {
            while state.peak.load(Ordering::Acquire)
                < state.expected_parallel.load(Ordering::Acquire)
            {
                tokio::time::sleep(Duration::from_millis(1)).await;
            }
        })
        .await;
    }
    let stream = futures_util::stream::unfold(
        (state, start as usize, end as usize, slow, guard),
        move |(state, position, end, slow, guard)| async move {
            if cut && position > start as usize && position <= end {
                // Allow the response to deliver its first block before the connection breaks.
                tokio::time::sleep(Duration::from_millis(150)).await;
                return Some((
                    Err(io::Error::new(
                        io::ErrorKind::ConnectionReset,
                        "fixture interrupted",
                    )),
                    (state, end + 1, end, slow, guard),
                ));
            }
            if position > end {
                if !probe && matches!(state.mode, Mode::LateExtra) && position == end + 1 {
                    tokio::time::sleep(Duration::from_millis(25)).await;
                    return Some((
                        Ok(vec![0xa5; 17]),
                        (state, end + 2, end, slow, guard),
                    ));
                }
                return None;
            }
            if slow && position > start as usize {
                tokio::select! { _ = state.cancelled.cancelled() => return None, _ = tokio::time::sleep(Duration::from_secs(60)) => {} }
            }
            let next = (position + if slow { 64 * 1024 } else { 256 * 1024 }).min(end + 1);
            let bytes: Vec<u8> = state.data[position..next]
                .iter()
                .map(|byte| byte ^ mask)
                .collect();
            state.sent.fetch_add(bytes.len() as u64, Ordering::AcqRel);
            Some((Ok(bytes), (state, next, end, slow, guard)))
        },
    );
    response.body(Body::from_stream(stream)).unwrap()
}

fn parse_range(value: &str) -> Option<(u64, Option<u64>)> {
    let (start, end) = value.strip_prefix("bytes=")?.split_once('-')?;
    Some((
        start.parse().ok()?,
        if end.is_empty() {
            None
        } else {
            Some(end.parse().ok()?)
        },
    ))
}
