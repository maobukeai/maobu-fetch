use crate::{
    api::{encoded, required},
    cloud_request::share_account_step,
    manager::{cloud_request_context, SharedManager},
};
use serde_json::Value;
use tokio_util::sync::CancellationToken;

#[path = "cloud_pan123.rs"]
mod pan123_session;

pub async fn invoke(manager: &SharedManager, command: &str, p: &Value) -> Result<Value, String> {
    let network = cloud_request_context(&manager.settings().await, None, CancellationToken::new())?;
    let network = &network;
    let s = |name: &str| p[name].as_str();
    let pass = s("passCode").or(s("pass_code"));
    let device = s("deviceId").or(s("device_id")).unwrap_or("");
    match command {
        "pikpak_inspect_share" => encoded(
            crate::pikpak::inspect_pikpak_share_with_context(
                required(p, "url")?,
                pass.map(str::to_owned),
                device,
                &network,
            )
            .await?,
        ),
        "pikpak_resolve_file" => encoded(
            crate::pikpak::resolve_pikpak_file_with_context(
                required(p, "shareId")?,
                required(p, "fileId")?,
                s("passCodeToken"),
                device,
                &network,
            )
            .await?,
        ),
        "baidupan_inspect_share" => {
            share_account_step(p, |cookie| async move {
                crate::baidupan::inspect_baidu_share_with_context(
                    required(p, "url")?,
                    pass,
                    cookie.as_deref(),
                    network,
                )
                .await
            })
            .await
        }
        "baidupan_resolve_file" => {
            share_account_step(p, |cookie| async move {
                crate::baidupan::resolve_baidu_file_with_context(
                    required(p, "surl")?,
                    required(p, "fsId")?,
                    s("shareId"),
                    s("uk"),
                    s("sign"),
                    p["timestamp"].as_i64(),
                    s("seckey"),
                    s("randsk"),
                    cookie.as_deref(),
                    network,
                )
                .await
            })
            .await
        }
        "quark_inspect_share" => {
            share_account_step(p, |cookie| async move {
                crate::quark::inspect_quark_share_for_selection(
                    required(p, "url")?,
                    pass.map(str::to_owned),
                    cookie,
                    network,
                    p["allow_visible"].as_bool().unwrap_or(false),
                )
                .await
            })
            .await
        }
        "quark_resolve_file" => {
            let share = s("shareUrl").and_then(crate::quark::parse_quark_url);
            let pass_code = pass.or_else(|| share.as_ref().and_then(|share| share.pass_code.as_deref()));
            let refresh = p["track_refresh"].as_bool().unwrap_or(false).then_some(
                crate::quark::QuarkRefreshOptions {
                    pass_code,
                    expected_size: p["expected_size"].as_u64(),
                },
            );
            share_account_step(p, |cookie| async move {
                crate::quark::resolve_quark_file_with_refresh(
                    required(p, "pwdId")?,
                    required(p, "fid")?,
                    s("shareFidToken"),
                    s("stoken"),
                    cookie.as_deref(),
                    p["allow_save"].as_bool().unwrap_or(false),
                    refresh,
                    network,
                )
                .await
            })
            .await
        }
        "lanzou_inspect_share" => {
            share_account_step(p, |cookie| async move {
                crate::lanzou::inspect_lanzou_share_with_session(
                    required(p, "url")?,
                    pass,
                    cookie.as_deref(),
                    network,
                )
                .await
            })
            .await
        }
        "lanzou_resolve_file" => {
            share_account_step(p, |cookie| async move {
                crate::lanzou::resolve_lanzou_file_with_session(
                    required(p, "shareUrl")?,
                    required(p, "fileId")?,
                    pass,
                    cookie.as_deref(),
                    network,
                )
                .await
            })
            .await
        }
        "pan123_inspect_share" => {
            share_account_step(p, |cookie| async move {
                let url = required(p, "url")?;
                match cookie.as_deref() {
                    Some(cred) if !cred.trim().is_empty() => {
                        pan123_session::inspect_with_session(url, pass, cred, network).await
                    }
                    _ => crate::pan123::inspect_pan123_share_with_context(url, pass, network).await,
                }
            })
            .await
        }
        "pan123_resolve_file" => {
            share_account_step(p, |cookie| async move {
                crate::pan123::resolve_pan123_file_with_context(
                    required(p, "shareKey")?,
                    p["fileId"].as_i64().ok_or("缺少文件编号")?,
                    s("s3KeyFlag").unwrap_or(""),
                    p["size"].as_u64().ok_or("缺少文件大小")?,
                    s("etag").unwrap_or(""),
                    pass,
                    cookie.as_deref(),
                    network,
                )
                .await
            })
            .await
        }
        _ => Err("不支持的网盘命令".into()),
    }
}
