use crate::{
    manager::{DownloadManager, SharedManager},
    models::{BtNewTaskRequest, CompletionAction, DownloadTask, NewTaskRequest, TaskKind, TaskStatus},
    platform::{DIRS, ENGINE},
};
use serde_json::{json, Value};
use std::{collections::HashMap, path::PathBuf, sync::Arc};

#[path = "api_desktop.rs"]
mod desktop;
#[path = "api_page_links.rs"]
mod page_links;
#[path = "api_download_residue.rs"]
mod download_residue;
#[path = "api_task_source.rs"]
mod task_source;
#[path = "completed_files.rs"]
mod completed_files;
#[cfg(target_os = "android")]
#[path = "bt_preview.rs"]
mod bt_preview;
#[cfg(target_os = "android")]
#[path = "http_preview.rs"]
mod http_preview;
#[path = "lan_drop.rs"]
mod lan_drop;
#[path = "api_update.rs"]
pub(crate) mod update;

pub(crate) fn encoded(value: impl serde::Serialize) -> Result<Value, String> {
    serde_json::to_value(value).map_err(|_| "返回数据编码失败".to_owned())
}
pub(crate) fn required<'a>(params: &'a Value, key: &str) -> Result<&'a str, String> {
    params[key].as_str().filter(|v| !v.trim().is_empty()).ok_or_else(|| format!("缺少参数 {key}"))
}
pub fn strip_private(task: &mut Value) {
    if let Some(record) = task.as_object_mut() {
        if record.remove("proxy_auth").is_some_and(|auth| {
            auth["username"].as_str().is_some_and(|value| !value.trim().is_empty())
        }) {
            record.insert("proxy_has_auth".into(), Value::Bool(true));
        }
        let has_temporary_headers = record.remove("headers").is_some_and(|headers| {
            headers.as_object().is_some_and(|headers| {
                headers.keys().any(|name| crate::manager::is_temporary_request_header(name.trim()))
            })
        });
        if has_temporary_headers {
            record.insert("has_temporary_headers".into(), Value::Bool(true));
        }
        for key in ["body", "cloud_refresh"] {
            record.remove(key);
        }
        if let Some(raw) = record.get("proxy_override").and_then(Value::as_str) {
            if let Ok(mut url) = url::Url::parse(raw) {
                if !url.username().is_empty() || url.password().is_some() {
                    let _ = url.set_username("");
                    let _ = url.set_password(None);
                    record.insert("proxy_override".into(), Value::String(url.into()));
                }
            }
        }
        for key in ["url", "final_url"] {
            if let Some(raw) = record.get(key).and_then(Value::as_str) {
                if let Ok(mut url) = url::Url::parse(raw) {
                    if matches!(url.scheme(), "http" | "https") {
                        url.set_query(None);
                        url.set_fragment(None);
                        let _ = url.set_username("");
                        let _ = url.set_password(None);
                        record.insert(key.to_string(), Value::String(url.into()));
                    }
                }
            }
        }
        let completed = record.get("status").and_then(Value::as_str) == Some("completed");
        if let Some(meta) = record.get_mut("bt_meta").and_then(Value::as_object_mut) {
            meta.remove("torrent_data_base64");
            let owned = meta.remove("owned_files");
            if let Some(owned) = owned.filter(|_| completed) {
                let selected = completed_files::visible_bt_members(&owned, meta.get("selected_files"));
                if !selected.is_empty() {
                    record.insert("completed_bt_files".into(), Value::Array(selected));
                }
            }
        }
        if let Some(media) = record.get_mut("media").and_then(Value::as_object_mut) {
            media.remove("url");
            media.remove("thumbnail");
        }
    }
}
pub fn strip_settings(settings: &mut Value) {
    if let Some(record) = settings.as_object_mut() {
        let has_pw = record
            .get("proxy_password")
            .and_then(Value::as_str)
            .is_some_and(|s| !s.trim().is_empty());
        record.remove("proxy_password");
        record.insert("proxy_has_password".into(), Value::Bool(has_pw));
    }
}
fn validate_open_file_action(value: &Value) -> Result<(), String> {
    if matches!(value.as_str(), Some("builtin" | "system")) {
        Ok(())
    } else {
        Err("打开方式请选择内置播放器与看图器或系统默认应用".into())
    }
}
fn validate_language(value: &Value) -> Result<(), String> {
    if matches!(value.as_str(), Some("zh-CN" | "en")) {
        Ok(())
    } else {
        Err("界面语言请选择简体中文或英语".into())
    }
}
pub(crate) fn task_value(task: DownloadTask) -> Result<Value, String> {
    let mut value = encoded(task)?;
    strip_private(&mut value);
    Ok(value)
}
async fn init(params: &Value) -> Result<(), String> {
    let data = PathBuf::from(required(params, "dataDir")?);
    let downloads = PathBuf::from(required(params, "downloadDir")?);
    if !data.is_absolute() || !downloads.is_absolute() {
        return Err("应用存储位置无效".into());
    }
    tokio::fs::create_dir_all(&downloads)
        .await
        .map_err(|_| "下载目录不可用，请检查存储空间")?;
    let dirs = DIRS.get_or_init(|| (data.clone(), downloads.clone()));
    if dirs != &(data.clone(), downloads.clone()) { return Err("应用存储位置已变更，请重新启动".into()); }
    ENGINE.get_or_try_init(|| async move {
        crate::diagnostics::init(&data);
        #[cfg(target_os = "android")]
        crate::tracker_tls::init_android_tracing();
        use tokio_rustls::rustls::crypto::{ring, CryptoProvider};
        if CryptoProvider::get_default().is_none() {
            ring::default_provider().install_default()
                .or_else(|_| CryptoProvider::get_default().map(|_| ()).ok_or("TLS 初始化失败"))?;
        }
        let store = Arc::new(tokio::task::spawn_blocking(move || crate::store::Store::open(data))
            .await.map_err(|_| "下载数据库初始化中断")??);
        let mut settings = store.get_settings().await?;
        settings.download_dir = downloads.to_string_lossy().into_owned();
        settings.auto_start = false;
        store.save_settings(&settings).await?;
        let manager = DownloadManager::new(store, crate::AppHandle).await?;
        crate::diagnostics::record(crate::diagnostics::Event::EngineReady);
        Ok::<_, String>(manager)
    }).await?;
    Ok(())
}

pub async fn dispatch(command: &str, p: Value) -> Result<Value, String> {
    let result = dispatch_inner(command, p).await;
    if let Some(event) = crate::diagnostics::Event::command_failure(command).filter(|_| result.is_err()) {
        crate::diagnostics::record(event);
    }
    result
}

async fn dispatch_inner(command: &str, mut p: Value) -> Result<Value, String> {
    if command == "init" {
        init(&p).await?;
        return Ok(Value::Null);
    }
    if command.starts_with("lan_drop_") { return lan_drop::dispatch(command, &p).await; }
    if matches!(command, "app_check_update" | "app_update_download") {
        return update::dispatch(command, &p).await;
    }
    if command == "flv_remux_to_mp4" {
        return update::remux_flv_command(&p).await;
    }
    if command == "diagnostics_export_recent" {
        return encoded(crate::diagnostics::export_recent().await?);
    }
    let m = ENGINE.get().ok_or("下载引擎尚未初始化")?;
    #[cfg(target_os = "android")]
    if command.starts_with("bt_preview_") { return bt_preview::dispatch(m, command, &p).await; }
    #[cfg(target_os = "android")]
    if command.starts_with("http_preview_") { return http_preview::dispatch(m, command, &p).await; }
    let id = p["id"].as_str().unwrap_or_default();
    match command {
        "startup_recovery" => crate::mobile_bridge::startup_recovery(),
        "startup_recovery_dismiss" => crate::mobile_bridge::dismiss_startup_recovery(),
        "events" => crate::mobile_bridge::events(p["timeoutMs"].as_u64().unwrap_or(15000)).await,
        "tasks_list" => Ok(Value::Array(
            m.list().await?.into_iter().map(task_value).collect::<Result<_, _>>()?,
        )),
        "task_add" => add(m, &mut p).await,
        "page_filter_links" => page_links::filter(&p),
        "download_residue_inspect" => download_residue::inspect(m).await,
        "download_residue_clear" => download_residue::clear(m, required(&p, "review")?).await,
        "task_action" => {
            let action = match required(&p, "action")? { "finish" => "finish-recording", other => other };
            if !["pause", "resume", "retry", "cancel", "redownload", "clear-shards", "finish-recording"].contains(&action) {
                return Err("不支持该下载操作".into());
            }
            m.action(id, action).await?;
            Ok(Value::Null)
        }
        #[cfg(target_os = "android")]
        "task_start_scheduled_now" => {
            m.action(required(&p, "id")?, "start-scheduled-now").await?;
            Ok(Value::Null)
        }
        "task_set_limit" => {
            let limit = p["bytesPerSecond"].as_u64().ok_or("任务限速必须为非负整数")?;
            task_value(m.update_task_options(id, None, Some(limit), None).await?)
        }
        "task_set_connections" => set_connections(m, id, p["connections"].as_u64().ok_or("连接数必须是 1/2/4/8/16/32")?).await,
        "task_refresh_url" => refresh_task_url(m, id, &p).await,
        "task_source_url" => Ok(json!(task_source::resolve(m, required(&p, "id")?).await?.as_str())),
        "task_wait_reason" => encoded(m.explain_wait_reason(required(&p, "id")?).await?),
        "task_completion_action_check" => check_completion_action(m, required(&p, "id")?).await,
        "network_metered_pause" => {
            let s = m.settings().await;
            if !s.metered_auto_pause || s.user_resumed_after_metered { return Ok(json!({"paused_count": 0})); }
            Ok(json!({"paused_count": m.pause_tasks_for_metered_network().await?}))
        }
        "network_unmetered" => { m.clear_user_resumed_after_metered().await?; Ok(Value::Null) }
        "task_remove" => { m.remove(id, p["deleteFiles"].as_bool().unwrap_or(false)).await?; Ok(Value::Null) }
        "task_archive" => {
            m.archive(required(&p, "id")?, p["deleteFiles"].as_bool().unwrap_or(false)).await?;
            Ok(Value::Null)
        }
        "task_history_output_available" => {
            let Some(task) = m.store.get_task(required(&p, "id")?).await? else {
                return Ok(json!(false));
            };
            let available = task.task_kind == TaskKind::Http
                && m.store.retained_archive_output(&task).await? == Some(true)
                && crate::task_file_actions::content_path(&task, None).await.is_ok();
            Ok(json!(available))
        }
        "task_file_path" => {
            encoded(completed_files::path(m, id, p["relative"].as_str()).await?)
        }
        "task_subtitle_paths" => {
            encoded(completed_files::subtitle_paths(m, id, p["relative"].as_str()).await?)
        }
        "settings_get" => {
            let s = m.settings().await;
            let mut value = encoded(&s)?;
            if let Some(obj) = value.as_object_mut() {
                obj.insert("default_retry_max".into(), json!(s.default_retry_policy.max_retries));
                obj.insert("default_retry_base_ms".into(), json!(s.default_retry_policy.initial_backoff_ms));
                obj.insert("default_retry_max_ms".into(), json!(s.default_retry_policy.max_backoff_ms));
                obj.insert("completion_sound_enabled".into(), json!(s.notify_sound_enabled));
            }
            strip_settings(&mut value);
            Ok(value)
        }
        "settings_save" => save_settings(m, &p).await,
        "xiaohongshu_inspect" => crate::mobile_xiaohongshu::inspect(m, &p).await,
        "rednote_image_prepare" => crate::mobile_xiaohongshu::rednote_picture::prepare(m, required(&p,"url")?).await,
        "kuaishou_atlas_verify" => {
            let client = crate::manager::build_client_with_redirect_policy(
                &m.settings().await, reqwest::redirect::Policy::none(),
            )?;
            Ok(crate::media_platforms::kuaishou_public::atlas::verify(
                &client, required(&p,"url")?, p["capture"].clone(),
            ).await?.unwrap_or(Value::Null))
        }
        "xigua_player_verify" => {
            let client=crate::manager::build_client_with_redirect_policy(&m.settings().await,reqwest::redirect::Policy::none())?;
            Ok(crate::media_platforms::xigua_public::verify(&client,required(&p,"url")?,&p["item"]).await?.unwrap_or(Value::Null))
        }
        "telegram_inspect" => {
            let client = crate::manager::build_client_with_redirect_policy(&m.settings().await, reqwest::redirect::Policy::none())?;
            match crate::media_platforms::telegram::inspect(&client, required(&p, "url")?).await {
                Ok(result) => Ok(result.unwrap_or(Value::Null)),
                Err(reason) if reason.starts_with("MEDIA_ACCESS_REQUIRED:") => {
                    let message = reason.trim_start_matches("MEDIA_ACCESS_REQUIRED:").trim();
                    Ok(json!({"requiresAccess":true,"message":message}))
                }
                Err(reason) => Err(reason),
            }
        }
        "telegram_scan" => {
            let client = crate::manager::build_client_with_redirect_policy(
                &m.settings().await, reqwest::redirect::Policy::none(),
            )?;
            crate::media_platforms::telegram::scan(&client, &p).await
        }
        "telegram_import_file" => task_value(m.import_telegram_file(
            required(&p,"staged_name")?, required(&p,"filename")?, required(&p,"message_url")?,
            p["size"].as_u64().ok_or("Telegram 暂存附件大小无效")?,
        ).await?),
        "telegram_import_shared_file" => task_value(m.import_shared_telegram_file(
            required(&p,"staged_name")?, required(&p,"filename")?,
            p["size"].as_u64().ok_or("Telegram 暂存附件大小无效")?,
        ).await?),
        "tg_mtproto_status" => serde_json::to_value(crate::telegram_mtproto::status(m).await?).map_err(|_| "序列化状态失败".into()),
        "tg_mtproto_configure" => {
            let api_id = p["api_id"].as_i64().and_then(|v| i32::try_from(v).ok()).ok_or("API ID 必须为正整数")?;
            let api_hash = required(&p, "api_hash")?;
            serde_json::to_value(crate::telegram_mtproto::configure(m, api_id, api_hash).await?).map_err(|_| "序列化状态失败".into())
        }
        "tg_mtproto_qr_start" | "tg_mtproto_qr_poll" => {
            serde_json::to_value(crate::telegram_mtproto::qr_start_or_poll(m).await?).map_err(|_| "序列化登录状态失败".into())
        }
        "tg_mtproto_send_code" => {
            crate::telegram_mtproto::send_code(m, required(&p, "phone")?).await?;
            Ok(Value::Bool(true))
        }
        "tg_mtproto_sign_in" => {
            serde_json::to_value(crate::telegram_mtproto::sign_in(m, required(&p, "code")?).await?).map_err(|_| "序列化登录结果失败".into())
        }
        "tg_mtproto_password" => {
            serde_json::to_value(crate::telegram_mtproto::submit_password(m, required(&p, "password")?).await?).map_err(|_| "序列化验证结果失败".into())
        }
        "tg_mtproto_logout" => {
            crate::telegram_mtproto::logout(m, p["clear_config"].as_bool().unwrap_or(false)).await?;
            Ok(Value::Bool(true))
        }
        "tg_mtproto_inspect" => {
            serde_json::to_value(crate::telegram_mtproto::inspect_url(m, required(&p, "url")?).await?).map_err(|_| "序列化消息附件失败".into())
        }
        "tg_mtproto_dialogs" => {
            serde_json::to_value(crate::telegram_mtproto::list_dialogs(m).await?).map_err(|_| "序列化群组列表失败".into())
        }
        "tg_mtproto_scan_chat" => {
            let req: crate::telegram_mtproto::batch::MtprotoChatScanRequest =
                serde_json::from_value(p.clone()).map_err(|_| "群组扫描参数无效".to_owned())?;
            serde_json::to_value(crate::telegram_mtproto::scan_chat(m, req).await?)
                .map_err(|_| "序列化群组扫描结果失败".into())
        }
        "tg_mtproto_download" => {
            let key = required(&p, "key")?;
            let ids: Vec<usize> = p["ids"]
                .as_array()
                .ok_or("请选择要下载的 Telegram 附件")?
                .iter()
                .filter_map(|v| v.as_u64().map(|n| n as usize))
                .collect();
            let filename = p["filename"].as_str().map(str::to_owned);
            let connections = p["connections"].as_u64().map(|n| n as usize);
            let limit = p["per_task_speed_limit"].as_u64();
            let tasks = crate::telegram_mtproto::download_selected(m, key, &ids, filename, connections, limit).await?;
            serde_json::to_value(tasks).map_err(|_| "序列化下载任务失败".into())
        }
        cmd @ ("tiktok_inspect" | "weibo_inspect" | "kuaishou_inspect") => {
            let client=crate::manager::build_client_with_redirect_policy(&m.settings().await,reqwest::redirect::Policy::none())?;
            let page=required(&p,"url")?;
            let result = match cmd {
                "tiktok_inspect" => crate::media_platforms::tiktok::inspect(&client, page).await,
                "weibo_inspect" => crate::media_platforms::weibo_public::inspect(&client, page).await,
                _ => crate::media_platforms::kuaishou_public::inspect(&client, page, p["site_cookie"].as_str()).await,
            };
            match result {
                Ok(result)=>Ok(result.unwrap_or(Value::Null)),
                Err(reason) if reason.starts_with("MEDIA_ACCESS_REQUIRED:")=>Ok(json!({"requiresAccess":true})),
                Err(reason)=>Err(reason),
            }
        }
        "shutdown" => { m.shutdown_bt().await?; Ok(Value::Null) }
        cmd if cmd == "bt_update_trackers" => desktop::dispatch(m, cmd, id, &p).await.unwrap_or_else(|| Err("此版本不支持该下载命令".into())),
        cmd if cmd.starts_with("bt_") => bt_command(m, cmd, p).await,
        cmd if cmd.ends_with("_inspect_share") || cmd.ends_with("_resolve_file") => crate::cloud::invoke(m, cmd, &p).await,
        other => desktop::dispatch(m, other, id, &p).await.unwrap_or_else(|| Err("此版本不支持该下载命令".into())),
    }
}

async fn save_settings(m: &SharedManager, p: &Value) -> Result<Value, String> {
    let params = p.get("settings").unwrap_or(p).as_object().ok_or("设置格式不正确")?;
    let mut current = m.settings().await;
    let mut value = encoded(&current)?;
    let dest = value.as_object_mut().ok_or("设置格式不正确")?;
    for (key, val) in params {
        match key.as_str() {
            "download_dir" | "auto_start" | "yt_dlp_path" | "ffmpeg_path" | "ffprobe_path" | "proxy_has_password" => continue,
            "proxy_clear_password" if val.as_bool() == Some(true) => {
                dest.insert("proxy_password".into(), Value::String(String::new()));
                continue;
            }
            "proxy_clear_password" => continue,
            "proxy_password" => {
                if let Some(pw) = val.as_str().filter(|s| !s.is_empty()) {
                    dest.insert("proxy_password".into(), Value::String(pw.to_owned()));
                }
                continue;
            }
            "default_retry_max" => {
                let n = val.as_u64().filter(|n| *n <= 32).ok_or("最大重试次数须为 0 到 32")? as u32;
                current.default_retry_policy.max_retries = n;
                dest.insert("max_retries".into(), json!(n));
                dest.insert("default_retry_policy".into(), encoded(&current.default_retry_policy)?);
                continue;
            }
            "default_retry_base_ms" => {
                let ms = val.as_u64().filter(|n| (100..=3_600_000).contains(n)).ok_or("基础重试延迟无效")?;
                current.default_retry_policy.initial_backoff_ms = ms;
                dest.insert("default_retry_policy".into(), encoded(&current.default_retry_policy)?);
                continue;
            }
            "default_retry_max_ms" => {
                let ms = val.as_u64().filter(|n| (100..=3_600_000).contains(n)).ok_or("最大重试延迟无效")?;
                current.default_retry_policy.max_backoff_ms = ms;
                dest.insert("default_retry_policy".into(), encoded(&current.default_retry_policy)?);
                continue;
            }
            "completion_sound_enabled" => {
                if let Some(b) = val.as_bool() { dest.insert("notify_sound_enabled".into(), Value::Bool(b)); }
                continue;
            }
            "open_file_action" => validate_open_file_action(val)?,
            "language" => validate_language(val)?,
            _ => {}
        }
        if !dest.contains_key(key) { return Err(format!("未知设置 {key}")); }
        dest.insert(key.clone(), val.clone());
    }
    let next = serde_json::from_value(value).map_err(|_| "设置数值或类型不正确")?;
    m.save_settings(next).await?;
    Ok(Value::Null)
}

fn alias(p: &mut Value, source: &str, target: &str) {
    if let Some(value) = p.get(source).cloned() {
        p[target] = value;
    }
}

async fn check_completion_action(m: &SharedManager, id: &str) -> Result<Value, String> {
    let task = m.store.get_task(id).await?.ok_or("任务不存在")?;
    if task.task_kind != crate::models::TaskKind::Http || task.source == "telegram-authorized"
        || task.completed_at.is_some()
        || matches!(task.status, TaskStatus::Completed | TaskStatus::Cancelled | TaskStatus::Verifying)
    {
        return Err("该任务已完成、已归档、正在校验或不支持更改完成动作".into());
    }
    Ok(Value::Null)
}

async fn refresh_task_url(m: &SharedManager, id: &str, params: &Value) -> Result<Value, String> {
    let url = required(params, "url")?;
    let updates = params.get("header_updates").filter(|value| !value.is_null())
        .map(|value| serde_json::from_value::<HashMap<String, String>>(value.clone()))
        .transpose().map_err(|_| "刷新链接的请求头格式无效")?;
    let task = m.refresh_url_with_header_updates(id, url, None, updates).await?;
    task_value(task)
}

async fn set_connections(m: &SharedManager, id: &str, count: u64) -> Result<Value, String> {
    if !matches!(count, 1 | 2 | 4 | 8 | 16 | 32) {
        return Err("连接数只能为 1、2、4、8、16 或 32".into());
    }
    let mut task = m.store.get_task(id).await?.ok_or("任务不存在")?;
    if task.task_kind == crate::models::TaskKind::Bt {
        return Err("BT 任务不使用 HTTP 连接数设置".into());
    }
    if task.status == TaskStatus::Completed {
        return Err("任务已完成，无需调整连接数".into());
    }
    if matches!(
        task.status,
        TaskStatus::Queued | TaskStatus::Downloading | TaskStatus::Verifying | TaskStatus::WaitingNetwork
    ) {
        return Err("请先暂停任务，再调整连接数".into());
    }
    task.connection_count = count as u8;
    m.store.upsert_task(&task).await?;
    m.emit_task("updated", &task);
    task_value(task)
}

async fn add(m: &SharedManager, p: &mut Value) -> Result<Value, String> {
    alias(p, "filename", "file_name");
    alias(p, "connections", "connection_count");
    let kind = p["kind"].as_str().unwrap_or("http");
    let ordinary_http = kind == "http";
    #[cfg(target_os="android")]
    if kind == "tracks" {
        let sealed = crate::track_pair::seal(&p["tracks"])?;
        p["media"] = json!({"extractor":"native-track-pair","url":sealed,"subtitles":[]});
    }
    if matches!(p["kind"].as_str(), Some("hls" | "dash" | "live-flv")) {
        let kind = p["kind"].as_str().unwrap_or("hls");
        let extractor = if kind == "live-flv" {
            "native-live-flv"
        } else if kind == "dash" {
            "native-dash"
        } else {
            crate::models::NATIVE_HLS_EXTRACTOR
        };
        let is_live = kind == "live-flv"
            || p["is_live"].as_bool().unwrap_or(false)
            || p["live"].as_bool().unwrap_or(false);
        p["media"] = json!({"extractor":extractor,"url":required(p,"url")?,"is_live":is_live,"subtitles":[]});
    }
    let mut request: NewTaskRequest =
        serde_json::from_value(p.clone()).map_err(|_| "下载任务格式无效")?;
    if !ordinary_http
        || request.media.is_some()
        || !matches!(
            request.source.as_deref(),
            Some(crate::manager::PAN123_ATTACHMENT_SOURCE | "lanzou" | "quark" | "telegram")
        )
    {
        request.source = Some("mobile".into());
    }
    let settings = m.settings().await;
    request.destination = Some(settings.download_dir);
    if p.get("collision_policy").is_none() {
        request.collision_policy = settings.default_collision_policy;
    }
    request.completion_action = CompletionAction::None;
    request.user_edited_file_name = request
        .file_name
        .as_ref()
        .is_some_and(|v| !v.trim().is_empty());
    if p["media_naming"].is_object() {
        desktop::platform_naming::fill_request_name(m, &mut request, &p["media_naming"]).await?;
    }
    task_value(m.add(request).await?)
}

async fn bt_command(m: &SharedManager, cmd: &str, mut p: Value) -> Result<Value, String> {
    use base64::Engine;
    let id = p["id"].as_str().unwrap_or_default();
    match cmd {
        "bt_task_add" => {
            alias(&mut p, "selectedFiles", "selected_files");
            alias(&mut p, "torrentBase64", "source_data_base64");
            alias(&mut p, "sourceDataBase64", "source_data_base64");
            let mut request: BtNewTaskRequest =
                serde_json::from_value(p).map_err(|_| "BT 任务参数无效")?;
            request.destination = Some(m.settings().await.download_dir);
            request.source_tag = Some("mobile".into());
            task_value(m.add_bt(request).await?)
        }
        "bt_task_files" | "bt_select_files" => {
            let task = m.store.get_task(id).await?.ok_or("任务不存在")?;
            let files = m.bt.files_for_task(&task).await?;
            if cmd == "bt_task_files" {
                return encoded(files);
            }
            let indices = serde_json::from_value::<Vec<u32>>(p["indices"].clone())
                .map_err(|_| "文件选择无效")?;
            m.bt.select_files_for(&task, &indices).await?;
            let task = m.store.update_bt_selection(id, indices).await?;
            m.emit_task("updated", &task);
            Ok(Value::Null)
        }
        "bt_request_seeding" => {
            let enabled = p["requested"].as_bool().ok_or("缺少做种设置")?;
            if enabled && !m.settings().await.bt_seed_enabled {
                return Err("请先在设置中允许做种".into());
            }
            crate::bt::request_seeding(m, id, enabled).await?;
            Ok(Value::Null)
        }
        "bt_inspect_torrent" => {
            if let Some(b64) = p["torrentBase64"].as_str() {
                let bytes = base64::engine::general_purpose::STANDARD
                    .decode(b64)
                    .map_err(|_| "种子文件编码无效")?;
                return encoded(crate::bt::inspect_torrent_bytes(&bytes)?);
            }
            let source = required(&p, "source")?;
            if source.trim().to_ascii_lowercase().starts_with("magnet:") {
                return encoded(m.bt.inspect_magnet(source, 12).await?);
            }
            let path = PathBuf::from(source);
            let bytes = tokio::fs::read(path)
                .await
                .map_err(|_| "无法读取种子文件")?;
            encoded(crate::bt::inspect_torrent_bytes(&bytes)?)
        }
        _ => Err("不支持的 BT 操作".into()),
    }
}
