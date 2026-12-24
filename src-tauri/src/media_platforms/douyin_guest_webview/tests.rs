use super::*;
use std::future::ready;

#[tokio::test]
async fn retries_initialization_timeout_with_one_new_controller() {
    let mut attempts = 0;
    let value = retry_startup(&CancellationToken::new(), || {
        attempts += 1;
        ready(if attempts == 1 {
            Err(StartupFailure::Attach(AttachError::NotReady))
        } else {
            Ok(42)
        })
    })
    .await
    .unwrap();
    assert_eq!(value, 42);
    assert_eq!(attempts, 2);
}

#[tokio::test]
async fn repeated_timeout_is_returned_and_other_opening_failures_are_not_replayed() {
    for (error, expected_attempts) in [
        (AttachError::NotReady, 2),
        (AttachError::Registration, 1),
        (AttachError::Dispatch, 1),
        (AttachError::Cancelled, 1),
    ] {
        let mut attempts = 0;
        let result: Result<(), _> = retry_startup(&CancellationToken::new(), || {
            attempts += 1;
            ready(Err(StartupFailure::Attach(error)))
        })
        .await;
        assert_eq!(result.unwrap_err().message(), error.message());
        assert_eq!(attempts, expected_attempts);
    }
}

#[tokio::test]
async fn cancellation_between_attempts_prevents_another_window() {
    let cancel = CancellationToken::new();
    let mut attempts = 0;
    let result: Result<(), _> = retry_startup(&cancel, || {
        attempts += 1;
        cancel.cancel();
        ready(Err(StartupFailure::Attach(AttachError::NotReady)))
    })
    .await;
    assert_eq!(result.unwrap_err().message(), PAUSED);
    assert_eq!(attempts, 1);
}
