import assert from "node:assert/strict";
import { getSelectValue, pickSelect, readSelectOptions } from "./select-helper.mjs";

const sheet = ".queuePositionSheet";
const anchor = `${sheet} label:first-child [role="combobox"]`;
const placement = `${sheet} label:nth-child(2) [role="combobox"]`;
const confirm = `${sheet} .sheetFooter button`;

async function tap(page, selector) {
  await page.waitForSelector(selector, { visible: true });
  const point = await page.$eval(selector, element => {
    element.scrollIntoView({ block: "nearest" });
    const rect = element.getBoundingClientRect();
    return { x: rect.left + rect.width / 2, y: rect.top + rect.height / 2 };
  });
  await page.touchscreen.tap(point.x, point.y);
}

export async function checkQueuePlacement(page) {
  const viewport = page.viewport();
  const initialTheme = await page.evaluate(() => matchMedia("(prefers-color-scheme: dark)").matches ? "dark" : "light");
  const menu = 'button[aria-label="更多操作 普通任务"]';
  const showMoveForm = async () => {
    await page.locator(".mbActionItem::-p-text(移动到队列位置)").click();
    await page.waitForSelector(`${sheet}[data-state="open"]`);
    await page.evaluate(selector => Promise.all((document.querySelector(selector)?.getAnimations({ subtree: true }) ?? []).map(a => a.finished)), sheet);
  };
  const choose = async () => {
    await pickSelect(page, anchor, "queue-anchor-last");
    await pickSelect(page, placement, "after");
  };

  await page.evaluate(() => {
    const order = ["queue-high", "queue-scheduled", "queue-normal", "queue-low"];
    const original = window.queueFixtures.map(row => ({ ...row, queue_position: order.indexOf(row.id) }));
    const template = original.find(row => row.id === "queue-normal");
    const pending = (id, name, position, status = "queued") => ({
      ...template, id, file_name: name, queue_position: position, status,
    });
    const tasks = [
      ...original,
      pending("queue-anchor-middle", "同优先级等待任务", 8),
      pending("queue-anchor-last", "同优先级靠后任务".repeat(6) + ".mp4", 14),
      pending("queue-anchor-paused", "不允许作为目标的暂停任务", 6, "paused"),
    ];
    window.queueAnchorCalls = [];
    window.queueAnchorOriginal = original;
    window.onQueueAnchorReorder = (request, reply) => {
      window.queueAnchorCalls.push(request);
      if (window.rejectQueueAnchor) {
        window.rejectQueueAnchor = false;
        reply({ status: "stale" });
        return;
      }
      const bucket = tasks.filter(row => row.priority === request.expected_priority &&
        ["queued", "scheduled"].includes(row.status)).sort((a, b) => a.queue_position - b.queue_position);
      const slots = bucket.map(row => row.queue_position);
      const index = bucket.findIndex(row => row.id === request.id);
      const target = bucket.findIndex(row => row.id === request.anchor_id);
      if (index < 0 || target < 0 || index === target) {
        reply({ status: "stale" });
        return;
      }
      const insertion = target - Number(index < target) + Number(request.placement === "after");
      if (index === insertion) {
        reply({ status: "unchanged" });
        return;
      }
      const [moved] = bucket.splice(index, 1);
      bucket.splice(insertion, 0, moved);
      const changes = [];
      bucket.forEach((row, index) => {
        if (row.queue_position === slots[index]) return;
        row.queue_position = slots[index];
        changes.push({ id: row.id, queue_position: row.queue_position });
      });
      window.maobuEvents([{ name: "queue-position-updated", payload: changes }]);
      reply({ status: "moved" });
    };
    window.maobuEvents([{ name: "snapshot", payload: tasks.map(row => ({ ...row })) }]);
  });

  try {
    await page.setViewport({ width: 320, height: 568, deviceScaleFactor: 1.25 });
    await showMoveForm();
    assert.deepEqual(await readSelectOptions(page, anchor),
      ["", "queue-scheduled", "queue-anchor-middle", "queue-anchor-last"],
      "Only queued and scheduled peers at the same priority can anchor the move");
    assert.equal(await page.$eval(confirm, button => button.disabled), true);

    for (const theme of ["light", "dark"]) {
      await page.emulateMediaFeatures([{ name: "prefers-color-scheme", value: theme }]);
      assert.equal(await page.$$eval(`${sheet} [role="combobox"], ${confirm}`, controls => controls.every(control => {
        const box = control.getBoundingClientRect();
        return box.height >= 44 && box.left >= -1 && box.right <= innerWidth + 1
          && control.contains(document.elementFromPoint(box.left + box.width / 2, box.top + box.height / 2));
      })), true, `${theme}: the touch controls fit and are reachable at 320 px`);
    }

    await page.evaluate(() => { window.rejectQueueAnchor = true; });
    await choose();
    await tap(page, confirm);
    await page.waitForFunction(selector => document.querySelector(selector + ' .notice')?.textContent.includes("队列已变化"),
      {}, sheet);
    assert.equal(await getSelectValue(page, anchor), "", "A stale result requires a fresh target selection");
    assert.equal(await page.$eval(confirm, button => button.disabled), true);

    await choose();
    await tap(page, confirm);
    await page.waitForFunction(selector => !document.querySelector(selector), {}, sheet);
    await page.waitForFunction(() => document.querySelector(".toast")?.textContent === "队列顺序已更新");
    const names = await page.$$eval(".taskTitle", items => items.map(item => item.textContent));
    assert(names.indexOf("普通任务") > names.findIndex(name => name.startsWith("同优先级靠后任务")));
    assert.deepEqual(await page.evaluate(() => window.queueAnchorCalls.at(-1)), {
      id: "queue-normal", expected_priority: 0, anchor_id: "queue-anchor-last", placement: "after",
    });
    await page.evaluate(() => document.querySelector(".toast")?.click());
    await page.locator(menu).click();
    await showMoveForm();
    await choose();
    await tap(page, confirm);
    await page.waitForFunction(() => document.querySelector(".toast")?.textContent === "任务已在所选位置");

    await page.evaluate(() => document.querySelector(".toast")?.click());
    await page.locator(menu).click();
    await showMoveForm();
    await choose();
    await page.evaluate(() => window.maobuEvents([{
      name: "queue-priority-updated", payload: [{ id: "queue-anchor-last", priority: 1, queue_position: 14 }],
    }]));
    await page.waitForFunction(selector => document.querySelector(selector)?.disabled, {}, confirm);
    assert.equal(await getSelectValue(page, anchor), "", "A live priority change invalidates the chosen anchor");
    await page.evaluate(() => window.maobuBack());
    await page.waitForFunction(selector => !document.querySelector(selector), {}, sheet);
  } finally {
    await page.evaluate(() => {
      window.onQueueAnchorReorder = undefined;
      window.maobuEvents([{ name: "snapshot", payload: window.queueAnchorOriginal }]);
      document.querySelector(".toast")?.click();
    });
    await page.emulateMediaFeatures([{ name: "prefers-color-scheme", value: initialTheme }]);
    await page.setViewport(viewport);
  }
  await page.locator(menu).click();
}
