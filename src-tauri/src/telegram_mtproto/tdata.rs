//! Local Telegram Desktop (`tdata`) session reader for Windows desktop import.
//!
//! Reads ONLY an explicitly user-confirmed `tdata` folder, verifies TDF$ checksums and
//! AES-256-IGE SHA-1 integrity tags, and returns `(home_dc, dc_keys)` so Maobu can store
//! them directly into its own OS-encrypted `EncryptedSession` (DPAPI) without plaintext disk writes.
use aes::{
    cipher::{generic_array::GenericArray, BlockDecrypt, KeyInit},
    Aes256,
};
use md5::Md5;
use pbkdf2::pbkdf2_hmac;
use serde::Serialize;
use sha1::{Digest as Sha1Digest, Sha1};
use sha2::Sha512;
use std::path::{Path, PathBuf};

const TDF_MAGIC: &[u8; 4] = b"TDF$";
const DBI_MTP_AUTHORIZATION: u32 = 75;
const MAX_TDF_BYTES: usize = 8 * 1024 * 1024;
const MAX_DC_KEYS: usize = 16;

#[derive(Clone, Serialize)]
pub(crate) struct TdataDetection {
    pub found: bool,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub default_path: Option<String>,
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub(crate) struct ImportedTdataSession {
    pub home_dc: i32,
    pub dc_keys: Vec<(i32, [u8; 256])>,
}

/// Checks whether the default Telegram Desktop `tdata` directory exists without reading any secret bytes.
pub(crate) fn detect_default_tdata() -> TdataDetection {
    let Some(path) = default_tdata_path() else {
        return TdataDetection {
            found: false,
            default_path: None,
        };
    };
    let found = has_key_data_file(&path);
    TdataDetection {
        found,
        default_path: found.then(|| path.to_string_lossy().into_owned()),
    }
}

pub(crate) fn default_tdata_path() -> Option<PathBuf> {
    #[cfg(target_os = "windows")]
    {
        std::env::var_os("APPDATA").map(|app_data| {
            PathBuf::from(app_data)
                .join("Telegram Desktop")
                .join("tdata")
        })
    }
    #[cfg(not(target_os = "windows"))]
    {
        None
    }
}

fn has_key_data_file(dir: &Path) -> bool {
    ["key_datas", "key_data1", "key_data0"]
        .iter()
        .any(|name| dir.join(name).is_file())
}

/// Reads and decrypts the active account's DC auth keys from a local `tdata` folder.
/// Never logs or persists any raw key material.
pub(crate) fn read_tdata_session(
    custom_dir: Option<&str>,
    passcode: &str,
) -> Result<ImportedTdataSession, String> {
    let dir = resolve_tdata_dir(custom_dir)?;
    if !dir.is_dir() {
        return Err("未找到指定的 Telegram Desktop tdata 目录".into());
    }
    let key_data = read_tdf_variants(&dir, "key_data")
        .ok_or_else(|| "所选目录中未找到有效的 Telegram Desktop key_datas 会话文件".to_owned())?;
    let mut reader = QtReader::new(&key_data);
    let salt = reader
        .read_byte_array()
        .ok_or_else(|| "Telegram Desktop key_datas 盐值损坏".to_owned())?;
    let key_encrypted = reader
        .read_byte_array()
        .ok_or_else(|| "Telegram Desktop key_datas 主密钥块缺失".to_owned())?;
    let info_encrypted = reader.read_byte_array().unwrap_or_default();

    let passcode_key = create_local_key(passcode.as_bytes(), &salt);
    let local_key_raw = decrypt_local(&key_encrypted, &passcode_key).map_err(|_| {
        if passcode.is_empty() {
            "Telegram Desktop 已设置本地锁屏密码，请填写本地密码后重试".to_owned()
        } else {
            "Telegram Desktop 本地密码不正确或会话文件已损坏".to_owned()
        }
    })?;
    let local_key: [u8; 256] = local_key_raw
        .as_slice()
        .try_into()
        .map_err(|_| "Telegram Desktop 本地密钥长度无效".to_owned())?;

    let slot_indices = parse_account_slots(&info_encrypted, &local_key);
    for slot in slot_indices {
        let data_name = if slot <= 0 {
            "data".to_owned()
        } else {
            format!("data#{}", slot + 1)
        };
        let prefix = file_key_prefix(&data_name);
        let Some(account_tdf) = read_tdf_variants(&dir, &prefix) else {
            continue;
        };
        if let Ok(parsed) = parse_account_mtp(&account_tdf, &local_key) {
            return Ok(parsed);
        }
    }

    Err("未能从所选 tdata 目录中读取到有效的 Telegram 登录密钥，请确认 Telegram Desktop 已登录".into())
}

fn resolve_tdata_dir(custom_dir: Option<&str>) -> Result<PathBuf, String> {
    if let Some(raw) = custom_dir.map(str::trim).filter(|s| !s.is_empty()) {
        let candidate = PathBuf::from(raw);
        if candidate.join("tdata").is_dir() && !has_key_data_file(&candidate) {
            return Ok(candidate.join("tdata"));
        }
        return Ok(candidate);
    }
    default_tdata_path().ok_or_else(|| "请手动填写 Telegram Desktop 的 tdata 目录路径".into())
}

fn parse_account_slots(info_encrypted: &[u8], local_key: &[u8; 256]) -> Vec<i32> {
    if info_encrypted.is_empty() {
        return vec![0];
    }
    let Ok(info_plain) = decrypt_local(info_encrypted, local_key) else {
        return vec![0];
    };
    let mut reader = QtReader::new(&info_plain);
    let count = reader.read_i32().unwrap_or(0).clamp(0, 16) as usize;
    let mut slots = Vec::with_capacity(count.max(1));
    for _ in 0..count {
        if let Some(idx) = reader.read_i32() {
            if idx >= 0 && !slots.contains(&idx) {
                slots.push(idx);
            }
        }
    }
    if slots.is_empty() {
        slots.push(0);
    }
    slots
}

fn parse_account_mtp(tdf_payload: &[u8], local_key: &[u8; 256]) -> Result<ImportedTdataSession, String> {
    let mut outer = QtReader::new(tdf_payload);
    let encrypted = outer
        .read_byte_array()
        .ok_or_else(|| "账户授权数据块缺失".to_owned())?;
    let plain = decrypt_local(&encrypted, local_key)?;
    let mut inner = QtReader::new(&plain);
    while inner.remaining() >= 4 {
        let block_id = inner.read_u32().ok_or_else(|| "数据块头截断".to_owned())?;
        if block_id == DBI_MTP_AUTHORIZATION {
            let serialized = inner
                .read_byte_array()
                .ok_or_else(|| "MTProto 授权块截断".to_owned())?;
            return parse_mtp_authorization(&serialized);
        }
        // Unknown leading block: abort cleanly rather than guessing offsets.
        break;
    }
    Err("未在账户数据中找到 MTProto 授权块".into())
}

fn parse_mtp_authorization(serialized: &[u8]) -> Result<ImportedTdataSession, String> {
    let mut r = QtReader::new(serialized);
    let legacy_user_id = r.read_i32().ok_or_else(|| "授权块用户字段缺失".to_owned())?;
    let legacy_main_dc = r.read_i32().ok_or_else(|| "授权块主 DC 字段缺失".to_owned())?;
    let main_dc = if legacy_user_id == -1 && legacy_main_dc == -1 {
        let _user_id = r.read_u64().ok_or_else(|| "64 位用户 ID 缺失".to_owned())?;
        r.read_i32().ok_or_else(|| "64 位主 DC 字段缺失".to_owned())?
    } else {
        legacy_main_dc
    };
    if !(1..=5).contains(&main_dc) {
        return Err("Telegram 主数据中心编号超出有效范围".into());
    }
    let keys_count = r.read_i32().ok_or_else(|| "密钥数量字段缺失".to_owned())?;
    if keys_count <= 0 || (keys_count as usize) > MAX_DC_KEYS {
        return Err("Telegram 授权密钥数量异常".into());
    }
    let mut dc_keys = Vec::with_capacity(keys_count as usize);
    for _ in 0..keys_count {
        let dc_id = r.read_i32().ok_or_else(|| "DC 编号缺失".to_owned())?;
        let raw_key = r.read_exact(256).ok_or_else(|| "256 字节授权密钥截断".to_owned())?;
        let mut key = [0u8; 256];
        key.copy_from_slice(raw_key);
        if (1..=5).contains(&dc_id) && key.iter().any(|&b| b != 0) {
            dc_keys.push((dc_id, key));
        }
    }
    if !dc_keys.iter().any(|(dc, _)| *dc == main_dc) {
        return Err("主数据中心缺少有效授权密钥".into());
    }
    Ok(ImportedTdataSession {
        home_dc: main_dc,
        dc_keys,
    })
}

/// Telegram Desktop `fileKey` prefix: MD5(name)[0..8] with low/high nibbles swapped per byte.
pub(crate) fn file_key_prefix(name: &str) -> String {
    let digest = Md5::digest(name.as_bytes());
    let mut out = String::with_capacity(16);
    const HEX: &[u8; 16] = b"0123456789ABCDEF";
    for &b in &digest[..8] {
        out.push(HEX[(b & 0x0F) as usize] as char);
        out.push(HEX[(b >> 4) as usize] as char);
    }
    out
}

fn read_tdf_variants(dir: &Path, base: &str) -> Option<Vec<u8>> {
    for suffix in ["s", "1", "0"] {
        let path = dir.join(format!("{base}{suffix}"));
        if let Ok(meta) = std::fs::metadata(&path) {
            if !meta.is_file() || meta.len() as usize > MAX_TDF_BYTES {
                continue;
            }
            if let Ok(bytes) = std::fs::read(&path) {
                if let Ok(payload) = verify_tdf_file(&bytes) {
                    return Some(payload.to_vec());
                }
            }
        }
    }
    None
}

pub(crate) fn verify_tdf_file(raw: &[u8]) -> Result<&[u8], String> {
    if raw.len() < 4 + 4 + 16 {
        return Err("TDF 文件过短".into());
    }
    if &raw[..4] != TDF_MAGIC {
        return Err("TDF 文件魔数不匹配".into());
    }
    let version = &raw[4..8];
    let payload_end = raw.len() - 16;
    let payload = &raw[8..payload_end];
    let stored_md5 = &raw[payload_end..];

    let mut hasher = Md5::new();
    hasher.update(payload);
    hasher.update((payload.len() as u32).to_le_bytes());
    hasher.update(version);
    hasher.update(TDF_MAGIC);
    let computed = hasher.finalize();
    if computed.as_slice() != stored_md5 {
        return Err("TDF 文件校验和不匹配".into());
    }
    Ok(payload)
}

pub(crate) fn create_local_key(passcode: &[u8], salt: &[u8]) -> [u8; 256] {
    let mut sha = Sha512::new();
    sha.update(salt);
    sha.update(passcode);
    sha.update(salt);
    let hash = sha.finalize();
    let iterations = if passcode.is_empty() { 1 } else { 100_000 };
    let mut key = [0u8; 256];
    pbkdf2_hmac::<Sha512>(&hash, salt, iterations, &mut key);
    key
}

fn prepare_aes_oldmtp(key: &[u8; 256], msg_key: &[u8; 16]) -> ([u8; 32], [u8; 32]) {
    let sha1_a = {
        let mut h = Sha1::new();
        h.update(msg_key);
        h.update(&key[8..40]);
        h.finalize()
    };
    let sha1_b = {
        let mut h = Sha1::new();
        h.update(&key[40..56]);
        h.update(msg_key);
        h.update(&key[56..72]);
        h.finalize()
    };
    let sha1_c = {
        let mut h = Sha1::new();
        h.update(&key[72..104]);
        h.update(msg_key);
        h.finalize()
    };
    let sha1_d = {
        let mut h = Sha1::new();
        h.update(msg_key);
        h.update(&key[104..136]);
        h.finalize()
    };
    let mut aes_key = [0u8; 32];
    aes_key[0..8].copy_from_slice(&sha1_a[0..8]);
    aes_key[8..20].copy_from_slice(&sha1_b[8..20]);
    aes_key[20..32].copy_from_slice(&sha1_c[4..16]);

    let mut aes_iv = [0u8; 32];
    aes_iv[0..12].copy_from_slice(&sha1_a[8..20]);
    aes_iv[12..20].copy_from_slice(&sha1_b[0..8]);
    aes_iv[20..24].copy_from_slice(&sha1_c[16..20]);
    aes_iv[24..32].copy_from_slice(&sha1_d[0..8]);
    (aes_key, aes_iv)
}

pub(crate) fn aes_256_ige_decrypt(
    ciphertext: &[u8],
    key: &[u8; 32],
    iv: &[u8; 32],
) -> Result<Vec<u8>, String> {
    if ciphertext.is_empty() || ciphertext.len() % 16 != 0 {
        return Err("AES-IGE 密文长度未按 16 字节对齐".into());
    }
    let cipher = Aes256::new(GenericArray::from_slice(key));
    let mut prev_c = [0u8; 16];
    let mut prev_p = [0u8; 16];
    prev_c.copy_from_slice(&iv[0..16]);
    prev_p.copy_from_slice(&iv[16..32]);

    let mut out = Vec::with_capacity(ciphertext.len());
    for chunk in ciphertext.chunks_exact(16) {
        let mut block = [0u8; 16];
        for i in 0..16 {
            block[i] = chunk[i] ^ prev_p[i];
        }
        cipher.decrypt_block(GenericArray::from_mut_slice(&mut block));
        for i in 0..16 {
            block[i] ^= prev_c[i];
        }
        prev_c.copy_from_slice(chunk);
        prev_p.copy_from_slice(&block);
        out.extend_from_slice(&block);
    }
    Ok(out)
}

pub(crate) fn decrypt_local(encrypted: &[u8], key: &[u8; 256]) -> Result<Vec<u8>, String> {
    if encrypted.len() < 32 || (encrypted.len() - 16) % 16 != 0 {
        return Err("加密块长度无效".into());
    }
    let mut msg_key = [0u8; 16];
    msg_key.copy_from_slice(&encrypted[..16]);
    let (aes_key, aes_iv) = prepare_aes_oldmtp(key, &msg_key);
    let decrypted = aes_256_ige_decrypt(&encrypted[16..], &aes_key, &aes_iv)?;

    let check = Sha1::digest(&decrypted);
    if &check[..16] != msg_key {
        return Err("密钥校验失败".into());
    }
    if decrypted.len() < 4 {
        return Err("解密后数据过短".into());
    }
    let data_len = u32::from_le_bytes([decrypted[0], decrypted[1], decrypted[2], decrypted[3]]) as usize;
    if data_len < 4 || data_len > decrypted.len() || decrypted.len() - data_len >= 16 {
        return Err("解密后数据长度字段异常".into());
    }
    Ok(decrypted[4..data_len].to_vec())
}

struct QtReader<'a> {
    buf: &'a [u8],
    pos: usize,
}

impl<'a> QtReader<'a> {
    fn new(buf: &'a [u8]) -> Self {
        Self { buf, pos: 0 }
    }

    fn remaining(&self) -> usize {
        self.buf.len().saturating_sub(self.pos)
    }

    fn read_exact(&mut self, len: usize) -> Option<&'a [u8]> {
        let end = self.pos.checked_add(len)?;
        if end > self.buf.len() {
            return None;
        }
        let slice = &self.buf[self.pos..end];
        self.pos = end;
        Some(slice)
    }

    fn read_u32(&mut self) -> Option<u32> {
        let b = self.read_exact(4)?;
        Some(u32::from_be_bytes([b[0], b[1], b[2], b[3]]))
    }

    fn read_i32(&mut self) -> Option<i32> {
        self.read_u32().map(|v| v as i32)
    }

    fn read_u64(&mut self) -> Option<u64> {
        let b = self.read_exact(8)?;
        Some(u64::from_be_bytes([
            b[0], b[1], b[2], b[3], b[4], b[5], b[6], b[7],
        ]))
    }

    fn read_byte_array(&mut self) -> Option<Vec<u8>> {
        let len = self.read_u32()?;
        if len == u32::MAX {
            return Some(Vec::new());
        }
        self.read_exact(len as usize).map(|s| s.to_vec())
    }
}

#[cfg(test)]
pub(crate) mod test_helpers {
    use super::*;
    use aes::cipher::BlockEncrypt;

    pub(crate) fn aes_256_ige_encrypt(plaintext: &[u8], key: &[u8; 32], iv: &[u8; 32]) -> Vec<u8> {
        assert!(!plaintext.is_empty() && plaintext.len() % 16 == 0);
        let cipher = Aes256::new(GenericArray::from_slice(key));
        let mut prev_c = [0u8; 16];
        let mut prev_p = [0u8; 16];
        prev_c.copy_from_slice(&iv[0..16]);
        prev_p.copy_from_slice(&iv[16..32]);

        let mut out = Vec::with_capacity(plaintext.len());
        for chunk in plaintext.chunks_exact(16) {
            let mut block = [0u8; 16];
            for i in 0..16 {
                block[i] = chunk[i] ^ prev_c[i];
            }
            cipher.encrypt_block(GenericArray::from_mut_slice(&mut block));
            for i in 0..16 {
                block[i] ^= prev_p[i];
            }
            prev_p.copy_from_slice(chunk);
            prev_c.copy_from_slice(&block);
            out.extend_from_slice(&block);
        }
        out
    }

    pub(crate) fn encrypt_local(plain: &[u8], key: &[u8; 256]) -> Vec<u8> {
        let data_len = (4 + plain.len()) as u32;
        let mut padded = Vec::with_capacity(plain.len() + 20);
        padded.extend_from_slice(&data_len.to_le_bytes());
        padded.extend_from_slice(plain);
        while padded.len() % 16 != 0 {
            padded.push(0xA5);
        }
        let digest = Sha1::digest(&padded);
        let mut msg_key = [0u8; 16];
        msg_key.copy_from_slice(&digest[..16]);
        let (aes_key, aes_iv) = prepare_aes_oldmtp(key, &msg_key);
        let cipher = aes_256_ige_encrypt(&padded, &aes_key, &aes_iv);
        let mut out = Vec::with_capacity(16 + cipher.len());
        out.extend_from_slice(&msg_key);
        out.extend_from_slice(&cipher);
        out
    }

    pub(crate) fn build_tdf(payload: &[u8]) -> Vec<u8> {
        let version = 5000000u32.to_le_bytes();
        let mut hasher = Md5::new();
        hasher.update(payload);
        hasher.update((payload.len() as u32).to_le_bytes());
        hasher.update(version);
        hasher.update(TDF_MAGIC);
        let md5 = hasher.finalize();
        let mut out = Vec::with_capacity(8 + payload.len() + 16);
        out.extend_from_slice(TDF_MAGIC);
        out.extend_from_slice(&version);
        out.extend_from_slice(payload);
        out.extend_from_slice(&md5);
        out
    }

    pub(crate) fn qt_write_bytes(buf: &mut Vec<u8>, data: &[u8]) {
        buf.extend_from_slice(&(data.len() as u32).to_be_bytes());
        buf.extend_from_slice(data);
    }
}
