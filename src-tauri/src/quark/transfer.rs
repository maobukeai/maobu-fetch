use super::{download::code, QUARK_API_HOST, QUARK_USER_AGENT};
use crate::cloud_request::CloudRequestContext;
use serde_json::{json, Value};
use std::time::Duration;

const REFERER: &str = "https://pan.quark.cn/";

pub(super) async fn save(
    network: &CloudRequestContext,
    share: &str,
    file: &str,
    file_token: &str,
    share_token: &str,
    cookie: &str,
) -> Result<String, String> {
    let endpoint = format!("{QUARK_API_HOST}/1/clouddrive/share/sharepage/save");
    if crate::media_cookies::header_for_url(cookie, QUARK_API_HOST, &endpoint).is_empty() {
        return Err("本机凭证无法用于夸克转存，请在官方分享页登录后手动转存".into());
    }
    let reply = network
        .post(endpoint)
        .query(&[("pr", "ucpro"), ("fr", "pc")])
        .header("Cookie", cookie)
        .header("Referer", REFERER)
        .header("Origin", "https://pan.quark.cn")
        .header("User-Agent", QUARK_USER_AGENT)
        .json(&json!({
            "fid_list": [file], "fid_token_list": [file_token],
            "pwd_id": share, "stoken": share_token, "to_pdir_fid": "0",
        }))
        .send()
        .await?;
    let reply = read_json(network, reply).await?;
    ensure_success(&reply)?;
    let task = reply
        .pointer("/data/task_id")
        .or_else(|| reply.pointer("/data/task_id_str"))
        .and_then(Value::as_str)
        .filter(|task| !task.trim().is_empty())
        .ok_or("夸克未返回可核对的转存任务，请在自己的网盘中检查转存结果")?;
    wait_for_copy(network, task, cookie).await
}

async fn wait_for_copy(
    network: &CloudRequestContext,
    task: &str,
    cookie: &str,
) -> Result<String, String> {
    let endpoint = format!("{QUARK_API_HOST}/1/clouddrive/task");
    for index in 0..12 {
        tokio::select! {
            _ = network.cancel().cancelled() => return Err("已停止等待，请在自己的网盘中查看转存是否完成".into()),
            _ = tokio::time::sleep(Duration::from_millis(500)) => {},
        }
        let reply = network
            .get(&endpoint)
            .query(&[
                ("task_id", task),
                ("retry_index", &index.to_string()),
                ("pr", "ucpro"),
                ("fr", "pc"),
            ])
            .header("Cookie", cookie)
            .header("Referer", REFERER)
            .header("User-Agent", QUARK_USER_AGENT)
            .send()
            .await?;
        let reply = read_json(network, reply).await?;
        ensure_success(&reply)?;
        match reply.pointer("/data/status").and_then(Value::as_i64) {
            Some(2) => {
                return completed_fid(&reply).map(str::to_owned).ok_or(
                    "夸克未返回这次转存的唯一文件编号。请打开自己的网盘下载转存的文件".into(),
                )
            }
            Some(3) => return Err("夸克转存失败，请在官方页面检查网盘空间和文件权限".into()),
            _ => {}
        }
    }
    Err("夸克转存仍在处理，请到自己的网盘查看结果后下载".into())
}

fn completed_fid(reply: &Value) -> Option<&str> {
    for pointer in [
        "/data/save_as/save_as_top_fids",
        "/data/save_as_top_fids",
        "/data/save_as_fids",
    ] {
        if let Some(ids) = reply.pointer(pointer).and_then(Value::as_array) {
            let [id] = ids.as_slice() else {
                return None;
            };
            return id.as_str().filter(|id| !id.trim().is_empty());
        }
    }
    None
}

fn ensure_success(reply: &Value) -> Result<(), String> {
    let code = code(reply);
    if matches!(code, 0 | 200) {
        Ok(())
    } else {
        Err(format!(
            "夸克转存失败（代码 {code}），请在官方页面检查网盘空间和文件权限"
        ))
    }
}

async fn read_json(
    network: &CloudRequestContext,
    response: reqwest::Response,
) -> Result<Value, String> {
    let body = network.text(response).await?;
    serde_json::from_str(&body).map_err(|_| "夸克转存结果无法读取，请在自己的网盘中检查".into())
}
