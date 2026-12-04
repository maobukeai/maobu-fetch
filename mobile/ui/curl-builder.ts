const STRIPPED_CURL_HEADERS = new Set([
  "cookie",
  "authorization",
  "proxy-authorization",
  "host",
  "content-length",
  "range",
  "connection",
  "accept-encoding",
  "transfer-encoding",
  "set-cookie",
  "proxy-connection",
  "keep-alive",
  "upgrade",
  "te",
]);

const HEADER_TOKEN_RE = /^[!#$%&'*+\-.^_`|~0-9A-Za-z]+$/;

function stripControlChars(value: string): string {
  return value.replace(/[\r\n\0]+/g, "");
}

function sanitizeHeaderValue(value: string): string {
  return value.replace(/[\r\n\0]+/g, " ").replace(/\s+/g, " ").trim();
}

export function quotePosixSingle(value: string): string {
  return `'${value.replace(/'/g, `'\\''`)}'`;
}

export function isStrippedMobileCurlHeader(name: string): boolean {
  const normalized = stripControlChars(name).trim().toLowerCase();
  return !normalized || STRIPPED_CURL_HEADERS.has(normalized);
}

/**
 * Builds a credential-free, POSIX single-quoted `curl -L` command for an HTTP(S) URL.
 * Strips URL userinfo, credential/hop-by-hop headers, and CR/LF/NUL control characters.
 */
export function buildMobileSafeCurl(
  url: string,
  headers?: Record<string, string> | null,
): string | null {
  if (typeof url !== "string") return null;
  const cleanedUrl = stripControlChars(url).trim();
  if (!/^https?:\/\//i.test(cleanedUrl)) return null;

  let parsed: URL;
  try {
    parsed = new URL(cleanedUrl);
  } catch {
    return null;
  }
  if ((parsed.protocol !== "http:" && parsed.protocol !== "https:") || !parsed.hostname) {
    return null;
  }

  let safeUrl = cleanedUrl;
  if (parsed.username || parsed.password) {
    parsed.username = "";
    parsed.password = "";
    safeUrl = parsed.toString();
  }

  const parts: string[] = ["curl", "-L", quotePosixSingle(safeUrl)];

  if (headers && typeof headers === "object") {
    const deduped = new Map<string, [string, string]>();
    for (const [rawName, rawValue] of Object.entries(headers)) {
      if (typeof rawName !== "string" || typeof rawValue !== "string") continue;
      if (/[\r\n\0]/.test(rawName)) continue;
      const name = rawName.trim();
      if (!name || !HEADER_TOKEN_RE.test(name)) continue;
      const lower = name.toLowerCase();
      if (STRIPPED_CURL_HEADERS.has(lower)) continue;
      const value = sanitizeHeaderValue(rawValue);
      if (!value) continue;
      deduped.set(lower, [name, value]);
    }
    for (const [name, value] of deduped.values()) {
      parts.push("-H", quotePosixSingle(`${name}: ${value}`));
    }
  }

  return parts.join(" ");
}

export const RECENT_LAN_SESSION_KEY = "maobu_lan_recent_session_v1";
export const RECENT_LAN_SESSION_TTL_MS = 5 * 60 * 1000;

export interface RecentLanSession {
  addr: string;
  key: string;
  savedAt: number;
  expiresAt: number;
}

export type SessionStorageLike = Pick<Storage, "getItem" | "setItem" | "removeItem">;
export type LanDropTargetValidator = (addr: string, key: string) => string | null;

function resolveSessionStorage(storage?: SessionStorageLike | null): SessionStorageLike | null {
  if (storage !== undefined) return storage;
  try {
    if (typeof window !== "undefined" && window.sessionStorage) {
      return window.sessionStorage;
    }
    if (typeof globalThis !== "undefined" && "sessionStorage" in globalThis && globalThis.sessionStorage) {
      return globalThis.sessionStorage;
    }
  } catch {
    return null;
  }
  return null;
}

export function clearRecentLanSessionRecord(storage?: SessionStorageLike | null): void {
  const store = resolveSessionStorage(storage);
  if (!store) return;
  try {
    store.removeItem(RECENT_LAN_SESSION_KEY);
  } catch {
    // Ignore storage quota or privacy-mode failures.
  }
}

export function saveRecentLanSessionRecord(
  target: { addr: string; key: string },
  validate: LanDropTargetValidator,
  nowMs = Date.now(),
  storage?: SessionStorageLike | null,
): RecentLanSession | null {
  if (!Number.isFinite(nowMs)) return null;
  const addr = typeof target?.addr === "string" ? target.addr.trim() : "";
  const key = typeof target?.key === "string" ? target.key.trim() : "";
  if (validate(addr, key) !== null) return null;

  const record: RecentLanSession = {
    addr,
    key,
    savedAt: nowMs,
    expiresAt: nowMs + RECENT_LAN_SESSION_TTL_MS,
  };
  const store = resolveSessionStorage(storage);
  if (store) {
    try {
      store.setItem(RECENT_LAN_SESSION_KEY, JSON.stringify(record));
    } catch {
      return null;
    }
  }
  return record;
}

export function loadRecentLanSessionRecord(
  validate: LanDropTargetValidator,
  nowMs = Date.now(),
  storage?: SessionStorageLike | null,
): RecentLanSession | null {
  if (!Number.isFinite(nowMs)) return null;
  const store = resolveSessionStorage(storage);
  if (!store) return null;

  let raw: string | null = null;
  try {
    raw = store.getItem(RECENT_LAN_SESSION_KEY);
  } catch {
    return null;
  }
  if (!raw) return null;

  let parsed: Partial<RecentLanSession>;
  try {
    parsed = JSON.parse(raw) as Partial<RecentLanSession>;
  } catch {
    clearRecentLanSessionRecord(store);
    return null;
  }

  const addr = typeof parsed?.addr === "string" ? parsed.addr.trim() : "";
  const key = typeof parsed?.key === "string" ? parsed.key.trim() : "";
  const savedAt = typeof parsed?.savedAt === "number" ? parsed.savedAt : NaN;
  const expiresAt = typeof parsed?.expiresAt === "number" ? parsed.expiresAt : NaN;

  const ttlSpan = expiresAt - savedAt;
  const expired = !Number.isFinite(savedAt)
    || !Number.isFinite(expiresAt)
    || ttlSpan <= 0
    || ttlSpan > RECENT_LAN_SESSION_TTL_MS
    || nowMs >= expiresAt
    || nowMs - savedAt >= RECENT_LAN_SESSION_TTL_MS;

  if (expired || validate(addr, key) !== null) {
    clearRecentLanSessionRecord(store);
    return null;
  }

  return { addr, key, savedAt, expiresAt };
}

export function recentLanSessionRemainingMinutes(
  session: Pick<RecentLanSession, "expiresAt">,
  nowMs = Date.now(),
): number {
  const remainingMs = Math.max(0, session.expiresAt - nowMs);
  return Math.max(1, Math.min(5, Math.ceil(remainingMs / 60_000)));
}
