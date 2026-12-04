import type { TaskStatus } from "../../src/types";
import type { DownloadTask, TaskTagsMap } from "./bridge";
import { labels, taskDomain, type SortDirection, type SortKey, type StatusTab } from "./model";

export type DateRange = "all" | "today" | "7d" | "30d" | "custom";
export type TaskDateField = "created_at" | "completed_at";

export interface MobileFilter {
  sort: SortKey;
  sortDirection: SortDirection;
  tagIds: string[];
  statuses: TaskStatus[];
  sources: string[];
  sizeMin: number | null;
  sizeMax: number | null;
  date: DateRange;
  dateStart: string;
  dateEnd: string;
  domain: string;
}

export const SORTS: SortKey[] = ["最新添加", "文件名", "文件大小", "下载速度", "完成时间", "队列顺序"];
export const DATE_RANGES: readonly DateRange[] = ["all", "today", "7d", "30d", "custom"];
export const TASK_STATUSES = Object.keys(labels) as TaskStatus[];
export const MIB = 1024 ** 2;
export const GIB = 1024 ** 3;
export const EMPTY_FILTER: MobileFilter = {
  sort: "最新添加", sortDirection: "default", tagIds: [], statuses: [], sources: [], sizeMin: null, sizeMax: null,
  date: "all", dateStart: "", dateEnd: "", domain: "",
};

export type MobileSizePresetId = "all" | "lt10m" | "10m-100m" | "100m-1g" | "ge1g";

export interface MobileSizePreset {
  id: MobileSizePresetId;
  sizeMin: number | null;
  sizeMax: number | null;
}

export const MOBILE_SIZE_PRESETS: readonly MobileSizePreset[] = [
  { id: "all", sizeMin: null, sizeMax: null },
  { id: "lt10m", sizeMin: null, sizeMax: 10 * MIB },
  { id: "10m-100m", sizeMin: 10 * MIB, sizeMax: 100 * MIB },
  { id: "100m-1g", sizeMin: 100 * MIB, sizeMax: GIB },
  { id: "ge1g", sizeMin: GIB, sizeMax: null },
] as const;

export function isSizePresetSelected(filter: MobileFilter, preset: MobileSizePreset): boolean {
  return filter.sizeMin === preset.sizeMin && filter.sizeMax === preset.sizeMax;
}

export function applySizePreset(filter: MobileFilter, preset: MobileSizePreset): MobileFilter {
  return { ...filter, sizeMin: preset.sizeMin, sizeMax: preset.sizeMax };
}

export type MobileSmartPresetId = "today" | "large" | "attention" | "active";

export interface MobileSmartPreset {
  id: MobileSmartPresetId;
  date?: DateRange;
  sizeMin?: number | null;
  sizeMax?: number | null;
  statuses?: readonly TaskStatus[];
}

export const MOBILE_SMART_PRESETS: readonly MobileSmartPreset[] = [
  { id: "today", date: "today" },
  { id: "large", sizeMin: 100 * MIB, sizeMax: null },
  { id: "attention", statuses: ["failed", "interrupted", "remote-changed", "paused-by-low-disk"] },
  { id: "active", statuses: ["downloading", "queued", "verifying", "waiting-network"] },
] as const;

function sameStatusSet(a: readonly TaskStatus[], b: readonly TaskStatus[]): boolean {
  return a.length === b.length && a.every(status => b.includes(status));
}

export function isSmartPresetActive(filter: MobileFilter, preset: MobileSmartPreset): boolean {
  if (preset.date !== undefined && filter.date !== preset.date) return false;
  if (preset.sizeMin !== undefined && filter.sizeMin !== preset.sizeMin) return false;
  if (preset.sizeMax !== undefined && filter.sizeMax !== preset.sizeMax) return false;
  if (preset.statuses !== undefined && !sameStatusSet(filter.statuses, preset.statuses)) return false;
  return true;
}

export function toggleSmartPreset(filter: MobileFilter, preset: MobileSmartPreset): MobileFilter {
  const active = isSmartPresetActive(filter, preset);
  const next: MobileFilter = { ...filter };
  if (preset.date !== undefined) {
    next.date = active ? "all" : preset.date;
    next.dateStart = "";
    next.dateEnd = "";
  }
  if (preset.sizeMin !== undefined || preset.sizeMax !== undefined) {
    next.sizeMin = active ? null : (preset.sizeMin ?? null);
    next.sizeMax = active ? null : (preset.sizeMax ?? null);
  }
  if (preset.statuses !== undefined) {
    next.statuses = active ? [] : [...preset.statuses];
  }
  return next;
}

function textList(value: unknown): string[] {
  return Array.isArray(value) ? [...new Set(value.filter((item): item is string => typeof item === "string" && Boolean(item.trim())))] : [];
}

function byteLimit(value: unknown): number | null {
  return typeof value === "number" && Number.isFinite(value) && value >= 0 ? value : null;
}

function localDay(year: number, month: number, day: number): number {
  const date = new Date(0);
  date.setHours(0, 0, 0, 0);
  date.setFullYear(year, month - 1, day);
  return date.setHours(0, 0, 0, 0);
}

function parseDateInput(value: unknown): [number, number, number] | undefined {
  if (typeof value !== "string" || value.length !== 10 || !/^\d{4}-\d{2}-\d{2}$/.test(value)) return;
  const [year, month, day] = value.split("-").map(Number);
  const date = new Date(`${value}T00:00:00Z`);
  if (year > 0 && date.getUTCFullYear() === year && date.getUTCMonth() + 1 === month && date.getUTCDate() === day) {
    return [year, month, day];
  }
}

export function taskDateField(tab: StatusTab): TaskDateField {
  return tab === "历史" || tab === "已完成" ? "completed_at" : "created_at";
}

export function hasDateFilter(filter: MobileFilter): boolean {
  return filter.date === "custom" ? Boolean(filter.dateStart || filter.dateEnd) : filter.date !== "all";
}

export function hasInvertedDateRange(filter: MobileFilter): boolean {
  return filter.date === "custom" && Boolean(filter.dateStart && filter.dateEnd && filter.dateStart > filter.dateEnd);
}

export function normalizeSavedFilter(raw: unknown): MobileFilter {
  if (typeof raw === "string") {
    try { raw = JSON.parse(raw); }
    catch { return EMPTY_FILTER; }
  }
  const value = raw && typeof raw === "object" ? raw as Record<string, unknown> : {};
  const sort = SORTS.find(item => item === value.sort) ?? EMPTY_FILTER.sort;
  let date = DATE_RANGES.find(key => key === value.date) ?? "all";
  let dateStart = date === "custom" && parseDateInput(value.dateStart) ? String(value.dateStart) : "";
  let dateEnd = date === "custom" && parseDateInput(value.dateEnd) ? String(value.dateEnd) : "";
  if (date === "custom" && ((!dateStart && !dateEnd) || (dateStart && dateEnd && dateStart > dateEnd))) {
    date = "all";
    dateStart = dateEnd = "";
  }
  const sortDirection = sort !== "队列顺序" && (value.sortDirection === "asc" || value.sortDirection === "desc") ? value.sortDirection : "default";
  const tagIds = textList(Array.isArray(value.tagIds) ? value.tagIds : [value.tagId]);
  const statuses = textList(value.statuses).filter((status): status is TaskStatus => TASK_STATUSES.includes(status as TaskStatus));
  const sizeMin = byteLimit(value.sizeMin);
  const sizeMax = byteLimit(value.sizeMax);
  return { sort, sortDirection, date, dateStart, dateEnd, tagIds, statuses, sources: textList(value.sources), sizeMin, sizeMax,
    domain: typeof value.domain === "string" ? value.domain : "" };
}

export function countActiveFilters(filter: MobileFilter): number {
  return Number(filter.sort !== EMPTY_FILTER.sort || filter.sortDirection !== "default") + filter.tagIds.length
    + filter.statuses.length + filter.sources.length + Number(hasDateFilter(filter)) + Number(Boolean(filter.domain))
    + Number(filter.sizeMin !== null || filter.sizeMax !== null);
}

export function sameFilter(a: MobileFilter, b: MobileFilter): boolean {
  const sameValues = (one: string[], two: string[]) => one.length === two.length && one.every(value => two.includes(value));
  const sameDates = (!hasDateFilter(a) && !hasDateFilter(b)) || (a.date === b.date
    && (a.date !== "custom" || (a.dateStart === b.dateStart && a.dateEnd === b.dateEnd)));
  return a.sort === b.sort && a.sortDirection === b.sortDirection && sameDates && a.domain === b.domain
    && a.sizeMin === b.sizeMin && a.sizeMax === b.sizeMax && sameValues(a.statuses, b.statuses)
    && sameValues(a.tagIds, b.tagIds) && sameValues(a.sources, b.sources);
}

export function matchesMobileMetadataFilter(task: DownloadTask, filter: MobileFilter, taskTags: TaskTagsMap): boolean {
  if (filter.statuses.length && !filter.statuses.includes(task.status)) return false;
  if (filter.sources.length && !filter.sources.includes(task.source)) return false;
  if (filter.tagIds.length) {
    const tags = taskTags[task.id] ?? [];
    if (!filter.tagIds.every(id => tags.some(tag => tag.id === id))) return false;
  }
  if (filter.domain && taskDomain(task) !== filter.domain) return false;
  if (filter.sizeMin !== null && task.total_bytes < filter.sizeMin) return false;
  if (filter.sizeMax !== null && (task.total_bytes <= 0 || task.total_bytes > filter.sizeMax)) return false;
  return true;
}

export function taskDateMatcher(filter: MobileFilter, field: TaskDateField, current = Date.now()): (task: DownloadTask) => boolean {
  if (!hasDateFilter(filter)) return () => true;
  if (hasInvertedDateRange(filter)) return () => false;
  let start: number;
  let end: number;
  if (filter.date === "custom") {
    const first = parseDateInput(filter.dateStart);
    const last = parseDateInput(filter.dateEnd);
    start = first ? localDay(...first) : -Infinity;
    end = last ? localDay(last[0], last[1], last[2] + 1) : Infinity;
  } else {
    const now = new Date(current);
    const daysBack = filter.date === "7d" ? 6 : filter.date === "30d" ? 29 : 0;
    start = localDay(now.getFullYear(), now.getMonth() + 1, now.getDate() - daysBack);
    end = localDay(now.getFullYear(), now.getMonth() + 1, now.getDate() + 1);
  }
  return task => {
    // 遗留与取消记录可能没有完成时间。有日期条件时只匹配实际完成日期。
    const date = task[field];
    return typeof date === "number" && Number.isFinite(date) && date > 0 && date >= start && date < end;
  };
}

export function toggleFilterValue<T>(values: T[], value: T): T[] {
  return values.includes(value) ? values.filter(item => item !== value) : [...values, value];
}

