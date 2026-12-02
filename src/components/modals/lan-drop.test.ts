import { encodeQrMatrix, parseLanDropUri, qrToSvgPath } from "./lan-drop-qr";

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

console.log("LAN drop QR & URI checks passed!");
