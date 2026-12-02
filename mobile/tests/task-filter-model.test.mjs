import test from "node:test";
import assert from "node:assert/strict";
import { countActiveFilters, matchesMobileMetadataFilter, normalizeSavedFilter, sameFilter, taskDateField, taskDateMatcher, toggleFilterValue } from "../ui/task-filter-model.ts";
import { computeStatusCounts, matchesStatusTab, sortTasksByKey } from "../ui/model.ts";
import { completedHistoryIds, normalizeCompletedHistoryPolicy } from "../ui/completed-history.ts";

const recording = { id: "recording", file_name: "直播.flv", status: "downloading", source: "mobile", total_bytes: 0, created_at: 4 };
const hourly = { id: "hourly", file_name: "文档10.pdf", status: "completed", source: "clipboard", total_bytes: 100, created_at: 2, completed_at: 8 };
const daily = { id: "daily", file_name: "文档2.pdf", status: "completed", source: "clipboard", total_bytes: 50, created_at: 3, completed_at: 9 };

test("keeps existing saved filters while adding criteria without trusting invalid saved fields", () => {
  const previous = normalizeSavedFilter('{"sort":"文件名","date":"7d","domain":"archive.example","tagId":"documents"}');
  assert.deepEqual(previous.tagIds, ["documents"]);
  assert.equal(previous.sortDirection, "default");
  assert.equal(countActiveFilters(previous), 4);
  assert.equal(sameFilter(previous, normalizeSavedFilter(JSON.stringify(previous))), true);
  const malformed = normalizeSavedFilter({ statuses: ["bad-status", "completed", "completed"], sizeMin: -1, sortDirection: "other" });
  assert.deepEqual(malformed.statuses, ["completed"]);
  assert.equal(malformed.sizeMin, null);
  assert.equal(malformed.sortDirection, "default");
});

test("combines status, source, size and required tags and keeps unknown values at the end", () => {
  const tags = { hourly: [{ id: "work", name: "工作", color: "#333333" }, { id: "data", name: "数据", color: "#333333" }] };
  const filter = normalizeSavedFilter({ statuses: ["completed"], sources: ["clipboard"], sizeMin: 60, sizeMax: 120, tagIds: ["work", "data"] });
  assert.equal(matchesMobileMetadataFilter(hourly, filter, tags), true);
  assert.equal(matchesMobileMetadataFilter(daily, filter, tags), false);
  assert.equal(matchesMobileMetadataFilter(recording, normalizeSavedFilter({ sizeMax: 120 }), tags), false);
  assert.deepEqual(toggleFilterValue(filter.tagIds, "work"), ["data"]);
  assert.deepEqual(sortTasksByKey([recording, hourly, daily], "文件大小", "asc").map(task => task.id), ["daily", "hourly", "recording"]);
  assert.deepEqual(sortTasksByKey([recording, hourly, daily], "完成时间", "desc").map(task => task.id), ["daily", "hourly", "recording"]);
});

test("history and completed views use completion dates and retain undated cancellations with all dates", () => {
  const current = new Date(2026, 10, 16, 16).getTime();
  const completed = { ...hourly, created_at: new Date(2026, 10, 14).getTime(), completed_at: current };
  const canceled = { ...completed, status: "cancelled", completed_at: undefined };
  const today = normalizeSavedFilter({ date: "today" });
  assert.equal(taskDateMatcher(today, taskDateField("全部"), current)(completed), false);
  assert.equal(taskDateMatcher(today, taskDateField("已完成"), current)(completed), true);
  const history = taskDateMatcher(today, taskDateField("历史"), current);
  assert.equal(history(completed), true);
  assert.equal(history(canceled), false);
  assert.equal(taskDateMatcher(normalizeSavedFilter({ date: "all" }), taskDateField("历史"), current)(canceled), true);
});

test("custom dates round-trip and use exclusive next local midnight, including across DST", t => {
  const timezone = process.env.TZ;
  t.after(() => { if (timezone === undefined) delete process.env.TZ; else process.env.TZ = timezone; });
  process.env.TZ = "America/New_York";
  const filter = normalizeSavedFilter({ date: "custom", dateStart: "2026-03-08", dateEnd: "2026-03-08" });
  assert.equal(sameFilter(filter, normalizeSavedFilter(JSON.stringify(filter))), true);
  assert.equal(countActiveFilters(filter), 1);
  const matches = taskDateMatcher(filter, "completed_at");
  const midnight = new Date(2026, 2, 8).getTime();
  const nextMidnight = new Date(2026, 2, 9).getTime();
  assert.equal(nextMidnight - midnight, 23 * 3600_000);
  assert.equal(matches({ ...daily, completed_at: midnight - 1 }), false);
  assert.equal(matches({ ...daily, completed_at: midnight }), true);
  assert.equal(matches({ ...daily, completed_at: nextMidnight - 1 }), true);
  assert.equal(matches({ ...daily, completed_at: nextMidnight }), false);
  const weekly = taskDateMatcher(normalizeSavedFilter({ date: "7d" }), "completed_at", new Date(2026, 2, 11, 16).getTime());
  const weekStart = new Date(2026, 2, 5).getTime();
  assert.equal(weekly({ ...daily, completed_at: weekStart - 1 }), false);
  assert.equal(weekly({ ...daily, completed_at: weekStart }), true);
  assert.equal(normalizeSavedFilter({ date: "custom", dateStart: "2026-02-29" }).date, "all");
  assert.equal(normalizeSavedFilter({ date: "custom", dateStart: "2026-03-09", dateEnd: "2026-03-08" }).date, "all");
  const openStart = taskDateMatcher(normalizeSavedFilter({ date: "custom", dateEnd: "2026-03-08" }), "completed_at");
  assert.equal(openStart({ ...daily, completed_at: midnight - 1 }), true);
  assert.equal(openStart({ ...daily, completed_at: nextMidnight }), false);
});

test("completed history starts disabled and preserves manually archived tasks", () => {
  const now = 50 * 86_400_000;
  const canceled = { ...hourly, id: "canceled", status: "cancelled" };
  const policy = normalizeCompletedHistoryPolicy({ days: 1, keepCompleted: 0 });
  const archived = completedHistoryIds([hourly, recording, canceled], policy, now);
  assert.equal(policy.enabled, false);
  assert.deepEqual([...archived], []);
  assert.equal(matchesStatusTab(hourly, "已完成", archived), true);
  assert.equal(matchesStatusTab(canceled, "历史", archived), true);
  assert.deepEqual(normalizeCompletedHistoryPolicy({ enabled: "true", days: -1, keepCompleted: 0.5 }), {
    enabled: false, days: 30, keepCompleted: 100,
  });
});

test("completed history applies real completion dates before quota and never changes task status", () => {
  const day = 86_400_000;
  const now = 100 * day;
  const older = { ...hourly, id: "older", completed_at: now - 31 * day };
  const boundary = { ...hourly, id: "boundary", completed_at: now - 30 * day };
  const newest = { ...daily, id: "newest", completed_at: now - day };
  const legacy = { ...daily, id: "legacy", completed_at: undefined, created_at: 1 };
  const canceled = { ...hourly, id: "canceled", status: "cancelled", completed_at: now };
  const tasks = [newest, legacy, canceled, recording, older, boundary];

  const byAge = completedHistoryIds(tasks, { enabled: true, days: 30, keepCompleted: 4 }, now);
  assert.deepEqual([...byAge], ["older"]);
  const capped = completedHistoryIds(tasks, { enabled: true, days: 30, keepCompleted: 2 }, now);
  assert.deepEqual([...capped], ["older", "legacy"]);
  assert.deepEqual(computeStatusCounts(tasks, capped), { "全部": 3, "进行中": 1, "已完成": 2, "未完成": 0, "历史": 3 });
  assert.equal(matchesStatusTab(older, "全部", capped), false);
  assert.equal(matchesStatusTab(older, "历史", capped), true);
  assert.equal(matchesStatusTab(canceled, "历史", capped), true);
  assert.equal(older.status, "completed");

  const daysDisabled = completedHistoryIds(tasks, { enabled: true, days: 0, keepCompleted: 4 }, now);
  assert.deepEqual([...daysDisabled], []);
  const keepNone = completedHistoryIds(tasks, { enabled: true, days: 0, keepCompleted: 0 }, now);
  assert.equal(keepNone.size, 4);
  assert.equal(keepNone.has(recording.id), false);
});
