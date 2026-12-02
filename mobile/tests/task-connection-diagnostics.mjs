import assert from "node:assert/strict";

export async function checkTaskConnectionDiagnostics({ page }) {
  const details = ".segDetails";
  const rows = `${details} .segItem`;
  const originalViewport = page.viewport();
  await page.click(`${details} summary`);
  await page.waitForSelector(rows, { visible: true });
  assert.equal(await page.$(`${details} .segMeta`), null);

  const total = 25 * 1024 * 1024;
  const reading = (index, state, progress, speed = 0, retries = 0) => ({
    segment_id: String(index), start_offset: index * total, total_bytes: total,
    downloaded_bytes: progress, state, speed, retry_count: retries,
    error: "synthetic-only-connection-error",
  });
  const sample = (segments, timestamp, taskId = "http-seg") => ({
    name: "task-connections", payload: { task_id: taskId, timestamp, segments },
  });
  const publish = (...events) => page.evaluate(events => window.maobuEvents(events), events);
  const waitForRow = (index, ...content) => page.waitForFunction((selector, index, content) => {
    const row = document.querySelectorAll(selector)[index];
    return row && content.every(text => row.innerText.includes(text));
  }, {}, rows, index, content);

  const timestamp = Date.now();
  await publish(sample([
    reading(1, "downloading", 22 * 1024 * 1024, 2 * 1024 * 1024),
    reading(2, "retrying", 12 * 1024 * 1024, 0, 2),
    reading(3, "connecting", 7 * 1024 * 1024),
  ], timestamp), sample([reading(1, "failed", 0)], timestamp + 1, "other-task"),
  sample([reading(1, "failed", 0)], timestamp - 1));
  await waitForRow(1, "下载中", "22.0 MB", "速度 2.0 MB/s");
  await waitForRow(2, "重试中", "已重试 2 次");
  await waitForRow(3, "连接中");
  assert.doesNotMatch(await page.$eval(details, el => el.innerText), /synthetic-only-connection-error/);

  await page.setViewport({ ...originalViewport, width: 320, height: 568, deviceScaleFactor: 1.25 });
  try {
    assert.equal(await page.$eval(`${details} .segList`, list => list.scrollWidth <= list.clientWidth), true);
  } finally {
    await page.setViewport(originalViewport);
  }

  await publish(sample([reading(1, "completed", total)], timestamp + 2));
  await waitForRow(1, "已完成", "100%");
  await publish(sample([], timestamp + 3));
  await waitForRow(1, "下载中", "20.0 MB");
  assert.equal(await page.$(`${details} .segMeta`), null);
  await page.click(`${details} summary`);
}
