import assert from "node:assert/strict";
import { join } from "node:path";

export async function checkWorkspaceLanguage({ page, click, has, out }) {
  const originalViewport = page.viewport();
  await click("下载设置");
  const languageSelect = value => `select[aria-label="${value}"]`;
  const chinese = languageSelect("界面语言");
  const english = languageSelect("App language");
  await page.waitForSelector(chinese);
  assert.equal(await page.$eval(chinese, select => select.value), "zh-CN");
  await click("跟随系统");

  await page.evaluate(() => { window.failLanguageSave = true; });
  await page.select(chinese, "en");
  await has("界面语言暂时无法保存");
  assert.equal(await page.$eval(chinese, select => select.value), "zh-CN");
  assert.equal(await page.$eval("html", doc => doc.lang), "zh-CN");
  await page.evaluate(() => { window.failLanguageSave = false; });
  const originalHeading = await page.$(".topBrand h1");
  await page.select(chinese, "en");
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
  await has("Filter and sort");
  await click("File name");
  await page.type('input[aria-label="View name"]', "中文收藏");
  await click("Save view");
  await has("Saved view “中文收藏”");
  const saved = await page.evaluate(() => window.phase4Calls.findLast(call => call.name === "中文收藏"));
  assert.equal(saved.filter.sort, "文件名", "An English label must keep the stored sort identifier");
  await page.evaluate(() => document.querySelector(".toast")?.click());

  await page.setViewport({ width: 320, height: 568, deviceScaleFactor: 1.25 });
  for (const theme of ["light", "dark"]) {
    await page.emulateMediaFeatures([{ name: "prefers-color-scheme", value: theme }]);
    assert.equal(await page.$eval("html", doc => doc.dataset.theme), undefined);
    await page.waitForFunction(() => {
      const body = document.querySelector(".sheetBody");
      return body && body.scrollWidth <= body.clientWidth + 1;
    });
    await page.screenshot({ path: join(out, `filters-en-${theme}-320.png`) });
  }
  await click("Close");
  await page.waitForSelector(".sheet", { hidden: true });
  await click("Batch actions");
  await has("Export all links (2)");
  await click("Close");
  await page.waitForSelector(".sheet", { hidden: true });

  await page.reload();
  await page.waitForSelector('html[lang="en"]');
  await has("No downloads yet");
  await click("Download settings");
  await page.waitForSelector(english);
  assert.equal(await page.$eval(english, select => select.value), "en");
  await page.select(english, "zh-CN");
  await page.waitForSelector('html[lang="zh-CN"]');
  await page.waitForSelector(chinese);
  await page.setViewport(originalViewport);
}
