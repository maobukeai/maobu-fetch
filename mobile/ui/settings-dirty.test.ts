import { countSettingsChanges, type SettingsDraftSnapshot } from "./settings-dirty";

function equal(actual: unknown, expected: unknown, label: string) {
  if (actual !== expected) throw new Error(`${label}: ${actual} !== ${expected}`);
}

const base: SettingsDraftSnapshot = {
  settings: {
    concurrent_downloads: 3,
    connections_per_download: 8,
    speed_limit_kbps: 0,
    scheduled_limit: { enabled: false, start_minutes: 1320, end_minutes: 420, limit_kbps: 1024 },
    bt_seed_enabled: false,
    bt_dht_enabled: true,
    default_retry_policy: {
      connection_timeout_secs: 30,
      task_timeout_secs: null,
      max_retries: 3,
      backoff: "exponential",
      initial_backoff_ms: 1000,
      max_backoff_ms: 30000,
    },
  },
  clipboard: true,
  quality: 0,
  defaultCompletion: "none",
  completedHistory: { enabled: false, days: 30, keepCompleted: 100 },
  proxyPasswordInput: "",
  clearProxyPwd: false,
};

equal(countSettingsChanges(null, base), 0, "null baseline returns 0");
equal(countSettingsChanges(base, {
  ...base,
  settings: {
    ...base.settings,
    scheduled_limit: { ...base.settings.scheduled_limit! },
    default_retry_policy: { ...base.settings.default_retry_policy! },
  },
  completedHistory: { ...base.completedHistory },
}), 0, "identical clone returns 0");

equal(countSettingsChanges(base, {
  ...base,
  settings: { ...base.settings, concurrent_downloads: 4, bt_seed_enabled: true },
  clipboard: false,
  quality: 1080,
}), 4, "counts 4 distinct changed fields");

equal(countSettingsChanges(base, {
  ...base,
  settings: {
    ...base.settings,
    scheduled_limit: { ...base.settings.scheduled_limit!, enabled: true },
    default_retry_policy: { ...base.settings.default_retry_policy!, max_retries: 7 },
  },
  completedHistory: { ...base.completedHistory, keepCompleted: 1 },
}), 3, "counts nested schedule, retry policy, and history objects");

equal(countSettingsChanges(base, {
  ...base,
  proxyPasswordInput: "secret",
  clearProxyPwd: true,
}), 2, "counts proxy password input and clear password flag");

console.log("Mobile settings dirty tracker checks passed.");
