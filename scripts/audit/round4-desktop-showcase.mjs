import assert from "node:assert/strict";
import { existsSync } from "node:fs";
import { mkdir, mkdtemp, readFile, stat } from "node:fs/promises";
import http from "node:http";
import { tmpdir } from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import puppeteer from "puppeteer-core";
import { createAuditServer } from "./ui-server.mjs";

const ROOT = fileURLToPath(new URL("../../", import.meta.url));
const EXTENSION_SRC_DIR = path.join(ROOT, "extension", "src");
const SHOWCASE_DIR =
  process.env.MAOBU_SHOWCASE_DIR ||
  "C:\\Users\\20269\\.gemini\\antigravity\\brain\\add6aa88-9c84-4375-8a9c-729a5ef5aa7d\\showcase";

const SAMPLE_QUARK_URL = "https://pan.quark.cn/s/maobu2026demo?pwd=8888";

const MIME_TYPES = {
  ".html": "text/html; charset=utf-8",
  ".js": "text/javascript; charset=utf-8",
  ".css": "text/css; charset=utf-8",
  ".png": "image/png",
  ".svg": "image/svg+xml",
  ".json": "application/json; charset=utf-8",
  ".webp": "image/webp",
};

function findBrowserExecutable() {
  const executablePath = [
    process.env.MAOBU_AUDIT_BROWSER,
    "C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe",
    "C:/Program Files/Google/Chrome/Application/chrome.exe",
  ].find((candidate) => candidate && existsSync(candidate));
  assert.ok(executablePath, "需要已安装的 Chrome 或 Edge；测试不下载浏览器");
  return executablePath;
}

function buildShowcaseHarness() {
  return `<!doctype html><html lang="zh-CN"><head><meta charset="UTF-8"><link rel="icon" href="data:,"></head>
<body><div id="root"></div><script type="module">
import React from 'react';
import { createRoot } from 'react-dom/client';
import { mockIPC, mockWindows } from '@tauri-apps/api/mocks';
import App from '/src/App.tsx';
import { api } from '/src/api.ts';
import '/src/styles.css';
import '/src/styles/workspace-precision.css';
import '/src/styles/magnetic-switch.css';
import '/src/styles/details-structured.css';
import '/src/styles/new-task-composer.css';
import '/src/styles/modal-motion.css';
import '/src/styles/settings-fusion.css';
import '/src/styles/filter-precision.css';
import '/src/styles/modals-context-precision.css';
import '/src/styles/lan-drop-modal.css';
import '/src/styles/media-gallery.css';
import { installGlobalMagneticSwitch } from '/src/components/common/magnetic-switch/engine.ts';
import { installGlobalModalMotion } from '/src/components/common/modal-motion/engine.ts';

installGlobalMagneticSwitch();
installGlobalModalMotion();

const calls = [];
const clipboardWrites = [];

Object.defineProperty(navigator, 'clipboard', {
  configurable: true,
  value: {
    writeText: async (text) => {
      clipboardWrites.push(String(text));
    },
    readText: async () => '',
  },
});

const QUARK_SHARE_FIXTURE = {
  pwdId: 'maobu2026demo',
  title: '2026 纪录片与无损素材精选集',
  totalSize: 6_840_000_000,
  fileCount: 7,
  folderCount: 2,
  passCodeRequired: false,
  stoken: 'mock-stoken',
  files: [
    {
      id: 'qf-folder-1',
      name: '01-正片',
      kind: 'drive#folder',
      size: 0,
      path: '01-正片',
    },
    {
      id: 'qf-vid-1',
      name: 'EP01-极地航拍-4K-HDR.mkv',
      kind: 'drive#file',
      size: 2_680_000_000,
      path: '01-正片/EP01-极地航拍-4K-HDR.mkv',
      fileExtension: 'mkv',
      formatType: 'video/x-matroska',
    },
    {
      id: 'qf-vid-2',
      name: 'EP02-深海纪实-4K.mp4',
      kind: 'drive#file',
      size: 1_940_000_000,
      path: '01-正片/EP02-深海纪实-4K.mp4',
      fileExtension: 'mp4',
      formatType: 'video/mp4',
    },
    {
      id: 'qf-arc-1',
      name: 'LUT-调色预设与工程包.zip',
      kind: 'drive#file',
      size: 1_120_000_000,
      path: '02-工程素材/LUT-调色预设与工程包.zip',
      fileExtension: 'zip',
      formatType: 'application/zip',
    },
    {
      id: 'qf-arc-2',
      name: '分镜脚本归档.7z',
      kind: 'drive#file',
      size: 480_000_000,
      path: '02-工程素材/分镜脚本归档.7z',
      fileExtension: '7z',
      formatType: 'application/x-7z-compressed',
    },
    {
      id: 'qf-aud-1',
      name: '原声配乐母带-24bit.flac',
      kind: 'drive#file',
      size: 460_000_000,
      path: '02-工程素材/原声配乐母带-24bit.flac',
      fileExtension: 'flac',
      formatType: 'audio/flac',
    },
    {
      id: 'qf-img-1',
      name: '主视觉横版海报-8K.png',
      kind: 'drive#file',
      size: 142_000_000,
      path: '02-工程素材/主视觉横版海报-8K.png',
      fileExtension: 'png',
      formatType: 'image/png',
    },
    {
      id: 'qf-doc-1',
      name: '制作手记与授权说明.pdf',
      kind: 'drive#file',
      size: 18_000_000,
      path: '制作手记与授权说明.pdf',
      fileExtension: 'pdf',
      formatType: 'application/pdf',
    },
  ],
};

mockIPC((command, args) => {
  calls.push(['ipc', command, args]);
  if (command === 'plugin:window|inner_size' || command === 'plugin:window|outer_size') return { width: 1440, height: 900 };
  if (command === 'plugin:window|inner_position' || command === 'plugin:window|outer_position') return { x: 0, y: 0 };
  if (command === 'plugin:window|scale_factor') return 2;
  if (command.startsWith('plugin:window|')) return false;
  if (command === 'plugin:notification|register_listener') return 1;
  if (command === 'quark_inspect_share') return QUARK_SHARE_FIXTURE;
  return null;
}, { shouldMockEvents: true });
mockWindows('main');

// 为媒体画廊图片卡片提供离线本地 SVG 数据预览，避免 headless 环境访问 asset.localhost 触发网络错误
if (window.__TAURI_INTERNALS__) {
  const svgA = encodeURIComponent(
    '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 640 360">'
    + '<rect width="640" height="360" fill="#1e293b"/>'
    + '<path d="M0 270 L180 140 L330 235 L470 110 L640 250 L640 360 L0 360 Z" fill="#334155"/>'
    + '<path d="M0 300 L210 190 L380 280 L530 175 L640 270 L640 360 L0 360 Z" fill="#475569"/>'
    + '<circle cx="490" cy="78" r="32" fill="#f59e0b"/>'
    + '</svg>'
  );
  const svgB = encodeURIComponent(
    '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 640 360">'
    + '<rect width="640" height="360" fill="#0f172a"/>'
    + '<rect x="52" y="44" width="210" height="272" rx="14" fill="#1d4ed8"/>'
    + '<rect x="284" y="44" width="304" height="128" rx="14" fill="#0f766e"/>'
    + '<rect x="284" y="190" width="304" height="126" rx="14" fill="#334155"/>'
    + '<circle cx="157" cy="180" r="56" fill="#93c5fd"/>'
    + '</svg>'
  );
  window.__TAURI_INTERNALS__.convertFileSrc = (filePath) => {
    const lower = String(filePath || '').toLowerCase();
    if (lower.endsWith('.webp')) return 'data:image/svg+xml;charset=utf-8,' + svgA;
    if (lower.endsWith('.png')) return 'data:image/svg+xml;charset=utf-8,' + svgB;
    return '';
  };
}

const now = Date.now();
const HOUR = 3_600_000;
const DAY = 86_400_000;

const baseTask = (overrides) => ({
  id: 'task-base',
  url: 'https://cdn.example.com/file.bin',
  file_name: 'file.bin',
  destination: 'D:\\\\Downloads\\\\Maobu',
  total_bytes: 100_000_000,
  downloaded_bytes: 100_000_000,
  speed: 0,
  status: 'completed',
  created_at: now - DAY,
  completed_at: now - HOUR,
  category: 'other',
  queue_position: 0,
  priority: 0,
  retry_count: 0,
  max_retries: 3,
  source: 'desktop',
  headers: {},
  per_task_speed_limit: 0,
  collision_policy: 'rename',
  completion_action: 'none',
  connection_count: 8,
  active_connections: 0,
  segments: [],
  task_kind: 'http',
  ...overrides,
});

const tasks = [
  baseTask({
    id: 'task-dl-1',
    url: 'https://releases.ubuntu.com/24.04/ubuntu-24.04.2-desktop-amd64.iso',
    file_name: 'ubuntu-24.04.2-desktop-amd64.iso',
    total_bytes: 5_900_000_000,
    downloaded_bytes: 3_780_000_000,
    speed: 18_450_000,
    status: 'downloading',
    created_at: now - 15 * 60_000,
    completed_at: undefined,
    category: 'archives',
    source: 'extension',
    queue_position: 0,
    active_connections: 8,
  }),
  baseTask({
    id: 'task-dl-2',
    url: 'https://media.example.com/studio/4k-product-reel-master.mp4',
    file_name: '4k-product-reel-master.mp4',
    total_bytes: 1_840_000_000,
    downloaded_bytes: 940_000_000,
    speed: 8_920_000,
    status: 'downloading',
    created_at: now - 10 * 60_000,
    completed_at: undefined,
    category: 'video',
    source: 'desktop',
    queue_position: 1,
    active_connections: 8,
  }),
  baseTask({
    id: 'task-paused-1',
    url: 'https://cdn.example.com/kits/design-system-assets-v4.zip',
    file_name: 'design-system-assets-v4.zip',
    total_bytes: 680_000_000,
    downloaded_bytes: 295_000_000,
    speed: 0,
    status: 'paused',
    created_at: now - 35 * 60_000,
    completed_at: undefined,
    category: 'archives',
    source: 'extension',
    queue_position: 2,
  }),
  baseTask({
    id: 'task-failed-1',
    url: 'https://cdn.example.com/protected/release-notes-patch.zip',
    file_name: 'release-notes-patch.zip',
    total_bytes: 42_000_000,
    downloaded_bytes: 12_400_000,
    speed: 0,
    status: 'failed',
    error: 'HTTP 403 Forbidden: 链接鉴权已过期',
    created_at: now - 25 * 60_000,
    completed_at: undefined,
    category: 'archives',
    source: 'extension',
    queue_position: 3,
    retry_count: 3,
  }),
  baseTask({
    id: 'task-done-archive',
    url: 'https://cdn.example.com/releases/maobu-fetch-v0.10.31-x64.msi',
    file_name: 'maobu-fetch-v0.10.31-x64.msi',
    total_bytes: 24_800_000,
    downloaded_bytes: 24_800_000,
    status: 'completed',
    created_at: now - 2 * HOUR,
    completed_at: now - 40 * 60_000,
    category: 'archives',
    source: 'desktop',
    queue_position: 4,
  }),
  baseTask({
    id: 'task-vid-1',
    url: 'https://video.example.com/keynote-2026-hdr.mkv',
    file_name: 'keynote-2026-hdr.mkv',
    total_bytes: 2_420_000_000,
    downloaded_bytes: 2_420_000_000,
    status: 'completed',
    created_at: now - 3 * HOUR,
    completed_at: now - 1 * HOUR,
    category: 'video',
    source: 'desktop',
    queue_position: 5,
  }),
  baseTask({
    id: 'task-img-1',
    url: 'https://images.example.com/architecture-nordic-dawn.webp',
    file_name: 'architecture-nordic-dawn.webp',
    total_bytes: 18_400_000,
    downloaded_bytes: 18_400_000,
    status: 'completed',
    created_at: now - 4 * HOUR,
    completed_at: now - 2 * HOUR,
    category: 'images',
    source: 'desktop',
    queue_position: 6,
  }),
  baseTask({
    id: 'task-aud-1',
    url: 'https://audio.example.com/symphony-no9-lossless.flac',
    file_name: 'symphony-no9-lossless.flac',
    total_bytes: 512_000_000,
    downloaded_bytes: 512_000_000,
    status: 'completed',
    created_at: now - 5 * HOUR,
    completed_at: now - 3 * HOUR,
    category: 'audio',
    source: 'desktop',
    queue_position: 7,
  }),
  baseTask({
    id: 'task-vid-2',
    url: 'https://media.example.com/films/blender-open-movie-4k.mp4',
    file_name: 'blender-open-movie-4k.mp4',
    total_bytes: 1_380_000_000,
    downloaded_bytes: 1_380_000_000,
    status: 'completed',
    created_at: now - 6 * HOUR,
    completed_at: now - 5 * HOUR,
    category: 'video',
    source: 'desktop',
    queue_position: 8,
  }),
  baseTask({
    id: 'task-img-2',
    url: 'https://images.example.com/studio-poster-8k.png',
    file_name: 'studio-poster-8k.png',
    total_bytes: 32_600_000,
    downloaded_bytes: 32_600_000,
    status: 'completed',
    created_at: now - 9 * HOUR,
    completed_at: now - 8 * HOUR,
    category: 'images',
    source: 'desktop',
    queue_position: 9,
  }),
  baseTask({
    id: 'task-vid-3',
    url: 'https://video.example.com/cinematic-drone-reel.webm',
    file_name: 'cinematic-drone-reel.webm',
    total_bytes: 410_000_000,
    downloaded_bytes: 410_000_000,
    status: 'completed',
    created_at: now - 13 * HOUR,
    completed_at: now - 12 * HOUR,
    category: 'video',
    source: 'desktop',
    queue_position: 10,
  }),
  baseTask({
    id: 'task-aud-2',
    url: 'https://audio.example.com/ambient-focus-session.mp3',
    file_name: 'ambient-focus-session.mp3',
    total_bytes: 86_000_000,
    downloaded_bytes: 86_000_000,
    status: 'completed',
    created_at: now - 21 * HOUR,
    completed_at: now - 20 * HOUR,
    category: 'audio',
    source: 'desktop',
    queue_position: 11,
  }),
];

let settingsState = {
  download_dir: 'D:\\\\Downloads\\\\Maobu',
  concurrent_downloads: 3,
  connections_per_download: 8,
  speed_limit_kbps: 0,
  start_minimized: false,
  minimize_to_tray: true,
  close_to_tray: false,
  notifications: true,
  auto_start: true,
  theme: 'system',
  color_scheme: 'system',
  accent_color: 'blue',
  frosted_glass: false,
  scheduled_limit: null,
  bt_extra_trackers: '',
  language: 'zh-CN',
  intercept_browser_downloads: true,
  min_file_size_mb: 0,
  clipboard_monitor: false,
  proxy_mode: 'system',
  proxy_url: '',
  proxy_username: '',
  proxy_password: '',
  user_agent: 'MaobuFetch/0.10.31',
  default_collision_policy: 'rename',
  default_completion_action: 'none',
  max_retries: 3,
  retry_base_seconds: 2,
  auto_check_app_update: false,
};

const tagsState = [
  { id: 'tag-work', name: '工作素材', color: '#1d5bd6' },
  { id: 'tag-4k', name: '4K 归档', color: '#0f7b0f' },
];

const taskTagsState = {
  'task-dl-1': [tagsState[0]],
  'task-vid-1': [tagsState[1]],
};

let taskListener;
let settingListener;

api.list = async () => tasks;
api.settings = async () => ({ ...settingsState });
api.saveSettings = async (next) => {
  calls.push(['saveSettings', next]);
  settingsState = { ...settingsState, ...next };
  settingListener?.({ ...settingsState });
};
api.isSilentStartup = async () => false;
api.powerActionState = async () => ({ action: 'none', phase: 'idle', remaining_seconds: 0, target_count: 0 });
api.subscribe = async (fn) => { taskListener = fn; return []; };
api.subscribeSettings = async (fn) => { settingListener = fn; return () => {}; };
api.subscribeTaskNotification = async () => () => {};
api.subscribeMediaTools = async () => () => {};
api.tagList = async () => [...tagsState];
api.taskTagsListAll = async () => ({ ...taskTagsState });
api.taskTagsGet = async (taskId) => [...(taskTagsState[taskId] || [])];
api.savedViewList = async () => [];
api.categoryRuleList = async () => [];
api.filenameCleanupRuleList = async () => [];
api.presetList = async () => [];
api.urlHistoryList = async () => [];
api.toolStatus = async () => ({
  state: 'installed',
  version: '2026.08.01',
  downloaded_bytes: 0,
  total_bytes: 0,
  installed_bytes: 0,
  yt_dlp_available: true,
  ffmpeg_available: true,
  yt_dlp_version: '2026.08.01',
  ffmpeg_version: '7.1',
  yt_dlp_download_bytes: 0,
  ffmpeg_download_bytes: 0,
  yt_dlp_installed_bytes: 0,
  ffmpeg_installed_bytes: 0,
});
api.precheck = async (req) => ({
  original_url: req?.url || '',
  final_url: req?.url || '',
  redirect_chain: [],
  file_name: 'file.bin',
  file_size: 100_000_000,
  accepts_ranges: true,
  content_type: 'application/octet-stream',
  suggested_connections: 8,
  supports_resume: true,
  target_directory: 'D:\\\\Downloads\\\\Maobu',
  available_disk_bytes: 256_000_000_000,
  required_disk_bytes: 100_000_000,
  disk_ok: true,
  conflicts: [],
  warnings: [],
});
api.duplicateCheck = async () => ({ matches: [] });
api.getWaitReason = async () => ({ reason: 'unknown' });
api.getSpeedHistory = async () => [4_200_000, 9_800_000, 14_600_000, 18_450_000];
api.diagnose = async (taskId) => {
  calls.push(['diagnose', taskId]);
  if (taskId === 'task-failed-1') {
    return {
      category: 'auth-expired',
      title: '鉴权签名已失效（HTTP 403）',
      description: '下载地址的临时令牌已过期，请刷新来源页面重新获取有效直链，或检查代理配置 http://alice:proxyPass99@127.0.0.1:7890。',
      suggested_actions: [
        { action_id: 'refetch_url', label: '刷新下载链接' },
        { action_id: 'retry', label: '重试任务' },
      ],
      raw_error_redacted: [
        'GET https://cdn.example.com/protected/release-notes-patch.zip?token=SUPER_SECRET_QTOKEN&sig=deadbeef999 -> 403 Forbidden',
        'Cookie: session_id=SECRET_COOKIE_XYZ; uid=42',
        'Authorization: Bearer SECRET_BEARER_TOKEN_777',
        'Proxy-Authorization: Basic c2VjcmV0OnBhc3M=',
        'proxy=http://alice:proxyPass99@127.0.0.1:7890',
      ].join('\\n'),
    };
  }
  return null;
};
api.quarkInspectShare = async (params) => {
  calls.push(['quarkInspectShare', params]);
  return QUARK_SHARE_FIXTURE;
};
api.openFile = async (id) => { calls.push(['openFile', id]); };
api.openFolder = async (id) => { calls.push(['openFolder', id]); };
api.openMediaPlayer = async (id) => { calls.push(['openMediaPlayer', id]); };
api.openImageViewer = async (id) => { calls.push(['openImageViewer', id]); };
api.action = async (id, action) => { calls.push(['action', id, action]); };
api.bulkAction = async (ids, action) => { calls.push(['bulkAction', ids, action]); };
api.pairing = async () => ({ code: '284916' });
api.cacheInspect = async () => ({ total_bytes: 12_800_000, file_count: 14 });
api.appInfo = async () => ({
  version: '0.10.31',
  data_dir: 'C:\\\\Users\\\\Demo\\\\AppData\\\\Roaming\\\\app.lumaget.desktop',
  download_dir: 'D:\\\\Downloads\\\\Maobu',
});
api.fileAssocStatus = async () => ({ magnet: true, torrent: true });
api.taskTemplateList = async () => [];
api.mediaCredentialList = async () => [];
api.platformNamingTemplateList = async () => [];
api.platformCompatList = async () => [];
api.checkExtensionCompat = async () => ({ compatible: true, desktop_version: '0.10.31', extension_version: '0.10.31' });

window.__r4 = {
  calls,
  clipboardWrites,
  updateTask: (task) => taskListener?.({ task }),
};

createRoot(document.getElementById('root')).render(React.createElement(App));
</script></body></html>`;
}

async function createExtensionStaticServer(rootDir) {
  const server = http.createServer(async (req, res) => {
    try {
      const urlPath = (req.url || "/").split("?")[0].split("#")[0];
      if (urlPath === "/favicon.ico") {
        res.statusCode = 204;
        res.end();
        return;
      }
      const rel = urlPath.replace(/^\/+/, "");
      const fullPath = path.resolve(rootDir, rel);
      if (!fullPath.startsWith(path.resolve(rootDir))) {
        res.statusCode = 403;
        res.end("Forbidden");
        return;
      }
      const data = await readFile(fullPath);
      const ext = path.extname(fullPath).toLowerCase();
      res.setHeader("Content-Type", MIME_TYPES[ext] || "application/octet-stream");
      res.end(data);
    } catch {
      res.statusCode = 404;
      res.end("Not Found");
    }
  });
  await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
  const { port } = server.address();
  return {
    baseUrl: `http://127.0.0.1:${port}`,
    close: () => new Promise((resolve) => server.close(resolve)),
  };
}

async function assertNoOverflow(page, label) {
  const metrics = await page.evaluate(() => ({
    scrollWidth: document.documentElement.scrollWidth,
    innerWidth: window.innerWidth,
  }));
  assert.ok(
    metrics.scrollWidth <= metrics.innerWidth,
    `${label}: horizontal overflow detected (${metrics.scrollWidth} > ${metrics.innerWidth})`
  );
}

async function captureShot(page, fileName, minBytes = 5000) {
  const fullPath = path.join(SHOWCASE_DIR, fileName);
  await page.screenshot({ path: fullPath });
  const info = await stat(fullPath);
  assert.ok(
    info.size >= minBytes,
    `${fileName}: screenshot unexpectedly small (${info.size} bytes)`
  );
  return { fileName, fullPath, bytes: info.size };
}

async function waitAppReady(page, url, theme) {
  await page.setViewport({ width: 1440, height: 900, deviceScaleFactor: 2 });
  await page.emulateMediaFeatures([{ name: "prefers-color-scheme", value: theme }]);
  await page.goto(url, { waitUntil: "networkidle0" });
  await page.waitForSelector(".task-row");
  await page.waitForSelector("#splash-screen", { hidden: true });
  await page.waitForFunction(
    (expected) => document.documentElement.dataset.theme === expected,
    {},
    theme
  );
}

async function verifyMediaGallery(page, baseUrl, record, shots) {
  // 1. Dark mode: enter gallery via sidebar nav [data-nav-view="gallery"]
  await waitAppReady(page, baseUrl, "dark");
  await page.click('[data-nav-view="gallery"]');
  await page.waitForSelector('.mg-pane[data-view="gallery"]');
  await page.waitForSelector(".mg-card");

  // Verify completed Video / Image / Audio cards (7 completed media tasks total; downloading/archive excluded)
  const cardKinds = await page.$$eval(".mg-card", (cards) =>
    cards.map((card) => ({
      id: card.getAttribute("data-gallery-task-id"),
      kind: card.getAttribute("data-media-kind"),
    }))
  );
  assert.equal(cardKinds.length, 7, `Gallery should show 7 completed media items, got ${cardKinds.length}`);
  assert.equal(cardKinds.filter((c) => c.kind === "video").length, 3, "Gallery should render 3 completed video cards");
  assert.equal(cardKinds.filter((c) => c.kind === "image").length, 2, "Gallery should render 2 completed image cards");
  assert.equal(cardKinds.filter((c) => c.kind === "audio").length, 2, "Gallery should render 2 completed audio cards");
  assert.ok(
    !cardKinds.some((c) => c.id === "task-dl-2" || c.id === "task-done-archive"),
    "Gallery must exclude in-progress media and non-media completed tasks"
  );

  // Verify telemetry badge
  const telemetryAll = await page.$eval(".mg-telemetry", (el) => el.textContent?.trim() || "");
  assert.ok(telemetryAll.includes("7"), `Telemetry badge should include total count 7, got '${telemetryAll}'`);

  // Verify kind filter pills (全部 / 视频 / 图片 / 音频)
  const pillCounts = await page.$$eval(".mg-pill", (pills) =>
    pills.map((p) => ({
      text: p.textContent?.trim() || "",
      selected: p.getAttribute("aria-selected"),
    }))
  );
  assert.equal(pillCounts.length, 4, "Gallery should render 4 kind filter pills");
  assert.equal(pillCounts[0].selected, "true", "All kind pill should be selected initially");

  // Click 视频 pill (2nd pill)
  await page.click(".mg-pill:nth-of-type(2)");
  const videoCountAfterFilter = await page.$$eval(".mg-card", (cards) => cards.length);
  const videoPillSelected = await page.$eval(".mg-pill:nth-of-type(2)", (el) => el.getAttribute("aria-selected"));
  assert.equal(videoCountAfterFilter, 3, "Video filter pill should show 3 video cards");
  assert.equal(videoPillSelected, "true", "Video filter pill should set aria-selected='true'");

  // Click 音频 pill (4th pill)
  await page.click(".mg-pill:nth-of-type(4)");
  const audioCountAfterFilter = await page.$$eval(".mg-card", (cards) => cards.length);
  assert.equal(audioCountAfterFilter, 2, "Audio filter pill should show 2 audio cards");

  // Return to 全部 pill
  await page.click(".mg-pill:nth-of-type(1)");
  assert.equal(await page.$$eval(".mg-card", (c) => c.length), 7, "All pill should restore 7 media cards");

  // Verify sort toggle (最新 -> 名称 -> 大小)
  const newestFirstId = await page.$eval(".mg-card", (el) => el.getAttribute("data-gallery-task-id"));
  assert.equal(newestFirstId, "task-vid-1", "Newest sort should place most recently completed media first");

  await page.click(".mg-sort-btn:nth-of-type(2)"); // 名称
  const nameSortSelected = await page.$eval(".mg-sort-btn:nth-of-type(2)", (el) => el.getAttribute("aria-selected"));
  assert.equal(nameSortSelected, "true", "Name sort button should set aria-selected='true'");
  const nameFirstId = await page.$eval(".mg-card", (el) => el.getAttribute("data-gallery-task-id"));
  assert.equal(nameFirstId, "task-aud-2", "Name sort should place ambient-focus-session.mp3 first");

  await page.click(".mg-sort-btn:nth-of-type(3)"); // 大小
  const sizeFirstId = await page.$eval(".mg-card", (el) => el.getAttribute("data-gallery-task-id"));
  assert.equal(sizeFirstId, "task-vid-1", "Size sort should place 2.42 GB keynote-2026-hdr.mkv first");

  // Return to 最新 sort
  await page.click(".mg-sort-btn:nth-of-type(1)");

  // Verify live search integration
  await page.type(".search-box input", "nordic");
  await page.waitForFunction(() => document.querySelectorAll(".mg-card").length === 1);
  const searchedCardId = await page.$eval(".mg-card", (el) => el.getAttribute("data-gallery-task-id"));
  assert.equal(searchedCardId, "task-img-1", "Live search for 'nordic' should narrow gallery to architecture-nordic-dawn.webp");
  await page.click('.search-box button[aria-label]');
  await page.waitForFunction(() => document.querySelectorAll(".mg-card").length === 7);

  // Verify hover quick actions on first card (play/view, open folder, details, send to phone)
  await page.hover('.mg-card[data-gallery-task-id="task-vid-1"]');
  const actionCount = await page.$$eval(
    '.mg-card[data-gallery-task-id="task-vid-1"] .mg-card-actions .mg-action-btn',
    (btns) => btns.length
  );
  assert.equal(actionCount, 4, "MediaGalleryCard should expose 4 hover quick actions (play, folder, details, send to phone)");

  // Test toolbar [data-view-toggle="gallery"] switches back to list and returns to gallery cleanly
  await page.click('[data-view-toggle="gallery"]');
  await page.waitForSelector(".task-row");
  const togglePressedInList = await page.$eval('[data-view-toggle="gallery"]', (el) => el.getAttribute("aria-pressed"));
  assert.equal(togglePressedInList, "false", "View toggle should report aria-pressed='false' in list view");

  await page.click('[data-view-toggle="gallery"]');
  await page.waitForSelector('.mg-pane[data-view="gallery"]');
  const togglePressedInGallery = await page.$eval('[data-view-toggle="gallery"]', (el) => el.getAttribute("aria-pressed"));
  assert.equal(togglePressedInGallery, "true", "View toggle should report aria-pressed='true' in gallery view");

  // Hover first card so quick action bar shines in Dark screenshot
  await page.hover('.mg-card[data-gallery-task-id="task-vid-1"]');
  await assertNoOverflow(page, "media-gallery-dark");
  shots.push({
    ...(await captureShot(page, "r4-desktop-media-gallery-dark.png")),
    caption: "桌面端深色模式「媒体画廊」视图（视频/图片/音频卡片、类型筛选胶囊、排序切换、体量遥测与悬浮快捷操作）",
  });

  // 2. Light mode screenshot of Media Gallery
  await waitAppReady(page, baseUrl, "light");
  await page.click('[data-nav-view="gallery"]');
  await page.waitForSelector('.mg-pane[data-view="gallery"]');
  await page.waitForSelector(".mg-card");
  await page.hover('.mg-card[data-gallery-task-id="task-img-1"]');
  await assertNoOverflow(page, "media-gallery-light");
  shots.push({
    ...(await captureShot(page, "r4-desktop-media-gallery-light.png")),
    caption: "桌面端浅色模式「媒体画廊」视图（图片卡片预览、视频/音频卡片与顶部列表/画廊视图切换）",
  });

  record("MediaGalleryView (Light & Dark, nav/toolbar toggle, 4 kind pills, 3 sorts, telemetry, hover actions, live search)");
}

async function verifySmartFilterPresetsAndDomains(page, baseUrl, record, shots) {
  await waitAppReady(page, baseUrl, "dark");

  const initialRowCount = await page.$$eval(".task-row", (rows) => rows.length);
  assert.equal(initialRowCount, 12, `Expected 12 mock tasks initially, got ${initialRowCount}`);

  // Open AdvancedFilterPanel
  await page.click('.toolbar-actions button[aria-pressed][title*="筛选"]');
  await page.waitForSelector(".advanced-filter-panel");
  await page.waitForSelector(".af-presets-group");

  // Verify all 4 built-in 智能快筛 presets exist
  const smartLabels = await page.$$eval(".af-presets-group .af-smart-chip", (chips) =>
    chips.map((c) => c.textContent?.trim() || "")
  );
  assert.deepEqual(
    smartLabels,
    ["大文件 ≥100MB", "异常待处理", "扩展接管", "活动传输中"],
    `Expected 4 built-in smart presets, got ${JSON.stringify(smartLabels)}`
  );

  // Test toggling each preset ON -> verify aria-pressed & filtered count -> toggle OFF
  const expectedCounts = [
    { label: "大文件 ≥100MB", count: 7 },
    { label: "异常待处理", count: 1 },
    { label: "扩展接管", count: 3 },
    { label: "活动传输中", count: 2 },
  ];
  for (let idx = 0; idx < expectedCounts.length; idx += 1) {
    const { label, count } = expectedCounts[idx];
    const selector = `.af-presets-group .af-smart-chip:nth-child(${idx + 1})`;
    await page.click(selector);
    const pressedOn = await page.$eval(selector, (el) => el.getAttribute("aria-pressed"));
    assert.equal(pressedOn, "true", `Smart preset '${label}' should set aria-pressed='true'`);
    const rowsAfterOn = await page.$$eval(".task-row", (rows) => rows.length);
    assert.equal(rowsAfterOn, count, `Smart preset '${label}' should filter to ${count} tasks, got ${rowsAfterOn}`);

    await page.click(selector);
    const pressedOff = await page.$eval(selector, (el) => el.getAttribute("aria-pressed"));
    assert.equal(pressedOff, "false", `Smart preset '${label}' should toggle back to aria-pressed='false'`);
    const rowsAfterOff = await page.$$eval(".task-row", (rows) => rows.length);
    assert.equal(rowsAfterOff, 12, `Unchecking '${label}' should restore all 12 tasks`);
  }

  // Verify 1-click domains quick-chips & domain clear button
  const domainChips = await page.$$eval(".af-domain-chips .af-domain-chip", (chips) =>
    chips.map((c) => c.textContent?.trim() || "")
  );
  assert.ok(domainChips.length >= 4, `Expected >=4 domain quick-chips, got ${domainChips.length}`);
  assert.ok(domainChips.includes("cdn.example.com"), "Top domains should include cdn.example.com");

  // Click first domain chip (cdn.example.com has 3 tasks)
  await page.click(".af-domain-chips .af-domain-chip:nth-child(1)");
  const domainInputVal = await page.$eval(".af-domain-input", (el) => el.value);
  assert.equal(domainInputVal, domainChips[0], "Clicking a domain quick-chip should populate domain input");
  const domainChipPressed = await page.$eval(
    ".af-domain-chips .af-domain-chip:nth-child(1)",
    (el) => el.getAttribute("aria-pressed")
  );
  assert.equal(domainChipPressed, "true", "Active domain quick-chip should set aria-pressed='true'");
  const rowsByDomain = await page.$$eval(".task-row", (rows) => rows.length);
  assert.ok(rowsByDomain > 0 && rowsByDomain < 12, `Domain quick-chip should filter task rows, got ${rowsByDomain}`);

  // Click domain clear button (.af-input-clear)
  await page.waitForSelector(".af-input-clear");
  await page.click(".af-input-clear");
  const clearedDomain = await page.$eval(".af-domain-input", (el) => el.value);
  assert.equal(clearedDomain, "", "Clicking .af-input-clear should clear domain input");
  assert.equal(await page.$$eval(".task-row", (r) => r.length), 12, "Clearing domain should restore 12 tasks");

  // Activate '大文件 ≥100MB' + 'cdn.example.com' for crisp showcase showing smart preset + domain chip + clear button + match count
  await page.click(".af-presets-group .af-smart-chip:nth-child(1)");
  await page.click(".af-domain-chips .af-domain-chip:nth-child(1)");
  await page.waitForSelector(".af-input-clear");
  await assertNoOverflow(page, "smart-filter-dark");
  shots.push({
    ...(await captureShot(page, "r4-desktop-smart-filter-dark.png")),
    caption: "桌面端深色模式高级筛选面板（4 项「智能快筛」预设、一键常用域名胶囊与清空按钮实时过滤）",
  });

  record("AdvancedFilterPanel (4 智能快筛 presets aria-pressed + filtering, domain quick-chips + clear button)");
}

async function verifyCloudSharePicker(page, baseUrl, record, shots) {
  await waitAppReady(page, baseUrl, "light");

  // Open NewTaskDialog and paste mocked Quark share URL
  await page.click(".action-btn-primary");
  await page.waitForSelector(".dialog textarea");
  await page.focus(".dialog textarea");
  await page.$eval(
    ".dialog textarea",
    (el, value) => {
      const setter = Object.getOwnPropertyDescriptor(
        window.HTMLTextAreaElement.prototype,
        "value"
      ).set;
      setter.call(el, value);
      el.dispatchEvent(new Event("input", { bubbles: true }));
    },
    SAMPLE_QUARK_URL
  );

  // Wait for CloudSharePicker to populate from mocked quarkInspectShare
  await page.waitForSelector(".cloud-share-picker-container");
  await page.waitForSelector(".cloud-share-file-list label");

  // Verify dynamic file-type quick-filter pills
  const typePills = await page.$$eval('[aria-label="按文件类型筛选"] button', (btns) =>
    btns.map((b) => ({
      text: b.textContent?.trim() || "",
      pressed: b.getAttribute("aria-pressed"),
    }))
  );
  assert.ok(typePills.length >= 5, `Expected >=5 dynamic type pills (全部+视频+压缩包+图片+音频+文档), got ${typePills.length}`);
  assert.ok(typePills.some((p) => p.text.includes("视频")), "Type pills should include 视频");
  assert.ok(typePills.some((p) => p.text.includes("压缩包")), "Type pills should include 压缩包");

  // Click 视频 pill and verify list filters to 2 video files
  const clickedVideoPill = await page.$$eval('[aria-label="按文件类型筛选"] button', (btns) => {
    const target = btns.find((b) => (b.textContent || "").includes("视频"));
    if (!target) return false;
    target.click();
    return true;
  });
  assert.equal(clickedVideoPill, true, "Should click 视频 type pill");
  const videoRows = await page.$$eval(".cloud-share-file-list label", (labels) => labels.length);
  assert.equal(videoRows, 2, `Filtering by 视频 should show 2 files, got ${videoRows}`);

  // Switch back to 全部
  await page.click('[aria-label="按文件类型筛选"] button:nth-child(1)');
  assert.equal(await page.$$eval(".cloud-share-file-list label", (l) => l.length), 7, "全部 pill should show all 7 files");

  // Verify sort toggle (大小↓)
  const clickedSizeSort = await page.$$eval('[aria-label="文件排序方式"] button', (btns) => {
    const target = btns.find((b) => (b.textContent || "").includes("大小↓"));
    if (!target) return false;
    target.click();
    return true;
  });
  assert.equal(clickedSizeSort, true, "Should click 大小↓ sort button");
  const sizeSortPressed = await page.$$eval('[aria-label="文件排序方式"] button', (btns) => {
    const target = btns.find((b) => (b.textContent || "").includes("大小↓"));
    return target?.getAttribute("aria-pressed");
  });
  assert.equal(sizeSortPressed, "true", "大小↓ button should report aria-pressed='true'");
  const firstFileText = await page.$eval(".cloud-share-file-list label", (el) => el.textContent || "");
  assert.ok(
    firstFileText.includes("EP01-极地航拍-4K-HDR.mkv"),
    `Expected largest file first under 大小↓ sort, got '${firstFileText}'`
  );

  // Verify 反选 (Invert Selection) & summary text "已选 M / N 项 · 合计 X.X GB"
  const getCheckedCount = () =>
    page.$$eval('.cloud-share-file-list input[type="checkbox"]', (inputs) =>
      inputs.filter((i) => i.checked).length
    );

  // First uncheck 2 items so invert produces a non-trivial complement (5 -> 2 -> 5)
  await page.click(".cloud-share-file-list label:nth-child(6)");
  await page.click(".cloud-share-file-list label:nth-child(7)");
  const beforeInvert = await getCheckedCount();
  assert.equal(beforeInvert, 5, `Expected 5 checked items before invert, got ${beforeInvert}`);

  const clickedInvert = await page.$$eval(".cloud-share-picker-toolbar button", (btns) => {
    const target = btns.find((b) => (b.textContent || "").trim() === "反选");
    if (!target) return false;
    target.click();
    return true;
  });
  assert.equal(clickedInvert, true, "CloudSharePicker toolbar should render 反选 button");
  const afterInvert = await getCheckedCount();
  assert.equal(afterInvert, 2, `Invert Selection should flip 5 -> 2 checked items, got ${afterInvert}`);

  // Invert back to 5 / 7 (several GB) for rich summary showcase
  await page.$$eval(".cloud-share-picker-toolbar button", (btns) => {
    btns.find((b) => (b.textContent || "").trim() === "反选")?.click();
  });
  const finalChecked = await getCheckedCount();
  assert.equal(finalChecked, 5, "Second invert should restore 5 checked items");

  const toolbarText = await page.$eval(".cloud-share-picker-toolbar", (el) => el.textContent || "");
  assert.match(
    toolbarText,
    /已选\s*5\s*\/\s*7\s*项\s*·\s*合计\s*\d+(\.\d+)?\s*GB/,
    `Toolbar should show '已选 5 / 7 项 · 合计 X.X GB', got '${toolbarText}'`
  );

  await page.evaluate(() => {
    document.querySelector(".cloud-share-picker-container")?.scrollIntoView({ block: "nearest" });
  });
  await assertNoOverflow(page, "cloud-picker-light");
  shots.push({
    ...(await captureShot(page, "r4-desktop-cloud-picker-light.png")),
    caption: "桌面端浅色模式网盘分享选择器（夸克分享动态类型筛选胶囊、大小↓ 排序、反选与已选 5/7 项体积统计）",
  });

  record("CloudSharePicker (dynamic type filter pills, 大小↓ sort, 反选 invert selection, 已选 M/N 合计 GB summary)");
}

async function verifyTaskRowQuickOpenDiagnosisAndBackupModal(page, baseUrl, record, shots) {
  await waitAppReady(page, baseUrl, "light");

  // 1. Verify TaskRow completed quick-open button beside "..." without breaking row height or checkbox selection
  const rowMetrics = await page.evaluate(() => {
    const checkRow = (id) => {
      const row = document.querySelector(`.task-row[data-task-id="${id}"]`);
      const buttons = [...row.querySelectorAll(".action-cell .row-menu")];
      const rect = row.getBoundingClientRect();
      return {
        height: rect.height,
        buttonCount: buttons.length,
        firstTitle: buttons[0]?.getAttribute("title") || "",
      };
    };
    return {
      archive: checkRow("task-done-archive"),
      video: checkRow("task-vid-1"),
      image: checkRow("task-img-1"),
      paused: checkRow("task-paused-1"),
    };
  });

  assert.equal(rowMetrics.archive.buttonCount, 2, "Completed archive TaskRow should render quick-open + menu button");
  assert.equal(rowMetrics.archive.firstTitle, "打开所在文件夹", "Completed archive quick-open title should be 打开所在文件夹");
  assert.equal(rowMetrics.video.buttonCount, 2, "Completed video TaskRow should render quick-play + menu button");
  assert.equal(rowMetrics.video.firstTitle, "打开播放", "Completed video quick-open title should be 打开播放");
  assert.equal(rowMetrics.image.buttonCount, 2, "Completed image TaskRow should render quick-view + menu button");
  assert.equal(rowMetrics.image.firstTitle, "查看图片", "Completed image quick-open title should be 查看图片");
  assert.ok(
    Math.abs(rowMetrics.archive.height - rowMetrics.paused.height) <= 2 && rowMetrics.archive.height <= 46,
    `Quick-open button must not break TaskRow height (archive=${rowMetrics.archive.height}, paused=${rowMetrics.paused.height})`
  );

  // Clicking quick-open on archive calls api.openFolder and does not break checkbox selection
  await page.click('.task-row[data-task-id="task-done-archive"] .action-cell .row-menu:first-child');
  const openFolderCalled = await page.evaluate(() =>
    window.__r4.calls.some(([name, id]) => name === "openFolder" && id === "task-done-archive")
  );
  assert.equal(openFolderCalled, true, "Clicking quick-open on completed archive should call api.openFolder");

  await page.click('.task-row[data-task-id="task-done-archive"] label');
  const archiveChecked = await page.$eval(
    '.task-row[data-task-id="task-done-archive"] input[type="checkbox"]',
    (el) => el.checked
  );
  assert.equal(archiveChecked, true, "Checkbox selection on completed TaskRow must still work cleanly");

  // 2. Verify DiagnosisPanel on failed task copies a redacted report with ZERO secrets
  await page.click('.task-row[data-task-id="task-failed-1"] .name-cell');
  await page.waitForSelector('.task-row[data-task-id="task-failed-1"].selected');
  const detailsOpen = await page.$(".details-tabs");
  if (!detailsOpen) {
    await page.click(".details-toggle");
  }
  await page.waitForSelector(".details-tabs");
  await page.click('.details-tabs button[role="tab"]:nth-child(2)');
  await page.waitForSelector('button[aria-label="复制诊断报告"]');

  await page.click('button[aria-label="复制诊断报告"]');
  await page.waitForFunction(() => window.__r4.clipboardWrites.length > 0);
  const copiedBtnText = await page.$eval('button[aria-label="复制诊断报告"]', (el) => el.textContent?.trim() || "");
  assert.equal(copiedBtnText, "已复制", "Diagnosis copy button should show '已复制' feedback");

  const copiedReport = await page.evaluate(() => window.__r4.clipboardWrites.at(-1) || "");
  assert.ok(copiedReport.includes("task-failed-1"), "Copied diagnosis report should include taskId");
  assert.ok(copiedReport.includes("鉴权签名已失效"), "Copied diagnosis report should include error title");
  assert.ok(copiedReport.includes("[redacted]"), "Copied diagnosis report should contain redaction markers");
  for (const forbidden of [
    "SUPER_SECRET_QTOKEN",
    "deadbeef999",
    "SECRET_COOKIE_XYZ",
    "SECRET_BEARER_TOKEN_777",
    "c2VjcmV0OnBhc3M=",
    "proxyPass99",
    "?token=",
  ]) {
    assert.ok(
      !copiedReport.includes(forbidden),
      `Redacted diagnosis report leaked sensitive fragment '${forbidden}'`
    );
  }

  // 3. Verify upgraded Win11 BackupRestoreModal (Settings -> 高级 -> 创建完整备份)
  await page.click(".nav-settings");
  await page.waitForSelector(".settings-nav-list");
  const clickedAdvanced = await page.$$eval(".settings-nav-list button", (btns) => {
    const target = btns.find((b) => (b.textContent || "").trim() === "高级");
    if (!target) return false;
    target.click();
    return true;
  });
  assert.equal(clickedAdvanced, true, "Settings sidebar should render 高级 section");

  await page.waitForSelector('[data-settings-anchor="advanced-backup"]');
  const clickedBackup = await page.$$eval('[data-settings-anchor="advanced-backup"] button', (btns) => {
    const target = btns.find((b) => (b.textContent || "").includes("创建完整备份") || (b.textContent || "").includes("创建备份"));
    if (!target) return false;
    target.click();
    return true;
  });
  assert.equal(clickedBackup, true, "Advanced settings should render 创建备份 button");

  // Modal renders inside <Modal> with .lm-dialog
  await page.waitForSelector(".dialog.lm-dialog");
  const modalTitle = await page.$eval(".dialog.lm-dialog .dialog-header h2, .dialog.lm-dialog h2", (el) => el.textContent?.trim() || "");
  assert.equal(modalTitle, "创建完整备份", `Backup modal title should be '创建完整备份', got '${modalTitle}'`);

  // Check "包含认证信息" checkbox
  await page.click('.dialog.lm-dialog .lm-check input[type="checkbox"]');
  await page.waitForSelector('button[aria-label="显示加密密码"]');

  const pwdInputs = await page.$$(".dialog.lm-dialog .lm-input");
  assert.equal(pwdInputs.length, 2, "Encrypted backup should show 加密密码 and 确认密码 inputs");
  assert.equal(
    await page.$eval(".dialog.lm-dialog .lm-input", (el) => el.type),
    "password",
    "Password input should start masked (type='password')"
  );

  // Type password and toggle eye icon -> verify type changes to text & aria-pressed="true"
  await pwdInputs[0].type("MaobuVault#2026");
  await page.click('button[aria-label="显示加密密码"]');
  const pwdTypeAfterToggle = await page.$eval(".dialog.lm-dialog .lm-input", (el) => el.type);
  const eyeAriaPressed = await page.$eval('button[aria-label="隐藏加密密码"]', (el) => el.getAttribute("aria-pressed"));
  assert.equal(pwdTypeAfterToggle, "text", "Eye toggle should reveal password input (type='text')");
  assert.equal(eyeAriaPressed, "true", "Eye toggle should set aria-pressed='true' when revealed");

  // Type mismatched confirm password -> verify .lm-error[role="alert"] + disabled export button
  await pwdInputs[1].type("MaobuVault#WRONG");
  await page.waitForSelector('.dialog.lm-dialog .lm-error[role="alert"]');
  const mismatchText = await page.$eval('.dialog.lm-dialog .lm-error[role="alert"]', (el) => el.textContent?.trim() || "");
  assert.ok(
    mismatchText.includes("两次输入的密码不一致"),
    `Expected mismatch validation message, got '${mismatchText}'`
  );
  const exportDisabled = await page.$eval(".dialog.lm-dialog .dialog-actions button.primary", (el) => el.disabled);
  assert.equal(exportDisabled, true, "Export backup button must be disabled when passwords mismatch");

  await assertNoOverflow(page, "backup-and-diag-light");
  shots.push({
    ...(await captureShot(page, "r4-desktop-backup-and-diag-light.png")),
    caption: "桌面端浅色模式 Win11 风格加密备份弹窗（密码明文切换与确认密码不一致拦截；同套件已校验任务行快捷打开与脱敏诊断报告复制）",
  });

  record("TaskRow quick-open (compact height + checkbox) + DiagnosisPanel redacted copy (0 secrets) + Win11 BackupRestoreModal (eye toggle + mismatch guard)");
}

async function verifyExtensionFocusAndRescue(browser, extBaseUrl, record, shots) {
  const popupPage = await browser.newPage();
  const popupErrors = [];
  popupPage.on("pageerror", (err) => popupErrors.push(err.message));
  popupPage.on("console", (msg) => {
    if (msg.type() === "error") popupErrors.push(msg.text());
  });

  await popupPage.setViewport({ width: 360, height: 820, deviceScaleFactor: 2 });
  await popupPage.emulateMediaFeatures([{ name: "prefers-color-scheme", value: "dark" }]);
  await popupPage.evaluateOnNewDocument(() => {
    const sentMessages = [];
    const tasks = [
      {
        id: "ext-t1",
        file_name: "ubuntu-24.04.2-desktop-amd64.iso",
        url: "https://releases.ubuntu.com/24.04/ubuntu-24.04.2-desktop-amd64.iso",
        status: "downloading",
        downloaded_bytes: 2_400_000_000,
        total_bytes: 5_900_000_000,
        progress: 0.41,
        speed: 14_500_000,
      },
      {
        id: "ext-t2",
        file_name: "design-system-assets-v4.zip",
        url: "https://cdn.example.com/kits/design-system-assets-v4.zip",
        status: "paused",
        downloaded_bytes: 295_000_000,
        total_bytes: 680_000_000,
        progress: 0.43,
        speed: 0,
      },
    ];
    const now = Date.now();
    const localStore = {
      intercept: true,
      minSizeMb: 5,
      takeoverMode: "auto",
      autoDelayMs: 0,
      interceptMagnet: true,
      mediaQuality: "best",
      subtitlePref: "all",
      siteChoices: {},
      fabHiddenHosts: [],
      ignoredList: [
        {
          url: "blob:https://app.example.com/local-canvas-export",
          filename: "canvas-export.png",
          size: 420_000,
          reason: "unsupported-protocol",
          timestamp: now - 180_000,
        },
        {
          url: "https://cdn.example.com/releases/sdk-docs-2026.tar.gz",
          filename: "sdk-docs-2026.tar.gz",
          referrer: "https://cdn.example.com/releases/",
          size: 3_800_000,
          reason: "below-min-size",
          timestamp: now - 120_000,
        },
        {
          url: "https://files.example.org/packs/ui-icons-pro.zip",
          filename: "ui-icons-pro.zip",
          referrer: "https://files.example.org/packs/",
          size: 4_600_000,
          reason: "below-min-size",
          timestamp: now - 45_000,
        },
      ],
    };
    const sessionStore = {
      "media:101": [
        {
          url: "https://media.example.com/clips/product-demo-4k.mp4",
          name: "product-demo-4k.mp4",
          type: "video/mp4 · 1080p",
        },
      ],
    };
    window.__extSent = sentMessages;
    window.chrome = {
      tabs: {
        query: async () => [{ id: 101, url: "https://cdn.example.com/releases/" }],
        create: async () => ({}),
      },
      storage: {
        local: {
          get: async (keys) => {
            if (typeof keys === "string") return { [keys]: localStore[keys] };
            const out = {};
            for (const k of keys || Object.keys(localStore)) out[k] = localStore[k];
            return out;
          },
          set: async (patch) => Object.assign(localStore, patch),
          remove: async (keys) => {
            const list = Array.isArray(keys) ? keys : [keys];
            for (const k of list) delete localStore[k];
          },
        },
        session: {
          get: async (key) => ({ [key]: sessionStore[key] }),
        },
      },
      cookies: { getAll: async () => [] },
      runtime: {
        getManifest: () => ({ version: "0.10.31" }),
        reload: () => {},
        openOptionsPage: async () => {},
        sendMessage: (payload, cb) => {
          sentMessages.push(payload);
          const respond = (val) => cb?.(val);
          if (payload?.type === "health") {
            return respond({ ok: true, paired: true, version: "0.10.31" });
          }
          if (payload?.type === "recent-tasks") {
            return respond({ ok: true, result: { tasks } });
          }
          if (payload?.type === "sniffed-media") {
            return respond({ ok: true, enabled: false, items: [] });
          }
          if (payload?.type === "focus-desktop") {
            return respond({ ok: true });
          }
          if (payload?.type === "send") {
            return respond({ ok: true });
          }
          if (payload?.type === "task-action") {
            return respond({ ok: true, result: { success: true } });
          }
          return respond({ ok: true });
        },
      },
    };
  });

  await popupPage.goto(`${extBaseUrl}/popup.html`, { waitUntil: "networkidle0" });
  await popupPage.waitForFunction(() =>
    (document.getElementById("connection")?.textContent || "").includes("已连接")
  );
  await popupPage.waitForFunction(
    () => !document.getElementById("diagBox")?.classList.contains("hidden")
  );

  // Verify #focusDesktop button exists and sends { type: "focus-desktop" }
  const focusBtnVisible = await popupPage.$eval("#focusDesktop", (el) => {
    const r = el.getBoundingClientRect();
    return r.width > 0 && r.height > 0;
  });
  assert.equal(focusBtnVisible, true, "#focusDesktop button should be visible in popup header");

  await popupPage.click("#focusDesktop");
  await popupPage.waitForFunction(() =>
    window.__extSent.some((msg) => msg?.type === "focus-desktop")
  );
  const focusStatusMsg = await popupPage.$eval("#message", (el) => el.textContent?.trim() || "");
  assert.ok(
    focusStatusMsg.includes("已唤起猫步下载器主界面"),
    `Expected focus status message, got '${focusStatusMsg}'`
  );

  // Verify #resendAllIgnored ("全部补发") is visible when >=2 valid HTTP ignored entries exist
  const resendAllInfo = await popupPage.$eval("#resendAllIgnored", (el) => ({
    hidden: el.classList.contains("hidden"),
    text: el.textContent?.trim() || "",
  }));
  assert.equal(resendAllInfo.hidden, false, "#resendAllIgnored should be visible with >=2 valid HTTP ignored entries");
  assert.equal(resendAllInfo.text, "全部补发", `#resendAllIgnored text should be '全部补发', got '${resendAllInfo.text}'`);

  // Click #resendAllIgnored and verify sequential sends for ONLY valid HTTP entries (2 sends, blob: skipped)
  await popupPage.click("#resendAllIgnored");
  await popupPage.waitForFunction(() =>
    window.__extSent.filter((msg) => msg?.type === "send").length === 2
  );
  const sentUrls = await popupPage.evaluate(() =>
    window.__extSent.filter((msg) => msg?.type === "send").map((msg) => msg.url)
  );
  assert.deepEqual(
    sentUrls,
    [
      "https://files.example.org/packs/ui-icons-pro.zip",
      "https://cdn.example.com/releases/sdk-docs-2026.tar.gz",
    ],
    `#resendAllIgnored should send the 2 valid HTTP entries in reverse-chronological order, got ${JSON.stringify(sentUrls)}`
  );
  const rescueStatusMsg = await popupPage.$eval("#message", (el) => el.textContent?.trim() || "");
  assert.ok(
    rescueStatusMsg.includes("已补发 2 条下载到猫步下载器"),
    `Expected batch rescue status message, got '${rescueStatusMsg}'`
  );

  await assertNoOverflow(popupPage, "extension-focus-and-rescue-dark-360px");
  shots.push({
    ...(await captureShot(popupPage, "r4-extension-focus-and-rescue-dark.png")),
    caption: "浏览器扩展弹窗深色模式（360px 零溢出、顶栏 #focusDesktop 唤起主界面与放行历史 #resendAllIgnored 全部补发）",
  });
  assert.deepEqual(popupErrors, [], "Extension popup should have 0 console/page errors");
  await popupPage.close();

  record("Extension popup (360px dark, 0 overflow, #focusDesktop focus-desktop IPC, #resendAllIgnored sequential HTTP rescue)");
}

async function main() {
  await mkdir(SHOWCASE_DIR, { recursive: true });
  const cacheOutput = await mkdtemp(path.join(tmpdir(), "maobu-round4-showcase-"));
  const executablePath = findBrowserExecutable();
  const auditServer = await createAuditServer(cacheOutput, {
    "/__round4_showcase.html": buildShowcaseHarness(),
  });
  const extServer = await createExtensionStaticServer(EXTENSION_SRC_DIR);

  const results = [];
  const shots = [];
  const record = (name) => {
    results.push({ name, passed: true });
    console.log("PASS", name);
  };

  let browser;
  try {
    await auditServer.listen();
    const port = auditServer.httpServer.address().port;
    const baseUrl = `http://127.0.0.1:${port}/__round4_showcase.html`;

    browser = await puppeteer.launch({
      executablePath,
      headless: true,
      pipe: true,
      timeout: 120000,
    });

    const page = await browser.newPage();
    page.setDefaultNavigationTimeout(120000);
    page.setDefaultTimeout(60000);

    const desktopErrors = [];
    page.on("pageerror", (error) => {
      desktopErrors.push(`pageerror: ${error.message}`);
      console.error("Page error:", error.message);
    });
    page.on("console", (msg) => {
      if (msg.type() === "error") {
        desktopErrors.push(`console.error: ${msg.text()}`);
        console.error("Console error:", msg.text());
      }
    });

    await verifyMediaGallery(page, baseUrl, record, shots);
    await verifySmartFilterPresetsAndDomains(page, baseUrl, record, shots);
    await verifyCloudSharePicker(page, baseUrl, record, shots);
    await verifyTaskRowQuickOpenDiagnosisAndBackupModal(page, baseUrl, record, shots);

    assert.deepEqual(desktopErrors, [], "Desktop Round 4 showcase should produce 0 page/console errors");
    await page.close();

    await verifyExtensionFocusAndRescue(browser, extServer.baseUrl, record, shots);

    console.log(`\nALL ${results.length}/${results.length} ROUND-4 SHOWCASE CHECKS PASSED`);
    for (const shot of shots) {
      console.log(`Screenshot: ${shot.fullPath} (${shot.bytes} bytes) | ${shot.caption}`);
    }
  } finally {
    if (browser) await browser.close();
    await extServer.close();
    await auditServer.close();
  }
}

await main();
