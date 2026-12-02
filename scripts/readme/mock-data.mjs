// README 截图专用离线 Mock 数据（脱敏通用路径，禁止出现本地用户名与调试密钥）。

export const APP_VERSION = "0.10.16";

export function buildMockRetryPolicy() {
  return {
    connection_timeout_secs: 15,
    task_timeout_secs: null,
    max_retries: 5,
    backoff: "exponential",
    initial_backoff_ms: 1000,
    max_backoff_ms: 30000,
  };
}

export function buildMockSettings(colorScheme = "light") {
  return {
    download_dir: "D:\\Downloads",
    concurrent_downloads: 5,
    connections_per_download: 16,
    speed_limit_kbps: 0,
    start_minimized: false,
    minimize_to_tray: true,
    close_to_tray: true,
    notifications: true,
    auto_start: false,
    theme: colorScheme,
    accent_color: "blue",
    frosted_glass: true,
    language: "zh-CN",
    intercept_browser_downloads: true,
    min_file_size_mb: 1,
    clipboard_monitor: true,
    proxy_mode: "system",
    proxy_url: "",
    proxy_username: "",
    proxy_password: "",
    user_agent: "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36",
    default_collision_policy: "rename",
    default_completion_action: "none",
    max_retries: 5,
    retry_base_seconds: 2,
    verify_after_download: true,
    media_tool_auto_update: false,
    yt_dlp_path: "",
    ffmpeg_path: "",
    ffprobe_path: "",
    low_memory_mode: false,
    auto_scale_ui: true,
    default_retry_policy: buildMockRetryPolicy(),
    row_compact: false,
    detail_default_collapsed: false,
    color_scheme: colorScheme,
    archive_days: 30,
    archive_threshold: 100,
    notify_on_complete: true,
    completion_notice_mode: "desktop",
    completion_notice_seconds: 15,
    progress_window_enabled: true,
    progress_window_always_on_top: true,
    notify_on_failure: true,
    notify_sound_enabled: true,
    notify_failure_sound_enabled: false,
    bt_seeding_enabled: false,
    bt_max_upload_kbps: 0,
    bt_listen_port: 6881,
    open_file_action: "builtin",
  };
}

function makeUbuntuSegments() {
  const segSize = 384000000;
  return Array.from({ length: 16 }, (_, index) => {
    const start_byte = index * segSize;
    const end_byte = (index + 1) * segSize - 1;
    if (index < 10) {
      return { index, start_byte, end_byte, downloaded_bytes: segSize, status: "completed" };
    }
    if (index < 14) {
      const partial = [248_000_000, 196_000_000, 142_000_000, 88_531_840][index - 10];
      return { index, start_byte, end_byte, downloaded_bytes: partial, status: "downloading" };
    }
    return { index, start_byte, end_byte, downloaded_bytes: 16_000_000, status: "downloading" };
  });
}

export function buildMockTasks() {
  const now = Date.now();
  const dayMs = 86_400_000;

  return [
    {
      id: "task-ubuntu-001",
      url: "https://releases.ubuntu.com/26.04/ubuntu-26.04-desktop-amd64.iso",
      final_url: "https://mirror.tuna.tsinghua.edu.cn/ubuntu-releases/26.04/ubuntu-26.04-desktop-amd64.iso",
      response_status: 206,
      content_type: "application/x-iso9660-image",
      file_name: "ubuntu-26.04-desktop-amd64.iso",
      destination: "D:\\Downloads\\ubuntu-26.04-desktop-amd64.iso",
      total_bytes: 6_144_000_000,
      downloaded_bytes: 4_546_531_840,
      speed: 44_669_338,
      eta_seconds: 36,
      status: "downloading",
      created_at: now - 180_000,
      category: "system",
      queue_position: 1,
      priority: 0,
      retry_count: 0,
      max_retries: 5,
      source: "desktop",
      etag: '"6600a12b-16e000000"',
      last_modified: "Wed, 15 Jul 2026 12:00:00 GMT",
      accepts_ranges: true,
      headers: { "User-Agent": `MaobuFetch/${APP_VERSION}`, Accept: "*/*" },
      per_task_speed_limit: 0,
      collision_policy: "rename",
      completion_action: "none",
      connection_count: 16,
      active_connections: 16,
      task_kind: "http",
      segments: makeUbuntuSegments(),
    },
    {
      id: "task-bt-arch-002",
      url: "magnet:?xt=urn:btih:8a9c42e7b110f5e9c21d4839e8c33b4d0f12004a&dn=archlinux-2026.11.01-x86_64.iso",
      file_name: "archlinux-2026.11.01-x86_64.iso",
      destination: "D:\\Downloads\\BT\\archlinux-2026.11.01-x86_64.iso",
      total_bytes: 1_258_291_200,
      downloaded_bytes: 679_477_248,
      speed: 19_503_514,
      eta_seconds: 30,
      status: "downloading",
      created_at: now - 120_000,
      category: "bt",
      queue_position: 2,
      priority: 0,
      retry_count: 0,
      max_retries: 5,
      source: "extension",
      headers: {},
      per_task_speed_limit: 0,
      collision_policy: "rename",
      completion_action: "none",
      connection_count: 8,
      active_connections: 8,
      segments: [],
      task_kind: "bt",
      bt_meta: {
        info_hash: "8a9c42e7b110f5e9c21d4839e8c33b4d0f12004a",
        selected_files: [1],
        display_name: "archlinux-2026.11.01-x86_64.iso",
        metadata_ready: true,
        seeding_requested: false,
        uploaded_bytes: 0,
      },
      bt_runtime: {
        seeds_known: true,
        num_seeds: 42,
        num_peers: 19,
        upload_speed: 0,
        fetching_metadata: false,
        uploaded_bytes: 0,
        seeding: false,
      },
    },
    {
      id: "task-bilibili-003",
      url: "https://www.bilibili.com/video/BV1Maobu4K60",
      file_name: "Windows_Terminal_Workflow_4K60_HDR.mp4",
      destination: "D:\\Videos\\Windows_Terminal_Workflow_4K60_HDR.mp4",
      total_bytes: 922_746_880,
      downloaded_bytes: 512_340_000,
      speed: 16_882_074,
      eta_seconds: 24,
      status: "downloading",
      created_at: now - 95_000,
      category: "video",
      queue_position: 3,
      priority: 0,
      retry_count: 0,
      max_retries: 5,
      source: "extension",
      headers: {},
      media: {
        extractor: "bilibili",
        format_id: "120+30280",
        format_label: "4K HDR · 60fps + Hi-Res",
        subtitles: ["zh-CN", "en"],
        requires_ffmpeg: true,
      },
      per_task_speed_limit: 0,
      collision_policy: "rename",
      completion_action: "none",
      connection_count: 8,
      active_connections: 8,
      task_kind: "http",
      segments: [],
    },
    {
      id: "task-setup-004",
      url: "https://github.com/maobukeai/maobu-fetch/releases/download/v0.10.16/Maobu.Fetch_0.10.16_x64-setup.exe",
      file_name: "Maobu.Fetch_0.10.16_x64-setup.exe",
      destination: "D:\\Downloads\\Maobu.Fetch_0.10.16_x64-setup.exe",
      total_bytes: 5_410_652,
      downloaded_bytes: 5_410_652,
      speed: 0,
      eta_seconds: 0,
      status: "completed",
      created_at: now - 600_000,
      completed_at: now - 540_000,
      category: "apps",
      queue_position: 4,
      priority: 0,
      retry_count: 0,
      max_retries: 5,
      source: "extension",
      checksum_sha256: "b6a0c8f29e4a1f88f3a18d71c239a7a85100c910a9e33b2e9143dc70a5c8f201",
      headers: {},
      per_task_speed_limit: 0,
      collision_policy: "rename",
      completion_action: "none",
      connection_count: 4,
      active_connections: 0,
      task_kind: "http",
      segments: [],
    },
    {
      id: "task-node-005",
      url: "https://nodejs.org/dist/v24.14.0/node-v24.14.0-x64.msi",
      file_name: "node-v24.14.0-x64.msi",
      destination: "D:\\Downloads\\node-v24.14.0-x64.msi",
      total_bytes: 47_185_920,
      downloaded_bytes: 33_554_432,
      speed: 0,
      eta_seconds: 0,
      status: "paused",
      created_at: now - 900_000,
      category: "apps",
      queue_position: 5,
      priority: 0,
      retry_count: 0,
      max_retries: 5,
      source: "manual",
      headers: {},
      per_task_speed_limit: 0,
      collision_policy: "rename",
      completion_action: "none",
      connection_count: 8,
      active_connections: 0,
      task_kind: "http",
      segments: [],
    },
    {
      id: "task-kernel-006",
      url: "https://cdn.kernel.org/pub/linux/kernel/v6.x/linux-6.12.tar.xz",
      file_name: "linux-6.12.tar.xz",
      destination: "D:\\Downloads\\linux-6.12.tar.xz",
      total_bytes: 152_043_520,
      downloaded_bytes: 0,
      speed: 0,
      eta_seconds: 0,
      status: "scheduled",
      created_at: now - 400_000,
      scheduled_at: now + 3_600_000,
      category: "archives",
      queue_position: 6,
      priority: 0,
      retry_count: 0,
      max_retries: 5,
      source: "manual",
      headers: {},
      per_task_speed_limit: 0,
      collision_policy: "rename",
      completion_action: "none",
      connection_count: 8,
      active_connections: 0,
      task_kind: "http",
      segments: [],
    },
    // 超过 30 天归档阈值的历史任务（供历史视图演示）
    {
      id: "task-hist-007",
      url: "https://download.pytorch.org/whl/cu124/torch-2.6.0-cp312-win_amd64.whl",
      file_name: "torch-2.6.0+cu124-cp312-win_amd64.whl",
      destination: "D:\\Downloads\\torch-2.6.0+cu124-cp312-win_amd64.whl",
      total_bytes: 2_489_000_000,
      downloaded_bytes: 2_489_000_000,
      speed: 0,
      status: "completed",
      created_at: now - 38 * dayMs,
      completed_at: now - 38 * dayMs + 320_000,
      category: "archives",
      queue_position: 7,
      priority: 0,
      retry_count: 0,
      max_retries: 5,
      source: "extension",
      headers: {},
      per_task_speed_limit: 0,
      collision_policy: "rename",
      completion_action: "none",
      connection_count: 16,
      active_connections: 0,
      task_kind: "http",
      segments: [],
    },
  ];
}

export function buildMockTags() {
  return [
    { id: "tag-iso", name: "系统镜像", color: "#0067c0" },
    { id: "tag-4k", name: "4K 原盘", color: "#0f7b0f" },
    { id: "tag-sdk", name: "开发套件", color: "#7c3aed" },
  ];
}

export function buildMockTaskTags() {
  const [iso, k4, sdk] = buildMockTags();
  return {
    "task-ubuntu-001": [iso],
    "task-bt-arch-002": [iso],
    "task-bilibili-003": [k4],
    "task-setup-004": [sdk],
  };
}

export function buildMockQuickViews() {
  return [
    {
      id: "qv-active-fast",
      name: "高速镜像任务",
      filter: {
        statuses: ["downloading"],
        domain: "",
        dateFrom: null,
        dateTo: null,
        sizeMin: 524_288_000,
        sizeMax: null,
        tagIds: ["tag-iso"],
        sources: ["desktop", "extension"],
      },
    },
    {
      id: "qv-ext-capture",
      name: "浏览器接管",
      filter: {
        statuses: [],
        domain: "",
        dateFrom: null,
        dateTo: null,
        sizeMin: null,
        sizeMax: null,
        tagIds: [],
        sources: ["extension"],
      },
    },
  ];
}

export function buildMockToolStatus() {
  return {
    state: "installed",
    version: "yt-dlp 2026.07.04 · FFmpeg 8.1.2",
    downloaded_bytes: 127_930_232,
    total_bytes: 127_930_232,
    installed_bytes: 127_930_232,
    yt_dlp_available: true,
    ffmpeg_available: true,
    yt_dlp_version: "2026.07.04",
    ffmpeg_version: "8.1.2 essentials",
    yt_dlp_download_bytes: 18_202_192,
    ffmpeg_download_bytes: 109_728_040,
    yt_dlp_installed_bytes: 18_202_192,
    ffmpeg_installed_bytes: 109_728_040,
    yt_dlp_source: "app_data",
    ffmpeg_source: "app_data",
  };
}

export function buildMockPairing() {
  return {
    code: "849201",
    expires_in: 540,
    paired_extension: "chrome-extension://maobufetchmv3officialextension001",
  };
}

export function buildMockPlatforms() {
  return [
    {
      platform: "bilibili",
      level: "verified",
      notes: "支持 1080P/4K/8K 视频、Hi-Res 音轨分离混流、CC 字幕与封面提取；支持浏览器登录态同步。",
      last_tested_at: "2026-11-20",
      verification: { scope: "download", app_version: APP_VERSION, tool_version: "yt-dlp 2026.07.04", sample: "BV1xx411c7m9 (4K Dash)", result: "passed" },
    },
    {
      platform: "youtube",
      level: "verified",
      notes: "支持 4K/8K VP9/AV1 Dash 流、多语言字幕自动挂载及 FFmpeg 无损封装。",
      last_tested_at: "2026-11-20",
      verification: { scope: "download", app_version: APP_VERSION, tool_version: "yt-dlp 2026.07.04", sample: "4K HDR Dash + SRT", result: "passed" },
    },
    {
      platform: "douyin",
      level: "verified",
      notes: "支持网页链接与口令短链规范化、无水印高清视频与图集直采。",
      last_tested_at: "2026-11-18",
      verification: { scope: "download", app_version: APP_VERSION, tool_version: "native + yt-dlp", sample: "Douyin CDN 1080p", result: "passed" },
    },
    {
      platform: "xiaohongshu",
      level: "experimental",
      notes: "支持笔记高清无水印视频及 LivePhoto / 图集资源提取；受站点风控波动影响。",
      last_tested_at: "2026-11-15",
      verification: { scope: "metadata", app_version: APP_VERSION, tool_version: "yt-dlp 2026.07.04", sample: "Explore Note Media", result: "passed" },
    },
    {
      platform: "baidupan",
      level: "experimental",
      notes: "支持分享链接解析与文件树多选；支持本地浏览器登录态 Cookie 一键同步。",
      last_tested_at: "2026-11-14",
      verification: { scope: "metadata", app_version: APP_VERSION, tool_version: "native bridge", sample: "Share Tree + Resolve", result: "passed" },
    },
    {
      platform: "quark",
      level: "experimental",
      notes: "支持夸克公开分享浏览与目录勾选批量下载，登录态凭据本地 DPAPI 加密保存。",
      last_tested_at: "2026-11-14",
      verification: { scope: "metadata", app_version: APP_VERSION, tool_version: "native bridge", sample: "Quark Share Dir", result: "passed" },
    },
    {
      platform: "pikpak",
      level: "experimental",
      notes: "支持免登录公开分享解析，直链过期后支持自动重新刷新断点续传。",
      last_tested_at: "2026-11-12",
      verification: { scope: "download", app_version: APP_VERSION, tool_version: "native bridge", sample: "PikPak Auto-Refresh", result: "passed" },
    },
    {
      platform: "twitter",
      level: "verified",
      notes: "支持 X/Twitter 原图、GIF 与最高码率 MP4 视频流直接提取。",
      last_tested_at: "2026-11-16",
      verification: { scope: "download", app_version: APP_VERSION, tool_version: "yt-dlp 2026.07.04", sample: "X 1080p MP4", result: "passed" },
    },
  ];
}

export function buildMockFileAssocs() {
  return [
    { extension: "mp4", category: "video", is_associated: true },
    { extension: "mkv", category: "video", is_associated: true },
    { extension: "webm", category: "video", is_associated: true },
    { extension: "mov", category: "video", is_associated: false },
    { extension: "png", category: "image", is_associated: true },
    { extension: "jpg", category: "image", is_associated: true },
    { extension: "webp", category: "image", is_associated: true },
    { extension: "avif", category: "image", is_associated: false },
  ];
}

export function buildMockAppInfo() {
  return {
    version: APP_VERSION,
    portable_mode: false,
    data_dir: "D:\\MaobuFetch\\Data",
  };
}

export function buildGalleryImages() {
  const makeSvgDataUrl = (title, accent, accent2, bars) => {
    const svg = `<svg xmlns="http://www.w3.org/2000/svg" width="1280" height="800" viewBox="0 0 1280 800">
      <defs>
        <linearGradient id="bg" x1="0" y1="0" x2="1" y2="1">
          <stop offset="0%" stop-color="#141821"/>
          <stop offset="100%" stop-color="#1c2230"/>
        </linearGradient>
      </defs>
      <rect width="1280" height="800" fill="url(#bg)"/>
      <g stroke="rgba(255,255,255,0.06)" stroke-width="1">
        <path d="M0 160H1280M0 320H1280M0 480H1280M0 640H1280M256 0V800M512 0V800M768 0V800M1024 0V800"/>
      </g>
      <rect x="140" y="130" width="1000" height="540" rx="18" fill="#181e29" stroke="rgba(255,255,255,0.12)" stroke-width="1.5"/>
      <rect x="180" y="176" width="180" height="10" rx="5" fill="${accent}"/>
      <text x="180" y="242" fill="#f3f4f6" font-family="Segoe UI, Microsoft YaHei, sans-serif" font-size="36" font-weight="600">${title}</text>
      <text x="180" y="284" fill="#9ca3af" font-family="Consolas, monospace" font-size="18">Maobu Fetch · Local Engine Telemetry Snapshot</text>
      <g transform="translate(180, 340)">
        ${bars.map((h, i) => `<rect x="${i * 74}" y="${220 - h}" width="46" height="${h}" rx="6" fill="${i % 2 === 0 ? accent : accent2}" fill-opacity="0.9"/>`).join("")}
      </g>
      <rect x="820" y="340" width="270" height="220" rx="12" fill="rgba(255,255,255,0.03)" stroke="rgba(255,255,255,0.1)"/>
      <circle cx="955" cy="430" r="56" fill="none" stroke="${accent}" stroke-width="12" stroke-dasharray="280 360" stroke-linecap="round"/>
      <text x="955" y="440" text-anchor="middle" fill="#f9fafb" font-family="Consolas, monospace" font-size="26" font-weight="700">100%</text>
      <text x="955" y="525" text-anchor="middle" fill="#9ca3af" font-family="Segoe UI, sans-serif" font-size="15">SHA-256 VERIFIED</text>
    </svg>`;
    return `data:image/svg+xml;charset=utf-8,${encodeURIComponent(svg)}`;
  };

  return [
    {
      path: makeSvgDataUrl("HTTP 16-Channel Throughput", "#3b82f6", "#22c55e", [110, 148, 162, 188, 205, 196, 212, 220]),
      name: "throughput_benchmark_16ch.svg",
    },
    {
      path: makeSvgDataUrl("Rust librqbit Swarm Topology", "#10b981", "#3b82f6", [90, 130, 175, 160, 192, 210, 200, 184]),
      name: "librqbit_swarm_peers.svg",
    },
    {
      path: makeSvgDataUrl("Win11 Acrylic Surface Spec", "#6366f1", "#38bdf8", [140, 160, 145, 180, 195, 205, 190, 215]),
      name: "win11_surface_grid.svg",
    },
    {
      path: makeSvgDataUrl("FFmpeg Zero-Copy Muxer", "#f59e0b", "#3b82f6", [120, 155, 170, 185, 176, 198, 214, 208]),
      name: "ffmpeg_muxer_pipeline.svg",
    },
  ];
}

export function buildSelectionSampleLinks() {
  return [
    "https://releases.ubuntu.com/26.04/ubuntu-26.04-desktop-amd64.iso",
    "https://github.com/maobukeai/maobu-fetch/releases/download/v0.10.16/Maobu.Fetch_0.10.16_x64-setup.exe",
    "https://cdn.example.invalid/media/Windows_Design_Keynote_4K60.mp4",
    "https://cdn.example.invalid/audio/Lossless_Ambient_Track.flac",
    "https://cdn.example.invalid/docs/Win32_Architecture_Guide.pdf",
    "magnet:?xt=urn:btih:8a9c42e7b110f5e9c21d4839e8c33b4d0f12004a&dn=archlinux-2026.11.01-x86_64.iso",
    "https://cdn.example.invalid/assets/product_mockup_ui_v2.png",
  ];
}
