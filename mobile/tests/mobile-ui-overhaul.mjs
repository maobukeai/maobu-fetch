import assert from "node:assert/strict";
import { join } from "node:path";

const PROTECTED_FOLD_SUMMARIES = [
  "下载通知与提示音",
  "默认重试策略",
  "配置备份与恢复",
  "已完成任务归档",
];

const EXTRA_DATA_SUMMARY_FOLDS = [
  "代理配置与连通性测试",
  "增强解析组件（yt-dlp）",
];

const OVERHAUL_VIEWPORTS = [
  { width: 320, height: 568, deviceScaleFactor: 1.25, tag: "320" },
  { width: 360, height: 800, deviceScaleFactor: 2, tag: "360" },
  { width: 390, height: 844, deviceScaleFactor: 2, tag: "390" },
];

async function dismissToast(page) {
  await page.evaluate(() => {
    document.querySelector(".toast")?.click();
  });
}

async function closeSheetIfOpen(page) {
  const closed = await page.evaluate(() => {
    const sheet = document.querySelector(".sheet");
    if (!sheet) return false;
    const buttons = Array.from(sheet.querySelectorAll("button"));
    const cancel = buttons.find(
      b => !b.disabled && /^(取消|关闭)$/.test((b.innerText || "").trim() || b.getAttribute("aria-label") || "")
    );
    if (cancel) {
      cancel.click();
      return true;
    }
    const closeIcon = buttons.find(b => !b.disabled && b.getAttribute("aria-label") === "关闭");
    if (closeIcon) {
      closeIcon.click();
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

async function isHeadingOrSummaryVisible(page, scopeSelector, text) {
  return page.evaluate((scope, needle) => {
    const root = document.querySelector(scope);
    if (!root) return false;
    const candidates = root.querySelectorAll("h2, h3, h4, summary, .settingsCard, .settingsFold");
    for (const el of candidates) {
      if (!el.textContent || !el.textContent.includes(needle)) continue;
      if (el.closest("[hidden]")) continue;
      const cs = getComputedStyle(el);
      if (cs.display === "none" || cs.visibility === "hidden") continue;
      const rect = el.getBoundingClientRect();
      if (rect.width > 0 && rect.height > 0) return true;
    }
    return false;
  }, scopeSelector, text);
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

async function seedOverhaulFixtures(page) {
  await page.evaluate(() => {
    const now = Date.now();
    // Three completed media items chosen so newest / name / size produce 3 distinct permutations:
    // - newest: zeta-audio.mp3, alpha-photo.png, mid-video.mp4
    // - name:   alpha-photo.png, mid-video.mp4, zeta-audio.mp3
    // - size:   mid-video.mp4 (12 MB), zeta-audio.mp3 (3 MB), alpha-photo.png (512 KB)
    const fixtures = [
      {
        id: "overhaul-active",
        file_name: "overhaul-active.mp4",
        status: "downloading",
        task_kind: "http",
        url: "https://cdn.example.org/overhaul-active.mp4",
        source: "mobile",
        created_at: now,
        downloaded_bytes: 512 * 1024,
        total_bytes: 2 * 1024 * 1024,
        speed: 524288,
        connection_count: 8,
        active_connections: 4,
      },
      {
        id: "overhaul-zeta-audio",
        file_name: "zeta-audio.mp3",
        status: "completed",
        task_kind: "http",
        url: "https://media.example.org/zeta-audio.mp3",
        source: "mobile",
        created_at: now - 1000,
        completed_at: now - 1000,
        downloaded_bytes: 3 * 1024 * 1024,
        total_bytes: 3 * 1024 * 1024,
        speed: 0,
        connection_count: 4,
      },
      {
        id: "overhaul-alpha-photo",
        file_name: "alpha-photo.png",
        status: "completed",
        task_kind: "http",
        url: "https://media.example.org/alpha-photo.png",
        source: "mobile",
        created_at: now - 20_000,
        completed_at: now - 20_000,
        downloaded_bytes: 512 * 1024,
        total_bytes: 512 * 1024,
        speed: 0,
        connection_count: 2,
      },
      {
        id: "overhaul-mid-video",
        file_name: "mid-video.mp4",
        status: "completed",
        task_kind: "http",
        url: "https://media.example.org/mid-video.mp4",
        source: "mobile",
        created_at: now - 40_000,
        completed_at: now - 40_000,
        downloaded_bytes: 12 * 1024 * 1024,
        total_bytes: 12 * 1024 * 1024,
        speed: 0,
        connection_count: 8,
      },
    ];
    window.maobuEvents([{ name: "snapshot", payload: fixtures }]);
  });
  await page.waitForSelector(".taskRow", { timeout: 5000 });
}

async function openHubRow(page, rowId) {
  await page.waitForSelector(".settingsHubPage", { timeout: 5000 });
  await page.click(`[data-hub-row="${rowId}"]`);
  await page.waitForSelector(".settingsSubPage", { timeout: 5000 });
}

async function backToHub(page) {
  await page.evaluate(() => window.maobuBack());
  await page.waitForSelector(".settingsHubPage", { timeout: 5000 });
}

async function checkSettingsFoldDataSummary(page) {
  const checked = [];
  for (const [rowId, expectedSummaries, requireCardBadge] of [
    ["network", ["代理配置与连通性测试", "默认重试策略", "增强解析组件（yt-dlp）"], true],
    ["alerts", ["下载通知与提示音", "已完成任务归档"], false],
    ["data", ["配置备份与恢复", "任务清单 JSON"], false],
  ]) {
    await openHubRow(page, rowId);
    const summaries = await page.$$eval("details.settingsFold > summary", nodes =>
      nodes.map(node => ({
        text: (node.textContent || "").trim(),
        dataSummary: (node.getAttribute("data-summary") || "").trim(),
      }))
    );
    for (const exactTitle of expectedSummaries) {
      const match = summaries.find(item => item.text === exactTitle);
      assert.ok(
        match,
        `Protected settingsFold summary "${exactTitle}" must appear in ${rowId} (found: ${summaries.map(s => s.text).join(", ")})`,
      );
      assert.ok(
        match.dataSummary.length > 0,
        `Fold "${exactTitle}" must expose a non-empty data-summary attribute`,
      );
      checked.push(exactTitle);
    }
    if (requireCardBadge) {
      const cardStateBadges = await page.$$eval(".settingsCardHead .settingsStateBadge", nodes =>
        nodes.map(node => (node.textContent || "").trim()).filter(Boolean)
      );
      assert.ok(cardStateBadges.length > 0, "Network sub-page (BT) must expose a non-empty .settingsStateBadge");
    }
    await backToHub(page);
  }
  for (const required of [...PROTECTED_FOLD_SUMMARIES, ...EXTRA_DATA_SUMMARY_FOLDS]) {
    assert.ok(checked.includes(required), `Expected to verify fold "${required}"`);
  }
}

async function checkSettingsSearchAndCategories(page) {
  // Default Plan A hub hides search input & category strip until search toggle is tapped.
  assert.equal(await page.$('.settingsHubPage input[type="search"]'), null, "Settings hub must hide search input by default");
  assert.equal(await page.$(".settingsCatStrip"), null, "Settings hub must not render legacy category strip");
  assert.equal(await page.$(".settingsSaveBar"), null, "Clean Settings hub must hide save bar");

  await page.click('[data-settings-search-toggle="true"]');
  const searchSelector = '.settingsHubPage input[type="search"], .settingsHubPage input[aria-label*="搜索"]';
  await page.waitForSelector(searchSelector, { timeout: 5000 });

  await setControlledInput(page, searchSelector, "代理");
  await page.waitForFunction(() => {
    const rows = Array.from(document.querySelectorAll(".settingsHubBody .settingsHubRow"));
    return rows.some(el => el.textContent?.includes("代理配置与连通性测试") && el.textContent?.includes("网络与 BT"));
  }, { timeout: 5000 });

  // Jump from search directly into Network sub-page with Proxy fold auto-expanded.
  await page.evaluate(() => {
    const rows = Array.from(document.querySelectorAll(".settingsHubBody .settingsHubRow"));
    rows.find(el => el.textContent?.includes("代理配置与连通性测试"))?.click();
  });
  await page.waitForFunction(() => {
    const proxyDetails = Array.from(document.querySelectorAll("details.settingsFold")).find(
      d => d.querySelector(":scope > summary")?.textContent?.trim() === "代理配置与连通性测试"
    );
    return Boolean(proxyDetails && proxyDetails.open === true);
  }, { timeout: 5000 });
  await backToHub(page);

  // Empty search result + clear restore.
  await page.click('[data-settings-search-toggle="true"]');
  await page.waitForSelector(searchSelector, { timeout: 5000 });
  await setControlledInput(page, searchSelector, "zz-overhaul-no-match-999");
  await page.waitForSelector(".settingsSearchEmpty", { timeout: 5000 });
  await clickButtonIn(page, ".settingsHubPage", /清除搜索/, "Clear empty settings search");
  await page.waitForSelector('[data-hub-row="downloads"]', { timeout: 5000 });
  await page.click('[data-settings-search-toggle="true"]');
  await page.waitForSelector(searchSelector, { hidden: true, timeout: 4000 });
}

async function checkSettingsDirtyReset({ page, click }) {
  await openHubRow(page, "downloads");
  const lowMemSwitch = 'button[role="switch"][aria-label="低内存模式"]';
  const speedInput = 'input[aria-label="全局下载限速"]';
  await page.waitForSelector(lowMemSwitch, { timeout: 5000 });
  const initialActivePreset = await page.evaluate(() =>
    document.querySelector(".settingsSpeedPresets .speedPresetBtn.active")?.textContent?.trim() || "",
  );
  await click("自定义");
  await page.waitForSelector(speedInput, { timeout: 5000 });

  const initialLowMem = await page.$eval(lowMemSwitch, el => el.getAttribute("aria-checked"));
  const initialSpeed = await page.$eval(speedInput, el => el.value);
  const nextSpeed = initialSpeed === "2048" ? "4096" : "2048";

  await click("低内存模式");
  await setControlledInput(page, speedInput, nextSpeed);

  await page.waitForFunction((sel, expected) => {
    return document.querySelector(sel)?.getAttribute("aria-checked") !== expected;
  }, { timeout: 5000 }, lowMemSwitch, initialLowMem);
  await page.waitForSelector(".settingsSaveBar.isDirty", { timeout: 5000 });

  // Draft persists when returning to Settings hub, showing dirty badge on row & floating save pill.
  await backToHub(page);
  await page.waitForSelector('[data-hub-row="downloads"] .settingsHubDirtyPill', { timeout: 5000 });
  await page.waitForSelector(".settingsSaveBar.isDirty", { timeout: 5000 });

  await clickButtonIn(page, ".settingsSaveBar", /^(重置|撤销|放弃修改)/, "Settings dirty reset button");
  await page.waitForSelector(".settingsSaveBar", { hidden: true, timeout: 5000 });
  assert.equal(await page.$('[data-hub-row="downloads"] .settingsHubDirtyPill'), null, "Dirty badge must clear after reset");

  await openHubRow(page, "downloads");
  await page.waitForFunction(
    (swSel, expectedChecked, presetText) => {
      const sw = document.querySelector(swSel);
      const active = document.querySelector(".settingsSpeedPresets .speedPresetBtn.active")?.textContent?.trim() || "";
      return sw?.getAttribute("aria-checked") === expectedChecked && (!presetText || active === presetText);
    },
    { timeout: 5000 },
    lowMemSwitch,
    initialLowMem,
    initialActivePreset,
  );
  await backToHub(page);
}

async function checkWorkspaceDialogs({ page, click, has }) {
  await click("任务列表");
  await clickButtonIn(page, ".mainTabPanel", /^全部/, "Tasks All status tab");
  await has("overhaul-active.mp4");

  const hasActiveProgress = await page.$eval(
    ".taskRow .progress.isActive",
    el => Boolean(el),
  ).catch(() => false);
  assert.equal(hasActiveProgress, true, "Downloading task row should apply .progress.isActive for live progress feedback");

  // 1. BatchActionsDialog -> ClearCompletedDialog with filename preview
  await click("批量操作");
  await page.waitForSelector('.wsBatchDialog[data-state="open"]', { timeout: 5000 });
  assert.equal(await page.$(".sheet"), null, "BatchActionsDialog must render as anchored popover without modal sheet");
  const batchText = await page.$eval(".wsBatchDialog", el => el.innerText);
  assert.ok(batchText.includes("局域网"), "BatchActionsDialog should expose LAN Drop entry");
  assert.ok(batchText.includes("导出全部链接"), "BatchActionsDialog should expose Export All Links entry");
  assert.ok(batchText.includes("全部暂停"), "BatchActionsDialog should expose Pause All entry");
  assert.ok(batchText.includes("全部继续"), "BatchActionsDialog should expose Resume All entry");
  assert.ok(batchText.includes("清理已完成"), "BatchActionsDialog should expose Clear Completed entry");

  await clickButtonIn(page, ".wsBatchDialog", /清理已完成/, "Clear Completed inside BatchActionsDialog");
  await page.waitForFunction(() => {
    const sheet = document.querySelector(".sheet");
    return Boolean(sheet && sheet.innerText.includes("确认清理"));
  }, { timeout: 5000 });
  const clearText = await page.$eval(".sheet", el => el.innerText);
  assert.ok(
    ["zeta-audio.mp3", "alpha-photo.png", "mid-video.mp4"].some(name => clearText.includes(name)),
    `ClearCompletedDialog should preview pending completed task filenames (got: ${clearText})`,
  );
  await clickButtonIn(page, ".sheet", /^取消$/, "Cancel ClearCompletedDialog");
  await page.waitForSelector(".sheet", { hidden: true, timeout: 4000 });

  // 2. Multi-select -> DeleteConfirmDialog with filename preview
  await click("选择多个任务");
  await click("全选可见");
  await clickButtonIn(page, ".selectBar", /^移除$/, "Remove button in TaskSelectionBar");
  await page.waitForSelector(".sheet", { timeout: 5000 });
  const deleteText = await page.$eval(".sheet", el => el.innerText);
  assert.ok(
    ["overhaul-active.mp4", "zeta-audio.mp3", "alpha-photo.png", "mid-video.mp4"].some(name => deleteText.includes(name)),
    `DeleteConfirmDialog should preview target task filenames (got: ${deleteText})`,
  );
  assert.ok(deleteText.includes("仅移除记录"), "DeleteConfirmDialog must keep '仅移除记录' action");
  assert.ok(
    /删除记录和文件|同时删除本地文件/.test(deleteText),
    "DeleteConfirmDialog must keep destructive file removal action",
  );
  await closeSheetIfOpen(page);
  await click("结束多选");
  await page.waitForSelector(".selectBar", { hidden: true, timeout: 4000 });
}

async function checkMediaLibrarySort({ page, click }) {
  await click("媒体库");
  await page.waitForSelector(".mlRoot", { timeout: 5000 });
  const readMediaNames = () => page.$$eval(
    ".mlCardTitle, .mlListText strong",
    els => els.map(el => (el.textContent || "").trim()).filter(Boolean),
  );

  await page.waitForFunction(() => {
    const names = Array.from(document.querySelectorAll(".mlCardTitle, .mlListText strong")).map(e => e.textContent?.trim());
    return names.includes("zeta-audio.mp3") && names.includes("alpha-photo.png") && names.includes("mid-video.mp4");
  }, { timeout: 5000 });

  assert.deepEqual(
    await readMediaNames(),
    ["zeta-audio.mp3", "alpha-photo.png", "mid-video.mp4"],
    "MediaLibrary default '最新' sort should order newest completed items first",
  );

  await page.waitForSelector('.mlRoot [data-ml-sort="newest"]', { timeout: 5000 });
  await page.click('.mlRoot [data-ml-sort]');
  await page.waitForSelector('.mlRoot [data-ml-sort="name"]', { timeout: 5000 });
  await page.waitForFunction(() => {
    const first = document.querySelector(".mlCardTitle, .mlListText strong")?.textContent?.trim();
    return first === "alpha-photo.png";
  }, { timeout: 5000 });
  assert.deepEqual(
    await readMediaNames(),
    ["alpha-photo.png", "mid-video.mp4", "zeta-audio.mp3"],
    "MediaLibrary '名称' sort should order items alphabetically",
  );

  await page.click('.mlRoot [data-ml-sort]');
  await page.waitForSelector('.mlRoot [data-ml-sort="size"]', { timeout: 5000 });
  await page.waitForFunction(() => {
    const first = document.querySelector(".mlCardTitle, .mlListText strong")?.textContent?.trim();
    return first === "mid-video.mp4";
  }, { timeout: 5000 });
  assert.deepEqual(
    await readMediaNames(),
    ["mid-video.mp4", "zeta-audio.mp3", "alpha-photo.png"],
    "MediaLibrary '大小' sort should order largest files first",
  );

  await page.click('.mlRoot [data-ml-sort]');
  await page.waitForSelector('.mlRoot [data-ml-sort="newest"]', { timeout: 5000 });
  await page.waitForFunction(() => {
    const first = document.querySelector(".mlCardTitle, .mlListText strong")?.textContent?.trim();
    return first === "zeta-audio.mp3";
  }, { timeout: 5000 });
  assert.deepEqual(
    await readMediaNames(),
    ["zeta-audio.mp3", "alpha-photo.png", "mid-video.mp4"],
    "MediaLibrary should restore '最新' order cleanly",
  );
}

async function checkViewportsAndReducedMotion({ page, click, out }) {
  // Switch to system theme so prefers-color-scheme controls light/dark cleanly.
  await click("下载设置");
  await page.waitForSelector(".settingsHubPage", { timeout: 5000 });
  await click("跟随系统");
  await dismissToast(page);

  for (const vp of OVERHAUL_VIEWPORTS) {
    await page.setViewport({ width: vp.width, height: vp.height, deviceScaleFactor: vp.deviceScaleFactor });
    for (const theme of ["light", "dark"]) {
      await page.emulateMediaFeatures([
        { name: "prefers-color-scheme", value: theme },
        { name: "prefers-reduced-motion", value: "no-preference" },
      ]);

      await click("任务列表");
      await page.waitForSelector(".taskRow", { timeout: 5000 });
      await assertNoHorizontalOverflow(page, [".mainTabPanel", ".mainPane", ".taskRow", ".topBar"], `tasks-${vp.tag}-${theme}`);
      if (out && vp.tag === "320") {
        await page.screenshot({ path: join(out, `overhaul-tasks-${vp.tag}-${theme}.png`) });
      }

      await click("媒体库");
      await page.waitForSelector(".mlRoot", { timeout: 5000 });
      await assertNoHorizontalOverflow(page, [".mlRoot", ".mlBar", ".mlFilters"], `media-${vp.tag}-${theme}`);
      if (out && vp.tag === "390") {
        await page.screenshot({ path: join(out, `overhaul-media-${vp.tag}-${theme}.png`) });
      }

      await click("下载设置");
      await page.waitForSelector(".settingsHubPage", { timeout: 5000 });
      await assertNoHorizontalOverflow(
        page,
        [".settingsHubPage", ".settingsHubBody"],
        `settings-${vp.tag}-${theme}`,
      );
      if (out && vp.tag === "360") {
        await page.screenshot({ path: join(out, `overhaul-settings-${vp.tag}-${theme}.png`) });
      }
    }
  }

  // Verify prefers-reduced-motion: reduce degrades animations and transitions safely.
  await page.setViewport({ width: 390, height: 844, deviceScaleFactor: 2 });
  await page.emulateMediaFeatures([
    { name: "prefers-color-scheme", value: "light" },
    { name: "prefers-reduced-motion", value: "reduce" },
  ]);
  await click("任务列表");
  await page.waitForSelector(".taskRow", { timeout: 5000 });

  const motionViolations = await page.evaluate(() => {
    const parseMaxMs = list => String(list || "0s")
      .split(",")
      .map(token => token.trim())
      .reduce((max, token) => {
        if (!token || token === "none") return max;
        const val = parseFloat(token);
        if (!Number.isFinite(val)) return max;
        const ms = token.endsWith("ms") ? val : val * 1000;
        return Math.max(max, ms);
      }, 0);

    const probes = [
      { sel: ".progress.isActive", pseudo: "::after" },
      { sel: ".progress.isActive i", pseudo: null },
      { sel: ".progress.isActive i", pseudo: "::after" },
      { sel: ".navSlider", pseudo: null },
      { sel: ".taskRow", pseudo: null },
      { sel: ".fab", pseudo: null },
      { sel: ".mainTabPanel", pseudo: null },
      { sel: ".mainPane", pseudo: null },
    ];
    const violations = [];
    for (const { sel, pseudo } of probes) {
      const el = document.querySelector(sel);
      if (!el) continue;
      const cs = pseudo ? getComputedStyle(el, pseudo) : getComputedStyle(el);
      const animMs = cs.animationName === "none" ? 0 : parseMaxMs(cs.animationDuration);
      const transMs = cs.transitionProperty === "none" ? 0 : parseMaxMs(cs.transitionDuration);
      const label = pseudo ? `${sel}${pseudo}` : sel;
      if (animMs > 15) {
        violations.push(`${label} animation(${cs.animationName})=${cs.animationDuration}`);
      }
      if (transMs > 15) {
        violations.push(`${label} transition(${cs.transitionProperty})=${cs.transitionDuration}`);
      }
    }
    return violations;
  });

  assert.deepEqual(
    motionViolations,
    [],
    `prefers-reduced-motion: reduce must degrade animations/transitions to <=15ms: ${motionViolations.join("; ")}`,
  );
}

export async function checkMobileUiOverhaul({ page, click, has, out }) {
  const originalViewport = page.viewport() || { width: 390, height: 844, deviceScaleFactor: 2 };
  try {
    await closeSheetIfOpen(page);
    await dismissToast(page);
    await seedOverhaulFixtures(page);

    // Settings hub checks: data-summary contract, search + auto-expand, category filter, dirty reset.
    await click("下载设置");
    await page.waitForSelector(".settingsPage", { timeout: 5000 });
    await checkSettingsFoldDataSummary(page);
    await checkSettingsSearchAndCategories(page);
    await checkSettingsDirtyReset({ page, click });

    // Workspace dialogs (BatchActionsDialog, ClearCompletedDialog, DeleteConfirmDialog).
    await checkWorkspaceDialogs({ page, click, has });

    // Media library sorting (最新 / 名称 / 大小).
    await checkMediaLibrarySort({ page, click });

    // Multi-viewport light/dark zero overflow + reduced-motion degradation.
    await checkViewportsAndReducedMotion({ page, click, out });
  } finally {
    await closeSheetIfOpen(page).catch(() => {});
    await page.emulateMediaFeatures([
      { name: "prefers-color-scheme", value: "light" },
      { name: "prefers-reduced-motion", value: "no-preference" },
    ]).catch(() => {});
    await page.setViewport(originalViewport).catch(() => {});
    await click("任务列表").catch(() => {});
  }
}
