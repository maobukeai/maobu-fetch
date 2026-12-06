import assert from "node:assert/strict";
import { join } from "node:path";
import { getSelectValue, pickSelect } from "./select-helper.mjs";

export async function checkWorkspaceLanguage({ page, click, has, out }) {
  const originalViewport = page.viewport();
  await click("下载设置");
  const languageSelect = value => `[role="combobox"][aria-label="${value}"]`;
  const chinese = languageSelect("界面语言");
  const english = languageSelect("App language");
  await page.waitForSelector(chinese);
  assert.equal(await getSelectValue(page, chinese), "zh-CN");
  await click("跟随系统");

  await page.evaluate(() => { window.failLanguageSave = true; });
  await pickSelect(page, chinese, "en");
  await has("界面语言暂时无法保存");
  assert.equal(await getSelectValue(page, chinese), "zh-CN");
  assert.equal(await page.$eval("html", doc => doc.lang), "zh-CN");
  await page.evaluate(() => { window.failLanguageSave = false; });
  const originalHeading = await page.$(".topBrand h1");
  await pickSelect(page, chinese, "en");
  await page.waitForSelector(english);
  await page.waitForSelector('html[lang="en"]');
  await has("App language updated");
  assert.equal(await originalHeading.evaluate(heading => heading.isConnected), false,
    "Replace the heading node so older Android WebViews refresh its accessibility text");
  await originalHeading.dispose();
  assert.deepEqual(await page.evaluate(() => window.lastSavedSettings), { language: "en" });
  await click("Download tasks");

  await page.evaluate(() => {
    const fixtures = ["z-last.bin", "甲文件.bin"].map((file_name, index) => ({
      id: `locale-test-${index}`, file_name, url: `https://example.org/${index}.bin`, source: "mobile",
      status: "paused", task_kind: "http", total_bytes: 2000, downloaded_bytes: 0,
      speed: 0, created_at: Date.now() - index, connection_count: 1, segments: [],
    }));
    window.maobuEvents([{ name: "snapshot", payload: fixtures }]);
  });
  await click("All");
  await has("甲文件.bin");
  await click("Sort and filter");
  await page.waitForSelector(".inlineFilterDrawer");
  assert.equal(await page.$(".sheet"), null, "Inline filter drawer must not open a modal sheet");
  await has("Sort");
  await has("Filter");
  await click("File name");
  assert.equal(await page.$eval('.inlineFilterDrawer button[aria-label="File name"]', b => b.getAttribute("aria-pressed")), "true");
  assert.equal(await page.$eval('.inlineFilterDrawer button[aria-label="File name"]', b => b.textContent.trim()), "Name ↑");
  assert.deepEqual(await page.$$eval(".taskTitle", titles => titles.map(t => t.textContent)), ["甲文件.bin", "z-last.bin"]);
  await click("File name");
  assert.equal(await page.$eval('.inlineFilterDrawer button[aria-label="File name"]', b => b.textContent.trim()), "Name ↓");
  assert.deepEqual(await page.$$eval(".taskTitle", titles => titles.map(t => t.textContent)), ["z-last.bin", "甲文件.bin"]);

  await page.setViewport({ width: 320, height: 568, deviceScaleFactor: 1.25 });
  for (const theme of ["light", "dark"]) {
    await page.emulateMediaFeatures([{ name: "prefers-color-scheme", value: theme }]);
    assert.equal(await page.$eval("html", doc => doc.dataset.theme), undefined);
    await page.waitForFunction(() => {
      const drawer = document.querySelector(".inlineFilterDrawer");
      return drawer && drawer.scrollWidth <= drawer.clientWidth + 1;
    });
    await page.screenshot({ path: join(out, `filters-en-${theme}-320.png`) });
  }
  await click("Clear filters");
  await click("Sort and filter");
  await page.waitForSelector(".inlineFilterDrawer", { hidden: true });
  await click("Batch actions");
  await page.waitForSelector('.wsBatchDialog[data-state="open"]');
  assert.equal(await page.$(".sheet"), null, "Batch actions menu must not open a modal sheet");
  await has("Export all links");
  await click("Batch actions");
  await page.waitForSelector(".wsBatchDialog", { hidden: true });

  await page.reload();
  await page.waitForSelector('html[lang="en"]');
  await has("No downloads yet");
  await click("Download settings");
  await page.waitForSelector(english);
  assert.equal(await getSelectValue(page, english), "en");
  await pickSelect(page, english, "zh-CN");
  await page.waitForSelector('html[lang="zh-CN"]');
  await page.waitForSelector(chinese);
  await page.setViewport(originalViewport);
}
