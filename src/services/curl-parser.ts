import { stripShareUrlTrailingNoise } from "./share-passcode";

export interface ParsedCurlCommand {
  url: string;
  referer?: string;
  cookie?: string;
  authorization?: string;
  userAgent?: string;
  extraHeaders: Record<string, string>;
  headerCount: number;
}

const CURL_PREFIX_RE = /^\s*curl(?:\.exe)?(?=\s)/i;
const VALID_HEADER_NAME_RE = /^[!#$%&'*+\-.^_`|~0-9A-Za-z]+$/;
const CONTROL_CHAR_RE = /[\x00-\x1F\x7F]/;

const FORBIDDEN_HEADER_NAMES = new Set([
  "host",
  "content-length",
  "accept-encoding",
  "connection",
  "range",
  "transfer-encoding",
  "keep-alive",
  "upgrade-insecure-requests",
  "pragma",
  "cache-control",
  "te",
  "priority",
]);

const FORBIDDEN_HEADER_PREFIXES = ["sec-fetch-", "sec-ch-"];

/**
 * Flags that consume a separate argument token which must NOT be mistaken for a positional URL.
 */
const SKIP_VALUE_FLAGS = new Set([
  "-x",
  "--proxy",
  "-X",
  "--request",
  "-d",
  "--data",
  "--data-raw",
  "--data-binary",
  "--data-ascii",
  "--data-urlencode",
  "--json",
  "-F",
  "--form",
  "--form-string",
  "-o",
  "--output",
  "-u",
  "--user",
  "-U",
  "--proxy-user",
  "-c",
  "--cookie-jar",
  "-m",
  "--max-time",
  "--connect-timeout",
  "-w",
  "--write-out",
  "-T",
  "--upload-file",
  "-r",
  "--range",
  "--resolve",
  "--connect-to",
  "--max-redirs",
  "--retry",
  "--retry-delay",
  "--retry-max-time",
  "--interface",
  "--cacert",
  "--cert",
  "--key",
  "--oauth2-bearer",
  "--proxy-header",
  "-K",
  "--config",
  "-D",
  "--dump-header",
  "--output-dir",
  "--limit-rate",
  "--dns-servers",
  "--doh-url",
]);

const MIXED_LINK_RE =
  /(?:https?|tg):\/\/[^\s<>"'`，。！？；：（【《「『“‘）】》」』”’]+|magnet:\?[^\s<>"'`，。！？；：（【《「『“‘）】》」』”’]+/gi;

export function isForbiddenCurlHeader(name: string): boolean {
  const lower = name.trim().toLowerCase();
  if (!lower) return true;
  if (FORBIDDEN_HEADER_NAMES.has(lower)) return true;
  return FORBIDDEN_HEADER_PREFIXES.some((prefix) => lower.startsWith(prefix));
}

function isValidHttpUrl(candidate: string): boolean {
  try {
    const parsed = new URL(candidate);
    return (parsed.protocol === "http:" || parsed.protocol === "https:") && !!parsed.hostname;
  } catch {
    return false;
  }
}

function isCmdStyleCurl(raw: string): boolean {
  return (
    /^\s*curl\.exe(?=\s)/i.test(raw) ||
    /\^[ \t]*\r?\n/.test(raw) ||
    /(?:^|\s)\^"/.test(raw)
  );
}

function decodeAnsiCEscape(input: string, startIndex: number): { char: string; nextIndex: number } {
  const ch = input[startIndex];
  if (ch === undefined) return { char: "\\", nextIndex: startIndex };

  switch (ch) {
    case "'":
    case '"':
    case "\\":
    case "?":
      return { char: ch, nextIndex: startIndex + 1 };
    case "a":
      return { char: "\x07", nextIndex: startIndex + 1 };
    case "b":
      return { char: "\b", nextIndex: startIndex + 1 };
    case "e":
    case "E":
      return { char: "\x1b", nextIndex: startIndex + 1 };
    case "f":
      return { char: "\f", nextIndex: startIndex + 1 };
    case "n":
      return { char: "\n", nextIndex: startIndex + 1 };
    case "r":
      return { char: "\r", nextIndex: startIndex + 1 };
    case "t":
      return { char: "\t", nextIndex: startIndex + 1 };
    case "v":
      return { char: "\v", nextIndex: startIndex + 1 };
    case "x": {
      const hex = input.slice(startIndex + 1, startIndex + 3).match(/^[0-9a-fA-F]{1,2}/)?.[0];
      if (hex) {
        return { char: String.fromCharCode(parseInt(hex, 16)), nextIndex: startIndex + 1 + hex.length };
      }
      return { char: "\\x", nextIndex: startIndex + 1 };
    }
    case "u": {
      const hex = input.slice(startIndex + 1, startIndex + 5).match(/^[0-9a-fA-F]{1,4}/)?.[0];
      if (hex) {
        return { char: String.fromCodePoint(parseInt(hex, 16)), nextIndex: startIndex + 1 + hex.length };
      }
      return { char: "\\u", nextIndex: startIndex + 1 };
    }
    case "U": {
      const hex = input.slice(startIndex + 1, startIndex + 9).match(/^[0-9a-fA-F]{1,8}/)?.[0];
      if (hex) {
        const code = parseInt(hex, 16);
        if (code <= 0x10ffff) {
          return { char: String.fromCodePoint(code), nextIndex: startIndex + 1 + hex.length };
        }
      }
      return { char: "\\U", nextIndex: startIndex + 1 };
    }
    default: {
      if (ch >= "0" && ch <= "7") {
        const oct = input.slice(startIndex, startIndex + 3).match(/^[0-7]{1,3}/)?.[0] ?? ch;
        return { char: String.fromCharCode(parseInt(oct, 8) & 0xff), nextIndex: startIndex + oct.length };
      }
      return { char: "\\" + ch, nextIndex: startIndex + 1 };
    }
  }
}

function tokenizeBashCurl(raw: string): string[] {
  const tokens: string[] = [];
  let current = "";
  let hasToken = false;
  let i = 0;
  const len = raw.length;

  const flush = () => {
    if (hasToken) {
      tokens.push(current);
      current = "";
      hasToken = false;
    }
  };

  while (i < len) {
    const ch = raw[i];

    // Line continuation outside quotes: \ followed by optional spaces + newline
    if (ch === "\\") {
      const lineCont = raw.slice(i).match(/^\\[ \t]*\r?\n/);
      if (lineCont) {
        i += lineCont[0].length;
        continue;
      }
      if (i + 1 < len) {
        current += raw[i + 1];
        hasToken = true;
        i += 2;
        continue;
      }
      i += 1;
      continue;
    }

    if (/\s/.test(ch)) {
      flush();
      i += 1;
      continue;
    }

    // ANSI-C quoting: $'...'
    if (ch === "$" && raw[i + 1] === "'") {
      hasToken = true;
      i += 2;
      while (i < len && raw[i] !== "'") {
        if (raw[i] === "\\") {
          const decoded = decodeAnsiCEscape(raw, i + 1);
          current += decoded.char;
          i = decoded.nextIndex;
        } else {
          current += raw[i];
          i += 1;
        }
      }
      if (i < len && raw[i] === "'") i += 1;
      continue;
    }

    // Single-quoted literal string
    if (ch === "'") {
      hasToken = true;
      i += 1;
      while (i < len && raw[i] !== "'") {
        current += raw[i];
        i += 1;
      }
      if (i < len && raw[i] === "'") i += 1;
      continue;
    }

    // Double-quoted string
    if (ch === '"') {
      hasToken = true;
      i += 1;
      while (i < len && raw[i] !== '"') {
        if (raw[i] === "\\") {
          const lineCont = raw.slice(i).match(/^\\\r?\n/);
          if (lineCont) {
            i += lineCont[0].length;
            continue;
          }
          const next = raw[i + 1];
          if (next === '"' || next === "\\" || next === "$" || next === "`") {
            current += next;
            i += 2;
            continue;
          }
        }
        current += raw[i];
        i += 1;
      }
      if (i < len && raw[i] === '"') i += 1;
      continue;
    }

    current += ch;
    hasToken = true;
    i += 1;
  }

  flush();
  return tokens;
}

function tokenizeCmdCurl(raw: string): string[] {
  // Collapse cmd line continuations: ^ + optional horizontal spaces + newline
  const normalized = raw.replace(/\^[ \t]*\r?\n/g, " ");
  const tokens: string[] = [];
  let current = "";
  let hasToken = false;
  let i = 0;
  const len = normalized.length;

  const flush = () => {
    if (hasToken) {
      tokens.push(current);
      current = "";
      hasToken = false;
    }
  };

  while (i < len) {
    const ch = normalized[i];

    if (/\s/.test(ch)) {
      flush();
      i += 1;
      continue;
    }

    // Chrome/Edge modern Copy as cURL (cmd): ^"...^"
    if (ch === "^" && normalized[i + 1] === '"') {
      hasToken = true;
      i += 2;
      while (i < len) {
        // Escaped literal quote inside ^"...^": ^\^" or \^" or \"
        if (normalized.startsWith("^\\^\"", i)) {
          current += '"';
          i += 4;
          continue;
        }
        if (normalized.startsWith("\\^\"", i)) {
          current += '"';
          i += 3;
          continue;
        }
        if (normalized.startsWith('\\"', i)) {
          current += '"';
          i += 2;
          continue;
        }
        // Closing ^"
        if (normalized[i] === "^" && normalized[i + 1] === '"') {
          i += 2;
          break;
        }
        // Caret-escaped literal char (^^, ^&, ^%, ^|, ^<, ^>, ^!, etc.)
        if (normalized[i] === "^" && i + 1 < len) {
          current += normalized[i + 1];
          i += 2;
          continue;
        }
        current += normalized[i];
        i += 1;
      }
      continue;
    }

    // Standard Windows cmd double-quoted string: "..."
    if (ch === '"') {
      hasToken = true;
      i += 1;
      while (i < len) {
        if (normalized.startsWith('\\"', i)) {
          current += '"';
          i += 2;
          continue;
        }
        if (normalized.startsWith('""', i)) {
          current += '"';
          i += 2;
          continue;
        }
        if (normalized[i] === '"') {
          i += 1;
          break;
        }
        current += normalized[i];
        i += 1;
      }
      continue;
    }

    // Caret-escaped single char outside quotes (ignore stray caret before whitespace)
    if (ch === "^" && i + 1 < len) {
      if (/\s/.test(normalized[i + 1])) {
        flush();
        i += 2;
        continue;
      }
      current += normalized[i + 1];
      hasToken = true;
      i += 2;
      continue;
    }

    current += ch;
    hasToken = true;
    i += 1;
  }

  flush();
  return tokens;
}

function appendCookie(existing: string | undefined, incoming: string): string {
  const cleaned = incoming.trim();
  if (!cleaned) return existing ?? "";
  if (!existing) return cleaned;
  return `${existing}; ${cleaned}`;
}

function normalizeRefererValue(raw: string): string | undefined {
  const trimmed = raw.trim().replace(/;auto$/i, "").trim();
  if (!trimmed || CONTROL_CHAR_RE.test(trimmed)) return undefined;
  return trimmed;
}

function applyHeaderEntry(
  rawHeader: string,
  state: {
    referer?: string;
    cookie?: string;
    authorization?: string;
    userAgent?: string;
    extraHeaders: Record<string, string>;
    extraHeaderLowerKeys: Map<string, string>;
  }
) {
  const colonIdx = rawHeader.indexOf(":");
  if (colonIdx <= 0) return;
  const name = rawHeader.slice(0, colonIdx).trim();
  const value = rawHeader.slice(colonIdx + 1).trim();
  if (!name || !value) return;
  if (!VALID_HEADER_NAME_RE.test(name) || CONTROL_CHAR_RE.test(value)) return;
  if (isForbiddenCurlHeader(name)) return;

  const lower = name.toLowerCase();
  if (lower === "referer") {
    state.referer = value;
  } else if (lower === "cookie") {
    state.cookie = appendCookie(state.cookie, value);
  } else if (lower === "authorization") {
    state.authorization = value;
  } else if (lower === "user-agent") {
    state.userAgent = value;
  } else {
    const prevKey = state.extraHeaderLowerKeys.get(lower);
    if (prevKey && prevKey !== name) {
      delete state.extraHeaders[prevKey];
    }
    state.extraHeaderLowerKeys.set(lower, name);
    state.extraHeaders[name] = value;
  }
}

/**
 * 解析 Chrome / Edge DevTools 复制的 cURL (bash / cmd) 命令，提取下载链接与安全请求头。
 * 非 cURL 文本或缺少合法 HTTP(S) 链接时返回 null。
 */
export function parseCurlCommand(raw: string): ParsedCurlCommand | null {
  if (!raw || typeof raw !== "string") return null;
  if (!CURL_PREFIX_RE.test(raw)) return null;

  const tokens = isCmdStyleCurl(raw) ? tokenizeCmdCurl(raw) : tokenizeBashCurl(raw);
  if (tokens.length < 2) return null;
  if (!/^curl(?:\.exe)?$/i.test(tokens[0])) return null;

  let explicitUrl: string | undefined;
  let positionalUrl: string | undefined;
  let endOfOptions = false;

  const state: {
    referer?: string;
    cookie?: string;
    authorization?: string;
    userAgent?: string;
    extraHeaders: Record<string, string>;
    extraHeaderLowerKeys: Map<string, string>;
  } = {
    extraHeaders: {},
    extraHeaderLowerKeys: new Map(),
  };

  for (let i = 1; i < tokens.length; i += 1) {
    const tok = tokens[i];
    if (!tok) continue;

    if (!endOfOptions && tok === "--") {
      endOfOptions = true;
      continue;
    }

    if (!endOfOptions) {
      // --compressed and standalone boolean flags
      if (tok === "--compressed") continue;

      // --url
      if (tok === "--url") {
        const next = tokens[++i];
        if (next && isValidHttpUrl(next.trim())) explicitUrl = next.trim();
        continue;
      }
      if (tok.startsWith("--url=")) {
        const val = tok.slice("--url=".length).trim();
        if (isValidHttpUrl(val)) explicitUrl = val;
        continue;
      }

      // -H / --header
      if (tok === "-H" || tok === "--header") {
        const next = tokens[++i];
        if (next) applyHeaderEntry(next, state);
        continue;
      }
      if (tok.startsWith("--header=")) {
        applyHeaderEntry(tok.slice("--header=".length), state);
        continue;
      }
      if (tok.startsWith("-H") && tok.length > 2) {
        applyHeaderEntry(tok.slice(2), state);
        continue;
      }

      // -b / --cookie
      if (tok === "-b" || tok === "--cookie") {
        const next = tokens[++i];
        if (next && !CONTROL_CHAR_RE.test(next)) {
          const val = next.trim();
          if (val) state.cookie = appendCookie(state.cookie, val);
        }
        continue;
      }
      if (tok.startsWith("--cookie=")) {
        const val = tok.slice("--cookie=".length).trim();
        if (val && !CONTROL_CHAR_RE.test(val)) {
          state.cookie = appendCookie(state.cookie, val);
        }
        continue;
      }
      if (tok.startsWith("-b") && tok.length > 2) {
        const val = tok.slice(2).trim();
        if (val && !CONTROL_CHAR_RE.test(val)) {
          state.cookie = appendCookie(state.cookie, val);
        }
        continue;
      }

      // -A / --user-agent
      if (tok === "-A" || tok === "--user-agent") {
        const next = tokens[++i];
        if (next && !CONTROL_CHAR_RE.test(next)) {
          const val = next.trim();
          if (val) state.userAgent = val;
        }
        continue;
      }
      if (tok.startsWith("--user-agent=")) {
        const val = tok.slice("--user-agent=".length).trim();
        if (val && !CONTROL_CHAR_RE.test(val)) state.userAgent = val;
        continue;
      }
      if (tok.startsWith("-A") && tok.length > 2) {
        const val = tok.slice(2).trim();
        if (val && !CONTROL_CHAR_RE.test(val)) state.userAgent = val;
        continue;
      }

      // -e / --referer
      if (tok === "-e" || tok === "--referer") {
        const next = tokens[++i];
        if (next) {
          const ref = normalizeRefererValue(next);
          if (ref) state.referer = ref;
        }
        continue;
      }
      if (tok.startsWith("--referer=")) {
        const ref = normalizeRefererValue(tok.slice("--referer=".length));
        if (ref) state.referer = ref;
        continue;
      }
      if (tok.startsWith("-e") && tok.length > 2) {
        const ref = normalizeRefererValue(tok.slice(2));
        if (ref) state.referer = ref;
        continue;
      }

      // Skip known flags that take a separate value argument
      if (SKIP_VALUE_FLAGS.has(tok)) {
        i += 1;
        continue;
      }

      // Skip any other option flag (including --flag=value)
      if (tok.startsWith("-")) {
        continue;
      }
    }

    const candidate = tok.trim();
    if (!positionalUrl && isValidHttpUrl(candidate)) {
      positionalUrl = candidate;
    }
  }

  const url = explicitUrl ?? positionalUrl;
  if (!url) return null;

  const headerCount =
    (state.referer ? 1 : 0) +
    (state.cookie ? 1 : 0) +
    (state.authorization ? 1 : 0) +
    (state.userAgent ? 1 : 0) +
    Object.keys(state.extraHeaders).length;

  return {
    url,
    ...(state.referer ? { referer: state.referer } : {}),
    ...(state.cookie ? { cookie: state.cookie } : {}),
    ...(state.authorization ? { authorization: state.authorization } : {}),
    ...(state.userAgent ? { userAgent: state.userAgent } : {}),
    extraHeaders: state.extraHeaders,
    headerCount,
  };
}

/**
 * 从混杂着论坛说明、分享文案和标点噪声的文本中提取并去重所有可下载链接（http/https/magnet/tg）。
 */
export function extractDownloadLinksFromMixedText(raw: string): string[] {
  if (!raw || typeof raw !== "string") return [];
  const matches = raw.match(MIXED_LINK_RE);
  if (!matches || matches.length === 0) return [];

  const seen = new Set<string>();
  const results: string[] = [];

  for (const matched of matches) {
    const cleaned = stripShareUrlTrailingNoise(matched);
    if (!cleaned) continue;

    if (/^https?:\/\//i.test(cleaned)) {
      if (!isValidHttpUrl(cleaned)) continue;
    } else if (/^magnet:\?/i.test(cleaned)) {
      if (cleaned.length <= "magnet:?".length) continue;
    } else if (/^tg:\/\//i.test(cleaned)) {
      if (cleaned.length <= "tg://".length) continue;
    } else {
      continue;
    }

    if (seen.has(cleaned)) continue;
    seen.add(cleaned);
    results.push(cleaned);
  }

  return results;
}

/**
 * 判断包含多个链接的输入文本是否混有非链接说明文案或标点噪声（用于决定是否展示“提取纯净链接”按钮）。
 */
export function hasMixedTextNoise(raw: string, extractedLinks?: string[]): boolean {
  const links = extractedLinks ?? extractDownloadLinksFromMixedText(raw);
  if (links.length < 2) return false;
  const remainder = raw.replace(MIXED_LINK_RE, " ").trim();
  if (remainder.length > 0) return true;
  const rawLines = raw
    .split(/\r?\n/)
    .map((line) => line.trim())
    .filter(Boolean);
  const linkSet = new Set(links);
  return rawLines.some((line) => !linkSet.has(line));
}
