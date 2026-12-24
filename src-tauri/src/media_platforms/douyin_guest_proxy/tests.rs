use super::*;

#[tokio::test]
async fn retries_only_callbacks_dropped_before_the_native_view_exists() {
    let cancel = CancellationToken::new();
    let mut attempts = 0;
    wait_for_registration(&cancel, Duration::from_secs(1), |tx| {
        attempts += 1;
        if attempts == 2 {
            tx.send(Ok(())).unwrap();
        }
        Ok(())
    })
    .await
    .unwrap();
    assert_eq!(attempts, 2);
}

#[tokio::test]
async fn timeout_does_not_replay_an_outstanding_registration() {
    let cancel = CancellationToken::new();
    let mut queued = Vec::new();
    let error = wait_for_registration(&cancel, Duration::from_millis(30), |tx| {
        queued.push(tx);
        Ok(())
    })
    .await
    .unwrap_err();
    assert_eq!(error, AttachError::NotReady);
    assert_eq!(queued.len(), 1);
    assert!(queued[0].is_closed());
}

#[tokio::test]
async fn cancellation_closes_the_pending_attempt_and_com_failure_is_terminal() {
    let cancel = CancellationToken::new();
    let mut queued = Vec::new();
    assert_eq!(
        wait_for_registration(&cancel, Duration::from_secs(1), |tx| {
            queued.push(tx);
            cancel.cancel();
            Ok(())
        })
        .await
        .unwrap_err(),
        AttachError::Cancelled
    );
    assert!(queued[0].is_closed());
    let mut failures = 0;
    assert_eq!(
        wait_for_registration(&CancellationToken::new(), Duration::from_secs(1), |tx| {
            failures += 1;
            tx.send(Err(-1)).unwrap();
            Ok(())
        })
        .await
        .unwrap_err(),
        AttachError::Registration
    );
    assert_eq!(failures, 1);
}

#[test]
fn auth_only_answers_the_exact_maobu_proxy_challenge() {
    let proxy = Url::parse("http://127.0.0.1:45678").unwrap();
    assert!(local_challenge(
        proxy.as_str(),
        "Basic realm=\"Maobu\"",
        &proxy
    ));
    for uri in [
        "http://127.0.0.1:45679",
        "https://127.0.0.1:45678",
        "http://127.0.0.1:45678/account",
        "https://www.douyin.com/",
    ] {
        assert!(!local_challenge(uri, "Basic realm=\"Maobu\"", &proxy));
    }
    assert!(!local_challenge(
        proxy.as_str(),
        "Basic realm=\"Other\"",
        &proxy
    ));
}
