import test from "node:test";
import assert from "node:assert/strict";
import { pushIgnoredEntry, IGNORED_HISTORY_MAX } from "./ignored-history.js";
import {
  isResendableIgnoredEntry,
  collectResendableIgnoredEntries,
  buildIgnoredSendPayload,
  resendIgnoredEntries,
} from "./popup.js";

test("pushIgnoredEntry: 追加并保持最新 max 条（环形缓冲）", () => {
  const max = 3;
  let list = [];
  for (let i = 1; i <= 5; i += 1) {
    list = pushIgnoredEntry(list, { filename: `file${i}` }, max);
  }
  assert.deepEqual(list.map((entry) => entry.filename), ["file3", "file4", "file5"]);
});

test("pushIgnoredEntry: 不修改入参数组", () => {
  const original = [{ filename: "a" }];
  const next = pushIgnoredEntry(original, { filename: "b" }, 5);
  assert.equal(original.length, 1);
  assert.equal(next.length, 2);
});

test("pushIgnoredEntry: 非数组入参按空列表处理", () => {
  const next = pushIgnoredEntry(undefined, { filename: "a" }, 5);
  assert.deepEqual(next, [{ filename: "a" }]);
});

test("pushIgnoredEntry: 默认容量与导出常量一致", () => {
  let list = [];
  for (let i = 0; i < IGNORED_HISTORY_MAX + 5; i += 1) {
    list = pushIgnoredEntry(list, { index: i });
  }
  assert.equal(list.length, IGNORED_HISTORY_MAX);
  assert.equal(list.at(-1).index, IGNORED_HISTORY_MAX + 4);
  assert.equal(list[0].index, 5);
});

test("isResendableIgnoredEntry / collectResendableIgnoredEntries: 仅保留有效 http(s):// 条目并按最新优先裁剪", () => {
  assert.equal(isResendableIgnoredEntry({ url: "https://example.com/a.zip" }), true);
  assert.equal(isResendableIgnoredEntry({ url: "HTTP://cdn.example.com/b.iso" }), true);
  assert.equal(isResendableIgnoredEntry({ url: "blob:https://example.com/1234" }), false);
  assert.equal(isResendableIgnoredEntry({ url: "data:text/plain;base64,SGk=" }), false);
  assert.equal(isResendableIgnoredEntry({ url: "http:missing-slashes" }), false);
  assert.equal(isResendableIgnoredEntry({ url: "" }), false);
  assert.equal(isResendableIgnoredEntry(null), false);

  const entries = [
    { filename: "old.zip", url: "https://example.com/old.zip" },
    { filename: "blob.bin", url: "blob:https://example.com/abc" },
    { filename: "mid.zip", url: "http://example.com/mid.zip", referrer: "https://example.com/list" },
    { filename: "latest.zip", url: "https://example.com/latest.zip" },
  ];
  const valid = collectResendableIgnoredEntries(entries, 3);
  assert.deepEqual(valid.map((entry) => entry.filename), ["latest.zip", "mid.zip"]);
});

test("buildIgnoredSendPayload: 有 referrer 时附带 Referer 请求头，无则省略 extra", () => {
  assert.deepEqual(
    buildIgnoredSendPayload(
      { url: "https://dl.example.com/a.zip", filename: "a.zip", referrer: "https://example.com/page" },
      42,
    ),
    {
      type: "send",
      url: "https://dl.example.com/a.zip",
      fileName: "a.zip",
      tabId: 42,
      extra: { headers: { Referer: "https://example.com/page" } },
    },
  );
  assert.deepEqual(
    buildIgnoredSendPayload({ url: "https://dl.example.com/b.zip", filename: "b.zip" }, undefined),
    {
      type: "send",
      url: "https://dl.example.com/b.zip",
      fileName: "b.zip",
      tabId: undefined,
      extra: undefined,
    },
  );
});

test("resendIgnoredEntries: 按顺序逐条补发有效条目并统计成功与失败数", async () => {
  const dispatched = [];
  const entries = [
    { filename: "one.zip", url: "https://example.com/1.zip", referrer: "https://example.com/r1" },
    { filename: "skip.blob", url: "blob:https://example.com/nope" },
    { filename: "two.zip", url: "https://example.com/2.zip" },
    { filename: "three.zip", url: "https://example.com/3.zip", referrer: "https://example.com/r3" },
  ];
  const summary = await resendIgnoredEntries(entries, async (payload) => {
    dispatched.push(payload);
    return { ok: payload.fileName !== "two.zip" };
  }, 7);

  assert.deepEqual(summary, { sent: 2, failed: 1, total: 3 });
  assert.deepEqual(dispatched.map((p) => p.url), [
    "https://example.com/1.zip",
    "https://example.com/2.zip",
    "https://example.com/3.zip",
  ]);
  assert.equal(dispatched[0].extra?.headers?.Referer, "https://example.com/r1");
  assert.equal(dispatched[1].extra, undefined);
  assert.equal(dispatched[2].extra?.headers?.Referer, "https://example.com/r3");
});
