import type { DownloadTask } from "../bridge";
import { singleTaskMediaFile, taskMediaFiles, type TaskMediaFile } from "../task-media-file";

export type MediaKind = "video" | "image" | "audio";
export type MediaFilter = "all" | MediaKind;
export type MediaLayout = "grid" | "list";
export type MediaSort = "newest" | "name" | "size";

const VIDEO_EXTS = new Set(["mp4", "m4v", "webm", "mkv", "mov", "flv", "ts", "avi"]);
const IMAGE_EXTS = new Set(["jpg", "jpeg", "png", "webp", "gif", "avif", "bmp"]);
const AUDIO_EXTS = new Set(["mp3", "m4a", "ogg", "opus", "wav", "aac", "flac"]);

export function fileExtension(filename: string): string {
  const clean = filename.trim();
  const dot = clean.lastIndexOf(".");
  if (dot <= 0 || dot === clean.length - 1) return "";
  return clean.slice(dot + 1).toLowerCase();
}

export function classifyMediaTask(task: DownloadTask): MediaKind | null {
  if (task.status !== "completed") return null;
  const file = singleTaskMediaFile(task);
  if (!file) return null;
  const ext = fileExtension(file.file_name);
  if (VIDEO_EXTS.has(ext)) return "video";
  if (IMAGE_EXTS.has(ext)) return "image";
  if (AUDIO_EXTS.has(ext)) return "audio";
  return null;
}

export interface MediaLibraryItem {
  task: TaskMediaFile;
  kind: MediaKind;
  ext: string;
  qualityLabel: string;
  durationLabel: string;
}

export function formatShortDuration(seconds?: number): string {
  if (seconds == null || !Number.isFinite(seconds) || seconds <= 0) return "";
  const total = Math.floor(seconds);
  const h = Math.floor(total / 3600);
  const m = Math.floor((total % 3600) / 60);
  const s = total % 60;
  const mm = String(m).padStart(2, "0");
  const ss = String(s).padStart(2, "0");
  return h > 0 ? `${h}:${mm}:${ss}` : `${mm}:${ss}`;
}

export function collectMediaItems(tasks: readonly DownloadTask[]): MediaLibraryItem[] {
  const items: MediaLibraryItem[] = [];
  for (const task of tasks) {
    if (task.status !== "completed") continue;
    for (const file of taskMediaFiles(task)) {
      const kind = classifyMediaTask(file);
      if (!kind) continue;
      const ext = fileExtension(file.file_name).toUpperCase();
      const qualityLabel = task.media?.format_label?.trim() || ext;
      items.push({ task: file, kind, ext, qualityLabel, durationLabel: "" });
    }
  }
  items.sort((a, b) => (b.task.completed_at || b.task.created_at) - (a.task.completed_at || a.task.created_at));
  return items;
}

function mediaTaskHost(url?: string): string {
  if (!url) return "";
  try { return new URL(url).hostname.toLowerCase(); } catch { return ""; }
}

export function filterMediaItems(
  items: readonly MediaLibraryItem[],
  query: string
): MediaLibraryItem[];
export function filterMediaItems(
  items: readonly MediaLibraryItem[],
  filter: MediaFilter,
  query: string
): MediaLibraryItem[];
export function filterMediaItems(
  items: readonly MediaLibraryItem[],
  filterOrQuery: MediaFilter | string,
  maybeQuery?: string
): MediaLibraryItem[] {
  const hasFilter = maybeQuery !== undefined;
  const filter: MediaFilter = hasFilter ? (filterOrQuery as MediaFilter) : "all";
  const query = hasFilter ? maybeQuery : filterOrQuery;
  const needle = query.trim().toLowerCase();
  return items.filter(item => {
    if (filter !== "all" && item.kind !== filter) return false;
    if (!needle) return true;
    return item.task.file_name.toLowerCase().includes(needle)
      || (item.task.fileRelative || "").toLowerCase().includes(needle)
      || mediaTaskHost(item.task.url).includes(needle)
      || mediaTaskHost(item.task.final_url).includes(needle)
      || (item.task.media?.format_label || "").toLowerCase().includes(needle)
      || (item.task.media?.extractor || "").toLowerCase().includes(needle)
      || item.ext.toLowerCase().includes(needle);
  });
}

export function sortMediaItems(
  items: readonly MediaLibraryItem[],
  sort: MediaSort,
): MediaLibraryItem[] {
  const sorted = [...items];
  const naturalCompare = (a: MediaLibraryItem, b: MediaLibraryItem) =>
    a.task.file_name.localeCompare(b.task.file_name, undefined, { numeric: true, sensitivity: "base" });
  const newestCompare = (a: MediaLibraryItem, b: MediaLibraryItem) =>
    (b.task.completed_at || b.task.created_at) - (a.task.completed_at || a.task.created_at);

  if (sort === "name") {
    sorted.sort((a, b) => naturalCompare(a, b) || newestCompare(a, b));
  } else if (sort === "size") {
    sorted.sort((a, b) => {
      const sizeDiff = (b.task.total_bytes || b.task.downloaded_bytes) - (a.task.total_bytes || a.task.downloaded_bytes);
      return sizeDiff || newestCompare(a, b) || naturalCompare(a, b);
    });
  } else {
    sorted.sort((a, b) => newestCompare(a, b) || naturalCompare(a, b));
  }
  return sorted;
}

export function countByMediaKind(items: readonly MediaLibraryItem[]): Record<MediaFilter, number> {
  const counts: Record<MediaFilter, number> = { all: items.length, video: 0, image: 0, audio: 0 };
  for (const item of items) counts[item.kind] += 1;
  return counts;
}
