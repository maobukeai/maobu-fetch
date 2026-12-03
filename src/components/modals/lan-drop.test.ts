import { encodeQrMatrix, parseLanDropUri, qrToSvgPath } from "./lan-drop-qr";
import { collectSendableTaskLinks, extractLanDropLinks } from "./lan-drop-links";
import { formatBytes, parseMultilineUrls } from "../../formatters";

function equal(actual: unknown, expected: unknown, label: string) {
  if (JSON.stringify(actual) !== JSON.stringify(expected)) {
    throw new Error(`${label}: expected ${JSON.stringify(expected)}, got ${JSON.stringify(actual)}`);
  }
}

const sampleKey = "ABCDEFGHIJKLMNOPQRSTUVWXYZabcdef0123456789_";
const sampleUri = `maobu-lan://v1?addr=192.168.1.25:54321&k=${sampleKey}`;

// 1. URI validation & parsing
equal(parseLanDropUri(sampleUri), { addr: "192.168.1.25:54321", key: sampleKey }, "valid lan drop uri");
equal(parseLanDropUri("https://example.org/?addr=192.168.1.25:54321&k=" + sampleKey), null, "reject non-maobu-lan scheme");
equal(parseLanDropUri("maobu-lan://v1?addr=192.168.1.25:54321&k=short"), null, "reject short key");
equal(parseLanDropUri("maobu-lan://v2?addr=192.168.1.25:54321&k=" + sampleKey), null, "reject unknown version");

// 2. QR matrix geometry, finder patterns, timing patterns & dark module
const matrix = encodeQrMatrix(sampleUri);
equal(matrix.version >= 4 && matrix.version <= 6, true, "expected QR version 4..6 for ~85 byte URI");
equal(matrix.size, 17 + matrix.version * 4, "matrix size formula");
equal(matrix.modules.length, matrix.size * matrix.size, "module buffer length");

// Verify top-left 7x7 finder center and ring
const at = (x: number, y: number) => matrix.modules[y * matrix.size + x];
equal(at(0, 0), 1, "finder outer corner dark");
equal(at(1, 1), 0, "finder inner ring light");
equal(at(3, 3), 1, "finder center dark");
equal(at(7, 0), 0, "finder separator light");
// Dark module at (8, size - 8)
equal(at(8, matrix.size - 8), 1, "mandatory dark module");
// Timing pattern alternating at row 6
equal(at(8, 6), 1, "timing (8,6) dark");
equal(at(9, 6), 0, "timing (9,6) light");

// 3. Version 7+ (version info bits path)
const longMatrix = encodeQrMatrix(sampleUri + "&note=" + "a".repeat(60));
equal(longMatrix.version >= 7, true, "handles V7+ with version info bits");

// 4. SVG path generation with quiet zone
const svg = qrToSvgPath(matrix, 4);
equal(svg.viewBox, matrix.size + 8, "quiet zone viewBox");
equal(svg.path.startsWith("M4,4h1v1h-1z"), true, "SVG path starts at top-left finder module");

// 5. Link extraction from Chinese share copy-paste & mixed protocols
const shareCopy = [
  "通过网盘分享的文件：demo.zip",
  "链接：https://www.123685.com/s/Abcd-Efgh.html提取码:1234",
  "备用：https://pan.baidu.com/s/1abcDEF（提取码：xy12），和 https://wwx.ilanzou.com/b012345",
  "磁力：magnet:?xt=urn:btih:0123456789abcdef0123456789abcdef01234567&dn=test。",
  "电报：tg://resolve?domain=maobu_channel",
  "重复链接：https://pan.baidu.com/s/1abcDEF",
  "非法协议：javascript:alert(1) file:///C:/secret.txt",
].join("\n");
equal(
  extractLanDropLinks(shareCopy),
  [
    "https://www.123685.com/s/Abcd-Efgh.html",
    "https://pan.baidu.com/s/1abcDEF",
    "https://wwx.ilanzou.com/b012345",
    "magnet:?xt=urn:btih:0123456789abcdef0123456789abcdef01234567&dn=test",
    "tg://resolve?domain=maobu_channel",
  ],
  "extracts http/https/magnet/tg from Chinese share copy and deduplicates"
);

equal(
  collectSendableTaskLinks([
    { url: "https://cdn.example.com/a.zip" },
    { url: "magnet:?xt=urn:btih:0123456789abcdef0123456789abcdef01234567" },
    { url: "C:\\Downloads\\local.torrent" },
    { url: "https://cdn.example.com/a.zip" },
  ]),
  [
    "https://cdn.example.com/a.zip",
    "magnet:?xt=urn:btih:0123456789abcdef0123456789abcdef01234567",
  ],
  "collects sendable task links and filters local file paths"
);

// 6. parseMultilineUrls & formatBytes edge cases
const parsedLines = parseMultilineUrls(
  "下载：https://example.com/a.zip（提取码：1234），tg://resolve?domain=demo 和 https://example.com/b.zip"
);
equal(
  parsedLines.lines,
  [
    "https://example.com/a.zip",
    "tg://resolve?domain=demo",
    "https://example.com/b.zip",
  ],
  "parseMultilineUrls strips CJK delimiters and extracts all links per line"
);
equal(formatBytes(-10), "0 B", "formatBytes negative");
equal(formatBytes(Number.NaN), "0 B", "formatBytes NaN");
equal(formatBytes(0.5), "1 B", "formatBytes sub-byte positive");
equal(formatBytes(1024), "1.0 KB", "formatBytes 1 KB");

console.log("LAN drop QR & URI checks passed!");
