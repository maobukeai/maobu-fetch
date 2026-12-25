import type { DownloadDirConfig, MobileAppSettings } from "./bridge";
import type { CompletedHistoryPolicy } from "./completed-history";
import { bytes, SPEED_PRESETS } from "./model";
import type { SettingsDraftSnapshot } from "./settings-dirty";
import {
  formatArchiveSummary,
  formatBtSummary,
  formatNotificationSummary,
  formatProxySummary,
  matchesBlockSearch,
  normalizeSearchTokens,
  type SettingsTextKey,
  type SettingsTranslator,
} from "./settings-workbench";
import type { MobileLocale } from "./locale";

export type SettingsHubSubPage =
  | "downloads"
  | "network"
  | "alerts"
  | "tools"
  | "data";

export type SettingsSubPage =
  | SettingsHubSubPage
  | "about"
  | "categories"
  | "sessions"
  | "rules"
  | "schedule";

export type SettingsFocusTarget =
  | "appearance"
  | "folder"
  | "storageCache"
  | "downloads"
  | "bt"
  | "proxy"
  | "retry"
  | "extractor"
  | "notifications"
  | "archive"
  | "tags"
  | "taskList"
  | "backup"
  | "toolCategories"
  | "toolSessions"
  | "toolRules"
  | "toolSchedule";

export interface SettingsSearchItem {
  id: string;
  labelKey: SettingsTextKey;
  breadcrumbKey: SettingsTextKey;
  subPage: SettingsSubPage | "lan" | null;
  focusTarget?: SettingsFocusTarget;
  blockId?:
    | "folder"
    | "appearance"
    | "downloads"
    | "bt"
    | "proxy"
    | "retry"
    | "extractor"
    | "notifications"
    | "archive"
    | "tags"
    | "taskList"
    | "backup"
    | "storageCache";
  keywords: readonly string[];
}

export const SETTINGS_SEARCH_ITEMS: readonly SettingsSearchItem[] = [
  { id: "appearance", labelKey: "appearance", breadcrumbKey: "hubGroupGeneral", subPage: null, focusTarget: "appearance", blockId: "appearance", keywords: [] },
  { id: "folder", labelKey: "saveFolder", breadcrumbKey: "hubGroupGeneral", subPage: null, focusTarget: "folder", blockId: "folder", keywords: [] },
  { id: "storageCache", labelKey: "storage", breadcrumbKey: "hubGroupGeneral", subPage: null, focusTarget: "storageCache", blockId: "storageCache", keywords: [] },
  { id: "downloads", labelKey: "downloads", breadcrumbKey: "hubDownloads", subPage: "downloads", focusTarget: "downloads", blockId: "downloads", keywords: [] },
  { id: "bt", labelKey: "bt", breadcrumbKey: "hubNetwork", subPage: "network", focusTarget: "bt", blockId: "bt", keywords: [] },
  { id: "proxy", labelKey: "proxy", breadcrumbKey: "hubNetwork", subPage: "network", focusTarget: "proxy", blockId: "proxy", keywords: [] },
  { id: "retry", labelKey: "retry", breadcrumbKey: "hubNetwork", subPage: "network", focusTarget: "retry", blockId: "retry", keywords: [] },
  { id: "extractor", labelKey: "extractor", breadcrumbKey: "hubNetwork", subPage: "network", focusTarget: "extractor", blockId: "extractor", keywords: [] },
  { id: "notifications", labelKey: "notifications", breadcrumbKey: "hubAlerts", subPage: "alerts", focusTarget: "notifications", blockId: "notifications", keywords: [] },
  { id: "archive", labelKey: "archive", breadcrumbKey: "hubAlerts", subPage: "alerts", focusTarget: "archive", blockId: "archive", keywords: [] },
  { id: "tags", labelKey: "tags", breadcrumbKey: "hubData", subPage: "data", focusTarget: "tags", blockId: "tags", keywords: [] },
  { id: "taskList", labelKey: "taskList", breadcrumbKey: "hubData", subPage: "data", focusTarget: "taskList", blockId: "taskList", keywords: [] },
  { id: "backup", labelKey: "backup", breadcrumbKey: "hubData", subPage: "data", focusTarget: "backup", blockId: "backup", keywords: [] },
  {
    id: "categories",
    labelKey: "categories",
    breadcrumbKey: "hubTools",
    subPage: "tools",
    focusTarget: "toolCategories",
    keywords: ["分类归档与任务模板", "分类", "归档", "子目录", "模板", "域名模板", "categories", "templates", "domain"],
  },
  {
    id: "sessions",
    labelKey: "sessions",
    breadcrumbKey: "hubTools",
    subPage: "tools",
    focusTarget: "toolSessions",
    keywords: ["站点登录态管理", "登录态", "cookie", "会话", "命名模板", "抖音", "b站", "网盘", "sessions", "sign-in", "login"],
  },
  {
    id: "rules",
    labelKey: "rules",
    breadcrumbKey: "hubTools",
    subPage: "tools",
    focusTarget: "toolRules",
    keywords: ["清理规则与预设", "清理规则", "去广告", "文件名", "限速档位", "presets", "cleanup", "rules"],
  },
  {
    id: "schedule",
    labelKey: "schedule",
    breadcrumbKey: "hubTools",
    subPage: "tools",
    focusTarget: "toolSchedule",
    keywords: ["计划任务与下载统计", "计划任务", "定时", "统计", "累计完成", "schedule", "stats", "statistics"],
  },
  {
    id: "lan",
    labelKey: "lan",
    breadcrumbKey: "hubTools",
    subPage: "lan",
    keywords: ["局域网扫码传链接", "局域网", "扫码", "投递", "电脑", "互传", "lan", "qr", "drop"],
  },
  {
    id: "about",
    labelKey: "about",
    breadcrumbKey: "hubGroupAbout",
    subPage: "about",
    keywords: ["关于与检查更新", "关于", "更新", "版本", "诊断", "日志", "开源", "协议", "矩阵", "about", "update", "version", "diagnostics"],
  },
] as const;

export function searchSettingsHub(query: string): SettingsSearchItem[] {
  const tokens = normalizeSearchTokens(query);
  if (tokens.length === 0) return [];
  return SETTINGS_SEARCH_ITEMS.filter(item => {
    if (item.blockId && matchesBlockSearch(item.blockId, query)) return true;
    const corpus = item.keywords.join(" ").toLowerCase();
    return corpus.length > 0 && tokens.every(token => corpus.includes(token));
  });
}

const DOWNLOADS_KEYS: ReadonlyArray<keyof MobileAppSettings> = [
  "metered_auto_pause",
  "low_memory_mode",
  "verify_after_download",
  "live_remux_mp4",
  "open_file_action",
  "concurrent_downloads",
  "connections_per_download",
  "speed_limit_kbps",
  "scheduled_limit",
  "default_collision_policy",
];

const NETWORK_KEYS: ReadonlyArray<keyof MobileAppSettings> = [
  "bt_seed_enabled",
  "bt_seed_ratio",
  "bt_dht_enabled",
  "bt_upload_limit_kbps",
  "bt_listen_port",
  "bt_tracker_subscribe_url",
  "bt_extra_trackers",
  "default_retry_policy",
  "proxy_mode",
  "proxy_url",
  "proxy_username",
];

const ALERTS_KEYS: ReadonlyArray<keyof MobileAppSettings> = [
  "notifications",
  "notify_on_complete",
  "completion_sound_enabled",
  "notify_sound_enabled",
  "notify_on_failure",
  "notify_failure_sound_enabled",
];

function sameValue(a: unknown, b: unknown): boolean {
  if (a === b) return true;
  if (a == null || b == null) return false;
  if (typeof a === "object" && typeof b === "object") {
    return JSON.stringify(a) === JSON.stringify(b);
  }
  return false;
}

export function getDirtySubPages(
  baseline: SettingsDraftSnapshot | null,
  current: SettingsDraftSnapshot,
): Partial<Record<SettingsHubSubPage, boolean>> {
  if (!baseline) return {};
  const downloadsDirty = DOWNLOADS_KEYS.some(k => !sameValue(baseline.settings[k], current.settings[k]))
    || baseline.clipboard !== current.clipboard
    || baseline.quality !== current.quality
    || baseline.defaultCompletion !== current.defaultCompletion;
  const networkDirty = NETWORK_KEYS.some(k => !sameValue(baseline.settings[k], current.settings[k]))
    || current.proxyPasswordInput.length > 0
    || current.clearProxyPwd;
  const alertsDirty = ALERTS_KEYS.some(k => !sameValue(baseline.settings[k], current.settings[k]))
    || !sameValue(baseline.completedHistory, current.completedHistory);
  return {
    ...(downloadsDirty ? { downloads: true } : {}),
    ...(networkDirty ? { network: true } : {}),
    ...(alertsDirty ? { alerts: true } : {}),
  };
}

export function formatHubFolderSummary(
  dir: DownloadDirConfig,
  availBytes: number,
  t: SettingsTranslator,
): string {
  if (availBytes > 0) return t("hubFreeSpace", { size: bytes(availBytes) });
  const raw = (dir.label || "Download/MaobuFetch").trim();
  const parts = raw.split("/").filter(Boolean);
  return parts.length > 1 ? parts[parts.length - 1] : raw;
}

export function formatHubDownloadsSummary(
  settings: MobileAppSettings | undefined,
  t: SettingsTranslator,
): string {
  if (!settings) return "";
  const concurrency = settings.concurrent_downloads ?? 3;
  const connections = settings.connections_per_download ?? 8;
  const limit = settings.speed_limit_kbps ?? 0;
  const preset = SPEED_PRESETS.find(item => item.kbps === limit);
  const speedText = limit <= 0 ? t("unlimited") : (preset ? preset.label : `${bytes(limit * 1024)}/s`);
  return `${t("taskCount", { count: concurrency })} · ${t("connectionCount", { count: connections })} · ${speedText}`;
}

export function formatHubNetworkSummary(
  settings: MobileAppSettings | undefined,
  t: SettingsTranslator,
): string {
  if (!settings) return "";
  const proxy = formatProxySummary(settings.proxy_mode, t).text;
  const btRaw = formatBtSummary(settings, t).text;
  const bt = btRaw.split("·")[0]?.trim() || "";
  return bt ? `${proxy} · ${bt}` : proxy;
}

export function formatHubAlertsSummary(
  settings: MobileAppSettings | undefined,
  policy: CompletedHistoryPolicy,
  t: SettingsTranslator,
): string {
  const notify = settings ? formatNotificationSummary(settings, t).text : "";
  const archive = formatArchiveSummary(policy, t).text;
  return notify ? `${notify} · ${archive}` : archive;
}

export function formatHubDataSummary(
  tagCount: number,
  t: SettingsTranslator,
): string {
  return tagCount > 0 ? t("hubTagsCount", { count: tagCount }) : t("hubTagsEmpty");
}

export function isHubSubPage(sub: SettingsSubPage | null): sub is SettingsHubSubPage {
  return sub === "downloads"
    || sub === "network"
    || sub === "alerts"
    || sub === "tools"
    || sub === "data";
}
