use crate::cloud_request::share_with_account;
use crate::manager::{cloud_request_context, SharedManager};
use crate::media_platforms::{inspect_xhs_share, read_rednote_capture, XHS_ACCESS, XHS_DESKTOP_UA};
use serde_json::{json, Value};
use tokio_util::sync::CancellationToken;

#[path = "rednote_picture.rs"]
pub(crate) mod rednote_picture;

pub async fn inspect(manager: &SharedManager, parameters: &Value) -> Result<Value, String> {
    let input = crate::api::required(parameters, "url")?;
    if let Some(capture) = parameters.get("capture").filter(|item| item.is_object()) {
        return match read_rednote_capture(input, capture) {
            Ok(note) => Ok(note.unwrap_or(Value::Null)),
            Err(reason) => requires_access(input, reason),
        };
    }
    let network = cloud_request_context(&manager.settings().await, None, CancellationToken::new())?;
    let network = &network;
    share_with_account(
        || async { parameters["cookie"].as_str().map(str::to_owned) },
        |cookie| async move {
            let mut note =
                inspect_xhs_share(network, input, cookie.as_deref(), XHS_DESKTOP_UA).await?;
            note["anonymous"] = json!(cookie.is_none());
            Ok(note)
        },
    )
    .await
    .or_else(|reason| requires_access(input, reason))
}

fn requires_access(input: &str, reason: String) -> Result<Value, String> {
    if reason == XHS_ACCESS {
        Ok(json!({"requiresAccess":true,"officialUrl":input}))
    } else {
        Err(reason)
    }
}
