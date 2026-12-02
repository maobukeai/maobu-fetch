//! Mobile same-origin auto-update API (proxy-aware read-only check; explicit user download with mandatory SHA-256).
use crate::{
    api::{encoded, task_value},
    manager::SharedManager,
    models::{CollisionPolicy, DownloadTask, ProxyAuth, RetryPolicy, UpdateAssetInfo, UpdateCheckResult, UpdateInfo},
    platform::{DIRS, ENGINE},
    updater::{self, android},
};
use futures_util::StreamExt;
use serde_json::{json, Value};
use sha2::{Digest, Sha256};
use std::{
    cmp::Ordering,
    path::PathBuf,
    sync::Mutex,
    time::{Duration, Instant, SystemTime, UNIX_EPOCH},
};
use tokio::io::AsyncWriteExt;

const RELEASES_LATEST_URL: &str =
    "https://api.github.com/repos/maobukeai/maobu-fetch/releases/latest";
const RELEASES_LATEST_WEB_URL: &str =
    "https://github.com/maobukeai/maobu-fetch/releases/latest";
const RELEASES_PAGE: &str = "https://github.com/maobukeai/maobu-fetch/releases";
const MAX_APK_BYTES: u64 = 200 * 1024 * 1024;
const USER_AGENT: &str = concat!(
    "MaobuFetch-Android/",
    env!("CARGO_PKG_VERSION"),
    " (+https://github.com/maobukeai/maobu-fetch)"
);
static LAST_APK: Mutex<Option<(String, UpdateAssetInfo)>> = Mutex::new(None);

pub(crate) async fn dispatch(command: &str, params: &Value) -> Result<Value, String> {
    match command {
        "app_check_update" => check_update(params).await,
        "app_update_download" => download_update(params).await,
        _ => Err("不支持该更新命令".into()),
    }
}

pub(crate) async fn remux_flv_command(params: &Value) -> Result<Value, String> {
    let input = PathBuf::from(
        params["input"]
            .as_str()
            .filter(|s| !s.trim().is_empty())
            .ok_or("缺少 FLV 输入路径")?,
    );
    let output = PathBuf::from(
        params["output"]
            .as_str()
            .filter(|s| !s.trim().is_empty())
            .ok_or("缺少 MP4 输出路径")?,
    );
    let (duration_ms, width, height) = tokio::task::spawn_blocking(move || {
        crate::flv_remux::remux_flv_to_mp4(&input, &output)
    })
    .await
    .map_err(|_| "FLV 转封装任务中断")??;
    Ok(json!({ "durationMs": duration_ms, "width": width, "height": height }))
}

async fn build_update_client(
    redirect: reqwest::redirect::Policy,
    timeout: Duration,
) -> Result<reqwest::Client, String> {
    let mut builder = reqwest::Client::builder()
        .user_agent(USER_AGENT)
        .redirect(redirect)
        .connect_timeout(Duration::from_secs(15))
        .timeout(timeout);
    if let Some(m) = ENGINE.get() {
        let settings = m.settings().await;
        match settings.proxy_mode.as_str() {
            "none" => {
                builder = builder.no_proxy();
            }
            "manual" => {
                let raw = settings.proxy_url.trim();
                if !raw.is_empty() {
                    let normalized = crate::proxy::normalize_proxy_scheme(raw);
                    let mut proxy = reqwest::Proxy::all(&normalized)
                        .map_err(|_| "全局代理地址格式无效，请检查网络设置")?;
                    if !settings.proxy_username.trim().is_empty()
                        || !settings.proxy_password.is_empty()
                    {
                        proxy = proxy
                            .basic_auth(settings.proxy_username.trim(), &settings.proxy_password);
                    }
                    builder = builder.proxy(proxy);
                }
            }
            _ => {
                if let Ok(sys) = crate::mobile_bridge::android_string("proxyFor", RELEASES_LATEST_URL) {
                    let trimmed = sys.trim();
                    if !trimmed.is_empty() {
                        if let Ok(proxy) = reqwest::Proxy::all(trimmed) {
                            builder = builder.proxy(proxy);
                        }
                    }
                }
            }
        }
    }
    builder.build().map_err(|_| "无法构建更新网络客户端".into())
}

fn parse_release_json(json: &Value) -> Option<UpdateInfo> {
    let tag = json.get("tag_name")?.as_str()?;
    let version = tag.trim().trim_start_matches(['v', 'V']).to_owned();
    let release_date = json.get("published_at").and_then(Value::as_str).unwrap_or("").to_owned();
    let download_url = json.get("html_url").and_then(Value::as_str).unwrap_or(RELEASES_PAGE).to_owned();
    let release_notes = json.get("body").and_then(Value::as_str).unwrap_or("").to_owned();
    let sha256 = updater::extract_first_64_hex(&release_notes);
    let mut assets: Vec<UpdateAssetInfo> = json
        .get("assets")
        .and_then(Value::as_array)
        .map(|arr| {
            arr.iter()
                .filter_map(|e| {
                    let name = e.get("name")?.as_str()?.to_owned();
                    let url = e.get("browser_download_url").and_then(Value::as_str).unwrap_or("").to_owned();
                    if url.is_empty() { return None; }
                    let size = e.get("size").and_then(Value::as_u64).unwrap_or(0);
                    let digest = e.get("digest").and_then(Value::as_str)
                        .and_then(|d| d.strip_prefix("sha256:"))
                        .filter(|h| h.len() == 64 && h.chars().all(|c| c.is_ascii_hexdigit()))
                        .map(str::to_ascii_lowercase);
                    Some(UpdateAssetInfo { name, url, size, sha256: digest })
                })
                .collect()
        })
        .unwrap_or_default();
    android::backfill_asset_sha256_from_notes(&release_notes, &mut assets);
    Some(UpdateInfo { version, release_date, download_url, sha256, release_notes, assets })
}

async fn fetch_redirect_with_proxy() -> Option<UpdateInfo> {
    let client = build_update_client(reqwest::redirect::Policy::none(), Duration::from_secs(15)).await.ok()?;
    let resp = client.get(RELEASES_LATEST_WEB_URL).send().await.ok()?;
    if !resp.status().is_redirection() { return None; }
    let location = resp.headers().get(reqwest::header::LOCATION)?.to_str().ok()?;
    let version = updater::extract_tag_from_location(location)?;
    let download_url = if location.starts_with("http") { location.to_owned() } else { format!("https://github.com{location}") };
    Some(UpdateInfo {
        version,
        release_date: String::new(),
        download_url,
        sha256: None,
        release_notes: "通过 GitHub Web 重定向通道获取到最新版本，详细更新日志与安装包请前往发布页查看。".into(),
        assets: Vec::new(),
    })
}

async fn check_app_update_with_proxy(current: &str) -> UpdateCheckResult {
    let client = match build_update_client(reqwest::redirect::Policy::limited(10), Duration::from_secs(20)).await {
        Ok(c) => c,
        Err(e) => return UpdateCheckResult { latest: None, has_update: false, current_version: current.into(), error: Some(e) },
    };
    let response = match client.get(RELEASES_LATEST_URL).send().await {
        Ok(r) => r,
        Err(_) => {
            let fallback = match updater::fetch_fallback_update_info(&client).await {
                Some(info) => Some(info),
                None => fetch_redirect_with_proxy().await,
            };
            if let Some(info) = fallback {
                return UpdateCheckResult { latest: Some(info), has_update: false, current_version: current.into(), error: None };
            }
            return UpdateCheckResult {
                latest: None, has_update: false, current_version: current.into(),
                error: Some("无法连接 GitHub 更新服务器，请检查网络或代理设置".into()),
            };
        }
    };
    let status = response.status();
    if !status.is_success() {
        let body = response.text().await.unwrap_or_default();
        if status.as_u16() == 403 {
            let fallback = match updater::fetch_fallback_update_info(&client).await {
                Some(info) => Some(info),
                None => fetch_redirect_with_proxy().await,
            };
            if let Some(info) = fallback {
                return UpdateCheckResult { latest: Some(info), has_update: false, current_version: current.into(), error: None };
            }
            return UpdateCheckResult {
                latest: None, has_update: false, current_version: current.into(),
                error: Some("GitHub 接口触发频率限制 (403)，请稍后重试或切换代理节点".into()),
            };
        }
        let msg = if status.as_u16() == 404 {
            "未找到已发布的 Release 版本 (404)".into()
        } else {
            format!("更新服务器返回 HTTP {}（{}）", status.as_u16(), crate::manager::redact_sensitive(&body).chars().take(80).collect::<String>())
        };
        return UpdateCheckResult { latest: None, has_update: false, current_version: current.into(), error: Some(msg) };
    }
    let text = match response.text().await {
        Ok(t) => t,
        Err(_) => return UpdateCheckResult { latest: None, has_update: false, current_version: current.into(), error: Some("读取更新响应失败".into()) },
    };
    let parsed: Value = match serde_json::from_str(&text) {
        Ok(v) => v,
        Err(_) => return UpdateCheckResult { latest: None, has_update: false, current_version: current.into(), error: Some("解析更新信息失败".into()) },
    };
    let Some(info) = parse_release_json(&parsed) else {
        return UpdateCheckResult { latest: None, has_update: false, current_version: current.into(), error: Some("更新响应缺少版本信息".into()) };
    };
    UpdateCheckResult { latest: Some(info), has_update: false, current_version: current.into(), error: None }
}

fn validate_release_url(raw: &str) -> Result<String, String> {
    let trimmed = raw.trim();
    let parsed = url::Url::parse(trimmed).map_err(|_| "更新包下载地址格式无效".to_owned())?;
    if parsed.scheme() != "https" || !parsed.username().is_empty() || parsed.password().is_some() {
        return Err("仅允许通过受信任的 HTTPS 官方发布源下载更新".into());
    }
    let host = parsed.host_str().unwrap_or_default().to_ascii_lowercase();
    let allowed = (host == "github.com" && parsed.path().starts_with("/maobukeai/maobu-fetch/releases/download/"))
        || host == "objects.githubusercontent.com"
        || host == "release-assets.githubusercontent.com";
    if !allowed { return Err("更新包地址不属于猫步下载器官方 GitHub 发布源，已拒绝下载".into()); }
    Ok(trimmed.to_owned())
}

fn validate_sha256(raw: &str) -> Result<String, String> {
    let clean = raw.trim().to_ascii_lowercase();
    if clean.len() == 64 && clean.chars().all(|c| c.is_ascii_hexdigit()) { Ok(clean) }
    else { Err("更新包缺少有效的 64 位官方 SHA-256 校验值，已拒绝下载，请前往 GitHub 发布页手动下载".into()) }
}

fn sanitize_apk_name(raw: &str) -> Result<String, String> {
    let trimmed = raw.trim();
    if trimmed.is_empty() || trimmed.len() > 160 || !trimmed.to_ascii_lowercase().ends_with(".apk")
        || trimmed.contains('/') || trimmed.contains('\\') || trimmed.contains("..")
        || trimmed.bytes().any(|b| b < 0x20 || b == 0x7f)
    {
        return Err("更新包文件名无效".into());
    }
    Ok(trimmed.to_owned())
}

fn now_unix_ms() -> u64 {
    SystemTime::now().duration_since(UNIX_EPOCH).map(|d| d.as_millis() as u64).unwrap_or(0)
}

async fn check_update(params: &Value) -> Result<Value, String> {
    let current = params["current_version"].as_str().map(str::trim).filter(|s| !s.is_empty()).unwrap_or(updater::APP_VERSION);
    let abi = params["abi"].as_str().map(str::trim).filter(|s| !s.is_empty()).unwrap_or("arm64-v8a");
    let result = check_app_update_with_proxy(current).await;
    let checked_at = crate::now_iso8601_utc();
    let checked_at_ms = now_unix_ms();
    let (mut selected_apk_val, mut latest_val, mut has_update) = (Value::Null, Value::Null, false);
    if let Some(info) = result.latest {
        let selected = android::select_android_apk(&info.assets, abi).cloned();
        let effective_version = android::effective_android_version(&info, selected.as_ref());
        has_update = android::compare_android_version(&effective_version, current) == Ordering::Greater;
        if let Some(apk) = selected {
            if let Ok(mut guard) = LAST_APK.lock() { *guard = Some((effective_version.clone(), apk.clone())); }
            let apk_abi = android::detect_apk_abi(&apk.name).unwrap_or("universal");
            selected_apk_val = json!({
                "name": apk.name, "url": apk.url, "download_url": apk.url,
                "size": apk.size, "size_bytes": apk.size, "sha256": apk.sha256, "abi": apk_abi,
            });
        }
        latest_val = json!({
            "version": effective_version, "tag_version": info.version, "release_date": info.release_date,
            "download_url": info.download_url, "html_url": info.download_url,
            "sha256": info.sha256, "release_notes": info.release_notes, "assets": info.assets,
        });
    }
    Ok(json!({
        "current_version": current, "has_update": has_update, "latest": latest_val,
        "selected_apk": selected_apk_val, "abi": abi, "checked_at": checked_at,
        "checked_at_ms": checked_at_ms, "error": result.error,
    }))
}

fn resolve_download_spec(params: &Value) -> Result<(String, String, String, u64, String), String> {
    let cached = LAST_APK.lock().ok().and_then(|g| g.clone());
    let raw_url = params["url"].as_str().or_else(|| params["download_url"].as_str())
        .map(str::trim).filter(|s| !s.is_empty()).map(ToOwned::to_owned)
        .or_else(|| cached.as_ref().map(|(_, a)| a.url.clone()))
        .ok_or_else(|| "缺少更新包下载地址，请先检查更新".to_owned())?;
    let url = validate_release_url(&raw_url)?;
    let raw_sha = params["sha256"].as_str().map(str::trim).filter(|s| !s.is_empty())
        .map(ToOwned::to_owned).or_else(|| cached.as_ref().and_then(|(_, a)| a.sha256.clone())).unwrap_or_default();
    let expected_sha = validate_sha256(&raw_sha)?;
    let fallback_name = cached.as_ref().map(|(_, a)| a.name.clone())
        .or_else(|| url.rsplit('/').next().map(ToOwned::to_owned))
        .unwrap_or_else(|| "maobu-fetch-update.apk".to_owned());
    let name = sanitize_apk_name(params["name"].as_str().map(str::trim).filter(|s| !s.is_empty()).unwrap_or(&fallback_name))?;
    let size = params["size"].as_u64().or_else(|| params["size_bytes"].as_u64())
        .or_else(|| cached.as_ref().map(|(_, a)| a.size)).unwrap_or(0);
    let version = params["version"].as_str().map(str::trim).filter(|s| !s.is_empty())
        .map(ToOwned::to_owned).or_else(|| cached.as_ref().map(|(v, _)| v.clone())).unwrap_or_default();
    Ok((url, expected_sha, name, size, version))
}

fn emit_progress(downloaded: u64, total: u64, stage: &str) {
    let percent = if total > 0 { ((downloaded.saturating_mul(100)) / total).min(100) } else { 0 };
    let _ = crate::mobile_bridge::publish(
        "update-progress",
        json!({ "kind": "app", "downloaded": downloaded, "total": total, "percent": percent, "stage": stage }),
    );
}

async fn download_update(params: &Value) -> Result<Value, String> {
    let (url, expected_sha, name, hint_size, version) = resolve_download_spec(params)?;
    let (_, downloads_dir) = DIRS.get().ok_or("下载引擎尚未初始化")?;
    let updates_dir: PathBuf = downloads_dir.join("updates");
    tokio::fs::create_dir_all(&updates_dir).await.map_err(|_| "无法创建更新缓存目录，请检查手机存储空间")?;
    let final_path = updates_dir.join(&name);
    let part_path = updates_dir.join(format!("{name}.part"));
    let client = build_update_client(reqwest::redirect::Policy::limited(10), Duration::from_secs(600)).await?;
    let response = client.get(&url).send().await.map_err(|_| "无法连接更新下载服务器，请检查网络或代理设置")?;
    if !response.status().is_success() { return Err(format!("更新服务器返回 HTTP {}", response.status().as_u16())); }
    let total = response.headers().get(reqwest::header::CONTENT_LENGTH)
        .and_then(|v| v.to_str().ok()).and_then(|v| v.parse::<u64>().ok()).unwrap_or(hint_size);
    if total > MAX_APK_BYTES { return Err("更新包体积异常过大，已中止下载".into()); }
    let file = tokio::fs::File::create(&part_path).await.map_err(|_| "无法写入更新临时文件，请检查剩余空间")?;
    let mut writer = tokio::io::BufWriter::new(file);
    let (mut hasher, mut stream, mut downloaded, mut last_emit) = (Sha256::new(), response.bytes_stream(), 0u64, Instant::now());
    emit_progress(0, total, "downloading");
    while let Some(chunk) = stream.next().await {
        let bytes = match chunk {
            Ok(b) => b,
            Err(_) => { let _ = tokio::fs::remove_file(&part_path).await; return Err("更新包下载中断，已清理残片，请重试".into()); }
        };
        downloaded = downloaded.saturating_add(bytes.len() as u64);
        if downloaded > MAX_APK_BYTES { let _ = tokio::fs::remove_file(&part_path).await; return Err("更新包体积超出安全上限，已中止下载".into()); }
        if writer.write_all(&bytes).await.is_err() { let _ = tokio::fs::remove_file(&part_path).await; return Err("写入更新文件失败，请检查手机剩余空间".into()); }
        hasher.update(&bytes);
        if last_emit.elapsed() >= Duration::from_millis(150) {
            last_emit = Instant::now();
            emit_progress(downloaded, total.max(downloaded), "downloading");
        }
    }
    if writer.flush().await.is_err() { let _ = tokio::fs::remove_file(&part_path).await; return Err("刷新更新文件失败，请重试".into()); }
    drop(writer);
    emit_progress(downloaded, total.max(downloaded), "verifying");
    let actual_sha = hex::encode(hasher.finalize());
    if !actual_sha.eq_ignore_ascii_case(&expected_sha) {
        let _ = tokio::fs::remove_file(&part_path).await;
        return Err(format!("安装包 SHA-256 校验失败（期望 {expected_sha}，实际 {actual_sha}），已自动删除损坏文件，拒绝安装"));
    }
    if tokio::fs::rename(&part_path, &final_path).await.is_err() {
        let _ = tokio::fs::remove_file(&part_path).await;
        return Err("保存已校验的安装包失败，请重试".into());
    }
    emit_progress(downloaded, downloaded, "ready");
    Ok(json!({ "path": final_path.to_string_lossy(), "name": name, "size": downloaded, "sha256": actual_sha, "version": version }))
}

pub(crate) async fn dispatch_managed(m: &SharedManager, command: &str, id: &str, p: &Value) -> Option<Result<Value, String>> {
    match command {
        "task_update_advanced" => Some(task_update_advanced(m, id, p).await),
        "task_proxy_test" => Some(task_proxy_test(m, id, p).await),
        _ => None,
    }
}

async fn task_update_advanced(m: &SharedManager, id: &str, p: &Value) -> Result<Value, String> {
    if id.trim().is_empty() { return Err("缺少任务 ID".into()); }
    if let Some(value) = p.get("retry_policy") {
        let policy = serde_json::from_value::<Option<RetryPolicy>>(value.clone())
            .map_err(|_| "任务重试策略格式无效")?;
        return task_value(m.update_retry_policy(id, policy).await?);
    }
    let current = m.store.get_task(id).await?.ok_or("任务不存在")?;
    let proxy = task_proxy_update(p, current.proxy_override.as_deref())?;
    if let Some(prio) = p.get("priority").and_then(Value::as_i64) { m.update_task_options(id, Some(prio as i32), None, None).await?; }
    if let Some(retries_val) = p.get("max_retries") {
        if retries_val.is_null() { m.update_retry_policy(id, None).await?; }
        else {
            let count = retries_val.as_u64().ok_or("最大重试次数必须为 0 到 32 的整数")?;
            if count > 32 { return Err("最大重试次数不能超过 32".into()); }
            let current = m.store.get_task(id).await?.ok_or("任务不存在")?;
            let mut policy = current.retry_policy_override.unwrap_or(m.settings().await.default_retry_policy);
            policy.max_retries = count as u32;
            m.update_retry_policy(id, Some(policy)).await?;
        }
    }
    if let Some(policy_val) = p.get("collision_policy").filter(|v| !v.is_null()) {
        let policy: CollisionPolicy = serde_json::from_value(policy_val.clone()).map_err(|_| "重名策略仅支持 rename / overwrite / skip".to_owned())?;
        let mut current = m.store.get_task(id).await?.ok_or("任务不存在")?;
        current.collision_policy = policy;
        m.store.upsert_task(&current).await?;
        m.emit_task("updated", &current);
    }
    if let Some((url, auth)) = proxy {
        m.update_proxy(id, url, auth).await?;
    }
    if p.get("move_to_top").and_then(Value::as_bool) == Some(true) {
        let mut ids = vec![id.to_owned()];
        for task in m.list().await? { if task.id != id { ids.push(task.id); } }
        m.reorder(&ids).await?;
    }
    task_value(m.store.get_task(id).await?.ok_or("任务不存在")?)
}

type TaskProxyUpdate = (Option<String>, Option<ProxyAuth>);

async fn task_proxy_test(m: &SharedManager, id: &str, params: &Value) -> Result<Value, String> {
    let current = m.store.get_task(id).await?.ok_or("任务不存在")?;
    let (url, auth) = task_proxy_test_config(params, &current)?;
    encoded(crate::proxy::test_proxy(&url, auth.as_ref()).await)
}

fn task_proxy_test_config(params: &Value, current: &DownloadTask) -> Result<(String, Option<ProxyAuth>), String> {
    if params["proxy_override"].as_str().is_none_or(|url| url.trim().is_empty()) {
        return Err("请先输入任务代理地址".into());
    }
    let (url, auth) = task_proxy_update(params, current.proxy_override.as_deref())?
        .unwrap_or_else(|| (current.proxy_override.clone(), current.proxy_auth.clone()));
    Ok((url.ok_or("请先输入任务代理地址")?, auth))
}

fn task_proxy_update(params: &Value, current_url: Option<&str>) -> Result<Option<TaskProxyUpdate>, String> {
    let auth_value = params.get("proxy_auth");
    let Some(url_value) = params.get("proxy_override") else {
        return if auth_value.is_some() { Err("请为任务代理凭据指定代理地址".into()) } else { Ok(None) };
    };
    let url = if url_value.is_null() {
        None
    } else {
        let raw = url_value.as_str().ok_or("代理覆盖参数格式无效")?.trim();
        if raw.is_empty() { Some(String::new()) }
        else {
            let normalized = crate::proxy::normalize_proxy_scheme(raw);
            crate::proxy::validate_proxy_url(&normalized)?;
            let parsed = url::Url::parse(&normalized).map_err(|_| "代理地址格式无效")?;
            if !parsed.username().is_empty() || parsed.password().is_some() {
                return Err("请在代理认证字段填写凭据，代理地址不能包含账号密码".into());
            }
            Some(normalized)
        }
    };
    if auth_value.is_none() && url.as_deref() == current_url {
        return Ok(None);
    }
    let mut auth = auth_value.filter(|value| !value.is_null()).map(|value| {
        serde_json::from_value::<ProxyAuth>(value.clone()).map_err(|_| "任务代理认证格式无效")
    }).transpose()?;
    if let Some(auth) = &mut auth {
        auth.username = auth.username.trim().to_owned();
        if !url.as_deref().is_some_and(|url| !url.is_empty()) || auth.username.is_empty() {
            return Err("使用任务代理认证时，请填写代理地址和用户名".into());
        }
    }
    Ok(Some((url, auth)))
}

#[cfg(test)]
mod task_proxy_tests {
    use super::*;

    #[test]
    fn unrelated_changes_keep_existing_proxy_auth_and_new_endpoints_drop_it() {
        let original = Some("https://proxy.example:8443");
        assert!(task_proxy_update(&json!({"priority": 1}), original).unwrap().is_none());
        assert!(task_proxy_update(&json!({"proxy_override": original}), original).unwrap().is_none());
        let (url, auth) = task_proxy_update(&json!({"proxy_override": "https://other.example:8443"}), original)
            .unwrap().unwrap();
        assert_eq!(url.as_deref(), Some("https://other.example:8443"));
        assert!(auth.is_none());
        let (url, auth) = task_proxy_update(&json!({"proxy_override": original, "proxy_auth": null}), original)
            .unwrap().unwrap();
        assert_eq!(url.as_deref(), original);
        assert!(auth.is_none());
    }

    #[test]
    fn explicit_proxy_auth_requires_a_custom_endpoint_and_separate_credentials() {
        let params = json!({"proxy_override": "https://proxy.example:8443",
            "proxy_auth":{"username":" example ", "password":"fixture"}});
        let (_, auth) = task_proxy_update(&params, None).unwrap().unwrap();
        let auth = auth.unwrap();
        assert_eq!(auth.username, "example");
        assert_eq!(auth.password, "fixture");
        assert!(task_proxy_update(&json!({"proxy_override":"https://user:fixture@proxy.example:8443"}), None).is_err());
        assert!(task_proxy_update(&json!({"proxy_override":"", "proxy_auth":params["proxy_auth"]}), None).is_err());
    }
}
