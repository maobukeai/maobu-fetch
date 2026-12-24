import assert from "node:assert/strict";
import { setTimeout as wait } from "node:timers/promises";

const section = ".taskDetailSheet .btFilesSection";
const progress = `${section} .btPreviewChoice:first-child progress`;
const secondCheckbox = `${section} .btPreviewChoice:nth-child(2) input`;
const mb = 1024 * 1024;
const labels = {
  "zh-CN": { info: "信息与操作", progress: "进度与分片", verified: "已校验", stale: "暂时无法刷新文件进度", retry: "刷新种子文件" },
  en: { info: "Info and actions", progress: "Progress and segments", verified: "verified", stale: "Could not refresh file progress", retry: "Refresh torrent files" },
};

export async function checkBtFileProgress({ page, locale = "zh-CN" }) {
  const text = labels[locale];
  const title = "bt-file-verified-progress-fixture";
  const hash = "0123456789abcdef0123456789abcdef01234567";
  const fixture = {
    id: "bt-file-verified-progress", file_name: title, status: "downloading", task_kind: "bt",
    url: `magnet:?xt=urn:btih:${hash}`, source: "mobile", total_bytes: 2 * mb,
    downloaded_bytes: mb / 4, speed: 512_000, created_at: Date.now(),
    bt_meta: { info_hash: hash, selected_files: [1, 2], metadata_ready: true },
  };
  const initialRows = [
    { index: 1, path: `season/${"AlwaysLongFilename".repeat(7)}.mp4`, length_bytes: mb, downloaded_bytes: mb / 4, selected: true },
    { index: 2, path: "docs/readme.txt", length_bytes: mb, downloaded_bytes: 0, selected: true },
    { index: 3, path: "docs/metadata-pending.txt", length_bytes: 8, selected: false },
  ];
  await page.evaluate(({ taskId, initialRows }) => {
    const original = window.Maobu.request;
    const mock = { calls: [], rows: initialRows, hold: false, fail: false };
    mock.restore = () => { window.Maobu.request = original; delete window.btFileProgressFixture; };
    window.btFileProgressFixture = mock;
    window.Maobu.request = function(id, name, input) {
      if (name !== "bt_task_files" || JSON.parse(input).id !== taskId) return original.call(this, id, name, input);
      mock.calls.push(performance.now());
      const snapshot = mock.rows.map(row => ({ ...row }));
      const reply = () => window.maobuReply(id, mock.fail ? { ok: false, error: "Fixture read failure" } : { ok: true, value: snapshot });
      if (mock.hold) { mock.hold = false; mock.release = reply; }
      else reply();
    };
  }, { taskId: fixture.id, initialRows });
  const publish = (downloaded_bytes, patch = {}) => page.evaluate(task =>
    window.maobuEvents([{ name: "task-updated", payload: { task } }]), { ...fixture, downloaded_bytes, ...patch });
  const setReading = (downloaded, extra = {}) => page.evaluate(({ downloaded, extra }) => {
    const mock = window.btFileProgressFixture;
    mock.rows[0].downloaded_bytes = downloaded;
    Object.assign(mock, extra);
  }, { downloaded, extra });
  const waitForProgress = (bytes, percent) => page.waitForFunction((selector, bytes, percent, verified) => {
    const bar = document.querySelector(selector);
    return bar?.value === bytes && bar.getAttribute("aria-valuetext").includes(verified)
      && bar.getAttribute("aria-valuetext").includes(`${percent}%`);
  }, {}, progress, bytes, percent, text.verified);
  const reads = () => page.evaluate(() => window.btFileProgressFixture.calls);
  const openTab = label => page.locator(`.taskDetailSheet [role="tab"][aria-label="${label}"]`).click();
  const closeSheet = async () => {
    const close = await page.$(".taskDetailSheet .sheetClose");
    if (close) await close.click();
    await page.waitForSelector(".taskDetailSheet", { hidden: true });
  };
  const viewport = page.viewport();
  const scheme = await page.evaluate(() => matchMedia("(prefers-color-scheme: dark)").matches ? "dark" : "light");

  try {
    await publish(fixture.downloaded_bytes);
    await page.waitForFunction(title => [...document.querySelectorAll(".taskMain .taskTitle")].some(node => node.textContent === title), {}, title);
    await page.evaluate(title => [...document.querySelectorAll(".taskMain .taskTitle")].find(node => node.textContent === title).closest("button").click(), title);
    await waitForProgress(mb / 4, 25);
    assert.equal(await page.$(`${section} .btPreviewChoice:nth-child(3) progress`), null);
    await page.locator(secondCheckbox).click();

    await setReading(mb / 2);
    for (const extra of [10, 20, 30]) await publish(mb / 2 + extra);
    await waitForProgress(mb / 2, 50);
    const calls = await reads();
    assert.equal(calls.length, 2, "Progress events coalesce into one additional file read");
    assert(calls[1] - calls[0] >= 850, "Reads are throttled");
    assert.equal(await page.$eval(secondCheckbox, checkbox => checkbox.checked), false);

    await page.setViewport({ width: 320, height: 568, deviceScaleFactor: 1.25 });
    for (const color of ["light", "dark"]) {
      await page.emulateMediaFeatures([{ name: "prefers-color-scheme", value: color }]);
      for (const selector of [".taskDetailSheet .sheetBody", `${section} .choices`, `${section} .btPreviewChoice`]) {
        const [scroll, client] = await page.$eval(selector, node => [node.scrollWidth, node.clientWidth]);
        assert(scroll <= client + 1, `${locale} ${color} ${selector} overflows ${client}px with ${scroll}px`);
      }
    }

    await setReading(3 * mb / 4, { hold: true });
    await publish(3 * mb / 4);
    await page.waitForFunction(() => typeof window.btFileProgressFixture.release === "function");
    await page.locator(`${section} summary`).click();
    await page.waitForSelector(`${section}:not([open])`);
    const collapsedReads = (await reads()).length;
    await page.evaluate(() => { window.btFileProgressFixture.release(); });
    await publish(7 * mb / 8);
    await wait(1000);
    assert.equal((await reads()).length, collapsedReads, "Collapsed files do not read in response to progress");
    assert.equal(await page.$eval(progress, bar => bar.value), mb / 2, "A late read cannot replace the last visible snapshot");

    await setReading(7 * mb / 8);
    await page.$eval(`${section} summary`, summary => summary.focus());
    await page.keyboard.press("Enter");
    await page.waitForSelector(`${section}[open]`);
    await waitForProgress(7 * mb / 8, 87);
    assert.equal((await reads()).length, collapsedReads + 1, "Reopening refreshes the file progress once");
    assert.equal(await page.$eval(secondCheckbox, checkbox => checkbox.checked), false);
    await openTab(text.info);
    await publish(9 * mb / 10);
    await wait(1000);
    assert.equal((await reads()).length, collapsedReads + 1, "The Info tab does not fetch BT file progress");

    await setReading(mb - 1, { fail: true });
    await openTab(text.progress);
    await page.waitForFunction((selector, value) => document.querySelector(selector)?.innerText.includes(value), {}, section, text.stale);
    await waitForProgress(7 * mb / 8, 87);
    await setReading(mb - 1, { fail: false });
    assert.equal(await page.$eval(`${section} .tools button`, button => button.textContent), text.retry);
    await page.locator(`${section} .tools button`).click();
    await waitForProgress(mb - 1, 99);
    const refreshedReads = (await reads()).length;
    assert.equal(refreshedReads, collapsedReads + 3, "Opening the Progress tab and retrying each read once");

    await closeSheet();
    await publish(mb);
    await wait(1000);
    assert.equal((await reads()).length, refreshedReads, "Closed details do not poll");
  } finally {
    await closeSheet();
    await page.evaluate(id => {
      window.maobuEvents([{ name: "task-removed", payload: id }]);
      window.btFileProgressFixture.restore();
    }, fixture.id);
    await page.setViewport(viewport);
    await page.emulateMediaFeatures([{ name: "prefers-color-scheme", value: scheme }]);
  }
}
