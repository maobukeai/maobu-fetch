const types = [
  ["video", /\.(?:mp4|mkv|avi|webm|mov|flv|ts|m4v|wmv|m3u8|mpd)$/i],
  ["audio", /\.(?:mp3|flac|aac|ogg|opus|wav|m4a|wma)$/i],
  ["image", /\.(?:jpg|jpeg|png|gif|webp|svg|bmp|ico|avif)$/i],
  ["document", /\.(?:docx?|pdf|txt|pptx?|xlsx?|epub|mobi|md)$/i],
  ["archive", /\.(?:zip|rar|7z|tar|gz|bz2|xz|iso|tgz)$/i],
  ["installer", /\.(?:exe|msi|apk|dmg|deb|rpm|pkg)$/i],
  ["torrent", /\.torrent$/i],
] as const;

const protectedHost = /(?:^|\.)(?:t\.me|telegram\.me|telegram\.dog|telegram\.org)$/i;

export const pageLinkCategories = [
  ...types.map(([type]) => type), "magnet", "other",
] as const;

export interface PageFileLink {
  url: string;
  name: string;
  host: string;
  type: string;
}

export interface PageFileLinks {
  links: PageFileLink[];
  truncated: boolean;
}

export function canReadPageLinks(raw: string): boolean {
  try {
    const url = new URL(raw);
    return (url.protocol === "http:" || url.protocol === "https:") &&
      !!url.hostname && !url.username && !url.password && !protectedHost.test(url.hostname);
  } catch {
    return false;
  }
}

export function parsePageFileLinks(payload: { links?: unknown; truncated?: boolean }): PageFileLinks {
  const links: PageFileLink[] = [];
  const seen = new Set<string>();
  for (const raw of Array.isArray(payload.links) ? payload.links.slice(0, 200) : []) {
    if (typeof raw !== "string" || raw.length > 4096 || seen.has(raw)) continue;
    if (/^magnet:\?/i.test(raw)) {
      try {
        const parsed = new URL(raw);
        if (parsed.searchParams.getAll("xt").some(value => /^urn:(?:btih:(?:[a-f0-9]{40}|[a-z2-7]{32})|btmh:1220[a-f0-9]{64})$/i.test(value))) {
          links.push({ url: raw, name: "", host: "", type: "magnet" });
          seen.add(raw);
        }
      } catch { /* An invalid URL is not a selectable item. */ }
      continue;
    }
    if (!canReadPageLinks(raw)) continue;
    const url = new URL(raw);
    const basename = url.pathname.split("/").pop() || url.hostname;
    let label = basename;
    try { label = decodeURIComponent(basename); } catch { /* Display the encoded filename. */ }
    const name = label.replace(/[\u0000-\u001f\u007f\u202a-\u202e\u2066-\u2069]/g, "").trim().slice(0, 120);
    const type = types.find(([, extension]) => extension.test(label))?.[0] ?? "other";
    links.push({ url: raw, name, host: url.host, type });
    seen.add(raw);
  }
  return { links, truncated: payload.truncated === true || (Array.isArray(payload.links) && payload.links.length > 200) };
}
