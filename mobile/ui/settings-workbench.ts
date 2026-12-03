import type { ExtractorStatus, MobileAppSettings } from "./bridge";
import type { CompletedHistoryPolicy } from "./completed-history";
import { retryPolicyFromSettings } from "./model";
import type zhCN from "./locales/settings-zh-CN.json";

export type SettingsTextKey = keyof typeof zhCN;
export type SettingsTranslator = (key: SettingsTextKey, vars?: Record<string, string | number>) => string;

export type SettingsCategoryId = "all" | "storage" | "general" | "network" | "alerts" | "data";
export type SettingsGroupId =
  | "storageTools"
  | "appearanceDownloads"
  | "networkBt"
  | "alertsArchive"
  | "tagsBackup";

export type SettingsBlockId =
  | "folder"
  | "tools"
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

export type SummaryTone = "muted" | "active" | "ok";

export interface SummaryBadge {
  text: string;
  tone: SummaryTone;
}

export interface SettingsCategoryDef {
  id: SettingsCategoryId;
  labelKey: SettingsTextKey;
}

export interface SettingsGroupDef {
  id: SettingsGroupId;
  labelKey: SettingsTextKey;
  blocks: readonly SettingsBlockId[];
}

export interface SettingsBlockDef {
  id: SettingsBlockId;
  group: SettingsGroupId;
  category: Exclude<SettingsCategoryId, "all">;
  isFold: boolean;
  keywords: readonly string[];
}

export const SETTINGS_CATEGORIES: readonly SettingsCategoryDef[] = [
  { id: "all", labelKey: "catAll" },
  { id: "storage", labelKey: "catStorage" },
  { id: "general", labelKey: "catGeneral" },
  { id: "network", labelKey: "catNetwork" },
  { id: "alerts", labelKey: "catAlerts" },
  { id: "data", labelKey: "catData" },
] as const;

export const SETTINGS_GROUPS: readonly SettingsGroupDef[] = [
  { id: "storageTools", labelKey: "groupStorageTools", blocks: ["folder", "tools"] },
  { id: "appearanceDownloads", labelKey: "groupAppearanceDownloads", blocks: ["appearance", "downloads"] },
  { id: "alertsArchive", labelKey: "groupAlertsArchive", blocks: ["notifications", "archive"] },
  { id: "networkBt", labelKey: "groupNetworkBt", blocks: ["bt", "proxy", "retry", "extractor"] },
  { id: "tagsBackup", labelKey: "groupTagsBackup", blocks: ["tags", "taskList", "backup", "storageCache"] },
] as const;

export const SETTINGS_BLOCKS: Record<SettingsBlockId, SettingsBlockDef> = {
  folder: {
    id: "folder",
    group: "storageTools",
    category: "storage",
    isFold: false,
    keywords: [
      "下载保存目录", "保存目录", "目录", "路径", "文件夹", "更改目录", "打开目录", "自动保存", "分类子目录", "分目录归档", "统计", "可用空间",
      "download folder", "folder", "directory", "path", "storage", "auto save", "organize", "stats", "saf",
    ],
  },
  tools: {
    id: "tools",
    group: "storageTools",
    category: "storage",
    isFold: false,
    keywords: [
      "关于与检查更新", "关于", "更新", "版本", "诊断", "分类归档与任务模板", "模板", "站点登录态管理", "登录态", "cookie",
      "清理规则与预设", "清理规则", "计划任务与下载统计", "计划任务", "定时", "局域网扫码传链接", "局域网", "扫码", "快捷工具",
      "about", "update", "categories", "templates", "sessions", "sign-in", "rules", "presets", "schedule", "lan", "qr", "tools",
    ],
  },
  appearance: {
    id: "appearance",
    group: "appearanceDownloads",
    category: "general",
    isFold: false,
    keywords: [
      "外观与主题", "外观", "主题", "浅色", "深色", "暗黑", "跟随系统", "界面语言", "语言", "简体中文", "英文",
      "appearance", "theme", "light", "dark", "system", "language", "locale", "english", "chinese",
    ],
  },
  downloads: {
    id: "downloads",
    group: "appearanceDownloads",
    category: "general",
    isFold: false,
    keywords: [
      "下载与网络", "下载", "计量网络", "暂停", "剪贴板", "低内存", "sha-256", "校验", "直播", "mp4", "flv", "无损转",
      "默认媒体画质", "画质", "打开方式", "播放器", "同时下载", "并发", "每任务连接", "连接数", "多线程",
      "全局下载限速", "限速", "速度", "分时段限速", "时段", "同名文件", "重命名", "覆盖", "跳过", "默认完成动作", "完成动作",
      "downloads", "metered", "clipboard", "low memory", "verify", "sha256", "remux", "live", "quality", "player",
      "concurrency", "connections", "speed", "limit", "bandwidth", "schedule", "collision", "rename", "overwrite", "completion",
    ],
  },
  bt: {
    id: "bt",
    group: "networkBt",
    category: "network",
    isFold: false,
    keywords: [
      "bt 与磁力", "bt", "磁力", "种子", "做种", "分享率", "dht", "上传限速", "监听端口", "端口", "tracker", "订阅", "隐私",
      "bittorrent", "torrent", "magnet", "seed", "seeding", "ratio", "dht", "upload", "port", "tracker", "peers",
    ],
  },
  proxy: {
    id: "proxy",
    group: "networkBt",
    category: "network",
    isFold: true,
    keywords: [
      "代理配置与连通性测试", "文件下载代理", "代理", "系统代理", "直接连接", "直连", "手动代理", "代理地址", "用户名", "密码", "测试代理", "socks5", "http",
      "proxy", "direct", "manual", "socks5", "http", "https", "latency", "test proxy", "network",
    ],
  },
  retry: {
    id: "retry",
    group: "networkBt",
    category: "network",
    isFold: true,
    keywords: [
      "默认重试策略", "重试", "超时", "单连接超时", "任务总超时", "最大重试次数", "退避", "指数退避", "固定间隔", "网络",
      "retry", "timeout", "backoff", "exponential", "fixed", "attempts", "network",
    ],
  },
  extractor: {
    id: "extractor",
    group: "networkBt",
    category: "network",
    isFold: true,
    keywords: [
      "增强解析组件", "yt-dlp", "ytdlp", "媒体解析", "解析", "平台支持矩阵", "15 平台", "组件缓存", "视频网站",
      "extractor", "yt-dlp", "enhanced", "media", "sites", "matrix", "youtube", "bilibili",
    ],
  },
  notifications: {
    id: "notifications",
    group: "alertsArchive",
    category: "alerts",
    isFold: true,
    keywords: [
      "下载通知与提示音", "下载通知", "通知", "提示音", "铃声", "声音", "完成通知", "失败通知", "系统通知状态", "通知渠道", "权限",
      "notifications", "alerts", "sound", "channel", "android", "system notification",
    ],
  },
  archive: {
    id: "archive",
    group: "alertsArchive",
    category: "alerts",
    isFold: true,
    keywords: [
      "已完成任务归档", "归档", "历史", "自动归入历史", "超过天数", "主列表保留", "保留条数", "清理列表",
      "archive", "history", "completed", "auto archive", "days", "keep",
    ],
  },
  tags: {
    id: "tags",
    group: "tagsBackup",
    category: "data",
    isFold: true,
    keywords: [
      "标签管理", "标签", "颜色", "分类标签", "新建标签", "编辑标签", "删除标签",
      "tags", "tag", "label", "color", "manage tags",
    ],
  },
  taskList: {
    id: "taskList",
    group: "tagsBackup",
    category: "data",
    isFold: true,
    keywords: [
      "任务清单 json", "任务清单", "导出任务", "导入任务", "json", "迁移", "链接清单",
      "task list", "json", "export", "import", "tasks",
    ],
  },
  backup: {
    id: "backup",
    group: "tagsBackup",
    category: "data",
    isFold: true,
    keywords: [
      "配置备份与恢复", "备份", "恢复", "加密备份", "密码保护", "脱敏配置", "导出", "导入", "最近链接", "迁移",
      "backup", "restore", "encrypted", "password", "export", "import", "migrate",
    ],
  },
  storageCache: {
    id: "storageCache",
    group: "tagsBackup",
    category: "storage",
    isFold: false,
    keywords: [
      "存储与缓存", "存储", "缓存", "清理媒体缩略图", "缩略图", "检查下载残留", "残留", "临时分片", "分片", "空间", "清理",
      "storage", "cache", "thumbnails", "residue", "leftover", "parts", "clean", "clear",
    ],
  },
};

const ALL_BLOCK_IDS: readonly SettingsBlockId[] = Object.keys(SETTINGS_BLOCKS) as SettingsBlockId[];

const BLOCK_CORPUS: Record<SettingsBlockId, string> = (() => {
  const map = {} as Record<SettingsBlockId, string>;
  for (const id of ALL_BLOCK_IDS) {
    map[id] = SETTINGS_BLOCKS[id].keywords.join(" ").toLowerCase();
  }
  return map;
})();

export function normalizeSearchTokens(query: string): string[] {
  return query
    .trim()
    .toLowerCase()
    .split(/[\s/·,，、]+/)
    .filter(Boolean);
}

export function matchesBlockSearch(blockId: SettingsBlockId, query: string): boolean {
  const tokens = normalizeSearchTokens(query);
  if (tokens.length === 0) return true;
  const corpus = BLOCK_CORPUS[blockId];
  return tokens.every(token => corpus.includes(token));
}

export function isBlockVisible(
  blockId: SettingsBlockId,
  category: SettingsCategoryId,
  query: string,
): boolean {
  const tokens = normalizeSearchTokens(query);
  if (tokens.length > 0) return matchesBlockSearch(blockId, query);
  if (category === "all") return true;
  return SETTINGS_BLOCKS[blockId].category === category;
}

export function getVisibleBlockIds(
  category: SettingsCategoryId,
  query: string,
  hasLoadedSettings = true,
): SettingsBlockId[] {
  const available = hasLoadedSettings
    ? ALL_BLOCK_IDS
    : (["folder", "tools"] as const);
  return available.filter(id => isBlockVisible(id, category, query));
}

export function shouldShowGroupHeader(
  groupId: SettingsGroupId,
  category: SettingsCategoryId,
  query: string,
  hasLoadedSettings = true,
): boolean {
  if (category !== "all" || normalizeSearchTokens(query).length > 0) return false;
  const group = SETTINGS_GROUPS.find(item => item.id === groupId);
  if (!group) return false;
  if (!hasLoadedSettings) return groupId === "storageTools";
  return group.blocks.length > 0;
}

export function formatProxySummary(
  mode: MobileAppSettings["proxy_mode"],
  t: SettingsTranslator,
): SummaryBadge {
  if (mode === "none") return { text: t("summaryProxyDirect"), tone: "muted" };
  if (mode === "manual") return { text: t("summaryProxyManual"), tone: "active" };
  return { text: t("summaryProxySystem"), tone: "muted" };
}

export function formatBtSummary(
  settings: MobileAppSettings,
  t: SettingsTranslator,
): SummaryBadge {
  const dhtOn = settings.bt_dht_enabled !== false;
  const seedOn = Boolean(settings.bt_seed_enabled);
  return {
    text: t("summaryBtState", {
      dht: t(dhtOn ? "summaryOn" : "summaryOff"),
      seed: t(seedOn ? "summaryOn" : "summaryOff"),
    }),
    tone: seedOn ? "active" : "muted",
  };
}

export function formatTrackersSummary(
  settings: MobileAppSettings,
  t: SettingsTranslator,
): SummaryBadge {
  const extraCount = (settings.bt_extra_trackers || "")
    .split("\n")
    .map(line => line.trim())
    .filter(Boolean).length;
  if (extraCount > 0) return { text: t("summaryTrackersCount", { count: extraCount }), tone: "active" };
  if (settings.bt_tracker_subscribe_url?.trim()) return { text: t("summaryTrackersSubscribed"), tone: "active" };
  return { text: t("summaryTrackersDefault"), tone: "muted" };
}

export function formatRetrySummary(
  settings: MobileAppSettings,
  t: SettingsTranslator,
): SummaryBadge {
  const policy = retryPolicyFromSettings(settings);
  const key = policy.backoff === "fixed" ? "summaryRetryFixed" : "summaryRetryExp";
  return {
    text: t(key, { count: policy.max_retries }),
    tone: "muted",
  };
}

export function formatNotificationSummary(
  settings: MobileAppSettings,
  t: SettingsTranslator,
): SummaryBadge {
  const enabled = settings.notifications !== false;
  if (!enabled) return { text: t("summaryDisabled"), tone: "muted" };
  const complete = settings.notify_on_complete !== false;
  const failure = settings.notify_on_failure !== false;
  if (complete && failure) return { text: t("summaryEnabled"), tone: "ok" };
  if (!complete && !failure) return { text: t("summaryBasic"), tone: "muted" };
  return { text: t("summaryPartial"), tone: "active" };
}

export function formatArchiveSummary(
  policy: CompletedHistoryPolicy,
  t: SettingsTranslator,
): SummaryBadge {
  if (!policy.enabled) return { text: t("summaryManualArchive"), tone: "muted" };
  if (policy.days > 0) {
    return { text: t("summaryAutoArchiveDays", { days: policy.days }), tone: "active" };
  }
  return { text: t("summaryAutoArchive"), tone: "active" };
}

export function formatExtractorSummary(
  extractor: ExtractorStatus | null,
  t: SettingsTranslator,
): SummaryBadge {
  if (extractor?.installed) {
    return {
      text: extractor.version ? `v${extractor.version}` : t("summaryExtractorInstalled"),
      tone: "ok",
    };
  }
  return { text: t("summaryExtractorMissing"), tone: "muted" };
}

export function formatTagsSummary(count: number, t: SettingsTranslator): SummaryBadge {
  return count > 0
    ? { text: t("summaryTagsCount", { count }), tone: "active" }
    : { text: t("summaryTagsEmpty"), tone: "muted" };
}

export function formatBackupSummary(protectedMode: boolean, t: SettingsTranslator): SummaryBadge {
  return protectedMode
    ? { text: t("summaryBackupEncrypted"), tone: "active" }
    : { text: t("summaryBackupLocal"), tone: "muted" };
}
