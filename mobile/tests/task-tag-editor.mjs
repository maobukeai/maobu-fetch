import assert from "node:assert/strict";
import { join } from "node:path";

export async function checkTaskTagEditor({ page, click, has, out }) {
  const group = '.tagAssign[aria-label="任务标签"]';
  const name = `${group} input[maxlength="48"]`;
  const existing = `${group} .chipBtn[aria-pressed="true"]`;
  const submit = `${group} button[type="submit"]`;
  const originalViewport = page.viewport();
  const initialCalls = await page.evaluate(() => window.taskTagEditorCalls.length);

  await page.waitForSelector(existing, { visible: true });
  assert.equal(await page.$eval(existing, button => button.innerText.trim()), "工作资料");
  await click("新建标签");
  await page.waitForSelector(name, { visible: true });
  await page.locator(name).fill("   ");
  await page.waitForSelector(`${submit}:disabled`);
  await page.locator(name).fill("工作资料");
  await click("新建并添加标签");
  await has("标签名称已存在");
  assert.equal(await page.$eval(name, input => input.value), "工作资料");
  assert.deepEqual(await page.evaluate(offset => window.taskTagEditorCalls.slice(offset).map(call => call.name), initialCalls), ["tag_create"]);

  await page.locator(name).fill("  新建标签回归  ");
  await page.waitForSelector(`${group} [role="alert"]`, { hidden: true });
  await click("颜色 #6f42c1");
  await page.setViewport({ width: 320, height: 568, deviceScaleFactor: 1.25 });
  for (const theme of ["light", "dark"]) {
    await page.emulateMediaFeatures([{ name: "prefers-color-scheme", value: theme }]);
    await page.$eval(name, input => input.scrollIntoView({ block: "center" }));
    assert.equal(await page.$eval(".sheetBody", body => body.scrollWidth <= body.clientWidth), true);
    await page.screenshot({ path: join(out, `detail-tag-editor-320-${theme}.png`) });
  }
  await page.setViewport(originalViewport);
  await page.evaluate(() => { window.rejectNextTagAttach = true; });
  await click("新建并添加标签");
  await has("标签「新建标签回归」已创建，添加到任务失败");
  assert.deepEqual(await page.$$eval(existing, buttons => buttons.map(button => button.innerText.trim())), ["工作资料"]);
  await click("重试添加标签");
  await has("已添加标签「新建标签回归」");
  assert.deepEqual(new Set(await page.$$eval(existing, buttons => buttons.map(button => button.innerText.trim()))),
    new Set(["工作资料", "新建标签回归"]));

  const calls = await page.evaluate(offset => window.taskTagEditorCalls.slice(offset), initialCalls);
  assert.deepEqual(calls.slice(1), [
    { name: "tag_create", args: { name: "新建标签回归", color: "#6f42c1" } },
    { name: "task_set_tags", args: { id: "http-seg", task_id: "http-seg", tag_ids: ["tag-work", "tag-3"] } },
    { name: "task_set_tags", args: { id: "http-seg", task_id: "http-seg", tag_ids: ["tag-work", "tag-3"] } },
  ]);

  const longTag = "N".repeat(48);
  await page.setViewport({ width: 320, height: 568, deviceScaleFactor: 1.25 });
  await click("新建标签");
  await page.locator(name).fill(longTag);
  await click("新建并添加标签");
  await has(`已添加标签「${longTag}」`);
  assert.equal(await page.$eval(".sheetBody", body => body.scrollWidth <= body.clientWidth), true);
  await page.setViewport(originalViewport);
}
