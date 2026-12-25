import { compatibilityBadge, type CompatibilityBadgeKind } from "../../../src/components/settings/platform-compatibility";
import type { PlatformCompatibility } from "../bridge";
import { mobileText, type MobileMessage } from "../locale";

export interface AppInfo {
  version: string;
  core_version?: string;
  version_code?: number;
  abi: string;
  supported_abis?: string[];
  android_sdk?: number;
  engines?: string[] | string;
  engine?: string;
  used_bytes?: number;
  available_bytes?: number;
  file_count?: number;
  total_tasks?: number;
  completed_tasks?: number;
  total_downloaded_bytes?: number;
}

export interface AndroidApkAsset {
  name: string;
  download_url: string;
  size_bytes?: number;
  size?: number;
  sha256?: string;
  abi?: string;
}

export interface ReleaseLatestInfo {
  version: string;
  release_date?: string;
  release_notes?: string;
  download_url?: string;
  sha256?: string;
  html_url?: string;
}

export interface AppUpdateCheckResult {
  current_version: string;
  has_update: boolean;
  abi?: string;
  checked_at?: string | number;
  latest?: ReleaseLatestInfo | null;
  selected_apk?: AndroidApkAsset | null;
  error?: string | null;
}

export interface UpdateProgressEvent {
  kind?: "app" | "extension" | string;
  downloaded: number;
  total: number;
  percent?: number;
  stage?: "downloading" | "verifying" | "ready" | string;
}

export interface UpdatePrefs {
  auto_check_update: boolean;
  last_check_at?: number | string;
  last_checked_at?: string | number;
}

export type PlatformCategory = "all" | "media" | "drive";

export const RELEASES_PAGE_URL = "https://github.com/maobukeai/maobu-fetch/releases";
export const REPO_PAGE_URL = "https://github.com/maobukeai/maobu-fetch";

const DRIVE_PLATFORMS = new Set(["baidupan", "baidu", "quark", "pikpak", "lanzou", "pan123", "123pan"]);

const PLATFORM_IDS = [
  "douyin", "twitter", "bilibili", "youtube", "telegram", "tiktok", "weibo", "xiaohongshu",
  "kuaishou", "xigua", "baidupan", "quark", "pikpak", "lanzou", "pan123",
] as const;
type PlatformId = typeof PLATFORM_IDS[number];

export const FALLBACK_PLATFORMS: PlatformCompatibility[] = PLATFORM_IDS.map(platform => ({ platform, level: "verified" }));

export function classifyPlatformCategory(platform: string): "media" | "drive" {
  return DRIVE_PLATFORMS.has(platform.trim().toLowerCase()) ? "drive" : "media";
}

export const PLATFORM_COMPAT_UPDATED_EVENT = "maobu-platform-compatibility-updated";

export function mergeCompatibilityItem(
  list: PlatformCompatibility[],
  updated: PlatformCompatibility,
): PlatformCompatibility[] {
  const key = String(updated.platform || "").trim().toLowerCase();
  if (!key) return list;
  let replaced = false;
  const next = list.map(item => {
    if (String(item.platform).trim().toLowerCase() === key) {
      replaced = true;
      return updated;
    }
    return item;
  });
  return replaced ? next : [...next, updated];
}

export function filterCompatibilityByCategory(
  items: PlatformCompatibility[],
  category: PlatformCategory,
): PlatformCompatibility[] {
  if (category === "all") return items;
  return items.filter(item => classifyPlatformCategory(String(item.platform)) === category);
}

function knownPlatform(platform: string): PlatformId | undefined {
  const token = platform.trim().toLowerCase();
  const id = token === "baidu" ? "baidupan" : token === "123pan" ? "pan123" : token;
  return PLATFORM_IDS.find(platformId => platformId === id);
}

export function platformLabel(platform: string): string {
  const id = knownPlatform(platform);
  return id ? mobileText(`platform.${id}`) : platform;
}

export function platformNotes(item: PlatformCompatibility): string {
  const id = knownPlatform(item.platform);
  return item.notes || mobileText(id ? `capability.${id}` : "about.platformDefault");
}

const SCOPE_MESSAGES: Record<string, MobileMessage> = {
  metadata: "scope.metadata", download: "scope.download", merge: "scope.merge",
  login: "scope.login", playback: "scope.playback",
};

export function platformScopeLabel(scope?: string): string {
  const key = scope && Object.prototype.hasOwnProperty.call(SCOPE_MESSAGES, scope) ? SCOPE_MESSAGES[scope] : "scope.unknown";
  return mobileText(key);
}

function describeBadge(kind: CompatibilityBadgeKind, scope?: string): string {
  if (kind === "scopeOnly") return mobileText("badge.scopeOnly", { scope: platformScopeLabel(scope) });
  return mobileText(`badge.${kind}`);
}

export function mobileCompatibilityBadge(item: PlatformCompatibility, appVersion?: string) {
  return compatibilityBadge(item, appVersion, describeBadge);
}

const ENGINE_MESSAGES: ReadonlyArray<readonly [legacy: string, key: MobileMessage]> = [
  ["原生 HLS/DASH/FLV 混流", "about.engineMux"],
  ["原生混流", "about.engineMuxShort"],
  ["Rust HTTP Range / librqbit BT / 原生混流", "about.engineCompact"],
];

export function formatEngineSummary(info?: AppInfo | null): string {
  function label(engine: string) {
    const entry = ENGINE_MESSAGES.find(([legacy]) => legacy === engine);
    return entry ? mobileText(entry[1]) : engine;
  }
  if (Array.isArray(info?.engines) && info.engines.length) return info.engines.map(label).join(" · ");
  const engine = (typeof info?.engines === "string" && info.engines) || info?.engine;
  return engine ? label(engine) : mobileText("about.engines");
}

export function isValidSha256(hash?: string | null): boolean {
  return typeof hash === "string" && /^[0-9a-f]{64}$/i.test(hash.trim());
}

export function formatShortSha256(hash?: string | null): string {
  const clean = (hash || "").trim().toLowerCase();
  if (clean.length <= 20) return clean;
  return `${clean.slice(0, 12)}…${clean.slice(-12)}`;
}

export function isSafeReleaseUrl(url?: string | null): boolean {
  if (!url) return false;
  try {
    const parsed = new URL(url.trim());
    return parsed.protocol === "https:"
      && parsed.hostname.toLowerCase() === "github.com"
      && /^\/maobukeai\/maobu-fetch(?:\/|$)/i.test(parsed.pathname);
  } catch {
    return false;
  }
}

export function resolveReleasePageUrl(result?: AppUpdateCheckResult | null): string {
  const candidates = [result?.latest?.html_url, result?.latest?.download_url];
  for (const url of candidates) {
    if (isSafeReleaseUrl(url)) return url!.trim();
  }
  return RELEASES_PAGE_URL;
}

export function formatReleaseDate(raw?: string | null): string {
  if (!raw) return "";
  const trimmed = raw.trim();
  if (!trimmed) return "";
  if (/^\d{4}-\d{2}-\d{2}$/.test(trimmed)) return trimmed;
  const ts = Date.parse(trimmed);
  if (!Number.isFinite(ts)) return trimmed;
  const d = new Date(ts);
  const pad = (n: number) => String(n).padStart(2, "0");
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
}

export function formatCheckedTime(raw?: string | number | null): string {
  if (raw == null || raw === "" || raw === 0) return mobileText("about.neverChecked");
  let ts: number;
  if (typeof raw === "number") {
    ts = raw < 1e12 ? raw * 1000 : raw;
  } else {
    const trimmed = raw.trim();
    if (/^\d+$/.test(trimmed)) {
      const n = Number(trimmed);
      ts = n < 1e12 ? n * 1000 : n;
    } else {
      ts = Date.parse(trimmed);
    }
  }
  if (!Number.isFinite(ts) || ts <= 0) return String(raw);
  const d = new Date(ts);
  const pad = (n: number) => String(n).padStart(2, "0");
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())} ${pad(d.getHours())}:${pad(d.getMinutes())}`;
}

export function computeUpdatePercent(progress?: UpdateProgressEvent | null): number {
  if (!progress) return 0;
  if (typeof progress.percent === "number" && Number.isFinite(progress.percent)) {
    return Math.max(0, Math.min(100, Math.round(progress.percent)));
  }
  if (!Number.isFinite(progress.downloaded) || !Number.isFinite(progress.total) || progress.total <= 0) {
    return 0;
  }
  return Math.max(0, Math.min(100, Math.round((progress.downloaded / progress.total) * 100)));
}

export function formatReleaseNotesLines(notes?: string | null): string[] {
  if (!notes) return [];
  const normalized = notes
    .replace(/\r\n/g, "\n")
    // 兼容历史/降级来源返回 HTML 发布说明（如 Atom Feed 未清洗时）
    .replace(/<br\s*\/?>|<\/(?:p|div|h[1-6]|li|tr|ul|ol|table|blockquote|pre)>/gi, "\n")
    .replace(/<li\b[^>]*>/gi, "\n- ")
    .replace(/<(?:p|div|h[1-6]|blockquote)\b[^>]*>/gi, "\n")
    .replace(/<[^>]+>/g, "");
  return normalized
    .split("\n")
    .map(line => line
      .trim()
      .replace(/^#{1,6}\s+/, "")
      .replace(/\*\*([^*]+)\*\*/g, "$1")
      .replace(/`([^`]+)`/g, "$1")
      .trim())
    .filter(line => Boolean(line) && !/^-{3,}$/.test(line) && !/^\|[\s:|-]+\|$/.test(line))
    .slice(0, 80);
}
