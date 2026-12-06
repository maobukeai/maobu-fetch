import { isLanzouUrl, isPan123Url } from "./share-url";

export type CloudSharePlatform = "baidu" | "quark" | "lanzou" | "pan123" | "pikpak";

export interface ExtractedShareInfo {
  platform?: CloudSharePlatform;
  url?: string;
  passCode?: string;
}

const EXPLICIT_QUERY_KEYS = new Set(["pwd", "passcode", "pass_code", "sharepwd"]);
const CLOUD_ONLY_QUERY_KEYS = new Set(["p", "code"]);
const PASSCODE_PARAM_VALUE_RE = /^[A-Za-z0-9]{3,12}$/;
const STUCK_PASSCODE_SUFFIX_RE =
  /(?:提取码|访问码|访问密码|提取密码|分享密码|密码|口令)\s*(?:为|是)?\s*[:：=\s]*[A-Za-z0-9]{3,8}.*$/iu;
const CJK_DELIMITER_SPLIT_RE = /[，。！？；：（【《「『“‘）】》」』”’]/u;
const ARCHIVE_PASSWORD_RE = /(?:解压密码|压缩包密码)\s*(?:为|是)?\s*[:：=\s]*[A-Za-z0-9._-]{1,32}/giu;
const CJK_PASSCODE_RE =
  /(?:提取码|访问码|访问密码|提取密码|分享密码|密码|口令)\s*(?:为|是)?\s*[:：=\s]*([A-Za-z0-9]{3,8})(?![A-Za-z0-9])/iu;
const ASCII_PASSCODE_RE =
  /(?:^|[\s,，。;；(（\[【])(?:passcode|pass_code|sharepwd|pwd)\s*[:：=\s]+\s*([A-Za-z0-9]{4,8})(?![A-Za-z0-9])/iu;
const FIRST_HTTP_URL_RE = /https?:\/\/[^\s<>"']+/i;

function trimUnbalancedClosing(value: string): string {
  let out = value;
  const pairs: Array<[string, string]> = [
    ["(", ")"],
    ["[", "]"],
    ["{", "}"],
  ];
  let changed = true;
  while (changed) {
    changed = false;
    const strippedPunct = out.replace(/[.,!?;:]+$/, "");
    if (strippedPunct !== out) {
      out = strippedPunct;
      changed = true;
    }
    for (const [open, close] of pairs) {
      while (out.endsWith(close)) {
        const opens = out.split(open).length - 1;
        const closes = out.split(close).length - 1;
        if (closes > opens) {
          out = out.slice(0, -1);
          changed = true;
        } else {
          break;
        }
      }
    }
  }
  return out;
}

/**
 * 清理紧贴在分享链接末尾的中文标点或无空格粘贴的“提取码:xxxx”后缀，保留合法 URL 结构。
 */
export function stripShareUrlTrailingNoise(rawUrl: string): string {
  const trimmed = rawUrl.trim();
  if (!trimmed) return "";
  const withoutStuckPasscode = trimmed.replace(STUCK_PASSCODE_SUFFIX_RE, "");
  const beforeFullwidth = withoutStuckPasscode.split(CJK_DELIMITER_SPLIT_RE)[0] ?? "";
  return trimUnbalancedClosing(beforeFullwidth);
}

export function detectCloudSharePlatform(rawUrl: string): CloudSharePlatform | undefined {
  try {
    const url = new URL(rawUrl.trim());
    if (!["http:", "https:"].includes(url.protocol) || url.pathname === "/") return undefined;
    const host = url.hostname.toLowerCase();
    if (
      (host === "pan.baidu.com" || host === "yun.baidu.com") &&
      /^\/(?:s\/|share\/init)/i.test(url.pathname)
    ) {
      return "baidu";
    }
    if ((host === "quark.cn" || host.endsWith(".quark.cn")) && /^\/s\/[A-Za-z0-9_-]+/i.test(url.pathname)) {
      return "quark";
    }
    if (
      /^(?:[a-z0-9-]+\.)?(?:mypikpak\.(?:com|net)|pikpak\.me)$/i.test(host) &&
      /^\/s\/[A-Za-z0-9_-]+/i.test(url.pathname)
    ) {
      return "pikpak";
    }
    if (isPan123Url(rawUrl)) return "pan123";
    if (isLanzouUrl(rawUrl)) return "lanzou";
    return undefined;
  } catch {
    return undefined;
  }
}

export function normalizeShareUrl(rawUrl: string): string | undefined {
  const cleaned = stripShareUrlTrailingNoise(rawUrl);
  if (!cleaned) return undefined;
  try {
    const parsed = new URL(cleaned);
    if (!["http:", "https:"].includes(parsed.protocol)) return undefined;
    return parsed.href;
  } catch {
    return undefined;
  }
}

export function extractPassCodeFromUrl(rawUrl: string): string | undefined {
  const cleaned = stripShareUrlTrailingNoise(rawUrl);
  if (!cleaned) return undefined;
  try {
    const parsed = new URL(cleaned);
    if (!["http:", "https:"].includes(parsed.protocol)) return undefined;
    const isCloud = !!detectCloudSharePlatform(parsed.href);
    for (const [key, value] of parsed.searchParams) {
      const lower = key.toLowerCase();
      const trimmed = value.trim();
      if (!PASSCODE_PARAM_VALUE_RE.test(trimmed)) continue;
      if (EXPLICIT_QUERY_KEYS.has(lower) || (isCloud && CLOUD_ONLY_QUERY_KEYS.has(lower))) {
        return trimmed;
      }
    }
    if (parsed.hash.includes("?")) {
      const hashQuery = parsed.hash.slice(parsed.hash.indexOf("?") + 1);
      const hashParams = new URLSearchParams(hashQuery);
      for (const [key, value] of hashParams) {
        const lower = key.toLowerCase();
        const trimmed = value.trim();
        if (!PASSCODE_PARAM_VALUE_RE.test(trimmed)) continue;
        if (EXPLICIT_QUERY_KEYS.has(lower) || (isCloud && CLOUD_ONLY_QUERY_KEYS.has(lower))) {
          return trimmed;
        }
      }
    }
    return undefined;
  } catch {
    return undefined;
  }
}

export function extractPassCodeFromText(rawText: string, knownUrl?: string): string | undefined {
  const urlCandidate = knownUrl?.trim() || rawText.match(FIRST_HTTP_URL_RE)?.[0];
  if (urlCandidate) {
    const fromUrl = extractPassCodeFromUrl(urlCandidate);
    if (fromUrl) return fromUrl;
  }
  if (!rawText || typeof rawText !== "string") return undefined;

  let textWithoutUrls = rawText;
  const normalizedKnown = knownUrl ? stripShareUrlTrailingNoise(knownUrl) : undefined;
  if (normalizedKnown) {
    textWithoutUrls = textWithoutUrls.split(normalizedKnown).join(" ");
  }
  textWithoutUrls = textWithoutUrls.replace(/https?:\/\/[^\s<>"']+/gi, (matched) => {
    const cleaned = stripShareUrlTrailingNoise(matched);
    return cleaned && cleaned.length < matched.length ? ` ${matched.slice(cleaned.length)}` : " ";
  });

  const textWithoutArchivePwd = textWithoutUrls.replace(ARCHIVE_PASSWORD_RE, " ");
  const cjkMatch = textWithoutArchivePwd.match(CJK_PASSCODE_RE);
  if (cjkMatch?.[1]) return cjkMatch[1].trim();

  const asciiMatch = textWithoutArchivePwd.match(ASCII_PASSCODE_RE);
  if (asciiMatch?.[1]) return asciiMatch[1].trim();

  return undefined;
}

export function extractShareInfo(rawText: string): ExtractedShareInfo {
  if (!rawText || typeof rawText !== "string") return {};
  const matchedUrl = rawText.match(FIRST_HTTP_URL_RE)?.[0];
  const url = matchedUrl ? normalizeShareUrl(matchedUrl) : undefined;
  const platform = url ? detectCloudSharePlatform(url) : undefined;
  const passCode = extractPassCodeFromText(rawText, url);
  return { platform, url, passCode };
}
