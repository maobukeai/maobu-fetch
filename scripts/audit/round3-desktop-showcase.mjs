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

const SAMPLE_SHA256 =
  "e3b0c44298fc1c149afbf4c8996fb92427ae41e4649b934ca495991b7852b855";
const SAMPLE_CURL =
  "curl 'https://cdn.example.com/archive.tar.gz' -H 'Referer: https://example.com' -H 'User-Agent: CustomUA/1.0'";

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
import { installGlobalMagneticSwitch } from '/src/components/common/magnetic-switch/engine.ts';
import { installGlobalModalMotion } from '/src/components/common/modal-motion/engine.ts';

installGlobalMagneticSwitch();
installGlobalModalMotion();

const calls = [];
mockIPC((command, args) => {
  calls.push(['ipc', command, args]);
  if (command === 'plugin:window|inner_size' || command === 'plugin:window|outer_size') return { width: 1440, height: 900 };
  if (command === 'plugin:window|inner_position' || command === 'plugin:window|outer_position') return { x: 0, y: 0 };
  if (command === 'plugin:window|scale_factor') return 2;
  if (command.startsWith('plugin:window|')) return false;
  if (command === 'plugin:notification|register_listener') return 1;
  return null;
}, { shouldMockEvents: true });
mockWindows('main');

const now = Date.now();
const DAY = 86_400_000;
const HOUR = 3_600_000;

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
    queue_position: 2,
  }),
  baseTask({
    id: 'task-sha',
    url: 'https://cdn.example.com/releases/maobu-fetch-v0.10.31-x64.msi',
    file_name: 'maobu-fetch-v0.10.31-x64.msi',
    total_bytes: 24_800_000,
    downloaded_bytes: 24_800_000,
    status: 'completed',
    created_at: now - 2 * HOUR,
    completed_at: now - 45 * 60_000,
    category: 'archives',
    queue_position: 3,
    checksum_sha256: '${SAMPLE_SHA256}',
    headers: { Referer: 'https://github.com/maobukeai/maobu-fetch' },
  }),
  baseTask({
    id: 'task-done-today-2',
    url: 'https://video.example.com/keynote-2026-hdr.mkv',
    file_name: 'keynote-2026-hdr.mkv',
    total_bytes: 2_420_000_000,
    downloaded_bytes: 2_420_000_000,
    status: 'completed',
    created_at: now - 4 * HOUR,
    completed_at: now - 3 * HOUR,
    category: 'video',
    queue_position: 4,
  }),
  baseTask({
    id: 'task-done-d1',
    url: 'https://audio.example.com/symphony-lossless.flac',
    file_name: 'symphony-lossless.flac',
    total_bytes: 512_000_000,
    downloaded_bytes: 512_000_000,
    status: 'completed',
    created_at: now - DAY - HOUR,
    completed_at: now - DAY,
    category: 'audio',
    queue_position: 5,
  }),
  baseTask({
    id: 'task-done-d2',
    url: 'https://images.example.com/wallpapers-8k-pack.webp',
    file_name: 'wallpapers-8k-pack.webp',
    total_bytes: 340_000_000,
    downloaded_bytes: 340_000_000,
    status: 'completed',
    created_at: now - 2 * DAY - HOUR,
    completed_at: now - 2 * DAY,
    category: 'images',
    queue_position: 6,
  }),
  baseTask({
    id: 'task-done-d3',
    url: 'magnet:?xt=urn:btih:0123456789abcdef0123456789abcdef01234567&dn=Blender-4.3-Demo',
    file_name: 'Blender-4.3-OpenMovies-Pack',
    total_bytes: 3_150_000_000,
    downloaded_bytes: 3_150_000_000,
    status: 'completed',
    created_at: now - 3 * DAY - HOUR,
    completed_at: now - 3 * DAY,
    category: 'bt',
    task_kind: 'bt',
    queue_position: 7,
  }),
  baseTask({
    id: 'task-done-d5',
    url: 'https://cdn.example.com/archive/rust-1.88-docs.tar.xz',
    file_name: 'rust-1.88-docs.tar.xz',
    total_bytes: 860_000_000,
    downloaded_bytes: 860_000_000,
    status: 'completed',
    created_at: now - 5 * DAY - HOUR,
    completed_at: now - 5 * DAY,
    category: 'archives',
    queue_position: 8,
  }),
  baseTask({
    id: 'task-sched-1',
    url: 'https://mirror.example.com/nightly/dataset-2026-q4.tar.zst',
    file_name: 'dataset-2026-q4.tar.zst',
    total_bytes: 8_400_000_000,
    downloaded_bytes: 0,
    status: 'scheduled',
    created_at: now - 20 * 60_000,
    completed_at: undefined,
    scheduled_at: now + 2 * HOUR,
    category: 'archives',
    queue_position: 9,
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
    queue_position: 10,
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
  'task-dl-1': [tagsState[0], tagsState[1]],
  'task-dl-2': [tagsState[0]],
  'task-done-today-2': [tagsState[1]],
  'task-sha': [tagsState[3]],
};

let categoryRulesState = [
  {
    id: 'rule-existing-gh',
    name: 'GitHub 发行版',
    rule_type: 'domain',
    pattern: 'github.com',
    target_directory: 'D:\\\\Downloads\\\\Maobu\\\\GitHub',
    enabled: true,
    priority: 0,
  },
];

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
api.tagAdd = async (tag) => {
  calls.push(['tagAdd', tag]);
  tagsState.push(tag);
  return tag;
};
api.taskTagsListAll = async () => ({ ...taskTagsState });
api.taskTagsGet = async (taskId) => [...(taskTagsState[taskId] || [])];
api.taskTagsSet = async (taskId, tagIds) => {
  calls.push(['taskTagsSet', taskId, tagIds]);
  taskTagsState[taskId] = tagsState.filter((tag) => tagIds.includes(tag.id));
};
api.savedViewList = async () => [];
api.categoryRuleList = async () => [...categoryRulesState];
api.categoryRuleAdd = async (rule) => {
  calls.push(['categoryRuleAdd', rule]);
  categoryRulesState = [...categoryRulesState, rule];
  return rule;
};
api.categoryRuleUpdate = async (rule) => {
  calls.push(['categoryRuleUpdate', rule]);
  categoryRulesState = categoryRulesState.map((item) => (item.id === rule.id ? rule : item));
  return rule;
};
api.categoryRuleDelete = async (id) => {
  calls.push(['categoryRuleDelete', id]);
  categoryRulesState = categoryRulesState.filter((item) => item.id !== id);
};
api.categoryRuleApply = async () => '';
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
  original_url: req?.url || 'https://cdn.example.com/archive.tar.gz',
  final_url: req?.url || 'https://cdn.example.com/archive.tar.gz',
  redirect_chain: [],
  file_name: 'archive.tar.gz',
  file_size: 128_450_560,
  accepts_ranges: true,
  content_type: 'application/gzip',
  suggested_connections: 8,
  supports_resume: true,
  target_directory: 'D:\\\\Downloads\\\\Maobu',
  available_disk_bytes: 256_000_000_000,
  required_disk_bytes: 128_450_560,
  disk_ok: true,
  conflicts: [],
  warnings: [],
});
api.duplicateCheck = async () => ({ matches: [] });
api.getWaitReason = async () => ({ reason: 'unknown' });
api.getSpeedHistory = async () => [4_200_000, 9_800_000, 14_600_000, 17_200_000, 18_450_000];
api.diagnose = async () => null;
api.verify = async () => '${SAMPLE_SHA256}';
api.action = async (id, action) => { calls.push(['action', id, action]); };
api.bulkAction = async (ids, action) => { calls.push(['bulkAction', ids, action]); };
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

window.__showcase = {
  calls,
  getSettings: () => ({ ...settingsState }),
  getCategoryRules: () => [...categoryRulesState],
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

async function verifyCommandPalette(page, baseUrl, record, shots) {
  // Light mode
  await waitAppReady(page, baseUrl, "light");
  await page.keyboard.down("Control");
  await page.keyboard.press("KeyK");
  await page.keyboard.up("Control");
  await page.waitForSelector(".ws-palette-panel");

  // Keyboard navigation check (ArrowDown moves active item from 0 -> 1, ArrowUp moves back to 0)
  await page.keyboard.press("ArrowDown");
  const idxAfterDown = await page.$eval(
    ".ws-palette-item.active",
    (el) => Number(el.dataset.paletteIndex)
  );
  assert.equal(idxAfterDown, 1, "CommandPalette ArrowDown should advance active index to 1");
  await page.keyboard.press("ArrowUp");
  const idxAfterUp = await page.$eval(
    ".ws-palette-item.active",
    (el) => Number(el.dataset.paletteIndex)
  );
  assert.equal(idxAfterUp, 0, "CommandPalette ArrowUp should return active index to 0");

  // Search for speed limit commands
  await page.type(".ws-palette-search input", "限速");
  const speedTitles = await page.$$eval(".ws-palette-item-title", (els) =>
    els.map((el) => el.textContent || "")
  );
  assert.ok(
    speedTitles.some((text) => text.includes("2 MB/s") || text.includes("限速")),
    "CommandPalette search for 限速 should return speed limit presets"
  );

  // Clear and search for settings section
  await page.$eval(".ws-palette-search input", (el) => {
    el.select();
  });
  await page.keyboard.press("Backspace");
  await page.type(".ws-palette-search input", "规则");
  const ruleTitles = await page.$$eval(".ws-palette-item-title", (els) =>
    els.map((el) => el.textContent || "")
  );
  assert.ok(
    ruleTitles.some((text) => text.includes("分类规则") || text.includes("规则")),
    "CommandPalette search for 规则 should return rules settings section"
  );

  // Clear search so full grouped CommandPalette showcases Actions + Speed + Theme cleanly
  await page.$eval(".ws-palette-search input", (el) => {
    el.select();
  });
  await page.keyboard.press("Backspace");
  await page.waitForFunction(
    () => document.querySelectorAll(".ws-palette-group").length >= 2
  );
  await assertNoOverflow(page, "command-palette-light");
  shots.push({
    ...(await captureShot(page, "desktop-command-palette-light.png")),
    caption: "桌面端浅色模式 Ctrl+K 全局命令面板（快捷键导航、限速与设置分组检索）",
  });

  // Dark mode
  await waitAppReady(page, baseUrl, "dark");
  await page.keyboard.down("Control");
  await page.keyboard.press("KeyK");
  await page.keyboard.up("Control");
  await page.waitForSelector(".ws-palette-panel");
  await page.keyboard.press("ArrowDown");
  await assertNoOverflow(page, "command-palette-dark");
  shots.push({
    ...(await captureShot(page, "desktop-command-palette-dark.png")),
    caption: "桌面端深色模式 Ctrl+K 全局命令面板（键盘聚焦高亮与全部分组）",
  });

  record("CommandPalette (Light & Dark + keyboard nav + speed/settings search)");
}

async function verifyQuickSpeedAndBatchTags(page, baseUrl, record, shots) {
  await waitAppReady(page, baseUrl, "dark");

  // 1. Open QuickSpeedPopover via real click on .nav-status and click 2 MB/s preset
  await page.click(".nav-status");
  await page.waitForSelector(".ws-quick-speed-popover");
  const clickedPreset = await page.$$eval(".ws-quick-speed-popover .ws-pill-btn", (btns) => {
    const target = btns.find((btn) => (btn.textContent || "").includes("2 MB/s"));
    if (!target) return false;
    target.click();
    return true;
  });
  assert.equal(clickedPreset, true, "QuickSpeedPopover should render 2 MB/s preset button");

  await page.waitForFunction(() =>
    window.__showcase.calls.some(
      ([name, payload]) => name === "saveSettings" && payload?.speed_limit_kbps === 2048
    )
  );
  await page.waitForSelector(".nav-status-limit");

  // 2. Select two tasks (task-dl-1 has [tag-work, tag-4k]; task-dl-2 has [tag-work])
  await page.click('.task-row[data-task-id="task-dl-1"] label');
  await page.click('.task-row[data-task-id="task-dl-2"] label');
  await page.waitForSelector(".bulk-action-bar");
  await page.click('[data-bulk-tag-trigger="true"]');
  await page.waitForSelector(".ws-batch-tag-popover");

  // Verify tri-state checkboxes: all (工作素材), some/indeterminate (4K 归档), none (优先处理)
  const tagStates = await page.$$eval(".ws-batch-tag-row", (rows) =>
    rows.map((row) => {
      const input = row.querySelector("input[type='checkbox']");
      const name = row.querySelector(".ws-batch-tag-name")?.textContent?.trim();
      const stateText = row.querySelector(".ws-batch-tag-state")?.textContent?.trim();
      return {
        name,
        checked: Boolean(input?.checked),
        indeterminate: Boolean(input?.indeterminate),
        stateText,
      };
    })
  );
  const workTag = tagStates.find((t) => t.name === "工作素材");
  const fourKTag = tagStates.find((t) => t.name === "4K 归档");
  const urgentTag = tagStates.find((t) => t.name === "优先处理");
  assert.ok(workTag?.checked && !workTag.indeterminate, "工作素材 should be in 'all' checked state");
  assert.ok(
    fourKTag && !fourKTag.checked && fourKTag.indeterminate,
    "4K 归档 should be in 'some' indeterminate tri-state"
  );
  assert.ok(
    urgentTag && !urgentTag.checked && !urgentTag.indeterminate,
    "优先处理 should be in 'none' unchecked state"
  );

  // Open QuickSpeedPopover alongside BulkActionBar + BatchTagPopover for composite dark showcase
  // (using synthetic DOM click avoids document mousedown outside BatchTagPopover)
  await page.evaluate(() => {
    const quickOpen = document.querySelector(".ws-quick-speed-popover");
    if (!quickOpen) {
      document.querySelector(".nav-status")?.click();
    }
  });
  await page.waitForSelector(".ws-quick-speed-popover");
  await page.waitForSelector(".ws-batch-tag-popover");

  // Verify popovers do not overlap each other at 1440x900
  const boxes = await page.evaluate(() => {
    const a = document.querySelector(".ws-quick-speed-popover").getBoundingClientRect();
    const b = document.querySelector(".ws-batch-tag-popover").getBoundingClientRect();
    const overlap = !(a.right < b.left || b.right < a.left || a.bottom < b.top || b.bottom < a.top);
    return { overlap, aRight: a.right, bLeft: b.left };
  });
  assert.equal(
    boxes.overlap,
    false,
    `QuickSpeedPopover and BatchTagPopover should not overlap (a.right=${boxes.aRight}, b.left=${boxes.bLeft})`
  );

  await assertNoOverflow(page, "speed-and-tags-dark");
  shots.push({
    ...(await captureShot(page, "desktop-speed-and-tags-dark.png")),
    caption: "桌面端深色模式左下角快捷限速面板（已设 2 MB/s 触发 saveSettings）与多选三态批量标签浮窗",
  });

  record("QuickSpeedPopover (saveSettings verified) + BulkActionBar BatchTagPopover (tri-state verified)");
}

async function verifyInsightsModal(page, baseUrl, record, shots) {
  await waitAppReady(page, baseUrl, "light");

  // Click sidebar "统计与计划" button -> inline full-pane view (no modal popup)
  const opened = await page.$$eval(".nav-pane .nav-item", (items) => {
    const btn = items.find((el) => (el.textContent || "").includes("统计与计划"));
    if (!btn) return false;
    btn.click();
    return true;
  });
  assert.equal(opened, true, "Sidebar should render 统计与计划 entry");
  await page.waitForSelector('.ws-insights-pane[data-view="insights"]');
  const modalLayerCount = await page.$$eval(".modal-layer", (els) => els.length);
  assert.equal(modalLayerCount, 0, "WorkspaceInsightsView should render inline without .modal-layer popup");

  // Verify 4 KPI cards
  const kpiCount = await page.$$eval(".wsi-kpi-card", (els) => els.length);
  assert.equal(kpiCount, 4, "WorkspaceInsightsView should show 4 real KPI stats");

  // Verify interactive 7-day trend bar chart
  const barCount = await page.$$eval(".wsi-bar-col", (els) => els.length);
  assert.equal(barCount, 7, "7-day trend chart should render 7 daily bars");
  const initialSummary = await page.$eval(".wsi-day-summary", (el) => el.textContent || "");
  await page.click(".wsi-bar-col:nth-child(4)");
  const clickedSummary = await page.$eval(".wsi-day-summary", (el) => el.textContent || "");
  assert.notEqual(
    clickedSummary,
    initialSummary,
    "Clicking a 7-day bar should update the selected day detail summary"
  );
  // Return to today (7th bar) which has multiple completed tasks
  await page.click(".wsi-bar-col:nth-child(7)");

  // Verify file-type breakdown bars
  const categoryBars = await page.$$eval(".wsi-cat-row", (els) => els.length);
  assert.ok(categoryBars >= 4, `Expected >=4 file-type breakdown bars, got ${categoryBars}`);

  // Verify scheduled tasks queue tab
  await page.click('.wsi-tabs button[role="tab"]:nth-child(2)');
  await page.waitForSelector(".wsi-schedule-row");
  const scheduledRows = await page.$$eval(".wsi-schedule-row", (els) => els.length);
  assert.equal(scheduledRows, 2, "Scheduled queue tab should display 2 scheduled tasks");

  // Switch back to Overview tab so KPIs (incl. 计划队列=2), 7-day interactive bar chart, and file-type breakdown bars shine
  await page.click('.wsi-tabs button[role="tab"]:nth-child(1)');
  await page.waitForSelector(".wsi-chart");
  await assertNoOverflow(page, "insights-light");
  shots.push({
    ...(await captureShot(page, "desktop-insights-light.png")),
    caption: "桌面端浅色模式「统计与计划」内嵌主工作区视图（4 项实时 KPI、7 天交互趋势柱图、文件类型占比与计划队列计数）",
  });

  record("WorkspaceInsightsView (inline pane, 4 KPIs, interactive 7-day chart, category breakdown, scheduled queue)");
}

async function verifyComposerCurlAndDetailsChecksum(page, baseUrl, record, shots) {
  // 1. NewTaskDialog cURL parsing in Light mode
  await waitAppReady(page, baseUrl, "light");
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
    SAMPLE_CURL
  );

  await page.waitForSelector(".nt-curl-badge");
  const extractedUrl = await page.$eval(".dialog textarea", (el) => el.value.trim());
  assert.equal(
    extractedUrl,
    "https://cdn.example.com/archive.tar.gz",
    "NewTaskDialog should auto-extract URL from pasted cURL command"
  );
  const badgeText = await page.$eval(".nt-curl-badge", (el) => el.textContent || "");
  assert.ok(
    badgeText.includes("已解析 cURL 请求头"),
    `Expected cURL badge text to include '已解析 cURL 请求头', got '${badgeText}'`
  );

  // Click cURL badge to expand Advanced Options and inspect filled Referer & User-Agent
  await page.click(".nt-curl-badge");
  await page.waitForSelector(".advanced-options-panel");
  const headerInputs = await page.$$eval(".advanced-options-panel input", (inputs) =>
    inputs.map((input) => ({
      placeholder: input.placeholder,
      value: input.value,
    }))
  );
  assert.ok(
    headerInputs.some((i) => i.value === "https://example.com"),
    "Expanded Advanced Options should populate Referer from cURL"
  );
  assert.ok(
    headerInputs.some((i) => i.value === "CustomUA/1.0"),
    "Expanded Advanced Options should populate User-Agent from cURL"
  );

  // Scroll Referer/User-Agent into view inside dialog body for crisp showcase
  await page.evaluate(() => {
    const panel = document.querySelector(".advanced-options-panel");
    panel?.scrollIntoView({ block: "nearest" });
  });
  await assertNoOverflow(page, "composer-curl-light");
  shots.push({
    ...(await captureShot(page, "desktop-composer-curl-light.png")),
    caption: "桌面端浅色模式新建任务 cURL 自动解析（提取直链、已解析 cURL 请求头徽章与展开后的 Referer/User-Agent）",
  });

  // 2. Details pane TaskChecksumCard in Dark mode
  await waitAppReady(page, baseUrl, "dark");
  await page.click('.task-row[data-task-id="task-sha"] .name-cell');
  await page.waitForSelector('.task-row[data-task-id="task-sha"].selected');
  // Ensure details drawer is open via .details-toggle if not already visible
  const hasChecksum = await page.$(".checksum-card");
  if (!hasChecksum) {
    const toggleBtn = await page.$(".details-toggle");
    if (toggleBtn) {
      const pressed = await page.$eval(".details-toggle", (el) => el.getAttribute("aria-pressed"));
      if (pressed !== "true") {
        await page.click(".details-toggle");
      }
    }
  }
  await page.waitForSelector(".checksum-card");

  await page.type(".checksum-compare-input", SAMPLE_SHA256);
  await page.waitForSelector(".checksum-status-badge.tone-success");
  const statusBadge = await page.$eval(
    ".checksum-status-badge.tone-success",
    (el) => el.textContent?.trim() || ""
  );
  assert.equal(statusBadge, "✓ 校验一致", "TaskChecksumCard should show '✓ 校验一致' for matching SHA-256");

  await page.evaluate(() => {
    document.querySelector(".checksum-card")?.scrollIntoView({ block: "center" });
  });
  await assertNoOverflow(page, "details-checksum-dark");
  shots.push({
    ...(await captureShot(page, "desktop-details-checksum-dark.png")),
    caption: "桌面端深色模式任务详情栏 TaskChecksumCard（粘贴匹配 SHA-256 显示「✓ 校验一致」徽章）",
  });

  record("NewTaskDialog cURL auto-extraction + Details TaskChecksumCard SHA-256 match");
}

async function verifySettingsStartersAndConfirm(page, baseUrl, record, shots) {
  await waitAppReady(page, baseUrl, "light");

  // Spy on native window.confirm to ensure zero calls
  await page.evaluate(() => {
    window.__nativeConfirmCalls = 0;
    window.confirm = () => {
      window.__nativeConfirmCalls += 1;
      return true;
    };
  });

  // Deep-link to Settings -> rules via CommandPalette
  await page.keyboard.down("Control");
  await page.keyboard.press("KeyK");
  await page.keyboard.up("Control");
  await page.waitForSelector(".ws-palette-panel");
  await page.type(".ws-palette-search input", "规则");
  await page.keyboard.press("Enter");

  await page.waitForSelector(".settings-starter-strip");
  const starterTitle = await page.$eval(
    ".settings-starter-title",
    (el) => el.textContent?.trim() || ""
  );
  assert.ok(
    starterTitle.includes("常用方案一键添加"),
    `Expected starter strip title '常用方案一键添加', got '${starterTitle}'`
  );

  // Click first available starter pill and verify rule gets added
  const beforeRuleCount = await page.$$eval(".category-rule-row:not(.category-rule-row-header)", (r) => r.length);
  await page.click(".settings-starter-pill:not(.installed)");
  await page.waitForFunction(
    (prev) =>
      document.querySelectorAll(".category-rule-row:not(.category-rule-row-header)").length ===
      prev + 1,
    {},
    beforeRuleCount
  );

  // Capture crisp showcase of SettingsPage -> rules with starter strip + populated rules
  await assertNoOverflow(page, "settings-starters-light");
  shots.push({
    ...(await captureShot(page, "desktop-settings-starters-light.png")),
    caption: "桌面端浅色模式设置页「自动分类规则」深链直达与「常用方案一键添加」快捷条",
  });

  // Verify Win11 <ConfirmDialog /> on rule delete (and NO native window.confirm!)
  await page.click('.category-rule-actions button.danger');
  await page.waitForSelector(".confirm-dialog-body");
  const confirmCalls = await page.evaluate(() => window.__nativeConfirmCalls);
  assert.equal(confirmCalls, 0, "Deleting a category rule must use Win11 ConfirmDialog, never window.confirm");
  const confirmButtons = await page.$$eval(
    ".confirm-dialog-actions button",
    (btns) => btns.map((b) => b.textContent?.trim() || "")
  );
  assert.equal(confirmButtons.length, 2, "ConfirmDialog should render cancel and confirm buttons");
  await page.click(".confirm-btn-secondary");
  await page.waitForSelector(".confirm-dialog-body", { hidden: true });

  record("SettingsPage rules deep-link + starter recipes strip + Win11 ConfirmDialog (0 window.confirm)");
}

async function verifyExtensionPopupAndSelection(browser, extBaseUrl, record, shots) {
  // 1. Extension Popup (Dark mode, 360px width)
  const popupPage = await browser.newPage();
  const popupErrors = [];
  popupPage.on("pageerror", (err) => popupErrors.push(err.message));
  popupPage.on("console", (msg) => {
    if (msg.type() === "error") popupErrors.push(msg.text());
  });

  await popupPage.setViewport({ width: 360, height: 760, deviceScaleFactor: 2 });
  await popupPage.emulateMediaFeatures([{ name: "prefers-color-scheme", value: "dark" }]);
  await popupPage.evaluateOnNewDocument(() => {
    const tasks = [
      {
        id: "ext-t1",
        file_name: "ubuntu-24.04.2-desktop-amd64.iso",
        url: "https://releases.ubuntu.com/24.04/ubuntu-24.04.2-desktop-amd64.iso",
        status: "downloading",
        downloaded_bytes: 2_400_000_000,
        total_bytes: 5_900_000_000,
        speed: 14_500_000,
      },
      {
        id: "ext-t2",
        file_name: "design-system-assets-v4.zip",
        url: "https://cdn.example.com/kits/design-system-assets-v4.zip",
        status: "paused",
        downloaded_bytes: 295_000_000,
        total_bytes: 680_000_000,
        speed: 0,
      },
      {
        id: "ext-t3",
        file_name: "maobu-fetch-v0.10.31-x64.msi",
        url: "https://github.com/maobukeai/maobu-fetch/releases/download/v0.10.31/maobu-fetch.msi",
        status: "completed",
        downloaded_bytes: 24_800_000,
        total_bytes: 24_800_000,
        speed: 0,
      },
    ];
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
    };
    const sessionStore = {
      "media:101": [
        {
          url: "https://media.example.com/clips/product-demo-4k.mp4",
          name: "product-demo-4k.mp4",
          type: "video/mp4 · 1080p",
        },
        {
          url: "https://media.example.com/clips/soundtrack-master.flac",
          name: "soundtrack-master.flac",
          type: "audio/flac · 24bit",
        },
      ],
    };
    window.chrome = {
      tabs: {
        query: async () => [{ id: 101, url: "https://media.example.com/showcase/video-1" }],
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
          remove: async () => {},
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
    () =>
      !document.getElementById("pauseAllTasks")?.classList.contains("hidden") &&
      !document.getElementById("resumeAllTasks")?.classList.contains("hidden")
  );

  // Paste cURL into #url and verify #curlBadge is visible
  await popupPage.$eval(
    "#url",
    (el, value) => {
      el.value = value;
      el.dispatchEvent(new Event("input", { bubbles: true }));
    },
    SAMPLE_CURL
  );
  const curlBadgeVisible = await popupPage.$eval(
    "#curlBadge",
    (el) => !el.classList.contains("hidden")
  );
  assert.equal(curlBadgeVisible, true, "Extension popup #curlBadge should be visible for cURL input");

  await assertNoOverflow(popupPage, "extension-popup-dark-360px");
  shots.push({
    ...(await captureShot(popupPage, "extension-popup-dark.png")),
    caption: "浏览器扩展弹窗深色模式（360px 零溢出、#curlBadge 识别、批量全部暂停/全部继续与页面媒体）",
  });
  assert.deepEqual(popupErrors, [], "Extension popup should have 0 console/page errors");
  await popupPage.close();

  // 2. Extension Selection Extractor (Light mode)
  const selPage = await browser.newPage();
  const selErrors = [];
  selPage.on("pageerror", (err) => selErrors.push(err.message));
  selPage.on("console", (msg) => {
    if (msg.type() === "error") selErrors.push(msg.text());
  });

  await selPage.setViewport({ width: 640, height: 760, deviceScaleFactor: 2 });
  await selPage.emulateMediaFeatures([{ name: "prefers-color-scheme", value: "light" }]);
  await selPage.evaluateOnNewDocument(() => {
    window.chrome = {
      runtime: {
        sendMessage: (payload, cb) => cb?.({ ok: true }),
      },
    };
    Object.defineProperty(navigator, "clipboard", {
      value: { writeText: async () => {} },
      configurable: true,
    });
  });

  const sampleLinks = [
    "https://cdn.example.com/releases/maobu-fetch-v0.10.31-x64.msi",
    "https://cdn.example.com/archives/design-kit-2026.zip",
    "https://media.studio.org/videos/keynote-4k-hdr.mp4",
    "https://media.studio.org/videos/behind-the-scenes.mkv",
    "https://media.studio.org/audio/original-score.flac",
    "https://assets.gallery.net/renders/hero-banner-8k.png",
    "https://assets.gallery.net/docs/release-handbook.pdf",
  ];
  const hash = encodeURIComponent(JSON.stringify(sampleLinks));
  await selPage.goto(`${extBaseUrl}/selection.html#${hash}`, { waitUntil: "networkidle0" });
  await selPage.waitForSelector("#hostChips button");
  await selPage.waitForFunction(() => !document.getElementById("copySelected")?.disabled);

  const hostChipCount = await selPage.$$eval("#hostChips button", (btns) => btns.length);
  assert.ok(hostChipCount >= 3, `Expected >=3 host chips in #hostChips, got ${hostChipCount}`);

  // Click second host chip (first specific host) to verify filtering works
  const totalItemsBefore = await selPage.$$eval("#selectionList .link-item", (els) => els.length);
  await selPage.click("#hostChips button:nth-child(2)");
  const filteredVisibleCount = await selPage.$$eval(
    "#selectionList .link-item",
    (els) => els.filter((el) => getComputedStyle(el).display !== "none").length
  );
  assert.ok(
    filteredVisibleCount > 0 && filteredVisibleCount < totalItemsBefore,
    `Host chip filter should narrow items (${filteredVisibleCount} vs ${totalItemsBefore})`
  );

  // Also test clicking #copySelected copies visible selected links cleanly
  await selPage.click("#copySelected");
  const copyStatus = await selPage.$eval("#status", (el) => el.textContent?.trim() || "");
  assert.ok(
    copyStatus.includes("已复制"),
    `Clicking #copySelected should report copy success, got '${copyStatus}'`
  );

  // Click back to "全部来源" chip for full clean showcase
  await selPage.click("#hostChips button:nth-child(1)");
  await assertNoOverflow(selPage, "extension-selection-light");
  shots.push({
    ...(await captureShot(selPage, "extension-selection-light.png")),
    caption: "浏览器扩展资源提取器浅色模式（分类芯片、#hostChips 来源域名筛选与 #copySelected 一键复制）",
  });
  assert.deepEqual(selErrors, [], "Extension selection page should have 0 console/page errors");
  await selPage.close();

  record("Extension popup (360px dark, #curlBadge, #pauseAllTasks/#resumeAllTasks) + selection (#hostChips, #copySelected)");
}

async function main() {
  await mkdir(SHOWCASE_DIR, { recursive: true });
  const cacheOutput = await mkdtemp(path.join(tmpdir(), "maobu-round3-showcase-"));
  const executablePath = findBrowserExecutable();
  const auditServer = await createAuditServer(cacheOutput, {
    "/__round3_showcase.html": buildShowcaseHarness(),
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
    const baseUrl = `http://127.0.0.1:${port}/__round3_showcase.html`;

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

    await verifyCommandPalette(page, baseUrl, record, shots);
    await verifyQuickSpeedAndBatchTags(page, baseUrl, record, shots);
    await verifyInsightsModal(page, baseUrl, record, shots);
    await verifyComposerCurlAndDetailsChecksum(page, baseUrl, record, shots);
    await verifySettingsStartersAndConfirm(page, baseUrl, record, shots);

    assert.deepEqual(desktopErrors, [], "Desktop showcase should produce 0 page/console errors");
    await page.close();

    await verifyExtensionPopupAndSelection(browser, extServer.baseUrl, record, shots);

    console.log(`\nALL ${results.length}/${results.length} ROUND-3 SHOWCASE CHECKS PASSED`);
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
