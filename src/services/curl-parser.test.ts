import {
  extractDownloadLinksFromMixedText,
  hasMixedTextNoise,
  isForbiddenCurlHeader,
  parseCurlCommand,
} from "./curl-parser";

function assertEqual<T>(actual: T, expected: T, label: string): void {
  if (JSON.stringify(actual) !== JSON.stringify(expected)) {
    throw new Error(
      `${label}: expected ${JSON.stringify(expected)}, got ${JSON.stringify(actual)}`
    );
  }
}

function assertNonNull<T>(value: T | null | undefined, label: string): T {
  if (value === null || value === undefined) {
    throw new Error(`${label}: expected non-null value, got ${String(value)}`);
  }
  return value;
}

const cases: Array<[string, () => void]> = [
  [
    "parses Chrome/Edge DevTools Copy as cURL (bash) multiline command",
    () => {
      const cmd = `curl 'https://cdn.example.com/releases/app-v2.zip?token=abc&sig=123' \\
  -H 'accept: */*' \\
  -H 'accept-encoding: gzip, deflate, br, zstd' \\
  -H 'accept-language: zh-CN,zh;q=0.9' \\
  -H 'cache-control: no-cache' \\
  -H 'connection: keep-alive' \\
  -b 'sid=alpha123; region=cn' \\
  -H 'host: cdn.example.com' \\
  -H 'origin: https://example.com' \\
  -H 'pragma: no-cache' \\
  -H 'priority: u=1, i' \\
  -H 'range: bytes=0-1023' \\
  -H 'referer: https://example.com/downloads' \\
  -H 'sec-ch-ua: "Chromium";v="124", "Not-A.Brand";v="99"' \\
  -H 'sec-ch-ua-mobile: ?0' \\
  -H 'sec-fetch-dest: empty' \\
  -H 'sec-fetch-mode: cors' \\
  -H 'sec-fetch-site: same-site' \\
  -H 'te: trailers' \\
  -H 'transfer-encoding: chunked' \\
  -H 'upgrade-insecure-requests: 1' \\
  -H 'content-length: 0' \\
  -H 'keep-alive: timeout=5' \\
  -H 'user-agent: Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36' \\
  -H 'authorization: Bearer test-token-xyz' \\
  --compressed`;

      const parsed = assertNonNull(parseCurlCommand(cmd), "bash curl parsed");
      assertEqual(
        parsed.url,
        "https://cdn.example.com/releases/app-v2.zip?token=abc&sig=123",
        "bash url"
      );
      assertEqual(parsed.referer, "https://example.com/downloads", "bash referer");
      assertEqual(parsed.cookie, "sid=alpha123; region=cn", "bash cookie");
      assertEqual(parsed.authorization, "Bearer test-token-xyz", "bash authorization");
      assertEqual(
        parsed.userAgent,
        "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36",
        "bash userAgent"
      );
      assertEqual(
        parsed.extraHeaders,
        {
          accept: "*/*",
          "accept-language": "zh-CN,zh;q=0.9",
          origin: "https://example.com",
        },
        "bash extraHeaders"
      );
      assertEqual(parsed.headerCount, 7, "bash headerCount");
    },
  ],
  [
    "parses Chrome/Edge DevTools Copy as cURL (cmd) with caret quotes and escaping",
    () => {
      const cmd = [
        'curl ^"https://dl.example.net/pkg.iso?a=1^&b=2^%203^" ^',
        '  -H ^"accept: application/octet-stream^" ^',
        '  -H ^"referer: https://dl.example.net/list?page=1^&sort=new^" ^',
        '  -H ^"sec-ch-ua: ^\\^"Chromium^\\^";v=^\\^"128^\\^"^" ^',
        '  -H ^"user-agent: Mozilla/5.0 (Windows NT 10.0)^" ^',
        '  -H ^"x-custom-tag: ^\\^"quoted^\\^"^^value^" ^',
        '  -b ^"token=xyz; mode=fast^" ^',
        "  --compressed",
      ].join("\r\n");

      const parsed = assertNonNull(parseCurlCommand(cmd), "cmd curl parsed");
      assertEqual(parsed.url, "https://dl.example.net/pkg.iso?a=1&b=2%203", "cmd url");
      assertEqual(
        parsed.referer,
        "https://dl.example.net/list?page=1&sort=new",
        "cmd referer"
      );
      assertEqual(parsed.cookie, "token=xyz; mode=fast", "cmd cookie");
      assertEqual(parsed.userAgent, "Mozilla/5.0 (Windows NT 10.0)", "cmd userAgent");
      assertEqual(
        parsed.extraHeaders,
        {
          accept: "application/octet-stream",
          "x-custom-tag": '"quoted"^value',
        },
        "cmd extraHeaders"
      );
      assertEqual(parsed.headerCount, 5, "cmd headerCount");
    },
  ],
  [
    "parses legacy cmd cURL with double quotes and caret line continuations",
    () => {
      const cmd = [
        'curl.exe "https://files.example.org/data.tar.gz" ^',
        '  -H "Authorization: Basic dXNlcjpwYXNz" ^',
        '  -H "Accept-Encoding: gzip" ^',
        '  -H "X-Request-Id: req-99"',
      ].join("\n");

      const parsed = assertNonNull(parseCurlCommand(cmd), "legacy cmd parsed");
      assertEqual(parsed.url, "https://files.example.org/data.tar.gz", "legacy cmd url");
      assertEqual(parsed.authorization, "Basic dXNlcjpwYXNz", "legacy cmd authorization");
      assertEqual(parsed.extraHeaders, { "X-Request-Id": "req-99" }, "legacy cmd extraHeaders");
      assertEqual(parsed.headerCount, 2, "legacy cmd headerCount");
    },
  ],
  [
    "parses -b, -A, -e, --url, ANSI-C $'...' quoting, and ignores proxy URL",
    () => {
      const cmd = `curl -X GET -x http://127.0.0.1:7890 \\
  --url $'https://media.example.com/clip\\x20name.mp4' \\
  -A "CustomAgent/1.0 \\"Win\\"" \\
  -e "https://media.example.com/watch;auto" \\
  -b $'a=1; b=it\\'s-ok' \\
  --cookie="c=3" \\
  --header='X-Trace: 42'`;

      const parsed = assertNonNull(parseCurlCommand(cmd), "flags and ansi-c parsed");
      assertEqual(parsed.url, "https://media.example.com/clip name.mp4", "ansi-c url");
      assertEqual(parsed.userAgent, 'CustomAgent/1.0 "Win"', "-A userAgent");
      assertEqual(parsed.referer, "https://media.example.com/watch", "-e referer");
      assertEqual(parsed.cookie, "a=1; b=it's-ok; c=3", "-b and --cookie merged");
      assertEqual(parsed.extraHeaders, { "X-Trace": "42" }, "--header extraHeaders");
      assertEqual(parsed.headerCount, 4, "flags headerCount");
    },
  ],
  [
    "strips all forbidden and Range-breaking headers case-insensitively",
    () => {
      const forbidden = [
        "Host",
        "Content-Length",
        "Accept-Encoding",
        "Connection",
        "Range",
        "Transfer-Encoding",
        "Keep-Alive",
        "Upgrade-Insecure-Requests",
        "Sec-Fetch-Dest",
        "Sec-Fetch-Mode",
        "Sec-Fetch-Site",
        "Sec-Fetch-User",
        "Sec-CH-UA",
        "Sec-CH-UA-Platform",
        "Pragma",
        "Cache-Control",
        "TE",
        "Priority",
      ];

      for (const name of forbidden) {
        assertEqual(isForbiddenCurlHeader(name), true, `forbidden ${name}`);
        assertEqual(isForbiddenCurlHeader(name.toUpperCase()), true, `forbidden upper ${name}`);
      }
      assertEqual(isForbiddenCurlHeader("Origin"), false, "Origin allowed");
      assertEqual(isForbiddenCurlHeader("X-Api-Key"), false, "X-Api-Key allowed");

      const cmd = `curl https://example.com/a.bin ${forbidden
        .map((h) => `-H '${h}: value'`)
        .join(" ")}`;
      const parsed = assertNonNull(parseCurlCommand(cmd), "forbidden strip parsed");
      assertEqual(parsed.url, "https://example.com/a.bin", "forbidden strip url");
      assertEqual(parsed.extraHeaders, {}, "forbidden strip extraHeaders empty");
      assertEqual(parsed.headerCount, 0, "forbidden strip headerCount zero");
    },
  ],
  [
    "returns null for non-cURL input or cURL without valid HTTP(S) URL",
    () => {
      assertEqual(parseCurlCommand(""), null, "empty string");
      assertEqual(parseCurlCommand("https://example.com/file.zip"), null, "plain url");
      assertEqual(
        parseCurlCommand("please run curl https://example.com/file.zip"),
        null,
        "prose mentioning curl"
      );
      assertEqual(parseCurlCommand("curl -H 'Accept: */*'"), null, "curl without url");
      assertEqual(parseCurlCommand("curl ftp://example.com/file.zip"), null, "non-http scheme");
      assertEqual(parseCurlCommand("curl -x http://127.0.0.1:7890"), null, "only proxy url");
    },
  ],
  [
    "extractDownloadLinksFromMixedText extracts, deduplicates, and cleans noisy prose",
    () => {
      const messy = `
        【资源合集分享】
        1. 主线包：https://cdn.example.com/game(1).zip)，提取码：ab12
        2. 备用包：https://www.123685.com/s/Abcd-Efgh.html提取码:1234。
        3. 重复链接：https://cdn.example.com/game(1).zip；
        4. 磁力链接：（magnet:?xt=urn:btih:0123456789ABCDEF0123456789ABCDEF01234567&dn=Sample）！
        5. Telegram 频道：tg://resolve?domain=demo_channel。
        无效链接：http://
      `;

      const links = extractDownloadLinksFromMixedText(messy);
      assertEqual(
        links,
        [
          "https://cdn.example.com/game(1).zip",
          "https://www.123685.com/s/Abcd-Efgh.html",
          "magnet:?xt=urn:btih:0123456789ABCDEF0123456789ABCDEF01234567&dn=Sample",
          "tg://resolve?domain=demo_channel",
        ],
        "mixed text extracted links"
      );
      assertEqual(hasMixedTextNoise(messy, links), true, "messy prose has noise");
      assertEqual(hasMixedTextNoise(links.join("\n"), links), false, "clean newline list has no noise");
      assertEqual(
        hasMixedTextNoise("https://a.com/1.zip,\nhttps://b.com/2.zip."),
        true,
        "trailing punctuation on lines counts as noise"
      );
      assertEqual(
        hasMixedTextNoise("单条链接：https://example.com/only-one.zip"),
        false,
        "single link does not trigger batch extraction"
      );
    },
  ],
  [
    "handles flattened cmd cURL, attached short flags, case-insensitive header dedupe, and rejects CRLF header injection",
    () => {
      const flattenedCmd =
        'curl ^"https://cdn.example.com/pkg.bin^" ^  -H ^"referer: https://cdn.example.com/^" ^  -H ^"origin: https://a.com^" ^  -H ^"Origin: https://b.com^"';
      const parsedCmd = assertNonNull(parseCurlCommand(flattenedCmd), "flattened cmd parsed");
      assertEqual(parsedCmd.url, "https://cdn.example.com/pkg.bin", "flattened cmd url");
      assertEqual(parsedCmd.referer, "https://cdn.example.com/", "flattened cmd referer");
      assertEqual(parsedCmd.extraHeaders, { Origin: "https://b.com" }, "case-insensitive dedupe");
      assertEqual(parsedCmd.headerCount, 2, "flattened cmd headerCount");

      const attached = `curl https://example.com/f.bin -H'X-App: v1' -AMyUA/2.0 -ehttps://ref.example.com/ -bsid=99 -H $'X-Bad: a\\r\\nb'`;
      const parsedAttached = assertNonNull(parseCurlCommand(attached), "attached flags parsed");
      assertEqual(parsedAttached.userAgent, "MyUA/2.0", "attached -A");
      assertEqual(parsedAttached.referer, "https://ref.example.com/", "attached -e");
      assertEqual(parsedAttached.cookie, "sid=99", "attached -b");
      assertEqual(parsedAttached.extraHeaders, { "X-App": "v1" }, "attached -H and CRLF rejected");
      assertEqual(parsedAttached.headerCount, 4, "attached headerCount");
    },
  ],
];

for (const [name, fn] of cases) {
  fn();
  console.log(`✔ ${name}`);
}
console.log(`✔ curl-parser 单元测试全部通过（${cases.length}/${cases.length}）`);
