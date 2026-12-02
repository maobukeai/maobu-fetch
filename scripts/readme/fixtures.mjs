// Vite 审查服务器专用的 README 截图 HTML Fixture，绝不进入生产打包入口。
import {
  APP_VERSION,
  buildGalleryImages,
  buildMockAppInfo,
  buildMockFileAssocs,
  buildMockPairing,
  buildMockPlatforms,
  buildMockQuickViews,
  buildMockSettings,
  buildMockTags,
  buildMockTasks,
  buildMockTaskTags,
  buildMockToolStatus,
} from "./mock-data.mjs";

const MOCK_PAYLOAD_JSON = JSON.stringify({
  appVersion: APP_VERSION,
  appInfo: buildMockAppInfo(),
  toolStatus: buildMockToolStatus(),
  pairing: buildMockPairing(),
  platforms: buildMockPlatforms(),
  fileAssocs: buildMockFileAssocs(),
  tags: buildMockTags(),
  taskTags: buildMockTaskTags(),
  quickViews: buildMockQuickViews(),
  gallery: buildGalleryImages(),
  settingsLight: buildMockSettings("light"),
  settingsDark: buildMockSettings("dark"),
  tasks: buildMockTasks(),
});

function installTauriBootstrapScript() {
  return `
  import { mockIPC, mockWindows } from '@tauri-apps/api/mocks';
  import { emit } from '@tauri-apps/api/event';
  const DATA = ${MOCK_PAYLOAD_JSON};
  const qs = new URLSearchParams(location.search);
  const scheme = qs.get('theme') === 'dark' ? 'dark' : 'light';
  let currentSettings = structuredClone(scheme === 'dark' ? DATA.settingsDark : DATA.settingsLight);
  let currentTasks = structuredClone(DATA.tasks);

  mockIPC((cmd, args) => {
    if (cmd === 'plugin:window|inner_size' || cmd === 'plugin:window|outer_size') return { width: 1280, height: 800 };
    if (cmd === 'plugin:window|inner_position' || cmd === 'plugin:window|outer_position') return { x: 0, y: 0 };
    if (cmd === 'plugin:window|scale_factor') return 1;
    if (cmd === 'plugin:window|is_maximized') return false;
    if (cmd.startsWith('plugin:window|') || cmd.startsWith('plugin:notification|')) return null;
    if (cmd === 'tasks_list') return currentTasks;
    if (cmd === 'settings_get') return currentSettings;
    if (cmd === 'settings_save') { currentSettings = args?.settings || currentSettings; return null; }
    if (cmd === 'is_silent_startup') return false;
    if (cmd === 'power_action_get') return { action: 'none', phase: 'idle', remaining_seconds: 0, target_count: 0 };
    if (cmd === 'media_tool_status') return DATA.toolStatus;
    if (cmd === 'pairing_info') return DATA.pairing;
    if (cmd === 'platform_compatibility_list') return DATA.platforms;
    if (cmd === 'file_associations_get') return DATA.fileAssocs;
    if (cmd === 'tag_list') return DATA.tags;
    if (cmd === 'task_tags_list_all') return DATA.taskTags;
    if (cmd === 'task_tags_get') return DATA.taskTags[args?.taskId] || [];
    if (cmd === 'saved_view_list') return DATA.quickViews;
    if (cmd === 'cache_inspect') return { total_bytes: 34_603_008, file_count: 4 };
    if (cmd === 'app_get_info') return DATA.appInfo;
    if (cmd === 'system_get_download_dir') return 'D:\\\\Downloads';
    if (cmd === 'url_history_list') return [
      { url: 'https://releases.ubuntu.com/26.04/ubuntu-26.04-desktop-amd64.iso', last_used: Date.now() - 60000 },
      { url: 'https://www.bilibili.com/video/BV1Maobu4K60', last_used: Date.now() - 120000 }
    ];
    if (cmd === 'task_precheck') return {
      original_url: args?.request?.url || 'https://releases.ubuntu.com/26.04/ubuntu-26.04-desktop-amd64.iso',
      final_url: 'https://mirror.tuna.tsinghua.edu.cn/ubuntu-releases/26.04/ubuntu-26.04-desktop-amd64.iso',
      redirect_chain: [],
      file_name: 'ubuntu-26.04-desktop-amd64.iso',
      file_size: 6_144_000_000,
      etag: '"6600a12b-16e000000"',
      last_modified: 'Wed, 15 Jul 2026 12:00:00 GMT',
      accepts_ranges: true,
      content_type: 'application/x-iso9660-image',
      suggested_connections: 16,
      supports_resume: true,
      target_directory: 'D:\\\\Downloads',
      available_disk_bytes: 280_000_000_000,
      required_disk_bytes: 6_144_000_000,
      disk_ok: true,
      conflicts: [],
      warnings: [],
    };
    if (cmd === 'duplicate_check') return { matches: [] };
    if (cmd === 'task_template_test') return { matched: false, template: null };
    if (cmd === 'media_detect_platform') return 'unknown';
    if (cmd === 'platform_compatibility_get') return null;
    if (cmd === 'media_normalize_url') return args?.input || '';
    if (cmd === 'category_rule_list' || cmd === 'task_template_list' || cmd === 'media_credential_list' || cmd === 'filename_cleanup_rule_list' || cmd === 'platform_naming_template_list' || cmd === 'preset_list') return [];
    if (cmd === 'task_wait_reason') return { reason: 'unknown' };
    if (cmd === 'task_diagnose') return null;
    if (cmd === 'bt_task_files') return [
      { index: 1, path: 'archlinux-2026.11.01-x86_64.iso', length: 1258291200, selected: true, downloaded: 679477248 }
    ];
    if (cmd === 'player_get_current_file') return [window.__readmePlayerSrc || 'demo.mp4', 'Windows_Terminal_Workflow_4K60_HDR.mp4'];
    if (cmd === 'player_get_folder_videos') return [
      { path: window.__readmePlayerSrc || 'demo.mp4', name: 'Windows_Terminal_Workflow_4K60_HDR.mp4', size_bytes: 922746880 },
      { path: 'v2.mp4', name: 'Rust_Async_Engine_Benchmark.mp4', size_bytes: 418200100 },
      { path: 'v3.mp4', name: 'Win11_Acrylic_Composition_Demo.mp4', size_bytes: 286400000 }
    ];
    if (cmd === 'player_get_matched_subtitles') return [
      { path: 'sub-zh.srt', name: '中英双语字幕.zh.srt', ext: 'srt' }
    ];
    if (cmd === 'player_read_subtitle_content') return '1\\n00:00:00,000 --> 01:00:00,000\\n猫步下载器 · 原生高并发下载与 4K 媒体增强体验\\n';
    if (cmd === 'image_viewer_get_current_file') return [DATA.gallery[0].path, DATA.gallery[0].name];
    if (cmd === 'image_viewer_get_folder_images') return DATA.gallery;
    if (cmd === 'image_viewer_get_info') return {
      path: 'D:\\\\Downloads\\\\throughput_benchmark_16ch.svg',
      name: 'throughput_benchmark_16ch.svg',
      size_bytes: 1_842_910,
      ext: 'SVG',
      modified_ms: Date.now() - 300_000,
    };
    return null;
  }, { shouldMockEvents: true });

  mockWindows('main');
  window.__TAURI_INTERNALS__.convertFileSrc = (p) => p;
  window.__readmePulseSpeed = async () => {
    const speeds = [36_200_000, 40_500_000, 45_800_000, 42_100_000, 44_669_338];
    for (const s of speeds) {
      currentTasks[0] = { ...currentTasks[0], speed: s, downloaded_bytes: currentTasks[0].downloaded_bytes + 4_194_304 };
      await emit('task-updated', { task: currentTasks[0] });
      await new Promise((r) => setTimeout(r, 950));
    }
  };
  `;
}

const STYLES_IMPORTS = `
  import '/src/styles.css';
  import '/src/styles/workspace-precision.css';
  import '/src/styles/magnetic-switch.css';
  import '/src/styles/details-structured.css';
  import '/src/styles/new-task-composer.css';
  import '/src/styles/modal-motion.css';
  import '/src/styles/settings-fusion.css';
  import '/src/styles/filter-precision.css';
  import '/src/styles/modals-context-precision.css';
  import { installGlobalMagneticSwitch } from '/src/components/common/magnetic-switch/engine.ts';
  import { installGlobalModalMotion } from '/src/components/common/modal-motion/engine.ts';
  installGlobalMagneticSwitch();
  installGlobalModalMotion();
`;

export const readmeAppFixture = `<!doctype html><html lang="zh-CN"><head><meta charset="UTF-8"><link rel="icon" href="data:,"></head>
<body><div id="root"></div><script type="module">
import React from 'react';
import { createRoot } from 'react-dom/client';
${STYLES_IMPORTS}
${installTauriBootstrapScript()}
import App from '/src/App.tsx';
createRoot(document.getElementById('root')).render(React.createElement(App));
</script></body></html>`;

export const readmePlayerFixture = `<!doctype html><html lang="zh-CN"><head><meta charset="UTF-8"><link rel="icon" href="data:,"></head>
<body style="background:#0d0f13;margin:0;"><div id="root"></div><script type="module">
import React from 'react';
import { createRoot } from 'react-dom/client';
${STYLES_IMPORTS}
// 生成高清晰影院海报与模拟时间轴状态，避免无头浏览器编解码器触发错误提示
function createDemoPosterUrl() {
  const canvas = document.createElement('canvas');
  canvas.width = 1280;
  canvas.height = 720;
  const ctx = canvas.getContext('2d');
  const grad = ctx.createLinearGradient(0, 0, 1280, 720);
  grad.addColorStop(0, '#0f172a');
  grad.addColorStop(0.55, '#13213c');
  grad.addColorStop(1, '#101622');
  ctx.fillStyle = grad;
  ctx.fillRect(0, 0, 1280, 720);
  ctx.strokeStyle = 'rgba(148, 163, 184, 0.07)';
  ctx.lineWidth = 1;
  for (let x = 0; x <= 1280; x += 64) { ctx.beginPath(); ctx.moveTo(x, 0); ctx.lineTo(x, 720); ctx.stroke(); }
  for (let y = 0; y <= 720; y += 64) { ctx.beginPath(); ctx.moveTo(0, y); ctx.lineTo(1280, y); ctx.stroke(); }
  ctx.fillStyle = 'rgba(255,255,255,0.035)';
  ctx.strokeStyle = 'rgba(255,255,255,0.13)';
  ctx.lineWidth = 1.5;
  ctx.beginPath();
  ctx.roundRect(140, 105, 1000, 440, 16);
  ctx.fill();
  ctx.stroke();
  const heights = [64, 118, 168, 212, 178, 240, 218, 190, 248, 206, 158, 110, 146, 198];
  heights.forEach((h, idx) => {
    ctx.fillStyle = idx % 3 === 0 ? '#3b82f6' : 'rgba(226, 232, 240, 0.72)';
    ctx.beginPath();
    ctx.roundRect(210 + idx * 62, 370 - h / 2, 34, h, 6);
    ctx.fill();
  });
  ctx.fillStyle = '#f8fafc';
  ctx.font = '600 30px "Segoe UI", "Microsoft YaHei UI", sans-serif';
  ctx.fillText('Windows Terminal Workflow · 4K HDR 60fps', 210, 178);
  ctx.fillStyle = '#94a3b8';
  ctx.font = '400 17px Consolas, monospace';
  ctx.fillText('Hardware Decode · 200% Software Gain · ASS / SRT Subtitles', 210, 214);
  return canvas.toDataURL('image/png');
}

const posterUrl = createDemoPosterUrl();
const origSetAttribute = Element.prototype.setAttribute;
function bindDemoVideo(el) {
  el.poster = posterUrl;
  el.style.background = '#0d1320 url(' + posterUrl + ') center/contain no-repeat';
  try {
    Object.defineProperty(el, 'duration', { configurable: true, get: () => 1470 });
    Object.defineProperty(el, 'currentTime', { configurable: true, get: () => 264, set: () => {} });
    Object.defineProperty(el, 'buffered', { configurable: true, get: () => ({ length: 1, start: () => 0, end: () => 620 }) });
  } catch {}
  el.addEventListener('error', (e) => { e.stopImmediatePropagation(); e.preventDefault(); }, true);
  setTimeout(() => {
    el.dispatchEvent(new Event('loadedmetadata'));
    el.dispatchEvent(new Event('timeupdate'));
  }, 80);
}
HTMLVideoElement.prototype.setAttribute = function (name, value) {
  if (String(name).toLowerCase() === 'src') {
    this.__demoSrc = value;
    bindDemoVideo(this);
    return origSetAttribute.call(this, 'poster', posterUrl);
  }
  return origSetAttribute.call(this, name, value);
};
Object.defineProperty(HTMLVideoElement.prototype, 'src', {
  configurable: true,
  get() { return this.__demoSrc || ''; },
  set(v) {
    this.__demoSrc = v;
    bindDemoVideo(this);
  }
});
HTMLVideoElement.prototype.play = function () { return Promise.resolve(); };
HTMLVideoElement.prototype.pause = function () {};

window.__readmePlayerSrc = 'demo.mp4';
${installTauriBootstrapScript()}
import { MediaPlayerView } from '/src/components/player/MediaPlayerView.tsx';
createRoot(document.getElementById('root')).render(React.createElement(MediaPlayerView));
</script></body></html>`;

export const readmeViewerFixture = `<!doctype html><html lang="zh-CN"><head><meta charset="UTF-8"><link rel="icon" href="data:,"></head>
<body style="background:#0d0f13;margin:0;"><div id="root"></div><script type="module">
import React from 'react';
import { createRoot } from 'react-dom/client';
${STYLES_IMPORTS}
${installTauriBootstrapScript()}
import { ImageViewerView } from '/src/components/viewer/ImageViewerView.tsx';
createRoot(document.getElementById('root')).render(React.createElement(ImageViewerView));
</script></body></html>`;

export const readmeProgressFixture = `<!doctype html><html lang="zh-CN"><head><meta charset="UTF-8"><link rel="icon" href="data:,"></head>
<body style="margin:0;background:transparent;"><div id="root"></div><script type="module">
import React from 'react';
import { createRoot } from 'react-dom/client';
import { DownloadProgressView } from '/src/components/progress/DownloadProgressView.tsx';
import { progressApi } from '/src/components/progress/progress-api.ts';
import '/src/styles.css';

const qs = new URLSearchParams(location.search);
const scheme = qs.get('theme') === 'dark' ? 'dark' : 'light';
const revealed = qs.get('revealed') === '1';
const expanded = qs.get('expanded') === '1';

const snapshot = {
  revision: 1,
  total_count: 2,
  completed_count: 1,
  total_speed_bps: 44_669_338,
  always_on_top: true,
  enabled: true,
  expanded,
  revealed,
  loading: false,
  summary_percent: 68.4,
  theme: scheme,
  color_scheme: scheme,
  language: 'zh-CN',
  accent_color: 'blue',
  error: null,
  completed_tasks: [
    {
      id: 'p-3',
      file_name: 'Maobu.Fetch_0.10.16_x64-setup.exe',
      status: 'completed',
      total_bytes: 5_410_652,
      downloaded_bytes: 5_410_652,
      speed_bps: 0,
      fetching_metadata: false,
      eta_seconds: null,
      can_pause: false,
      can_resume: false,
    },
  ],
  tasks: [
    {
      id: 'p-1',
      file_name: 'ubuntu-26.04-desktop-amd64.iso',
      status: 'downloading',
      total_bytes: 6_144_000_000,
      downloaded_bytes: 4_546_531_840,
      speed_bps: 31_457_280,
      fetching_metadata: false,
      eta_seconds: 51,
      can_pause: true,
      can_resume: false,
    },
    {
      id: 'p-2',
      file_name: 'archlinux-2026.11.01-x86_64.iso',
      status: 'downloading',
      total_bytes: 1_258_291_200,
      downloaded_bytes: 679_477_248,
      speed_bps: 13_212_058,
      fetching_metadata: false,
      eta_seconds: 44,
      can_pause: true,
      can_resume: false,
    },
  ],
};

progressApi.subscribe = async () => () => {};
progressApi.snapshot = async () => structuredClone(snapshot);
progressApi.pinned = async () => structuredClone(snapshot);
progressApi.expanded = async () => structuredClone(snapshot);
progressApi.revealed = async () => structuredClone(snapshot);
progressApi.interacting = async () => structuredClone(snapshot);
progressApi.openCompleted = async () => structuredClone(snapshot);
progressApi.action = async () => structuredClone(snapshot);
progressApi.showMain = async () => structuredClone(snapshot);
progressApi.dismiss = async () => structuredClone(snapshot);
progressApi.restore = async () => structuredClone(snapshot);

const rootEl = document.getElementById('root');
Object.assign(rootEl.style, {
  width: '224px',
  height: revealed ? (expanded ? '220px' : '190px') : '28px',
});
createRoot(rootEl).render(React.createElement(DownloadProgressView));
</script></body></html>`;

export const readmeCompletionFixture = `<!doctype html><html lang="zh-CN"><head><meta charset="UTF-8"><link rel="icon" href="data:,"></head>
<body style="margin:0;background:transparent;"><div id="root"></div><script type="module">
import React from 'react';
import { createRoot } from 'react-dom/client';
import { DesktopCompletionView } from '/src/components/desktop-completion/DesktopCompletionView.tsx';
import { desktopCompletionApi } from '/src/components/desktop-completion/desktop-completion-api.ts';
import '/src/styles.css';

const qs = new URLSearchParams(location.search);
const scheme = qs.get('theme') === 'dark' ? 'dark' : 'light';
const snapshot = {
  revision: 1,
  notice: {
    task_id: 'task-setup-004',
    notice_id: 101,
    title: '下载完成：Maobu.Fetch_0.10.16_x64-setup.exe',
    body: '5.16 MB · SHA-256 校验通过 · D:\\\\Downloads',
  },
  pending_count: 2,
  duration_seconds: 15,
  color_scheme: scheme,
  accent_color: 'blue',
  language: 'zh-CN',
};

desktopCompletionApi.snapshot = async () => structuredClone(snapshot);
desktopCompletionApi.subscribe = async () => () => {};
desktopCompletionApi.present = async () => structuredClone(snapshot);
desktopCompletionApi.act = async () => structuredClone(snapshot);

const rootEl = document.getElementById('root');
Object.assign(rootEl.style, { width: '352px', height: 'auto' });
createRoot(rootEl).render(React.createElement(DesktopCompletionView));
</script></body></html>`;
