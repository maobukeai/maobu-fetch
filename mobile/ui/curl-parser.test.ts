import taskDetailEn from "./locales/task-detail.en.json";
import taskDetailZh from "./locales/task-detail.zh-CN.json";
import {
  compareTaskHash,
  extractCleanLinksFromMixedText,
  hasMixedLinksNoise,
  isBlockedCurlHeader,
  parseMobileCurlCommand,
} from "./curl-parser";

function equal(actual: unknown, expected: unknown, detail: string): void {
  const a = JSON.stringify(actual);
  const b = JSON.stringify(expected);
  if (a !== b) {
    throw new Error(`${detail}: expected ${b}, received ${a}`);
  }
}

function ok(condition: boolean, detail: string): void {
  if (!condition) {
    throw new Error(`Assertion failed: ${detail}`);
  }
}

// 1. Chrome/Edge bash cURL with continuations + Range-breaking header stripping
{
  const cmd = [
    "curl 'https://cdn.example.com/releases/app-v2.zip?token=abc&sig=123' \\",
    "  -H 'Host: cdn.example.com' \\",
    "  -H 'Accept-Encoding: gzip, deflate, br' \\",
    "  -H 'Connection: keep-alive' \\",
    "  -H 'Content-Length: 0' \\",
    "  -H 'Range: bytes=0-1024' \\",
    "  -H 'Transfer-Encoding: chunked' \\",
    "  -H 'Sec-Fetch-Dest: empty' \\",
    "  -H 'Sec-Fetch-Mode: cors' \\",
    "  -H 'sec-ch-ua: \"Chromium\";v=\"130\"' \\",
    "  -H 'sec-ch-ua-mobile: ?1' \\",
    "  -H 'Referer: https://example.com/downloads/' \\",
    "  -H 'User-Agent: Mozilla/5.0 (Linux; Android 14)' \\",
    "  -b 'sid=alpha; theme=dark' \\",
    "  -H 'Authorization: Bearer secret-token-99' \\",
    "  --compressed",
  ].join("\n");

  equal(
    parseMobileCurlCommand(cmd),
    {
      url: "https://cdn.example.com/releases/app-v2.zip?token=abc&sig=123",
      referer: "https://example.com/downloads/",
      cookie: "sid=alpha; theme=dark",
      userAgent: "Mozilla/5.0 (Linux; Android 14)",
      authorization: "Bearer secret-token-99",
      headerCount: 4,
    },
    "Chrome/Edge bash cURL parses URL and strips Range-breaking headers",
  );
}

// 2. Windows CMD caret continuations and caret-quoted arguments
{
  const cmd = [
    "curl ^\"https://files.example.org/pack.tar.gz?a=1^&b=2^\" ^",
    "  -H ^\"Referer: https://files.example.org/list^\" ^",
    "  -H ^\"User-Agent: Edge/130.0^\" ^",
    "  -H ^\"Cookie: k1=v1; k2=v2^\" ^",
    "  -H ^\"Range: bytes=0-99^\" ^",
    "  --compressed",
  ].join("\r\n");

  equal(
    parseMobileCurlCommand(cmd),
    {
      url: "https://files.example.org/pack.tar.gz?a=1&b=2",
      referer: "https://files.example.org/list",
      cookie: "k1=v1; k2=v2",
      userAgent: "Edge/130.0",
      authorization: "",
      headerCount: 3,
    },
    "Windows CMD cURL handles caret continuations and caret-quoted args",
  );
}

// 3. curl.exe, ANSI-C $'...' quotes, --url=, -A, -e, --cookie=, --header=
{
  const cmd = [
    "curl.exe --url='https://dl.example.net/video.mp4'",
    "-A $'CustomAgent/1.0 (It\\'s Mobile\\x21)'",
    "-e 'https://source.example.net/page;auto'",
    "--cookie='a=1'",
    "--header='Cookie: b=2'",
    "--header=\"Authorization: Bearer tok_xyz\"",
    "-X GET",
    "-o output.mp4",
  ].join(" ");

  equal(
    parseMobileCurlCommand(cmd),
    {
      url: "https://dl.example.net/video.mp4",
      referer: "https://source.example.net/page",
      cookie: "a=1; b=2",
      userAgent: "CustomAgent/1.0 (It's Mobile!)",
      authorization: "Bearer tok_xyz",
      headerCount: 4,
    },
    "curl.exe with ANSI-C quotes, --url=, -A, -e, and merged cookies",
  );
}

// 4. Termux short flags and ignoring non-target flag arguments
{
  const cmd = `curl -L -sS -o "https://not-target.example/fake" -x http://127.0.0.1:7890 --url "https://real.example/file.bin" -H"Referer: https://ref.example/"`;
  equal(
    parseMobileCurlCommand(cmd),
    {
      url: "https://real.example/file.bin",
      referer: "https://ref.example/",
      cookie: "",
      userAgent: "",
      authorization: "",
      headerCount: 1,
    },
    "Termux short flags ignore -o/-x values and extract --url and attached -H",
  );
}

// 5. Minimal curl and invalid inputs
{
  equal(
    parseMobileCurlCommand("curl https://example.com/archive.7z"),
    {
      url: "https://example.com/archive.7z",
      referer: "",
      cookie: "",
      userAgent: "",
      authorization: "",
      headerCount: 0,
    },
    "URL-only cURL returns headerCount 0",
  );
  equal(parseMobileCurlCommand("https://example.com/archive.7z"), null, "Plain URL is not a cURL command");
  equal(parseMobileCurlCommand("curl -H 'Referer: https://a.com/'"), null, "cURL without target URL returns null");
  equal(parseMobileCurlCommand("curl ftp://example.com/file.zip"), null, "Non-HTTP(S) cURL returns null");
  equal(parseMobileCurlCommand("   "), null, "Whitespace input returns null");
}

// 6. Blocked header detection
{
  for (const blocked of [
    "Host",
    "content-length",
    "Accept-Encoding",
    "Connection",
    "Range",
    "Transfer-Encoding",
    "Sec-Fetch-Site",
    "Sec-CH-UA-Platform",
  ]) {
    equal(isBlockedCurlHeader(blocked), true, `${blocked} should be blocked`);
  }
  for (const allowed of ["Referer", "Cookie", "User-Agent", "Authorization"]) {
    equal(isBlockedCurlHeader(allowed), false, `${allowed} should be allowed`);
  }
}

// 7. Mixed-text link extraction & noise detection
{
  const messy = [
    "朋友分享的资源合集：",
    "1. 官方安装包（推荐）：https://cdn.example.com/app_(v2).apk，很好用！",
    "2. 备用地址：http://mirror.example.com/app.apk;（重复测试：https://cdn.example.com/app_(v2).apk）",
    "3. 磁力链接：「magnet:?xt=urn:btih:0123456789abcdef0123456789abcdef01234567&dn=demo」。",
    "4. 频道消息：tg://resolve?domain=demo_channel&post=42！",
    "5. 无效片段：https:// 和 magnet:? 不应出现。",
  ].join("\n");

  const extracted = extractCleanLinksFromMixedText(messy);
  equal(
    extracted,
    [
      "https://cdn.example.com/app_(v2).apk",
      "http://mirror.example.com/app.apk",
      "magnet:?xt=urn:btih:0123456789abcdef0123456789abcdef01234567&dn=demo",
      "tg://resolve?domain=demo_channel&post=42",
    ],
    "Mixed text yields deduplicated clean http(s), magnet, and tg links",
  );
  equal(hasMixedLinksNoise(messy, extracted), true, "Messy multi-link prose has noise");
  equal(hasMixedLinksNoise(extracted.join("\n"), extracted), false, "Cleaned links have no noise");
  equal(hasMixedLinksNoise("单条说明 https://example.com/one.zip 结束"), false, "Single link does not trigger batch clean");
  equal(
    hasMixedLinksNoise("https://example.com/1.zip\nhttps://example.com/2.zip"),
    false,
    "Clean two-line URLs have no noise",
  );
  equal(
    hasMixedLinksNoise("https://example.com/1.zip\nhttps://example.com/1.zip\nhttps://example.com/2.zip"),
    true,
    "Duplicate multi-link input triggers clean pill",
  );
}

// 8. Task hash comparator
{
  const sha256 = "a".repeat(64);
  const sha256Other = "b".repeat(64);
  const sha1 = "c".repeat(40);
  const md5 = "d".repeat(32);

  equal(compareTaskHash(sha256, ""), { state: "idle" }, "Empty input is idle");
  equal(compareTaskHash(sha256, "   "), { state: "idle" }, "Whitespace input is idle");
  equal(
    compareTaskHash(null, sha256),
    { state: "idle", algorithm: "SHA-256", digest: sha256 },
    "Missing actual digest stays idle with parsed algorithm",
  );
  equal(
    compareTaskHash(sha256, sha256.toUpperCase()),
    { state: "matched", algorithm: "SHA-256", digest: sha256 },
    "Raw uppercase SHA-256 matches",
  );
  equal(
    compareTaskHash(sha256, `sha256:${sha256.toUpperCase()}`),
    { state: "matched", algorithm: "SHA-256", digest: sha256 },
    "sha256: prefix matches",
  );
  equal(
    compareTaskHash(sha256, `SHA-256: ${sha256}`),
    { state: "matched", algorithm: "SHA-256", digest: sha256 },
    "SHA-256: spaced prefix matches",
  );
  equal(
    compareTaskHash(sha256, `${sha256}  *release-v1.0.apk`),
    { state: "matched", algorithm: "SHA-256", digest: sha256 },
    "GNU sha256sum binary line matches",
  );
  equal(
    compareTaskHash(sha256, `SHA256 (release-v1.0.apk) = ${sha256}`),
    { state: "matched", algorithm: "SHA-256", digest: sha256 },
    "BSD SHA256 line matches",
  );
  equal(
    compareTaskHash(md5, `md5:${md5}`),
    { state: "matched", algorithm: "MD5", digest: md5 },
    "MD5 prefixed digest matches",
  );
  equal(
    compareTaskHash(sha1, `${sha1}  archive.tar`),
    { state: "matched", algorithm: "SHA-1", digest: sha1 },
    "SHA-1 sum line matches",
  );
  equal(
    compareTaskHash(sha256, sha256Other),
    { state: "mismatch", algorithm: "SHA-256", digest: sha256Other },
    "Different SHA-256 mismatches",
  );
  equal(
    compareTaskHash(sha256, md5),
    { state: "algo-mismatch", algorithm: "MD5", digest: md5 },
    "MD5 vs SHA-256 reports algo-mismatch",
  );
  equal(
    compareTaskHash(sha256, `sha1:${sha1}`),
    { state: "algo-mismatch", algorithm: "SHA-1", digest: sha1 },
    "SHA-1 vs SHA-256 reports algo-mismatch",
  );
  equal(compareTaskHash(sha256, "not-a-valid-hash"), { state: "invalid" }, "Non-hex text is invalid");
  equal(compareTaskHash(sha256, "abc123"), { state: "invalid" }, "Wrong hex length is invalid");
  equal(compareTaskHash(sha256, `md5:${sha256}`), { state: "invalid" }, "Prefix/length conflict is invalid");
  equal(compareTaskHash(sha256, `${sha256}nospace.bin`), { state: "invalid" }, "Missing whitespace before filename is invalid");
  equal(compareTaskHash(sha256, `${sha256}\n${sha256Other}`), { state: "invalid" }, "Multi-line input is invalid");
}

// 9. task-detail locale catalog parity
{
  const zhKeys = Object.keys(taskDetailZh).sort() as Array<keyof typeof taskDetailZh>;
  const enKeys = Object.keys(taskDetailEn).sort();
  equal(enKeys, zhKeys, "task-detail locale keys match");
  const placeholders = (value: string) => (value.match(/\{\w+\}/g) || []).sort().join(",");
  for (const key of zhKeys) {
    ok(taskDetailEn[key].trim().length > 0, `English value missing for ${key}`);
    equal(/\p{Script=Han}/u.test(taskDetailEn[key]), false, `English value has no Chinese characters for ${key}`);
    equal(placeholders(taskDetailEn[key]), placeholders(taskDetailZh[key]), `Placeholders match for ${key}`);
  }
}

console.log("Mobile cURL parser, mixed-link extraction, hash comparator, and task-detail locale tests passed.");
