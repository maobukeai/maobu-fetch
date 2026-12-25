use super::super::work_stealing::WindowTransferHandle;
use super::*;

pub(super) struct Step {
    pub result: Result<(), String>,
    pub bytes: u64,
    pub responded: bool,
}

struct ActiveRequest<'a> {
    _permit: AdaptiveConnectionPermit,
    runtime: &'a SegmentRuntime,
}
impl Drop for ActiveRequest<'_> {
    fn drop(&mut self) {
        let active = self
            .runtime
            .active_windows
            .fetch_sub(1, Ordering::Relaxed)
            .saturating_sub(1);
        if active == 0 && self.runtime.status.load(Ordering::Relaxed) != SEGMENT_FAILED {
            self.runtime
                .status
                .store(SEGMENT_PENDING, Ordering::Relaxed);
        }
    }
}

pub(super) async fn receive(
    session: &Session,
    handle: &WindowTransferHandle,
    runtime: &SegmentRuntime,
    file: &mut BufWriter<fs::File>,
    next_start: &mut u64,
    resume: bool,
) -> Step {
    let mut step = Step {
        result: Ok(()),
        bytes: 0,
        responded: false,
    };
    let permit = tokio::select! {
        _ = session.worker_cancel.cancelled() => { step.result=Err("任务已暂停".into()); return step; },
        permit = session.adaptive.clone().acquire() => permit,
    };
    if let Err(error) = session.options.http_cooldown.wait(
        &session.worker_cancel,
        Duration::from_millis(runtime.index as u64 * 25),
    ).await {
        step.result = Err(error);
        return step;
    }
    runtime.active_windows.fetch_add(1, Ordering::Relaxed);
    runtime.status.store(SEGMENT_DOWNLOADING, Ordering::Relaxed);
    let active = ActiveRequest {
        _permit: permit,
        runtime,
    };
    let end = handle.current_end();
    if *next_start > end {
        return step;
    }
    step.result = async {
        let response = send(session, *next_start, end, resume).await?;
        if let Some(error) = session.options.http_cooldown.observe(&response).await {
            return Err(error);
        }
        let status = response.status();
        validate_resource(session, &response)?;
        if status == reqwest::StatusCode::RANGE_NOT_SATISFIABLE {
            // An in-range 416 is evidence for the bounded expired-link circuit breaker, never completion.
            step.responded = *next_start < session.total;
            return Ok(());
        }
        let response_end = validate_range(&response, *next_start, end, session.total, runtime.index)?;
        step.responded = true;
        copy_body(
            response,
            session,
            handle,
            runtime,
            file,
            next_start,
            response_end,
            &active._permit,
            &mut step.bytes,
        )
        .await
    }
    .await;
    step
}

async fn send(
    session: &Session,
    start: u64,
    end: u64,
    resume: bool,
) -> Result<reqwest::Response, String> {
    let mut request = session.config.client.get(&session.config.url);
    request = request
        .header(ACCEPT_ENCODING, "identity")
        .header(RANGE, format!("bytes={start}-{end}"));
    if let Some(value) = session.config.if_range.as_ref().filter(|_| resume) {
        request = request.header(IF_RANGE, value);
    }
    let header_timeout = Duration::from_secs(
        session.config.retry.connection_timeout_secs.clamp(1, 25),
    );
    tokio::time::timeout(
        header_timeout,
        http_redirect::send(
            &session.config.client,
            request,
            &session.config.headers,
            &session.config.url,
            &session.worker_cancel,
        ),
    )
    .await
    .map_err(|_| {
        format!(
            "NETWORK: 分片等待响应头超时（{} 秒未收到响应），自动重连",
            header_timeout.as_secs()
        )
    })?
}

fn validate_resource(session: &Session, response: &reqwest::Response) -> Result<(), String> {
    session.config.content_policy.validate(response)?;
    if response.status().is_success()
        && remote_resource_changed(
            session.config.etag.as_deref(),
            header_string(response, ETAG).as_deref(),
            session.config.modified.as_deref(),
            header_string(response, LAST_MODIFIED).as_deref(),
        )
    {
        return Err(format!(
            "{REMOTE_CHANGED_PREFIX}分片响应的资源验证器已变化，已保留旧分片"
        ));
    }
    Ok(())
}

fn validate_range(
    response: &reqwest::Response,
    start: u64,
    end: u64,
    total: u64,
    index: u8,
) -> Result<u64, String> {
    let status = response.status();
    if matches!(
        status.as_u16(),
        408 | 429 | 500 | 502 | 503 | 504 | 520..=524
    ) {
        // 瞬时限流或代理/CDN 5xx 响应未向分片写入任何字节；严禁打上 INVALID_RANGE_PREFIX
        // 导致 quarantine 销毁已下载的有效分片并打断其余健康分片，交由当前分片退避重试。
        return Err(format!(
            "分片 #{} 收到临时响应 HTTP {}，将自动退避重试",
            index + 1,
            status
        ));
    }
    if !status.is_success() {
        return Err(format!(
            "服务器返回 HTTP {}，分片 #{} 暂无法继续（已保留已有分片）",
            status,
            index + 1
        ));
    }
    if !super::super::http_response::is_identity_content_encoding(response.headers()) {
        return Err(format!(
            "{INVALID_RANGE_PREFIX}服务器对分片响应使用了非 identity 内容编码，不能安全校验字节范围"
        ));
    }
    if status != reqwest::StatusCode::PARTIAL_CONTENT {
        return Err(format!(
            "{INVALID_RANGE_PREFIX}服务器返回 HTTP {}，无法安全续传分片 #{}",
            status,
            index + 1
        ));
    }
    // 遵循 RFC 9110：允许 CDN 对单次大 Range 响应返回较小但起始偏移精确匹配的合法子范围
    // (actual_start == start && actual_end <= end)，后续步进循环将带 If-Range 从 actual_end + 1 无缝续接；
    // 仍严格拒绝错起始偏移、越界结束偏移与总长度不符。
    let actual_end = match parse_content_range(response) {
        Some((actual_start, actual_end, actual_total))
            if actual_start == start
                && actual_end >= actual_start
                && actual_end <= end
                && (actual_total == total || total == 0) =>
        {
            actual_end
        }
        _ => {
            return Err(format!(
                "{INVALID_RANGE_PREFIX}服务器返回了不匹配的 Content-Range"
            ))
        }
    };
    if response
        .content_length()
        .is_some_and(|bytes| bytes != actual_end - start + 1)
    {
        return Err(format!(
            "{INVALID_RANGE_PREFIX}Content-Length 与请求分片范围不一致"
        ));
    }
    Ok(actual_end)
}

async fn copy_body(
    response: reqwest::Response,
    session: &Session,
    handle: &WindowTransferHandle,
    runtime: &SegmentRuntime,
    file: &mut BufWriter<fs::File>,
    cursor: &mut u64,
    response_end: u64,
    permit: &AdaptiveConnectionPermit,
    step_bytes: &mut u64,
) -> Result<(), String> {
    let request_end = handle.current_end().min(response_end);
    let request_start = *cursor;
    let mut stream = response.bytes_stream();
    let mut idle_seconds = 0u8;
    loop {
        let next = tokio::select! {
            _ = session.worker_cancel.cancelled() => return Err("任务已暂停".into()),
            result = tokio::time::timeout(Duration::from_secs(1),stream.next()) => result,
        };
        // Yield before writing, or after writing only if the next response can be verified.
        let can_yield = session.config.if_range.is_some() || *cursor == request_start;
        let chunk = match next {
            Ok(Some(chunk)) => {
                idle_seconds = 0;
                chunk.map_err(friendly_body_error)?
            }
            Ok(None) => break,
            Err(_) if can_yield && session.adaptive.should_yield(permit) => {
                return Err(ADAPTIVE_YIELD.into());
            }
            Err(_) if idle_seconds >= 25 => {
                return Err(format!(
                    "分片 #{} 连续 25 秒未收到数据，自动断点续连",
                    runtime.index + 1
                ))
            }
            Err(_) => {
                idle_seconds = idle_seconds.saturating_add(1);
                continue;
            }
        };
        if can_yield && session.adaptive.should_yield(permit) {
            return Err(ADAPTIVE_YIELD.into());
        }
        let limit_end = handle.current_end().min(response_end);
        if *cursor > limit_end {
            return Err(format!(
                "{INVALID_RANGE_PREFIX}分片响应含有范围结束后的额外数据"
            ));
        }
        if chunk.len() as u64 > limit_end.saturating_sub(*cursor).saturating_add(1) {
            return Err(format!(
                "{INVALID_RANGE_PREFIX}分片响应数据超出请求范围，已停止写入"
            ));
        }
        if chunk.is_empty() {
            break;
        }
        write_chunk(session, handle, runtime, file, &chunk).await?;
        *cursor += chunk.len() as u64;
        *step_bytes += chunk.len() as u64;
    }
    if *cursor <= request_end {
        return Err("分片响应提前结束，已保留数据供有界重试".into());
    }
    Ok(())
}

async fn write_chunk(
    session: &Session,
    handle: &WindowTransferHandle,
    runtime: &SegmentRuntime,
    file: &mut BufWriter<fs::File>,
    chunk: &[u8],
) -> Result<(), String> {
    let bytes = chunk.len() as u64;
    session
        .config
        .bandwidth
        .acquire(
            &session.config.task_id,
            bytes,
            session.options.priority.load(Ordering::Relaxed),
            &session.worker_cancel,
        )
        .await;
    if session.worker_cancel.is_cancelled() {
        return Err("任务已暂停".into());
    }
    session
        .config
        .limiter
        .acquire_with_cancel(
            bytes,
            session.options.speed_limit.load(Ordering::Relaxed),
            &session.worker_cancel,
        )
        .await;
    if session.worker_cancel.is_cancelled() {
        return Err("任务已暂停".into());
    }
    file.write_all(chunk)
        .await
        .map_err(|error| error.to_string())?;
    handle.downloaded_bytes.fetch_add(bytes, Ordering::Relaxed);
    runtime.downloaded_bytes.fetch_add(bytes, Ordering::Relaxed);
    session.progress.fetch_add(bytes, Ordering::Relaxed);
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;
    use tokio::{io::AsyncWriteExt, net::TcpListener};

    async fn fetch_raw_response(raw_http: &'static str) -> reqwest::Response {
        let listener = TcpListener::bind("127.0.0.1:0").await.unwrap();
        let addr = listener.local_addr().unwrap();
        tokio::spawn(async move {
            if let Ok((mut socket, _)) = listener.accept().await {
                let mut buf = [0u8; 1024];
                let _ = tokio::io::AsyncReadExt::read(&mut socket, &mut buf).await;
                let _ = socket.write_all(raw_http.as_bytes()).await;
            }
        });
        let client = reqwest::Client::builder()
            .no_proxy()
            .no_gzip()
            .build()
            .unwrap();
        client.get(format!("http://{addr}/part")).send().await.unwrap()
    }

    #[tokio::test]
    async fn transient_cdn_errors_do_not_trigger_invalid_range_quarantine() {
        for raw in [
            "HTTP/1.1 503 Service Unavailable\r\nContent-Encoding: gzip\r\nContent-Length: 0\r\nConnection: close\r\n\r\n",
            "HTTP/1.1 429 Too Many Requests\r\nContent-Length: 0\r\nConnection: close\r\n\r\n",
            "HTTP/1.1 502 Bad Gateway\r\nContent-Length: 0\r\nConnection: close\r\n\r\n",
            "HTTP/1.1 522 Origin Connection Time-out\r\nContent-Length: 0\r\nConnection: close\r\n\r\n",
            "HTTP/1.1 403 Forbidden\r\nContent-Length: 0\r\nConnection: close\r\n\r\n",
        ] {
            let resp = fetch_raw_response(raw).await;
            let err = validate_range(&resp, 0, 99, 1000, 0).unwrap_err();
            assert!(
                !err.starts_with(INVALID_RANGE_PREFIX),
                "non-2xx response must NOT quarantine downloaded shard: {err}"
            );
        }

        // 200 OK (ignoring Range) MUST still trigger INVALID_RANGE_PREFIX
        let ignored_range = fetch_raw_response(
            "HTTP/1.1 200 OK\r\nContent-Length: 1000\r\nConnection: close\r\n\r\n",
        )
        .await;
        let err = validate_range(&ignored_range, 0, 99, 1000, 0).unwrap_err();
        assert!(
            err.starts_with(INVALID_RANGE_PREFIX),
            "200 OK ignoring Range must still be rejected as INVALID_RANGE: {err}"
        );

        // Valid 206 Partial Content passes and returns exact actual_end
        let ok_206 = fetch_raw_response(
            "HTTP/1.1 206 Partial Content\r\nContent-Range: bytes 0-99/1000\r\nContent-Length: 100\r\nConnection: close\r\n\r\n",
        )
        .await;
        assert_eq!(validate_range(&ok_206, 0, 99, 1000, 0).unwrap(), 99);

        // RFC 9110 capped 206 Partial Content (actual_end < requested_end with exact Content-Length) succeeds and returns actual_end
        let capped_206 = fetch_raw_response(
            "HTTP/1.1 206 Partial Content\r\nContent-Range: bytes 0-49/1000\r\nContent-Length: 50\r\nConnection: close\r\n\r\n",
        )
        .await;
        assert_eq!(validate_range(&capped_206, 0, 99, 1000, 0).unwrap(), 49);

        // Capped 206 with mismatched Content-Length MUST fail as INVALID_RANGE
        let bad_capped_len = fetch_raw_response(
            "HTTP/1.1 206 Partial Content\r\nContent-Range: bytes 0-49/1000\r\nContent-Length: 100\r\nConnection: close\r\n\r\n",
        )
        .await;
        assert!(validate_range(&bad_capped_len, 0, 99, 1000, 0)
            .unwrap_err()
            .starts_with(INVALID_RANGE_PREFIX));

        // Over-range 206 (actual_end > requested_end) and shifted start MUST still fail as INVALID_RANGE
        let over_range = fetch_raw_response(
            "HTTP/1.1 206 Partial Content\r\nContent-Range: bytes 0-120/1000\r\nContent-Length: 121\r\nConnection: close\r\n\r\n",
        )
        .await;
        assert!(validate_range(&over_range, 0, 99, 1000, 0)
            .unwrap_err()
            .starts_with(INVALID_RANGE_PREFIX));

        let shifted_start = fetch_raw_response(
            "HTTP/1.1 206 Partial Content\r\nContent-Range: bytes 1-99/1000\r\nContent-Length: 99\r\nConnection: close\r\n\r\n",
        )
        .await;
        assert!(validate_range(&shifted_start, 0, 99, 1000, 0)
            .unwrap_err()
            .starts_with(INVALID_RANGE_PREFIX));
    }
}
