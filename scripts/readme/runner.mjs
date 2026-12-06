// 自包含 README 截图生成器：自动启动临时 Vite 审查服务器与本地扩展 HTTP 服务器，输出全套浅色/深色 WebP 与 Social Preview PNG。
import fs from "node:fs";
import http from "node:http";
import path from "node:path";
import { fileURLToPath } from "node:url";
import puppeteer from "puppeteer-core";
import { createAuditServer } from "../audit/ui-server.mjs";
import { APP_VERSION, buildSelectionSampleLinks } from "./mock-data.mjs";
import {
  readmeAppFixture,
  readmeCompletionFixture,
  readmePlayerFixture,
  readmeProgressFixture,
  readmeViewerFixture,
} from "./fixtures.mjs";
import {
  composeDesktopCorner,
  composeFramedSingle,
  composeSideBySide,
  composeSocialPreview,
} from "./compositor.mjs";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const repoRoot = path.resolve(__dirname, "../..");
const outputDir = path.join(repoRoot, "docs", "assets");
const extDir = path.join(repoRoot, "extension", "src");
const svgIconPath = path.join(repoRoot, "src-tauri", "icons", "app-icon.svg");

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
// 与 src-tauri/tauri.conf.json (main) 及 src-tauri/src/lib.rs (media player) 默认窗口尺寸保持一致
const DEFAULT_WINDOW = { width: 1024, height: 720 };
const PLAYER_WINDOW = { width: 960, height: 580 };

function resolveBrowserExecutable() {
  const candidates = [
    "C:\\Program Files (x86)\\Microsoft\\Edge\\Application\\msedge.exe",
    "C:\\Program Files\\Microsoft\\Edge\\Application\\msedge.exe",
    "C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe",
  ];
  for (const p of candidates) {
    if (fs.existsSync(p)) return p;
  }
  throw new Error("未找到 Edge 或 Chrome 可执行文件");
}

function startExtensionStaticServer() {
  const mimeTypes = {
    ".html": "text/html; charset=utf-8",
    ".js": "application/javascript; charset=utf-8",
    ".css": "text/css; charset=utf-8",
    ".png": "image/png",
    ".svg": "image/svg+xml",
    ".json": "application/json; charset=utf-8",
  };
  const server = http.createServer((req, res) => {
    const reqPath = decodeURIComponent((req.url || "/").split("?")[0]);
    const safeRel = reqPath.replace(/^\/+/, "");
    const target = path.resolve(extDir, safeRel);
    if (!target.startsWith(extDir) || !fs.existsSync(target) || fs.statSync(target).isDirectory()) {
      res.writeHead(404);
      res.end("Not Found");
      return;
    }
    const ext = path.extname(target).toLowerCase();
    res.writeHead(200, { "Content-Type": mimeTypes[ext] || "application/octet-stream" });
    fs.createReadStream(target).pipe(res);
  });
  return new Promise((resolve) => {
    server.listen(0, "127.0.0.1", () => {
      const addr = server.address();
      resolve({ server, baseUrl: `http://127.0.0.1:${addr.port}` });
    });
  });
}

async function openThemePage(browser, { width, height, theme = "light", deviceScaleFactor = 2 }) {
  const page = await browser.newPage();
  await page.setViewport({ width, height, deviceScaleFactor });
  await page.emulateMediaFeatures([{ name: "prefers-color-scheme", value: theme }]);
  return page;
}

async function waitAppReady(page, url) {
  await page.goto(url, { waitUntil: "networkidle0" });
  await page.waitForSelector(".task-row .name-cell");
  await sleep(1000);
}

async function captureHeroWorkspace(browser, viteBase, theme, withDetails = true) {
  const page = await openThemePage(browser, { ...DEFAULT_WINDOW, theme });
  await waitAppReady(page, `${viteBase}/__readme-app.html?theme=${theme}`);
  await page.click(".task-row .name-cell");
  await sleep(250);
  await page.evaluate(() => window.__readmePulseSpeed?.());
  await sleep(300);
  await page.evaluate((wantOpen) => {
    const toggle = document.querySelector(".details-toggle");
    if (!toggle) return;
    const isActive = toggle.classList.contains("active");
    if (wantOpen && !isActive) toggle.click();
    if (!wantOpen && isActive) toggle.click();
  }, withDetails);
  await sleep(600);
  const buf = await page.screenshot({ type: "png" });
  await page.close();
  return buf;
}

async function captureComposerAndFilter(browser, viteBase, theme) {
  // 1) 新建任务弹窗
  const pModal = await openThemePage(browser, { ...DEFAULT_WINDOW, theme });
  await waitAppReady(pModal, `${viteBase}/__readme-app.html?theme=${theme}`);
  await pModal.click(".action-btn-primary");
  await pModal.waitForSelector(".modal-layer .dialog", { timeout: 5000 });
  await sleep(350);
  const taSelector = ".modal-layer textarea";
  if (await pModal.$(taSelector)) {
    await pModal.click(taSelector);
    await pModal.type(taSelector, "https://releases.ubuntu.com/26.04/ubuntu-26.04-desktop-amd64.iso");
  }
  await sleep(500);
  const leftBuffer = await pModal.screenshot({ type: "png" });
  await pModal.close();

  // 2) 高级筛选 + 摘要栏
  const pFilter = await openThemePage(browser, { ...DEFAULT_WINDOW, theme });
  await waitAppReady(pFilter, `${viteBase}/__readme-app.html?theme=${theme}`);
  await pFilter.click('button[title="高级筛选"]');
  await pFilter.waitForSelector(".advanced-filter-panel", { timeout: 5000 });
  await sleep(250);
  await pFilter.click(".quick-view-chip .filter-chip");
  await sleep(500);
  const rightBuffer = await pFilter.screenshot({ type: "png" });
  await pFilter.close();

  return { leftBuffer, rightBuffer };
}

async function installExtensionChromeMock(page, theme) {
  await page.evaluateOnNewDocument((extVersion, sampleLinks) => {
    const makeResponse = (msg) => {
      if (msg?.type === "health") return { ok: true, paired: true, version: extVersion };
      if (msg?.type === "recent-tasks") {
        return {
          ok: true,
          result: {
            tasks: [
              {
                id: "ext-t1",
                file_name: "ubuntu-26.04-desktop-amd64.iso",
                status: "downloading",
                total_bytes: 6_144_000_000,
                progress: 0.74,
                speed: 44_669_338,
              },
              {
                id: "ext-t2",
                file_name: "archlinux-2026.11.01-x86_64.iso",
                status: "downloading",
                total_bytes: 1_258_291_200,
                progress: 0.54,
                speed: 19_503_514,
              },
              {
                id: "ext-t3",
                file_name: "Maobu.Fetch_0.10.16_x64-setup.exe",
                status: "completed",
                total_bytes: 5_410_652,
                progress: 1,
                speed: 0,
              },
            ],
          },
        };
      }
      if (msg?.type === "sniffed-media") {
        return {
          ok: true,
          enabled: true,
          items: [
            { kind: "stream", name: "4K_HDR_Master_Playlist.m3u8", url: "https://cdn.example.invalid/hls/4k_master.m3u8" },
          ],
        };
      }
      if (msg?.type === "send" || msg?.type === "grab-page-resources") {
        return { ok: true };
      }
      return { ok: true };
    };

    const storageData = {
      intercept: true,
      minSizeMb: 1,
      takeoverMode: "auto",
      autoDelayMs: 1500,
      interceptMagnet: true,
      mediaQuality: "best",
      subtitlePref: "all",
      customMediaDomains: [],
      siteChoices: {},
      fabHiddenHosts: [],
    };
    const sessionData = {
      "media:101": [
        { title: "Bilibili_4K_HDR_60fps_Video.mp4", url: "https://cdn.example.invalid/video/Bilibili_4K_HDR_60fps_Video.mp4", type: "video/mp4 · 4K DASH" },
        { title: "Hi-Res_Audio_Track.m4a", url: "https://cdn.example.invalid/audio/Hi-Res_Audio_Track.m4a", type: "audio/mp4 · FLAC" },
      ],
    };

    window.chrome = {
      runtime: {
        lastError: null,
        getManifest: () => ({ version: extVersion }),
        getURL: (p) => p,
        reload: () => {},
        sendMessage: (msg, cb) => {
          const res = makeResponse(msg);
          if (typeof cb === "function") cb(res);
          return Promise.resolve(res);
        },
      },
      storage: {
        local: {
          get: (keys, cb) => {
            const out = { ...storageData };
            if (typeof cb === "function") cb(out);
            return Promise.resolve(out);
          },
          set: (patch, cb) => {
            Object.assign(storageData, patch || {});
            if (typeof cb === "function") cb();
            return Promise.resolve();
          },
          remove: (keys, cb) => {
            if (typeof cb === "function") cb();
            return Promise.resolve();
          },
        },
        session: {
          get: (keys, cb) => {
            if (typeof cb === "function") cb(sessionData);
            return Promise.resolve(sessionData);
          },
        },
      },
      cookies: {
        getAll: (_details, cb) => {
          const list = [{ name: "SESSDATA", value: "demo-token", domain: ".bilibili.com" }];
          if (typeof cb === "function") cb(list);
          return Promise.resolve(list);
        },
      },
      tabs: {
        query: (_q, cb) => {
          const tabs = [{ id: 101, url: "https://www.bilibili.com/video/BV1Maobu4K60", title: "猫步 4K HDR 测试视频", incognito: false }];
          if (typeof cb === "function") cb(tabs);
          return Promise.resolve(tabs);
        },
        create: () => {},
      },
      __sampleLinks: sampleLinks,
    };
  }, APP_VERSION, buildSelectionSampleLinks());
  await page.emulateMediaFeatures([{ name: "prefers-color-scheme", value: theme }]);
}

async function captureExtensionSuite(browser, extBase, theme) {
  // 1) Popup（在线态 + 任务 + 嗅探 + 站点决策）
  const pPop = await openThemePage(browser, { width: 392, height: 820, theme });
  await installExtensionChromeMock(pPop, theme);
  await pPop.goto(`${extBase}/popup.html`, { waitUntil: "networkidle0" });
  await sleep(600);
  const popHeight = await pPop.evaluate(() => Math.min(820, Math.max(660, document.documentElement.scrollHeight + 8)));
  await pPop.setViewport({ width: 392, height: popHeight, deviceScaleFactor: 2 });
  await sleep(150);
  const leftBuffer = await pPop.screenshot({ type: "png" });
  await pPop.close();

  // 2) Selection 批量链接与资源提取器
  const pSel = await openThemePage(browser, { width: 520, height: 680, theme });
  await installExtensionChromeMock(pSel, theme);
  const hashPayload = encodeURIComponent(JSON.stringify(buildSelectionSampleLinks()));
  await pSel.goto(`${extBase}/selection.html#${hashPayload}`, { waitUntil: "networkidle0" });
  await sleep(450);
  const rightBuffer = await pSel.screenshot({ type: "png" });
  await pSel.close();

  return { leftBuffer, rightBuffer };
}

async function capturePlayerAndViewer(browser, viteBase) {
  // 1) 影院播放器 + 播放列表抽屉 + 双语字幕
  const pPlay = await openThemePage(browser, { ...PLAYER_WINDOW, theme: "dark" });
  await pPlay.goto(`${viteBase}/__readme-player.html`, { waitUntil: "networkidle0" });
  await pPlay.waitForSelector(".maobu-player-root");
  await sleep(600);
  await pPlay.evaluate(() => {
    const btns = Array.from(document.querySelectorAll(".maobu-player-icon-btn"));
    const listBtn = btns.find((b) => (b.getAttribute("title") || "").includes("播放列表"));
    if (listBtn) listBtn.click();
  });
  await sleep(400);
  const leftBuffer = await pPlay.screenshot({ type: "png" });
  await pPlay.close();

  // 2) 原生石墨灰看图器 + 信息抽屉 + 缩略图胶卷
  const pView = await openThemePage(browser, { ...PLAYER_WINDOW, theme: "dark" });
  await pView.goto(`${viteBase}/__readme-viewer.html`, { waitUntil: "networkidle0" });
  await pView.waitForSelector(".maobu-viewer-image");
  await sleep(500);
  await pView.evaluate(() => {
    const stripBtn = document.querySelector('button[title*="缩略图胶卷"]');
    if (stripBtn) stripBtn.click();
    const infoBtn = document.querySelector('button[title*="图片属性"]');
    if (infoBtn) infoBtn.click();
  });
  await sleep(450);
  const rightBuffer = await pView.screenshot({ type: "png" });
  await pView.close();

  return { leftBuffer, rightBuffer };
}

async function captureFloatingAndCompletion(browser, viteBase, theme) {
  // 1) 224×28 紧凑悬浮条
  const pStrip = await openThemePage(browser, { width: 224, height: 28, theme });
  await pStrip.goto(`${viteBase}/__readme-progress.html?theme=${theme}&revealed=0&expanded=0`, { waitUntil: "networkidle0" });
  await sleep(350);
  const stripBuffer = await pStrip.screenshot({ type: "png", omitBackground: true });
  await pStrip.close();

  // 2) 展开的悬浮进度面板
  const pExp = await openThemePage(browser, { width: 224, height: 220, theme });
  await pExp.goto(`${viteBase}/__readme-progress.html?theme=${theme}&revealed=1&expanded=1`, { waitUntil: "networkidle0" });
  await sleep(350);
  const expandedBuffer = await pExp.screenshot({ type: "png", omitBackground: true });
  await pExp.close();

  // 3) 独立桌面完成提醒卡片
  const pComp = await openThemePage(browser, { width: 352, height: 200, theme });
  await pComp.goto(`${viteBase}/__readme-completion.html?theme=${theme}`, { waitUntil: "networkidle0" });
  await sleep(350);
  const compHeight = await pComp.evaluate(() => Math.ceil(document.getElementById("root").getBoundingClientRect().height) || 120);
  await pComp.setViewport({ width: 352, height: compHeight, deviceScaleFactor: 2 });
  await sleep(150);
  const completionBuffer = await pComp.screenshot({ type: "png", omitBackground: true });
  await pComp.close();

  return { stripBuffer, expandedBuffer, completionBuffer };
}

async function captureSettingsSection(browser, viteBase, theme, sectionText) {
  const page = await openThemePage(browser, { ...DEFAULT_WINDOW, theme });
  await waitAppReady(page, `${viteBase}/__readme-app.html?theme=${theme}`);
  await page.click(".nav-settings");
  await page.waitForSelector(".settings-page", { timeout: 5000 });
  await sleep(250);
  await page.evaluate((target) => {
    const btns = Array.from(document.querySelectorAll(".settings-nav-list .nav-item"));
    const match = btns.find((b) => b.textContent?.includes(target));
    if (match) match.click();
  }, sectionText);
  await sleep(400);
  if (sectionText === "关于") {
    const extInput = await page.$('input[placeholder*="0.6.9"]');
    if (extInput) {
      await extInput.type(APP_VERSION);
      await extInput.evaluate((el) => el.blur());
    }
    await page.evaluate(() => {
      const headings = Array.from(document.querySelectorAll("h3, h2"));
      const compat = headings.find((el) => el.textContent?.includes("平台兼容性"));
      if (compat) compat.scrollIntoView({ block: "start" });
    });
    await sleep(200);
  }
  const buf = await page.screenshot({ type: "png" });
  await page.close();
  return buf;
}

export async function runReadmeScreenshots() {
  if (!fs.existsSync(outputDir)) fs.mkdirSync(outputDir, { recursive: true });
  // 清理旧版过期截屏（仅限旧命名）
  for (const name of fs.readdirSync(outputDir)) {
    if (/^\d{2}_.*\.(webp|png)$/i.test(name) || name === "social_preview.png") {
      fs.unlinkSync(path.join(outputDir, name));
    }
  }

  const viteServer = await createAuditServer(path.join(repoRoot, "docs", "audits", "readme-gen"), {
    "/__readme-app.html": readmeAppFixture,
    "/__readme-player.html": readmePlayerFixture,
    "/__readme-viewer.html": readmeViewerFixture,
    "/__readme-progress.html": readmeProgressFixture,
    "/__readme-completion.html": readmeCompletionFixture,
  });
  await viteServer.listen();
  const viteAddr = viteServer.httpServer.address();
  const viteBase = `http://127.0.0.1:${viteAddr.port}`;
  const extServer = await startExtensionStaticServer();

  const browser = await puppeteer.launch({
    executablePath: resolveBrowserExecutable(),
    headless: true,
    args: [
      "--no-sandbox",
      "--disable-setuid-sandbox",
      "--font-render-hinting=medium",
      "--enable-font-antialiasing",
    ],
  });

  try {
    for (const theme of ["light", "dark"]) {
      const heroBuf = await captureHeroWorkspace(browser, viteBase, theme, true);
      await composeFramedSingle(browser, {
        buffer: heroBuf,
        theme,
        width: DEFAULT_WINDOW.width + 40,
        height: DEFAULT_WINDOW.height + 40,
        outPath: path.join(outputDir, `01_hero_workspace_${theme}.webp`),
      });
      console.log(`Generated 01_hero_workspace_${theme}.webp`);

      const composer = await captureComposerAndFilter(browser, viteBase, theme);
      await composeSideBySide(browser, {
        ...composer,
        leftTitle: "新建任务弹窗（URL 规范化 / 分片与目录设置）",
        rightTitle: "高级筛选面板（快捷视图 · 多维过滤）",
        leftFlex: 1,
        rightFlex: 1,
        theme,
        width: 1400,
        height: 544,
        fit: "contain",
        outPath: path.join(outputDir, `02_composer_and_filter_${theme}.webp`),
      });
      console.log(`Generated 02_composer_and_filter_${theme}.webp`);

      const extShots = await captureExtensionSuite(browser, extServer.baseUrl, theme);
      await composeSideBySide(browser, {
        ...extShots,
        leftTitle: "Chrome / Edge MV3 扩展弹窗（在线状态 · 实时进度 · 登录态）",
        rightTitle: "猫步资源与批量链接提取器（多类型分类筛选）",
        leftFlex: 0.78,
        rightFlex: 1.04,
        theme,
        width: 1140,
        height: 840,
        fit: "contain",
        outPath: path.join(outputDir, `03_extension_suite_${theme}.webp`),
      });
      console.log(`Generated 03_extension_suite_${theme}.webp`);

      const floatingShots = await captureFloatingAndCompletion(browser, viteBase, theme);
      await composeDesktopCorner(browser, {
        ...floatingShots,
        theme,
        width: 1200,
        height: 500,
        outPath: path.join(outputDir, `05_floating_and_completion_${theme}.webp`),
      });
      console.log(`Generated 05_floating_and_completion_${theme}.webp`);

      const dlSettingsBuf = await captureSettingsSection(browser, viteBase, theme, "下载");
      await composeFramedSingle(browser, {
        buffer: dlSettingsBuf,
        theme,
        width: DEFAULT_WINDOW.width + 40,
        height: DEFAULT_WINDOW.height + 40,
        outPath: path.join(outputDir, `06_settings_workbench_${theme}.webp`),
      });
      console.log(`Generated 06_settings_workbench_${theme}.webp`);

      const mediaSettingsBuf = await captureSettingsSection(browser, viteBase, theme, "媒体");
      const aboutSettingsBuf = await captureSettingsSection(browser, viteBase, theme, "关于");
      await composeSideBySide(browser, {
        leftBuffer: mediaSettingsBuf,
        rightBuffer: aboutSettingsBuf,
        leftTitle: "媒体增强内核按需管理 & Windows 文件关联",
        rightTitle: "主流音视频 / 网盘平台兼容矩阵与版本信息",
        leftFlex: 1,
        rightFlex: 1,
        theme,
        width: 1400,
        height: 544,
        fit: "contain",
        outPath: path.join(outputDir, `07_platform_matrix_${theme}.webp`),
      });
      console.log(`Generated 07_platform_matrix_${theme}.webp`);
    }

    const mediaTools = await capturePlayerAndViewer(browser, viteBase);
    await composeSideBySide(browser, {
      ...mediaTools,
      leftTitle: "内置影院播放器（浮动 Dock · 字幕挂载 · 播放列表抽屉）",
      rightTitle: "猫步原生看图器（石墨灰画布 · 属性抽屉 · 缩略图胶卷）",
      leftFlex: 1,
      rightFlex: 1,
      theme: "dark",
      width: 1400,
      height: 480,
      fit: "contain",
      outPath: path.join(outputDir, "04_player_and_viewer.webp"),
    });
    console.log("Generated 04_player_and_viewer.webp");

    const heroSocialBuf = await captureHeroWorkspace(browser, viteBase, "dark", false);
    await composeSocialPreview(browser, {
      heroDarkBuffer: heroSocialBuf,
      svgIconPath,
      appVersion: APP_VERSION,
      outPath: path.join(outputDir, "social_preview.png"),
    });
    console.log("Generated social_preview.png");
  } finally {
    await browser.close();
    await viteServer.close();
    extServer.server.close();
  }
}
