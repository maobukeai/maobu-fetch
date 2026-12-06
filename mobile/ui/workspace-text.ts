import type { MainTab } from "./BottomNav";
import { createMobileMessages, type MobileText } from "./locale";
import type { FileTypeTab, SortDirection, SortKey, StatusTab } from "./model";
import type { DateRange } from "./task-filter-model";
import en from "./locales/workspace.en.json";
import zhCN from "./locales/workspace.zh-CN.json";

type Key = keyof typeof zhCN;
export const { translate: translateWorkspace, text: workspaceText, useText: useWorkspaceText } = createMobileMessages(zhCN, en);

export const PAGE_LABELS = { tasks: "page.tasks", media: "page.media", settings: "page.settings" } as const satisfies Record<MainTab, Key>;
export const STATUS_LABELS = {
  全部: "tab.all", 进行中: "tab.active", 已完成: "tab.completed", 未完成: "tab.incomplete", 历史: "tab.history",
} as const satisfies Record<StatusTab, Key>;
export const FILE_TYPE_LABELS = {
  全部: "tab.all", 视频: "type.video", 图片: "type.image", 音频: "type.audio", 压缩包: "type.archive", BT: "type.bt",
} as const satisfies Record<FileTypeTab, Key>;
export const SORT_LABELS = {
  最新添加: "sort.added", 文件名: "sort.name", 文件大小: "sort.size", 下载速度: "sort.speed", 完成时间: "sort.completed", 队列顺序: "sort.queue",
} as const satisfies Record<SortKey, Key>;
export const SHORT_SORT_LABELS = {
  最新添加: "sortShort.added", 文件名: "sortShort.name", 文件大小: "sortShort.size", 下载速度: "sortShort.speed", 完成时间: "sortShort.completed", 队列顺序: "sortShort.queue",
} as const satisfies Record<SortKey, Key>;
export const DIRECTION_LABELS = {
  default: "direction.default", asc: "direction.asc", desc: "direction.desc",
} as const satisfies Record<SortDirection, Key>;
export const DATE_LABELS = {
  all: "date.all", today: "date.today", "7d": "date.7d", "30d": "date.30d", custom: "date.custom",
} as const satisfies Record<DateRange, Key>;

export function workspaceSourceLabel(source: string, text: MobileText<Key> = workspaceText): string {
  const key = `source.${source}` as Key;
  return Object.prototype.hasOwnProperty.call(zhCN, key) ? text(key) : source;
}
