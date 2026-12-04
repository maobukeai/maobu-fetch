import type { AppSettings, CollisionPolicy, DownloadTask as CoreDownloadTask } from "../../src/types";
import type { MobileCompletionAction } from "./completion-action";
export type {
  DownloadSegment,
  BtFileEntry,
  AppSettings,
  CollisionPolicy,
  FilenameCleanupRule,
  Tag,
  TaskTagsMap,
  ErrorDiagnosis,
  SuggestedAction,
  PrecheckResult,
  ProxyTestResult,
  PlatformCompatibility,
} from "../../src/types";
export { mediaPlatformDisplayName, supportLevelLabel } from "../../src/types";

export interface DownloadTask extends CoreDownloadTask {
  has_temporary_headers?: boolean;
}

export type ThemeMode = "system" | "light" | "dark";
export interface EngineEvent { name: string; payload: unknown }
export interface Torrent { source: string; token: string }
export interface Incoming {
  text?: string; torrent?: Torrent; error?: string; taskId?: string; clipboard?: boolean;
  telegramResume?: boolean; telegramShared?: boolean; lanDrop?: string;
}
export interface LanDropTarget { addr: string; key: string; }
export interface LanDropScanResult { uri: string; cancelled?: boolean; }
export interface LanDropSyncedSessions { count: number; site_ids?: string[]; site_names?: string[]; }
export interface LanDropPullResult {
  device: string;
  links: string[];
  expires_at?: number;
  synced_sessions?: LanDropSyncedSessions;
}
export interface LanDropPushResult {
  accepted: number;
  device: string;
  synced_sessions?: LanDropSyncedSessions;
}
export interface SafeInsetsInfo { topPx: number; bottomPx: number; webTopPx: number; }
export interface StartupRecoveryReport {
  interrupted_count: number;
  dropped_shards: number;
  recovered_tasks: string[];
}
export interface Snapshot {
  tasks: DownloadTask[];
  incoming?: Incoming;
  incomingQueue?: Incoming[];
  version: string;
  online?: boolean;
  metered?: boolean;
  theme_mode?: ThemeMode;
  openFileAction?: AppSettings["open_file_action"];
  language?: string;
  warning?: string;
  startup_recovery?: StartupRecoveryReport;
  safeInsets?: SafeInsetsInfo;
}
export interface PreviewInfo {
  token: string; url: string; mime: string; kind: "image" | "video" | "audio"; size: number;
}
export interface ExtractorStatus {
  installed: boolean; version: string; size_bytes: number; total_bytes: number;
}
export interface StorageInfo { used_bytes: number; file_count: number; available_bytes: number; }
export interface MobilePrefs { media_quality_max: number; theme_mode?: ThemeMode; default_completion_action?: MobileCompletionAction; }
export interface ExportResult { name?: string; size?: number; }
export interface DownloadDirConfig {
  mode: "default_downloads" | "saf_tree" | "app_internal";
  label: string;
  treeUri: string;
  autoSaveOnComplete: boolean;
  autoCategorySubfolder: boolean;
  cancelled?: boolean;
}
export interface TaskDirPick { treeUri: string; label: string; }
export interface MobileTaskTemplate {
  id: string;
  name: string;
  connections: number;
  speed_limit_kbps?: number;
  scheduled_at?: string;
  collision_policy?: CollisionPolicy;
  save_dir_uri?: string;
  save_dir_label?: string;
  headers?: Record<string, string>;
}
export interface MobileAppSettings extends Partial<AppSettings> {
  default_retry_max?: number;
  default_retry_base_ms?: number;
  default_retry_max_ms?: number;
  bt_dht_enabled?: boolean;
  bt_pex_enabled?: boolean;
  bt_listen_port?: number;
  live_remux_mp4?: boolean;
  completion_sound_enabled?: boolean;
  proxy_has_password?: boolean;
  proxy_clear_password?: boolean;
}
export interface MobileAppInfo {
  version: string; core_version?: string; version_code?: number; abi: string;
  supported_abis?: string[]; android_sdk?: number; engines?: string[]; engine?: string;
  used_bytes?: number; storage_used_bytes?: number; available_bytes?: number;
  storage_available_bytes?: number; file_count?: number; total_tasks?: number;
  completed_tasks?: number; total_completed_count?: number; total_downloaded_bytes?: number;
}
export interface AppUpdateApkAsset {
  name: string; download_url: string; size_bytes?: number; sha256?: string; abi?: string;
}
export interface AppUpdateCheckResult {
  current_version: string; has_update: boolean; abi?: string; checked_at?: string;
  latest?: {
    version: string; release_date?: string; release_notes?: string;
    download_url?: string; sha256?: string; html_url?: string;
  };
  selected_apk?: AppUpdateApkAsset | null; error?: string;
}
export interface UpdateProgressEvent {
  kind?: "app" | "extension"; downloaded: number; total: number;
  percent?: number; stage?: "downloading" | "verifying" | "ready";
}
export interface UpdatePrefs {
  auto_check_update: boolean; last_check_at?: number; last_checked_at?: string;
}
export interface SavedFilterView { id: string; name: string; filter: unknown; }
type Reply = { ok: boolean; value?: unknown; error?: string };
type Handler = { resolve: (value: unknown) => void; reject: (reason: Error) => void };
declare global {
  interface Window {
    Maobu?: { request: (id: number, name: string, args: string) => void };
    maobuReply: (id: number, reply: Reply) => void;
    maobuEvents: (events: EngineEvent[]) => void;
    maobuIncoming: (input: Incoming) => void;
    maobuBack: () => boolean;
  }
}

let sequence = 0;
const pending = new Map<number, Handler>();
window.maobuReply = (id, reply) => {
  const item = pending.get(id);
  if (!item) return;
  pending.delete(id);
  if (reply.ok) item.resolve(reply.value);
  else item.reject(new Error(reply.error || "操作未完成，请重试"));
};

export function call<T = unknown>(name: string, args: object = {}): Promise<T> {
  return new Promise<T>((resolve, reject) => {
    if (!window.Maobu) { reject(new Error("请在猫步下载器 Android 应用中打开")); return; }
    const id = ++sequence;
    pending.set(id, { resolve: value => resolve(value as T), reject });
    try { window.Maobu.request(id, name, JSON.stringify(args)); }
    catch (e) { pending.delete(id); reject(e); }
  });
}

export async function copyToClipboard(label: string, text: string): Promise<void> {
  if (!text) return;
  try {
    await call("copy_text", { label, text });
    return;
  } catch {
    if (navigator.clipboard?.writeText) {
      await navigator.clipboard.writeText(text);
      return;
    }
    throw new Error("无法复制到剪贴板");
  }
}

export function applyThemeMode(mode: ThemeMode) {
  const root = document.documentElement;
  if (mode === "light" || mode === "dark") {
    root.dataset.theme = mode;
    root.style.colorScheme = mode;
  } else {
    delete root.dataset.theme;
    root.style.colorScheme = "light dark";
  }
}

export const message = (error: unknown) => error instanceof Error ? error.message : "操作失败，请重试";
