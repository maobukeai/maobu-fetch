//! Honor server backpressure across a task's probes, transfer workers and retries.
use reqwest::{header::RETRY_AFTER, Response, StatusCode};
use std::time::{Duration, SystemTime};
use tokio::{sync::Mutex, time::Instant};
use tokio_util::sync::CancellationToken;

const BACKPRESSURE: &str = "HTTP_BACKPRESSURE:";
const DEFERRED: &str = "HTTP_RETRY_DEFERRED:";
const MAX_AUTOMATIC_WAIT: Duration = Duration::from_millis(super::retry_policy::MAX_BACKOFF_MS);

#[derive(Clone, Copy)]
enum Hold {
    Until(Instant),
    Manual { status: StatusCode, delay: Duration },
}

#[derive(Default)]
pub(crate) struct Cooldown(Mutex<Option<Hold>>);

impl Cooldown {
    pub(crate) async fn observe(&self, response: &Response) -> Option<String> {
        let status = response.status();
        if !is_backpressure(status) {
            return None;
        }
        let delay = response
            .headers()
            .get(RETRY_AFTER)
            .and_then(|value| value.to_str().ok())
            .and_then(|value| parse_delay(value, SystemTime::now()))
            .filter(|delay| !delay.is_zero());
        if let Some(delay) = delay {
            let mut hold = self.0.lock().await;
            if let Some(Hold::Manual {
                status,
                delay: previous,
            }) = *hold
            {
                if previous >= delay {
                    return Some(deferred_error(status, previous));
                }
            }
            if delay > MAX_AUTOMATIC_WAIT {
                *hold = Some(Hold::Manual { status, delay });
                return Some(deferred_error(status, delay));
            }
            let until = Instant::now() + delay;
            if hold.is_none() || matches!(*hold, Some(Hold::Until(previous)) if previous < until) {
                *hold = Some(Hold::Until(until));
            }
        }
        let message = match delay {
            Some(delay) => format!("要求等待至少 {} 秒后再请求", seconds_rounded_up(delay)),
            None if status == StatusCode::TOO_MANY_REQUESTS => "请求过于频繁，请稍后重试".into(),
            None => "服务暂时不可用，请稍后重试".into(),
        };
        Some(format!(
            "{BACKPRESSURE}服务器返回 HTTP {status}，{message}，已保留已有进度"
        ))
    }

    pub(crate) async fn wait(
        &self,
        token: &CancellationToken,
        stagger: Duration,
    ) -> Result<(), String> {
        loop {
            if token.is_cancelled() {
                return Err("任务已暂停".into());
            }
            let hold = *self.0.lock().await;
            let until = match hold {
                None => return Ok(()),
                Some(Hold::Manual { status, delay }) => return Err(deferred_error(status, delay)),
                Some(Hold::Until(until)) => until + stagger,
            };
            if until <= Instant::now() {
                return Ok(());
            }
            tokio::select! {
                biased;
                _ = token.cancelled() => return Err("任务已暂停".into()),
                _ = tokio::time::sleep_until(until) => {},
            }
        }
    }
}

pub(super) fn is_backpressure(status: StatusCode) -> bool {
    matches!(
        status,
        StatusCode::TOO_MANY_REQUESTS | StatusCode::SERVICE_UNAVAILABLE
    )
}

pub(crate) fn deferred_message(error: &str) -> Option<&str> {
    error.strip_prefix(DEFERRED)
}

pub(super) fn backpressure_message(error: &str) -> Option<&str> {
    error.strip_prefix(BACKPRESSURE)
}

fn deferred_error(status: StatusCode, delay: Duration) -> String {
    format!(
        "{DEFERRED}服务器返回 HTTP {status}，要求等待至少 {} 秒，超过自动等待上限；已保留进度，请在等待结束后重试",
        seconds_rounded_up(delay)
    )
}

fn seconds_rounded_up(delay: Duration) -> u64 {
    delay
        .as_secs()
        .saturating_add(u64::from(delay.subsec_nanos() != 0))
}

fn parse_delay(value: &str, now: SystemTime) -> Option<Duration> {
    let value = value.trim();
    if !value.is_empty() && value.bytes().all(|byte| byte.is_ascii_digit()) {
        return Some(Duration::from_secs(value.parse().unwrap_or(u64::MAX)));
    }
    let time = httpdate::parse_http_date(value).ok()?;
    Some(time.duration_since(now).unwrap_or(Duration::ZERO))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn retry_after_accepts_seconds_and_dates_without_overflowing() {
        let time = httpdate::parse_http_date("Wed, 21 Oct 2015 07:28:00 GMT").unwrap();
        assert_eq!(parse_delay("  5 ", time), Some(Duration::from_secs(5)));
        assert_eq!(
            parse_delay("Wed, 21 Oct 2015 07:28:08 GMT", time),
            Some(Duration::from_secs(8))
        );
        assert_eq!(
            parse_delay("Wed, 21 Oct 2015 07:28:00 GMT", time),
            Some(Duration::ZERO)
        );
        assert_eq!(parse_delay("-1", time), None);
        assert_eq!(parse_delay("+1", time), None);
        assert_eq!(parse_delay("0.2", time), None);
        assert_eq!(
            parse_delay("1234567890123456789012345", time),
            Some(Duration::from_secs(u64::MAX))
        );
    }
}
