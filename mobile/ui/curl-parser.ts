export interface ParsedMobileCurl {
  url: string;
  referer: string;
  cookie: string;
  userAgent: string;
  authorization: string;
  headerCount: number;
}

export type HashAlgorithm = "MD5" | "SHA-1" | "SHA-256";

export interface TaskHashComparison {
  state: "idle" | "invalid" | "algo-mismatch" | "matched" | "mismatch";
  algorithm?: HashAlgorithm;
  digest?: string;
}

const CURL_COMMAND_RE = /^\s*curl(?:\.exe)?(?:\s|$)/i;

const BLOCKED_CURL_HEADERS = new Set([
  "host",
  "content-length",
  "accept-encoding",
  "connection",
  "range",
  "transfer-encoding",
]);

const CURL_FLAGS_WITH_VALUE = new Set([
  "-x", "--request", "-X",
  "-d", "--data", "--data-raw", "--data-binary", "--data-urlencode", "--data-ascii",
  "-f", "--form", "--form-string", "-F",
  "-o", "--output",
  "-u", "--user",
  "--proxy", "--proxy-user", "-U",
  "-m", "--max-time", "--connect-timeout", "--retry", "--retry-delay", "--retry-max-time",
  "--resolve", "--cacert", "--cert", "--key", "--capath",
  "-w", "--write-out", "-D", "--dump-header", "-c", "--cookie-jar",
  "-r", "--range", "-C", "--continue-at", "-T", "--upload-file",
  "--interface", "--limit-rate", "--max-redirs", "--proto", "--proto-redir",
  "--oauth2-bearer", "--aws-sigv4", "--unix-socket",
]);

const LOWER_FLAGS_WITH_VALUE = new Set([
  "--request", "--data", "--data-raw", "--data-binary", "--data-urlencode", "--data-ascii",
  "--form", "--form-string", "--output", "--user", "--proxy", "--proxy-user",
  "--max-time", "--connect-timeout", "--retry", "--retry-delay", "--retry-max-time",
  "--resolve", "--cacert", "--cert", "--key", "--capath",
  "--write-out", "--dump-header", "--cookie-jar", "--range", "--continue-at", "--upload-file",
  "--interface", "--limit-rate", "--max-redirs", "--proto", "--proto-redir",
  "--oauth2-bearer", "--aws-sigv4", "--unix-socket",
]);

const LINK_TOKEN_RE = /(?:https?:\/\/|magnet:\?|tg:\/\/)[^\s<>"'“”‘’《》，。；、！？：【】（）「」『』〈〉〔〕｛｝]+/gi;
const TRAILING_LINK_PUNCTUATION_RE = /[.,;:!?，。；、！？：）】》」』〉〕｝’”'"`~～…·]+$/;
const BARE_LINK_PREFIX_RE = /^(?:https?:\/\/|magnet:\?|tg:\/\/)$/i;

export function isBlockedCurlHeader(name: string): boolean {
  const lower = name.trim().toLowerCase();
  return BLOCKED_CURL_HEADERS.has(lower) || lower.startsWith("sec-fetch-") || lower.startsWith("sec-ch-");
}

function sanitizeHeaderValue(raw: string): string {
  return raw.replace(/[\r\n\0]+/g, " ").trim();
}

function isValidHttpUrl(candidate: string): boolean {
  if (!/^https?:\/\//i.test(candidate)) return false;
  try {
    const parsed = new URL(candidate);
    return (parsed.protocol === "http:" || parsed.protocol === "https:") && Boolean(parsed.hostname);
  } catch {
    return false;
  }
}

function decodeAnsiCEscape(source: string, index: number): { value: string; nextIndex: number } {
  if (index >= source.length) return { value: "\\", nextIndex: index };
  const ch = source[index];
  switch (ch) {
    case "n": return { value: "\n", nextIndex: index + 1 };
    case "r": return { value: "\r", nextIndex: index + 1 };
    case "t": return { value: "\t", nextIndex: index + 1 };
    case "\\": return { value: "\\", nextIndex: index + 1 };
    case "'": return { value: "'", nextIndex: index + 1 };
    case "\"": return { value: "\"", nextIndex: index + 1 };
    case "x": {
      const hex = source.slice(index + 1, index + 3);
      if (/^[0-9a-f]{2}$/i.test(hex)) {
        return { value: String.fromCharCode(parseInt(hex, 16)), nextIndex: index + 3 };
      }
      return { value: "x", nextIndex: index + 1 };
    }
    case "u": {
      const hex = source.slice(index + 1, index + 5);
      if (/^[0-9a-f]{4}$/i.test(hex)) {
        return { value: String.fromCharCode(parseInt(hex, 16)), nextIndex: index + 5 };
      }
      return { value: "u", nextIndex: index + 1 };
    }
    default:
      return { value: ch, nextIndex: index + 1 };
  }
}

function isCmdStyleCurl(raw: string): boolean {
  return /\^[ \t]*\r?\n/.test(raw) || /\^"/.test(raw);
}

function tokenizeCmdCurl(raw: string): string[] {
  const joined = raw.replace(/\^[ \t]*\r?\n[ \t]*/g, " ");
  const tokens: string[] = [];
  let current = "";
  let hasToken = false;
  let quoteMode: null | "plain" | "caret" = null;

  for (let i = 0; i < joined.length; i++) {
    const ch = joined[i];
    const next = joined[i + 1];

    if (quoteMode === "caret") {
      if (ch === "\\" && next === "^" && joined[i + 2] === "\"") {
        current += "\"";
        i += 2;
        continue;
      }
      if (ch === "^" && next === "\"") {
        if (joined[i + 2] === "^" && joined[i + 3] === "\"") {
          current += "\"";
          i += 3;
          continue;
        }
        quoteMode = null;
        i++;
        continue;
      }
      if (ch === "^" && next !== undefined) {
        if (next === "^" && joined[i + 2] === "!") {
          current += "!";
          i += 2;
          continue;
        }
        current += next;
        i++;
        continue;
      }
      current += ch;
      continue;
    }

    if (quoteMode === "plain") {
      if (ch === "\\" && next === "\"") {
        current += "\"";
        i++;
        continue;
      }
      if (ch === "\"") {
        quoteMode = null;
        continue;
      }
      if (ch === "^" && next !== undefined && /[&|%<>^!"]/.test(next)) {
        current += next;
        i++;
        continue;
      }
      current += ch;
      continue;
    }

    if (/\s/.test(ch)) {
      if (hasToken) {
        tokens.push(current);
        current = "";
        hasToken = false;
      }
      continue;
    }

    if (ch === "^" && next === "\"") {
      quoteMode = "caret";
      hasToken = true;
      i++;
      continue;
    }

    if (ch === "\"") {
      quoteMode = "plain";
      hasToken = true;
      continue;
    }

    if (ch === "'") {
      hasToken = true;
      i++;
      while (i < joined.length && joined[i] !== "'") {
        current += joined[i];
        i++;
      }
      continue;
    }

    if (ch === "^" && next !== undefined) {
      hasToken = true;
      current += next;
      i++;
      continue;
    }

    hasToken = true;
    current += ch;
  }

  if (hasToken) tokens.push(current);
  return tokens;
}

function tokenizePosixCurl(raw: string): string[] {
  const tokens: string[] = [];
  let current = "";
  let hasToken = false;
  let quoteMode: null | "single" | "double" | "ansi" = null;

  for (let i = 0; i < raw.length; i++) {
    const ch = raw[i];
    const next = raw[i + 1];

    if (quoteMode === "single") {
      if (ch === "'") {
        quoteMode = null;
      } else {
        current += ch;
      }
      continue;
    }

    if (quoteMode === "ansi") {
      if (ch === "'") {
        quoteMode = null;
      } else if (ch === "\\") {
        const decoded = decodeAnsiCEscape(raw, i + 1);
        current += decoded.value;
        i = decoded.nextIndex - 1;
      } else {
        current += ch;
      }
      continue;
    }

    if (quoteMode === "double") {
      if (ch === "\"") {
        quoteMode = null;
      } else if (ch === "\\") {
        if (next === "\n") {
          i++;
        } else if (next === "\r" && raw[i + 2] === "\n") {
          i += 2;
        } else if (next !== undefined && (next === "\"" || next === "\\" || next === "$" || next === "`")) {
          current += next;
          i++;
        } else {
          current += ch;
        }
      } else {
        current += ch;
      }
      continue;
    }

    // Outside quotes: handle POSIX line continuation `\` + newline
    if (ch === "\\") {
      let j = i + 1;
      while (j < raw.length && (raw[j] === " " || raw[j] === "\t")) j++;
      if (raw[j] === "\n") {
        i = j;
        continue;
      }
      if (raw[j] === "\r" && raw[j + 1] === "\n") {
        i = j + 1;
        continue;
      }
      if (next !== undefined) {
        hasToken = true;
        current += next;
        i++;
        continue;
      }
    }

    if (/\s/.test(ch)) {
      if (hasToken) {
        tokens.push(current);
        current = "";
        hasToken = false;
      }
      continue;
    }

    if (ch === "$" && next === "'") {
      quoteMode = "ansi";
      hasToken = true;
      i++;
      continue;
    }

    if (ch === "'") {
      quoteMode = "single";
      hasToken = true;
      continue;
    }

    if (ch === "\"") {
      quoteMode = "double";
      hasToken = true;
      continue;
    }

    hasToken = true;
    current += ch;
  }

  if (hasToken) tokens.push(current);
  return tokens;
}

function tokenizeCurl(raw: string): string[] {
  return isCmdStyleCurl(raw) ? tokenizeCmdCurl(raw) : tokenizePosixCurl(raw);
}

function applyHeaderEntry(
  entry: string,
  state: { referer: string; cookie: string; userAgent: string; authorization: string },
): void {
  const sep = entry.indexOf(":");
  if (sep <= 0) return;
  const name = entry.slice(0, sep).trim().toLowerCase();
  if (!name || isBlockedCurlHeader(name)) return;
  const value = sanitizeHeaderValue(entry.slice(sep + 1));
  if (!value) return;

  if (name === "referer") state.referer = value;
  else if (name === "user-agent") state.userAgent = value;
  else if (name === "authorization") state.authorization = value;
  else if (name === "cookie") {
    state.cookie = state.cookie ? `${state.cookie}; ${value}` : value;
  }
}

function normalizeRefererFlag(raw: string): string {
  const cleaned = sanitizeHeaderValue(raw).replace(/;auto$/i, "").trim();
  return cleaned;
}

/**
 * Parses Chrome / Edge / Termux `curl` commands into a direct HTTP(S) URL and safe request headers.
 * Strips Range-breaking or browser-internal headers (`host`, `content-length`, `accept-encoding`,
 * `connection`, `range`, `transfer-encoding`, `sec-fetch-*`, `sec-ch-*`).
 */
export function parseMobileCurlCommand(raw: string): ParsedMobileCurl | null {
  if (!raw || !CURL_COMMAND_RE.test(raw)) return null;
  const tokens = tokenizeCurl(raw.trim());
  if (tokens.length < 2 || !/^curl(?:\.exe)?$/i.test(tokens[0])) return null;

  let url = "";
  const headers = { referer: "", cookie: "", userAgent: "", authorization: "" };

  for (let i = 1; i < tokens.length; i++) {
    const token = tokens[i];
    if (!token) continue;

    if (token === "--") {
      for (let j = i + 1; j < tokens.length; j++) {
        if (!url && isValidHttpUrl(tokens[j])) {
          url = tokens[j];
          break;
        }
      }
      break;
    }

    if (token === "--compressed") continue;

    if (token === "--url") {
      const value = tokens[++i] || "";
      if (isValidHttpUrl(value)) url = value;
      continue;
    }
    if (token.startsWith("--url=")) {
      const value = token.slice("--url=".length);
      if (isValidHttpUrl(value)) url = value;
      continue;
    }

    if (token === "-H" || token === "--header") {
      const value = tokens[++i];
      if (value) applyHeaderEntry(value, headers);
      continue;
    }
    if (token.startsWith("--header=")) {
      applyHeaderEntry(token.slice("--header=".length), headers);
      continue;
    }
    if (token.startsWith("-H") && token.length > 2) {
      applyHeaderEntry(token.slice(2), headers);
      continue;
    }

    if (token === "-b" || token === "--cookie") {
      const value = sanitizeHeaderValue(tokens[++i] || "");
      if (value) headers.cookie = headers.cookie ? `${headers.cookie}; ${value}` : value;
      continue;
    }
    if (token.startsWith("--cookie=")) {
      const value = sanitizeHeaderValue(token.slice("--cookie=".length));
      if (value) headers.cookie = headers.cookie ? `${headers.cookie}; ${value}` : value;
      continue;
    }

    if (token === "-A" || token === "--user-agent") {
      const value = sanitizeHeaderValue(tokens[++i] || "");
      if (value) headers.userAgent = value;
      continue;
    }
    if (token.startsWith("--user-agent=")) {
      const value = sanitizeHeaderValue(token.slice("--user-agent=".length));
      if (value) headers.userAgent = value;
      continue;
    }

    if (token === "-e" || token === "--referer") {
      const value = normalizeRefererFlag(tokens[++i] || "");
      if (value) headers.referer = value;
      continue;
    }
    if (token.startsWith("--referer=")) {
      const value = normalizeRefererFlag(token.slice("--referer=".length));
      if (value) headers.referer = value;
      continue;
    }

    if (token.startsWith("-")) {
      if (token.includes("=")) continue;
      if (CURL_FLAGS_WITH_VALUE.has(token) || LOWER_FLAGS_WITH_VALUE.has(token.toLowerCase())) {
        i++;
      }
      continue;
    }

    if (!url && isValidHttpUrl(token)) {
      url = token;
    }
  }

  if (!url) return null;

  const headerCount = [
    headers.referer,
    headers.cookie,
    headers.userAgent,
    headers.authorization,
  ].filter(Boolean).length;

  return {
    url,
    referer: headers.referer,
    cookie: headers.cookie,
    userAgent: headers.userAgent,
    authorization: headers.authorization,
    headerCount,
  };
}

function countChar(text: string, target: string): number {
  let count = 0;
  for (let i = 0; i < text.length; i++) {
    if (text[i] === target) count++;
  }
  return count;
}

function trimTrailingPunctuation(raw: string): string {
  let value = raw;
  while (value.length > 0) {
    const stripped = value.replace(TRAILING_LINK_PUNCTUATION_RE, "");
    if (stripped !== value) {
      value = stripped;
      continue;
    }
    const last = value[value.length - 1];
    if (last === ")" && countChar(value, ")") > countChar(value, "(")) {
      value = value.slice(0, -1);
      continue;
    }
    if (last === "]" && countChar(value, "]") > countChar(value, "[")) {
      value = value.slice(0, -1);
      continue;
    }
    if (last === "}" && countChar(value, "}") > countChar(value, "{")) {
      value = value.slice(0, -1);
      continue;
    }
    break;
  }
  return value;
}

function isUsableExtractedLink(link: string): boolean {
  if (!link || BARE_LINK_PREFIX_RE.test(link)) return false;
  if (/^https?:\/\//i.test(link)) return isValidHttpUrl(link);
  if (/^magnet:\?/i.test(link)) return link.length > "magnet:?".length;
  if (/^tg:\/\//i.test(link)) return link.length > "tg://".length;
  return false;
}

/**
 * Extracts deduplicated `http(s)://`, `magnet:?`, and `tg://` links from messy prose/share text,
 * stripping trailing CJK and ASCII punctuation while preserving balanced brackets.
 */
export function extractCleanLinksFromMixedText(raw: string): string[] {
  if (!raw) return [];
  const matches = raw.match(LINK_TOKEN_RE) || [];
  const seen = new Set<string>();
  const result: string[] = [];
  for (const match of matches) {
    const cleaned = trimTrailingPunctuation(match);
    if (!isUsableExtractedLink(cleaned) || seen.has(cleaned)) continue;
    seen.add(cleaned);
    result.push(cleaned);
  }
  return result;
}

/**
 * Returns true when raw input contains >= 2 downloadable links mixed with prose,
 * formatting noise, trailing punctuation, or duplicate entries.
 */
export function hasMixedLinksNoise(raw: string, extracted = extractCleanLinksFromMixedText(raw)): boolean {
  if (extracted.length < 2) return false;
  const cleanJoined = extracted.join("\n");
  const normalizedLines = raw
    .split(/\r?\n/)
    .map(line => line.trim())
    .filter(Boolean)
    .join("\n");
  return normalizedLines !== cleanJoined;
}

function algorithmFromHexLength(hexLength: number): HashAlgorithm | null {
  if (hexLength === 32) return "MD5";
  if (hexLength === 40) return "SHA-1";
  if (hexLength === 64) return "SHA-256";
  return null;
}

function normalizeDeclaredAlgorithm(raw: string): HashAlgorithm | null {
  const lower = raw.toLowerCase().replace(/-/g, "");
  if (lower === "md5") return "MD5";
  if (lower === "sha1") return "SHA-1";
  if (lower === "sha256") return "SHA-256";
  return null;
}

function parseSingleHashSpec(raw: string): { algorithm: HashAlgorithm; digest: string } | null {
  const trimmed = raw.trim();
  if (!trimmed) return null;

  // Reject multi-line garbage unless only a single non-empty line is present
  const nonEmptyLines = trimmed.split(/\r?\n/).map(line => line.trim()).filter(Boolean);
  if (nonEmptyLines.length !== 1) return null;
  const line = nonEmptyLines[0];

  // 1. Raw hex (32 / 40 / 64)
  if (/^[0-9a-f]+$/i.test(line)) {
    const algorithm = algorithmFromHexLength(line.length);
    return algorithm ? { algorithm, digest: line.toLowerCase() } : null;
  }

  // 2. Prefixed format: `sha256:<hex>`, `sha-256:<hex>`, `sha1:<hex>`, `md5:<hex>`
  const prefixed = line.match(/^(md5|sha-?1|sha-?256)\s*:\s*([0-9a-f]+)$/i);
  if (prefixed) {
    const declared = normalizeDeclaredAlgorithm(prefixed[1]);
    const digest = prefixed[2].toLowerCase();
    const byLength = algorithmFromHexLength(digest.length);
    if (declared && byLength === declared) {
      return { algorithm: declared, digest };
    }
    return null;
  }

  // 3. GNU coreutils checksum line: `<hex>  filename` or `<hex> *filename`
  const gnuLine = line.match(/^([0-9a-f]{32}|[0-9a-f]{40}|[0-9a-f]{64})[ \t]+\*?([^\r\n]+)$/i);
  if (gnuLine && gnuLine[2].trim().length > 0) {
    const digest = gnuLine[1].toLowerCase();
    const algorithm = algorithmFromHexLength(digest.length);
    return algorithm ? { algorithm, digest } : null;
  }

  // 4. BSD / OpenSSL checksum line: `SHA256 (filename) = <hex>`
  const bsdLine = line.match(/^(md5|sha-?1|sha-?256)\s*\([^)]+\)\s*=\s*([0-9a-f]+)$/i);
  if (bsdLine) {
    const declared = normalizeDeclaredAlgorithm(bsdLine[1]);
    const digest = bsdLine[2].toLowerCase();
    const byLength = algorithmFromHexLength(digest.length);
    if (declared && byLength === declared) {
      return { algorithm: declared, digest };
    }
    return null;
  }

  return null;
}

/**
 * Compares a task's actual computed digest against user-pasted expected hash input.
 * Supports raw 32/40/64 hex, `md5:/sha1:/sha256:` prefixes, GNU `sha256sum` lines (`<hash>  *file`),
 * and BSD `SHA256 (file) = <hash>` lines.
 */
export function compareTaskHash(
  actualDigest: string | null | undefined,
  expectedInput: string,
): TaskHashComparison {
  if (!expectedInput || !expectedInput.trim()) {
    return { state: "idle" };
  }

  const parsedExpected = parseSingleHashSpec(expectedInput);
  if (!parsedExpected) {
    return { state: "invalid" };
  }

  if (!actualDigest || !actualDigest.trim()) {
    return {
      state: "idle",
      algorithm: parsedExpected.algorithm,
      digest: parsedExpected.digest,
    };
  }

  const parsedActual = parseSingleHashSpec(actualDigest);
  if (!parsedActual) {
    return {
      state: "idle",
      algorithm: parsedExpected.algorithm,
      digest: parsedExpected.digest,
    };
  }

  if (parsedActual.algorithm !== parsedExpected.algorithm) {
    return {
      state: "algo-mismatch",
      algorithm: parsedExpected.algorithm,
      digest: parsedExpected.digest,
    };
  }

  return {
    state: parsedActual.digest === parsedExpected.digest ? "matched" : "mismatch",
    algorithm: parsedExpected.algorithm,
    digest: parsedExpected.digest,
  };
}
