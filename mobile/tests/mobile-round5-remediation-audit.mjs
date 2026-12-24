import assert from "node:assert/strict";
import { mkdir } from "node:fs/promises";
import { join } from "node:path";

const VIEWPORTS = [
  { width: 320, height: 568, deviceScaleFactor: 1.25, tag: "320" },
  { width: 360, height: 800, deviceScaleFactor: 2, tag: "360" },
  { width: 390, height: 844, deviceScaleFactor: 2, tag: "390" },
];

const SHOWCASE_VIEWPORT = { width: 390, height: 844, deviceScaleFactor: 2 };
const VALID_LAN_ADDR = "192.168.1.8:45123";
const VALID_LAN_KEY = "MaobuLanDropKey_0123456789abcdefghijkLMNOPQ";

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

async function setControlledInput(page, selector, nextValue) {
  await page.waitForSelector(selector, { timeout: 5000 });
  await page.$eval(selector, (el, value) => {
    const proto = el instanceof HTMLTextAreaElement
      ? HTMLTextAreaElement.prototype
      : HTMLInputElement.prototype;
    const setter = Object.getOwnPropertyDescriptor(proto, "value")?.set;
    if (setter) setter.call(el, value);
    else el.value = value;
    el.dispatchEvent(new Event("input", { bubbles: true }));
    el.dispatchEvent(new Event("change", { bubbles: true }));
  }, nextValue);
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

async function assertZeroCssDataUrls(page) {
  const hits = await page.evaluate(() => {
    const found = [];
    const dataUrlRe = /url\(\s*['"]?data:/i;
    for (const sheet of Array.from(document.styleSheets)) {
      let rules;
      try {
        rules = sheet.cssRules;
      } catch {
        continue;
      }
      for (const rule of Array.from(rules || [])) {
        const text = rule.cssText || "";
        if (dataUrlRe.test(text)) {
          found.push(text.slice(0, 140));
        }
      }
    }
    return found;
  });
  assert.deepEqual(hits, [], `CSS data: URLs violate strict mobile CSP: ${hits.join(" | ")}`);
}

async function seedRound5Fixtures(page) {
  await page.evaluate(() => {
    const now = Date.now();
    const tasks = [
      {
        id: "r5-downloading",
        file_name: "Maobu-Engine-v0.10.31-arm64.apk",
        status: "downloading",
        task_kind: "http",
        url: "https://releases.maobu.test/maobu-arm64.apk",
        source: "mobile",
        created_at: now - 30_000,
        downloaded_bytes: 18 * 1024 * 1024,
        total_bytes: 36 * 1024 * 1024,
        speed: 6_250_000,
        eta_seconds: 3,
        connection_count: 8,
        active_connections: 8,
        accepts_ranges: true,
      },
      {
        id: "done-vid",
        file_name: "航拍城市夜景-4K.mp4",
        status: "completed",
        task_kind: "http",
        url: "https://cinema.maobu.test/night-sky-4k.mp4",
        source: "mobile",
        created_at: now - 120_000,
        completed_at: now - 60_000,
        downloaded_bytes: 52_428_800,
        total_bytes: 52_428_800,
        speed: 0,
        connection_count: 8,
        content_type: "video/mp4",
        accepts_ranges: true,
      },
      {
        id: "done-img",
        file_name: "海岸日落-HDR.png",
        status: "completed",
        task_kind: "http",
        url: "https://gallery.example.net/sunset-hdr.png",
        source: "mobile",
        created_at: now - 240_000,
        completed_at: now - 180_000,
        downloaded_bytes: 4_194_304,
        total_bytes: 4_194_304,
        speed: 0,
        connection_count: 2,
      },
      {
        id: "r5-audio",
        file_name: "极简播客-EP42.flac",
        status: "completed",
        task_kind: "http",
        url: "https://podcast.example.org/ep42-lossless.flac",
        source: "mobile",
        created_at: now - 360_000,
        completed_at: now - 300_000,
        downloaded_bytes: 18_874_368,
        total_bytes: 18_874_368,
        speed: 0,
        connection_count: 4,
      },
    ];
    window.maobuEvents([{ name: "snapshot", payload: tasks }]);
  });
  await page.waitForSelector(".taskRow", { timeout: 5000 });
}

async function ensureTasksAllTab(page) {
  await clickButtonIn(page, ".bottomNav", "任务列表", "Tasks bottom nav tab");
  await page.waitForSelector(".mainTabPanel", { timeout: 5000 });
  await clickButtonIn(page, ".mainTabPanel", /^全部/, "Tasks All status tab");
  await page.waitForSelector(".taskRow", { timeout: 5000 });
}

async function waitForUiSettled(page, delayMs = 280) {
  await new Promise(resolve => setTimeout(resolve, delayMs));
  await page.evaluate(async () => {
    const running = document.getAnimations().filter(anim => {
      const effect = anim.effect;
      const iterations = effect && "getTiming" in effect ? effect.getTiming().iterations : 1;
      return anim.playState === "running" && iterations !== Infinity;
    });
    await Promise.all(running.map(anim => anim.finished.catch(() => {})));
  });
}

async function checkFabClearance(page, label) {
  await waitForUiSettled(page, 260);
  const metrics = await page.evaluate(() => {
    const fab = document.querySelector(".fab");
    const nav = document.querySelector(".bottomNav");
    if (!fab || !nav) return null;
    const fabRect = fab.getBoundingClientRect();
    const navRect = nav.getBoundingClientRect();
    return {
      fabBottom: fabRect.bottom,
      navTop: navRect.top,
      gap: navRect.top - fabRect.bottom,
      fabWidth: fabRect.width,
      fabHeight: fabRect.height,
    };
  });
  assert.ok(metrics, `FAB and bottomNav must exist (${label})`);
  assert.ok(
    metrics.gap >= 14 && metrics.gap <= 28,
    `FAB resting clearance above .bottomNav must be 14..28px (${label}, got ${metrics.gap.toFixed(2)}px)`,
  );
  return metrics;
}

async function checkCompactMediaHeader(page, label) {
  const headerInfo = await page.evaluate(() => {
    const topIcons = document.querySelector(".topBar .iconGroup");
    const searchBtn = topIcons?.querySelector("[data-media-search-toggle]") || null;
    const importVideoBtn = topIcons?.querySelector("[data-media-import-video]") || null;
    const importImageBtn = topIcons?.querySelector("[data-media-import-image]") || null;
    const layoutBtn = topIcons?.querySelector("[data-media-layout-toggle]") || null;
    const toolbar = document.querySelector(".mlToolbarRow");
    const searchBar = document.querySelector(".mlSearchBar");
    return {
      hasTopIcons: Boolean(topIcons),
      searchToggleInTopBar: Boolean(searchBtn),
      importVideoInTopBar: Boolean(importVideoBtn),
      importImageInTopBar: Boolean(importImageBtn),
      layoutToggleInTopBar: Boolean(layoutBtn),
      allButtonsVisible: [searchBtn, importVideoBtn, importImageBtn, layoutBtn].every(btn => {
        if (!btn) return false;
        const r = btn.getBoundingClientRect();
        return r.width > 0 && r.height > 0;
      }),
      searchBarOpen: Boolean(searchBar),
      toolbarHeight: toolbar ? toolbar.getBoundingClientRect().height : -1,
    };
  });

  assert.equal(headerInfo.hasTopIcons, true, `.topBar .iconGroup must exist (${label})`);
  assert.equal(headerInfo.searchToggleInTopBar, true, `[data-media-search-toggle] must live in .topBar .iconGroup (${label})`);
  assert.equal(headerInfo.importVideoInTopBar, true, `[data-media-import-video] must live in .topBar .iconGroup (${label})`);
  assert.equal(headerInfo.importImageInTopBar, true, `[data-media-import-image] must live in .topBar .iconGroup (${label})`);
  assert.equal(headerInfo.layoutToggleInTopBar, true, `[data-media-layout-toggle] must live in .topBar .iconGroup (${label})`);
  assert.equal(headerInfo.allButtonsVisible, true, `All 4 media topBar buttons must be visible (${label})`);
  assert.equal(headerInfo.searchBarOpen, false, `.mlSearchBar must be collapsed by default (${label})`);
  assert.ok(
    headerInfo.toolbarHeight > 0 && headerInfo.toolbarHeight <= 58,
    `Compact .mlToolbarRow height must be <= 58px (${label}, got ${headerInfo.toolbarHeight.toFixed(2)}px)`,
  );
  return headerInfo;
}

async function checkMediaSearchAndSortCycle(page, showcaseDir) {
  await page.setViewport(SHOWCASE_VIEWPORT);
  await setTheme(page, "light");
  await dismissToast(page);

  await clickButtonIn(page, ".bottomNav", "媒体库", "Switch to Media Library tab");
  await page.waitForSelector(".mlToolbarRow", { timeout: 5000 });
  const headerInfo = await checkCompactMediaHeader(page, "390-light");
  await assertNoHorizontalOverflow(page, [".topBar", ".mlRoot", ".mlToolbarRow"], "media-compact-390-light");

  if (showcaseDir) {
    await waitForUiSettled(page, 280);
    await page.screenshot({ path: join(showcaseDir, "r5-mobile-media-compact-light.png") });
  }

  // Expand collapsible search bar via topBar search toggle
  await page.click(".topBar [data-media-search-toggle]");
  await page.waitForSelector(".mlSearchBar .mediaSearch input", { timeout: 4000 });
  await setControlledInput(page, ".mlSearchBar .mediaSearch input", "cinema.maobu.test");
  await page.waitForFunction(() => {
    const titles = Array.from(document.querySelectorAll(".mlCardTitle, .mlListText strong")).map(e => e.textContent?.trim());
    return titles.length === 1 && titles[0] === "航拍城市夜景-4K.mp4";
  }, { timeout: 5000 });

  // Clear query then collapse back to 1 compact row
  await clickButtonIn(page, ".mlSearchBar", "清空媒体搜索", "Clear media search query");
  await page.waitForFunction(
    () => document.querySelectorAll(".mlCardTitle, .mlListText strong").length >= 3,
    { timeout: 5000 },
  );
  await clickButtonIn(page, ".mlSearchBar", "清空媒体搜索", "Collapse media search bar");
  await page.waitForSelector(".mlSearchBar", { hidden: true, timeout: 4000 });
  await checkCompactMediaHeader(page, "390-light-after-collapse");

  // Verify [data-ml-sort] cycles newest -> name -> size -> newest
  const sortOrder = [];
  const readSort = () => page.$eval("[data-ml-sort]", el => el.getAttribute("data-ml-sort"));
  sortOrder.push(await readSort());
  await page.click("[data-ml-sort]");
  await page.waitForFunction(() => document.querySelector("[data-ml-sort]")?.getAttribute("data-ml-sort") === "name", { timeout: 3000 });
  sortOrder.push(await readSort());
  await page.click("[data-ml-sort]");
  await page.waitForFunction(() => document.querySelector("[data-ml-sort]")?.getAttribute("data-ml-sort") === "size", { timeout: 3000 });
  sortOrder.push(await readSort());
  await page.click("[data-ml-sort]");
  await page.waitForFunction(() => document.querySelector("[data-ml-sort]")?.getAttribute("data-ml-sort") === "newest", { timeout: 3000 });
  sortOrder.push(await readSort());
  assert.deepEqual(sortOrder, ["newest", "name", "size", "newest"], `Sort toggle must cycle newest->name->size->newest (got ${sortOrder.join("->")})`);
  return headerInfo;
}

async function checkSettingsCategorySlider(page, showcaseDir) {
  await page.setViewport(SHOWCASE_VIEWPORT);
  await setTheme(page, "light");
  await dismissToast(page);

  await clickButtonIn(page, ".bottomNav", "下载设置", "Switch to Settings tab");
  await page.waitForSelector(".settingsCatStrip .settingsCatSlider", { timeout: 5000 });

  const initialSlider = await page.evaluate(() => {
    const slider = document.querySelector(".settingsCatStrip .settingsCatSlider");
    const pills = Array.from(document.querySelectorAll(".settingsCatStrip .settingsCatPill"));
    return {
      pillCount: pills.length,
      pillLabels: pills.map(p => (p.textContent || "").trim()),
      sliderWidth: slider ? slider.getBoundingClientRect().width : 0,
      transform: slider ? slider.style.transform : "",
    };
  });
  assert.equal(initialSlider.pillCount, 6, `Settings must render 6 category pills (got ${initialSlider.pillCount})`);
  assert.ok(initialSlider.sliderWidth > 20, `Initial .settingsCatSlider width must be > 20px (got ${initialSlider.sliderWidth})`);

  const measuredX = [];
  for (let i = 0; i < initialSlider.pillCount; i++) {
    await page.evaluate(idx => {
      const pills = document.querySelectorAll(".settingsCatStrip .settingsCatPill");
      pills[idx]?.click();
    }, i);
    await page.waitForFunction(idx => {
      const pills = document.querySelectorAll(".settingsCatStrip .settingsCatPill");
      const active = pills[idx];
      const slider = document.querySelector(".settingsCatStrip .settingsCatSlider");
      if (!active || !slider || !active.classList.contains("active")) return false;
      const m = slider.style.transform.match(/translate3d\(\s*([-\d.]+)px/);
      if (!m) return false;
      const x = parseFloat(m[1]);
      return Math.abs(x - active.offsetLeft) <= 2;
    }, { timeout: 4000 }, i);

    const stepState = await page.evaluate(idx => {
      const pill = document.querySelectorAll(".settingsCatStrip .settingsCatPill")[idx];
      const slider = document.querySelector(".settingsCatStrip .settingsCatSlider");
      const m = (slider?.style.transform || "").match(/translate3d\(\s*([-\d.]+)px/);
      return {
        label: (pill?.textContent || "").trim(),
        pressed: pill?.getAttribute("aria-pressed"),
        offsetLeft: pill?.offsetLeft ?? -1,
        offsetWidth: pill?.offsetWidth ?? -1,
        sliderX: m ? parseFloat(m[1]) : NaN,
        sliderStyleWidth: parseFloat(slider?.style.width || "0"),
        transform: slider?.style.transform || "",
      };
    }, i);
    assert.equal(stepState.pressed, "true", `Pill ${stepState.label} must have aria-pressed="true"`);
    assert.ok(
      Number.isFinite(stepState.sliderX) && Math.abs(stepState.sliderX - stepState.offsetLeft) <= 2,
      `Slider X must match pill ${stepState.label} offsetLeft (${stepState.sliderX} vs ${stepState.offsetLeft})`,
    );
    assert.ok(
      Math.abs(stepState.sliderStyleWidth - stepState.offsetWidth) <= 2,
      `Slider width must match pill ${stepState.label} offsetWidth (${stepState.sliderStyleWidth} vs ${stepState.offsetWidth})`,
    );
    measuredX.push(stepState.sliderX);

    if (showcaseDir && i === 2) {
      await waitForUiSettled(page, 300);
      await assertNoHorizontalOverflow(page, [".settingsPage", ".settingsWorkbench"], "settings-slider-390-light");
      await page.screenshot({ path: join(showcaseDir, "r5-mobile-settings-slider-light.png") });
    }
  }

  for (let i = 1; i < measuredX.length; i++) {
    assert.ok(
      measuredX[i] > measuredX[i - 1],
      `Slider X must advance monotonically across all 6 pills (positions: ${measuredX.join(", ")})`,
    );
  }

  // Restore to 全部 so Settings subpage navigation finds 站点登录态管理 immediately
  await page.evaluate(() => {
    document.querySelectorAll(".settingsCatStrip .settingsCatPill")[0]?.click();
  });
  await page.waitForFunction(
    () => document.querySelectorAll(".settingsCatStrip .settingsCatPill")[0]?.classList.contains("active"),
    { timeout: 3000 },
  );
  return { pillCount: initialSlider.pillCount, pillLabels: initialSlider.pillLabels, measuredX };
}

async function checkLanSyncAndMediaSessions(page, showcaseDir) {
  await page.setViewport(SHOWCASE_VIEWPORT);
  await setTheme(page, "dark");
  await dismissToast(page);

  // Navigate to MediaSessionsPage from Settings
  await clickButtonIn(page, ".bottomNav", "下载设置", "Switch to Settings tab for MediaSessions");
  await page.waitForSelector(".settingsPage", { timeout: 5000 });
  await clickButtonIn(page, ".settingsPage", /站点登录态管理/, "Open MediaSessionsPage");
  await page.waitForSelector(".sessPage", { timeout: 5000 });
  await page.waitForSelector("[data-sessions-pc-sync]", { timeout: 5000 });

  const syncBtnText = await page.$eval("[data-sessions-pc-sync]", el => (el.textContent || "").trim());
  assert.ok(syncBtnText.includes("从电脑同步"), `Expected 从电脑同步 button (got: ${syncBtnText})`);
  await assertNoHorizontalOverflow(page, [".sessPage", ".sessPcSyncCard"], "media-sessions-390-dark");

  // Click 从电脑同步 -> opens LanDropSheet
  await page.click("[data-sessions-pc-sync]");
  await page.waitForSelector('.lanDropDialog[data-state="open"]', { timeout: 5000 });
  await waitForUiSettled(page, 240);
  // Assert mobile .sheet frosted glass has genuine blur and .veil does NOT form a Backdrop Root trap
  const sheetBlurInfo = await page.evaluate(() => {
    const sheet = document.querySelector(".lanDropDialog");
    const veil = sheet?.closest(".veil");
    const sheetCs = sheet ? getComputedStyle(sheet) : null;
    const veilCs = veil ? getComputedStyle(veil) : null;
    return {
      sheetBlur: sheetCs?.backdropFilter || sheetCs?.webkitBackdropFilter || "",
      veilBlur: veilCs?.backdropFilter || veilCs?.webkitBackdropFilter || "none",
      veilIsolation: veilCs?.isolation || "auto",
    };
  });
  assert.ok(sheetBlurInfo.sheetBlur.includes("blur("), `Mobile .sheet must have frosted backdrop-filter (got '${sheetBlurInfo.sheetBlur}')`);
  assert.equal(sheetBlurInfo.veilBlur, "none", `Mobile .veil must NOT set backdrop-filter (would trap .sheet Backdrop Root, got '${sheetBlurInfo.veilBlur}')`);
  assert.notEqual(sheetBlurInfo.veilIsolation, "isolate", "Mobile .veil must NOT set isolation: isolate");

  // Mock lan_drop_pull returning empty links + 3 synced site sessions
  await page.evaluate(() => {
    window.mockLanDropPullResult = {
      device: "桌面工作站",
      links: [],
      expires_at: Date.now() + 300_000,
      synced_sessions: {
        count: 3,
        site_ids: ["bilibili", "douyin", "quark"],
        site_names: ["B站", "抖音", "夸克网盘"],
      },
    };
  });

  // Fill valid private LAN address & 43-char key
  await setControlledInput(page, ".lanDropDialog .lanFields label:nth-of-type(1) input", VALID_LAN_ADDR);
  await setControlledInput(page, ".lanDropDialog .lanFields label:nth-of-type(2) input", VALID_LAN_KEY);
  await page.waitForSelector(".lanDropDialog .lanConnectedBanner", { timeout: 4000 });

  await page.click(".lanDropDialog .lanTabPanel button.primary");
  await page.waitForSelector('.lanDropDialog .lanSyncSuccessBanner[data-lan-sessions-synced="3"]', { timeout: 5000 });
  await page.waitForSelector(".toast", { timeout: 5000 });

  const syncState = await page.evaluate(() => {
    const dialog = document.querySelector(".lanDropDialog");
    const banner = dialog?.querySelector(".lanSyncSuccessBanner");
    const errorEl = dialog?.querySelector(".error");
    const noticeEl = dialog?.querySelector(".notice");
    const toastEl = document.querySelector(".toast");
    banner?.scrollIntoView({ block: "center" });
    return {
      syncedAttr: banner?.getAttribute("data-lan-sessions-synced") || "",
      bannerText: (banner?.textContent || "").trim(),
      errorText: (errorEl?.textContent || "").trim(),
      noticeText: (noticeEl?.textContent || "").trim(),
      toastText: (toastEl?.textContent || "").trim(),
    };
  });

  assert.equal(syncState.errorText, "", `Empty-links pull with synced_sessions must NOT show error (got: ${syncState.errorText})`);
  assert.equal(syncState.syncedAttr, "3", `data-lan-sessions-synced must equal "3" (got: ${syncState.syncedAttr})`);
  assert.ok(syncState.bannerText.includes("3"), `Sync banner must show count 3 (got: ${syncState.bannerText})`);
  assert.ok(
    syncState.bannerText.includes("B站") && syncState.bannerText.includes("抖音") && syncState.bannerText.includes("夸克网盘"),
    `Sync banner must list synced site names (got: ${syncState.bannerText})`,
  );
  assert.ok(syncState.noticeText.includes("3"), `Notice must confirm synced sessions without error (got: ${syncState.noticeText})`);
  assert.ok(
    syncState.toastText.includes("3") && syncState.toastText.includes("同步"),
    `Toast must announce synced site sessions (got: ${syncState.toastText})`,
  );

  await assertNoHorizontalOverflow(page, [".lanDropDialog", ".lanSyncSuccessBanner"], "lansync-390-dark");
  if (showcaseDir) {
    await waitForUiSettled(page, 320);
    await page.screenshot({ path: join(showcaseDir, "r5-mobile-lansync-sessions-dark.png") });
  }

  await closeSheetIfOpen(page);
  await clickButtonIn(page, ".sessPage .subBar", /返回/, "Return from MediaSessionsPage");
  await page.waitForSelector(".settingsPage", { timeout: 5000 });
  await dismissToast(page);
  return syncState;
}

async function checkAbLoopRemoved(page) {
  await page.setViewport(SHOWCASE_VIEWPORT);
  await setTheme(page, "dark");
  await dismissToast(page);

  await clickButtonIn(page, ".bottomNav", "媒体库", "Switch to Media Library for player check");
  await page.waitForSelector(".mlRoot", { timeout: 5000 });
  await page.evaluate(() => { window.mockNativePlayer = true; });
  await clickButtonIn(page, ".mlRoot", /打开视频 航拍城市夜景-4K\.mp4/, "Open video in MobilePlayerView");
  await page.waitForSelector(".mpOverlay.native-player-active", { timeout: 5000 });
  await page.evaluate(() => {
    window.maobuEvents([{
      name: "native-player-state",
      payload: { currentMs: 15_000, durationMs: 185_000, playing: true, buffering: false },
    }]);
  });

  const counts = await page.evaluate(() => ({
    mpAbPill: document.querySelectorAll(".mpAbPill").length,
    mpAbBadge: document.querySelectorAll(".mpAbBadge").length,
    mpLoopRange: document.querySelectorAll(".mpLoopRange").length,
    mpLoopMarker: document.querySelectorAll(".mpLoopMarker").length,
  }));
  assert.deepEqual(
    counts,
    { mpAbPill: 0, mpAbBadge: 0, mpLoopRange: 0, mpLoopMarker: 0 },
    `A-B repeat loop elements must NOT exist in MobilePlayerView (got: ${JSON.stringify(counts)})`,
  );

  await clickButtonIn(page, ".mpTopBar", "返回", "Close MobilePlayerView");
  await page.waitForSelector(".mpOverlay", { hidden: true, timeout: 5000 });
  await page.evaluate(() => { window.mockNativePlayer = false; });
}

async function checkResponsiveAuditMatrix(page, showcaseDir) {
  const fabGaps = [];
  const mediaHeights = [];

  for (const vp of VIEWPORTS) {
    await page.setViewport({ width: vp.width, height: vp.height, deviceScaleFactor: vp.deviceScaleFactor });
    for (const theme of ["light", "dark"]) {
      const tag = `${vp.tag}-${theme}`;
      await setTheme(page, theme);
      await dismissToast(page);

      const measureTopBar = () => page.evaluate(() => {
        const bar = document.querySelector(".topBar");
        const img = bar?.querySelector(".topBrand > img");
        const h1 = bar?.querySelector(".topBrand h1");
        const speed = bar?.querySelector(".speedPill");
        if (!bar || !img || !h1) return null;
        const br = bar.getBoundingClientRect();
        const ir = img.getBoundingClientRect();
        const hr = h1.getBoundingClientRect();
        const sr = speed?.getBoundingClientRect();
        return {
          barHeight: br.height,
          imgTop: ir.top,
          h1CenterY: hr.top + hr.height / 2,
          speedCenterY: sr ? sr.top + sr.height / 2 : null,
        };
      });

      // 1. Tasks tab: FAB clearance + uniform topBar + zero overflow
      await ensureTasksAllTab(page);
      const tasksTop = await measureTopBar();
      assert.ok(tasksTop && Math.abs(tasksTop.barHeight - 48) <= 0.5, `Tasks .topBar height must be 48px (${tag}, got ${tasksTop?.barHeight})`);
      if (tasksTop.speedCenterY !== null) {
        assert.ok(Math.abs(tasksTop.speedCenterY - tasksTop.h1CenterY) <= 2, `Speed pill must stay inline with title (${tag}, diff=${Math.abs(tasksTop.speedCenterY - tasksTop.h1CenterY)})`);
      }
      const fab = await checkFabClearance(page, tag);
      fabGaps.push({ tag, gap: Number(fab.gap.toFixed(1)) });
      const dockInfo = await page.evaluate(() => {
        const app = document.querySelector(".app")?.getBoundingClientRect();
        const panel = document.querySelector(".mainTabPanel")?.getBoundingClientRect();
        const nav = document.querySelector(".bottomNav");
        const slider = nav?.querySelector(".navSlider");
        const activeBtn = nav?.querySelector(".navItem.active");
        if (!app || !panel || !nav || !slider || !activeBtn) return null;
        const nr = nav.getBoundingClientRect();
        const sr = slider.getBoundingClientRect();
        const ar = activeBtn.getBoundingClientRect();
        const cs = getComputedStyle(nav);
        return {
          leftInset: nr.left - app.left,
          rightInset: app.right - nr.right,
          panelBottomGap: Math.abs(app.bottom - panel.bottom),
          borderRadius: parseFloat(cs.borderTopLeftRadius) || 0,
          backdropFilter: cs.backdropFilter || cs.webkitBackdropFilter || "",
          sliderWidthDiff: Math.abs(sr.width - ar.width),
        };
      });
      assert.ok(dockInfo, `Floating dock metrics must exist (${tag})`);
      assert.ok(dockInfo.leftInset >= 10 && dockInfo.rightInset >= 10, `Floating dock must have >= 10px side insets (${tag}, got L=${dockInfo.leftInset}, R=${dockInfo.rightInset})`);
      assert.ok(dockInfo.panelBottomGap <= 1, `Task panel must extend behind floating dock without opaque bottom cut-off (${tag}, gap=${dockInfo.panelBottomGap})`);
      assert.ok(dockInfo.borderRadius >= 20, `Floating dock must be capsule-rounded (${tag}, got ${dockInfo.borderRadius}px)`);
      assert.ok(dockInfo.backdropFilter.includes("blur("), `Floating dock must have real backdrop blur (${tag}, got ${dockInfo.backdropFilter})`);
      assert.ok(dockInfo.sliderWidthDiff <= 1.5, `Dock slider must wrap full active tab width (${tag}, diff=${dockInfo.sliderWidthDiff})`);
      await assertNoHorizontalOverflow(page, [".topBar", ".mainTabPanel", ".taskRow", ".bottomNav"], `r5-tasks-${tag}`);
      if (showcaseDir && vp.tag === "390" && theme === "light") {
        await page.screenshot({ path: join(showcaseDir, "r5-mobile-fab-tasks-light.png") });
      }

      // 2. Media Library: compact header height <= 58px + 4 topBar controls + uniform topBar + zero overflow
      await clickButtonIn(page, ".bottomNav", "媒体库", `Media tab in ${tag}`);
      await page.waitForSelector(".mlToolbarRow", { timeout: 5000 });
      const mediaTop = await measureTopBar();
      assert.ok(mediaTop && Math.abs(mediaTop.barHeight - tasksTop.barHeight) <= 0.5, `Media .topBar height must match Tasks (${tag}, tasks=${tasksTop.barHeight}, media=${mediaTop?.barHeight})`);
      assert.ok(Math.abs(mediaTop.imgTop - tasksTop.imgTop) <= 0.5, `Media logo top must match Tasks (${tag}, tasks=${tasksTop.imgTop}, media=${mediaTop.imgTop})`);
      const media = await checkCompactMediaHeader(page, tag);
      mediaHeights.push({ tag, height: Number(media.toolbarHeight.toFixed(1)) });
      await assertNoHorizontalOverflow(page, [".topBar", ".mlRoot", ".mlToolbarRow"], `r5-media-${tag}`);

      // 3. Settings tab: slider present + uniform topBar + zero overflow
      await clickButtonIn(page, ".bottomNav", "下载设置", `Settings tab in ${tag}`);
      await page.waitForSelector(".settingsCatStrip .settingsCatSlider", { timeout: 5000 });
      const settingsTop = await measureTopBar();
      assert.ok(settingsTop && Math.abs(settingsTop.barHeight - tasksTop.barHeight) <= 0.5, `Settings .topBar height must match Tasks (${tag}, tasks=${tasksTop.barHeight}, settings=${settingsTop?.barHeight})`);
      assert.ok(Math.abs(settingsTop.imgTop - tasksTop.imgTop) <= 0.5, `Settings logo top must match Tasks (${tag}, tasks=${tasksTop.imgTop}, settings=${settingsTop.imgTop})`);
      const sliderW = await page.$eval(".settingsCatStrip .settingsCatSlider", el => el.getBoundingClientRect().width);
      assert.ok(sliderW > 20, `Settings slider width must be > 20px (${tag}, got ${sliderW})`);
      await assertNoHorizontalOverflow(page, [".topBar", ".settingsPage", ".settingsWorkbench"], `r5-settings-${tag}`);
    }
  }
  return { fabGaps, mediaHeights };
}

export async function checkMobileRound5RemediationAudit(page, baseUrl, options = {}) {
  const showcaseDir = options.showcaseDir || process.env.MAOBU_SHOWCASE_DIR || options.out || "";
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
    window.__r5CspViolations = [];
    window.__r5CspHandler = e => {
      window.__r5CspViolations.push(`${e.violatedDirective}:${e.blockedURI || ""}`);
    };
    document.addEventListener("securitypolicyviolation", window.__r5CspHandler);
  });

  try {
    if (baseUrl && !page.url().startsWith(baseUrl)) {
      await page.goto(baseUrl);
    }
    await closeSheetIfOpen(page);
    await dismissToast(page);
    await assertZeroCssDataUrls(page);
    await seedRound5Fixtures(page);

    // 1. 320 / 360 / 390 x Light / Dark matrix (FAB clearance, compact media header, settings slider, zero overflow)
    const matrix = await checkResponsiveAuditMatrix(page, showcaseDir);

    // 2. Compact Media Library interactive search expand/filter/collapse + sort cycle + Light showcase
    await checkMediaSearchAndSortCycle(page, showcaseDir);

    // 3. Settings 6 category pills sliding animation + Light showcase
    await checkSettingsCategorySlider(page, showcaseDir);

    // 4. PC -> Phone Site Login Sync UI (MediaSessionsPage + LanDropSheet) + Dark showcase
    await checkLanSyncAndMediaSessions(page, showcaseDir);

    // 5. MobilePlayerView negative assertion: A-B repeat loop completely removed
    await checkAbLoopRemoved(page);

    const cspViolations = await page.evaluate(() => window.__r5CspViolations || []);
    assert.deepEqual(consoleErrors, [], `Console errors during Round 5 audit: ${consoleErrors.join("; ")}`);
    assert.deepEqual(pageErrors, [], `Page errors during Round 5 audit: ${pageErrors.join("; ")}`);
    assert.deepEqual(cspViolations, [], `CSP violations during Round 5 audit: ${cspViolations.join("; ")}`);
    console.log(
      `Round 5 mobile remediation audit passed: FAB gaps=${JSON.stringify(matrix.fabGaps)}, Media toolbar heights=${JSON.stringify(matrix.mediaHeights)}`,
    );
  } finally {
    page.off("console", onConsole);
    page.off("pageerror", onPageError);
    await page.evaluate(() => {
      delete window.mockLanDropPullResult;
      window.mockNativePlayer = false;
      if (window.__r5CspHandler) {
        document.removeEventListener("securitypolicyviolation", window.__r5CspHandler);
        delete window.__r5CspHandler;
      }
      delete window.__r5CspViolations;
    }).catch(() => {});
    await closeSheetIfOpen(page).catch(() => {});
    await setTheme(page, "light").catch(() => {});
    await page.setViewport(originalViewport).catch(() => {});
    await ensureTasksAllTab(page).catch(() => {});
  }
}
