import test from "node:test";
import assert from "node:assert/strict";
import { isCurlCommand, parseExtensionCurl } from "./curl-extract.js";

test("isCurlCommand: 识别 curl / curl.exe 前缀，排除普通链接与磁力链接", () => {
  assert.equal(isCurlCommand("curl https://example.com/a.zip"), true);
  assert.equal(isCurlCommand("  CURL.EXE 'https://example.com/a.zip'"), true);
  assert.equal(isCurlCommand("https://example.com/curl.zip"), false);
  assert.equal(isCurlCommand("magnet:?xt=urn:btih:0123456789abcdef0123456789abcdef01234567"), false);
  assert.equal(isCurlCommand(""), false);
});

test("parseExtensionCurl: 解析标准 Chrome Copy as cURL (bash) 并剥离敏感认证头", () => {
  const cmd = `curl 'https://cdn.example.com/releases/app-1.2.zip?token=abc' \\
  -H 'accept: */*' \\
  -H 'origin: https://example.com' \\
  -H 'referer: https://example.com/download/page' \\
  -H 'user-agent: Mozilla/5.0 (Windows NT 10.0; Win64; x64) Chrome/130.0.0.0' \\
  -H 'cookie: session=top-secret-value' \\
  -H 'authorization: Bearer secret-jwt-token' \\
  -H 'x-api-key: key-123' \\
  --compressed`;

  const parsed = parseExtensionCurl(cmd);
  assert.ok(parsed);
  assert.equal(parsed.url, "https://cdn.example.com/releases/app-1.2.zip?token=abc");
  assert.deepEqual(parsed.headers, {
    Origin: "https://example.com",
    Referer: "https://example.com/download/page",
    "User-Agent": "Mozilla/5.0 (Windows NT 10.0; Win64; x64) Chrome/130.0.0.0",
  });
  assert.equal(parsed.strippedSensitive, true);
  assert.equal("Cookie" in parsed.headers, false);
  assert.equal("cookie" in parsed.headers, false);
  assert.equal("Authorization" in parsed.headers, false);
  assert.equal("authorization" in parsed.headers, false);
  assert.equal("X-Api-Key" in parsed.headers, false);
});

test("parseExtensionCurl: 解析 Windows Copy as cURL (cmd) 的 ^ 续行与 ^\" 转义", () => {
  const cmd = `curl.exe ^"https://dl.example.com/video.mp4?a=1^&b=2^" ^
  -H ^"Referer: https://site.example.com/watch?v=1^&t=5^" ^
  -H ^"User-Agent: MaobuTest/1.0^" ^
  -H ^"Cookie: sid=never-keep^"`;

  const parsed = parseExtensionCurl(cmd);
  assert.ok(parsed);
  assert.equal(parsed.url, "https://dl.example.com/video.mp4?a=1&b=2");
  assert.deepEqual(parsed.headers, {
    Referer: "https://site.example.com/watch?v=1&t=5",
    "User-Agent": "MaobuTest/1.0",
  });
  assert.equal(parsed.strippedSensitive, true);
});

test("parseExtensionCurl: 支持单行 <input> 粘贴剥离换行后的残留续行符", () => {
  const pasted = "curl 'https://cdn.example.com/file.bin' \\   -H 'Referer: https://example.com/' \\   -H 'Origin: https://example.com'";
  const parsed = parseExtensionCurl(pasted);
  assert.ok(parsed);
  assert.equal(parsed.url, "https://cdn.example.com/file.bin");
  assert.deepEqual(parsed.headers, {
    Referer: "https://example.com/",
    Origin: "https://example.com",
  });
  assert.equal(parsed.strippedSensitive, false);
});

test("parseExtensionCurl: 支持 -A / -e / --url / --header= 并忽略代理与凭证参数", () => {
  const cmd = `curl -L -x http://127.0.0.1:7890 -b 'sid=secret' -u alice:secret \\
    -A "CustomAgent/2.0" \\
    -e "https://ref.example.com/list;auto" \\
    --header="Origin: https://ref.example.com/subpath" \\
    --url=https://files.example.com/archive.7z`;

  const parsed = parseExtensionCurl(cmd);
  assert.ok(parsed);
  assert.equal(parsed.url, "https://files.example.com/archive.7z");
  assert.deepEqual(parsed.headers, {
    "User-Agent": "CustomAgent/2.0",
    Referer: "https://ref.example.com/list",
    Origin: "https://ref.example.com",
  });
  assert.equal(parsed.strippedSensitive, true);
});

test("parseExtensionCurl: 拒绝非法协议、注入控制字符与无 URL 的命令，并剥离 URL 内嵌凭据", () => {
  assert.equal(parseExtensionCurl("https://example.com/a.zip"), null);
  assert.equal(parseExtensionCurl("curl -H 'Referer: https://example.com/'"), null);
  assert.equal(parseExtensionCurl("curl file:///etc/passwd"), null);
  assert.equal(parseExtensionCurl("curl javascript:alert(1)"), null);

  const withCredsAndCrLf = "curl 'https://user:pass@example.com/data.tar.gz' -H $'User-Agent: Bad\\r\\nInjected: 1' -H 'Referer: javascript:alert(1)'";
  const parsed = parseExtensionCurl(withCredsAndCrLf);
  assert.ok(parsed);
  assert.equal(parsed.url, "https://example.com/data.tar.gz");
  assert.deepEqual(parsed.headers, {});
});
