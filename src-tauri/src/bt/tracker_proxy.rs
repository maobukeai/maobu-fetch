//! HTTP Tracker 连接在会话内刷新，不改变已建立的 peer 连接和恢复状态。
use super::BtEngine;
use crate::models::AppSettings;
use librqbit::Session;

pub(super) fn direct(settings: &AppSettings) -> bool {
    settings.proxy_mode.trim().eq_ignore_ascii_case("none")
}

pub(super) fn proxy_url(settings: &AppSettings) -> Result<Option<String>, String> {
    let mode = settings.proxy_mode.trim();
    if !(mode.eq_ignore_ascii_case("manual") || mode.eq_ignore_ascii_case("custom"))
        || settings.proxy_url.trim().is_empty()
    {
        return Ok(None);
    }
    let raw = crate::proxy::normalize_proxy_scheme(&settings.proxy_url);
    let mut url = url::Url::parse(&raw).map_err(|_| "BT Tracker 代理地址无效，请检查网络设置")?;
    if !matches!(url.scheme(), "http" | "https" | "socks5" | "socks5h") || url.host().is_none() {
        return Err("BT Tracker 代理协议或地址无效，请检查网络设置".into());
    }
    if !settings.proxy_username.trim().is_empty() {
        url.set_username(settings.proxy_username.trim())
            .map_err(|_| "无法设置 BT 代理用户名")?;
        url.set_password(Some(&settings.proxy_password))
            .map_err(|_| "无法设置 BT 代理密码")?;
    }
    Ok(Some(url.to_string()))
}

impl BtEngine {
    // 调用方持有 session 锁。先构造新客户端，成功后再更新缓存，让失败可重试。
    pub(super) async fn update_session_settings(
        &self,
        session: Option<&Session>,
        settings: &AppSettings,
    ) -> Result<(), String> {
        let mut saved = self.last_settings.lock().await;
        if let Some(session) = session {
            if saved.as_ref().is_none_or(|old| {
                old.proxy_mode != settings.proxy_mode
                    || old.proxy_url != settings.proxy_url
                    || old.proxy_username != settings.proxy_username
                    || old.proxy_password != settings.proxy_password
            }) {
                session
                    .update_http_proxy(proxy_url(settings)?.as_deref(), direct(settings))
                    .map_err(|_| "无法切换 BT Tracker 代理，请检查网络设置后重试")?;
            }
            self.apply_session_limits(session, settings);
        }
        *saved = Some(settings.clone());
        Ok(())
    }
}
