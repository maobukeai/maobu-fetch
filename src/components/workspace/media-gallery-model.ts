import type { DownloadTask } from "../../types";

export type GalleryMediaKind = "video" | "image" | "audio";
export type GalleryKindFilter = "all" | GalleryMediaKind;
export type GallerySortKey = "newest" | "name" | "size";

export interface GalleryFilterOptions {
  kind: GalleryKindFilter;
  sort: GallerySortKey;
  query: string;
}

export interface GalleryItem {
  task: DownloadTask;
  kind: GalleryMediaKind;
  filePath: string;
  extension: string;
  sizeBytes: number;
  host: string;
  completedAt: number;
}

export interface GallerySummary {
  count: number;
  totalBytes: number;
  countsByKind: Record<GalleryMediaKind, number>;
}

export const GALLERY_IMAGE_EXTENSIONS: readonly string[] = [
  ".png",
  ".jpg",
  ".jpeg",
  ".webp",
  ".gif",
  ".bmp",
  ".svg",
  ".ico",
  ".avif",
  ".tiff",
  ".tif",
  ".jfif",
];

export const GALLERY_AUDIO_EXTENSIONS: readonly string[] = [
  ".mp3",
  ".flac",
  ".wav",
  ".aac",
  ".m4a",
  ".ogg",
  ".opus",
];

export const GALLERY_VIDEO_EXTENSIONS: readonly string[] = [
  ".mp4",
  ".webm",
  ".mkv",
  ".mov",
  ".avi",
  ".flv",
  ".ts",
  ".wmv",
  ".m4v",
];

function normalizedBasename(fileName: string): string {
  const trimmed = String(fileName ?? "").trim();
  if (!trimmed) return "";
  const parts = trimmed.split(/[\\/]/);
  return (parts[parts.length - 1] ?? "").toLowerCase();
}

function matchesAnyExtension(fileName: string, extensions: readonly string[]): boolean {
  const base = normalizedBasename(fileName);
  if (!base) return false;
  return extensions.some((ext) => base.length > ext.length && base.endsWith(ext));
}

export function isGalleryImageFile(fileName: string): boolean {
  return matchesAnyExtension(fileName, GALLERY_IMAGE_EXTENSIONS);
}

export function isGalleryAudioFile(fileName: string): boolean {
  return matchesAnyExtension(fileName, GALLERY_AUDIO_EXTENSIONS);
}

export function isGalleryVideoFile(fileName: string): boolean {
  return matchesAnyExtension(fileName, GALLERY_VIDEO_EXTENSIONS);
}

export function extractGalleryExtension(fileName: string): string {
  const base = normalizedBasename(fileName);
  const dotIndex = base.lastIndexOf(".");
  if (dotIndex <= 0 || dotIndex >= base.length - 1) return "";
  return base.slice(dotIndex + 1).toUpperCase();
}

export function extractGalleryHost(url: string): string {
  const trimmed = String(url ?? "").trim();
  if (!trimmed) return "";
  try {
    const parsed = new URL(trimmed);
    if (parsed.protocol !== "http:" && parsed.protocol !== "https:") return "";
    const host = parsed.hostname.toLowerCase();
    if (!host) return "";
    return host.startsWith("www.") ? host.slice(4) : host;
  } catch {
    return "";
  }
}

/**
 * 仅对已完成（status === "completed"）任务识别媒体画廊类型：
 * - audio: .mp3/.flac/.wav/.aac/.m4a/.ogg/.opus
 * - image: .png/.jpg/.jpeg/.webp/.gif/.bmp/.svg/.ico/.avif/.tiff/.tif/.jfif
 * - video: .mp4/.webm/.mkv/.mov/.avi/.flv/.ts/.wmv/.m4v
 */
export function classifyGalleryMediaKind(
  task: Pick<DownloadTask, "status" | "file_name">
): GalleryMediaKind | null {
  if (task.status !== "completed") return null;
  if (isGalleryAudioFile(task.file_name)) return "audio";
  if (isGalleryImageFile(task.file_name)) return "image";
  if (isGalleryVideoFile(task.file_name)) return "video";
  return null;
}

/**
 * 安全拼接任务目标目录与文件名，不重复追加路径分隔符，并兼容 Windows / POSIX 根路径与 UNC 路径。
 */
export function buildTaskFilePath(
  task: Pick<DownloadTask, "destination" | "file_name">
): string {
  const rawDir = String(task.destination ?? "").trim();
  const rawName = String(task.file_name ?? "").trim();
  if (!rawDir) return rawName;
  if (!rawName) return rawDir;

  const separator = rawDir.includes("/") && !rawDir.includes("\\") ? "/" : "\\";
  const cleanName = rawName.replace(/^[\\/]+/, "");
  if (!cleanName) return rawDir;

  // 纯根路径（"/" 或 "\"）
  if (/^[\\/]+$/.test(rawDir)) {
    return `${separator}${cleanName}`;
  }

  const cleanDir = rawDir.replace(/[\\/]+$/, "");
  return `${cleanDir}${separator}${cleanName}`;
}

function taskByteSize(task: DownloadTask): number {
  const total =
    Number.isFinite(task.total_bytes) && task.total_bytes > 0
      ? task.total_bytes
      : 0;
  const downloaded =
    Number.isFinite(task.downloaded_bytes) && task.downloaded_bytes > 0
      ? task.downloaded_bytes
      : 0;
  return Math.max(total, downloaded);
}

function matchesGalleryQuery(item: GalleryItem, normalizedQuery: string): boolean {
  if (!normalizedQuery) return true;
  const tokens = normalizedQuery.split(/\s+/).filter(Boolean);
  if (tokens.length === 0) return true;
  const haystack = `${item.task.file_name} ${item.host} ${item.extension}`.toLowerCase();
  return tokens.every((token) => haystack.includes(token));
}

export function filterAndSortGalleryItems(
  tasks: readonly DownloadTask[],
  options: GalleryFilterOptions
): GalleryItem[] {
  const normalizedQuery = String(options.query ?? "").trim().toLowerCase();
  const items: GalleryItem[] = [];

  for (const task of tasks) {
    const kind = classifyGalleryMediaKind(task);
    if (!kind) continue;
    if (options.kind !== "all" && kind !== options.kind) continue;

    const item: GalleryItem = {
      task,
      kind,
      filePath: buildTaskFilePath(task),
      extension: extractGalleryExtension(task.file_name),
      sizeBytes: taskByteSize(task),
      host: extractGalleryHost(task.url),
      completedAt: task.completed_at ?? task.created_at ?? 0,
    };

    if (!matchesGalleryQuery(item, normalizedQuery)) continue;
    items.push(item);
  }

  items.sort((a, b) => {
    if (options.sort === "name") {
      const cmp = a.task.file_name.localeCompare(b.task.file_name, undefined, {
        numeric: true,
        sensitivity: "base",
      });
      if (cmp !== 0) return cmp;
      return b.completedAt - a.completedAt;
    }
    if (options.sort === "size") {
      if (b.sizeBytes !== a.sizeBytes) return b.sizeBytes - a.sizeBytes;
      if (b.completedAt !== a.completedAt) return b.completedAt - a.completedAt;
      return a.task.file_name.localeCompare(b.task.file_name);
    }
    // "newest"
    if (b.completedAt !== a.completedAt) return b.completedAt - a.completedAt;
    if (b.task.created_at !== a.task.created_at) {
      return b.task.created_at - a.task.created_at;
    }
    return a.task.file_name.localeCompare(b.task.file_name);
  });

  return items;
}

export function summarizeGalleryItems(items: readonly GalleryItem[]): GallerySummary {
  const countsByKind: Record<GalleryMediaKind, number> = {
    video: 0,
    image: 0,
    audio: 0,
  };
  let totalBytes = 0;

  for (const item of items) {
    countsByKind[item.kind] += 1;
    totalBytes += item.sizeBytes;
  }

  return {
    count: items.length,
    totalBytes,
    countsByKind,
  };
}

/**
 * 从真实任务列表中按频次统计热门来源域名（供高级筛选等模块复用）。
 */
export function computeTopDomains(
  tasks: readonly DownloadTask[],
  limit = 6
): string[] {
  const counts = new Map<string, number>();
  for (const task of tasks) {
    const host = extractGalleryHost(task.url);
    if (!host) continue;
    counts.set(host, (counts.get(host) ?? 0) + 1);
  }
  return [...counts.entries()]
    .sort((a, b) => (b[1] !== a[1] ? b[1] - a[1] : a[0].localeCompare(b[0])))
    .slice(0, Math.max(0, limit))
    .map(([domain]) => domain);
}
