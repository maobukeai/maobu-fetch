import assert from "node:assert/strict";

const labels = {
  "zh-CN": {
    history: "历史（含已取消）", all: "全部", select: "选择多个任务", exit: "结束多选", selectVisible: "全选可见",
    search: "搜索任务", query: "搜索文件名、链接或标签", action: "重新下载", cancel: "取消",
    count: "待重新下载 3 项", empty: "本次确认的任务已不符合重新下载条件", changed: "有 1 项任务已变化",
    warning: "清除临时分片", collision: "重命名、覆盖或跳过", partial: "已处理 1 项，1 项失败",
  },
  en: {
    history: "History, including canceled tasks", all: "All", select: "Select multiple downloads", exit: "Exit selection", selectVisible: "Select visible",
    search: "Search downloads", query: "Search name, link or tag", action: "Redownload", cancel: "Cancel",
    count: "Selected for redownload (3)", empty: "None of the reviewed tasks are still eligible",
    changed: "Changed tasks excluded from this confirmation (1)", warning: "clears temporary parts",
    collision: "rename, overwrite, or skip", partial: "Processed 1 tasks. 1 failed.",
  },
};

const sheet = ".historyRedownloadSheet";
const action = ".selectBar .historySelectionAction";

function taskFixture(key, title, patch = {}) {
  const now = Date.now();
  return {
    id: `recovery-ui-history-batch-${key}`, file_name: title, url: `https://example.test/${key}.bin`,
    task_kind: "http", status: "cancelled", created_at: now, source: "mobile", total_bytes: 4096,
    downloaded_bytes: 1024, speed: 0, priority: 0, collision_policy: "overwrite", ...patch,
  };
}

export async function checkHistoryRedownload({ page, locale = "zh-CN", includeArchivedCompleted = false }) {
  const text = labels[locale];
  const completed = includeArchivedCompleted ? { status: "completed", completed_at: Date.now() - 120 * 86_400_000 } : {};
  const first = taskFixture("first", `history-bulk-${"verylongfilename".repeat(10)}.bin`);
  const second = taskFixture("second", "history-bulk-second.bin", completed);
  const third = taskFixture("third", "history-bulk-third.bin", { task_kind: undefined });
  const hidden = taskFixture("hidden", "filtered-confirmation-fixture.bin");
  const btInfo = { metadata_ready: true, selected_files: [], info_hash: "0123456789abcdef0123456789abcdef01234567" };
  const bt = taskFixture("bt", "history-bulk-torrent.bin", { task_kind: "bt", bt_meta: btInfo });
  const btComplete = taskFixture("bt-done", "history-bulk-torrent-completed.bin", { ...completed, task_kind: "bt", bt_meta: btInfo });
  const telegram = taskFixture("telegram", "history-bulk-protected.bin", { source: "telegram-authorized" });
  const fixtures = [first, second, third, hidden, bt, btComplete, telegram];
  const publish = (...tasks) => page.evaluate(tasks => window.maobuEvents(tasks.map(task => ({ name: "task-updated", payload: { task } }))), tasks);
  const clickButton = (label, scope = "") => page.locator(`${scope} button[aria-label="${label}"]`).click();
  const visibleNames = () => page.$$eval(`${sheet} li`, rows => rows.map(row => row.textContent).sort());
  const waitInSheet = value => page.waitForFunction((sheet, value) => document.querySelector(sheet)?.innerText.includes(value), {}, sheet, value);
  const waitForClose = () => page.waitForSelector(sheet, { hidden: true });
  const cancel = () => page.locator(`${sheet} .historyRedownloadActions button:first-child`).click();
  const confirm = `${sheet} .historyRedownloadActions button:last-child`;
  const mainButton = title => page.waitForFunction(title => Array.from(document.querySelectorAll(".taskMain .taskTitle"))
    .find(label => label.textContent === title)?.closest("button"), {}, title).then(handle => handle.asElement());

  const originalViewport = page.viewport();
  const originalScheme = await page.evaluate(() => matchMedia("(prefers-color-scheme: dark)").matches ? "dark" : "light");
  const offset = await page.evaluate(() => (window.recoveryActions ||= []).length);

  try {
    await publish(...fixtures);
    await clickButton(text.history, ".tabs");
    await clickButton(text.select);
    const hiddenRow = await mainButton(hidden.file_name);
    await hiddenRow.click();
    await hiddenRow.dispose();
    await clickButton(text.search);
    await page.locator(`input[aria-label="${text.query}"]`).fill("history-bulk");
    await page.waitForFunction(title => [...document.querySelectorAll(".taskMain .taskTitle")].every(label => label.textContent !== title), {}, hidden.file_name);
    const selectVisible = '.selectBar button[data-select-toggle="true"]';
    assert.equal(await page.$eval(selectVisible, button => button.getAttribute("aria-label")), text.selectVisible);
    await page.locator(selectVisible).click();
    assert.equal(await page.$eval(action, button => button.innerText.trim()), text.action);
    await page.locator(action).click();
    await waitInSheet(text.count);
    await waitInSheet(text.warning);
    await waitInSheet(text.collision);
    assert.deepEqual(await visibleNames(), [first.file_name, second.file_name, third.file_name].sort());
    assert.equal(await page.evaluate(() => window.recoveryActions.length), offset);

    await page.setViewport({ width: 320, height: 568, deviceScaleFactor: 1.25 });
    for (const scheme of ["light", "dark"]) {
      await page.emulateMediaFeatures([{ name: "prefers-color-scheme", value: scheme }]);
      for (const selector of [sheet, `${sheet} .sheetBody`, `${sheet} .sheetFooter`, ".selectBar .selectActions", action]) {
        const [scroll, client] = await page.$eval(selector, node => [node.scrollWidth, node.clientWidth]);
        assert(scroll <= client + 1, `${locale} ${scheme} ${selector} overflows ${client}px with ${scroll}px`);
      }
    }
    assert.equal(await page.$eval(`${sheet} .historyRedownloadActions button:first-child`, button => button.innerText.trim()), text.cancel);
    await cancel();
    await waitForClose();
    assert.equal(await page.evaluate(() => window.recoveryActions.length), offset);

    await page.locator(action).click();
    await publish(...[first, second, third].map(item => ({ ...item, status: "queued" })));
    await waitInSheet(text.empty);
    assert.equal(await page.$eval(confirm, button => button.disabled), true);
    assert.equal(await page.evaluate(() => window.recoveryActions.length), offset);
    await cancel();
    await waitForClose();

    await publish(first, second, third);
    await page.locator(action).click();
    await waitInSheet(text.count);
    await publish(includeArchivedCompleted ? { ...second, completed_at: second.completed_at + 25_000 } : { ...second, status: "queued" });
    await waitInSheet(text.changed);
    assert.deepEqual(await visibleNames(), [first.file_name, third.file_name].sort());
    await page.evaluate(() => { window.failNextRecovery = true; });
    await page.locator(confirm).click();
    await waitForClose();
    await page.waitForFunction(value => document.querySelector(".toast")?.textContent.includes(value), {}, text.partial);
    assert.deepEqual(await page.evaluate(offset => window.recoveryActions.slice(offset).sort((a, b) => a.id.localeCompare(b.id)), offset), [
      { id: first.id, action: "redownload" }, { id: third.id, action: "redownload" },
    ]);
  } finally {
    if (await page.$(sheet)) await cancel();
    await waitForClose();
    if (await page.$(`.selectBar button[aria-label="${text.exit}"]`)) await clickButton(text.exit, ".selectBar");
    if (await page.$(`.search input[aria-label="${text.query}"]`)) await clickButton(text.search);
    await clickButton(text.all, ".tabs");
    await page.evaluate(({ ids, offset }) => {
      window.maobuEvents(ids.map(id => ({ name: "task-removed", payload: id })));
      window.recoveryActions.length = offset;
      window.failNextRecovery = false;
      document.querySelector(".toast")?.click();
    }, { ids: fixtures.map(task => task.id), offset });
    await page.setViewport(originalViewport);
    await page.emulateMediaFeatures([{ name: "prefers-color-scheme", value: originalScheme }]);
  }
}
