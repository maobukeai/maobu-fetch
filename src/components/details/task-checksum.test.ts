import {
  buildSafeCurlCommand,
  canCopyAsCurl,
  compareChecksums,
  extractHashFromInput,
} from "./task-checksum-model";

const assert = {
  equal<T>(actual: T, expected: T, message?: string) {
    if (actual !== expected) {
      throw new Error(
        `${message ? `${message}: ` : ""}expected ${String(expected)}, got ${String(actual)}`
      );
    }
  },
  deepEqual(actual: unknown, expected: unknown, message?: string) {
    if (JSON.stringify(actual) !== JSON.stringify(expected)) {
      throw new Error(
        `${message ? `${message}: ` : ""}expected ${JSON.stringify(expected)}, got ${JSON.stringify(actual)}`
      );
    }
  },
};

const SAMPLE_SHA256 =
  "e3b0c44298fc1c149afbf4c8996fb92427ae41e4649b934ca495991b7852b855";
const OTHER_SHA256 =
  "ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad";
const SAMPLE_SHA1 = "da39a3ee5e6b4b0d3255bfef95601890afd80709";
const SAMPLE_MD5 = "d41d8cd98f00b204e9800998ecf8427e";

function runTests() {
  // 1. extractHashFromInput: raw MD5, SHA-1, SHA-256 (case-insensitive + trimmed)
  assert.deepEqual(
    extractHashFromInput(`  ${SAMPLE_MD5.toUpperCase()}  `),
    { algorithm: "MD5", digest: SAMPLE_MD5 },
    "raw uppercase MD5"
  );
  assert.deepEqual(
    extractHashFromInput(SAMPLE_SHA1.toUpperCase()),
    { algorithm: "SHA-1", digest: SAMPLE_SHA1 },
    "raw uppercase SHA-1"
  );
  assert.deepEqual(
    extractHashFromInput(` ${SAMPLE_SHA256.toUpperCase()} `),
    { algorithm: "SHA-256", digest: SAMPLE_SHA256 },
    "raw uppercase SHA-256"
  );

  // 2. extractHashFromInput: prefixed forms
  assert.deepEqual(
    extractHashFromInput(`sha256:${SAMPLE_SHA256}`),
    { algorithm: "SHA-256", digest: SAMPLE_SHA256 },
    "sha256: prefix"
  );
  assert.deepEqual(
    extractHashFromInput(`SHA-256 = ${SAMPLE_SHA256.toUpperCase()}`),
    { algorithm: "SHA-256", digest: SAMPLE_SHA256 },
    "SHA-256 = prefix"
  );
  assert.deepEqual(
    extractHashFromInput(`sha1:${SAMPLE_SHA1}`),
    { algorithm: "SHA-1", digest: SAMPLE_SHA1 },
    "sha1: prefix"
  );
  assert.deepEqual(
    extractHashFromInput(`md5:${SAMPLE_MD5}`),
    { algorithm: "MD5", digest: SAMPLE_MD5 },
    "md5: prefix"
  );

  // 3. extractHashFromInput: GNU SHA256SUMS / MD5SUMS lines & BSD checksum lines
  assert.deepEqual(
    extractHashFromInput(`${SAMPLE_SHA256}  *ubuntu-24.04-desktop-amd64.iso`),
    { algorithm: "SHA-256", digest: SAMPLE_SHA256 },
    "GNU SHA256SUMS binary marker line"
  );
  assert.deepEqual(
    extractHashFromInput(`${SAMPLE_SHA256.toUpperCase()} release/archive.tar.gz`),
    { algorithm: "SHA-256", digest: SAMPLE_SHA256 },
    "GNU SHA256SUMS text marker line"
  );
  assert.deepEqual(
    extractHashFromInput(`${SAMPLE_MD5}  *payload.bin`),
    { algorithm: "MD5", digest: SAMPLE_MD5 },
    "GNU MD5SUMS line"
  );
  assert.deepEqual(
    extractHashFromInput(`SHA256 (installer.exe) = ${SAMPLE_SHA256}`),
    { algorithm: "SHA-256", digest: SAMPLE_SHA256 },
    "BSD SHA256 checksum line"
  );

  // 4. extractHashFromInput: invalid inputs rejected
  assert.equal(extractHashFromInput(""), null, "empty string");
  assert.equal(extractHashFromInput("   "), null, "whitespace only");
  assert.equal(extractHashFromInput("not-a-hash"), null, "non-hex string");
  assert.equal(extractHashFromInput(SAMPLE_SHA256.slice(0, 63)), null, "63-char hex");
  assert.equal(extractHashFromInput(`${SAMPLE_SHA256}a`), null, "65-char hex");
  assert.equal(extractHashFromInput(`sha256:${SAMPLE_MD5}`), null, "prefix length mismatch (sha256 + md5)");
  assert.equal(extractHashFromInput(`md5:${SAMPLE_SHA256}`), null, "prefix length mismatch (md5 + sha256)");
  assert.equal(extractHashFromInput(`${SAMPLE_SHA256}\n${OTHER_SHA256}`), null, "multiline paste rejected");
  assert.equal(extractHashFromInput(`https://example.com/${SAMPLE_SHA256}`), null, "URL containing hex rejected");

  // 5. compareChecksums: all 5 states
  assert.deepEqual(compareChecksums(SAMPLE_SHA256, ""), { state: "idle" }, "empty input -> idle");
  assert.deepEqual(compareChecksums(SAMPLE_SHA256, "   "), { state: "idle" }, "blank input -> idle");
  assert.deepEqual(compareChecksums(SAMPLE_SHA256, "zzzz1234"), { state: "invalid" }, "garbage -> invalid");
  assert.deepEqual(
    compareChecksums(SAMPLE_SHA256, SAMPLE_MD5),
    { state: "algo-mismatch", expectedDigest: SAMPLE_MD5, algorithm: "MD5" },
    "MD5 -> algo-mismatch"
  );
  assert.deepEqual(
    compareChecksums(SAMPLE_SHA256, `sha1:${SAMPLE_SHA1}`),
    { state: "algo-mismatch", expectedDigest: SAMPLE_SHA1, algorithm: "SHA-1" },
    "SHA-1 -> algo-mismatch"
  );
  assert.deepEqual(
    compareChecksums(null, `sha256:${SAMPLE_SHA256}`),
    { state: "idle", expectedDigest: SAMPLE_SHA256, algorithm: "SHA-256" },
    "null actual -> idle with parsed digest"
  );
  assert.deepEqual(
    compareChecksums(undefined, SAMPLE_SHA256),
    { state: "idle", expectedDigest: SAMPLE_SHA256, algorithm: "SHA-256" },
    "undefined actual -> idle with parsed digest"
  );
  assert.deepEqual(
    compareChecksums(
      SAMPLE_SHA256.toUpperCase(),
      `${SAMPLE_SHA256}  *maobu-setup.exe`
    ),
    { state: "matched", expectedDigest: SAMPLE_SHA256, algorithm: "SHA-256" },
    "case-insensitive GNU line -> matched"
  );
  assert.deepEqual(
    compareChecksums(SAMPLE_SHA256, OTHER_SHA256),
    { state: "mismatch", expectedDigest: OTHER_SHA256, algorithm: "SHA-256" },
    "different SHA-256 -> mismatch"
  );

  // 6. buildSafeCurlCommand: strips Cookie / Authorization / Proxy-Authorization
  const safeCmd = buildSafeCurlCommand("https://cdn.example.com/file.iso?a=1&b=2", {
    Referer: "https://example.com/download",
    "User-Agent": "MaobuFetch/1.0",
    Cookie: "session=secret-cookie",
    Authorization: "Bearer super-secret-token",
    "PROXY-AUTHORIZATION": "Basic c2VjcmV0",
    " authorization ": "Token leak-attempt",
  });
  assert.equal(
    safeCmd,
    "curl -L 'https://cdn.example.com/file.iso?a=1&b=2' -H 'Referer: https://example.com/download' -H 'User-Agent: MaobuFetch/1.0'",
    "single-line curl -L with non-credential headers only"
  );
  assert.equal(safeCmd.includes("\n"), false, "no newline in command");
  assert.equal(safeCmd.toLowerCase().includes("cookie"), false, "no Cookie header");
  assert.equal(safeCmd.toLowerCase().includes("authorization"), false, "no Authorization header");
  assert.equal(safeCmd.includes("secret"), false, "no secret value leaked");

  // 7. buildSafeCurlCommand: single-quote escaping & CR/LF stripping
  const escapedCmd = buildSafeCurlCommand(
    "https://example.com/it's-a-file.zip\r\n;rm -rf /",
    { Referer: "https://example.com/user's-page\nInjected: 1" }
  );
  assert.equal(
    escapedCmd,
    "curl -L 'https://example.com/it'\\''s-a-file.zip;rm -rf /' -H 'Referer: https://example.com/user'\\''s-pageInjected: 1'",
    "single quotes escaped & CR/LF stripped"
  );
  assert.equal(escapedCmd.includes("\n"), false, "no LF");
  assert.equal(escapedCmd.includes("\r"), false, "no CR");

  // 8. buildSafeCurlCommand: empty URL & empty/credential-only headers
  assert.equal(buildSafeCurlCommand("   "), "", "blank URL returns empty string");
  assert.equal(
    buildSafeCurlCommand("https://example.com/a.bin", null),
    "curl -L 'https://example.com/a.bin'",
    "null headers"
  );
  assert.equal(
    buildSafeCurlCommand("https://example.com/a.bin", { Cookie: "only=secret" }),
    "curl -L 'https://example.com/a.bin'",
    "credential-only headers stripped cleanly"
  );

  // 9. canCopyAsCurl
  assert.equal(canCopyAsCurl({ task_kind: "http", url: "https://example.com/a.zip" }), true, "https http task");
  assert.equal(canCopyAsCurl({ task_kind: undefined, url: "http://example.com/video.mp4" }), true, "http media task");
  assert.equal(canCopyAsCurl({ task_kind: "bt", url: "magnet:?xt=urn:btih:1234" }), false, "bt task excluded");
  assert.equal(canCopyAsCurl({ task_kind: "http", url: "magnet:?xt=urn:btih:1234" }), false, "magnet URL excluded");

  console.log("task-checksum.test.ts: all assertions passed");
}

runTests();
