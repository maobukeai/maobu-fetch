import { drives, links, platform } from "./model";

const URL_QUERY_KEYS = ["pwd", "p", "passcode", "pass_code", "sharepwd", "password", "code"] as const;
const CODE_TOKEN_RE = /^[A-Za-z0-9_-]{2,16}$/;
const ASCII_URL_RE = /(?:https?:\/\/|magnet:\?|tg:\/\/(?:resolve|privatepost)\?)[A-Za-z0-9._~:/?#[\]@!$&'()*+,;=%-]+/gi;
const ARCHIVE_PASSWORD_RE = /(?:解压密码|压缩包密码)\s*(?:[:：=]|为|是)?\s*[【\[「『（(《"'`]*\s*[A-Za-z0-9._-]{1,32}\s*[】\]」』）)》"'`]*/gi;
const ENGLISH_STOPWORDS = new Set([
  "http", "https", "www", "com", "net", "org", "cn", "null", "none", "undefined",
  "here", "below", "above", "link", "url", "free", "open", "app", "file", "files",
  "share", "required", "optional", "empty", "public", "private",
]);

const EXPLICIT_TEXT_PATTERNS: readonly RegExp[] = [
  /(?:提取密码|提取码|访问密码|访问码|分享密码|分享码|取件码|密码|口令)\s*(?:[:：=]|为|是)?\s*[【\[「『（(《"'`]*\s*([A-Za-z0-9_-]{2,16})\s*[】\]」』）)》"'`]*/i,
  /(?:extract(?:ion)?\s*code|access\s*code|share\s*code|passcode|password|pwd)\s*(?:[:：=]|\bis\b)?\s*[【\[「『（(《"'`]*\s*([A-Za-z0-9_-]{2,16})\s*[】\]」』）)》"'`]*/i,
];

const GENERIC_CODE_PATTERN = /\bcode\s*[:：=]\s*[【\[「『（(《"'`]*\s*([A-Za-z0-9_-]{3,16})\s*[】\]」』）)》"'`]*/i;

function isValidPasscodeCandidate(candidate: string, strictEnglish: boolean): boolean {
  const value = candidate.trim();
  if (!CODE_TOKEN_RE.test(value)) return false;
  const lower = value.toLowerCase();
  if (ENGLISH_STOPWORDS.has(lower)) return false;
  if (strictEnglish && /^[a-z]+$/i.test(value) && value.length > 6) return false;
  return true;
}

/**
 * Extract a cloud-drive share passcode from URL query parameters such as
 * `?pwd=`, `?p=`, `?passcode=`, or `?SharePwd=`.
 */
export function extractPasscodeFromUrl(rawUrl: string): string {
  const trimmed = rawUrl.trim();
  if (!trimmed || !drives.includes(platform(trimmed))) return "";
  try {
    const parsed = new URL(trimmed);
    const params: Array<[string, string]> = [];
    parsed.searchParams.forEach((value, name) => {
      params.push([name.toLowerCase(), value.trim()]);
    });
    for (const key of URL_QUERY_KEYS) {
      for (const [name, value] of params) {
        if (name === key && isValidPasscodeCandidate(value, false)) {
          return value;
        }
      }
    }
  } catch {
    return "";
  }
  return "";
}

/**
 * Extract a share passcode from Chinese or English share text after removing
 * ASCII URL substrings so path segments never masquerade as passcodes.
 */
export function extractPasscodeFromText(rawText: string): string {
  const cleaned = rawText.replace(ASCII_URL_RE, " ").replace(ARCHIVE_PASSWORD_RE, " ");
  for (const pattern of EXPLICIT_TEXT_PATTERNS) {
    const match = cleaned.match(pattern);
    if (match?.[1] && isValidPasscodeCandidate(match[1], false)) {
      return match[1].trim();
    }
  }
  const generic = cleaned.match(GENERIC_CODE_PATTERN);
  if (generic?.[1] && isValidPasscodeCandidate(generic[1], true)) {
    return generic[1].trim();
  }
  return "";
}

/**
 * Auto-detect a share passcode from pasted/shared text and its primary URL.
 * Prefers URL query parameters on recognized cloud-drive links, then falls back
 * to Chinese/English share-copy labels.
 */
export function extractSharePasscode(rawText: string, primaryUrl?: string): string {
  const candidateUrl = (primaryUrl ?? links(rawText)[0] ?? "").trim();
  if (candidateUrl) {
    const fromUrl = extractPasscodeFromUrl(candidateUrl);
    if (fromUrl) return fromUrl;
  }
  if (!rawText.trim()) return "";
  if (candidateUrl && !drives.includes(platform(candidateUrl))) return "";
  return extractPasscodeFromText(rawText);
}
