import assert from "node:assert/strict";

export async function checkTaskLinkParity({ page, click }) {
  const id = "mobile-link-parity";
  const original = "https://download.example.org/packs/opaque-source?edition=full&file=part-1";
  await page.evaluate(({ id, original }) => {
    window.linkParityFixture = { id, original };
    window.linkParityTask = {
      id, status: "paused", task_kind: "http", file_name: "可分享的样本.bin", source: "mobile",
      url: "https://download.example.org/packs/opaque-source", final_url: "https://edge.example.org/cache/resolved-file",
      created_at: Date.now(), total_bytes: 9000, downloaded_bytes: 0, speed: 0, connection_count: 1,
      segments: [], has_temporary_headers: true,
    };
    window.maobuEvents([{ name: "task-updated", payload: { task: window.linkParityTask } }]);
  }, { id, original });

  await click("搜索任务");
  const search = page.locator('input[aria-label="搜索文件名、链接或标签"]');
  const title = () => page.$$eval(".taskTitle", rows => rows.map(row => row.textContent));
  await search.fill("resolved-file");
  assert.deepEqual(await title(), ["可分享的样本.bin"]);
  await search.fill(original);
  assert.deepEqual(await title(), ["可分享的样本.bin"]);
  await click("搜索任务");

  const row = '.taskRow:has([aria-label="更多操作 可分享的样本.bin"]) .taskMain';
  await page.$eval(row, button => button.click());
  await page.waitForSelector(".taskAuthContext");
  await click("信息与操作");
  await click("复制链接");
  await page.waitForFunction(text => window.copiedTexts.at(-1)?.text === text, {}, original);
  assert.deepEqual(await page.evaluate(() => window.phase4Calls.findLast(call => call.name === "tasks_export_links").ids), [id]);

  await page.evaluate(() => {
    const task = { ...window.linkParityTask };
    delete task.has_temporary_headers;
    window.maobuEvents([{ name: "task-updated", payload: { task } }]);
  });
  await page.waitForSelector(".taskAuthContext", { hidden: true });
  await page.$eval('.taskDetailSheet .factAction button:last-child', button => button.click());
  await page.waitForFunction(text => [...document.querySelectorAll(".lanDropDialog textarea, .lanFields ~ details textarea")].some(input => input.value === text), {}, original);
  await click("关闭");

  await click("更多操作 可分享的样本.bin");
  await page.$eval('.mbActionSheet .mbActionItem:has(svg.lucide-copy)', button => button.click());
  await page.waitForSelector(".mbActionSheet", { hidden: true });
  await page.waitForFunction(text => window.copiedTexts.filter(item => item.text === text).length === 2, {}, original);
  await page.evaluate(taskId => window.maobuEvents([{ name: "task-removed", payload: { id: taskId } }]), id);
}
