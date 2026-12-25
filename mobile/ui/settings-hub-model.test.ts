import {
  formatHubAlertsSummary,
  formatHubDataSummary,
  formatHubDownloadsSummary,
  formatHubFolderSummary,
  formatHubNetworkSummary,
  getDirtySubPages,
  isHubSubPage,
  searchSettingsHub,
} from "./settings-hub-model";
import { cloneSettingsSnapshot, type SettingsDraftSnapshot } from "./settings-dirty";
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

// 1. Hub sub-page classification
assertEqual(isHubSubPage(null), false, "null is root index");
assertEqual(isHubSubPage("downloads"), true, "downloads is hub sub-page");
assertEqual(isHubSubPage("network"), true, "network is hub sub-page");
assertEqual(isHubSubPage("alerts"), true, "alerts is hub sub-page");
assertEqual(isHubSubPage("tools"), true, "tools is hub sub-page");
assertEqual(isHubSubPage("data"), true, "data is hub sub-page");
assertEqual(isHubSubPage("about"), false, "about is external sub-page");
assertEqual(isHubSubPage("sessions"), false, "sessions is external sub-page");

// 2. Global search index & jump targets
const proxyHits = searchSettingsHub("代理");
assertEqual(proxyHits.map(item => item.id), ["proxy"], "zh proxy search finds proxy item");
assertEqual(proxyHits[0]?.subPage, "network", "proxy jumps to network sub-page");
assertEqual(proxyHits[0]?.focusTarget, "proxy", "proxy sets focusTarget=proxy");

const enRetryHits = searchSettingsHub("backoff");
assertEqual(enRetryHits.map(item => item.id), ["retry"], "en retry search finds retry item");
assertEqual(enRetryHits[0]?.subPage, "network", "retry jumps to network sub-page");

const toolHits = searchSettingsHub("局域网");
assertEqual(toolHits.map(item => item.id), ["lan"], "lan search finds lan drop");
assertEqual(toolHits[0]?.subPage, "lan", "lan jump opens sheet action");

assertEqual(searchSettingsHub("   "), [], "blank search returns empty list");
assertEqual(searchSettingsHub("zz-no-match-999"), [], "unknown query returns empty list");

// 3. Per-sub-page dirty tracking
const base: SettingsDraftSnapshot = {
  settings: {
    concurrent_downloads: 3,
    connections_per_download: 8,
    speed_limit_kbps: 0,
    proxy_mode: "system",
    bt_dht_enabled: true,
    bt_seed_enabled: false,
    notifications: true,
  },
  clipboard: true,
  quality: 0,
  defaultCompletion: "none",
  completedHistory: { enabled: false, days: 30, keepCompleted: 50 },
  proxyPasswordInput: "",
  clearProxyPwd: false,
};
assertEqual(getDirtySubPages(base, cloneSettingsSnapshot(base)), {}, "clean draft has no dirty sub-pages");

const dirtyDownloads = cloneSettingsSnapshot(base);
dirtyDownloads.settings.low_memory_mode = true;
assertEqual(getDirtySubPages(base, dirtyDownloads), { downloads: true }, "low_memory_mode marks downloads dirty");

const dirtyNetwork = cloneSettingsSnapshot(base);
dirtyNetwork.proxyPasswordInput = "secret-only-in-test";
assertEqual(getDirtySubPages(base, dirtyNetwork), { network: true }, "proxy password marks network dirty");

const dirtyAlerts = cloneSettingsSnapshot(base);
dirtyAlerts.completedHistory.enabled = true;
assertEqual(getDirtySubPages(base, dirtyAlerts), { alerts: true }, "archive policy marks alerts dirty");

// 4. Concise root row summaries (zh-CN & en)
assertEqual(formatHubFolderSummary({
  mode: "default_downloads", label: "Download/MaobuFetch", treeUri: "", autoSaveOnComplete: true, autoCategorySubfolder: false,
}, 0, zh), "MaobuFetch", "folder leaf summary fallback");
assertEqual(formatHubFolderSummary({
  mode: "default_downloads", label: "Download/MaobuFetch", treeUri: "", autoSaveOnComplete: true, autoCategorySubfolder: false,
}, 24 * 1024 ** 3, zh), "剩 24.0 GB", "folder free space summary");
assertEqual(formatHubDownloadsSummary(base.settings, zh), "3 个任务 · 8 路 · 不限速", "downloads zh summary");
assertEqual(formatHubDownloadsSummary({ concurrent_downloads: 2, connections_per_download: 4, speed_limit_kbps: 5120 }, en), "2 · 4 · 5 MB/s", "downloads preset en summary");
assertEqual(formatHubNetworkSummary(base.settings, zh), "系统代理 · DHT 开", "network zh summary");
assertEqual(formatHubAlertsSummary(base.settings, base.completedHistory, zh), "已开启 · 手动", "alerts zh summary");
assertEqual(formatHubDataSummary(0, zh), "暂无标签", "data empty zh");
assertEqual(formatHubDataSummary(2, en), "2 tags", "data en summary");

console.log("Mobile settings hub model checks passed.");
