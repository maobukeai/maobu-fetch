import assert from "node:assert/strict";
import { existsSync } from "node:fs";
import { mkdir, mkdtemp, stat } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import puppeteer from "puppeteer-core";
import { createAuditServer } from "./ui-server.mjs";

const SHOWCASE_DIR =
  process.env.MAOBU_SHOWCASE_DIR ||
  "C:\\Users\\20269\\.gemini\\antigravity\\brain\\add6aa88-9c84-4375-8a9c-729a5ef5aa7d\\showcase";

function findBrowserExecutable() {
  const executablePath = [
    process.env.MAOBU_AUDIT_BROWSER,
    "C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe",
    "C:/Program Files/Google/Chrome/Application/chrome.exe",
  ].find((candidate) => candidate && existsSync(candidate));
  assert.ok(executablePath, "需要已安装的 Chrome 或 Edge；测试不下载浏览器");
  return executablePath;
}

function buildDesktopHarness() {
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
import '/src/styles/workspace-hub.css';
import '/src/styles/workspace-insights.css';
import { installGlobalMagneticSwitch } from '/src/components/common/magnetic-switch/engine.ts';
import { installGlobalModalMotion } from '/src/components/common/modal-motion/engine.ts';

installGlobalMagneticSwitch();
installGlobalModalMotion();

const calls = [];
mockIPC((command, args) => {
  calls.push(['ipc', command, args]);
  if (command === 'plugin:window|inner_size' || command === 'plugin:window|outer_size') {
    return { width: window.innerWidth, height: window.innerHeight };
  }
  if (command === 'plugin:window|inner_position' || command === 'plugin:window|outer_position') {
    return { x: 0, y: 0 };
  }
  if (command === 'plugin:window|scale_factor') return 2;
  if (command.startsWith('plugin:window|')) return false;
  if (command === 'plugin:notification|register_listener') return 1;
  return null;
}, { shouldMockEvents: true });
mockWindows('main');

if (window.__TAURI_INTERNALS__) {
  const svgA = encodeURIComponent(
    '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 640 400">'
    + '<rect width="640" height="400" fill="#1e293b"/>'
    + '<path d="M0 295 L180 150 L330 250 L470 115 L640 265 L640 400 L0 400 Z" fill="#334155"/>'
    + '<path d="M0 330 L210 205 L380 300 L530 185 L640 290 L640 400 L0 400 Z" fill="#475569"/>'
    + '<circle cx="492" cy="84" r="34" fill="#f59e0b"/>'
    + '</svg>'
  );
  const svgB = encodeURIComponent(
    '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 640 400">'
    + '<rect width="640" height="400" fill="#0f172a"/>'
    + '<rect x="52" y="48" width="210" height="304" rx="14" fill="#1d4ed8"/>'
    + '<rect x="284" y="48" width="304" height="142" rx="14" fill="#0f766e"/>'
    + '<rect x="284" y="210" width="304" height="142" rx="14" fill="#334155"/>'
    + '<circle cx="157" cy="200" r="56" fill="#93c5fd"/>'
    + '</svg>'
  );
  const svgC = encodeURIComponent(
    '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 640 400">'
    + '<rect width="640" height="400" fill="#18181b"/>'
    + '<rect x="36" y="36" width="568" height="328" rx="16" fill="#27272a"/>'
    + '<circle cx="210" cy="200" r="88" fill="#6366f1"/>'
    + '<circle cx="420" cy="200" r="72" fill="#10b981"/>'
    + '</svg>'
  );
  window.__TAURI_INTERNALS__.convertFileSrc = (filePath) => {
    const lower = String(filePath || '').toLowerCase();
    if (lower.endsWith('.webp')) return 'data:image/svg+xml;charset=utf-8,' + svgA;
    if (lower.endsWith('.png')) return 'data:image/svg+xml;charset=utf-8,' + svgB;
    if (lower.endsWith('.jpg')) return 'data:image/svg+xml;charset=utf-8,' + svgC;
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

// Intentionally include 3 completed images + 2 completed audio + 0 completed videos
// so MediaGallery "全部" is richly populated AND clicking "视频 0" exercises the empty state!
const tasks = [
  baseTask({
    id: 'task-long-name',
    url: 'https://cdn.example.com/releases/ultra-long-2026-enterprise-release-archive-with-exhaustive-metadata-and-checksum-verification-bundle-final-v2.tar.gz',
    file_name: 'ultra-long-2026-enterprise-release-archive-with-exhaustive-metadata-and-checksum-verification-bundle-final-v2.tar.gz',
    total_bytes: 5_900_000_000,
    downloaded_bytes: 3_780_000_000,
    speed: 18_450_000,
    status: 'downloading',
    created_at: now - 15 * 60_000,
    completed_at: undefined,
    category: 'archives',
    source: 'extension',
    queue_position: 0,
    priority: 10,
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
    url: 'https://releases.ubuntu.com/24.04/ubuntu-24.04.2-desktop-amd64.iso',
    file_name: 'ubuntu-24.04.2-desktop-amd64.iso',
    total_bytes: 4_800_000_000,
    downloaded_bytes: 1_295_000_000,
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
    url: 'https://mirror.example.org/patches/kernel-hotfix-2026.zip',
    file_name: 'kernel-hotfix-2026.zip',
    total_bytes: 42_000_000,
    downloaded_bytes: 12_400_000,
    speed: 0,
    status: 'failed',
    error: 'HTTP 403 Forbidden',
    created_at: now - 25 * 60_000,
    completed_at: undefined,
    category: 'archives',
    source: 'extension',
    queue_position: 3,
    retry_count: 3,
  }),
  baseTask({
    id: 'task-img-1',
    url: 'https://images.example.com/architecture-nordic-dawn.webp',
    file_name: 'architecture-nordic-dawn.webp',
    total_bytes: 18_400_000,
    downloaded_bytes: 18_400_000,
    status: 'completed',
    created_at: now - 2 * HOUR,
    completed_at: now - 40 * 60_000,
    category: 'images',
    queue_position: 4,
  }),
  baseTask({
    id: 'task-img-2',
    url: 'https://images.example.com/studio-poster-8k.png',
    file_name: 'studio-poster-8k.png',
    total_bytes: 32_600_000,
    downloaded_bytes: 32_600_000,
    status: 'completed',
    created_at: now - 3 * HOUR,
    completed_at: now - 2 * HOUR,
    category: 'images',
    queue_position: 5,
  }),
  baseTask({
    id: 'task-img-3',
    url: 'https://assets.gallery.net/renders/editorial-cover-hdr.jpg',
    file_name: 'editorial-cover-hdr.jpg',
    total_bytes: 24_200_000,
    downloaded_bytes: 24_200_000,
    status: 'completed',
    created_at: now - DAY - HOUR,
    completed_at: now - DAY,
    category: 'images',
    queue_position: 6,
  }),
  baseTask({
    id: 'task-aud-1',
    url: 'https://audio.example.com/symphony-no9-lossless.flac',
    file_name: 'symphony-no9-lossless.flac',
    total_bytes: 512_000_000,
    downloaded_bytes: 512_000_000,
    status: 'completed',
    created_at: now - 2 * DAY - HOUR,
    completed_at: now - 2 * DAY,
    category: 'audio',
    queue_position: 7,
  }),
  baseTask({
    id: 'task-aud-2',
    url: 'https://audio.example.com/ambient-focus-session.mp3',
    file_name: 'ambient-focus-session.mp3',
    total_bytes: 86_000_000,
    downloaded_bytes: 86_000_000,
    status: 'completed',
    created_at: now - 3 * DAY - HOUR,
    completed_at: now - 3 * DAY,
    category: 'audio',
    queue_position: 8,
  }),
  baseTask({
    id: 'task-bt-1',
    url: 'magnet:?xt=urn:btih:0123456789abcdef0123456789abcdef01234567&dn=Blender-4.3-Demo',
    file_name: 'Blender-4.3-OpenMovies-Pack',
    total_bytes: 3_150_000_000,
    downloaded_bytes: 3_150_000_000,
    status: 'completed',
    created_at: now - 4 * DAY - HOUR,
    completed_at: now - 4 * DAY,
    category: 'bt',
    task_kind: 'bt',
    queue_position: 9,
  }),
  baseTask({
    id: 'task-arc-done',
    url: 'https://cdn.example.com/archive/rust-1.88-docs.tar.xz',
    file_name: 'rust-1.88-docs.tar.xz',
    total_bytes: 860_000_000,
    downloaded_bytes: 860_000_000,
    status: 'completed',
    created_at: now - 5 * DAY - HOUR,
    completed_at: now - 5 * DAY,
    category: 'archives',
    queue_position: 10,
  }),
  baseTask({
    id: 'task-sched-1',
    url: 'https://mirror.example.org/nightly/dataset-2026-q4.tar.zst',
    file_name: 'dataset-2026-q4.tar.zst',
    total_bytes: 8_400_000_000,
    downloaded_bytes: 0,
    status: 'scheduled',
    created_at: now - 20 * 60_000,
    completed_at: undefined,
    scheduled_at: now + 2 * HOUR,
    category: 'archives',
    queue_position: 11,
  }),
  baseTask({
    id: 'task-sched-2',
    url: 'https://media.example.com/live/conference-day2-archive.mp4',
    file_name: 'conference-day2-archive.mp4',
    total_bytes: 1_960_000_000,
    downloaded_bytes: 0,
    status: 'scheduled',
    created_at: now - 12 * 60_000,
    completed_at: undefined,
    scheduled_at: now + 5 * HOUR,
    category: 'video',
    queue_position: 12,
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
  { id: 'tag-urgent', name: '优先处理', color: '#c55300' },
  { id: 'tag-backup', name: '离线备份', color: '#744da9' },
];

const taskTagsState = {
  'task-long-name': [tagsState[0], tagsState[1]],
  'task-dl-2': [tagsState[0]],
  'task-img-1': [tagsState[1]],
  'task-arc-done': [tagsState[3]],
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
api.tagAdd = async (tag) => { tagsState.push(tag); return tag; };
api.taskTagsListAll = async () => ({ ...taskTagsState });
api.taskTagsGet = async (taskId) => [...(taskTagsState[taskId] || [])];
api.taskTagsSet = async (taskId, tagIds) => {
  taskTagsState[taskId] = tagsState.filter((t) => tagIds.includes(t.id));
};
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
api.duplicateCheck = async () => ({ matches: [] });
api.getWaitReason = async () => ({ reason: 'unknown' });
api.getSpeedHistory = async () => [4_200_000, 9_800_000, 14_600_000, 18_450_000];
api.diagnose = async () => null;
api.action = async (id, action) => { calls.push(['action', id, action]); };
api.bulkAction = async (ids, action) => { calls.push(['bulkAction', ids, action]); };
api.openFile = async (id) => { calls.push(['openFile', id]); };
api.openFolder = async (id) => { calls.push(['openFolder', id]); };
api.openMediaPlayer = async (id) => { calls.push(['openMediaPlayer', id]); };
api.openImageViewer = async (id) => { calls.push(['openImageViewer', id]); };
api.pairing = async () => ({ code: '284916' });
api.cacheInspect = async () => ({ total_bytes: 0, file_count: 0 });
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

window.__r5 = {
  calls,
  setSettings: (patch) => {
    settingsState = { ...settingsState, ...patch };
    settingListener?.({ ...settingsState });
  },
  getSettings: () => ({ ...settingsState }),
};

createRoot(document.getElementById('root')).render(React.createElement(App));
</script></body></html>`;
}

function buildPlayerHarness() {
  return `<!doctype html><html lang="zh-CN"><head><meta charset="UTF-8"><link rel="icon" href="data:,"></head>
<body><div id="root"></div><script type="module">
import React from 'react';
import { createRoot } from 'react-dom/client';
import { mockIPC, mockWindows } from '@tauri-apps/api/mocks';
import { api } from '/src/api.ts';
import { MediaPlayerView } from '/src/components/player/MediaPlayerView.tsx';
import '/src/styles.css';

mockIPC((command) => {
  if (command === 'plugin:window|inner_size' || command === 'plugin:window|outer_size') return { width: 1280, height: 800 };
  if (command === 'plugin:window|inner_position' || command === 'plugin:window|outer_position') return { x: 0, y: 0 };
  if (command === 'plugin:window|scale_factor') return 2;
  if (command.startsWith('plugin:window|')) return false;
  if (command === 'player_get_current_file') return ['D:\\\\Downloads\\\\Maobu\\\\sample-reel.mp4', 'sample-reel.mp4'];
  if (command === 'player_get_folder_videos') return [];
  if (command === 'player_get_matched_subtitles') return [];
  if (command === 'scan_directory_media') return [];
  if (command === 'scan_subtitles') return [];
  return null;
}, { shouldMockEvents: true });
mockWindows('media-player');

if (window.__TAURI_INTERNALS__) {
  window.__TAURI_INTERNALS__.convertFileSrc = () => '';
}
api.playerGetCurrentFile = async () => ['D:\\\\Downloads\\\\Maobu\\\\sample-reel.mp4', 'sample-reel.mp4'];
api.playerGetFolderVideos = async () => [];
api.playerGetMatchedSubtitles = async () => [];
api.scanDirectoryMedia = async () => [];
api.scanSubtitles = async () => [];

createRoot(document.getElementById('root')).render(
  React.createElement(MediaPlayerView, {
    initialFile: 'D:\\\\Downloads\\\\Maobu\\\\sample-reel.mp4',
    initialTitle: 'sample-reel.mp4',
  })
);
</script></body></html>`;
}

const delay = (ms) => new Promise((r) => setTimeout(r, ms));

async function captureShot(page, fileName, minBytes = 5000) {
  const fullPath = path.join(SHOWCASE_DIR, fileName);
  await page.screenshot({ path: fullPath });
  const info = await stat(fullPath);
  assert.ok(info.size >= minBytes, `${fileName}: screenshot unexpectedly small (${info.size} bytes)`);
  return { fileName, fullPath, bytes: info.size };
}

async function waitAppReady(page, url, { width, height, theme, frosted }) {
  await page.setViewport({ width, height, deviceScaleFactor: 2 });
  await page.emulateMediaFeatures([{ name: "prefers-color-scheme", value: theme }]);
  await page.goto(url, { waitUntil: "networkidle0" });
  await page.waitForSelector(".task-row");
  await page.waitForSelector("#splash-screen", { hidden: true });
  await page.waitForFunction(
    (expected) => document.documentElement.dataset.theme === expected,
    {},
    theme
  );
  await page.evaluate((enableFrosted) => {
    window.__r5.setSettings({ frosted_glass: enableFrosted });
  }, frosted);
  const expectedWindowStyle = frosted ? "frosted" : "solid";
  await page.waitForFunction(
    (expected) => document.documentElement.dataset.windowStyle === expected,
    {},
    expectedWindowStyle
  );
  await delay(120);
}

async function assertNoBackdropRootTrap(page, selector, label, failures, { useBefore = false } = {}) {
  const result = await page.evaluate(
    ({ sel, before }) => {
      const el = document.querySelector(sel);
      if (!el) return { missing: true };
      const targetCs = before ? getComputedStyle(el, "::before") : getComputedStyle(el);
      const targetBlur = targetCs.backdropFilter || targetCs.webkitBackdropFilter || "";
      const traps = [];
      if (before) {
        const hostCs = getComputedStyle(el);
        if (hostCs.isolation === "isolate") traps.push(`host(${el.className}): isolation=isolate`);
        if (hostCs.overflow === "hidden" || hostCs.overflowX === "hidden" || hostCs.overflowY === "hidden") {
          traps.push(`host(${el.className}): overflow=hidden`);
        }
        if ((hostCs.backdropFilter || "none") !== "none") {
          traps.push(`host(${el.className}): backdropFilter=${hostCs.backdropFilter}`);
        }
      }
      let p = el.parentElement;
      while (p && p !== document.documentElement) {
        const cs = getComputedStyle(p);
        const bf = cs.backdropFilter || cs.webkitBackdropFilter || "none";
        if (bf !== "none") traps.push(`ancestor(${p.tagName}.${p.className}): backdropFilter=${bf}`);
        if (cs.isolation === "isolate") traps.push(`ancestor(${p.tagName}.${p.className}): isolation=isolate`);
        if ((cs.filter || "none") !== "none") traps.push(`ancestor(${p.tagName}.${p.className}): filter=${cs.filter}`);
        if (parseFloat(cs.opacity || "1") < 0.999) traps.push(`ancestor(${p.tagName}.${p.className}): opacity=${cs.opacity}`);
        if ((cs.clipPath || "none") !== "none") traps.push(`ancestor(${p.tagName}.${p.className}): clipPath=${cs.clipPath}`);
        p = p.parentElement;
      }
      return { missing: false, targetBlur, traps };
    },
    { sel: selector, before: useBefore }
  );

  if (result.missing) {
    failures.push(`${label} BackdropTrap(${selector}): element not found`);
    return;
  }
  if (!result.targetBlur.includes("blur(")) {
    failures.push(`${label} BackdropTrap(${selector}): missing blur( ('${result.targetBlur}')`);
  }
  if (result.traps.length > 0) {
    failures.push(`${label} BackdropTrap(${selector}): blocked by Chromium Backdrop Root -> ${result.traps.join(" | ")}`);
  }
}

async function assertRealPixelBlur(page, selector, label, failures) {
  const probe = await page.evaluate((sel) => {
    const el = document.querySelector(sel);
    if (!el) return null;
    const r = el.getBoundingClientRect();
    if (r.width < 40 || r.height < 24) return null;
    const stripe = document.createElement("div");
    stripe.id = "__r5_blur_probe_stripes";
    stripe.style.cssText = [
      "position: fixed",
      `left: ${Math.max(0, Math.floor(r.left) - 4)}px`,
      `top: ${Math.max(0, Math.floor(r.top) - 4)}px`,
      `width: ${Math.ceil(r.width) + 8}px`,
      `height: ${Math.ceil(r.height) + 8}px`,
      "z-index: 45",
      "pointer-events: none",
      "background: repeating-linear-gradient(90deg, #000000 0 4px, #ffffff 4px 8px)",
    ].join(";");
    document.body.appendChild(stripe);
    const clip = {
      x: Math.floor(r.left + 8),
      y: Math.floor(r.top + 3),
      width: Math.min(48, Math.floor(r.width - 16)),
      height: 5,
    };
    return { clip };
  }, selector);

  if (!probe) {
    failures.push(`${label} RealPixelBlur(${selector}): element missing or too small`);
    return;
  }

  try {
    await delay(60);
    const pngB64 = await page.screenshot({ encoding: "base64", clip: probe.clip });
    const stats = await page.evaluate(async (b64) => {
      const img = new Image();
      await new Promise((resolve, reject) => {
        img.onload = resolve;
        img.onerror = reject;
        img.src = `data:image/png;base64,${b64}`;
      });
      const canvas = document.createElement("canvas");
      canvas.width = img.width;
      canvas.height = img.height;
      const ctx = canvas.getContext("2d");
      ctx.drawImage(img, 0, 0);
      const { data, width, height } = ctx.getImageData(0, 0, canvas.width, canvas.height);
      const y = Math.floor(height / 2);
      let maxDelta = 0;
      let sumDelta = 0;
      let count = 0;
      for (let x = 2; x < width - 3; x++) {
        const i1 = (y * width + x) * 4;
        const i2 = (y * width + (x + 1)) * 4;
        const l1 = 0.299 * data[i1] + 0.587 * data[i1 + 1] + 0.114 * data[i1 + 2];
        const l2 = 0.299 * data[i2] + 0.587 * data[i2 + 1] + 0.114 * data[i2 + 2];
        const d = Math.abs(l2 - l1);
        if (d > maxDelta) maxDelta = d;
        sumDelta += d;
        count++;
      }
      return { maxDelta, avgDelta: count ? sumDelta / count : 0 };
    }, pngB64);

    if (stats.maxDelta > 22) {
      failures.push(
        `${label} RealPixelBlur(${selector}): sharp unblurred stripe edges leaked through! maxDelta=${stats.maxDelta.toFixed(1)} > 22 (avg=${stats.avgDelta.toFixed(2)})`
      );
    }
  } finally {
    await page.evaluate(() => {
      document.getElementById("__r5_blur_probe_stripes")?.remove();
    });
  }
}

async function assertNoOverflow(page, label) {
  const m = await page.evaluate(() => ({
    scrollWidth: document.documentElement.scrollWidth,
    innerWidth: window.innerWidth,
  }));
  assert.ok(
    m.scrollWidth <= m.innerWidth,
    `${label}: horizontal overflow detected (${m.scrollWidth} > ${m.innerWidth})`
  );
}

async function checkTitlebarClearance(page, label, failures) {
  // Check both default (0 selected) and single-selected (with file-ops group) for worst-case toolbar width
  for (const selectOne of [false, true]) {
    if (selectOne) {
      await page.click('.task-row[data-task-id="task-img-1"] .name-cell');
      await delay(60);
    }
    const metrics = await page.evaluate(() => {
      const tb = document.querySelector(".titlebar")?.getBoundingClientRect();
      const ta = document.querySelector(".toolbar-actions")?.getBoundingClientRect();
      const dt = document.querySelector(".details-toggle")?.getBoundingClientRect();
      const wc = document.querySelector(".window-controls")?.getBoundingClientRect();
      const wt = document.querySelector(".window-titlebar")?.getBoundingClientRect();
      return { tb, ta, dt, wc, wt };
    });

    if (!metrics.tb || !metrics.ta || !metrics.dt || !metrics.wc) {
      failures.push(`${label} (selectOne=${selectOne}): missing titlebar elements`);
      continue;
    }
    if (metrics.tb.height > 46) {
      failures.push(
        `${label} (selectOne=${selectOne}): .titlebar wrapped/too tall (height=${metrics.tb.height.toFixed(1)}px > 46px)`
      );
    }
    if (metrics.ta.right > metrics.wc.left - 4) {
      failures.push(
        `${label} (selectOne=${selectOne}): .toolbar-actions overlaps .window-controls (toolbarRight=${metrics.ta.right.toFixed(1)} > windowControlsLeft-4=${(metrics.wc.left - 4).toFixed(1)})`
      );
    }
    if (metrics.dt.right > metrics.wc.left - 4) {
      failures.push(
        `${label} (selectOne=${selectOne}): .details-toggle overlaps .window-controls (detailsRight=${metrics.dt.right.toFixed(1)} > windowControlsLeft-4=${(metrics.wc.left - 4).toFixed(1)})`
      );
    }
  }
  // Deselect by clicking empty header area or pressing Escape
  await page.evaluate(() => {
    const chk = document.querySelector('.table-header input[type="checkbox"]');
    if (chk && chk.indeterminate) {
      chk.click();
      chk.click();
    }
  });
}

async function checkMediaGallery(page, label, captureLightShots, shots, failures) {
  await page.click('[data-nav-view="gallery"]');
  await page.waitForSelector('.mg-pane[data-view="gallery"]');
  await page.waitForSelector(".mg-card");
  await delay(140);

  // 1. Full width check (populated)
  const popRects = await page.evaluate(() => {
    const pane = document.querySelector(".mg-pane")?.getBoundingClientRect();
    const grid = document.querySelector(".content-grid")?.getBoundingClientRect();
    return { pane, grid };
  });
  if (!popRects.pane || !popRects.grid || Math.abs(popRects.pane.width - popRects.grid.width) > 2) {
    failures.push(
      `${label} MediaGallery populated: .mg-pane width (${popRects.pane?.width?.toFixed(1)}) != .content-grid width (${popRects.grid?.width?.toFixed(1)})`
    );
  }

  // 2. Magnetic-switch checks on .mg-pills and .mg-sort-group
  const magInfo = await page.evaluate(() => {
    const pills = document.querySelector(".mg-pills");
    const sort = document.querySelector(".mg-sort-group");
    const pillsActive = pills?.querySelector(".ms-active-pill");
    const sortActive = sort?.querySelector(".ms-active-pill");
    return {
      pillsAttr: pills?.getAttribute("data-magnetic-group"),
      sortAttr: sort?.getAttribute("data-magnetic-group"),
      pillsHasSlider: Boolean(pillsActive),
      sortHasSlider: Boolean(sortActive),
      pillsTransformBefore: pillsActive ? getComputedStyle(pillsActive).transform : null,
      sortTransformBefore: sortActive ? getComputedStyle(sortActive).transform : null,
    };
  });
  if (magInfo.pillsAttr !== "pill" || !magInfo.pillsHasSlider) {
    failures.push(`${label} MediaGallery: .mg-pills missing data-magnetic-group="pill" or .ms-active-pill (${JSON.stringify(magInfo)})`);
  }
  if (magInfo.sortAttr !== "pill" || !magInfo.sortHasSlider) {
    failures.push(`${label} MediaGallery: .mg-sort-group missing data-magnetic-group="pill" or .ms-active-pill (${JSON.stringify(magInfo)})`);
  }

  // Hover first card & verify compact frosted action bar
  await page.hover('.mg-card[data-gallery-task-id="task-img-1"]');
  await delay(220);
  const hoverMetrics = await page.evaluate(() => {
    const actions = document.querySelector('.mg-card[data-gallery-task-id="task-img-1"] .mg-card-actions');
    if (!actions) return null;
    const cs = getComputedStyle(actions);
    const btns = Array.from(actions.querySelectorAll(".mg-action-btn")).map((b) => ({
      height: b.getBoundingClientRect().height,
      width: b.getBoundingClientRect().width,
    }));
    return {
      backdropFilter: cs.backdropFilter || cs.webkitBackdropFilter || "",
      opacity: Number(cs.opacity),
      btns,
    };
  });
  if (!hoverMetrics || !hoverMetrics.backdropFilter.includes("blur(")) {
    failures.push(`${label} MediaGallery hover: .mg-card-actions backdropFilter missing blur( (${hoverMetrics?.backdropFilter})`);
  }
  if (hoverMetrics) {
    const heights = hoverMetrics.btns.map((b) => b.height);
    const maxH = Math.max(...heights);
    const minH = Math.min(...heights);
    if (maxH > 30 || maxH - minH > 1.5) {
      failures.push(`${label} MediaGallery hover: .mg-action-btn heights non-uniform or >30px (${JSON.stringify(heights)})`);
    }
  }

  if (captureLightShots) {
    await assertNoOverflow(page, `${label}-gallery-hover`);
    shots.push({
      ...(await captureShot(page, "r5-desktop-gallery-hover-light.png")),
      caption: "R5 桌面端浅色模式媒体画廊（全宽填充、磁性胶囊滑块、悬浮紧凑磨砂操作栏与顶栏零遮挡）",
    });
  }

  // Click sort button 2 ("名称") and assert .mg-sort-group .ms-active-pill transform changes
  await page.click(".mg-sort-btn:nth-of-type(2)");
  await delay(300);
  const sortTransformAfter = await page.$eval(
    ".mg-sort-group .ms-active-pill",
    (el) => getComputedStyle(el).transform
  );
  if (sortTransformAfter === magInfo.sortTransformBefore) {
    failures.push(
      `${label} MediaGallery: clicking .mg-sort-btn did not update .ms-active-pill transform (before=${magInfo.sortTransformBefore}, after=${sortTransformAfter})`
    );
  }
  await page.click(".mg-sort-btn:nth-of-type(1)");
  await delay(100);

  // Click "视频 0" tab (2nd pill) -> assert .mg-pills .ms-active-pill transform changes AND empty state fills 100% width!
  await page.click(".mg-pill:nth-of-type(2)");
  await page.waitForSelector(".mg-empty");
  await delay(300);

  const emptyMetrics = await page.evaluate(() => {
    const pane = document.querySelector(".mg-pane")?.getBoundingClientRect();
    const grid = document.querySelector(".content-grid")?.getBoundingClientRect();
    const pillEl = document.querySelector(".mg-pills .ms-active-pill");
    return {
      paneWidth: pane?.width ?? 0,
      gridWidth: grid?.width ?? 0,
      pillsTransformAfter: pillEl ? getComputedStyle(pillEl).transform : null,
    };
  });
  if (emptyMetrics.pillsTransformAfter === magInfo.pillsTransformBefore) {
    failures.push(
      `${label} MediaGallery: clicking .mg-pill did not update .ms-active-pill transform (before=${magInfo.pillsTransformBefore}, after=${emptyMetrics.pillsTransformAfter})`
    );
  }
  if (Math.abs(emptyMetrics.paneWidth - emptyMetrics.gridWidth) > 2) {
    failures.push(
      `${label} MediaGallery empty state (视频 0): .mg-pane width (${emptyMetrics.paneWidth.toFixed(1)}) != .content-grid width (${emptyMetrics.gridWidth.toFixed(1)})`
    );
  }

  if (captureLightShots) {
    await assertNoOverflow(page, `${label}-gallery-empty`);
    shots.push({
      ...(await captureShot(page, "r5-desktop-gallery-empty-light.png")),
      caption: "R5 桌面端浅色模式媒体画廊「视频 0」空状态（.mg-pane 100% 铺满 .content-grid，零右侧 40% 留白）",
    });
  }

  // Restore "全部" pill
  await page.click(".mg-pill:nth-of-type(1)");
  await delay(80);
}

async function checkInlineInsights(page, label, captureLightShots, shots, failures) {
  await page.click(".ws-nav-insights-btn");
  await page.waitForSelector('.ws-insights-pane[data-view="insights"]');
  await delay(150);

  const metrics = await page.evaluate(() => {
    const modalCount = document.querySelectorAll(".modal-layer").length;
    const pane = document.querySelector(".ws-insights-pane")?.getBoundingClientRect();
    const grid = document.querySelector(".content-grid")?.getBoundingClientRect();
    const tabsContainer = document.querySelector(".wsi-tabs");
    const activePill = tabsContainer?.querySelector(".ms-active-pill");
    const tabBtns = Array.from(document.querySelectorAll('.wsi-tabs button[role="tab"]')).map((b) => {
      const r = b.getBoundingClientRect();
      return { text: b.textContent?.trim(), width: r.width, height: r.height };
    });
    const kpis = Array.from(document.querySelectorAll(".wsi-kpi-card")).map((c) => {
      const r = c.getBoundingClientRect();
      return {
        width: r.width,
        height: r.height,
        scrollWidth: c.scrollWidth,
        clientWidth: c.clientWidth,
      };
    });
    return {
      modalCount,
      paneWidth: pane?.width ?? 0,
      gridWidth: grid?.width ?? 0,
      tabsMagneticAttr: tabsContainer?.getAttribute("data-magnetic-group"),
      hasActivePill: Boolean(activePill),
      pillTransformBefore: activePill ? getComputedStyle(activePill).transform : null,
      tabBtns,
      kpis,
    };
  });

  if (metrics.modalCount !== 0) {
    failures.push(`${label} WorkspaceInsights: expected 0 .modal-layer, got ${metrics.modalCount}`);
  }
  if (Math.abs(metrics.paneWidth - metrics.gridWidth) > 2) {
    failures.push(`${label} WorkspaceInsights: .ws-insights-pane width (${metrics.paneWidth.toFixed(1)}) != .content-grid width (${metrics.gridWidth.toFixed(1)})`);
  }
  if (metrics.tabsMagneticAttr !== "pill" || !metrics.hasActivePill) {
    failures.push(`${label} WorkspaceInsights: .wsi-tabs missing magnetic pill slider`);
  }
  for (const btn of metrics.tabBtns) {
    if (btn.height > 36 || btn.width <= btn.height) {
      failures.push(`${label} WorkspaceInsights: tab button '${btn.text}' not horizontal (w=${btn.width.toFixed(1)}, h=${btn.height.toFixed(1)})`);
    }
  }
  if (metrics.kpis.length !== 4) {
    failures.push(`${label} WorkspaceInsights: expected 4 KPI cards, got ${metrics.kpis.length}`);
  }
  for (const [i, kpi] of metrics.kpis.entries()) {
    if (kpi.scrollWidth > kpi.clientWidth + 2 || kpi.width <= 0 || kpi.height <= 0) {
      failures.push(`${label} WorkspaceInsights: KPI card #${i + 1} overflowed/clipped (scrollW=${kpi.scrollWidth}, clientW=${kpi.clientWidth})`);
    }
  }

  // Click 2nd tab (计划队列) and verify .ms-active-pill moves
  await page.click('.wsi-tabs button[role="tab"]:nth-of-type(2)');
  await page.waitForSelector(".wsi-schedule-row");
  await delay(300);
  const pillTransformAfter = await page.$eval(".wsi-tabs .ms-active-pill", (el) => getComputedStyle(el).transform);
  if (pillTransformAfter === metrics.pillTransformBefore) {
    failures.push(`${label} WorkspaceInsights: switching tab did not move .ms-active-pill transform`);
  }

  // Switch back to Overview tab for screenshot
  await page.click('.wsi-tabs button[role="tab"]:nth-of-type(1)');
  await page.waitForSelector(".wsi-chart");
  await delay(260);

  if (captureLightShots) {
    await assertNoOverflow(page, `${label}-insights-inline`);
    shots.push({
      ...(await captureShot(page, "r5-desktop-insights-inline-light.png")),
      caption: "R5 桌面端浅色模式「统计与计划」内嵌工作区视图（水平磁性标签页、4 项 Bento KPI、7 天柱图与分类占比）",
    });
  }
}

async function checkCommandPalette(page, label, captureLightShots, shots, failures) {
  await page.keyboard.down("Control");
  await page.keyboard.press("KeyK");
  await page.keyboard.up("Control");
  await page.waitForSelector(".modal-layer.ws-palette-layer .dialog-material.ws-palette-material");
  await delay(220);

  const metrics = await page.evaluate(() => {
    const layer = document.querySelector(".modal-layer.ws-palette-layer");
    const mat = document.querySelector(".dialog-material.ws-palette-material");
    const root = document.querySelector("body > #root");
    const beforeStyle = mat ? getComputedStyle(mat, "::before") : null;
    const rootStyle = root ? getComputedStyle(root) : null;
    return {
      hasLayer: Boolean(layer),
      hasMat: Boolean(mat),
      beforeBackdrop: beforeStyle?.backdropFilter || beforeStyle?.webkitBackdropFilter || "",
      rootFilter: rootStyle?.filter || "",
    };
  });

  if (!metrics.beforeBackdrop.includes("blur(")) {
    failures.push(`${label} CommandPalette: .dialog-material.ws-palette-material::before backdropFilter missing blur( ('${metrics.beforeBackdrop}')`);
  }
  if (!metrics.rootFilter.includes("blur(8px)")) {
    failures.push(`${label} CommandPalette: body > #root filter missing blur(8px) ('${metrics.rootFilter}')`);
  }

  if (captureLightShots) {
    await assertNoOverflow(page, `${label}-palette-frosted`);
    shots.push({
      ...(await captureShot(page, "r5-desktop-palette-frosted-light.png")),
      caption: "R5 桌面端浅色模式 Ctrl+K 命令面板（.modal-layer + .dialog-material 单层磨砂 + 底层 #root blur(8px)）",
    });
  }

  await page.keyboard.press("Escape");
  await page.waitForSelector(".modal-layer.ws-palette-layer", { hidden: true });
  await delay(200);
}

async function checkQuickSpeedAndBulkBar(page, label, captureLightShots, shots, failures) {
  // Return to All Tasks list view
  await page.evaluate(() => {
    const btn = document.querySelector(".nav-scroll > button.nav-item");
    if (btn) btn.click();
  });
  await page.waitForSelector('.task-row[data-task-id="task-long-name"]');
  await delay(100);

  // 1. QuickSpeedPopover frosted glass + magnetic concurrency pill + smooth .is-closing exit
  await page.click(".nav-status");
  await page.waitForSelector(".ws-quick-speed-popover");
  await delay(220);

  const qsMetrics = await page.evaluate(() => {
    const pop = document.querySelector(".ws-quick-speed-popover");
    const cs = pop ? getComputedStyle(pop) : null;
    const concGrid = pop?.querySelector(".ws-pill-grid-4");
    const activePill = concGrid?.querySelector(".ms-active-pill");
    return {
      backdrop: cs?.backdropFilter || cs?.webkitBackdropFilter || "",
      concAttr: concGrid?.getAttribute("data-magnetic-group"),
      hasConcPill: Boolean(activePill),
      concTransformBefore: activePill ? getComputedStyle(activePill).transform : null,
    };
  });

  if (!qsMetrics.backdrop.includes("blur(")) {
    failures.push(`${label} QuickSpeedPopover: backdropFilter missing blur( ('${qsMetrics.backdrop}')`);
  }
  if (qsMetrics.concAttr !== "pill" || !qsMetrics.hasConcPill) {
    failures.push(`${label} QuickSpeedPopover: concurrency selector .ws-pill-grid-4 missing .ms-active-pill`);
  }

  // Click concurrency pill "5" (3rd button) -> verify magnetic slider moves
  await page.click(".ws-quick-speed-popover .ws-pill-grid-4 button:nth-of-type(3)");
  await delay(300);
  const concTransformAfter = await page.$eval(
    ".ws-quick-speed-popover .ws-pill-grid-4 .ms-active-pill",
    (el) => getComputedStyle(el).transform
  );
  if (concTransformAfter === qsMetrics.concTransformBefore) {
    failures.push(
      `${label} QuickSpeedPopover: clicking concurrency pill did not update .ms-active-pill transform`
    );
  }

  // Test .is-closing transition before unmount!
  await page.evaluate(() => {
    window.__qsSawClosing = false;
    const obs = new MutationObserver(() => {
      if (document.querySelector(".ws-quick-speed-popover.is-closing")) {
        window.__qsSawClosing = true;
      }
    });
    obs.observe(document.body, { subtree: true, attributes: true, attributeFilter: ["class"], childList: true });
    window.__qsObs = obs;
  });
  await page.click(".nav-status");
  await page.waitForSelector(".ws-quick-speed-popover", { hidden: true });
  const sawClosing = await page.evaluate(() => {
    window.__qsObs?.disconnect();
    return Boolean(window.__qsSawClosing);
  });
  if (!sawClosing) {
    failures.push(`${label} QuickSpeedPopover: closing did not trigger .is-closing transition class before unmount`);
  }

  // 2. BulkActionBar single-row + frosted glass + BatchTagPopover frosted glass
  // Select all tasks (13 tasks) via table header checkbox
  await page.click('.table-header input[type="checkbox"]');
  await page.waitForSelector(".bulk-action-bar");
  await delay(220);

  const bulkMetrics = await page.evaluate(() => {
    const bar = document.querySelector(".bulk-action-bar");
    const cs = bar ? getComputedStyle(bar) : null;
    const rect = bar?.getBoundingClientRect();
    const btns = Array.from(bar?.querySelectorAll(".bulk-btn") ?? []).map((b) => {
      const r = b.getBoundingClientRect();
      return { text: b.textContent?.trim(), top: r.top, bottom: r.bottom, height: r.height, left: r.left, right: r.right };
    });
    const tops = btns.map((b) => b.top);
    const topSpread = tops.length ? Math.max(...tops) - Math.min(...tops) : 0;
    return {
      rect,
      backdrop: cs?.backdropFilter || cs?.webkitBackdropFilter || "",
      flexWrapButtons: getComputedStyle(document.querySelector(".bulk-buttons")).flexWrap,
      btnCount: btns.length,
      topSpread,
      btns,
      vw: window.innerWidth,
    };
  });

  if (!bulkMetrics.rect || bulkMetrics.rect.height > 48) {
    failures.push(
      `${label} BulkActionBar: height ${bulkMetrics.rect?.height?.toFixed(1)}px > 48px (flexWrap=${bulkMetrics.flexWrapButtons}, topSpread=${bulkMetrics.topSpread.toFixed(1)}px)`
    );
  }
  if (bulkMetrics.topSpread > 2) {
    failures.push(
      `${label} BulkActionBar: .bulk-btn wrapped onto multiple rows! topSpread=${bulkMetrics.topSpread.toFixed(1)}px > 2px (flexWrap=${bulkMetrics.flexWrapButtons}, barWidth=${bulkMetrics.rect?.width?.toFixed(1)}, vw=${bulkMetrics.vw})`
    );
  }
  if (!bulkMetrics.backdrop.includes("blur(")) {
    failures.push(`${label} BulkActionBar: backdropFilter missing blur( ('${bulkMetrics.backdrop}')`);
  }

  // Open BatchTagPopover and verify frosted glass + ZERO Backdrop Root trap + real pixel blur
  await page.click('[data-bulk-tag-trigger="true"]');
  await page.waitForSelector(".ws-batch-tag-popover");
  await delay(220);
  await assertNoBackdropRootTrap(page, ".bulk-action-bar", label, failures);
  await assertNoBackdropRootTrap(page, ".ws-batch-tag-popover", label, failures);
  if (captureLightShots) {
    await assertRealPixelBlur(page, ".ws-batch-tag-popover", label, failures);
  }

  // Also test BulkPriorityPopover frosted glass + ZERO Backdrop Root trap + real pixel blur
  await page.click('[data-bulk-priority-trigger="true"]');
  await page.waitForSelector(".ws-bulk-priority-popover");
  await delay(220);
  await assertNoBackdropRootTrap(page, ".ws-bulk-priority-popover", label, failures);
  if (captureLightShots) {
    await assertRealPixelBlur(page, ".ws-bulk-priority-popover", label, failures);
  }
  // Re-open BatchTagPopover for the composite light screenshot
  await page.click('[data-bulk-tag-trigger="true"]');
  await page.waitForSelector(".ws-batch-tag-popover");
  await delay(240);

  if (captureLightShots) {
    // Also open QuickSpeedPopover via synthetic DOM click so both frosted popovers + single-row bulk bar appear together
    await page.evaluate(() => {
      if (!document.querySelector(".ws-quick-speed-popover")) {
        document.querySelector(".nav-status")?.click();
      }
    });
    await page.waitForSelector(".ws-quick-speed-popover");
    await delay(260);
    await assertNoOverflow(page, `${label}-quickspeed-bulk`);
    shots.push({
      ...(await captureShot(page, "r5-desktop-quickspeed-bulk-light.png")),
      caption: "R5 桌面端浅色模式快捷限速磨砂浮窗 + 单行磨砂批量操作条与批量标签磨砂浮窗",
    });
    await page.evaluate(() => {
      if (document.querySelector(".ws-quick-speed-popover")) {
        document.querySelector(".nav-status")?.click();
      }
    });
    await page.waitForSelector(".ws-quick-speed-popover", { hidden: true });
  }

  // Deselect all
  await page.click(".bulk-close-btn");
  await page.waitForSelector(".bulk-action-bar", { hidden: true });
}

async function checkAdvancedFilterCompact(page, label, viewportWidth, captureLightShots, shots, failures) {
  await page.click('.toolbar-actions button[aria-pressed][title*="筛选"]');
  await page.waitForSelector(".advanced-filter-panel");
  await delay(200);

  const metrics = await page.evaluate(() => {
    const panel = document.querySelector(".advanced-filter-panel");
    const rect = panel?.getBoundingClientRect();
    const chipsWrap = panel?.querySelector(".af-domain-chips");
    const chipsWrapRect = chipsWrap?.getBoundingClientRect();
    const chips = Array.from(panel?.querySelectorAll(".af-domain-chip") ?? []).map((c) => {
      const r = c.getBoundingClientRect();
      return { text: c.textContent?.trim(), top: r.top, height: r.height };
    });
    const tops = chips.map((c) => c.top);
    const domainTopSpread = tops.length ? Math.max(...tops) - Math.min(...tops) : 0;
    return {
      height: rect?.height ?? 0,
      scrollWidth: panel?.scrollWidth ?? 0,
      clientWidth: panel?.clientWidth ?? 0,
      docScrollWidth: document.documentElement.scrollWidth,
      innerWidth: window.innerWidth,
      chipsWrapHeight: chipsWrapRect?.height ?? 0,
      domainCount: chips.length,
      domainTopSpread,
    };
  });

  if (viewportWidth >= 1280 && metrics.height > 175) {
    failures.push(`${label} AdvancedFilterPanel: height ${metrics.height.toFixed(1)}px > 175px at ${viewportWidth}px`);
  }
  if (metrics.docScrollWidth > metrics.innerWidth || metrics.scrollWidth > metrics.clientWidth + 2) {
    failures.push(
      `${label} AdvancedFilterPanel: horizontal overflow (doc=${metrics.docScrollWidth}/${metrics.innerWidth}, panel=${metrics.scrollWidth}/${metrics.clientWidth})`
    );
  }
  if (metrics.domainCount > 0 && (metrics.domainTopSpread > 2 || metrics.chipsWrapHeight > 32)) {
    failures.push(
      `${label} AdvancedFilterPanel: .af-domain-chips did not stay on 1 compact row (topSpread=${metrics.domainTopSpread.toFixed(1)}px, wrapHeight=${metrics.chipsWrapHeight.toFixed(1)}px)`
    );
  }

  if (captureLightShots) {
    shots.push({
      ...(await captureShot(page, "r5-desktop-filter-compact-light.png")),
      caption: `R5 桌面端浅色模式紧凑高级筛选面板（1280px 高度 ${Math.round(metrics.height)}px ≤ 175px，域名单行横滑，零溢出）`,
    });
  }

  // Close AdvancedFilterPanel
  await page.click('.toolbar-actions button[aria-pressed="true"][title*="筛选"]');
  await page.waitForSelector(".advanced-filter-panel", { hidden: true });
}

async function checkContextMenuCorners(page, label, captureLightShots, shots, failures) {
  const { vw, vh } = await page.evaluate(() => ({ vw: window.innerWidth, vh: window.innerHeight }));
  const corners = [
    { name: "top-left", x: 4, y: 4 },
    { name: "top-right", x: vw - 4, y: 4 },
    { name: "bottom-right", x: vw - 4, y: vh - 4 },
    { name: "bottom-left", x: 4, y: vh - 4 },
  ];

  for (const corner of corners) {
    await page.evaluate(({ x, y }) => {
      const row = document.querySelector('.task-row[data-task-id="task-long-name"]');
      row?.dispatchEvent(
        new MouseEvent("contextmenu", {
          bubbles: true,
          cancelable: true,
          clientX: x,
          clientY: y,
          button: 2,
        })
      );
    }, corner);

    await page.waitForSelector(".context-menu");
    await delay(180);

    const m = await page.evaluate(() => {
      const el = document.querySelector(".context-menu");
      if (!el) return null;
      const r = el.getBoundingClientRect();
      const cs = getComputedStyle(el);
      const before = getComputedStyle(el, "::before");
      return {
        left: r.left,
        right: r.right,
        top: r.top,
        bottom: r.bottom,
        width: r.width,
        height: r.height,
        elBackdrop: cs.backdropFilter || cs.webkitBackdropFilter || "",
        beforeBackdrop: before.backdropFilter || before.webkitBackdropFilter || "",
        outlineStyle: cs.outlineStyle,
        outlineWidth: cs.outlineWidth,
      };
    });

    if (!m) {
      failures.push(`${label} ContextMenu (${corner.name}): failed to open`);
      continue;
    }
    const hasBlur = m.elBackdrop.includes("blur(") || m.beforeBackdrop.includes("blur(");
    if (!hasBlur) {
      failures.push(`${label} ContextMenu (${corner.name}): missing backdrop blur (el='${m.elBackdrop}', ::before='${m.beforeBackdrop}')`);
    }
    await assertNoBackdropRootTrap(page, ".context-menu", `${label}-${corner.name}`, failures);
    if (captureLightShots && corner.name === "top-right") {
      await assertRealPixelBlur(page, ".context-menu", `${label}-${corner.name}`, failures);
    }
    if (m.outlineStyle !== "none" && m.outlineWidth !== "0px") {
      failures.push(`${label} ContextMenu (${corner.name}): unexpected focus outline (${m.outlineStyle} ${m.outlineWidth})`);
    }
    if (m.left < 7 || m.right > vw - 7 || m.top < 38 || m.bottom > vh - 7 || m.width > 260) {
      failures.push(
        `${label} ContextMenu (${corner.name} @ ${corner.x},${corner.y} in ${vw}x${vh}): out of safe bounds! rect={L:${m.left.toFixed(1)}, R:${m.right.toFixed(1)}, T:${m.top.toFixed(1)}, B:${m.bottom.toFixed(1)}, W:${m.width.toFixed(1)}, H:${m.height.toFixed(1)}}`
      );
    }

    if (captureLightShots && corner.name === "top-right") {
      shots.push({
        ...(await captureShot(page, "r5-desktop-context-clamped-light.png")),
        caption: "R5 桌面端浅色模式右上角极限坐标右键菜单（严密钳制在顶栏下方与视口内、宽度 ≤ 260px、默认磨砂玻璃）",
      });
    }

    await page.keyboard.press("Escape");
    await page.waitForSelector(".context-menu", { hidden: true });
    await delay(60);
  }
}

async function checkMediaPlayerAbRemoved(browser, playerUrl, failures) {
  const playerPage = await browser.newPage();
  const playerErrors = [];
  playerPage.on("pageerror", (e) => {
    playerErrors.push(`pageerror: ${e.message}`);
    console.error("Player pageerror:", e.message);
  });
  playerPage.on("console", (msg) => {
    if (msg.type() === "error") {
      playerErrors.push(`console.error: ${msg.text()}`);
      console.error("Player console.error:", msg.text());
    }
  });

  await playerPage.setViewport({ width: 1280, height: 800, deviceScaleFactor: 2 });
  await playerPage.goto(`${playerUrl}?view=player`, { waitUntil: "networkidle0" });
  await playerPage.waitForSelector(".maobu-player-buttons-row", { timeout: 15000 });
  await delay(200);

  const abCount = await playerPage.evaluate(() =>
    document.querySelectorAll(
      ".maobu-player-ab-btn, .maobu-player-ab-pill, .maobu-player-progress-ab-span"
    ).length
  );
  if (abCount !== 0) {
    failures.push(`MediaPlayerView (?view=player): expected 0 A-B repeat elements, found ${abCount}`);
  }
  await assertNoBackdropRootTrap(playerPage, ".maobu-player-controls-panel", "MediaPlayer", failures, { useBefore: true });
  const rateBtn = await playerPage.$(".maobu-player-rate-btn");
  if (rateBtn) {
    await rateBtn.click();
    await playerPage.waitForSelector(".maobu-player-popup-menu", { timeout: 4000 });
    await delay(120);
    await assertNoBackdropRootTrap(playerPage, ".maobu-player-popup-menu", "MediaPlayer", failures);
  }
  if (playerErrors.length > 0) {
    failures.push(`MediaPlayerView (?view=player): console/page errors: ${playerErrors.join("; ")}`);
  }
  await playerPage.close();
}

async function main() {
  await mkdir(SHOWCASE_DIR, { recursive: true });
  const cacheOutput = await mkdtemp(path.join(tmpdir(), "maobu-round5-audit-"));
  const executablePath = findBrowserExecutable();
  const auditServer = await createAuditServer(cacheOutput, {
    "/__round5_desktop.html": buildDesktopHarness(),
    "/__round5_player.html": buildPlayerHarness(),
  });

  const shots = [];
  const failures = [];
  let passedChecks = 0;

  let browser;
  try {
    await auditServer.listen();
    const port = auditServer.httpServer.address().port;
    const desktopUrl = `http://127.0.0.1:${port}/__round5_desktop.html`;
    const playerUrl = `http://127.0.0.1:${port}/__round5_player.html`;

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

    const matrix = [
      { width: 1280, height: 800, theme: "light", frosted: false, captureLight: true },
      { width: 1280, height: 800, theme: "dark", frosted: false, captureLight: false },
      { width: 1280, height: 800, theme: "light", frosted: true, captureLight: false },
      { width: 1280, height: 800, theme: "dark", frosted: true, captureDarkFrosted: true },
      { width: 900, height: 680, theme: "light", frosted: false, captureLight: false },
      { width: 900, height: 680, theme: "dark", frosted: true, captureLight: false },
    ];

    for (const cfg of matrix) {
      const label = `[${cfg.width}x${cfg.height} ${cfg.theme} ${cfg.frosted ? "frosted" : "default"}]`;
      const beforeErrs = failures.length;
      await waitAppReady(page, desktopUrl, cfg);

      await checkTitlebarClearance(page, label, failures);
      await checkAdvancedFilterCompact(page, label, cfg.width, cfg.captureLight, shots, failures);
      await checkQuickSpeedAndBulkBar(page, label, cfg.captureLight, shots, failures);
      await checkContextMenuCorners(page, label, cfg.captureLight, shots, failures);
      await checkCommandPalette(page, label, cfg.captureLight, shots, failures);
      await checkMediaGallery(page, label, cfg.captureLight, shots, failures);
      await checkInlineInsights(page, label, cfg.captureLight, shots, failures);

      if (cfg.captureDarkFrosted) {
        // Return to task list, open QuickSpeed + BulkActionBar showcase in dark frosted mode
        await page.evaluate(() => {
          const btn = document.querySelector(".nav-scroll > button.nav-item");
          if (btn) btn.click();
        });
        await page.waitForSelector(".task-row");
        await page.click('.table-header input[type="checkbox"]');
        await page.waitForSelector(".bulk-action-bar");
        await page.click(".nav-status");
        await page.waitForSelector(".ws-quick-speed-popover");
        await delay(260);
        await assertNoOverflow(page, `${label}-frosted-dark`);
        shots.push({
          ...(await captureShot(page, "r5-desktop-frosted-dark.png")),
          caption: "R5 桌面端深色磨砂窗口模式（快捷限速磨砂浮窗 + 单行磨砂批量操作条 + 顶栏零遮挡）",
        });
      }

      if (failures.length === beforeErrs) {
        passedChecks += 7;
        console.log(`PASS ${label} (7/7 suites)`);
      } else {
        console.error(`FAIL ${label} (${failures.length - beforeErrs} issue(s)):`);
        for (const f of failures.slice(beforeErrs)) {
          console.error(`  -> ${f}`);
        }
      }
    }

    const beforePlayerErrs = failures.length;
    await checkMediaPlayerAbRemoved(browser, playerUrl, failures);
    if (failures.length === beforePlayerErrs) {
      passedChecks += 1;
      console.log("PASS [MediaPlayerView ?view=player] (0 A-B repeat elements)");
    } else {
      console.error("FAIL [MediaPlayerView ?view=player]");
    }

    if (desktopErrors.length > 0) {
      failures.push(`Desktop runtime console/page errors: ${desktopErrors.join("; ")}`);
    }

    await page.close();

    console.log(`\nScreenshots captured (${shots.length}):`);
    for (const shot of shots) {
      console.log(`  ${shot.fullPath} (${shot.bytes} bytes) | ${shot.caption}`);
    }

    if (failures.length > 0) {
      console.error(`\nFOUND ${failures.length} FAILURE(S):`);
      for (const f of failures) {
        console.error(`  - ${f}`);
      }
      process.exitCode = 1;
    } else {
      console.log(`\nALL ${passedChecks} ROUND-5 DESKTOP REMEDIATION SUITES PASSED (0 failures, ${shots.length} screenshots)`);
    }
  } finally {
    if (browser) await browser.close();
    await auditServer.close();
  }
}

await main();
