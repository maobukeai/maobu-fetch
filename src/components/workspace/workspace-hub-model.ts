import type { DownloadTask, Tag, TaskTagsMap } from "../../types";

export type InferCategoryFn = (
  fileName?: string,
  explicitCategory?: string
) => string;

function defaultInferCategory(
  fileName?: string,
  explicitCategory?: string
): string {
  const ext = String(fileName || "").split(".").pop()?.toLowerCase() || "";
  if (["mp4", "mkv", "mov", "webm", "m3u8", "flv", "avi", "wmv", "ts", "rmvb"].includes(ext)) {
    return "video";
  }
  if (["mp3", "wav", "flac", "aac", "m4a", "ogg", "wma", "opus"].includes(ext)) {
    return "audio";
  }
  if (["jpg", "jpeg", "png", "gif", "webp", "svg", "bmp", "ico", "avif"].includes(ext)) {
    return "images";
  }
  if (["zip", "rar", "7z", "tar", "gz", "bz2", "xz", "iso"].includes(ext)) {
    return "archives";
  }
  if (["exe", "msi", "dmg", "pkg", "appimage", "apk", "deb", "rpm"].includes(ext)) {
    return "apps";
  }
  if (["pdf", "doc", "docx", "xls", "xlsx", "ppt", "pptx", "txt", "md", "csv"].includes(ext)) {
    return "documents";
  }
  return explicitCategory || "other";
}

export const SPEED_LIMIT_PRESETS: readonly number[] = [
  0,
  512,
  1024,
  2048,
  5120,
  10240,
];

export const CONCURRENCY_PRESETS: readonly number[] = [1, 3, 5, 8];

export const SETTINGS_TARGET_SECTION_KEY = "maobu_settings_target_section";

export type InsightCategoryKey =
  | "video"
  | "images"
  | "audio"
  | "archives"
  | "bt"
  | "other";

export const INSIGHT_CATEGORY_KEYS: readonly InsightCategoryKey[] = [
  "video",
  "images",
  "audio",
  "archives",
  "bt",
  "other",
];

export interface DailyCompletionBucket {
  dateKey: string;
  label: string;
  startMs: number;
  endMs: number;
  count: number;
  bytes: number;
  tasks: DownloadTask[];
}

export interface CategoryStorageBreakdown {
  key: InsightCategoryKey;
  count: number;
  bytes: number;
  share: number;
}

export interface ScheduledTaskInsight {
  task: DownloadTask;
  scheduledAt: number | null;
  remainingMs: number;
  countdownText: string;
}

export interface WorkspaceInsights {
  days: DailyCompletionBucket[];
  totalCompletedCount: number;
  totalCompletedBytes: number;
  last7DaysCompletedCount: number;
  last7DaysCompletedBytes: number;
  categoryBreakdown: CategoryStorageBreakdown[];
  scheduledTasks: ScheduledTaskInsight[];
}

export interface CommandSearchItem {
  id: string;
  title: string;
  subtitle?: string;
  keywords?: string[];
  group?: string;
}

export type TagTriState = "all" | "some" | "none";

const DAY_MS = 86_400_000;

function startOfLocalDay(ms: number): number {
  const d = new Date(ms);
  return new Date(d.getFullYear(), d.getMonth(), d.getDate()).getTime();
}

function formatLocalDateKey(ms: number): string {
  const d = new Date(ms);
  const y = d.getFullYear();
  const m = String(d.getMonth() + 1).padStart(2, "0");
  const day = String(d.getDate()).padStart(2, "0");
  return `${y}-${m}-${day}`;
}

function formatLocalDateLabel(ms: number): string {
  const d = new Date(ms);
  const m = String(d.getMonth() + 1).padStart(2, "0");
  const day = String(d.getDate()).padStart(2, "0");
  return `${m}/${day}`;
}

export function classifyInsightCategory(
  task: DownloadTask,
  inferCategoryFn: InferCategoryFn = defaultInferCategory
): InsightCategoryKey {
  if (task.task_kind === "bt" || task.category === "bt") {
    return "bt";
  }
  const inferred = inferCategoryFn(task.file_name, task.category);
  switch (inferred) {
    case "video":
    case "images":
    case "audio":
    case "archives":
      return inferred;
    default:
      return "other";
  }
}

export function formatCountdownText(
  remainingMs: number,
  locale: "zh-CN" | "en" = "zh-CN"
): string {
  if (!Number.isFinite(remainingMs) || remainingMs <= 0) {
    return locale === "en" ? "Due now" : "即将开始";
  }
  const totalMinutes = Math.ceil(remainingMs / 60_000);
  if (totalMinutes < 60) {
    return locale === "en"
      ? `in ${totalMinutes}m`
      : `${totalMinutes} 分钟后`;
  }
  const totalHours = Math.floor(totalMinutes / 60);
  const mins = totalMinutes % 60;
  if (totalHours < 24) {
    if (mins === 0) {
      return locale === "en"
        ? `in ${totalHours}h`
        : `${totalHours} 小时后`;
    }
    return locale === "en"
      ? `in ${totalHours}h ${mins}m`
      : `${totalHours} 小时 ${mins} 分后`;
  }
  const days = Math.floor(totalHours / 24);
  const hours = totalHours % 24;
  if (hours === 0) {
    return locale === "en" ? `in ${days}d` : `${days} 天后`;
  }
  return locale === "en"
    ? `in ${days}d ${hours}h`
    : `${days} 天 ${hours} 小时后`;
}

function taskByteSize(task: DownloadTask): number {
  const total = Number.isFinite(task.total_bytes) && task.total_bytes > 0
    ? task.total_bytes
    : 0;
  const downloaded = Number.isFinite(task.downloaded_bytes) && task.downloaded_bytes > 0
    ? task.downloaded_bytes
    : 0;
  return Math.max(total, downloaded);
}

/**
 * 基于真实任务列表计算 7 日完成统计、分类体积分布与计划任务倒计时。
 */
export function buildWorkspaceInsights(
  tasks: readonly DownloadTask[],
  nowMs: number = Date.now(),
  locale: "zh-CN" | "en" = "zh-CN",
  inferCategoryFn: InferCategoryFn = defaultInferCategory
): WorkspaceInsights {
  const todayStart = startOfLocalDay(nowMs);
  const days: DailyCompletionBucket[] = Array.from({ length: 7 }, (_, idx) => {
    const dayStart = todayStart - (6 - idx) * DAY_MS;
    return {
      dateKey: formatLocalDateKey(dayStart),
      label: formatLocalDateLabel(dayStart),
      startMs: dayStart,
      endMs: dayStart + DAY_MS,
      count: 0,
      bytes: 0,
      tasks: [],
    };
  });
  const dayMap = new Map<string, DailyCompletionBucket>(
    days.map((bucket) => [bucket.dateKey, bucket])
  );

  const categoryTotals = new Map<
    InsightCategoryKey,
    { count: number; bytes: number }
  >(INSIGHT_CATEGORY_KEYS.map((key) => [key, { count: 0, bytes: 0 }]));

  let totalCompletedCount = 0;
  let totalCompletedBytes = 0;
  const upcomingRaw: Array<{ task: DownloadTask; scheduledAt: number | null }> = [];

  for (const task of tasks) {
    if (task.status === "completed") {
      const size = taskByteSize(task);
      totalCompletedCount += 1;
      totalCompletedBytes += size;

      const catKey = classifyInsightCategory(task, inferCategoryFn);
      const catBucket = categoryTotals.get(catKey);
      if (catBucket) {
        catBucket.count += 1;
        catBucket.bytes += size;
      }

      const completedAt = task.completed_at ?? task.created_at;
      if (Number.isFinite(completedAt) && completedAt > 0) {
        const key = formatLocalDateKey(startOfLocalDay(completedAt));
        const dayBucket = dayMap.get(key);
        if (dayBucket) {
          dayBucket.count += 1;
          dayBucket.bytes += size;
          dayBucket.tasks.push(task);
        }
      }
    }

    if (
      task.status === "scheduled" ||
      (task.status === "queued" &&
        typeof task.scheduled_at === "number" &&
        Number.isFinite(task.scheduled_at) &&
        task.scheduled_at > nowMs)
    ) {
      const scheduledAt =
        typeof task.scheduled_at === "number" && Number.isFinite(task.scheduled_at)
          ? task.scheduled_at
          : null;
      upcomingRaw.push({ task, scheduledAt });
    }
  }

  let last7DaysCompletedCount = 0;
  let last7DaysCompletedBytes = 0;
  for (const day of days) {
    last7DaysCompletedCount += day.count;
    last7DaysCompletedBytes += day.bytes;
  }

  const categoryBreakdown: CategoryStorageBreakdown[] = INSIGHT_CATEGORY_KEYS.map(
    (key) => {
      const entry = categoryTotals.get(key) ?? { count: 0, bytes: 0 };
      const share =
        totalCompletedBytes > 0
          ? entry.bytes / totalCompletedBytes
          : totalCompletedCount > 0
          ? entry.count / totalCompletedCount
          : 0;
      return {
        key,
        count: entry.count,
        bytes: entry.bytes,
        share,
      };
    }
  ).sort((a, b) => b.bytes - a.bytes || b.count - a.count);

  upcomingRaw.sort((a, b) => {
    if (a.scheduledAt === null && b.scheduledAt === null) {
      return a.task.created_at - b.task.created_at;
    }
    if (a.scheduledAt === null) return 1;
    if (b.scheduledAt === null) return -1;
    return a.scheduledAt - b.scheduledAt;
  });

  const scheduledTasks: ScheduledTaskInsight[] = upcomingRaw.map(
    ({ task, scheduledAt }) => {
      const remainingMs =
        scheduledAt !== null ? Math.max(0, scheduledAt - nowMs) : 0;
      return {
        task,
        scheduledAt,
        remainingMs,
        countdownText:
          scheduledAt !== null
            ? formatCountdownText(remainingMs, locale)
            : locale === "en"
            ? "Unscheduled time"
            : "待定时间",
      };
    }
  );

  return {
    days,
    totalCompletedCount,
    totalCompletedBytes,
    last7DaysCompletedCount,
    last7DaysCompletedBytes,
    categoryBreakdown,
    scheduledTasks,
  };
}

function fuzzySubsequenceScore(text: string, needle: string): number {
  if (!needle) return 0;
  let ti = 0;
  let ni = 0;
  let consecutive = 0;
  let maxConsecutive = 0;
  let firstMatch = -1;

  while (ti < text.length && ni < needle.length) {
    if (text[ti] === needle[ni]) {
      if (firstMatch === -1) firstMatch = ti;
      consecutive += 1;
      if (consecutive > maxConsecutive) maxConsecutive = consecutive;
      ni += 1;
    } else {
      consecutive = 0;
    }
    ti += 1;
  }
  if (ni !== needle.length) return -1;
  return 10 + maxConsecutive * 4 - Math.min(firstMatch, 10);
}

function scoreField(field: string, token: string, weight: number): number {
  if (!field) return -1;
  const lower = field.toLowerCase();
  if (lower === token) return 100 * weight;
  if (lower.startsWith(token)) return 75 * weight;
  const idx = lower.indexOf(token);
  if (idx >= 0) return (55 - Math.min(idx, 20)) * weight;
  const fuzzy = fuzzySubsequenceScore(lower, token);
  return fuzzy >= 0 ? fuzzy * weight : -1;
}

/**
 * 模糊/子串匹配命令面板条目与任务条目。
 * 多词查询采用 AND 语义（每个词均需命中至少一个字段），并按匹配度降序排列。
 */
export function filterCommandItems<T extends CommandSearchItem>(
  items: readonly T[],
  query: string
): T[] {
  const normalized = query.trim().toLowerCase();
  if (!normalized) return [...items];

  const tokens = normalized.split(/\s+/).filter(Boolean);
  const scored: Array<{ item: T; score: number; index: number }> = [];

  for (let index = 0; index < items.length; index += 1) {
    const item = items[index];
    let totalScore = 0;
    let matchedAll = true;

    for (const token of tokens) {
      let bestTokenScore = -1;
      bestTokenScore = Math.max(bestTokenScore, scoreField(item.title, token, 3));
      if (item.subtitle) {
        bestTokenScore = Math.max(
          bestTokenScore,
          scoreField(item.subtitle, token, 1.5)
        );
      }
      if (item.group) {
        bestTokenScore = Math.max(
          bestTokenScore,
          scoreField(item.group, token, 1.2)
        );
      }
      if (item.keywords) {
        for (const kw of item.keywords) {
          bestTokenScore = Math.max(bestTokenScore, scoreField(kw, token, 2));
        }
      }
      if (bestTokenScore < 0) {
        matchedAll = false;
        break;
      }
      totalScore += bestTokenScore;
    }

    if (matchedAll) {
      scored.push({ item, score: totalScore, index });
    }
  }

  scored.sort((a, b) => b.score - a.score || a.index - b.index);
  return scored.map((entry) => entry.item);
}

/**
 * 计算多选任务中每个标签的三态勾选状态（全选 / 部分 / 未选）。
 */
export function computeTriStateTags(
  selectedTaskIds: readonly string[],
  taskTagsMap: TaskTagsMap,
  allTags: readonly Tag[]
): Record<string, TagTriState> {
  const result: Record<string, TagTriState> = {};
  const totalSelected = selectedTaskIds.length;

  if (totalSelected === 0) {
    for (const tag of allTags) {
      result[tag.id] = "none";
    }
    return result;
  }

  const tagCounts = new Map<string, number>();
  for (const taskId of selectedTaskIds) {
    const tagsForTask = taskTagsMap[taskId] ?? [];
    const seen = new Set<string>();
    for (const tag of tagsForTask) {
      if (!seen.has(tag.id)) {
        seen.add(tag.id);
        tagCounts.set(tag.id, (tagCounts.get(tag.id) ?? 0) + 1);
      }
    }
  }

  for (const tag of allTags) {
    const count = tagCounts.get(tag.id) ?? 0;
    if (count === 0) {
      result[tag.id] = "none";
    } else if (count === totalSelected) {
      result[tag.id] = "all";
    } else {
      result[tag.id] = "some";
    }
  }

  return result;
}

/**
 * 将用户编辑后的三态标签映射应用到单个任务的现有标签 ID 列表。
 * - "all": 确保附加
 * - "none": 确保移除
 * - "some": 保持该任务原有状态不变
 */
export function applyTriStateTagChanges(
  currentTagIds: readonly string[],
  triStateMap: Readonly<Record<string, TagTriState>>
): string[] {
  const next = new Set(currentTagIds);
  for (const [tagId, state] of Object.entries(triStateMap)) {
    if (state === "all") {
      next.add(tagId);
    } else if (state === "none") {
      next.delete(tagId);
    }
  }
  return Array.from(next);
}

export function formatSpeedLimitKbps(
  kbps: number,
  unlimitedLabel: string = "不限速"
): string {
  if (!Number.isFinite(kbps) || kbps <= 0) return unlimitedLabel;
  if (kbps >= 1024 && kbps % 1024 === 0) {
    return `${kbps / 1024} MB/s`;
  }
  if (kbps >= 1024) {
    return `${(kbps / 1024).toFixed(1)} MB/s`;
  }
  return `${Math.round(kbps)} KB/s`;
}
