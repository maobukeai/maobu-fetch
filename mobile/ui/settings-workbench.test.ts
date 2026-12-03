import {
  SETTINGS_CATEGORIES,
  SETTINGS_GROUPS,
  formatArchiveSummary,
  formatBackupSummary,
  formatBtSummary,
  formatExtractorSummary,
  formatNotificationSummary,
  formatProxySummary,
  formatRetrySummary,
  formatTagsSummary,
  formatTrackersSummary,
  getVisibleBlockIds,
  isBlockVisible,
  matchesBlockSearch,
  normalizeSearchTokens,
  shouldShowGroupHeader,
} from "./settings-workbench";
import { cloneSettingsSnapshot, countSettingsChanges, type SettingsDraftSnapshot } from "./settings-dirty";
import { translateSettings } from "./settings-text";

function assertEqual(actual: unknown, expected: unknown, label: string) {
  if (JSON.stringify(actual) !== JSON.stringify(expected)) {
    throw new Error(`${label}: expected ${JSON.stringify(expected)}, got ${JSON.stringify(actual)}`);
  }
}

const zh = (key: Parameters<typeof translateSettings>[1], vars?: Record<string, string | number>) =>
  translateSettings("zh-CN", key, vars);
const en = (key: Parameters<typeof translateSettings>[1], vars?: Record<string, string | number>) =>
  translateSettings("en", key, vars);

// 1. Category and group completeness
assertEqual(SETTINGS_CATEGORIES.length, 6, "six categories");
assertEqual(SETTINGS_GROUPS.length, 5, "five semantic groups");
assertEqual(getVisibleBlockIds("all", "").length, 14, "all 14 blocks visible by default");
assertEqual(getVisibleBlockIds("storage", ""), ["folder", "tools", "storageCache"], "storage category blocks");
assertEqual(getVisibleBlockIds("general", ""), ["appearance", "downloads"], "general category blocks");
assertEqual(getVisibleBlockIds("network", ""), ["bt", "proxy", "retry", "extractor"], "network category blocks");
assertEqual(getVisibleBlockIds("alerts", ""), ["notifications", "archive"], "alerts category blocks");
assertEqual(getVisibleBlockIds("data", ""), ["tags", "taskList", "backup"], "data category blocks");

// 2. Bilingual search & global search override
assertEqual(normalizeSearchTokens("  BT / 限速  "), ["bt", "限速"], "token normalization");
assertEqual(matchesBlockSearch("proxy", "代理"), true, "zh proxy search");
assertEqual(matchesBlockSearch("proxy", "PROXY socks5"), true, "en multi-token proxy search");
assertEqual(matchesBlockSearch("downloads", "分时段"), true, "zh schedule speed search");
assertEqual(matchesBlockSearch("downloads", "speed limit"), true, "en speed limit search");
assertEqual(matchesBlockSearch("storageCache", "残留"), true, "zh cache residue search");
assertEqual(matchesBlockSearch("backup", "加密 备份"), true, "zh encrypted backup search");
assertEqual(isBlockVisible("proxy", "alerts", "proxy"), true, "search overrides active category");
assertEqual(isBlockVisible("notifications", "alerts", "proxy"), false, "non-matching block hidden during search");
assertEqual(getVisibleBlockIds("all", "xyznonexistent123"), [], "empty search result");

// 3. Semantic group header visibility
assertEqual(shouldShowGroupHeader("storageTools", "all", ""), true, "group header visible in all mode");
assertEqual(shouldShowGroupHeader("storageTools", "storage", ""), false, "group header hidden in single category");
assertEqual(shouldShowGroupHeader("storageTools", "all", "目录"), false, "group header hidden during search");
assertEqual(shouldShowGroupHeader("networkBt", "all", "", false), false, "unloaded settings hide later groups");

// 4. Live summary formatters (zh-CN & en)
assertEqual(formatProxySummary("system", zh), { text: "系统代理", tone: "muted" }, "proxy system zh");
assertEqual(formatProxySummary("none", zh), { text: "直连", tone: "muted" }, "proxy direct zh");
assertEqual(formatProxySummary("manual", en), { text: "Manual", tone: "active" }, "proxy manual en");

assertEqual(formatBtSummary({ bt_dht_enabled: true, bt_seed_enabled: false }, zh), {
  text: "DHT 开 · 做种关",
  tone: "muted",
}, "bt summary default zh");
assertEqual(formatBtSummary({ bt_dht_enabled: false, bt_seed_enabled: true }, en), {
  text: "DHT off · Seed on",
  tone: "active",
}, "bt summary active en");

assertEqual(formatTrackersSummary({}, zh), { text: "默认源", tone: "muted" }, "trackers default");
assertEqual(formatTrackersSummary({ bt_tracker_subscribe_url: "https://example.test/list" }, zh), {
  text: "已订阅",
  tone: "active",
}, "trackers subscribed");
assertEqual(formatTrackersSummary({ bt_extra_trackers: "udp://a\n\nhttps://b\n" }, zh), {
  text: "2 条补充",
  tone: "active",
}, "trackers extra count");

assertEqual(formatRetrySummary({ default_retry_max: 5 }, zh), { text: "指数 · 5次", tone: "muted" }, "retry exp zh");
assertEqual(formatRetrySummary({
  default_retry_policy: {
    connection_timeout_secs: 30,
    task_timeout_secs: null,
    backoff: "fixed",
    max_retries: 3,
    initial_backoff_ms: 1000,
    max_backoff_ms: 5000,
  },
}, en), { text: "Fixed · 3x", tone: "muted" }, "retry fixed en");

assertEqual(formatNotificationSummary({ notifications: true }, zh), { text: "已开启", tone: "ok" }, "notify on");
assertEqual(formatNotificationSummary({ notifications: false }, zh), { text: "已关闭", tone: "muted" }, "notify off");
assertEqual(formatNotificationSummary({ notifications: true, notify_on_complete: false }, en), {
  text: "Partial",
  tone: "active",
}, "notify partial en");

assertEqual(formatArchiveSummary({ enabled: false, days: 30, keepCompleted: 50 }, zh), {
  text: "手动",
  tone: "muted",
}, "archive manual");
assertEqual(formatArchiveSummary({ enabled: true, days: 0, keepCompleted: 20 }, zh), {
  text: "自动归档",
  tone: "active",
}, "archive auto");
assertEqual(formatArchiveSummary({ enabled: true, days: 14, keepCompleted: 20 }, zh), {
  text: "14天归档",
  tone: "active",
}, "archive days");

assertEqual(formatExtractorSummary(null, zh), { text: "未安装", tone: "muted" }, "extractor missing");
assertEqual(formatExtractorSummary({ installed: true, version: "2026.11.23", size_bytes: 10, total_bytes: 10 }, zh), {
  text: "v2026.11.23",
  tone: "ok",
}, "extractor installed version");

assertEqual(formatTagsSummary(0, zh), { text: "未创建", tone: "muted" }, "tags empty");
assertEqual(formatTagsSummary(3, en), { text: "3 tags", tone: "active" }, "tags count");
assertEqual(formatBackupSummary(false, zh), { text: "本地备份", tone: "muted" }, "backup local");
assertEqual(formatBackupSummary(true, en), { text: "Encrypted", tone: "active" }, "backup encrypted");

// 5. Snapshot cloning & reset roundtrip
const base: SettingsDraftSnapshot = {
  settings: {
    concurrent_downloads: 3,
    speed_limit_kbps: 0,
    scheduled_limit: { enabled: false, start_minutes: 540, end_minutes: 1080, limit_kbps: 2048 },
    proxy_mode: "system",
  },
  clipboard: true,
  quality: 0,
  defaultCompletion: "none",
  completedHistory: { enabled: false, days: 30, keepCompleted: 50 },
  proxyPasswordInput: "",
  clearProxyPwd: false,
};
const cloned = cloneSettingsSnapshot(base);
cloned.settings.speed_limit_kbps = 1024;
cloned.settings.scheduled_limit!.enabled = true;
cloned.clipboard = false;
cloned.completedHistory.enabled = true;
cloned.proxyPasswordInput = "secret";
assertEqual(base.settings.scheduled_limit?.enabled, false, "deep clone protects baseline");
assertEqual(countSettingsChanges(base, cloned), 5, "counts dirty fields before reset");
const restored = cloneSettingsSnapshot(base);
assertEqual(countSettingsChanges(base, restored), 0, "resetting from baseline zeroes dirty count");

console.log("Mobile settings workbench checks passed.");
