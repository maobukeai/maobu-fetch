import assert from "node:assert/strict";
import { mkdir } from "node:fs/promises";
import { join } from "node:path";

const VIEWPORTS = [
  { width: 320, height: 568, deviceScaleFactor: 1.25, tag: "320" },
  { width: 360, height: 800, deviceScaleFactor: 2, tag: "360" },
  { width: 390, height: 844, deviceScaleFactor: 2, tag: "390" },
];

const SHOWCASE_VIEWPORT = { width: 390, height: 844, deviceScaleFactor: 2 };
const LAN_SESSION_KEY = "maobu_lan_recent_session_v1";
const VALID_LAN_ADDR = "192.168.1.8:45123";
const VALID_LAN_KEY = "MaobuLanDropKey_0123456789abcdefghijkLMNOPQ";
const VALID_LAN_URI = `maobu-lan://v1?addr=${encodeURIComponent(VALID_LAN_ADDR)}&k=${encodeURIComponent(VALID_LAN_KEY)}`;
const CURL_TEST_RAW_URL = "https://alice:supersecret@mirror.example.org/releases/maobu-v4.tar.gz";

async function dismissToast(page) {
  await page.evaluate(() => {
    document.querySelector(".toast")?.click();
  });
}

async function setTheme(page, theme) {
  await page.emulateMediaFeatures([
    { name: "prefers-color-scheme", value: theme },
    { name: "prefers-reduced-motion", value: "no-preference" },
  ]);
  await page.evaluate(next => {
    document.documentElement.dataset.theme = next;
  }, theme);
}

async function closeSheetIfOpen(page) {
  const closed = await page.evaluate(() => {
    const sheet = document.querySelector(".sheet");
    if (!sheet) return false;
    const closeBtn = sheet.querySelector("button.sheetClose");
    if (closeBtn && !closeBtn.disabled) {
      closeBtn.click();
      return true;
    }
    const cancel = Array.from(sheet.querySelectorAll("button")).find(
      b => !b.disabled && /^(取消|关闭|完成)$/.test((b.innerText || "").trim() || b.getAttribute("aria-label") || ""),
    );
    if (cancel) {
      cancel.click();
      return true;
    }
    return false;
  });
  if (closed) {
    await page.waitForSelector(".sheet", { hidden: true, timeout: 4000 });
  }
}

async function clickButtonIn(page, scopeSelector, pattern, description) {
  const regexSource = pattern instanceof RegExp ? pattern.source : null;
  const regexFlags = pattern instanceof RegExp ? pattern.flags : "";
  const exactText = pattern instanceof RegExp ? null : String(pattern);

  await page.waitForFunction(
    (scope, exact, src, flags) => {
      const root = document.querySelector(scope);
      if (!root) return false;
      const re = src ? new RegExp(src, flags) : null;
      return Array.from(root.querySelectorAll("button")).some(btn => {
        if (btn.disabled) return false;
        const rect = btn.getBoundingClientRect();
        if (rect.width <= 0 || rect.height <= 0) return false;
        const text = (btn.innerText || "").trim();
        const aria = (btn.getAttribute("aria-label") || "").trim();
        return re ? re.test(text) || re.test(aria) : text === exact || aria === exact;
      });
    },
    { timeout: 5000 },
    scopeSelector,
    exactText,
    regexSource,
    regexFlags,
  ).catch(() => {
    throw new Error(`Button unavailable in ${scopeSelector}: ${description}`);
  });

  const clicked = await page.evaluate(
    (scope, exact, src, flags) => {
      const root = document.querySelector(scope);
      if (!root) return false;
      const re = src ? new RegExp(src, flags) : null;
      const target = Array.from(root.querySelectorAll("button")).find(btn => {
        if (btn.disabled) return false;
        const rect = btn.getBoundingClientRect();
        if (rect.width <= 0 || rect.height <= 0) return false;
        const text = (btn.innerText || "").trim();
        const aria = (btn.getAttribute("aria-label") || "").trim();
        return re ? re.test(text) || re.test(aria) : text === exact || aria === exact;
      });
      if (!target) return false;
      target.scrollIntoView({ block: "center", inline: "nearest" });
      target.click();
      return true;
    },
    scopeSelector,
    exactText,
    regexSource,
    regexFlags,
  );
  assert.equal(clicked, true, `Failed to click button in ${scopeSelector}: ${description}`);
}

async function assertNoHorizontalOverflow(page, scopeSelectors, contextLabel) {
  const report = await page.evaluate(selectors => {
    const doc = document.documentElement;
    const issues = [];
    if (doc.scrollWidth > doc.clientWidth + 1) {
      issues.push(`documentElement scrollWidth=${doc.scrollWidth} > clientWidth=${doc.clientWidth}`);
    }
    for (const sel of selectors) {
      for (const el of document.querySelectorAll(sel)) {
        const rect = el.getBoundingClientRect();
        if (rect.width <= 0 || rect.height <= 0) continue;
        const cs = getComputedStyle(el);
        if (cs.overflowX === "auto" || cs.overflowX === "scroll") continue;
        if (el.scrollWidth > el.clientWidth + 1) {
          issues.push(`${sel} scrollWidth=${el.scrollWidth} > clientWidth=${el.clientWidth}`);
        }
      }
    }
    return issues;
  }, scopeSelectors);
  assert.deepEqual(report, [], `Horizontal overflow detected (${contextLabel}): ${report.join("; ")}`);
}

async function seedRound4Fixtures(page) {
  await page.evaluate(curlRawUrl => {
    const now = Date.now();
    const sched1 = {
      id: "r4-sched-1",
      file_name: "夜间备份-系统镜像A.iso",
      status: "scheduled",
      task_kind: "http",
      url: "https://mirror.example.org/night-backup-a.iso",
      source: "mobile",
      created_at: now - 120_000,
      scheduled_at: now + 45 * 60_000,
      downloaded_bytes: 0,
      total_bytes: 256 * 1024 * 1024,
      speed: 0,
      connection_count: 8,
    };
    const sched2 = {
      id: "r4-sched-2",
      file_name: "凌晨归档-素材包B.zip",
      status: "scheduled",
      task_kind: "http",
      url: "https://mirror.example.org/archive-pack-b.zip",
      source: "mobile",
      created_at: now - 90_000,
      scheduled_at: now + 135 * 60_000,
      downloaded_bytes: 0,
      total_bytes: 48 * 1024 * 1024,
      speed: 0,
      connection_count: 4,
    };
    window.scheduledBatchFixtures = [sched1, sched2];
    window.linkParityFixture = { id: "r4-curl-task", original: curlRawUrl };
    const tasks = [
      {
        id: "http-seg",
        file_name: "Maobu-Release-2026.iso",
        status: "downloading",
        task_kind: "http",
        url: "https://mirror.example.org/linux.iso",
        source: "mobile",
        created_at: now - 60_000,
        downloaded_bytes: 28 * 1024 * 1024,
        total_bytes: 64 * 1024 * 1024,
        speed: 4_850_000,
        eta_seconds: 8,
        connection_count: 8,
        active_connections: 8,
        priority: 1000,
        per_task_speed_limit: 512 * 1024,
        accepts_ranges: true,
      },
      {
        id: "r4-curl-task",
        file_name: "发行版归档-v4.tar.gz",
        status: "paused",
        task_kind: "http",
        url: "https://mirror.example.org/releases/maobu-v4.tar.gz",
        source: "mobile",
        created_at: now - 300_000,
        downloaded_bytes: 12 * 1024 * 1024,
        total_bytes: 42 * 1024 * 1024,
        speed: 0,
        connection_count: 4,
        accepts_ranges: true,
      },
      {
        id: "r4-large-done",
        file_name: "4K-城市航拍纪录片.mp4",
        status: "completed",
        task_kind: "http",
        url: "https://cinema.maobu.test/city-4k.mp4",
        source: "mobile",
        created_at: now - 3_600_000,
        completed_at: now - 1_800_000,
        downloaded_bytes: 180 * 1024 * 1024,
        total_bytes: 180 * 1024 * 1024,
        speed: 0,
        connection_count: 8,
      },
      {
        id: "done-img",
        file_name: "海岸矢量海报-透明底.png",
        status: "completed",
        task_kind: "http",
        url: "https://gallery.example.net/poster-alpha.png",
        source: "mobile",
        created_at: now - 86_400_000,
        completed_at: now - 86_400_000 + 30_000,
        downloaded_bytes: 6 * 1024 * 1024,
        total_bytes: 6 * 1024 * 1024,
        speed: 0,
        connection_count: 2,
      },
      {
        id: "r4-audio-done",
        file_name: "无损音频合集-FLAC.flac",
        status: "completed",
        task_kind: "http",
        url: "https://podcast.example.org/lossless.flac",
        source: "mobile",
        created_at: now - 2 * 86_400_000,
        completed_at: now - 2 * 86_400_000 + 20_000,
        downloaded_bytes: 34 * 1024 * 1024,
        total_bytes: 34 * 1024 * 1024,
        speed: 0,
        connection_count: 4,
      },
      {
        id: "r4-failed",
        file_name: "大模型权重包-1.4GB.tar.gz",
        status: "failed",
        task_kind: "http",
        url: "https://weights.example.net/model-1.4g.tar.gz",
        source: "mobile",
        created_at: now - 4 * 86_400_000,
        downloaded_bytes: 200 * 1024 * 1024,
        total_bytes: 1_503_238_554,
        speed: 0,
        connection_count: 8,
        error: "HTTP 503 Service Unavailable",
      },
      sched1,
      sched2,
    ];
    window.maobuEvents([{ name: "snapshot", payload: tasks }]);
  }, CURL_TEST_RAW_URL);
}

async function ensureTasksAllTab(page) {
  await clickButtonIn(page, ".bottomNav", "任务列表", "Tasks bottom nav tab");
  await page.waitForSelector(".mainTabPanel", { timeout: 5000 });
  await clickButtonIn(page, ".mainTabPanel", /^全部/, "Tasks All status tab");
  await page.waitForSelector(".taskRow", { timeout: 5000 });
}

async function openTaskDetailByName(page, filename) {
  const opened = await page.evaluate(name => {
    const btn = Array.from(document.querySelectorAll(".taskRow .taskMain")).find(
      el => (el.textContent || "").includes(name),
    );
    if (!btn) return false;
    btn.scrollIntoView({ block: "center", inline: "nearest" });
    btn.click();
    return true;
  }, filename);
  assert.equal(opened, true, `Failed to open TaskDetail for ${filename}`);
  await page.waitForSelector('.sheet.taskDetailSheet[data-state="open"]', { timeout: 5000 });
}

async function openLanDropSheet(page) {
  await clickButtonIn(page, ".topBar", "批量操作", "Open BatchActionsDialog");
  await page.waitForSelector('.wsBatchDialog[data-state="open"]', { timeout: 5000 });
  await clickButtonIn(page, ".wsBatchDialog", /局域网扫码传链接/, "Open LanDropSheet from BatchActionsDialog");
  await page.waitForSelector('.sheet.lanDropDialog[data-state="open"]', { timeout: 5000 });
}

async function checkImageViewerParity(page, showcaseDir) {
  await page.setViewport(SHOWCASE_VIEWPORT);
  await setTheme(page, "light");
  await dismissToast(page);

  await clickButtonIn(page, ".bottomNav", "媒体库", "Switch to Media Library tab");
  await page.waitForSelector(".mlRoot", { timeout: 5000 });
  await clickButtonIn(page, ".mlRoot", /打开图片 海岸矢量海报-透明底\.png/, "Open completed image in MobileImageViewer");
  await page.waitForSelector(".mvOverlay .mvCanvasImg.hasDimensions", { timeout: 6000 });

  // Verify initial dark backdrop
  const initialStage = await page.$eval(".mvStage", el => ({
    checker: el.classList.contains("mvCheckerboard"),
    light: el.classList.contains("mvBackdropLight"),
  }));
  assert.deepEqual(initialStage, { checker: false, light: false }, "Viewer must start in dark backdrop mode");

  // Open More tools menu and cycle backdrop: dark -> checker
  await clickButtonIn(page, ".mvTopBar", "更多看图工具", "Open viewer extra tools menu");
  await page.waitForSelector(".mvExtraTools", { timeout: 4000 });
  await clickButtonIn(page, ".mvExtraTools", /背景：深色沉浸/, "Cycle backdrop dark -> checker");

  const checkerState = await page.evaluate(() => {
    const stage = document.querySelector(".mvStage");
    const bgImage = stage ? getComputedStyle(stage).backgroundImage : "";
    const feedback = document.querySelector(".mvFeedback");
    return {
      hasCheckerClass: Boolean(stage?.classList.contains("mvCheckerboard")),
      hasLightClass: Boolean(stage?.classList.contains("mvBackdropLight")),
      bgImage,
      feedbackRole: feedback?.getAttribute("role") || "",
      feedbackText: (feedback?.textContent || "").trim(),
    };
  });
  assert.equal(checkerState.hasCheckerClass, true, "Stage must have .mvCheckerboard class in checker mode");
  assert.equal(checkerState.hasLightClass, false, "Stage must not have .mvBackdropLight in checker mode");
  assert.ok(
    checkerState.bgImage.includes("linear-gradient") && !checkerState.bgImage.includes("data:"),
    `Checkerboard backdrop must use pure CSS linear-gradient with 0 data: URLs (got: ${checkerState.bgImage})`,
  );
  assert.equal(checkerState.feedbackRole, "status", "Backdrop toast must use non-alert role='status'");

  // Toggle vertical flip via button and verify keyboard shortcut 'v'
  await clickButtonIn(page, ".mvExtraTools", "垂直翻转", "Enable vertical flip via toolbar button");
  const flippedTransform = await page.$eval(".mvCanvasImg", el => el.style.transform || "");
  assert.ok(flippedTransform.includes("scaleY(-1)"), `Expected scaleY(-1) after flipV (got: ${flippedTransform})`);

  await page.keyboard.press("v");
  const unflippedTransform = await page.$eval(".mvCanvasImg", el => el.style.transform || "");
  assert.ok(unflippedTransform.includes("scaleY(1)"), `Keyboard 'v' must toggle flipV off (got: ${unflippedTransform})`);

  await page.keyboard.press("v");
  const refliippedTransform = await page.$eval(".mvCanvasImg", el => el.style.transform || "");
  assert.ok(refliippedTransform.includes("scaleY(-1)"), `Keyboard 'v' must toggle flipV back on (got: ${refliippedTransform})`);

  // Zoom in -> assert .mvZoomPill appears
  await clickButtonIn(page, ".mvToolbar", "放大", "Zoom in image");
  await clickButtonIn(page, ".mvToolbar", "放大", "Zoom in image 2x");
  await page.waitForSelector(".mvZoomPill", { timeout: 4000 });
  const zoomPillText = await page.$eval(".mvZoomPill", el => (el.textContent || "").trim());
  assert.match(zoomPillText, /\d+%\s*·\s*重置/, `Zoom reset pill must display percentage and 重置 (got: ${zoomPillText})`);

  await assertNoHorizontalOverflow(
    page,
    [".mvOverlay", ".mvBottom", ".mvExtraTools", ".mvZoomPill"],
    "viewer-checker-390-light",
  );
  if (showcaseDir) {
    await page.screenshot({ path: join(showcaseDir, "r4-mobile-viewer-checker-light.png") });
  }

  // Click .mvZoomPill -> resets zoom cleanly and hides pill
  await page.click(".mvZoomPill");
  await page.waitForSelector(".mvZoomPill", { hidden: true, timeout: 4000 });

  // Cycle backdrop: checker -> light -> dark
  await clickButtonIn(page, ".mvExtraTools", /背景：透明棋盘格/, "Cycle backdrop checker -> light");
  const lightState = await page.evaluate(() => {
    const stage = document.querySelector(".mvStage");
    return {
      hasCheckerClass: Boolean(stage?.classList.contains("mvCheckerboard")),
      hasLightClass: Boolean(stage?.classList.contains("mvBackdropLight")),
      bgImage: stage ? getComputedStyle(stage).backgroundImage : "",
    };
  });
  assert.equal(lightState.hasLightClass, true, "Stage must have .mvBackdropLight in light mode");
  assert.equal(lightState.hasCheckerClass, false, "Stage must not have .mvCheckerboard in light mode");
  assert.equal(lightState.bgImage, "none", "Light backdrop must have no gradient image");

  await clickButtonIn(page, ".mvExtraTools", /背景：浅灰校色/, "Cycle backdrop light -> dark");
  const backToDark = await page.$eval(".mvStage", el => ({
    checker: el.classList.contains("mvCheckerboard"),
    light: el.classList.contains("mvBackdropLight"),
  }));
  assert.deepEqual(backToDark, { checker: false, light: false }, "Backdrop must cycle back to dark");

  await clickButtonIn(page, ".mvTopBar", "返回", "Close MobileImageViewer");
  await page.waitForSelector(".mvOverlay", { hidden: true, timeout: 5000 });
}

async function checkLanDropRecentSession(page, showcaseDir) {
  await page.setViewport(SHOWCASE_VIEWPORT);
  await setTheme(page, "dark");
  await ensureTasksAllTab(page);
  await dismissToast(page);

  // Trigger real maobu-lan://v1 URI via incoming handler -> applies URI & persists 5-min sessionStorage record.
  await page.evaluate((storageKey, uri) => {
    sessionStorage.removeItem(storageKey);
    window.maobuIncoming({ lanDrop: uri });
  }, LAN_SESSION_KEY, VALID_LAN_URI);
  await page.waitForSelector('.sheet.lanDropDialog[data-state="open"]', { timeout: 5000 });
  await page.waitForSelector(".lanConnectedBanner", { timeout: 5000 });

  const persisted = await page.evaluate(storageKey => sessionStorage.getItem(storageKey), LAN_SESSION_KEY);
  assert.ok(persisted && persisted.includes(VALID_LAN_ADDR), "Applying valid maobu-lan:// URI must save 5-min ephemeral session");

  await closeSheetIfOpen(page);

  // Reopen LanDropSheet -> non-alert reuse chip renders with remaining minutes
  await openLanDropSheet(page);
  await page.waitForSelector(".lanRecentChip", { timeout: 5000 });
  const chipInfo = await page.$eval(".lanRecentChip", el => ({
    role: el.getAttribute("role"),
    text: (el.textContent || "").trim(),
  }));
  assert.notEqual(chipInfo.role, "alert", "Recent LAN session chip must not use role='alert'");
  assert.equal(chipInfo.role, "group", "Recent LAN session chip must use role='group'");
  assert.ok(chipInfo.text.includes("复用最近连接"), `Chip must show 复用最近连接 (got: ${chipInfo.text})`);
  assert.ok(chipInfo.text.includes(VALID_LAN_ADDR), `Chip must show recent addr (got: ${chipInfo.text})`);
  assert.match(chipInfo.text, /剩余\s*[1-5]\s*分钟/, `Chip must display remaining minutes (got: ${chipInfo.text})`);

  await assertNoHorizontalOverflow(page, [".sheet.lanDropDialog", ".lanRecentChip"], "landrop-recent-390-dark");
  if (showcaseDir) {
    await page.screenshot({ path: join(showcaseDir, "r4-mobile-landrop-recent-dark.png") });
  }

  // 1-tap reuse applies addr & key and marks target connected
  await clickButtonIn(page, ".lanRecentChip", /复用最近连接/, "Click 1-tap recent LAN reuse chip");
  await page.waitForSelector(".lanConnectedBanner", { timeout: 4000 });
  const fieldValues = await page.evaluate(() => {
    const inputs = Array.from(document.querySelectorAll(".lanFields input"));
    return inputs.map(input => input.value);
  });
  assert.deepEqual(fieldValues, [VALID_LAN_ADDR, VALID_LAN_KEY], "1-tap reuse must populate addr and key inputs");

  // Reopen and verify × clears ephemeral session
  await closeSheetIfOpen(page);
  await openLanDropSheet(page);
  await page.waitForSelector(".lanRecentChip", { timeout: 5000 });
  await clickButtonIn(page, ".lanRecentChip", "清除最近连接", "Clear recent LAN session via × button");
  await page.waitForSelector(".lanRecentChip", { hidden: true, timeout: 4000 });
  const afterClear = await page.evaluate(storageKey => sessionStorage.getItem(storageKey), LAN_SESSION_KEY);
  assert.equal(afterClear, null, "Clicking × must remove maobu_lan_recent_session_v1 from sessionStorage");

  await closeSheetIfOpen(page);
}

async function checkSafeCopyAsCurl(page) {
  await page.setViewport(SHOWCASE_VIEWPORT);
  await setTheme(page, "light");
  await ensureTasksAllTab(page);
  await dismissToast(page);

  await openTaskDetailByName(page, "发行版归档-v4.tar.gz");
  await clickButtonIn(page, ".taskDetailSheet", "信息与操作", "Switch TaskDetail to Info tab");

  // Expand 下载预检 section
  const expanded = await page.evaluate(() => {
    const details = Array.from(document.querySelectorAll(".taskDetailSheet details.taskNetworkSection")).find(
      el => (el.querySelector("summary")?.textContent || "").includes("下载预检"),
    );
    if (!details) return false;
    details.open = true;
    details.scrollIntoView({ block: "center" });
    return true;
  });
  assert.equal(expanded, true, "TaskPrecheckSection (下载预检) must exist on HTTP task detail");

  const copiedBefore = await page.evaluate(() => (window.copiedTexts || []).length);
  await clickButtonIn(page, ".taskDetailSheet", "复制为 cURL（不含凭据）", "Click safe Copy as cURL button");

  await page.waitForFunction(
    prevLen => (window.copiedTexts || []).length > prevLen,
    { timeout: 4000 },
    copiedBefore,
  );
  const copiedEntry = await page.evaluate(() => window.copiedTexts.at(-1));
  assert.equal(copiedEntry?.label, "cURL", `Expected copy_text label 'cURL' (got: ${JSON.stringify(copiedEntry)})`);
  assert.equal(
    copiedEntry?.text,
    "curl -L 'https://mirror.example.org/releases/maobu-v4.tar.gz'",
    `Safe cURL must strip URL userinfo and quote cleanly (got: ${copiedEntry?.text})`,
  );
  assert.ok(!/alice|supersecret|cookie|authorization/i.test(copiedEntry.text), "cURL output must contain zero credentials");

  await page.waitForFunction(
    () => (document.querySelector(".taskDetailSheet details.taskNetworkSection .notice")?.textContent || "")
      .includes("已移除敏感凭据"),
    { timeout: 4000 },
  );
  await assertNoHorizontalOverflow(page, [".taskDetailSheet", ".taskNetworkSection"], "copy-curl-390-light");
  await closeSheetIfOpen(page);
}

async function checkFilterSmartAndSizePresets(page, showcaseDir) {
  await page.setViewport(SHOWCASE_VIEWPORT);
  await setTheme(page, "light");
  await ensureTasksAllTab(page);
  await dismissToast(page);

  await clickButtonIn(page, ".topBar", "排序与筛选", "Open FilterSheet");
  await page.waitForSelector('.sheet.taskFilterSheet[data-state="open"]', { timeout: 5000 });

  const smartLabels = await page.$$eval(
    '.taskFilterSheet [role="group"][aria-label="智能快筛"] button',
    btns => btns.map(b => (b.textContent || "").trim()),
  );
  assert.deepEqual(
    smartLabels,
    ["今日任务", "大文件 ≥100MB", "异常待处理", "活跃传输中"],
    `FilterSheet must render all 4 smart presets (got: ${JSON.stringify(smartLabels)})`,
  );

  // Toggle 大文件 ≥100MB + 今日任务 active and capture Light showcase
  await clickButtonIn(page, '.taskFilterSheet [aria-label="智能快筛"]', /^大文件 ≥100MB/, "Toggle 大文件 ≥100MB");
  await clickButtonIn(page, '.taskFilterSheet [aria-label="智能快筛"]', /^今日任务/, "Toggle 今日任务");
  const pressedState = await page.$$eval(
    '.taskFilterSheet [aria-label="智能快筛"] button',
    btns => btns.map(b => ({ text: (b.textContent || "").trim(), pressed: b.getAttribute("aria-pressed") })),
  );
  assert.equal(pressedState.find(x => x.text.includes("大文件"))?.pressed, "true", "大文件 ≥100MB must be aria-pressed=true");
  assert.equal(pressedState.find(x => x.text.includes("今日任务"))?.pressed, "true", "今日任务 must be aria-pressed=true");

  await assertNoHorizontalOverflow(page, [".sheet.taskFilterSheet", ".chipWrap"], "smart-filter-390-light");
  if (showcaseDir) {
    await page.screenshot({ path: join(showcaseDir, "r4-mobile-smart-filter-light.png") });
  }

  // Test remaining smart presets: 异常待处理 & 活跃传输中
  await clickButtonIn(page, '.taskFilterSheet [aria-label="智能快筛"]', /^异常待处理/, "Toggle 异常待处理");
  const attentionPressed = await page.evaluate(() => {
    const btn = Array.from(document.querySelectorAll('.taskFilterSheet [aria-label="智能快筛"] button'))
      .find(b => (b.textContent || "").includes("异常待处理"));
    return btn?.getAttribute("aria-pressed");
  });
  assert.equal(attentionPressed, "true", "异常待处理 must activate");

  await clickButtonIn(page, '.taskFilterSheet [aria-label="智能快筛"]', /^活跃传输中/, "Toggle 活跃传输中");
  const activePressed = await page.evaluate(() => {
    const btn = Array.from(document.querySelectorAll('.taskFilterSheet [aria-label="智能快筛"] button'))
      .find(b => (b.textContent || "").includes("活跃传输中"));
    return btn?.getAttribute("aria-pressed");
  });
  assert.equal(activePressed, "true", "活跃传输中 must activate");

  // Switch to Advanced tab and test 1-tap size preset chips (10–100 MB, ≥ 1 GB)
  await clickButtonIn(page, ".taskFilterSheet", /^高级条件/, "Switch FilterSheet to Advanced tab");
  await page.waitForSelector('.taskFilterSheet [role="group"][aria-label="体积快捷区间"]', { timeout: 4000 });

  await clickButtonIn(page, '.taskFilterSheet [aria-label="体积快捷区间"]', "10–100 MB", "Select 10–100 MB size preset");
  const range10to100 = await page.evaluate(() => {
    const inputs = Array.from(document.querySelectorAll('.taskFilterSheet input[type="number"]'));
    return inputs.map(i => i.value);
  });
  assert.deepEqual(range10to100, ["10", "100"], "10–100 MB preset must set sizeMin=10 MB and sizeMax=100 MB");

  await clickButtonIn(page, '.taskFilterSheet [aria-label="体积快捷区间"]', "≥ 1 GB", "Select ≥ 1 GB size preset");
  const rangeGe1g = await page.evaluate(() => {
    const inputs = Array.from(document.querySelectorAll('.taskFilterSheet input[type="number"]'));
    return inputs.map(i => i.value);
  });
  assert.deepEqual(rangeGe1g, ["1024", ""], "≥ 1 GB preset must set sizeMin=1024 MB and sizeMax empty");

  // Reset all and close
  await clickButtonIn(page, ".taskFilterSheet", "重置全部", "Reset all filters");
  await clickButtonIn(page, ".taskFilterSheet", "完成", "Close FilterSheet");
  await page.waitForSelector(".sheet.taskFilterSheet", { hidden: true, timeout: 4000 });
}

async function checkScheduleAndStatsUpgrades(page, showcaseDir) {
  await page.setViewport(SHOWCASE_VIEWPORT);
  await setTheme(page, "dark");
  await dismissToast(page);

  await clickButtonIn(page, ".bottomNav", "下载设置", "Navigate to Settings tab");
  await page.waitForSelector(".settingsPage", { timeout: 5000 });
  await clickButtonIn(page, ".settingsPage", /计划任务与下载统计/, "Open ScheduleAndStatsPage");
  await page.waitForSelector(".subPage.schedPage", { timeout: 5000 });

  // Verify Schedule tab with >= 2 scheduled tasks shows 全部立即开始
  await page.waitForSelector(".schedStartAllBtn", { timeout: 5000 });
  const startAllLabel = await page.$eval(".schedStartAllBtn", el => (el.textContent || "").trim());
  assert.ok(startAllLabel.includes("全部立即开始"), `Expected 全部立即开始 button (got: ${startAllLabel})`);

  await page.evaluate(() => { window.scheduledStartCalls = []; });
  await page.click(".schedStartAllBtn");
  await page.waitForFunction(
    () => (window.scheduledStartCalls || []).length >= 2,
    { timeout: 5000 },
  );
  const startedIds = await page.evaluate(() => window.scheduledStartCalls.map(c => c.id).sort());
  assert.deepEqual(startedIds, ["r4-sched-1", "r4-sched-2"], "全部立即开始 must call task_start_scheduled_now for both tasks");

  // Switch to Stats tab -> verify 2x2 KPI strip incl. 平均文件体积 and Copy Stats Summary
  await clickButtonIn(page, ".schedSegBar", /下载统计趋势/, "Switch to Stats tab");
  await page.waitForSelector(".schedKpiStrip .statCard", { timeout: 5000 });

  const kpiCards = await page.$$eval(".schedKpiStrip .statCard", cards =>
    cards.map(c => ({
      label: (c.querySelector("small")?.textContent || "").trim(),
      value: (c.querySelector("strong")?.textContent || "").trim(),
    })),
  );
  assert.equal(kpiCards.length, 4, `KPI strip must show 4 cards in 2x2 grid (got: ${kpiCards.length})`);
  const avgCard = kpiCards.find(c => c.label === "平均文件体积");
  assert.ok(avgCard && avgCard.value && avgCard.value !== "0 B", `Expected non-zero 平均文件体积 KPI (got: ${JSON.stringify(avgCard)})`);

  const copiedBefore = await page.evaluate(() => (window.copiedTexts || []).length);
  await clickButtonIn(page, ".schedPage", /复制统计摘要/, "Click 复制统计摘要");
  await page.waitForFunction(
    prevLen => (window.copiedTexts || []).length > prevLen,
    { timeout: 4000 },
    copiedBefore,
  );
  const statsCopy = await page.evaluate(() => window.copiedTexts.at(-1));
  assert.ok(statsCopy?.text?.includes("猫步下载器 · 本地下载统计"), `Missing summary header (got: ${statsCopy?.text})`);
  assert.ok(statsCopy?.text?.includes("平均文件体积："), `Missing avg size line (got: ${statsCopy?.text})`);
  assert.ok(statsCopy?.text?.includes("累计已完成：3 项"), `Expected 3 completed tasks in summary (got: ${statsCopy?.text})`);
  assert.ok(statsCopy?.text?.includes("主要文件类型："), `Missing top types line (got: ${statsCopy?.text})`);

  await assertNoHorizontalOverflow(
    page,
    [".subPage.schedPage", ".schedKpiStrip", ".schedTypeGrid"],
    "stats-summary-390-dark",
  );
  if (showcaseDir) {
    await dismissToast(page);
    await page.screenshot({ path: join(showcaseDir, "r4-mobile-stats-summary-dark.png") });
  }

  await clickButtonIn(page, ".subBar", "返回设置", "Return from ScheduleAndStatsPage to Settings");
  await page.waitForSelector(".settingsPage", { timeout: 5000 });
}

async function checkResponsiveMatrix(page) {
  for (const vp of VIEWPORTS) {
    await page.setViewport({ width: vp.width, height: vp.height, deviceScaleFactor: vp.deviceScaleFactor });
    for (const theme of ["light", "dark"]) {
      const tag = `${vp.tag}-${theme}`;
      await setTheme(page, theme);
      await seedRound4Fixtures(page);
      await ensureTasksAllTab(page);
      await dismissToast(page);

      // 1. FilterSheet smart presets + size presets
      await clickButtonIn(page, ".topBar", "排序与筛选", `Open FilterSheet (${tag})`);
      await page.waitForSelector('.sheet.taskFilterSheet[data-state="open"]', { timeout: 5000 });
      await assertNoHorizontalOverflow(page, [".sheet.taskFilterSheet", ".chipWrap"], `matrix-filter-basic-${tag}`);
      await clickButtonIn(page, ".taskFilterSheet", /^高级条件/, `Advanced tab (${tag})`);
      await assertNoHorizontalOverflow(page, [".sheet.taskFilterSheet", ".chipWrap"], `matrix-filter-adv-${tag}`);
      await closeSheetIfOpen(page);

      // 2. LanDropSheet recent chip
      await page.evaluate((k, addr, key) => {
        const now = Date.now();
        sessionStorage.setItem(k, JSON.stringify({ addr, key, savedAt: now, expiresAt: now + 300_000 }));
      }, LAN_SESSION_KEY, VALID_LAN_ADDR, VALID_LAN_KEY);
      await openLanDropSheet(page);
      await page.waitForSelector(".lanRecentChip", { timeout: 5000 });
      await assertNoHorizontalOverflow(page, [".sheet.lanDropDialog", ".lanRecentChip"], `matrix-landrop-${tag}`);
      await closeSheetIfOpen(page);

      // 3. TaskDetail safe Copy-as-cURL
      await openTaskDetailByName(page, "发行版归档-v4.tar.gz");
      await clickButtonIn(page, ".taskDetailSheet", "信息与操作", `Info tab (${tag})`);
      await page.evaluate(() => {
        const details = Array.from(document.querySelectorAll(".taskDetailSheet details.taskNetworkSection"))
          .find(el => (el.querySelector("summary")?.textContent || "").includes("下载预检"));
        if (details) details.open = true;
      });
      await assertNoHorizontalOverflow(page, [".taskDetailSheet", ".taskNetworkSection"], `matrix-curl-${tag}`);
      await closeSheetIfOpen(page);

      // 4. ScheduleAndStatsPage (Schedule batch start + Stats 2x2 KPI)
      await clickButtonIn(page, ".bottomNav", "下载设置", `Settings (${tag})`);
      await page.waitForSelector(".settingsPage", { timeout: 5000 });
      await clickButtonIn(page, ".settingsPage", /计划任务与下载统计/, `ScheduleAndStats (${tag})`);
      await page.waitForSelector(".schedStartAllBtn", { timeout: 5000 });
      await assertNoHorizontalOverflow(page, [".subPage.schedPage", ".schedSecHead"], `matrix-sched-${tag}`);
      await clickButtonIn(page, ".schedSegBar", /下载统计趋势/, `Stats tab (${tag})`);
      await page.waitForSelector(".schedKpiStrip", { timeout: 5000 });
      await assertNoHorizontalOverflow(page, [".subPage.schedPage", ".schedKpiStrip", ".schedTypeGrid"], `matrix-stats-${tag}`);
      await clickButtonIn(page, ".subBar", "返回设置", `Back to Settings (${tag})`);
      await page.waitForSelector(".settingsPage", { timeout: 5000 });

      // 5. MobileImageViewer (checker + zoom pill)
      await clickButtonIn(page, ".bottomNav", "媒体库", `Media tab (${tag})`);
      await page.waitForSelector(".mlRoot", { timeout: 5000 });
      await clickButtonIn(page, ".mlRoot", /打开图片 海岸矢量海报-透明底\.png/, `Open viewer (${tag})`);
      await page.waitForSelector(".mvOverlay .mvCanvasImg.hasDimensions", { timeout: 6000 });
      await page.keyboard.press("b");
      await clickButtonIn(page, ".mvToolbar", "放大", `Zoom in (${tag})`);
      await page.waitForSelector(".mvZoomPill", { timeout: 4000 });
      await assertNoHorizontalOverflow(page, [".mvOverlay", ".mvBottom", ".mvZoomPill"], `matrix-viewer-${tag}`);
      await clickButtonIn(page, ".mvTopBar", "返回", `Close viewer (${tag})`);
      await page.waitForSelector(".mvOverlay", { hidden: true, timeout: 5000 });
    }
  }
}

export async function checkMobileRound4Showcase(page, baseUrl, options = {}) {
  const showcaseDir = process.env.MAOBU_R4_SHOWCASE_DIR || options.showcaseDir || process.env.MAOBU_SHOWCASE_DIR || options.out || "";
  if (showcaseDir) {
    await mkdir(showcaseDir, { recursive: true });
  }

  const originalViewport = page.viewport() || SHOWCASE_VIEWPORT;
  const consoleErrors = [];
  const pageErrors = [];
  const onConsole = msg => {
    if (msg.type() === "error") consoleErrors.push(msg.text());
  };
  const onPageError = err => {
    pageErrors.push(err.message || String(err));
  };
  page.on("console", onConsole);
  page.on("pageerror", onPageError);

  await page.evaluate(() => {
    window.__r4CspViolations = [];
    window.__r4CspHandler = e => {
      window.__r4CspViolations.push(`${e.violatedDirective}:${e.blockedURI || ""}`);
    };
    document.addEventListener("securitypolicyviolation", window.__r4CspHandler);
  });

  try {
    if (baseUrl && !page.url().startsWith(baseUrl)) {
      await page.goto(baseUrl);
    }
    await closeSheetIfOpen(page);
    await dismissToast(page);
    await seedRound4Fixtures(page);
    await ensureTasksAllTab(page);

    // 1. MobileImageViewer 3-Mode Backdrop + FlipV + Zoom Reset Pill (Light showcase)
    await checkImageViewerParity(page, showcaseDir);

    // 2. LanDropSheet 5-Min Ephemeral Session Reuse (Dark showcase)
    await checkLanDropRecentSession(page, showcaseDir);

    // 3. TaskNetworkSections Safe Copy-as-cURL
    await checkSafeCopyAsCurl(page);

    // 4. FilterSheet 1-Tap Smart Presets & Size Preset Chips (Light showcase)
    await checkFilterSmartAndSizePresets(page, showcaseDir);

    // 5. ScheduleAndStatsPage Batch Start-All + Avg Size KPI + Copy Stats Summary (Dark showcase)
    await checkScheduleAndStatsUpgrades(page, showcaseDir);

    // 6. Full 320 / 360 / 390 x Light / Dark zero-overflow responsive matrix
    await checkResponsiveMatrix(page);

    const cspViolations = await page.evaluate(() => window.__r4CspViolations || []);
    assert.deepEqual(consoleErrors, [], `Console errors during Round 4 checks: ${consoleErrors.join("; ")}`);
    assert.deepEqual(pageErrors, [], `Page errors during Round 4 checks: ${pageErrors.join("; ")}`);
    assert.deepEqual(cspViolations, [], `CSP violations during Round 4 checks: ${cspViolations.join("; ")}`);
  } finally {
    page.off("console", onConsole);
    page.off("pageerror", onPageError);
    await page.evaluate(storageKey => {
      sessionStorage.removeItem(storageKey);
      window.scheduledBatchFixtures = null;
      window.linkParityFixture = null;
      if (window.__r4CspHandler) {
        document.removeEventListener("securitypolicyviolation", window.__r4CspHandler);
        delete window.__r4CspHandler;
      }
      delete window.__r4CspViolations;
    }, LAN_SESSION_KEY).catch(() => {});
    await closeSheetIfOpen(page).catch(() => {});
    await setTheme(page, "light").catch(() => {});
    await page.setViewport(originalViewport).catch(() => {});
    await ensureTasksAllTab(page).catch(() => {});
  }
}
