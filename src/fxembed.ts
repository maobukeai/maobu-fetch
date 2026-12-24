import { safeDisplayName } from "./formatters";
import type { MediaFormat, MediaProbeResult } from "./types";

function webUrl(value: string) {
  try {
    const u = new URL(value);
    return ["https:", "http:"].includes(u.protocol) && !u.username && !u.password && !u.port ? u : undefined;
  } catch { return undefined; }
}

const X_POST_HOST = /^(?:(?:www|mobile|m)\.)?(?:x|twitter)\.com$|^(?:(?:www|mobile|m|d|dl|g|c)\.)?(?:fxtwitter|vxtwitter|fixupx|fixvx|twittpr)\.com$/;
const X_POST_PATH = /^\/(\w+|i\/web)\/status(?:es)?\/([1-9]\d{0,19})(?:\/(?:video|photo)\/\d+)?(?:\/[a-z]{2})?\/?$/;

export function parseXPost(input: string, resolved?: string | null): { author: string; id: string; canonicalUrl: string } | undefined {
  let url = webUrl(input);
  if (url?.hostname === "t.co" && resolved) url = webUrl(resolved);
  if (!url || !X_POST_HOST.test(url.hostname)) return;
  let path: string;
  try { path = decodeURI(url.pathname).replace(/[.,!?)，。！？）]+$/u, ""); } catch { return; }
  const match = X_POST_PATH.exec(path);
  if (!match) return;
  const [, author, id] = match;
  return { author, id, canonicalUrl: `https://x.com/${author}/status/${id}` };
}

export function xPostId(input: string, resolved?: string | null): string | undefined {
  return parseXPost(input, resolved)?.id;
}

export function normalizeXPostUrl(input: string, resolved?: string | null): string | undefined {
  return parseXPost(input, resolved)?.canonicalUrl;
}

export function isXShortLink(input: string) { return webUrl(input)?.hostname === "t.co"; }

export function isXSpacePage(input: string, resolved?: string | null): boolean {
  let url = webUrl(input);
  if (url?.hostname === "t.co" && resolved) url = webUrl(resolved);
  return !!url && X_POST_HOST.test(url.hostname)
    && /^\/i\/spaces\/[A-Za-z0-9]{13,64}(?:\/peek)?\/?$/.test(url.pathname);
}

export type FxMediaGroup = { index: number; image: boolean; formats: MediaFormat[] };
export type FxSelection = Record<number, string>;
export const X_SYNDICATION_EXTRACTOR = "TwitterSyndication";

function mediaUrl(f: MediaFormat) {
  const url = f.image_url || f.url;
  const parsed = url && webUrl(url);
  if (!parsed || parsed.protocol !== "https:" || parsed.hash) return;
  const allowed = f.image_url ? "pbs.twimg.com" : "video.twimg.com";
  if (parsed.hostname !== allowed || (!f.image_url && !/\.mp4$/i.test(parsed.pathname))) return;
  return url;
}

export function xSyndicationVideoUrl(format?: MediaFormat): string | undefined {
  if (!format?.has_video || format.image_url || format.requires_ffmpeg) return;
  return mediaUrl(format);
}

export function usesXAttachmentPicker(media: MediaProbeResult): boolean {
  return media.extractor === "FxEmbed" || (media.extractor === X_SYNDICATION_EXTRACTOR
    && (media.media_type === "mixed" || media.formats.some(f => f.id.startsWith("fx-"))));
}

export function fxGroups(media?: MediaProbeResult): FxMediaGroup[] {
  if (!media || !usesXAttachmentPicker(media)) return [];
  const groups = new Map<number, FxMediaGroup>();
  for (const f of media.formats) {
    const match = /^fx-([1-9]\d*)-[1-9]\d*$/.exec(f.id);
    if (!match || !(f.image_url ? mediaUrl(f) : xSyndicationVideoUrl(f))) continue;
    const index = Number(match[1]);
    const group = groups.get(index) ?? { index, image: !!f.image_url, formats: [] };
    if (group.image !== !!f.image_url || group.formats.some(item => item.id === f.id)) continue;
    group.formats.push(f);
    groups.set(index, group);
  }
  for (const group of groups.values()) {
    group.formats.sort((a, b) => (b.height ?? 0) - (a.height ?? 0) || (b.width ?? 0) - (a.width ?? 0)
      || (b.bitrate_kbps ?? 0) - (a.bitrate_kbps ?? 0));
  }
  return [...groups.values()].sort((a, b) => a.index - b.index);
}

export function fxFiles(groups: FxMediaGroup[], selected: FxSelection, name: string) {
  return groups.flatMap(group => {
    const format = group.formats.find(f => f.id === selected[group.index]);
    if (!format) return [];
    const url = mediaUrl(format);
    if (!url) return [];
    const extension = format.extension?.toLowerCase();
    const ext = group.image && extension && /^(?:jpg|jpeg|png|webp|gif|avif)$/.test(extension) ? extension : group.image ? "jpg" : "mp4";
    const stem = safeDisplayName(name).replace(/\.(?:jpe?g|png|webp|gif|avif|mp4)$/i, "") || "X 帖子";
    return [{ url, file_name: stem + (groups.length > 1 ? "_" + group.index : "") + "." + ext }];
  });
}
