import assert from "node:assert/strict";
import { mkdir } from "node:fs/promises";
import { join } from "node:path";

const VIEWPORTS = [
  { width: 320, height: 568, deviceScaleFactor: 1.25, tag: "320" },
  { width: 360, height: 800, deviceScaleFactor: 2, tag: "360" },
  { width: 390, height: 844, deviceScaleFactor: 2, tag: "390" },
];

const SHOWCASE_VIEWPORT = { width: 390, height: 844, deviceScaleFactor: 2 };

const SAMPLE_SHA256 = "e3b0c44298fc1c149afbf4c8996fb92427ae41e4649b934ca495991b7852b855";
const WRONG_SHA256 = "0000000000000000000000000000000000000000000000000000000000000000";

const SAMPLE_CURL = [
  "curl 'https://cdn.example.com/app.apk' \\",
  "  -H 'Referer: https://example.com' \\",
  "  -H 'User-Agent: MaobuTest/1.0'",
].join("\n");

const NOISY_PROSE_TWO_LINKS =
  "资源合集分享：主包地址 https://cdn.example.com/pkg-v1.zip，备用高速镜像（推荐）https://mirror.example.org/pkg-v2.tar.gz！请及时保存。";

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
      b => !b.disabled && /^(取消|关闭)$/.test((b.innerText || "").trim() || b.getAttribute("aria-label") || ""),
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

async function seedRound3Fixtures(page) {
  await page.evaluate(sha => {
    const now = Date.now();
    const tasks = [
      {
        id: "http-seg",
        file_name: "Maobu-Release-2026.iso",
        status: "downloading",
        task_kind: "http",
        url: "https://mirror.example.org/linux.iso",
        source: "mobile",
        created_at: now,
        downloaded_bytes: 28 * 1024 * 1024,
        total_bytes: 64 * 1024 * 1024,
        speed: 4_850_000,
        eta_seconds: 8,
        connection_count: 8,
        active_connections: 8,
        accepts_ranges: true,
        segments: [
          { index: 0, start: 0, end: 16_777_215, downloaded: 16_777_216, status: "completed" },
          { index: 1, start: 16_777_216, end: 33_554_431, downloaded: 11_534_336, status: "downloading" },
          { index: 2, start: 33_554_432, end: 50_331_647, downloaded: 0, status: "downloading" },
          { index: 3, start: 50_331_648, end: 67_108_863, downloaded: 0, status: "downloading" },
        ],
      },
      {
        id: "done-vid",
        file_name: "航拍城市夜景-4K.mp4",
        status: "completed",
        task_kind: "http",
        url: "https://cinema.maobu.test/night-sky-4k.mp4",
        source: "mobile",
        created_at: now - 10_000,
        completed_at: now - 5_000,
        downloaded_bytes: 52_428_800,
        total_bytes: 52_428_800,
        speed: 0,
        connection_count: 8,
        checksum_sha256: sha,
        response_status: 200,
        content_type: "video/mp4",
        accepts_ranges: true,
      },
      {
        id: "r3-audio",
        file_name: "极简播客-EP42.flac",
        status: "completed",
        task_kind: "http",
        url: "https://podcast.example.org/ep42-lossless.flac",
        source: "mobile",
        created_at: now - 25_000,
        completed_at: now - 20_000,
        downloaded_bytes: 18_874_368,
        total_bytes: 18_874_368,
        speed: 0,
        connection_count: 4,
      },
      {
        id: "r3-photo",
        file_name: "海岸日落-HDR.png",
        status: "completed",
        task_kind: "http",
        url: "https://gallery.example.net/sunset-hdr.png",
        source: "mobile",
        created_at: now - 40_000,
        completed_at: now - 35_000,
        downloaded_bytes: 4_194_304,
        total_bytes: 4_194_304,
        speed: 0,
        connection_count: 2,
      },
    ];
    window.maobuEvents([{ name: "snapshot", payload: tasks }]);
  }, SAMPLE_SHA256);
  await page.waitForSelector(".taskRow", { timeout: 5000 });
}

async function ensureTasksAllTab(page) {
  await clickButtonIn(page, ".bottomNav", "任务列表", "Tasks bottom nav tab");
  await page.waitForSelector(".mainTabPanel", { timeout: 5000 });
  await clickButtonIn(page, ".mainTabPanel", /^全部/, "Tasks All status tab");
  await page.waitForSelector(".taskRow", { timeout: 5000 });
}

async function openComposer(page) {
  await clickButtonIn(page, ".app", "新建下载", "Open Composer FAB");
  await page.waitForSelector('.sheet.composerDialog[data-state="open"]', { timeout: 5000 });
  await page.waitForSelector("#composer-url-input", { timeout: 5000 });
}

async function checkComposerCurlAndMixedText(page, showcaseDir) {
  await page.setViewport(SHOWCASE_VIEWPORT);
  await setTheme(page, "dark");
  await ensureTasksAllTab(page);
  await dismissToast(page);

  await openComposer(page);
  await setControlledInput(page, "#composer-url-input", SAMPLE_CURL);

  await page.waitForSelector(".composerSmartBadge", { timeout: 5000 });
  const curlState = await page.evaluate(() => {
    const textarea = document.querySelector("#composer-url-input");
    const badge = document.querySelector(".composerSmartBadge");
    return {
      url: textarea ? textarea.value : "",
      role: badge ? badge.getAttribute("role") : null,
      text: badge ? (badge.textContent || "").trim() : "",
    };
  });
  assert.equal(curlState.url, "https://cdn.example.com/app.apk", "cURL parser must extract clean URL into textarea");
  assert.equal(curlState.role, "status", 'cURL badge must use non-alert role="status"');
  assert.ok(
    curlState.text.includes("已自动解析 cURL 请求头"),
    `cURL badge must announce parsed headers (got: ${curlState.text})`,
  );
  await assertNoHorizontalOverflow(page, [".sheet.composerDialog", ".composerSmartBar"], "composer-curl-390-dark");

  if (showcaseDir) {
    await page.screenshot({ path: join(showcaseDir, "mobile-composer-curl-dark.png") });
  }

  // Switch to Advanced tab via smart badge inspect button and verify Referer & User-Agent values.
  await page.click(".composerSmartInspectBtn");
  await page.waitForSelector(".composerAdvFold.isTabMode[open]", { timeout: 5000 });
  const advHeaders = await page.evaluate(() => {
    const labels = Array.from(document.querySelectorAll(".composer-options label.field"));
    const findVal = prefix => {
      const label = labels.find(el => (el.textContent || "").trim().startsWith(prefix));
      const input = label?.querySelector("input");
      return input ? input.value : null;
    };
    return {
      referer: findVal("Referer"),
      userAgent: findVal("User-Agent"),
    };
  });
  assert.equal(advHeaders.referer, "https://example.com", "Advanced tab Referer must be auto-filled from cURL");
  assert.equal(advHeaders.userAgent, "MaobuTest/1.0", "Advanced tab User-Agent must be auto-filled from cURL");

  // Return to Basic tab and verify mixed prose 2-link extraction pill.
  await clickButtonIn(page, ".composerSegBar", "基础下载", "Switch Composer back to Basic tab");
  await setControlledInput(page, "#composer-url-input", NOISY_PROSE_TWO_LINKS);
  await page.waitForSelector(".composerSmartPill", { timeout: 5000 });
  const pillText = await page.$eval(".composerSmartPill", el => (el.textContent || "").trim());
  assert.ok(pillText.includes("提取纯净链接"), `Expected clean-links pill text (got: ${pillText})`);

  await page.click(".composerSmartPill");
  await page.waitForSelector(".composerSmartPill", { hidden: true, timeout: 4000 });
  const cleanedText = await page.$eval("#composer-url-input", el => el.value);
  assert.equal(
    cleanedText,
    "https://cdn.example.com/pkg-v1.zip\nhttps://mirror.example.org/pkg-v2.tar.gz",
    "Clicking 提取纯净链接 must replace noisy prose with deduplicated clean links",
  );

  // Verify closing Sheet unmounts <textarea> cleanly (and synchronously under reduced motion).
  await page.emulateMediaFeatures([
    { name: "prefers-color-scheme", value: "dark" },
    { name: "prefers-reduced-motion", value: "reduce" },
  ]);
  const unmountedImmediately = await page.evaluate(async () => {
    const closeBtn = document.querySelector(".sheet.composerDialog button.sheetClose");
    if (!closeBtn) return { clicked: false, textareaCount: -1 };
    closeBtn.click();
    await new Promise(resolve => requestAnimationFrame(() => resolve()));
    return {
      clicked: true,
      textareaCount: document.querySelectorAll("textarea").length,
      sheetCount: document.querySelectorAll(".sheet").length,
    };
  });
  assert.equal(unmountedImmediately.clicked, true, "Composer close button must be clickable");
  assert.equal(unmountedImmediately.textareaCount, 0, "Closing Composer Sheet must unmount <textarea> immediately");
  assert.equal(unmountedImmediately.sheetCount, 0, "Closing Composer Sheet must unmount .sheet immediately");
  await setTheme(page, "dark");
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

async function checkChecksumComparator(page, showcaseDir) {
  await page.setViewport(SHOWCASE_VIEWPORT);
  await setTheme(page, "light");
  await ensureTasksAllTab(page);
  await dismissToast(page);

  await openTaskDetailByName(page, "航拍城市夜景-4K.mp4");
  await clickButtonIn(page, ".taskDetailSheet", /比对校验值/, "Expand interactive checksum comparator");
  await page.waitForSelector(".checksumCompareInput", { timeout: 5000 });

  // 1. Raw matching SHA-256 (uppercase)
  await setControlledInput(page, ".checksumCompareInput", SAMPLE_SHA256.toUpperCase());
  await page.waitForSelector(".checksumStatusPill.isMatched", { timeout: 4000 });
  const rawMatchText = await page.$eval(".checksumStatusPill.isMatched", el => (el.textContent || "").trim());
  assert.ok(rawMatchText.includes("校验一致"), `Expected matched badge for raw SHA-256 (got: ${rawMatchText})`);

  // 2. GNU sha256sum format (`<hash>  *filename`)
  await setControlledInput(page, ".checksumCompareInput", `${SAMPLE_SHA256}  *航拍城市夜景-4K.mp4`);
  await page.waitForSelector(".checksumStatusPill.isMatched", { timeout: 4000 });
  const sumMatchText = await page.$eval(".checksumStatusPill.isMatched", el => (el.textContent || "").trim());
  assert.ok(sumMatchText.includes("校验一致"), `Expected matched badge for sha256sum line (got: ${sumMatchText})`);

  await page.$eval(".checksumCompareBox", el => el.scrollIntoView({ block: "center" }));
  await assertNoHorizontalOverflow(
    page,
    [".taskDetailSheet", ".checksumFactRow", ".checksumCompareBox"],
    "checksum-compare-390-light",
  );
  if (showcaseDir) {
    await page.screenshot({ path: join(showcaseDir, "mobile-checksum-compare-light.png") });
  }

  // 3. Mismatched SHA-256
  await setControlledInput(page, ".checksumCompareInput", WRONG_SHA256);
  await page.waitForSelector(".checksumStatusPill.isMismatch", { timeout: 4000 });
  const mismatchText = await page.$eval(".checksumStatusPill.isMismatch", el => (el.textContent || "").trim());
  assert.ok(mismatchText.includes("哈希不匹配"), `Expected mismatch badge for wrong SHA-256 (got: ${mismatchText})`);

  await closeSheetIfOpen(page);
}

async function checkQuickSpeedSheet(page, showcaseDir) {
  await page.setViewport(SHOWCASE_VIEWPORT);
  await setTheme(page, "light");
  await ensureTasksAllTab(page);
  await dismissToast(page);

  await page.waitForSelector(".topBar .speedPill", { timeout: 5000 });
  await page.click(".topBar .speedPill");
  await page.waitForSelector('.wsQuickSpeedSheet[data-state="open"]', { timeout: 5000 });
  await page.waitForSelector(".wsSpeedPresetGrid .wsSpeedChip", { timeout: 5000 });
  await assertNoHorizontalOverflow(
    page,
    [".wsQuickSpeedSheet", ".wsSpeedPresetGrid", ".wsConcurrentRow"],
    "quick-speed-390-light",
  );

  if (showcaseDir) {
    await page.screenshot({ path: join(showcaseDir, "mobile-quick-speed-light.png") });
  }

  await page.evaluate(() => { window.lastSavedSettings = null; });
  await clickButtonIn(page, ".wsQuickSpeedSheet", "2 MB/s", "Select 2 MB/s speed preset");
  await page.waitForSelector(".wsQuickSpeedSheet", { hidden: true, timeout: 4000 });
  const savedAfterPreset = await page.evaluate(() => window.lastSavedSettings);
  assert.equal(savedAfterPreset?.speed_limit_kbps, 2048, "QuickSpeedSheet 2 MB/s preset must save speed_limit_kbps=2048");

  // Also verify BatchActionsDialog exposes the Quick Speed tile and saves concurrency change.
  await dismissToast(page);
  await clickButtonIn(page, ".topBar", "批量操作", "Open BatchActionsDialog");
  await page.waitForSelector('.wsBatchDialog[data-state="open"]', { timeout: 5000 });
  const hasQuickSpeedTile = await page.evaluate(() => {
    const dialog = document.querySelector(".wsBatchDialog");
    return Boolean(dialog && dialog.textContent?.includes("全局限速"));
  });
  assert.equal(hasQuickSpeedTile, true, "BatchActionsDialog must expose 全局限速 tile");

  await clickButtonIn(page, ".wsBatchDialog", /全局限速/, "Open QuickSpeedSheet from BatchActionsDialog");
  await page.waitForSelector('.wsQuickSpeedSheet[data-state="open"]', { timeout: 5000 });
  await page.waitForSelector(".wsConcurrentRow .wsConcurrentPill", { timeout: 5000 });

  await page.evaluate(() => { window.lastSavedSettings = null; });
  await clickButtonIn(page, ".wsConcurrentRow", "4 个", "Select 4 concurrent downloads pill");
  await page.waitForSelector(".wsQuickSpeedSheet", { hidden: true, timeout: 4000 });
  const savedAfterConcurrent = await page.evaluate(() => window.lastSavedSettings);
  assert.equal(savedAfterConcurrent?.speed_limit_kbps, 2048, "Concurrent update must preserve speed_limit_kbps=2048");
  assert.equal(savedAfterConcurrent?.concurrent_downloads, 4, "Concurrent pill 4 个 must save concurrent_downloads=4");

  // Restore global settings back to unlimited / 3 concurrent so later tests see clean baseline.
  await dismissToast(page);
  await page.click(".topBar .speedPill");
  await page.waitForSelector('.wsQuickSpeedSheet[data-state="open"]', { timeout: 5000 });
  await page.waitForSelector(".wsSpeedPresetGrid .wsSpeedChip", { timeout: 5000 });
  await clickButtonIn(page, ".wsSpeedPresetGrid", "不限速", "Restore unlimited speed");
  await page.waitForSelector(".wsQuickSpeedSheet", { hidden: true, timeout: 4000 });
  await page.click(".topBar .speedPill");
  await page.waitForSelector('.wsQuickSpeedSheet[data-state="open"]', { timeout: 5000 });
  await page.waitForSelector(".wsConcurrentRow .wsConcurrentPill", { timeout: 5000 });
  await clickButtonIn(page, ".wsConcurrentRow", "3 个", "Restore 3 concurrent downloads");
  await page.waitForSelector(".wsQuickSpeedSheet", { hidden: true, timeout: 4000 });
  await dismissToast(page);
}

async function selectTasksInMultiSelect(page, filenames) {
  await clickButtonIn(page, ".topBar", "选择多个任务", "Enter multi-select mode");
  await page.waitForSelector(".selectBar", { timeout: 5000 });
  for (const name of filenames) {
    const clicked = await page.evaluate(targetName => {
      const row = Array.from(document.querySelectorAll(".taskRow")).find(
        el => (el.textContent || "").includes(targetName),
      );
      if (!row) return false;
      const checkbox = row.querySelector('input[type="checkbox"], button[role="checkbox"], .taskMain');
      if (!checkbox) return false;
      checkbox.scrollIntoView({ block: "center", inline: "nearest" });
      checkbox.click();
      return true;
    }, name);
    assert.equal(clicked, true, `Failed to select task "${name}" in multi-select mode`);
  }
}

async function checkBatchTagSheet(page, showcaseDir) {
  await page.setViewport(SHOWCASE_VIEWPORT);
  await setTheme(page, "dark");
  await ensureTasksAllTab(page);
  await dismissToast(page);

  // http-seg already has at least one tag; r3-audio has none -> guarantees mixed tri-state.
  await selectTasksInMultiSelect(page, ["Maobu-Release-2026.iso", "极简播客-EP42.flac"]);
  await page.waitForFunction(
    () => (document.querySelector(".selectBarHeader strong")?.textContent || "").includes("2"),
    { timeout: 4000 },
  );

  await clickButtonIn(page, ".selectBarHeader", "标签", "Open BatchTagSheet from selectBarHeader");
  await page.waitForSelector('.wsBatchTagSheet[data-state="open"]', { timeout: 5000 });
  await page.waitForSelector(".wsBatchTagChip", { timeout: 5000 });

  const triStateInfo = await page.evaluate(() => {
    const chips = Array.from(document.querySelectorAll(".wsBatchTagChip"));
    return chips.map(chip => ({
      name: (chip.querySelector(".taskTagName")?.textContent || "").trim(),
      pressed: chip.getAttribute("aria-pressed"),
      isPartial: chip.classList.contains("isPartial"),
      partialText: (chip.querySelector(".wsTagPartialBadge")?.textContent || "").trim(),
    }));
  });
  const mixedChip = triStateInfo.find(chip => chip.pressed === "mixed" && chip.isPartial);
  assert.ok(
    mixedChip,
    `BatchTagSheet must render a tri-state mixed tag chip for partially tagged selection (found: ${JSON.stringify(triStateInfo)})`,
  );
  assert.ok(
    mixedChip.partialText.includes("1/2"),
    `Partial tri-state badge must display 1/2 (got: ${mixedChip.partialText})`,
  );
  await assertNoHorizontalOverflow(page, [".wsBatchTagSheet", ".wsBatchTagChips"], "batch-tag-390-dark");

  if (showcaseDir) {
    await page.screenshot({ path: join(showcaseDir, "mobile-batch-tag-dark.png") });
  }

  // Toggle the mixed tag chip -> promotes to all ("true").
  await page.evaluate(name => {
    const chip = Array.from(document.querySelectorAll(".wsBatchTagChip")).find(
      el => (el.querySelector(".taskTagName")?.textContent || "").trim() === name,
    );
    chip?.click();
  }, mixedChip.name);
  await page.waitForFunction(name => {
    const chip = Array.from(document.querySelectorAll(".wsBatchTagChip")).find(
      el => (el.querySelector(".taskTagName")?.textContent || "").trim() === name,
    );
    return chip?.getAttribute("aria-pressed") === "true";
  }, { timeout: 4000 }, mixedChip.name);

  // Inline create a brand-new tag ("极速归档").
  await clickButtonIn(page, ".wsBatchTagSheet", /新建标签/, "Open inline tag creator");
  await page.waitForSelector(".wsBatchTagCreator input", { timeout: 4000 });
  await setControlledInput(page, ".wsBatchTagCreator input", "极速归档");
  await clickButtonIn(page, ".wsBatchTagCreator", /新建并选中/, "Submit inline tag creation");
  await page.waitForFunction(() => {
    return Array.from(document.querySelectorAll(".wsBatchTagChip")).some(
      el => (el.querySelector(".taskTagName")?.textContent || "").trim() === "极速归档"
        && el.getAttribute("aria-pressed") === "true",
    );
  }, { timeout: 5000 });

  const callsBefore = await page.evaluate(() => (window.taskTagEditorCalls || []).length);
  await clickButtonIn(page, ".wsBatchTagSheet", /应用标签更改/, "Apply batch tag changes");
  await page.waitForSelector(".wsBatchTagSheet", { hidden: true, timeout: 5000 });

  const newTagCalls = await page.evaluate(startIdx => {
    return (window.taskTagEditorCalls || []).slice(startIdx).filter(c => c.name === "task_set_tags");
  }, callsBefore);
  const calledIds = newTagCalls.map(c => c.args?.task_id || c.args?.id).sort();
  assert.deepEqual(
    calledIds,
    ["http-seg", "r3-audio"],
    `BatchTagSheet apply must call task_set_tags for both selected tasks (got: ${JSON.stringify(newTagCalls)})`,
  );

  // Exit multi-select mode cleanly.
  await clickButtonIn(page, ".selectBarHeader", "结束多选", "Exit multi-select mode");
  await page.waitForSelector(".selectBar", { hidden: true, timeout: 4000 });
  await dismissToast(page);
}

async function emitNativePlayerState(page, currentMs, durationMs = 185_000, playing = true) {
  await page.evaluate((pos, dur, isPlaying) => {
    window.maobuEvents([{
      name: "native-player-state",
      payload: { currentMs: pos, durationMs: dur, playing: isPlaying, buffering: false },
    }]);
  }, currentMs, durationMs, playing);
}

async function checkMediaSearchAndAbLoop(page, showcaseDir) {
  await page.setViewport(SHOWCASE_VIEWPORT);
  await setTheme(page, "dark");
  await dismissToast(page);

  await clickButtonIn(page, ".bottomNav", "媒体库", "Switch to Media Library tab");
  await page.waitForSelector(".mlRoot .mediaSearch input", { timeout: 5000 });

  // Search by hostname ("cinema.maobu.test")
  await setControlledInput(page, ".mediaSearch input", "cinema.maobu.test");
  await page.waitForFunction(() => {
    const badge = document.querySelector(".mlSearchCount")?.textContent?.trim() || "";
    const titles = Array.from(document.querySelectorAll(".mlCardTitle, .mlListText strong")).map(e => e.textContent?.trim());
    return badge.includes("1") && titles.length === 1 && titles[0] === "航拍城市夜景-4K.mp4";
  }, { timeout: 5000 });

  // Search by filename ("EP42")
  await setControlledInput(page, ".mediaSearch input", "EP42");
  await page.waitForFunction(() => {
    const badge = document.querySelector(".mlSearchCount")?.textContent?.trim() || "";
    const titles = Array.from(document.querySelectorAll(".mlCardTitle, .mlListText strong")).map(e => e.textContent?.trim());
    return badge.includes("1") && titles.length === 1 && titles[0] === "极简播客-EP42.flac";
  }, { timeout: 5000 });

  // Clear search -> all 3 media items restored
  await clickButtonIn(page, ".mediaSearch", "清空媒体搜索", "Clear media search");
  await page.waitForFunction(
    () => document.querySelectorAll(".mlCardTitle, .mlListText strong").length >= 3,
    { timeout: 5000 },
  );

  // Open video in native-mocked player and cycle A-B loop (idle -> pending A -> active A-B -> auto-loop -> cleared).
  await page.evaluate(() => {
    window.mockNativePlayer = true;
    window.nativePlayerSeeks = [];
  });
  await clickButtonIn(page, ".mlRoot", /打开视频 航拍城市夜景-4K\.mp4/, "Open video in Media Player");
  await page.waitForSelector(".mpOverlay.native-player-active", { timeout: 5000 });
  await page.waitForSelector(".mpAbPill:not(:disabled)", { timeout: 5000 });

  // Point A at 00:12
  await emitNativePlayerState(page, 12_000);
  await page.click(".mpAbPill");
  await page.waitForSelector(".mpAbBadge.isPending", { timeout: 4000 });
  const pendingState = await page.evaluate(() => ({
    badgeText: (document.querySelector(".mpAbBadge")?.textContent || "").trim(),
    hasMarkerA: Boolean(document.querySelector(".mpLoopMarker.isA")),
    pressed: document.querySelector(".mpAbPill")?.getAttribute("aria-pressed"),
  }));
  assert.match(pendingState.badgeText, /A\s+0?0:12/, `Pending A-B badge must show point A (got: ${pendingState.badgeText})`);
  assert.equal(pendingState.hasMarkerA, true, "Seek bar must render A-point marker");
  assert.equal(pendingState.pressed, "mixed", 'Pending A-B pill must expose aria-pressed="mixed"');

  // Point B at 00:42
  await emitNativePlayerState(page, 42_000);
  await page.click(".mpAbPill");
  await page.waitForSelector(".mpAbBadge.isActive", { timeout: 4000 });
  const activeState = await page.evaluate(() => ({
    badgeText: (document.querySelector(".mpAbBadge")?.textContent || "").trim(),
    hasRange: Boolean(document.querySelector(".mpLoopRange")),
    hasMarkerA: Boolean(document.querySelector(".mpLoopMarker.isA")),
    hasMarkerB: Boolean(document.querySelector(".mpLoopMarker.isB")),
    pressed: document.querySelector(".mpAbPill")?.getAttribute("aria-pressed"),
  }));
  assert.match(activeState.badgeText, /A-B\s+0?0:12\s+[–-]\s+0?0:42/, `Active A-B badge must display range (got: ${activeState.badgeText})`);
  assert.equal(activeState.hasRange, true, "Seek bar must render .mpLoopRange highlight");
  assert.equal(activeState.hasMarkerA, true, "Seek bar must render .mpLoopMarker.isA");
  assert.equal(activeState.hasMarkerB, true, "Seek bar must render .mpLoopMarker.isB");
  assert.equal(activeState.pressed, "true", 'Active A-B pill must expose aria-pressed="true"');

  await assertNoHorizontalOverflow(page, [".mpOverlay", ".mpDock", ".mpAbBadge"], "player-ab-390-dark");
  if (showcaseDir) {
    await page.screenshot({ path: join(showcaseDir, "mobile-media-search-and-ab-dark.png") });
  }

  // Verify playback past point B loops back to point A (12000ms).
  await page.evaluate(() => { window.nativePlayerSeeks = []; });
  await new Promise(resolve => setTimeout(resolve, 380));
  await emitNativePlayerState(page, 42_500);
  await page.waitForFunction(
    () => (window.nativePlayerSeeks || []).some(ms => Math.abs(ms - 12_000) < 250),
    { timeout: 4000 },
  );

  // Cycle 3rd click -> clears A-B loop cleanly.
  await page.click(".mpAbPill");
  await page.waitForSelector(".mpAbBadge", { hidden: true, timeout: 4000 });
  assert.equal(await page.$(".mpLoopRange"), null, "Clearing A-B loop must remove .mpLoopRange");

  // Exit Player.
  await clickButtonIn(page, ".mpTopBar", "返回", "Close Media Player");
  await page.waitForSelector(".mpOverlay", { hidden: true, timeout: 5000 });
}

async function checkResponsiveMatrix(page) {
  for (const vp of VIEWPORTS) {
    await page.setViewport({ width: vp.width, height: vp.height, deviceScaleFactor: vp.deviceScaleFactor });
    for (const theme of ["light", "dark"]) {
      const tag = `${vp.tag}-${theme}`;
      await setTheme(page, theme);
      await ensureTasksAllTab(page);
      await dismissToast(page);

      // 1. QuickSpeedSheet
      await page.click(".topBar .speedPill");
      await page.waitForSelector('.wsQuickSpeedSheet[data-state="open"]', { timeout: 5000 });
      await page.waitForSelector(".wsSpeedPresetGrid .wsSpeedChip", { timeout: 5000 });
      await assertNoHorizontalOverflow(
        page,
        [".wsQuickSpeedSheet", ".wsSpeedPresetGrid", ".wsConcurrentRow"],
        `matrix-quick-speed-${tag}`,
      );
      await closeSheetIfOpen(page);

      // 2. Composer cURL badge
      await openComposer(page);
      await setControlledInput(page, "#composer-url-input", SAMPLE_CURL);
      await page.waitForSelector(".composerSmartBadge", { timeout: 5000 });
      await assertNoHorizontalOverflow(
        page,
        [".sheet.composerDialog", ".composerSmartBar"],
        `matrix-composer-curl-${tag}`,
      );
      await closeSheetIfOpen(page);

      // 3. TaskDetail Checksum Comparator
      await openTaskDetailByName(page, "航拍城市夜景-4K.mp4");
      await clickButtonIn(page, ".taskDetailSheet", /比对校验值/, "Expand checksum comparator in matrix");
      await setControlledInput(page, ".checksumCompareInput", SAMPLE_SHA256);
      await page.waitForSelector(".checksumStatusPill.isMatched", { timeout: 4000 });
      await assertNoHorizontalOverflow(
        page,
        [".taskDetailSheet", ".checksumCompareBox"],
        `matrix-checksum-${tag}`,
      );
      await closeSheetIfOpen(page);

      // 4. Multi-select BatchTagSheet
      await selectTasksInMultiSelect(page, ["Maobu-Release-2026.iso", "极简播客-EP42.flac"]);
      await clickButtonIn(page, ".selectBarHeader", "标签", "Open BatchTagSheet in matrix");
      await page.waitForSelector('.wsBatchTagSheet[data-state="open"]', { timeout: 5000 });
      await assertNoHorizontalOverflow(
        page,
        [".wsBatchTagSheet", ".wsBatchTagChips"],
        `matrix-batch-tag-${tag}`,
      );
      await closeSheetIfOpen(page);
      await clickButtonIn(page, ".selectBarHeader", "结束多选", "Exit multi-select in matrix");
      await page.waitForSelector(".selectBar", { hidden: true, timeout: 4000 });

      // 5. Media Library Search + Player A-B badge
      await clickButtonIn(page, ".bottomNav", "媒体库", "Media tab in matrix");
      await page.waitForSelector(".mlRoot .mediaSearch input", { timeout: 5000 });
      await setControlledInput(page, ".mediaSearch input", "cinema.maobu.test");
      await page.waitForSelector(".mlSearchCount", { timeout: 4000 });
      await assertNoHorizontalOverflow(page, [".mlRoot", ".mlBar", ".mediaSearch"], `matrix-media-search-${tag}`);
      await clickButtonIn(page, ".mediaSearch", "清空媒体搜索", "Clear media search in matrix");
      await page.waitForSelector(".mlSearchCount", { hidden: true, timeout: 4000 });
    }
  }
}

export async function checkMobileRound3Showcase(page, baseUrl, options = {}) {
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
    window.__r3CspViolations = [];
    window.__r3CspHandler = e => {
      window.__r3CspViolations.push(`${e.violatedDirective}:${e.blockedURI || ""}`);
    };
    document.addEventListener("securitypolicyviolation", window.__r3CspHandler);
  });

  try {
    if (baseUrl && !page.url().startsWith(baseUrl)) {
      await page.goto(baseUrl);
    }
    await closeSheetIfOpen(page);
    await dismissToast(page);
    await seedRound3Fixtures(page);

    // 1. Composer cURL Auto-Parser + Mixed-Text Extractor + Immediate Unmount (Dark showcase)
    await checkComposerCurlAndMixedText(page, showcaseDir);

    // 2. Interactive Checksum Comparator in TaskDetail (Light showcase)
    await checkChecksumComparator(page, showcaseDir);

    // 3. 1-Tap Global QuickSpeedSheet + BatchActionsDialog tile (Light showcase)
    await checkQuickSpeedSheet(page, showcaseDir);

    // 4. Multi-Select BatchTagSheet tri-state + inline tag creation + apply (Dark showcase)
    await checkBatchTagSheet(page, showcaseDir);

    // 5. Media Library Search & Player A-B Loop (Dark showcase)
    await checkMediaSearchAndAbLoop(page, showcaseDir);

    // 6. Full 320 / 360 / 390 x Light / Dark zero-overflow responsive matrix
    await checkResponsiveMatrix(page);

    const cspViolations = await page.evaluate(() => window.__r3CspViolations || []);
    assert.deepEqual(consoleErrors, [], `Console errors during Round 3 checks: ${consoleErrors.join("; ")}`);
    assert.deepEqual(pageErrors, [], `Page errors during Round 3 checks: ${pageErrors.join("; ")}`);
    assert.deepEqual(cspViolations, [], `CSP violations during Round 3 checks: ${cspViolations.join("; ")}`);
  } finally {
    page.off("console", onConsole);
    page.off("pageerror", onPageError);
    await page.evaluate(() => {
      window.mockNativePlayer = false;
      if (window.__r3CspHandler) {
        document.removeEventListener("securitypolicyviolation", window.__r3CspHandler);
        delete window.__r3CspHandler;
      }
      delete window.__r3CspViolations;
    }).catch(() => {});
    await closeSheetIfOpen(page).catch(() => {});
    await setTheme(page, "light").catch(() => {});
    await page.setViewport(originalViewport).catch(() => {});
    await ensureTasksAllTab(page).catch(() => {});
  }
}
