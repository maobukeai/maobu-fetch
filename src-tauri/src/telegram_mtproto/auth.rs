//! Interactive MTProto authentication: QR login (`tg://login?token=...`), phone/code, 2FA SRP, and logout.
use super::session_store::{self, EncryptedSession, MtprotoApiConfig};
use base64::{engine::general_purpose::URL_SAFE_NO_PAD, Engine};
use grammers_client::{
    client::{LoginToken, PasswordToken},
    Client, SignInError,
};
use grammers_mtsender::InvocationError;
use grammers_session::Session;
use grammers_tl_types as tl;
use serde::Serialize;
use std::path::Path;

#[derive(Clone, Serialize)]
pub(crate) struct MtprotoStatus {
    pub configured: bool,
    pub config_source: &'static str,
    pub authorized: bool,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub user_display: Option<String>,
    pub needs_password: bool,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub password_hint: Option<String>,
}

#[derive(Clone, Serialize)]
pub(crate) struct QrLoginState {
    pub state: &'static str,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub qr_url: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub expires: Option<i32>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub user_display: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub password_hint: Option<String>,
}

pub(crate) struct PendingAuth {
    pub phone_token: Option<LoginToken>,
    pub password_token: Option<PasswordToken>,
}

impl Default for PendingAuth {
    fn default() -> Self {
        Self {
            phone_token: None,
            password_token: None,
        }
    }
}

pub(crate) async fn export_qr_token(
    client: &Client,
    session: &EncryptedSession,
    cfg: &MtprotoApiConfig,
    pending: &mut PendingAuth,
) -> Result<QrLoginState, String> {
    let req = tl::functions::auth::ExportLoginToken {
        api_id: cfg.api_id,
        api_hash: cfg.api_hash.clone(),
        except_ids: Vec::new(),
    };
    let response = match client.invoke(&req).await {
        Ok(res) => res,
        Err(InvocationError::Rpc(err)) if err.name == "SESSION_PASSWORD_NEEDED" => {
            return enter_2fa(client, pending).await;
        }
        Err(err) => return Err(super::redact_invocation_error(err)),
    };
    match response {
        tl::enums::auth::LoginToken::Token(tok) => {
            let encoded = URL_SAFE_NO_PAD.encode(&tok.token);
            Ok(QrLoginState {
                state: "pending",
                qr_url: Some(format!("tg://login?token={encoded}")),
                expires: Some(tok.expires),
                user_display: None,
                password_hint: None,
            })
        }
        tl::enums::auth::LoginToken::MigrateTo(migrate) => {
            session
                .set_home_dc_id(migrate.dc_id)
                .await
                .map_err(|_| "切换 Telegram 登录数据中心失败".to_owned())?;
            let imported = match client
                .invoke_in_dc(
                    migrate.dc_id,
                    &tl::functions::auth::ImportLoginToken {
                        token: migrate.token,
                    },
                )
                .await
            {
                Ok(res) => res,
                Err(InvocationError::Rpc(err)) if err.name == "SESSION_PASSWORD_NEEDED" => {
                    return enter_2fa(client, pending).await;
                }
                Err(err) => return Err(super::redact_invocation_error(err)),
            };
            match imported {
                tl::enums::auth::LoginToken::Success(ok) => {
                    session.save()?;
                    pending.password_token = None;
                    pending.phone_token = None;
                    Ok(QrLoginState {
                        state: "authorized",
                        qr_url: None,
                        expires: None,
                        user_display: authorization_display(&ok.authorization),
                        password_hint: None,
                    })
                }
                _ => Ok(QrLoginState {
                    state: "pending",
                    qr_url: None,
                    expires: None,
                    user_display: None,
                    password_hint: None,
                }),
            }
        }
        tl::enums::auth::LoginToken::Success(ok) => {
            session.save()?;
            pending.password_token = None;
            pending.phone_token = None;
            Ok(QrLoginState {
                state: "authorized",
                qr_url: None,
                expires: None,
                user_display: authorization_display(&ok.authorization),
                password_hint: None,
            })
        }
    }
}

async fn enter_2fa(client: &Client, pending: &mut PendingAuth) -> Result<QrLoginState, String> {
    let pw_raw = client
        .invoke(&tl::functions::account::GetPassword {})
        .await
        .map_err(super::redact_invocation_error)?;
    let pw: tl::types::account::Password = pw_raw.into();
    let hint = pw.hint.clone().filter(|h| !h.trim().is_empty());
    pending.password_token = Some(PasswordToken::new(pw));
    Ok(QrLoginState {
        state: "password_required",
        qr_url: None,
        expires: None,
        user_display: None,
        password_hint: hint,
    })
}

pub(crate) async fn request_phone_code(
    client: &Client,
    session: &EncryptedSession,
    cfg: &MtprotoApiConfig,
    phone: &str,
    pending: &mut PendingAuth,
) -> Result<(), String> {
    let clean = phone.trim();
    if clean.len() < 6 || !clean.chars().all(|c| c.is_ascii_digit() || matches!(c, '+' | ' ' | '-')) {
        return Err("请输入带国际区号的手机号（例如 +8613800138000）".into());
    }
    let token = client
        .request_login_code(clean, &cfg.api_hash)
        .await
        .map_err(super::redact_invocation_error)?;
    session.save()?;
    pending.phone_token = Some(token);
    pending.password_token = None;
    Ok(())
}

pub(crate) async fn submit_login_code(
    client: &Client,
    session: &EncryptedSession,
    code: &str,
    pending: &mut PendingAuth,
) -> Result<QrLoginState, String> {
    let clean = code.trim();
    if clean.is_empty() || clean.len() > 16 {
        return Err("请输入 Telegram 验证码".into());
    }
    let Some(token) = pending.phone_token.as_ref() else {
        return Err("请先发送登录验证码".into());
    };
    match client.sign_in(token, clean).await {
        Ok(user) => {
            session.save()?;
            pending.phone_token = None;
            pending.password_token = None;
            Ok(QrLoginState {
                state: "authorized",
                qr_url: None,
                expires: None,
                user_display: user_display_from_client(&user),
                password_hint: None,
            })
        }
        Err(SignInError::PasswordRequired(pw_tok)) => {
            let hint = pw_tok.hint().map(str::to_owned).filter(|h| !h.trim().is_empty());
            pending.password_token = Some(pw_tok);
            Ok(QrLoginState {
                state: "password_required",
                qr_url: None,
                expires: None,
                user_display: None,
                password_hint: hint,
            })
        }
        Err(SignInError::InvalidCode) => Err("Telegram 验证码不正确或已过期，请重试".into()),
        Err(SignInError::SignUpRequired) => {
            Err("该手机号尚未注册 Telegram 账号，请先在官方客户端注册".into())
        }
        Err(SignInError::InvalidPassword(_)) => Err("两步验证密码不正确".into()),
        Err(SignInError::Other(err)) => Err(super::redact_invocation_error(err)),
    }
}

pub(crate) async fn submit_2fa_password(
    client: &Client,
    session: &EncryptedSession,
    password: &str,
    pending: &mut PendingAuth,
) -> Result<QrLoginState, String> {
    if password.is_empty() {
        return Err("请输入 Telegram 两步验证密码".into());
    }
    let Some(pw_tok) = pending.password_token.take() else {
        return Err("当前无需输入两步验证密码，请先发起登录".into());
    };
    match client.check_password(pw_tok, password.as_bytes()).await {
        Ok(user) => {
            session.save()?;
            pending.phone_token = None;
            Ok(QrLoginState {
                state: "authorized",
                qr_url: None,
                expires: None,
                user_display: user_display_from_client(&user),
                password_hint: None,
            })
        }
        Err(SignInError::InvalidPassword(next_tok)) => {
            pending.password_token = Some(next_tok);
            Err("Telegram 两步验证密码错误，请重新输入".into())
        }
        Err(SignInError::Other(err)) => Err(super::redact_invocation_error(err)),
        Err(_) => Err("Telegram 两步验证未完成，请重新登录".into()),
    }
}

pub(crate) async fn logout_and_wipe(
    client: Option<Client>,
    data_dir: &Path,
    wipe_api_config: bool,
) -> Result<(), String> {
    if let Some(c) = client {
        let _ = tokio::time::timeout(std::time::Duration::from_secs(5), c.sign_out()).await;
        c.disconnect();
    }
    if wipe_api_config {
        session_store::wipe_all(data_dir)
    } else {
        session_store::wipe_session(data_dir)
    }
}

pub(crate) async fn fetch_self_display(client: &Client) -> Option<String> {
    let user = client.get_me().await.ok()?;
    user_display_from_client(&user)
}

fn user_display_from_client(user: &grammers_client::peer::User) -> Option<String> {
    if let Some(username) = user.username() {
        if !username.is_empty() {
            return Some(format!("@{username}"));
        }
    }
    let first = user.first_name().unwrap_or_default().trim();
    if !first.is_empty() {
        return Some(first.to_owned());
    }
    Some("Telegram 用户".into())
}

fn authorization_display(auth: &tl::enums::auth::Authorization) -> Option<String> {
    match auth {
        tl::enums::auth::Authorization::Authorization(a) => match &a.user {
            tl::enums::User::User(u) => {
                if let Some(un) = u.username.as_deref().filter(|s| !s.is_empty()) {
                    Some(format!("@{un}"))
                } else if let Some(first) = u.first_name.as_deref().filter(|s| !s.is_empty()) {
                    Some(first.to_owned())
                } else {
                    Some("Telegram 用户".into())
                }
            }
            _ => Some("Telegram 用户".into()),
        },
        _ => None,
    }
}
