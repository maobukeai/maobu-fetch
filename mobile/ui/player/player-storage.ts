import { mediaText, translateMedia, type MediaText } from "../media-text";
import type { PlaylistSortType, PlayMode } from "../../../src/components/player/player-ui-model";
import type { DownloadTask } from "../bridge";

const POSITION_STORAGE_KEY = "maobu_mobile_player_positions_v1";
const MAX_POSITIONS = 80;

export interface MobileSubtitleTrack {
  id: string;
  name: string;
  ext: string;
  url?: string;
  token?: string;
  content?: string;
  imported?: boolean;
}

export interface NativeMediaTrack {
  index: number;
  kind: "audio" | "subtitle";
  language: string;
  label: string;
  selected: boolean;
}

export function normalizeNativeTracks(raw: unknown): NativeMediaTrack[] {
  const list = Array.isArray(raw)
    ? raw
    : raw && typeof raw === "object" && Array.isArray((raw as { tracks?: unknown }).tracks)
      ? (raw as { tracks: unknown[] }).tracks
      : [];
  const out: NativeMediaTrack[] = [];
  for (const item of list) {
    if (!item || typeof item !== "object") continue;
    const rec = item as Record<string, unknown>;
    const index = Number(rec.index);
    const kind = rec.kind === "audio" || rec.kind === "subtitle" ? rec.kind : null;
    if (!Number.isInteger(index) || index < 0 || !kind) continue;
    const language = typeof rec.language === "string" ? rec.language.trim() : "";
    const label = typeof rec.label === "string" && rec.label.trim()
      ? rec.label.trim()
      : language || (kind === "audio" ? mediaText("player.fallbackAudio", { count: index + 1 }) : mediaText("player.fallbackEmbeddedSubtitle", { count: index + 1 }));
    out.push({ index, kind, language, label, selected: rec.selected === true });
  }
  return out;
}

export function groupNativeTracks(tracks: NativeMediaTrack[]): {
  audio: NativeMediaTrack[];
  subtitle: NativeMediaTrack[];
} {
  return {
    audio: tracks.filter(t => t.kind === "audio"),
    subtitle: tracks.filter(t => t.kind === "subtitle"),
  };
}

export function hasSwitchableNativeTracks(tracks: NativeMediaTrack[]): boolean {
  const { audio, subtitle } = groupNativeTracks(tracks);
  return audio.length > 1 || subtitle.length > 0;
}

export function clampVolumeBoost(percent: number): number {
  if (!Number.isFinite(percent)) return 100;
  return Math.max(0, Math.min(200, Math.round(percent)));
}

export function nextPlayMode(current: PlayMode): PlayMode {
  if (current === "sequence") return "loop";
  if (current === "loop") return "single";
  if (current === "single") return "shuffle";
  return "sequence";
}

export function playModeLabel(mode: PlayMode, viewText: MediaText = mediaText): string {
  if (mode === "single") return viewText("player.modeSingle");
  if (mode === "loop") return viewText("player.modeLoop");
  if (mode === "shuffle") return viewText("player.modeShuffle");
  return viewText("player.modeSequence");
}

export function computeNextIndex(
  currentIndex: number,
  total: number,
  mode: PlayMode,
  direction: 1 | -1 = 1,
  automatic = true,
  random = Math.random,
): number {
  if (total <= 0) return -1;
  if (mode === "single" && direction === 1 && automatic) return currentIndex;
  if (mode === "shuffle" && direction === 1) {
    if (total === 1) return -1;
    if (currentIndex < 0 || currentIndex >= total) return Math.floor(random() * total);
    const pick = Math.floor(random() * (total - 1));
    return pick >= currentIndex ? pick + 1 : pick;
  }
  const next = currentIndex + direction;
  if (next >= 0 && next < total) return next;
  if (mode === "loop") return (next + total) % total;
  return -1;
}

const queueCollator = new Intl.Collator("zh-CN", { numeric: true, sensitivity: "base" });

export function filterPlayerQueue<T extends Pick<DownloadTask, "file_name" | "total_bytes" | "downloaded_bytes"> & { fileRelative?: string }>(
  queue: readonly T[], search: string, sort: PlaylistSortType,
): T[] {
  const keyword = search.trim().toLowerCase();
  const visible = queue.filter(item => item.file_name.toLowerCase().includes(keyword)
    || item.fileRelative?.toLowerCase().includes(keyword));
  if (sort === "name-asc" || sort === "name-desc") {
    const direction = sort === "name-asc" ? 1 : -1;
    return visible.sort((a, b) => direction * queueCollator.compare(a.file_name, b.file_name));
  }
  if (sort === "size-asc" || sort === "size-desc") {
    const direction = sort === "size-asc" ? 1 : -1;
    const size = (entry: T) => entry.total_bytes || entry.downloaded_bytes || 0;
    return visible.sort((a, b) => direction * (size(a) - size(b)));
  }
  return visible;
}

export function loadSavedPosition(taskId: string): number {
  if (!taskId) return 0;
  try {
    const raw = localStorage.getItem(POSITION_STORAGE_KEY);
    if (!raw) return 0;
    const map = JSON.parse(raw) as Record<string, { time: number; updated: number }>;
    const entry = map[taskId];
    return entry && Number.isFinite(entry.time) && entry.time > 0 ? entry.time : 0;
  } catch {
    return 0;
  }
}

export function savePlaybackPosition(taskId: string, time: number, duration: number): void {
  if (!taskId || !Number.isFinite(time) || !Number.isFinite(duration) || duration <= 0) return;
  try {
    const raw = localStorage.getItem(POSITION_STORAGE_KEY);
    const map: Record<string, { time: number; updated: number }> = raw ? JSON.parse(raw) : {};
    if (time < 5 || time / duration >= 0.95) {
      delete map[taskId];
    } else {
      map[taskId] = { time: Math.floor(time), updated: Date.now() };
      const keys = Object.keys(map);
      if (keys.length > MAX_POSITIONS) {
        keys
          .sort((a, b) => (map[a]?.updated || 0) - (map[b]?.updated || 0))
          .slice(0, keys.length - MAX_POSITIONS)
          .forEach(oldKey => delete map[oldKey]);
      }
    }
    localStorage.setItem(POSITION_STORAGE_KEY, JSON.stringify(map));
  } catch {
    /* Ignore storage quota errors in restricted webviews. */
  }
}

export function normalizeSubtitleTracks(raw: unknown): MobileSubtitleTrack[] {
  const list = Array.isArray(raw)
    ? raw
    : raw && typeof raw === "object"
      ? ((raw as { subtitles?: unknown; items?: unknown }).subtitles
        ?? (raw as { items?: unknown }).items)
      : null;
  if (!Array.isArray(list)) return [];
  const tracks: MobileSubtitleTrack[] = [];
  for (let i = 0; i < list.length; i++) {
    const item = list[i];
    if (!item || typeof item !== "object") continue;
    const rec = item as Record<string, unknown>;
    const sourceName = typeof rec.name === "string" && rec.name.trim()
      ? rec.name.trim()
      : typeof rec.file_name === "string" && rec.file_name.trim()
        ? rec.file_name.trim()
        : "";
    const stableName = sourceName || translateMedia("zh-CN", "player.fallbackSubtitle", { count: i + 1 });
    const ext = typeof rec.ext === "string" && rec.ext.trim()
      ? rec.ext.trim().toLowerCase()
      : stableName.split(".").pop()?.toLowerCase() || "srt";
    const url = typeof rec.url === "string" && rec.url ? rec.url : undefined;
    const token = typeof rec.token === "string" && rec.token ? rec.token : undefined;
    const content = typeof rec.content === "string" ? rec.content : undefined;
    if (!url && !token && content == null) continue;
    tracks.push({
      id: typeof rec.id === "string" && rec.id ? rec.id : `${i}-${stableName}`,
      name: sourceName || mediaText("player.fallbackSubtitle", { count: i + 1 }),
      ext,
      url,
      token,
      content,
    });
  }
  return tracks;
}
