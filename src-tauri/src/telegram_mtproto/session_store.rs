//! Encrypted Telegram MTProto session and API credential storage.
//!
//! Uses `crate::secure_storage` (Windows DPAPI on desktop, Android Keystore AES-256-GCM
//! on Android) so auth keys and `api_hash` never touch disk in plaintext.
use grammers_session::{
    types::{ChannelState, DcOption, PeerId, PeerInfo, UpdateState, UpdatesState},
    BoxFuture, Session, SessionData,
};
use serde::{Deserialize, Serialize};
use std::{
    collections::HashMap,
    fmt,
    path::{Path, PathBuf},
    sync::{Arc, Mutex},
};

const DIR_NAME: &str = "tg-mtproto";
const SESSION_FILE: &str = "session.enc";
const CONFIG_FILE: &str = "config.enc";

#[derive(Clone, Serialize, Deserialize)]
pub(crate) struct MtprotoApiConfig {
    pub api_id: i32,
    pub api_hash: String,
}

#[derive(Serialize, Deserialize)]
struct PersistedSession {
    home_dc: i32,
    dc_options: Vec<DcOption>,
    peer_infos: Vec<(PeerId, PeerInfo)>,
    updates_state: UpdatesState,
}

impl From<&SessionData> for PersistedSession {
    fn from(data: &SessionData) -> Self {
        Self {
            home_dc: data.home_dc,
            dc_options: data.dc_options.values().cloned().collect(),
            peer_infos: data
                .peer_infos
                .iter()
                .map(|(k, v)| (*k, v.clone()))
                .collect(),
            updates_state: data.updates_state.clone(),
        }
    }
}

impl From<PersistedSession> for SessionData {
    fn from(saved: PersistedSession) -> Self {
        let mut dc_options = SessionData::default().dc_options;
        for opt in saved.dc_options {
            dc_options.insert(opt.id, opt);
        }
        let mut peer_infos = HashMap::with_capacity(saved.peer_infos.len());
        for (k, v) in saved.peer_infos {
            peer_infos.insert(k, v);
        }
        Self {
            home_dc: saved.home_dc,
            dc_options,
            peer_infos,
            updates_state: saved.updates_state,
        }
    }
}

#[derive(Debug)]
pub(crate) struct StoreError(pub(crate) String);

impl fmt::Display for StoreError {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        f.write_str(&self.0)
    }
}

impl std::error::Error for StoreError {}

/// Pure-Rust in-memory `grammers_session::Session` backed by OS-encrypted disk snapshots.
pub(crate) struct EncryptedSession {
    path: PathBuf,
    data: Mutex<SessionData>,
}

impl EncryptedSession {
    pub(crate) fn load_or_create(data_dir: &Path) -> Result<Arc<Self>, String> {
        let dir = mtproto_dir(data_dir)?;
        let path = dir.join(SESSION_FILE);
        let data = if path.is_file() {
            match read_encrypted_json::<PersistedSession>(&path) {
                Ok(saved) => SessionData::from(saved),
                Err(_) => {
                    tracing::warn!("tg-mtproto encrypted session unreadable; starting fresh session");
                    SessionData::default()
                }
            }
        } else {
            SessionData::default()
        };
        Ok(Arc::new(Self {
            path,
            data: Mutex::new(data),
        }))
    }

    pub(crate) fn save(&self) -> Result<(), String> {
        let snapshot = {
            let guard = self.data.lock().map_err(|_| "Telegram 会话锁异常".to_owned())?;
            PersistedSession::from(&*guard)
        };
        write_encrypted_json(&self.path, &snapshot)
    }

    pub(crate) fn has_auth_key(&self) -> bool {
        let Ok(guard) = self.data.lock() else {
            return false;
        };
        guard
            .dc_options
            .get(&guard.home_dc)
            .is_some_and(|opt| opt.auth_key.is_some())
    }

    pub(crate) fn find_channel_peer(&self, bare_id: i64) -> Option<PeerInfo> {
        let guard = self.data.lock().ok()?;
        guard.peer_infos.values().find(|info| matches!(info, PeerInfo::Channel { id, .. } if *id == bare_id)).cloned()
    }

    /// Imports verified DC auth keys (e.g. from local Telegram Desktop `tdata`) into
    /// the OS-encrypted session snapshot without writing plaintext keys to disk.
    #[cfg(not(target_os = "android"))]
    pub(crate) fn import_dc_keys(
        &self,
        home_dc: i32,
        dc_keys: &[(i32, [u8; 256])],
    ) -> Result<(), String> {
        if !(1..=5).contains(&home_dc) {
            return Err("Telegram 主数据中心编号无效".into());
        }
        if !dc_keys.iter().any(|(dc, key)| *dc == home_dc && key.iter().any(|&b| b != 0)) {
            return Err("未找到有效的主数据中心授权密钥".into());
        }
        {
            let mut guard = self
                .data
                .lock()
                .map_err(|_| "Telegram 会话锁异常".to_owned())?;
            let mut fresh = SessionData::default();
            fresh.home_dc = home_dc;
            for (dc_id, key) in dc_keys {
                if !key.iter().any(|&b| b != 0) {
                    continue;
                }
                if let Some(opt) = fresh.dc_options.get_mut(dc_id) {
                    opt.auth_key = Some(*key);
                }
            }
            *guard = fresh;
        }
        self.save()
    }
}

impl Session for EncryptedSession {
    type Error = StoreError;

    fn home_dc_id(&self) -> Result<i32, Self::Error> {
        Ok(self
            .data
            .lock()
            .map_err(|_| StoreError("session lock poisoned".into()))?
            .home_dc)
    }

    fn set_home_dc_id(&self, dc_id: i32) -> BoxFuture<'_, Result<(), Self::Error>> {
        Box::pin(async move {
            {
                let mut guard = self
                    .data
                    .lock()
                    .map_err(|_| StoreError("session lock poisoned".into()))?;
                guard.home_dc = dc_id;
            }
            let _ = self.save();
            Ok(())
        })
    }

    fn dc_option(&self, dc_id: i32) -> Result<Option<DcOption>, Self::Error> {
        Ok(self
            .data
            .lock()
            .map_err(|_| StoreError("session lock poisoned".into()))?
            .dc_options
            .get(&dc_id)
            .cloned())
    }

    fn set_dc_option(&self, dc_option: &DcOption) -> BoxFuture<'_, Result<(), Self::Error>> {
        let dc_option = dc_option.clone();
        Box::pin(async move {
            {
                let mut guard = self
                    .data
                    .lock()
                    .map_err(|_| StoreError("session lock poisoned".into()))?;
                guard.dc_options.insert(dc_option.id, dc_option);
            }
            let _ = self.save();
            Ok(())
        })
    }

    fn peer(&self, peer: PeerId) -> BoxFuture<'_, Result<Option<PeerInfo>, Self::Error>> {
        Box::pin(async move {
            Ok(self
                .data
                .lock()
                .map_err(|_| StoreError("session lock poisoned".into()))?
                .peer_infos
                .get(&peer)
                .cloned())
        })
    }

    fn cache_peer(&self, peer: PeerInfo) -> BoxFuture<'_, Result<(), Self::Error>> {
        Box::pin(async move {
            {
                let mut guard = self
                    .data
                    .lock()
                    .map_err(|_| StoreError("session lock poisoned".into()))?;
                guard
                    .peer_infos
                    .entry(peer.id())
                    .or_insert_with(|| peer.clone())
                    .extend_info(&peer);
            }
            let _ = self.save();
            Ok(())
        })
    }

    fn updates_state(&self) -> BoxFuture<'_, Result<UpdatesState, Self::Error>> {
        Box::pin(async move {
            Ok(self
                .data
                .lock()
                .map_err(|_| StoreError("session lock poisoned".into()))?
                .updates_state
                .clone())
        })
    }

    fn set_update_state(&self, update: UpdateState) -> BoxFuture<'_, Result<(), Self::Error>> {
        Box::pin(async move {
            let mut guard = self
                .data
                .lock()
                .map_err(|_| StoreError("session lock poisoned".into()))?;
            match update {
                UpdateState::All(state) => guard.updates_state = state,
                UpdateState::Primary { pts, date, seq } => {
                    guard.updates_state.pts = pts;
                    guard.updates_state.date = date;
                    guard.updates_state.seq = seq;
                }
                UpdateState::Secondary { qts } => guard.updates_state.qts = qts,
                UpdateState::Channel { id, pts } => {
                    guard.updates_state.channels.retain(|c| c.id != id);
                    guard.updates_state.channels.push(ChannelState { id, pts });
                }
            }
            Ok(())
        })
    }
}

pub(crate) fn validate_api_config(api_id: i32, api_hash: &str) -> Result<MtprotoApiConfig, String> {
    if api_id <= 0 {
        return Err("API ID 必须为正整数（可在 my.telegram.org 申请）".into());
    }
    let trimmed = api_hash.trim();
    if trimmed.len() != 32 || !trimmed.bytes().all(|b| b.is_ascii_hexdigit()) {
        return Err("API Hash 须为 32 位十六进制字符（可在 my.telegram.org 申请）".into());
    }
    Ok(MtprotoApiConfig {
        api_id,
        api_hash: trimmed.to_ascii_lowercase(),
    })
}

pub(crate) fn save_api_config(data_dir: &Path, cfg: &MtprotoApiConfig) -> Result<(), String> {
    let dir = mtproto_dir(data_dir)?;
    write_encrypted_json(&dir.join(CONFIG_FILE), cfg)
}

pub(crate) fn load_api_config(data_dir: &Path) -> Result<Option<MtprotoApiConfig>, String> {
    Ok(load_api_config_with_source(data_dir)?.map(|(cfg, _)| cfg))
}

/// Resolves MTProto API credentials in priority order:
/// 1) User-saved encrypted `config.enc` (`"user"`)
/// 2) Runtime env `MAOBU_TG_API_ID` + `MAOBU_TG_API_HASH` (`"builtin"`)
/// 3) Optional build-time env `MAOBU_TG_API_ID` + `MAOBU_TG_API_HASH` (`"builtin"`)
pub(crate) fn load_api_config_with_source(
    data_dir: &Path,
) -> Result<Option<(MtprotoApiConfig, &'static str)>, String> {
    let path = mtproto_dir(data_dir)?.join(CONFIG_FILE);
    if path.is_file() {
        let cfg = read_encrypted_json::<MtprotoApiConfig>(&path)?;
        return Ok(Some((cfg, "user")));
    }
    if let (Ok(raw_id), Ok(raw_hash)) = (
        std::env::var("MAOBU_TG_API_ID"),
        std::env::var("MAOBU_TG_API_HASH"),
    ) {
        if let Ok(id) = raw_id.trim().parse::<i32>() {
            if let Ok(cfg) = validate_api_config(id, &raw_hash) {
                return Ok(Some((cfg, "builtin")));
            }
        }
    }
    if let (Some(raw_id), Some(raw_hash)) = (
        option_env!("MAOBU_TG_API_ID"),
        option_env!("MAOBU_TG_API_HASH"),
    ) {
        if let Ok(id) = raw_id.trim().parse::<i32>() {
            if let Ok(cfg) = validate_api_config(id, raw_hash) {
                return Ok(Some((cfg, "builtin")));
            }
        }
    }
    Ok(None)
}

pub(crate) fn has_saved_session(data_dir: &Path) -> bool {
    data_dir.join(DIR_NAME).join(SESSION_FILE).is_file()
}

pub(crate) fn wipe_session(data_dir: &Path) -> Result<(), String> {
    let path = data_dir.join(DIR_NAME).join(SESSION_FILE);
    overwrite_and_remove(&path)
}

pub(crate) fn wipe_all(data_dir: &Path) -> Result<(), String> {
    let dir = data_dir.join(DIR_NAME);
    overwrite_and_remove(&dir.join(SESSION_FILE))?;
    overwrite_and_remove(&dir.join(CONFIG_FILE))?;
    Ok(())
}

fn mtproto_dir(data_dir: &Path) -> Result<PathBuf, String> {
    let dir = data_dir.join(DIR_NAME);
    std::fs::create_dir_all(&dir).map_err(|_| "无法创建 Telegram MTProto 数据目录".to_owned())?;
    Ok(dir)
}

fn write_encrypted_json<T: Serialize>(path: &Path, value: &T) -> Result<(), String> {
    let plain = serde_json::to_string(value).map_err(|_| "序列化 Telegram 状态失败".to_owned())?;
    let cipher = crate::secure_storage::encrypt_password(&plain)?;
    let tmp = path.with_extension("enc.tmp");
    std::fs::write(&tmp, cipher.as_bytes()).map_err(|_| "写入 Telegram 加密状态失败".to_owned())?;
    if let Err(_) = std::fs::rename(&tmp, path) {
        let _ = std::fs::remove_file(path);
        std::fs::rename(&tmp, path).map_err(|_| "原子保存 Telegram 加密状态失败".to_owned())?;
    }
    Ok(())
}

fn read_encrypted_json<T: for<'de> Deserialize<'de>>(path: &Path) -> Result<T, String> {
    let cipher = std::fs::read_to_string(path).map_err(|_| "读取 Telegram 加密状态失败".to_owned())?;
    let plain = crate::secure_storage::decrypt_password(cipher.trim())?;
    serde_json::from_str(&plain).map_err(|_| "解析 Telegram 状态失败".to_owned())
}

fn overwrite_and_remove(path: &Path) -> Result<(), String> {
    if !path.is_file() {
        return Ok(());
    }
    if let Ok(meta) = std::fs::metadata(path) {
        let zeros = vec![0u8; (meta.len() as usize).min(64 * 1024)];
        if !zeros.is_empty() {
            let _ = std::fs::write(path, &zeros);
        }
    }
    std::fs::remove_file(path).map_err(|_| "清除 Telegram 本地会话文件失败".to_owned())
}
