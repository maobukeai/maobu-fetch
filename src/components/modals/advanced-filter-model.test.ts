import type { AdvancedFilter, Tag, TaskStatus } from "../../types";
import {
  EXTRA_FILTER_STATUSES,
  FILTER_STATUS_TONES,
  PRIMARY_FILTER_STATUSES,
  SIZE_PRESETS_MB,
  SMART_FILTER_PRESETS,
  buildActiveFilterChips,
  countActiveFilterConditions,
  countExtraSelectedStatuses,
  isSizePresetActive,
  isSmartPresetActive,
  removeFilterChip,
  summarizeHistoryTasks,
  toggleSizePreset,
  toggleSmartPreset,
} from "./advanced-filter-model";

const assert = {
  equal(actual: unknown, expected: unknown, message?: string) {
    if (actual !== expected) {
      throw new Error(
        message ?? `Expected ${String(expected)}, got ${String(actual)}`
      );
    }
  },
  deepEqual(actual: unknown, expected: unknown, message?: string) {
    const a = JSON.stringify(actual);
    const b = JSON.stringify(expected);
    if (a !== b) {
      throw new Error(message ?? `Expected ${b}, got ${a}`);
    }
  },
  ok(cond: unknown, message?: string) {
    if (!cond) {
      throw new Error(message ?? "Expected truthy value");
    }
  },
};

const EMPTY_FILTER: AdvancedFilter = {
  statuses: [],
  sources: [],
  domain: "",
  dateFrom: null,
  dateTo: null,
  sizeMin: null,
  sizeMax: null,
  tagIds: [],
};

// 1. 13 个状态完整切分且全部拥有语义色
const combined = [...PRIMARY_FILTER_STATUSES, ...EXTRA_FILTER_STATUSES];
assert.equal(combined.length, 13);
assert.equal(new Set(combined).size, 13);
for (const status of combined) {
  assert.ok(FILTER_STATUS_TONES[status], `Missing tone for ${status}`);
}

// 2. 条件计数与非常规状态计数
const richFilter: AdvancedFilter = {
  statuses: ["completed", "interrupted", "paused-by-metered"],
  sources: ["extension"],
  domain: "github.com",
  dateFrom: 1_700_000_000_000,
  dateTo: null,
  sizeMin: 100 * 1024 * 1024,
  sizeMax: null,
  tagIds: ["t1"],
};
assert.equal(countActiveFilterConditions(EMPTY_FILTER), 0);
assert.equal(countActiveFilterConditions(richFilter), 8);
assert.equal(countExtraSelectedStatuses(richFilter), 2);

// 3. 摘要胶囊构建与单项移除
const tags: Tag[] = [
  { id: "t1", name: "4K 原画", color: "#2563eb" },
];
const chips = buildActiveFilterChips(richFilter, tags, {
  statusLabel: (s: TaskStatus) => s,
  sourceLabel: (s: string) => s,
  domainPrefix: "域名",
  datePrefix: "日期",
  sizePrefix: "大小",
  tagPrefix: "标签",
});
assert.equal(chips.length, 8);
assert.equal(chips.find((c) => c.kind === "tag")?.color, "#2563eb");

let next = removeFilterChip(richFilter, "status", "interrupted");
assert.deepEqual(next.statuses, ["completed", "paused-by-metered"]);
next = removeFilterChip(next, "source", "extension");
assert.deepEqual(next.sources, []);
next = removeFilterChip(next, "domain", "github.com");
assert.equal(next.domain, "");
next = removeFilterChip(next, "date", "date");
assert.equal(next.dateFrom, null);
next = removeFilterChip(next, "size", "size");
assert.equal(next.sizeMin, null);
next = removeFilterChip(next, "tag", "t1");
assert.deepEqual(next.tagIds, []);

// 4. 大小快捷预设切换
assert.equal(SIZE_PRESETS_MB.length, 2);
const presetApplied = toggleSizePreset(EMPTY_FILTER, 100);
assert.equal(isSizePresetActive(presetApplied, 100), true);
assert.equal(isSizePresetActive(presetApplied, 1024), false);
const presetToggledOff = toggleSizePreset(presetApplied, 100);
assert.equal(isSizePresetActive(presetToggledOff, 100), false);
assert.equal(presetToggledOff.sizeMin, null);

// 5. 历史任务统计汇总
const summary = summarizeHistoryTasks(
  [
    { total_bytes: 1024, downloaded_bytes: 512 },
    { total_bytes: 0, downloaded_bytes: 2048 },
    {},
  ],
  10
);
assert.deepEqual(summary, {
  matchedCount: 3,
  totalCount: 10,
  totalBytes: 3072,
});

// 6. 内置智能快筛预设（4 项）与状态判定/切换
assert.equal(SMART_FILTER_PRESETS.length, 4);
assert.equal(new Set(SMART_FILTER_PRESETS.map((p) => p.id)).size, 4);
const [largePreset, attentionPreset, extensionPreset, activePreset] =
  SMART_FILTER_PRESETS;
assert.equal(largePreset.label, "大文件 ≥100MB");
assert.equal(attentionPreset.label, "异常待处理");
assert.equal(extensionPreset.label, "扩展接管");
assert.equal(activePreset.label, "活动传输中");

for (const preset of SMART_FILTER_PRESETS) {
  assert.equal(
    isSmartPresetActive(EMPTY_FILTER, preset),
    false,
    `Preset ${preset.id} should be inactive on empty filter`
  );
  const applied = toggleSmartPreset(EMPTY_FILTER, preset);
  assert.equal(
    isSmartPresetActive(applied, preset),
    true,
    `Preset ${preset.id} should be active after toggle on`
  );
  const removed = toggleSmartPreset(applied, preset);
  assert.deepEqual(
    removed,
    EMPTY_FILTER,
    `Preset ${preset.id} should cleanly revert to empty filter after toggle off`
  );
}

// 组合叠加与局部匹配边界测试
const seeded: AdvancedFilter = {
  ...EMPTY_FILTER,
  domain: "github.com",
  statuses: ["failed"],
};
assert.equal(isSmartPresetActive(seeded, attentionPreset), false);
const withAttention = toggleSmartPreset(seeded, attentionPreset);
assert.equal(isSmartPresetActive(withAttention, attentionPreset), true);
assert.equal(withAttention.domain, "github.com");
assert.deepEqual(withAttention.statuses, [
  "failed",
  "interrupted",
  "remote-changed",
  "paused-by-low-disk",
]);

const combinedPresets = toggleSmartPreset(
  toggleSmartPreset(withAttention, largePreset),
  extensionPreset
);
assert.equal(isSmartPresetActive(combinedPresets, attentionPreset), true);
assert.equal(isSmartPresetActive(combinedPresets, largePreset), true);
assert.equal(isSmartPresetActive(combinedPresets, extensionPreset), true);
assert.equal(isSizePresetActive(combinedPresets, 100), true);

const afterDropExtension = toggleSmartPreset(combinedPresets, extensionPreset);
assert.equal(isSmartPresetActive(afterDropExtension, extensionPreset), false);
assert.equal(isSmartPresetActive(afterDropExtension, attentionPreset), true);
assert.equal(isSmartPresetActive(afterDropExtension, largePreset), true);
assert.equal(afterDropExtension.domain, "github.com");

console.log("Passed 6 / 6 advanced-filter-model tests.");
