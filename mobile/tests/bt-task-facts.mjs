import assert from "node:assert/strict";

const labels = {
  "zh-CN": {
    info: "信息与操作", hash: "种子信息哈希", copy: "复制种子信息哈希",
    seedingState: "做种状态", seeding: "做种中", notSeeding: "未做种", uploaded: "累计上传", ratio: "分享率",
  },
  en: {
    info: "Info and actions", hash: "Info hash", copy: "Copy info hash",
    seedingState: "Seeding status", seeding: "Seeding", notSeeding: "Not seeding", uploaded: "Total uploaded", ratio: "Share ratio",
  },
};

export async function checkBtTaskFacts({ page, locale = "zh-CN" }) {
  const text = labels[locale];
  const title = "bt-task-facts-fixture.bin";
  const hash = "0123456789abcdef0123456789abcdef01234567";
  const mb = 1024 * 1024;
  const fixture = {
    id: "fixture-bt-task-facts", file_name: title, status: "completed", task_kind: "bt",
    url: `magnet:?xt=urn:btih:${hash}`, source: "mobile", total_bytes: 100 * mb,
    downloaded_bytes: 100 * mb, speed: 0, created_at: Date.now(),
    bt_meta: { info_hash: hash, selected_files: [], metadata_ready: true, seeding_requested: true, uploaded_bytes: 75 * mb },
  };
  const setTask = task => page.evaluate(task => window.maobuEvents([{ name: "task-updated", payload: { task } }]), task);
  const waitForFacts = entries => page.waitForFunction(entries => {
    const pairs = Array.from(document.querySelectorAll(".taskDetailSheet .facts dt"), label =>
      [label.textContent, label.nextElementSibling?.textContent]);
    return entries.every(([label, value]) => pairs.some(([key, content]) => key === label && content === value));
  }, {}, entries);
  const originalViewport = page.viewport();
  const originalScheme = await page.evaluate(() => matchMedia("(prefers-color-scheme: dark)").matches ? "dark" : "light");

  try {
    await setTask(fixture);
    await page.waitForFunction(title => Array.from(document.querySelectorAll(".taskMain .taskTitle"))
      .some(label => label.textContent === title), {}, title);
    await page.evaluate(title => Array.from(document.querySelectorAll(".taskMain .taskTitle"))
      .find(label => label.textContent === title).closest("button").click(), title);
    await page.locator(`.taskDetailSheet [role="tab"][aria-label="${text.info}"]`).click();
    await waitForFacts([[text.seedingState, text.notSeeding], [text.uploaded, "75.0 MB"], [text.ratio, "0.75"]]);

    const copy = `.taskDetailSheet .btTaskHashRow button[aria-label="${text.copy}"]`;
    assert.equal(await page.$eval(".btTaskHashRow .hash", element => element.textContent), hash);
    await page.setViewport({ width: 320, height: 568, deviceScaleFactor: 1.25 });
    for (const scheme of ["light", "dark"]) {
      await page.emulateMediaFeatures([{ name: "prefers-color-scheme", value: scheme }]);
      assert.equal(await page.$$eval(".taskDetailSheet .sheetBody, .btTaskHashRow, .btTaskHashRow .factAction", rows =>
        rows.length === 3 && rows.every(row => row.scrollWidth <= row.clientWidth + 1)), true);
    }
    const copiedCount = await page.evaluate(() => window.copiedTexts.length);
    await page.locator(copy).click();
    await page.waitForFunction(count => window.copiedTexts.length === count + 1, {}, copiedCount);
    assert.deepEqual(await page.evaluate(() => window.copiedTexts.at(-1)), { label: text.hash, text: hash });

    const runtime = { num_peers: 1, num_seeds: 1, upload_speed: mb, fetching_metadata: false, uploaded_bytes: 120 * mb, seeding: true };
    await setTask({ ...fixture, bt_runtime: runtime });
    await waitForFacts([[text.seedingState, text.seeding], [text.uploaded, "120.0 MB"], [text.ratio, "1.20"]]);
    await setTask({ ...fixture, status: "paused", total_bytes: 0, downloaded_bytes: 0,
      bt_runtime: { ...runtime, uploaded_bytes: 0, upload_speed: 0, seeding: false } });
    await waitForFacts([[text.seedingState, text.notSeeding], [text.uploaded, "75.0 MB"], [text.ratio, "—"]]);
    await setTask({ ...fixture, bt_meta: { ...fixture.bt_meta, uploaded_bytes: undefined } });
    await waitForFacts([[text.uploaded, "—"], [text.ratio, "—"]]);
    await setTask({ ...fixture, bt_meta: { ...fixture.bt_meta, info_hash: "", uploaded_bytes: 0 } });
    await waitForFacts([[text.uploaded, "0 B"], [text.ratio, "0.00"]]);
    assert.equal(await page.$(copy), null);
  } finally {
    const close = await page.$(".taskDetailSheet .sheetClose");
    if (close) await close.click();
    await page.evaluate(id => window.maobuEvents([{ name: "task-removed", payload: id }]), fixture.id);
    await page.waitForSelector(".taskDetailSheet", { hidden: true });
    await page.setViewport(originalViewport);
    await page.emulateMediaFeatures([{ name: "prefers-color-scheme", value: originalScheme }]);
  }
}
