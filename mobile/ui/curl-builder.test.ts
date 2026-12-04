import {
  buildMobileSafeCurl,
  clearRecentLanSessionRecord,
  isStrippedMobileCurlHeader,
  loadRecentLanSessionRecord,
  RECENT_LAN_SESSION_KEY,
  RECENT_LAN_SESSION_TTL_MS,
  recentLanSessionRemainingMinutes,
  saveRecentLanSessionRecord,
  type SessionStorageLike,
} from "./curl-builder";
import { parseMobileCurlCommand } from "./curl-parser";

function equal(actual: unknown, expected: unknown, detail: string): void {
  const a = JSON.stringify(actual);
  const b = JSON.stringify(expected);
  if (a !== b) {
    throw new Error(`${detail}: expected ${b}, received ${a}`);
  }
}

function ok(condition: boolean, detail: string): asserts condition {
  if (!condition) {
    throw new Error(`Assertion failed: ${detail}`);
  }
}

function createMemorySessionStorage(): SessionStorageLike & { dump: () => Map<string, string> } {
  const map = new Map<string, string>();
  return {
    getItem: (key: string) => (map.has(key) ? map.get(key)! : null),
    setItem: (key: string, value: string) => { map.set(key, String(value)); },
    removeItem: (key: string) => { map.delete(key); },
    dump: () => map,
  };
}

function validateLanTargetForTest(addr: string, key: string): string | null {
  const trimmedAddr = addr.trim();
  const colon = trimmedAddr.lastIndexOf(":");
  if (colon <= 0) return "address required";
  const host = trimmedAddr.slice(0, colon);
  const port = Number(trimmedAddr.slice(colon + 1));
  const parts = host.split(".");
  if (parts.length !== 4) return "private ip required";
  const nums = parts.map(p => (/^\d{1,3}$/.test(p) ? Number(p) : -1));
  if (nums.some(n => n < 0 || n > 255)) return "private ip required";
  const [a, b] = nums;
  const isPrivate = a === 10 || (a === 172 && b >= 16 && b <= 31) || (a === 192 && b === 168);
  if (!isPrivate) return "private ip required";
  if (!Number.isInteger(port) || port < 1024 || port > 65535 || port === 17433) return "invalid port";
  if (!/^[A-Za-z0-9_-]{43}$/.test(key.trim())) return "invalid key";
  return null;
}

// 1. Clean POSIX single-quoted curl -L command for http(s) URLs
equal(
  buildMobileSafeCurl("https://cdn.example.org/releases/app-v1.apk?sig=ok&v=2"),
  "curl -L 'https://cdn.example.org/releases/app-v1.apk?sig=ok&v=2'",
  "https URL builds curl -L command",
);
equal(
  buildMobileSafeCurl("  http://mirror.example.org/file.iso  "),
  "curl -L 'http://mirror.example.org/file.iso'",
  "http URL trims whitespace",
);

// 2. Rejects non-http(s) URLs and malformed inputs
equal(buildMobileSafeCurl(""), null, "empty string rejected");
equal(buildMobileSafeCurl("   "), null, "whitespace rejected");
equal(buildMobileSafeCurl("magnet:?xt=urn:btih:0123456789abcdef0123456789abcdef01234567"), null, "magnet rejected");
equal(buildMobileSafeCurl("ftp://files.example.org/pub/a.tar.gz"), null, "ftp rejected");
equal(buildMobileSafeCurl("tg://resolve?domain=maobu"), null, "tg rejected");
equal(buildMobileSafeCurl("javascript:alert(1)"), null, "javascript rejected");
equal(buildMobileSafeCurl("file:///etc/passwd"), null, "file rejected");
equal(buildMobileSafeCurl("https://"), null, "hostless https rejected");

// 3. Strips credential and hop-by-hop headers while keeping safe headers
{
  const cmd = buildMobileSafeCurl("https://cdn.example.org/video.mp4", {
    Referer: "https://example.org/watch/1",
    "User-Agent": "MaobuFetch/2.0",
    Cookie: "sid=super-secret-cookie",
    Authorization: "Bearer super-secret-token",
    "Proxy-Authorization": "Basic dXNlcjpwYXNz",
    Host: "evil.example.net",
    "Content-Length": "99999",
    Range: "bytes=0-1023",
    Connection: "keep-alive",
    "Accept-Encoding": "gzip, br",
    Origin: "https://example.org",
  });

  equal(
    cmd,
    "curl -L 'https://cdn.example.org/video.mp4' -H 'Referer: https://example.org/watch/1' -H 'User-Agent: MaobuFetch/2.0' -H 'Origin: https://example.org'",
    "credential and hop-by-hop headers stripped",
  );
  equal(isStrippedMobileCurlHeader("COOKIE"), true, "COOKIE stripped");
  equal(isStrippedMobileCurlHeader("authorization"), true, "authorization stripped");
  equal(isStrippedMobileCurlHeader("Proxy-Authorization"), true, "Proxy-Authorization stripped");
  equal(isStrippedMobileCurlHeader("Host"), true, "Host stripped");
  equal(isStrippedMobileCurlHeader("Content-Length"), true, "Content-Length stripped");
  equal(isStrippedMobileCurlHeader("Range"), true, "Range stripped");
  equal(isStrippedMobileCurlHeader("Connection"), true, "Connection stripped");
  equal(isStrippedMobileCurlHeader("Accept-Encoding"), true, "Accept-Encoding stripped");
  equal(isStrippedMobileCurlHeader("Referer"), false, "Referer allowed");

  // Round-trip verification with mobile cURL parser
  ok(cmd !== null, "command built for round-trip");
  const parsed = parseMobileCurlCommand(cmd);
  equal(parsed?.url, "https://cdn.example.org/video.mp4", "round-trip URL matches");
  equal(parsed?.referer, "https://example.org/watch/1", "round-trip Referer matches");
  equal(parsed?.userAgent, "MaobuFetch/2.0", "round-trip User-Agent matches");
  equal(parsed?.cookie, "", "round-trip Cookie stays empty");
  equal(parsed?.authorization, "", "round-trip Authorization stays empty");
}

// 4. Strips embedded URL userinfo credentials
equal(
  buildMobileSafeCurl("https://alice:s3cr3t@cdn.example.org/private.zip"),
  "curl -L 'https://cdn.example.org/private.zip'",
  "embedded URL userinfo stripped",
);

// 5. Quotes single quotes safely and strips/rejects CR/LF/NUL control characters
{
  const cmd = buildMobileSafeCurl("https://cdn.example.org/it's\r\n-clean.zip", {
    Referer: "https://example.org/user's\r\nCookie: leaked=1",
    "X-Test\r\nEvil": "ignored-because-invalid-name",
    "X-Safe": "val\0with\r\nbreaks",
  });

  ok(cmd !== null, "sanitized command built");
  equal(/[\r\n\0]/.test(cmd), false, "no CR/LF/NUL control chars in output");
  equal(
    cmd,
    "curl -L 'https://cdn.example.org/it'\\''s-clean.zip' -H 'Referer: https://example.org/user'\\''s Cookie: leaked=1' -H 'X-Safe: val with breaks'",
    "single quotes escaped and control chars stripped",
  );
}

// 6. LAN Drop 5-minute ephemeral sessionStorage helpers
{
  const validKey = "ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijk012345";
  const validTarget = { addr: "192.168.1.10:54321", key: validKey };
  const storage = createMemorySessionStorage();
  const t0 = 1_700_000_000_000;

  const saved = saveRecentLanSessionRecord(validTarget, validateLanTargetForTest, t0, storage);
  ok(saved !== null, "valid LAN session saved");
  equal(saved.addr, validTarget.addr, "saved addr matches");
  equal(saved.expiresAt, t0 + RECENT_LAN_SESSION_TTL_MS, "expiresAt equals 5 minutes after savedAt");
  equal(storage.dump().has(RECENT_LAN_SESSION_KEY), true, "stored under maobu_lan_recent_session_v1");

  const loadedImmediate = loadRecentLanSessionRecord(validateLanTargetForTest, t0 + 1000, storage);
  equal(loadedImmediate, saved, "loads active session within TTL");
  ok(loadedImmediate !== null, "immediate session non-null");
  equal(recentLanSessionRemainingMinutes(loadedImmediate, t0 + 1000), 5, "remaining minutes starts at 5");

  const loadedNearEnd = loadRecentLanSessionRecord(
    validateLanTargetForTest,
    t0 + RECENT_LAN_SESSION_TTL_MS - 30_000,
    storage,
  );
  ok(loadedNearEnd !== null, "session still active before 5-min boundary");
  equal(
    recentLanSessionRemainingMinutes(loadedNearEnd, t0 + RECENT_LAN_SESSION_TTL_MS - 30_000),
    1,
    "remaining minutes rounds up to 1 before expiry",
  );

  // Auto-expires and removes from storage at exact 5-minute TTL boundary
  equal(
    loadRecentLanSessionRecord(validateLanTargetForTest, t0 + RECENT_LAN_SESSION_TTL_MS, storage),
    null,
    "auto-expires at 5-min boundary",
  );
  equal(storage.dump().has(RECENT_LAN_SESSION_KEY), false, "expired session removed from storage");

  // Rejects invalid addresses, forbidden port 17433, invalid keys
  equal(
    saveRecentLanSessionRecord({ addr: "8.8.8.8:54321", key: validKey }, validateLanTargetForTest, t0, storage),
    null,
    "public IP rejected",
  );
  equal(
    saveRecentLanSessionRecord({ addr: "192.168.1.10:17433", key: validKey }, validateLanTargetForTest, t0, storage),
    null,
    "forbidden port 17433 rejected",
  );
  equal(
    saveRecentLanSessionRecord({ addr: "192.168.1.10:54321", key: "short" }, validateLanTargetForTest, t0, storage),
    null,
    "short key rejected",
  );
  equal(storage.dump().size, 0, "rejected saves leave sessionStorage empty");

  // Tampered storage with forged 1-hour expiry must be rejected and cleared
  storage.setItem(
    RECENT_LAN_SESSION_KEY,
    JSON.stringify({ addr: validTarget.addr, key: validKey, savedAt: t0, expiresAt: t0 + 3_600_000 }),
  );
  equal(
    loadRecentLanSessionRecord(validateLanTargetForTest, t0 + 1000, storage),
    null,
    "forged TTL rejected",
  );
  equal(storage.dump().has(RECENT_LAN_SESSION_KEY), false, "tampered session purged");

  // Clear helper removes an active session cleanly
  saveRecentLanSessionRecord(validTarget, validateLanTargetForTest, t0, storage);
  clearRecentLanSessionRecord(storage);
  equal(
    loadRecentLanSessionRecord(validateLanTargetForTest, t0 + 1000, storage),
    null,
    "cleared session returns null",
  );
}

console.log("Mobile curl-builder and LAN Drop TTL session checks passed!");
