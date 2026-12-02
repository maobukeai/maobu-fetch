use super::{public_account_error, share_requires_account, share_with_account};
use serde::Serialize;
use serde_json::{json, Value};
use std::future::Future;

/// Android's WebView CookieManager lives across JNI. Complete the guest request before asking it
/// for the active share's own session. The original one-call contract remains the default.
pub(crate) async fn share_account_step<T, R>(
    input: &Value,
    resolve: impl Fn(Option<String>) -> R,
) -> Result<Value, String>
where
    T: Serialize,
    R: Future<Output = Result<T, String>>,
{
    let credential = || {
        input["cookie"]
            .as_str()
            .filter(|value| !value.trim().is_empty())
    };
    let result = match input.get("session_mode").map(Value::as_str) {
        Some(Some("guest")) => match resolve(None).await {
            Err(reason) if share_requires_account(&reason) => {
                return Ok(
                    json!({"requiresAccount": true, "message": public_account_error(reason)}),
                );
            }
            result => result,
        },
        Some(Some("account")) => {
            let credential =
                credential().ok_or("本机没有可用的网盘会话，请在官方分享页确认权限")?;
            resolve(Some(credential.to_owned())).await
        }
        None => share_with_account(|| async { credential().map(str::to_owned) }, resolve).await,
        Some(_) => return Err("无法识别网盘会话模式".into()),
    };
    serde_json::to_value(result.map_err(public_account_error)?)
        .map_err(|_| "网盘结果无法读取，请重新解析分享".into())
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::{cell::RefCell, future::ready};

    #[tokio::test]
    async fn guest_requests_use_no_credential_and_only_access_errors_allow_the_account_step() {
        let calls = RefCell::new(Vec::new());
        let guest_input = json!({"session_mode":"guest", "cookie":"must-not-use"});
        let opened = share_account_step(&guest_input, |cookie| {
            calls.borrow_mut().push(cookie);
            ready(Ok(json!({"files":[1]})))
        })
        .await
        .unwrap();
        assert_eq!(opened["files"], json!([1]));
        assert_eq!(calls.into_inner(), vec![None]);

        let blocked = share_account_step::<Value, _>(&guest_input, |cookie| {
            assert!(cookie.is_none());
            ready(Err("LANZOU_SESSION_REQUIRED: 请在官网完成验证".into()))
        })
        .await
        .unwrap();
        assert_eq!(
            blocked,
            json!({"requiresAccount":true,"message":"请在官网完成验证"})
        );

        let failed =
            share_account_step::<Value, _>(&guest_input, |_| ready(Err("连接网盘超时".into())))
                .await;
        assert_eq!(failed.unwrap_err(), "连接网盘超时");
    }

    #[tokio::test]
    async fn account_step_retries_once_and_unmodified_callers_still_probe_as_guest_first() {
        for (input, expected) in [
            (
                json!({"session_mode":"account","cookie":"sid=synthetic"}),
                vec![Some("sid=synthetic".into())],
            ),
            (
                json!({"cookie":"sid=synthetic"}),
                vec![None, Some("sid=synthetic".into())],
            ),
        ] {
            let calls = RefCell::new(Vec::new());
            let output = share_account_step(&input, |cookie| {
                let allowed = cookie.is_some();
                calls.borrow_mut().push(cookie);
                ready(if allowed {
                    Ok("download")
                } else {
                    Err("网盘接口返回 HTTP 401，请确认权限".into())
                })
            })
            .await
            .unwrap();
            assert_eq!(output, "download");
            assert_eq!(calls.into_inner(), expected);
        }
        let empty = share_account_step::<Value, _>(
            &json!({"session_mode":"account"}),
            |_| -> std::future::Ready<Result<Value, String>> {
                panic!("empty account must not start a network request")
            },
        )
        .await;
        assert!(empty.unwrap_err().contains("本机没有可用"));
        let invalid = share_account_step::<Value, _>(&json!({"session_mode":false}), |_| {
            ready(Ok(Value::Null))
        })
        .await;
        assert_eq!(invalid.unwrap_err(), "无法识别网盘会话模式");
    }
}
