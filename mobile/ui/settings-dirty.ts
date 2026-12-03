import type { MobileAppSettings } from "./bridge";
import type { CompletedHistoryPolicy } from "./completed-history";
import type { MobileCompletionAction } from "./completion-action";

const TRACKED_SETTINGS_KEYS: ReadonlyArray<keyof MobileAppSettings> = [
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
  "notifications",
  "notify_on_complete",
  "completion_sound_enabled",
  "notify_on_failure",
  "notify_failure_sound_enabled",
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

export interface SettingsDraftSnapshot {
  settings: MobileAppSettings;
  clipboard: boolean;
  quality: number;
  defaultCompletion: MobileCompletionAction | undefined;
  completedHistory: CompletedHistoryPolicy;
  proxyPasswordInput: string;
  clearProxyPwd: boolean;
}

function sameValue(a: unknown, b: unknown): boolean {
  if (a === b) return true;
  if (a == null || b == null) return false;
  if (typeof a === "object" && typeof b === "object") {
    return JSON.stringify(a) === JSON.stringify(b);
  }
  return false;
}

/** Count modified setting groups between the saved baseline and the current draft. */
export function countSettingsChanges(
  baseline: SettingsDraftSnapshot | null,
  current: SettingsDraftSnapshot,
): number {
  if (!baseline) return 0;
  let count = 0;
  for (const key of TRACKED_SETTINGS_KEYS) {
    if (!sameValue(baseline.settings[key], current.settings[key])) count += 1;
  }
  if (baseline.clipboard !== current.clipboard) count += 1;
  if (baseline.quality !== current.quality) count += 1;
  if (baseline.defaultCompletion !== current.defaultCompletion) count += 1;
  if (!sameValue(baseline.completedHistory, current.completedHistory)) count += 1;
  if (current.proxyPasswordInput.length > 0) count += 1;
  if (current.clearProxyPwd) count += 1;
  return count;
}
