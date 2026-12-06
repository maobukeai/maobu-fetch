import assert from "node:assert/strict";

export async function checkMobileUpgrades({ page, click, has }) {
  const validLanKey = "ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijk012345";
  const validLanUri = `maobu-lan://v1?addr=192.168.1.10:54321&k=${validLanKey}`;

  // 1. Composer auto-passcode detection: prefill, manual-edit preservation, link switch refresh
  await page.evaluate(() => {
    window.maobuIncoming({
      text: "链接：https://pan.baidu.com/s/1AbCdEfGhIjK 提取码：8x9y --来自百度网盘",
    });
  });
  await has("已自动识别提取码");
  assert.equal(await page.$eval("#composer-passcode-input", input => input.value), "8x9y");

  // Manual override should not be clobbered when editing text with the same primary link
  await page.locator("#composer-passcode-input").fill("zz99");
  assert.equal(await page.$(".composerAutoBadge"), null);
  await page.locator("#composer-url-input").fill("链接：https://pan.baidu.com/s/1AbCdEfGhIjK 提取码：8x9y 补充备注");
  assert.equal(await page.$eval("#composer-passcode-input", input => input.value), "zz99");

  // Switching to a different cloud share link refreshes the passcode and badge
  await page.locator("#composer-url-input").fill("蓝奏云分享：https://demo.ilanzou.com/b0123456?p=ab34");
  await has("已自动识别提取码");
  assert.equal(await page.$eval("#composer-passcode-input", input => input.value), "ab34");

  // Switching to a public link without passcode clears stale passcode
  await page.locator("#composer-url-input").fill("https://www.123592.com/s/public-demo");
  assert.equal(await page.$eval("#composer-passcode-input", input => input.value), "");
  // Verify dark-theme contrast on Composer textarea even when system prefers light
  const prevThemeState = await page.evaluate(() => ({
    theme: document.documentElement.dataset.theme || "",
    scheme: document.documentElement.style.colorScheme || "",
  }));
  await page.evaluate(() => {
    document.documentElement.style.removeProperty("color-scheme");
    document.documentElement.dataset.theme = "dark";
  });
  const darkComposerStyle = await page.$eval("#composer-url-input", el => {
    const cs = getComputedStyle(el);
    return { bg: cs.backgroundColor, color: cs.color, scheme: getComputedStyle(document.documentElement).colorScheme };
  });
  assert.equal(darkComposerStyle.bg, "rgb(14, 16, 20)", "Composer textarea uses dark --page background in dark theme");
  assert.equal(darkComposerStyle.scheme, "dark", "Explicit dark theme sets color-scheme: dark");
  await page.evaluate(({ theme, scheme }) => {
    if (theme) document.documentElement.dataset.theme = theme;
    else delete document.documentElement.dataset.theme;
    if (scheme) document.documentElement.style.colorScheme = scheme;
    else document.documentElement.style.removeProperty("color-scheme");
  }, prevThemeState);
  await click("关闭");
  await page.waitForSelector(".sheet", { hidden: true });

  // 2. Upgraded MediaPicker: multi-image batch controls + multi-episode quick actions (15 episodes)
  await page.evaluate(() => {
    window.maobuIncoming({ text: "https://www.douyin.com/note/gallery" });
  });
  await click("画质与选集");
  await has("已选 3 / 3 项");
  assert.equal(await page.$(".mediaPicker select"), null, "MediaPicker should not render raw native <select>");
  await click("仅选首个");
  await has("已选 1 / 3 项");
  await click("反选");
  await has("已选 2 / 3 项");
  await click("全选");
  await has("已选 3 / 3 项");
  await click("关闭");
  await page.waitForSelector(".sheet", { hidden: true });

  await page.evaluate(() => {
    window.maobuIncoming({ text: "https://www.bilibili.com/video/BV1multiCourse15" });
  });
  await click("画质与选集");
  await has("测试课程合集（15 集）");
  assert.equal(await page.$(".mediaPicker select"), null);
  await click("前 10 集");
  await has("已选 10 / 15");
  await click("仅选当前");
  await has("已选 1 / 15");
  await click("反选");
  await has("已选 14 / 15");
  await click("全选");
  await has("已选 15 / 15");
  await page.setViewport({ width: 360, height: 740, deviceScaleFactor: 2 });
  assert.equal(
    await page.$eval(".composerDialog .sheetBody", el => el.scrollWidth <= el.clientWidth + 1),
    true,
    "Upgraded MediaPicker must not horizontally overflow at 360px",
  );
  await click("关闭");
  await page.waitForSelector(".sheet", { hidden: true });

  // 3. TaskSelectionBar "投递电脑" + 360px layout fit + LanDropSheet auto-send after QR scan & text extraction
  await page.evaluate(() => {
    const now = Date.now();
    window.maobuEvents([{
      name: "snapshot",
      payload: [
        {
          id: "http-seg", file_name: "Linux-2026-ARM64.iso", status: "paused", task_kind: "http",
          url: "https://mirror.example.org/linux.iso", source: "mobile", created_at: now,
          downloaded_bytes: 512, total_bytes: 1024, speed: 0, connection_count: 4,
        },
        {
          id: "done-vid", file_name: "航拍城市夜景-4K.mp4", status: "completed", task_kind: "http",
          url: "https://media.example.org/city-4k.mp4", source: "mobile", created_at: now - 1000,
          completed_at: now, downloaded_bytes: 2048, total_bytes: 2048, speed: 0, connection_count: 4,
          checksum_sha256: "0123456789abcdef".repeat(4),
          expected_checksum: "sha256:" + "0123456789abcdef".repeat(4),
        },
        {
          id: "bt-magnet-src", file_name: "开源镜像.iso", status: "paused", task_kind: "bt",
          url: "magnet:?xt=urn:btmh:1220" + "12345678".repeat(8) + "&dn=Mirror_(v2).iso",
          source: "mobile", created_at: now - 2000, downloaded_bytes: 0, total_bytes: 4096, speed: 0,
          connection_count: 0, bt_meta: { metadata_ready: true, info_hash: "a".repeat(40) },
        },
      ],
    }]);
  });
  await page.waitForSelector(".taskRow");
  await click("选择多个任务");
  await click("全选可见");
  assert.equal(await page.$eval(".selectBar", bar => bar.scrollWidth <= bar.clientWidth), true);
  assert.equal(
    await page.$$eval(".selectActions button", buttons => buttons.length === 3 && buttons.every(b => b.getBoundingClientRect().width > 36)),
    true,
    "All 3 primary capsule selection buttons fit cleanly at 360px",
  );

  // Tap "⋯ -> 投递电脑" -> opens LanDropSheet send tab with 2 exported links + count badge
  await page.evaluate(uri => { window.mockLanScanUri = uri; }, validLanUri);
  await click("更多已选操作");
  await click("投递所选链接到电脑");
  await has("局域网传链接");
  await has("已识别 2 条有效链接");

  // Scanning QR on Send tab with queued links shows connected banner and auto-pushes!
  const pushesBefore = await page.evaluate(() => (window.lanDropCalls || []).filter(c => c.name === "lan_drop_push").length);
  await click("扫码连接电脑");
  await has("已连接电脑 · 192.168.1.10:54321");
  await has("已发送 2 条链接至电脑「桌面工作站」");
  assert.equal(
    await page.evaluate(() => (window.lanDropCalls || []).filter(c => c.name === "lan_drop_push").length),
    pushesBefore + 1,
  );

  // Pasting messy share text with balanced parens + BT v2 magnet updates live link count
  const btmh = "magnet:?xt=urn:btmh:1220" + "abcdef01".repeat(8) + "&dn=Demo_(v2).iso";
  await page.$eval("#lan-send-textarea", (el, next) => {
    Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, "value").set.call(el, next);
    el.dispatchEvent(new Event("input", { bubbles: true }));
  }, `推荐下载：https://example.com/movie_(1080p).mp4（高清），以及 ${btmh}！`);
  await has("已识别 2 条有效链接");
  await click("发送到电脑");
  await page.waitForFunction(
    expected => (window.lanDropCalls || []).filter(c => c.name === "lan_drop_push").length === expected,
    {},
    pushesBefore + 2,
  );
  const lastPushLinks = await page.evaluate(() => (window.lanDropCalls || []).filter(c => c.name === "lan_drop_push").at(-1)?.links);
  assert.deepEqual(lastPushLinks, ["https://example.com/movie_(1080p).mp4", btmh]);
  await click("关闭");
  await page.waitForSelector(".sheet", { hidden: true });

  // Reject invalid protocol version maobu-lan://v2 in fallback parser
  await page.evaluate(key => window.maobuIncoming({ lanDrop: `maobu-lan://v2?addr=192.168.1.10:54321&k=${key}` }), validLanKey);
  await has("局域网传链接");
  assert.equal(await page.$(".lanConnectedBanner"), null, "v2 URI must not be accepted as connected");
  await click("关闭");
  await page.waitForSelector(".sheet", { hidden: true });

  // 4. TaskDetail: completed checksum click-to-copy + toast + non-transparent sticky footer + BT magnet source row
  await page.evaluate(() => {
    [...document.querySelectorAll(".taskMain")].find(b => b.innerText.includes("航拍城市夜景-4K.mp4")).click();
  });
  await page.waitForSelector(".checksumDigestBox");
  await has("校验一致");
  const footerBg = await page.$eval(".detailFooterWrap", el => getComputedStyle(el).backgroundColor);
  assert.notEqual(footerBg, "rgba(0, 0, 0, 0)", "Sticky TaskDetail footer must have an opaque theme background");
  await page.click(".checksumDigestBox");
  await has("已复制 SHA-256");
  await has("已复制");
  await click("关闭");
  await page.waitForSelector(".sheet", { hidden: true });

  // BT magnet task shows source row with copy & send-to-desktop actions
  await page.evaluate(() => {
    [...document.querySelectorAll(".taskMain")].find(b => b.innerText.includes("开源镜像.iso")).click();
  });
  await click("信息与操作");
  await has("磁力链接（BT）");
  assert.notEqual(await page.$('button[aria-label="复制链接"]'), null);
  assert.notEqual(await page.$('button[aria-label="发给电脑"]'), null);
  await click("关闭");
  await page.waitForSelector(".sheet", { hidden: true });

  await page.setViewport({ width: 390, height: 844, deviceScaleFactor: 2 });
}
