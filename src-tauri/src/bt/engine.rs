//! 单个进程内 librqbit 会话、持久化与进程级状态。
use super::dht_bootstrap;
use crate::models::AppSettings;
use librqbit::{
    ConnectionOptions, ListenerMode, ListenerOptions, ManagedTorrent, Session, SessionOptions,
};
use std::{
    collections::{HashMap, HashSet},
    net::{Ipv4Addr, Ipv6Addr, SocketAddr},
    path::{Path, PathBuf},
    sync::{
        atomic::{AtomicBool, AtomicU64},
        Arc,
    },
    time::Duration,
};
#[cfg(test)]
use std::sync::atomic::Ordering;
use tokio::sync::Mutex;
use tokio_util::sync::CancellationToken;

/// 纯 Rust BT 引擎：单例管理 librqbit Session、速度采样与任务绑定。
#[derive(Default)]
pub struct BtEngine {
    pub(super) session: Mutex<Option<Arc<Session>>>,
    pub(super) bindings: Mutex<HashMap<String, Arc<ManagedTorrent>>>,
    pub(super) speed_samples: Mutex<HashMap<String, SpeedSample>>,
    data_dir: std::sync::RwLock<Option<PathBuf>>,
    pub(super) last_settings: Mutex<Option<AppSettings>>,
    pub(super) seed_monitors: Mutex<HashMap<String, (String, CancellationToken)>>,
    pub(super) download_budget: AtomicU64,
    pub(super) upload_budget: AtomicU64,
    pub(super) shared_budget_active: AtomicBool,
    pub(super) registration: Mutex<()>,
    pub(super) seed_sync: Mutex<()>,
    pub(super) seed_preparation: std::sync::Mutex<Option<super::preparation::PreparationState>>,
    pub(super) dht_entry_cache: Mutex<Vec<SocketAddr>>,
    #[cfg(test)]
    pub(super) force_live_network: AtomicBool,
    #[cfg(test)]
    pub(super) local_bootstrap_tracker: Option<String>,
}

pub(super) struct SpeedSample {
    pub(super) last_uploaded: u64,
    pub(super) total_uploaded: u64,
}

impl BtEngine {
    pub fn new() -> Self {
        Self::default()
    }

    pub fn with_data_dir(data_dir: PathBuf) -> Self {
        Self {
            data_dir: std::sync::RwLock::new(Some(data_dir)),
            ..Self::default()
        }
    }

    pub(crate) fn with_data_dir_and_settings(data_dir: PathBuf, settings: AppSettings) -> Self {
        Self {
            last_settings: Mutex::new(Some(settings)),
            ..Self::with_data_dir(data_dir)
        }
    }

    #[cfg(test)]
    pub(super) fn enable_live_network_for_probe(&self) {
        self.force_live_network.store(true, Ordering::Relaxed);
    }

    pub(super) fn live_network_enabled(&self) -> bool {
        #[cfg(test)]
        {
            self.force_live_network.load(Ordering::Relaxed)
        }
        #[cfg(not(test))]
        {
            true
        }
    }

    pub fn set_data_dir(&self, dir: PathBuf) {
        if let Ok(mut guard) = self.data_dir.write() {
            *guard = Some(dir);
        }
    }

    pub fn resolve_data_dir(&self) -> PathBuf {
        if let Ok(guard) = self.data_dir.read() {
            if let Some(dir) = guard.as_ref() {
                return dir.clone();
            }
        }
        if let Some(env_dir) = std::env::var_os("MAOBU_FETCH_DATA_DIR")
            .or_else(|| std::env::var_os("LUMAGET_DATA_DIR"))
            .map(PathBuf::from)
        {
            return env_dir.join("session");
        }
        #[cfg(windows)]
        if let Some(appdata) = std::env::var_os("APPDATA") {
            return PathBuf::from(appdata).join("maobu-fetch").join("session");
        }
        if let Some(base) = std::env::var_os("XDG_DATA_HOME").map(PathBuf::from) {
            return base.join("maobu-fetch/session");
        }
        if let Some(base) = std::env::var_os("USERPROFILE")
            .or_else(|| std::env::var_os("HOME"))
            .map(PathBuf::from)
        {
            return base.join(".local/share/maobu-fetch/session");
        }
        PathBuf::from(".maobu-fetch/session")
    }

    pub(super) async fn task_session(&self, settings: &AppSettings) -> Result<Arc<Session>, String> {
        // 启动中的任务可能携带保存设置前的快照，不能用它覆盖最新代理配置。
        self.session_with_settings(Some(settings), true).await
    }

    pub(super) async fn get_or_init_session(
        &self,
        settings_override: Option<&AppSettings>,
    ) -> Result<Arc<Session>, String> {
        self.session_with_settings(settings_override, false).await
    }

    async fn session_with_settings(
        &self,
        settings_override: Option<&AppSettings>,
        initial_only: bool,
    ) -> Result<Arc<Session>, String> {
        let mut guard = self.session.lock().await;
        if let Some(settings) = settings_override {
            if !initial_only || self.last_settings.lock().await.is_none() {
                self.update_session_settings(guard.as_deref(), settings).await?;
            }
        }
        if let Some(session) = guard.as_ref() {
            return Ok(session.clone());
        }
        let saved = self.last_settings.lock().await.clone();
        let has_settings = saved.is_some();
        let eff_settings = saved.unwrap_or_default();

        let default_dir = self.resolve_data_dir();
        tokio::fs::create_dir_all(&default_dir)
            .await
            .map_err(|e| format!("创建 BT 会话目录失败：{e}"))?;
        let live_net = self.live_network_enabled();
        let ipv4_only = !dht_bootstrap::has_global_ipv6();
        let dht_path = default_dir.join("dht.json");
        let bootstrap_addrs = if eff_settings.bt_dht_enabled {
            self.build_dht_bootstrap(&dht_path, &eff_settings).await
        } else {
            None
        };
        let requested_port = resolve_listen_port(eff_settings.bt_listen_port);
        // 预览可能在可选网络引导期间取消。原生会话即将访问持久化数据时才消费标记。
        let clean_marker = default_dir.join("maobu-clean-shutdown");
        let restore_recheck = default_dir.join("session.json").is_file() && !clean_marker.is_file();
        match tokio::fs::remove_file(&clean_marker).await {
            Ok(()) => {}
            Err(error) if error.kind() == std::io::ErrorKind::NotFound => {}
            Err(error) => return Err(format!("更新 BT 会话启动标记失败：{error}")),
        }
        let session = create_session_with_fallback(
            &default_dir,
            &eff_settings,
            restore_recheck,
            live_net,
            ipv4_only,
            requested_port,
            bootstrap_addrs,
        )
        .await?;

        if has_settings {
            self.apply_session_limits(&session, &eff_settings);
        }
        *guard = Some(session.clone());
        tracing::info!(ipv4_only, live_net, "纯 Rust BT 引擎 (librqbit TcpAndUtp) 初始化成功");
        Ok(session)
    }

    async fn build_dht_bootstrap(
        &self,
        dht_path: &Path,
        settings: &AppSettings,
    ) -> Option<Vec<String>> {
        #[cfg(test)]
        if let Some(tracker) = self.local_bootstrap_tracker.as_deref() {
            let entries = dht_bootstrap::discover_dht_entry_nodes(&[], &[tracker], settings).await;
            return Some(entries.into_iter().map(|addr| addr.to_string()).collect());
        }
        if !self.live_network_enabled() {
            return None;
        }
        let hosts = super::DEFAULT_DHT_BOOTSTRAP;
        let mut addrs: Vec<String> = hosts.iter().map(|s| (*s).to_string()).collect();
        if !dht_bootstrap::dht_table_has_nodes(dht_path) {
            let discovered = dht_bootstrap::discover_dht_entry_nodes(
                hosts,
                dht_bootstrap::BOOTSTRAP_TRACKERS,
                settings,
            )
            .await;
            if !discovered.is_empty() {
                tracing::info!(count = discovered.len(), "BEP-5 Peer-Assisted DHT 引导发现可达节点");
                *self.dht_entry_cache.lock().await = discovered.clone();
                for addr in discovered {
                    let text = addr.to_string();
                    if !addrs.contains(&text) {
                        addrs.push(text);
                    }
                }
            }
        }
        Some(addrs)
    }

    /// 针对磁力 info_hash 快速并发 DHT `get_peers`，失效缓存自动自愈并刷新引导缓存。
    pub(super) async fn fast_discover_dht_peers(
        &self,
        session: &Session,
        info_hash: &str,
        settings: &AppSettings,
        max_duration: Duration,
    ) -> Vec<SocketAddr> {
        if !self.live_network_enabled() || !settings.bt_dht_enabled {
            return Vec::new();
        }
        let deadline = tokio::time::Instant::now() + max_duration;
        let mut seeds = self.dht_entry_cache.lock().await.clone();
        if let Some(dht) = session.get_dht() {
            dht.with_routing_tables(|v4, _| {
                for node in v4.iter().take(24) {
                    let addr = node.addr();
                    if !seeds.contains(&addr) { seeds.push(addr); }
                }
            });
        }
        let (mut peers, mut responders) = if seeds.is_empty() {
            (Vec::new(), Vec::new())
        } else {
            dht_bootstrap::fast_dht_get_peers(info_hash, seeds, max_duration).await
        };
        if (responders.len() < 3 || peers.is_empty()) && tokio::time::Instant::now() < deadline {
            if responders.is_empty() {
                self.dht_entry_cache.lock().await.clear();
            }
            // 等待 DHT 期间可能已经切换代理，下一批 Tracker 查询须使用最新值。
            let current = self.last_settings.lock().await.clone();
            let current = current.as_ref().unwrap_or(settings);
            if !current.bt_dht_enabled {
                return peers;
            }
            let mut fresh = dht_bootstrap::fetch_public_swarm_peers(
                current,
                dht_bootstrap::BOOTSTRAP_TRACKERS,
                deadline.min(tokio::time::Instant::now() + Duration::from_secs(4)),
            )
            .await;
            for r in &responders {
                if !fresh.contains(r) { fresh.push(*r); }
            }
            let remaining = deadline.saturating_duration_since(tokio::time::Instant::now());
            if !fresh.is_empty() && !remaining.is_zero() {
                let (p2, r2) = dht_bootstrap::fast_dht_get_peers(info_hash, fresh, remaining).await;
                for p in p2 { if !peers.contains(&p) { peers.push(p); } }
                for r in r2 { if !responders.contains(&r) { responders.push(r); } }
            }
        }
        if !responders.is_empty() {
            *self.dht_entry_cache.lock().await = responders.into_iter().take(32).collect();
        }
        peers
    }

    pub async fn ensure_started(&self, _app: &tauri::AppHandle, settings: &AppSettings) -> Result<Arc<Session>, String> {
        self.get_or_init_session(Some(settings)).await
    }

    pub async fn is_running(&self) -> bool { self.session.lock().await.is_some() }
}

pub(super) fn resolve_listen_port(port: u16) -> u16 {
    if (1024..=65535).contains(&port) && port != 17433 {
        port
    } else {
        0
    }
}

pub(super) fn session_trackers(settings: &AppSettings) -> HashSet<url::Url> {
    let mut set = HashSet::new();
    for tr in super::DEFAULT_PUBLIC_TRACKERS {
        if let Ok(u) = url::Url::parse(tr) {
            set.insert(u);
        }
    }
    for line in settings.bt_extra_trackers.lines() {
        let trimmed = line.trim();
        if !trimmed.is_empty() && !trimmed.starts_with('#') {
            if let Ok(u) = url::Url::parse(trimmed) {
                if matches!(u.scheme(), "http" | "https" | "udp") {
                    set.insert(u);
                }
            }
        }
    }
    set
}

pub(super) fn build_bt_socks5_proxy(settings: &AppSettings) -> Option<String> {
    let mode = settings.proxy_mode.trim();
    if !mode.eq_ignore_ascii_case("manual") && !mode.eq_ignore_ascii_case("custom") {
        return None;
    }
    let raw = settings.proxy_url.trim();
    if raw.is_empty() {
        return None;
    }
    let normalized = if let Some(rest) = raw.strip_prefix("socks5h://") {
        format!("socks5://{rest}")
    } else if raw.to_ascii_lowercase().starts_with("socks5://") {
        raw.to_string()
    } else {
        return None;
    };
    let mut parsed = url::Url::parse(&normalized).ok()?;
    parsed.host_str()?;
    parsed.port()?;
    if parsed.username().is_empty() && !settings.proxy_username.trim().is_empty() {
        let _ = parsed.set_username(settings.proxy_username.trim());
        if !settings.proxy_password.is_empty() {
            let _ = parsed.set_password(Some(&settings.proxy_password));
        }
    }
    Some(parsed.to_string())
}

fn build_session_opts(
    default_dir: &Path,
    settings: &AppSettings,
    restore_recheck: bool,
    live_net: bool,
    ipv4_only: bool,
    listen: Option<ListenerOptions>,
    bootstrap_addrs: Option<Vec<String>>,
) -> Result<SessionOptions, String> {
    let dht = if live_net && settings.bt_dht_enabled {
        Some(librqbit::DhtSessionConfig {
            persistence: Some(librqbit::dht::DhtPersistenceConfig {
                config_filename: Some(default_dir.join("dht.json")),
                dump_interval: Some(Duration::from_secs(15)),
            }),
            bootstrap_addrs,
            ..Default::default()
        })
    } else {
        None
    };
    let connect = if live_net {
        build_bt_socks5_proxy(settings).map(|proxy_url| ConnectionOptions {
            proxy_url: Some(proxy_url),
            enable_tcp: true,
            peer_opts: None,
        })
    } else {
        None
    };
    Ok(SessionOptions {
        dht,
        listen,
        connect,
        disable_automatic_http_proxy: super::tracker_proxy::direct(settings),
        http_proxy_url: super::tracker_proxy::proxy_url(settings)?,
        ipv4_only,
        trackers: if live_net { session_trackers(settings) } else { HashSet::new() },
        fastresume: true,
        persistence: Some(librqbit::SessionPersistenceConfig::Json {
            folder: Some(default_dir.to_path_buf()),
        }),
        restore_paused: true,
        restore_recheck,
        disable_local_service_discovery: true,
        ..Default::default()
    })
}

async fn create_session_with_fallback(
    default_dir: &Path,
    settings: &AppSettings,
    restore_recheck: bool,
    live_net: bool,
    ipv4_only: bool,
    requested_port: u16,
    bootstrap_addrs: Option<Vec<String>>,
) -> Result<Arc<Session>, String> {
    let make_listen = |mode: ListenerMode, port: u16, v4: bool| -> ListenerOptions {
        let addr = if v4 {
            SocketAddr::from((Ipv4Addr::UNSPECIFIED, port))
        } else {
            SocketAddr::from((Ipv6Addr::UNSPECIFIED, port))
        };
        ListenerOptions {
            mode,
            listen_addr: addr,
            enable_upnp_port_forwarding: false,
            ipv4_only: v4,
            ..Default::default()
        }
    };

    let attempts: Vec<(bool, Option<ListenerOptions>)> = if live_net {
        vec![
            (ipv4_only, Some(make_listen(ListenerMode::TcpAndUtp, requested_port, ipv4_only))),
            (true, Some(make_listen(ListenerMode::TcpAndUtp, 0, true))),
            (true, Some(make_listen(ListenerMode::TcpOnly, 0, true))),
            (true, None),
        ]
    } else {
        vec![(true, None)]
    };

    let mut last_err = String::new();
    for (idx, (v4, listen_opt)) in attempts.into_iter().enumerate() {
        let opts = build_session_opts(
            default_dir,
            settings,
            restore_recheck,
            live_net,
            v4,
            listen_opt,
            bootstrap_addrs.clone(),
        )?;
        match Session::new_with_opts(default_dir.to_path_buf(), opts).await {
            Ok(session) => return Ok(session),
            Err(err) => {
                last_err = err.to_string();
                tracing::warn!(attempt = idx + 1, error = %last_err, "BT 监听/会话初始化失败，自动降级重试");
            }
        }
    }
    Err(format!("初始化纯 Rust BT 引擎失败: {last_err}"))
}
