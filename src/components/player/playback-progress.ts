import { formatPlayerTime } from "./player-ui-model";

export const VIDEO_PROGRESS_STORAGE_KEY = "maobu_player_progress_v1";
export const FOLDER_LAST_PLAYED_STORAGE_KEY = "maobu_player_folder_last_v1";
export const LEGACY_RESUME_PREFIX = "maobu_resume_";

const MAX_VIDEO_PROGRESS_ENTRIES = 500;
const MAX_FOLDER_RECORDS = 120;
const MIN_RESUME_SECONDS = 5;
const COMPLETION_RATIO = 0.95;
const COMPLETION_TAIL_SECONDS = 5;
const MIN_DURATION_FOR_TAIL_COMPLETION = 20;

export interface VideoProgressRecord {
  time: number;
  duration: number;
  percent: number;
  completed: boolean;
  updatedAt: number;
}

export interface FolderLastPlayedRecord {
  path: string;
  name: string;
  time: number;
  duration: number;
  percent: number;
  completed: boolean;
  updatedAt: number;
}

export type VideoProgressMap = Record<string, VideoProgressRecord>;

/**
 * Normalizes a local file path or media key so slash/case differences on Windows
 * resolve to the same progress record.
 */
export function normalizeMediaPathKey(path: string): string {
  const trimmed = path.trim();
  if (!trimmed) return "";
  if (/^[a-zA-Z]:[\\/]/.test(trimmed) || trimmed.startsWith("\\\\")) {
    return trimmed.replace(/\//g, "\\").toLowerCase();
  }
  return trimmed;
}

/**
 * Extracts a stable normalized parent folder key for local file paths.
 * Returns empty string for ephemeral blob/http preview sources.
 */
export function extractFolderKey(filePath: string): string {
  const trimmed = filePath.trim();
  if (!trimmed || trimmed.startsWith("blob:") || trimmed.startsWith("http://") || trimmed.startsWith("https://")) {
    return "";
  }
  const normalized = trimmed.replace(/\//g, "\\").replace(/\\+$/, "");
  const sep = normalized.lastIndexOf("\\");
  if (sep <= 0) return "";
  const parent = normalized.slice(0, sep);
  // Keep Windows drive root like "D:\" valid while lowercasing Windows paths.
  const canonical = /^[a-zA-Z]:$/.test(parent) ? `${parent}\\` : parent;
  return /^[a-zA-Z]:\\/.test(canonical) || canonical.startsWith("\\\\")
    ? canonical.toLowerCase()
    : canonical;
}

export function isProgressCompleted(time: number, duration: number): boolean {
  if (!Number.isFinite(time) || !Number.isFinite(duration) || duration <= 0) return false;
  if (time >= duration) return true;
  if (time / duration >= COMPLETION_RATIO) return true;
  if (duration >= MIN_DURATION_FOR_TAIL_COMPLETION && duration - time <= COMPLETION_TAIL_SECONDS) {
    return true;
  }
  return false;
}

export function computeProgressPercent(time: number, duration: number, completed = false): number {
  if (completed) return 100;
  if (!Number.isFinite(time) || !Number.isFinite(duration) || duration <= 0 || time <= 0) return 0;
  return Math.max(0, Math.min(100, Math.round((time / duration) * 100)));
}

export function buildVideoProgressRecord(
  time: number,
  duration: number,
  options?: { completed?: boolean; now?: number },
): VideoProgressRecord | null {
  const safeTime = Number.isFinite(time) && time > 0 ? Math.floor(time) : 0;
  const safeDuration = Number.isFinite(duration) && duration > 0 ? Math.floor(duration) : 0;
  const completed = options?.completed === true || isProgressCompleted(safeTime, safeDuration);
  if (!completed && safeTime < 3) return null;
  const clampedTime = completed
    ? (safeDuration > 0 ? safeDuration : safeTime)
    : (safeDuration > 0 ? Math.min(safeTime, safeDuration) : safeTime);
  return {
    time: clampedTime,
    duration: safeDuration,
    percent: computeProgressPercent(clampedTime, safeDuration, completed),
    completed,
    updatedAt: options?.now ?? Date.now(),
  };
}

function getStorage(storage?: Pick<Storage, "getItem" | "setItem" | "removeItem">): Pick<Storage, "getItem" | "setItem" | "removeItem"> | null {
  if (storage) return storage;
  try {
    return typeof localStorage !== "undefined" ? localStorage : null;
  } catch {
    return null;
  }
}

function readJsonMap<T>(
  key: string,
  storage?: Pick<Storage, "getItem" | "setItem" | "removeItem">,
): Record<string, T> {
  const store = getStorage(storage);
  if (!store) return {};
  try {
    const raw = store.getItem(key);
    if (!raw) return {};
    const parsed = JSON.parse(raw);
    return parsed && typeof parsed === "object" && !Array.isArray(parsed)
      ? (parsed as Record<string, T>)
      : {};
  } catch {
    return {};
  }
}

function pruneMapByUpdatedAt<T extends { updatedAt?: number }>(
  map: Record<string, T>,
  maxEntries: number,
): void {
  const keys = Object.keys(map);
  if (keys.length <= maxEntries) return;
  keys
    .sort((a, b) => (map[a]?.updatedAt ?? 0) - (map[b]?.updatedAt ?? 0))
    .slice(0, keys.length - maxEntries)
    .forEach((oldKey) => {
      delete map[oldKey];
    });
}

function sanitizeVideoRecord(raw: unknown): VideoProgressRecord | null {
  if (!raw || typeof raw !== "object") return null;
  const rec = raw as Partial<VideoProgressRecord>;
  const time = Number(rec.time);
  const duration = Number(rec.duration ?? 0);
  const completed = rec.completed === true;
  if (!Number.isFinite(time) || time < 0) return null;
  const safeDuration = Number.isFinite(duration) && duration > 0 ? Math.floor(duration) : 0;
  const safeTime = Math.floor(time);
  const effectiveCompleted = completed || isProgressCompleted(safeTime, safeDuration);
  if (!effectiveCompleted && safeTime <= 0) return null;
  const percent = Number.isFinite(Number(rec.percent))
    ? Math.max(0, Math.min(100, Math.round(Number(rec.percent))))
    : computeProgressPercent(safeTime, safeDuration, effectiveCompleted);
  return {
    time: safeTime,
    duration: safeDuration,
    percent: effectiveCompleted ? 100 : percent,
    completed: effectiveCompleted,
    updatedAt: Number.isFinite(Number(rec.updatedAt)) ? Number(rec.updatedAt) : 0,
  };
}

export function loadAllVideoProgress(
  storage?: Pick<Storage, "getItem" | "setItem" | "removeItem">,
): VideoProgressMap {
  const raw = readJsonMap<unknown>(VIDEO_PROGRESS_STORAGE_KEY, storage);
  const out: VideoProgressMap = {};
  for (const [k, v] of Object.entries(raw)) {
    const clean = sanitizeVideoRecord(v);
    if (clean) out[k] = clean;
  }
  return out;
}

/**
 * Reads structured progress for a single video path, seamlessly falling back
 * to legacy `maobu_resume_<path>` entries from earlier releases.
 */
export function loadVideoProgress(
  filePath: string,
  storage?: Pick<Storage, "getItem" | "setItem" | "removeItem">,
  preloadedMap?: VideoProgressMap,
): VideoProgressRecord | null {
  const key = normalizeMediaPathKey(filePath);
  if (!key) return null;
  const map = preloadedMap ?? loadAllVideoProgress(storage);
  if (map[key]) return map[key];

  const store = getStorage(storage);
  if (!store) return null;
  try {
    const legacyRaw = store.getItem(`${LEGACY_RESUME_PREFIX}${filePath}`);
    if (!legacyRaw) return null;
    const legacyTime = parseFloat(legacyRaw);
    if (!Number.isFinite(legacyTime) || legacyTime < 3) return null;
    return {
      time: Math.floor(legacyTime),
      duration: 0,
      percent: 0,
      completed: false,
      updatedAt: 0,
    };
  } catch {
    return null;
  }
}

/**
 * Returns the seekable resume timestamp in seconds (0 if completed or too close to boundaries).
 */
export function resolveResumeSeconds(
  record: VideoProgressRecord | null,
  duration: number,
): number {
  if (!record || record.completed) return 0;
  if (!Number.isFinite(record.time) || record.time <= MIN_RESUME_SECONDS) return 0;
  if (Number.isFinite(duration) && duration > 0) {
    if (isProgressCompleted(record.time, duration)) return 0;
    if (record.time >= duration - COMPLETION_TAIL_SECONDS) return 0;
  }
  return record.time;
}

export function saveVideoProgress(
  filePath: string,
  time: number,
  duration: number,
  options?: {
    completed?: boolean;
    now?: number;
    storage?: Pick<Storage, "getItem" | "setItem" | "removeItem">;
  },
): VideoProgressRecord | null {
  if (!filePath || filePath.startsWith("blob:")) return null;
  const key = normalizeMediaPathKey(filePath);
  if (!key) return null;
  const record = buildVideoProgressRecord(time, duration, options);
  if (!record) return null;
  const store = getStorage(options?.storage);
  if (!store) return record;
  try {
    const map = loadAllVideoProgress(store);
    map[key] = record;
    pruneMapByUpdatedAt(map, MAX_VIDEO_PROGRESS_ENTRIES);
    store.setItem(VIDEO_PROGRESS_STORAGE_KEY, JSON.stringify(map));
    if (record.completed) {
      store.removeItem(`${LEGACY_RESUME_PREFIX}${filePath}`);
    } else {
      store.setItem(`${LEGACY_RESUME_PREFIX}${filePath}`, String(record.time));
    }
  } catch {
    /* Ignore quota/private-mode storage errors */
  }
  return record;
}

export function loadFolderLastPlayed(
  filePathOrFolder: string,
  storage?: Pick<Storage, "getItem" | "setItem" | "removeItem">,
): FolderLastPlayedRecord | null {
  const folderKey = extractFolderKey(filePathOrFolder);
  if (!folderKey) return null;
  const raw = readJsonMap<Partial<FolderLastPlayedRecord>>(FOLDER_LAST_PLAYED_STORAGE_KEY, storage)[folderKey];
  if (!raw || typeof raw.path !== "string" || !raw.path.trim()) return null;
  const time = Number.isFinite(Number(raw.time)) && Number(raw.time) > 0 ? Math.floor(Number(raw.time)) : 0;
  const duration = Number.isFinite(Number(raw.duration)) && Number(raw.duration) > 0 ? Math.floor(Number(raw.duration)) : 0;
  const completed = raw.completed === true || isProgressCompleted(time, duration);
  const percent = Number.isFinite(Number(raw.percent))
    ? Math.max(0, Math.min(100, Math.round(Number(raw.percent))))
    : computeProgressPercent(time, duration, completed);
  return {
    path: raw.path,
    name: typeof raw.name === "string" && raw.name.trim()
      ? raw.name.trim()
      : raw.path.split(/[\\/]/).pop() || "视频",
    time,
    duration,
    percent: completed ? 100 : percent,
    completed,
    updatedAt: Number.isFinite(Number(raw.updatedAt)) ? Number(raw.updatedAt) : 0,
  };
}

export function saveFolderLastPlayed(
  filePath: string,
  name: string,
  time: number,
  duration: number,
  options?: {
    completed?: boolean;
    now?: number;
    storage?: Pick<Storage, "getItem" | "setItem" | "removeItem">;
  },
): FolderLastPlayedRecord | null {
  const folderKey = extractFolderKey(filePath);
  if (!folderKey) return null;
  const safeTime = Number.isFinite(time) && time > 0 ? Math.floor(time) : 0;
  const safeDuration = Number.isFinite(duration) && duration > 0 ? Math.floor(duration) : 0;
  const completed = options?.completed === true || isProgressCompleted(safeTime, safeDuration);
  const record: FolderLastPlayedRecord = {
    path: filePath,
    name: name.trim() || filePath.split(/[\\/]/).pop() || "视频",
    time: completed && safeDuration > 0 ? safeDuration : safeTime,
    duration: safeDuration,
    percent: computeProgressPercent(safeTime, safeDuration, completed),
    completed,
    updatedAt: options?.now ?? Date.now(),
  };
  const store = getStorage(options?.storage);
  if (!store) return record;
  try {
    const map = readJsonMap<FolderLastPlayedRecord>(FOLDER_LAST_PLAYED_STORAGE_KEY, store);
    map[folderKey] = record;
    pruneMapByUpdatedAt(map, MAX_FOLDER_RECORDS);
    store.setItem(FOLDER_LAST_PLAYED_STORAGE_KEY, JSON.stringify(map));
  } catch {
    /* Ignore quota/private-mode storage errors */
  }
  return record;
}

/**
 * Builds a concise human-readable progress label for playlist rows and resume cards.
 */
export function formatProgressSummary(
  record: Pick<VideoProgressRecord, "time" | "duration" | "percent" | "completed"> | null,
): string {
  if (!record) return "";
  if (record.completed) return "已看完";
  if (record.duration > 0) {
    const pct = Math.max(1, Math.min(99, record.percent || computeProgressPercent(record.time, record.duration)));
    return `${pct}% · ${formatPlayerTime(record.time)}`;
  }
  if (record.time > 0) {
    return `看到 ${formatPlayerTime(record.time)}`;
  }
  return "";
}
