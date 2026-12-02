use serde_json::{json, Value};
use std::{
    path::PathBuf,
    sync::{Arc, OnceLock},
};
pub use tokio::task as async_runtime;
pub(crate) static DIRS: OnceLock<(PathBuf, PathBuf)> = OnceLock::new();
pub(crate) static ENGINE: tokio::sync::OnceCell<crate::manager::SharedManager> =
    tokio::sync::OnceCell::const_new();

#[derive(Clone, Default)]
pub struct AppHandle;
pub trait Emitter {
    fn emit<T: serde::Serialize>(&self, name: &str, payload: T) -> Result<(), String>;
    fn emit_to<T: serde::Serialize>(
        &self,
        _window: &str,
        name: &str,
        payload: T,
    ) -> Result<(), String> {
        self.emit(name, payload)
    }
}
impl Emitter for AppHandle {
    fn emit<T: serde::Serialize>(&self, name: &str, payload: T) -> Result<(), String> {
        crate::mobile_bridge::publish(name, payload)
    }
}
impl AppHandle {
    pub fn exit(&self, _code: i32) {
        let _ = self.emit("exit-requested", ());
    }
}
pub struct StateRef<'a, T>(&'a T);
impl<'a, T> StateRef<'a, T> {
    pub fn inner(&self) -> &T {
        self.0
    }
}
pub trait Manager {
    fn try_state<T: 'static>(&self) -> Option<StateRef<'_, T>>;
}
impl Manager for AppHandle {
    fn try_state<T: 'static>(&self) -> Option<StateRef<'_, T>> {
        let state: &dyn std::any::Any = ENGINE.get()?;
        state.downcast_ref::<T>().map(StateRef)
    }
}
pub(crate) mod system_dirs {
    pub fn migrate_download_dir_if_needed(current: &str) -> Option<String> {
        let expected = system_download_dir().to_string_lossy().into_owned();
        (current != expected && !expected.is_empty()).then_some(expected)
    }
    pub fn system_download_dir() -> std::path::PathBuf {
        super::DIRS.get().map(|d| d.1.clone()).unwrap_or_default()
    }
}
pub(crate) mod portable {
    pub fn resolve_data_dir(_: &super::AppHandle) -> std::path::PathBuf {
        super::DIRS.get().map(|d| d.0.clone()).unwrap_or_default()
    }
}
pub(crate) mod autostart {
    pub fn sync_autostart(enabled: bool) -> Result<(), String> {
        if enabled {
            Err("手机端由系统管理应用启动".into())
        } else {
            Ok(())
        }
    }
}
pub(crate) mod media_tools {
    use super::*;
    use std::ffi::OsStr;
    pub struct ResolvedFfmpeg {
        pub ffmpeg: PathBuf,
        pub ffprobe: PathBuf,
    }
    pub fn resolve_ffmpeg(_: &AppHandle, _: &crate::models::AppSettings) -> Option<ResolvedFfmpeg> {
        None
    }
    pub fn resolve_yt_dlp(_: &AppHandle, _: &crate::models::AppSettings) -> Option<PathBuf> {
        None
    }
    pub fn create_hidden_std_command(program: impl AsRef<OsStr>) -> std::process::Command {
        std::process::Command::new(program)
    }
    pub fn create_hidden_tokio_command(program: impl AsRef<OsStr>) -> tokio::process::Command {
        tokio::process::Command::new(program)
    }
}
pub(crate) mod desktop_completion {
    use super::*;
    pub fn enqueue(
        app: &AppHandle,
        id: String,
        title: String,
        body: String,
        settings: &crate::models::AppSettings,
    ) -> Result<(), String> {
        emit_transfer_notice(app, &id, &title, &body, true, settings.notify_sound_enabled)
    }
}

pub(crate) fn emit_transfer_notice(
    app: &AppHandle,
    id: &str,
    title: &str,
    body: &str,
    completed: bool,
    sound: bool,
) -> Result<(), String> {
    let kind = if completed { "completed" } else { "failed" };
    app.emit("system-notification", json!({"id":id,"kind":kind,"title":title,"body":body,"sound":sound}))
}
pub(crate) mod secure_storage {
    pub fn encrypt_password(plain: &str) -> Result<String, String> {
        crate::mobile_bridge::secret("encryptSecret", plain)
    }
    pub fn decrypt_password(cipher: &str) -> Result<String, String> {
        crate::mobile_bridge::secret("decryptSecret", cipher)
    }
}
pub async fn android_tls(
    host: &str,
    stream: tokio::net::TcpStream,
) -> Result<tokio_rustls::client::TlsStream<tokio::net::TcpStream>, String> {
    use tokio_rustls::rustls::{pki_types::ServerName, ClientConfig, RootCertStore};
    let roots = RootCertStore::from_iter(webpki_roots::TLS_SERVER_ROOTS.iter().cloned());
    let config = ClientConfig::builder()
        .with_root_certificates(roots)
        .with_no_client_auth();
    let domain = ServerName::try_from(host.to_owned()).map_err(|_| "代理域名无效")?;
    tokio_rustls::TlsConnector::from(Arc::new(config))
        .connect(domain, stream)
        .await
        .map_err(|_| "媒体代理证书校验失败".into())
}

use crate::store::Store;
pub(crate) async fn resolve_media_credentials(
    url: &str,
    cookie: Option<String>,
    referer: Option<String>,
    user_agent: Option<String>,
    store: &Arc<Store>,
) -> (Option<String>, Option<String>, Option<String>) {
    let Some(domain) = crate::media_cookies::extract_domain(url) else {
        return (cookie, referer, user_agent);
    };
    let stored = match store.media_credential_get_matching(&domain).await {
        Ok(Some(credential)) => credential,
        _ => return (cookie, referer, user_agent),
    };
    let merged_cookie = cookie.or_else(|| {
        if stored.cookie.is_empty() {
            None
        } else {
            Some(stored.cookie.clone())
        }
    });
    let merged_referer = referer.or(stored.referer);
    let merged_user_agent = user_agent.or(stored.user_agent);
    (merged_cookie, merged_referer, merged_user_agent)
}
pub fn now_iso8601_utc() -> String {
    use std::time::{SystemTime, UNIX_EPOCH};
    let secs = SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map(|d| d.as_secs())
        .unwrap_or(0);
    // 简单格式化：将 Unix 秒拆分为 Y-M-D H:M:S。
    // 不引入 chrono 依赖（AGENTS.md §8：可用标准库或现有依赖完成时不得新增依赖）。
    format_unix_seconds(secs)
}
pub(crate) fn format_unix_seconds(secs: u64) -> String {
    let days = (secs / 86_400) as i64;
    let seconds_of_day = (secs % 86_400) as u64;
    let hour = seconds_of_day / 3_600;
    let minute = (seconds_of_day % 3_600) / 60;
    let second = seconds_of_day % 60;
    // days_from_civil 反推：以 1970-01-01 为 days=0。
    // 算法来自 Howard Hinnant "date" 库的 civil_from_days。
    let z = days + 719_468;
    let era = if z >= 0 { z } else { z - 146_096 } / 146_097;
    let doe = (z - era * 146_097) as u64; // [0, 146097)
    let yoe = (doe - doe / 1_460 + doe / 36_524 - doe / 146_096) / 365; // [0, 399]
    let y = yoe as i64 + era * 400;
    let doy = doe - (365 * yoe + yoe / 4 - yoe / 100); // [0, 365]
    let mp = (5 * doy + 2) / 153; // [0, 11]
    let d = doy - (153 * mp + 2) / 5 + 1; // [1, 31]
    let m = if mp < 10 { mp + 3 } else { mp - 9 }; // [1, 12]
    let year = if m <= 2 { y + 1 } else { y };
    format!(
        "{:04}-{:02}-{:02}T{:02}:{:02}:{:02}Z",
        year, m, d, hour, minute, second
    )
}
