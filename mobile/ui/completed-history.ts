import type { DownloadTask } from "./bridge";

export interface CompletedHistoryPolicy {
  enabled: boolean;
  days: number;
  keepCompleted: number;
}

const STORAGE_KEY = "maobu_mobile_completed_history_v1";
const DAY_MS = 86_400_000;
const DEFAULT_POLICY: CompletedHistoryPolicy = { enabled: false, days: 30, keepCompleted: 100 };
export const MAX_HISTORY_DAYS = 3650;
export const MAX_VISIBLE_COMPLETED = 100000;

export function normalizeCompletedHistoryPolicy(value: unknown): CompletedHistoryPolicy {
  const policy = (value && typeof value === "object" ? value : {}) as Partial<CompletedHistoryPolicy>;
  return {
    enabled: policy.enabled === true,
    days: policyLimit(policy.days, MAX_HISTORY_DAYS, DEFAULT_POLICY.days),
    keepCompleted: policyLimit(policy.keepCompleted, MAX_VISIBLE_COMPLETED, DEFAULT_POLICY.keepCompleted),
  };
}

function policyLimit(value: unknown, max: number, fallback: number): number {
  return typeof value === "number" && Number.isInteger(value) && value >= 0 && value <= max ? value : fallback;
}

export function loadCompletedHistoryPolicy(): CompletedHistoryPolicy {
  try {
    return normalizeCompletedHistoryPolicy(JSON.parse(window.localStorage.getItem(STORAGE_KEY) ?? "null"));
  } catch {
    return { ...DEFAULT_POLICY };
  }
}

export function saveCompletedHistoryPolicy(policy: CompletedHistoryPolicy) {
  try {
    window.localStorage.setItem(STORAGE_KEY, JSON.stringify(normalizeCompletedHistoryPolicy(policy)));
  } catch {
    throw new Error("无法保存历史归档设置，请重试");
  }
}

type Completion = Pick<DownloadTask, "id" | "status" | "completed_at">;

export function completedHistoryIds(tasks: readonly Completion[], policy: CompletedHistoryPolicy, now = Date.now()): Set<string> {
  const archived = new Set<string>();
  if (!policy.enabled) return archived;

  const remaining: { id: string; completedAt: number }[] = [];
  const oldestAllowed = now - policy.days * DAY_MS;
  for (const task of tasks) {
    if (task.status !== "completed") continue;
    const completedAt = typeof task.completed_at === "number" && Number.isFinite(task.completed_at)
      ? task.completed_at : 0;
    if (policy.days > 0 && completedAt > 0 && completedAt < oldestAllowed) archived.add(task.id);
    else remaining.push({ id: task.id, completedAt });
  }

  const overflow = remaining.length - policy.keepCompleted;
  if (overflow > 0) {
    remaining.sort((a, b) => a.completedAt - b.completedAt);
    for (const task of remaining.slice(0, overflow)) archived.add(task.id);
  }
  return archived;
}
