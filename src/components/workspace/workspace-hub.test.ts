import type { DownloadTask, Tag, TaskTagsMap } from "../../types";
import {
  applyTriStateTagChanges,
  buildWorkspaceInsights,
  CONCURRENCY_PRESETS,
  computeTriStateTags,
  filterCommandItems,
  formatCountdownText,
  formatSpeedLimitKbps,
  SPEED_LIMIT_PRESETS,
  type CommandSearchItem,
} from "./workspace-hub-model";

declare const process: { exitCode: number; argv: string[] };

const assert = {
  equal<T>(actual: T, expected: T, message?: string) {
    if (actual !== expected) {
      throw new Error(
        `${message ?? "assert.equal"}: expected ${JSON.stringify(expected)}, got ${JSON.stringify(actual)}`
      );
    }
  },
  deepEqual<T>(actual: T, expected: T, message?: string) {
    const a = JSON.stringify(actual);
    const b = JSON.stringify(expected);
    if (a !== b) {
      throw new Error(`${message ?? "assert.deepEqual"}: expected ${b}, got ${a}`);
    }
  },
  ok(value: unknown, message?: string) {
    if (!value) {
      throw new Error(`${message ?? "assert.ok"}: expected truthy value`);
    }
  },
};

function makeTask(overrides: Partial<DownloadTask>): DownloadTask {
  return {
    id: "task-default",
    url: "https://example.com/file.bin",
    file_name: "file.bin",
    destination: "C:\\Downloads",
    total_bytes: 1024,
    downloaded_bytes: 1024,
    speed: 0,
    status: "completed",
    created_at: 1_700_000_000_000,
    category: "other",
    queue_position: 0,
    priority: 0,
    retry_count: 0,
    max_retries: 3,
    source: "manual",
    headers: {},
    per_task_speed_limit: 0,
    collision_policy: "rename",
    completion_action: "none",
    connection_count: 8,
    active_connections: 0,
    segments: [],
    ...overrides,
  };
}

type TestCase = { name: string; fn: () => void };
const tests: TestCase[] = [];
const test = (name: string, fn: () => void) => {
  tests.push({ name, fn });
};

test("SPEED_LIMIT_PRESETS 与 CONCURRENCY_PRESETS 保持约定预设值", () => {
  assert.deepEqual(SPEED_LIMIT_PRESETS, [0, 512, 1024, 2048, 5120, 10240]);
  assert.deepEqual(CONCURRENCY_PRESETS, [1, 3, 5, 8]);
});

test("formatSpeedLimitKbps 正确格式化不限速、KB/s 与 MB/s", () => {
  assert.equal(formatSpeedLimitKbps(0), "不限速");
  assert.equal(formatSpeedLimitKbps(0, "Unlimited"), "Unlimited");
  assert.equal(formatSpeedLimitKbps(512), "512 KB/s");
  assert.equal(formatSpeedLimitKbps(1024), "1 MB/s");
  assert.equal(formatSpeedLimitKbps(1536), "1.5 MB/s");
  assert.equal(formatSpeedLimitKbps(10240), "10 MB/s");
});

test("buildWorkspaceInsights 正确统计 7 日柱状桶、总完成量、分类体积与计划队列", () => {
  const now = new Date(2026, 11, 4, 14, 30, 0).getTime();
  const dayMs = 86_400_000;

  const tasks: DownloadTask[] = [
    makeTask({
      id: "t-today-video",
      file_name: "movie.mp4",
      total_bytes: 500_000,
      completed_at: now - 3_600_000,
      status: "completed",
    }),
    makeTask({
      id: "t-2days-img",
      file_name: "wallpaper.png",
      total_bytes: 100_000,
      completed_at: now - 2 * dayMs,
      status: "completed",
    }),
    makeTask({
      id: "t-6days-bt",
      file_name: "ubuntu.iso",
      task_kind: "bt",
      category: "bt",
      total_bytes: 300_000,
      completed_at: now - 6 * dayMs,
      status: "completed",
    }),
    makeTask({
      id: "t-old-archive",
      file_name: "backup.zip",
      total_bytes: 200_000,
      completed_at: now - 10 * dayMs,
      status: "completed",
    }),
    makeTask({
      id: "t-downloading",
      file_name: "active.mp3",
      total_bytes: 999_999,
      downloaded_bytes: 100,
      status: "downloading",
    }),
    makeTask({
      id: "t-sched-later",
      file_name: "nightly-2.zip",
      status: "scheduled",
      scheduled_at: now + 3 * 3_600_000,
    }),
    makeTask({
      id: "t-sched-soon",
      file_name: "nightly-1.mp4",
      status: "scheduled",
      scheduled_at: now + 15 * 60_000,
    }),
  ];

  const insights = buildWorkspaceInsights(tasks, now, "zh-CN");
  assert.equal(insights.days.length, 7, "7 day buckets");
  assert.equal(insights.totalCompletedCount, 4, "total completed count");
  assert.equal(insights.totalCompletedBytes, 1_100_000, "total completed bytes");
  assert.equal(insights.last7DaysCompletedCount, 3, "last 7 days count");
  assert.equal(insights.last7DaysCompletedBytes, 900_000, "last 7 days bytes");

  // Today is the last bucket (index 6)
  assert.equal(insights.days[6].count, 1, "today count");
  assert.equal(insights.days[6].bytes, 500_000, "today bytes");
  // 2 days ago is index 4
  assert.equal(insights.days[4].count, 1, "2 days ago count");
  // 6 days ago is index 0
  assert.equal(insights.days[0].count, 1, "6 days ago count");

  // Category breakdown sorted by bytes desc: video (500k), bt (300k), archives (200k), images (100k), audio (0), other (0)
  assert.equal(insights.categoryBreakdown[0].key, "video");
  assert.equal(insights.categoryBreakdown[0].bytes, 500_000);
  assert.equal(insights.categoryBreakdown[1].key, "bt");
  assert.equal(insights.categoryBreakdown[1].bytes, 300_000);
  assert.equal(insights.categoryBreakdown[2].key, "archives");
  assert.equal(insights.categoryBreakdown[2].bytes, 200_000);
  assert.equal(insights.categoryBreakdown[3].key, "images");
  assert.equal(insights.categoryBreakdown[3].bytes, 100_000);

  // Scheduled tasks sorted by scheduled_at asc
  assert.equal(insights.scheduledTasks.length, 2, "scheduled count");
  assert.equal(insights.scheduledTasks[0].task.id, "t-sched-soon");
  assert.equal(insights.scheduledTasks[0].countdownText, "15 分钟后");
  assert.equal(insights.scheduledTasks[1].task.id, "t-sched-later");
  assert.equal(insights.scheduledTasks[1].countdownText, "3 小时后");
});

test("formatCountdownText 覆盖中英文倒计时边界", () => {
  assert.equal(formatCountdownText(0, "zh-CN"), "即将开始");
  assert.equal(formatCountdownText(0, "en"), "Due now");
  assert.equal(formatCountdownText(90 * 60_000, "zh-CN"), "1 小时 30 分后");
  assert.equal(formatCountdownText(90 * 60_000, "en"), "in 1h 30m");
  assert.equal(formatCountdownText(26 * 3_600_000, "zh-CN"), "1 天 2 小时后");
  assert.equal(formatCountdownText(26 * 3_600_000, "en"), "in 1d 2h");
});

test("filterCommandItems 支持空查询、子串、模糊匹配与多词过滤", () => {
  const items: CommandSearchItem[] = [
    {
      id: "new",
      title: "新建下载任务",
      subtitle: "Ctrl+N",
      keywords: ["add", "create", "new"],
      group: "操作",
    },
    {
      id: "lan",
      title: "打开局域网传链",
      subtitle: "发送到手机",
      keywords: ["lan", "phone", "qr"],
      group: "操作",
    },
    {
      id: "net",
      title: "网络与代理设置",
      subtitle: "Settings",
      keywords: ["network", "proxy", "speed"],
      group: "设置",
    },
    {
      id: "task-1",
      title: "ubuntu-24.04-desktop.iso",
      subtitle: "https://releases.ubuntu.com/24.04/ubuntu.iso",
      group: "任务",
    },
  ];

  assert.equal(filterCommandItems(items, "").length, 4, "empty query returns all");

  const sub = filterCommandItems(items, "局域网");
  assert.deepEqual(sub.map((i) => i.id), ["lan"], "substring match");

  const kw = filterCommandItems(items, "proxy");
  assert.deepEqual(kw.map((i) => i.id), ["net"], "keyword match");

  const fuzzy = filterCommandItems(items, "ub24iso");
  assert.deepEqual(fuzzy.map((i) => i.id), ["task-1"], "fuzzy subsequence match");

  const multiToken = filterCommandItems(items, "设置 proxy");
  assert.deepEqual(multiToken.map((i) => i.id), ["net"], "multi-token AND match");

  const miss = filterCommandItems(items, "nonexistent-xyz");
  assert.equal(miss.length, 0, "no match returns empty");
});

test("computeTriStateTags 与 applyTriStateTagChanges 正确处理全选/半选/未选", () => {
  const allTags: Tag[] = [
    { id: "tag-a", name: "工作", color: "#2563eb" },
    { id: "tag-b", name: "影音", color: "#db2777" },
    { id: "tag-c", name: "归档", color: "#059669" },
  ];
  const taskTagsMap: TaskTagsMap = {
    t1: [allTags[0], allTags[1]],
    t2: [allTags[0]],
  };

  assert.deepEqual(
    computeTriStateTags([], taskTagsMap, allTags),
    { "tag-a": "none", "tag-b": "none", "tag-c": "none" },
    "empty selection"
  );

  const tri = computeTriStateTags(["t1", "t2"], taskTagsMap, allTags);
  assert.deepEqual(
    tri,
    { "tag-a": "all", "tag-b": "some", "tag-c": "none" },
    "tri-state calculation"
  );

  // User adds tag-c ("all"), leaves tag-b as "some" (untouched), removes tag-a ("none")
  const edited = { "tag-a": "none", "tag-b": "some", "tag-c": "all" } as const;
  assert.deepEqual(
    applyTriStateTagChanges(["tag-a", "tag-b"], edited).sort(),
    ["tag-b", "tag-c"],
    "t1 keeps tag-b, drops tag-a, gains tag-c"
  );
  assert.deepEqual(
    applyTriStateTagChanges(["tag-a"], edited).sort(),
    ["tag-c"],
    "t2 stays without tag-b, drops tag-a, gains tag-c"
  );
});

function runAllTests(): void {
  let passed = 0;
  let failed = 0;
  for (const tc of tests) {
    try {
      tc.fn();
      passed += 1;
    } catch (error) {
      failed += 1;
      console.error(`FAIL ${tc.name}:`, error);
    }
  }
  if (failed > 0) {
    console.error(`Failed ${failed} / ${tests.length} workspace-hub tests.`);
    process.exitCode = 1;
  } else {
    console.log(`Passed ${passed} / ${tests.length} workspace-hub tests.`);
  }
}

if (
  typeof process !== "undefined" &&
  process.argv[1] &&
  decodeURI(import.meta.url).endsWith(process.argv[1].replace(/\\/g, "/"))
) {
  runAllTests();
}

export { runAllTests };
