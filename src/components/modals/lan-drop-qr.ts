/**
 * Pure local ISO/IEC 18004 QR Code encoder (Byte mode, Error Correction Level M, Versions 1..10).
 * Zero network calls, zero third-party dependencies.
 */

interface VersionSpec {
  version: number;
  size: number;
  totalData: number;
  ecPerBlock: number;
  g1Blocks: number;
  g1Data: number;
  g2Blocks: number;
  g2Data: number;
  align: readonly number[];
}

// ISO/IEC 18004 Table 9 (Error Correction Level M, Versions 1..10, max 213 bytes).
const SPECS: readonly VersionSpec[] = [
  { version: 1, size: 21, totalData: 16, ecPerBlock: 10, g1Blocks: 1, g1Data: 16, g2Blocks: 0, g2Data: 0, align: [] },
  { version: 2, size: 25, totalData: 28, ecPerBlock: 16, g1Blocks: 1, g1Data: 28, g2Blocks: 0, g2Data: 0, align: [6, 18] },
  { version: 3, size: 29, totalData: 44, ecPerBlock: 26, g1Blocks: 1, g1Data: 44, g2Blocks: 0, g2Data: 0, align: [6, 22] },
  { version: 4, size: 33, totalData: 64, ecPerBlock: 18, g1Blocks: 2, g1Data: 32, g2Blocks: 0, g2Data: 0, align: [6, 26] },
  { version: 5, size: 37, totalData: 86, ecPerBlock: 24, g1Blocks: 2, g1Data: 43, g2Blocks: 0, g2Data: 0, align: [6, 30] },
  { version: 6, size: 41, totalData: 108, ecPerBlock: 16, g1Blocks: 4, g1Data: 27, g2Blocks: 0, g2Data: 0, align: [6, 34] },
  { version: 7, size: 45, totalData: 124, ecPerBlock: 18, g1Blocks: 4, g1Data: 31, g2Blocks: 0, g2Data: 0, align: [6, 22, 38] },
  { version: 8, size: 49, totalData: 154, ecPerBlock: 22, g1Blocks: 2, g1Data: 38, g2Blocks: 2, g2Data: 39, align: [6, 24, 42] },
  { version: 9, size: 53, totalData: 182, ecPerBlock: 22, g1Blocks: 3, g1Data: 36, g2Blocks: 2, g2Data: 37, align: [6, 26, 46] },
  { version: 10, size: 57, totalData: 216, ecPerBlock: 26, g1Blocks: 4, g1Data: 43, g2Blocks: 1, g2Data: 44, align: [6, 28, 50] },
];

const GF_EXP = new Uint8Array(512);
const GF_LOG = new Uint8Array(256);
(() => {
  let x = 1;
  for (let i = 0; i < 255; i++) {
    GF_EXP[i] = x;
    GF_LOG[x] = i;
    x = (x << 1) ^ (x & 0x80 ? 0x11d : 0);
  }
  for (let i = 255; i < 512; i++) GF_EXP[i] = GF_EXP[i - 255];
})();

function gfMul(a: number, b: number): number {
  return a === 0 || b === 0 ? 0 : GF_EXP[GF_LOG[a] + GF_LOG[b]];
}

function rsGenerator(degree: number): Uint8Array {
  let poly = new Uint8Array([1]);
  for (let i = 0; i < degree; i++) {
    const next = new Uint8Array(poly.length + 1);
    const factor = GF_EXP[i];
    for (let j = 0; j < poly.length; j++) {
      next[j] ^= poly[j];
      next[j + 1] ^= gfMul(poly[j], factor);
    }
    poly = next;
  }
  return poly;
}

function rsRemainder(data: Uint8Array, ecLen: number): Uint8Array {
  const gen = rsGenerator(ecLen);
  const rem = new Uint8Array(ecLen);
  for (const byte of data) {
    const factor = byte ^ rem[0];
    rem.copyWithin(0, 1);
    rem[ecLen - 1] = 0;
    for (let j = 0; j < ecLen; j++) rem[j] ^= gfMul(gen[j + 1], factor);
  }
  return rem;
}

function encodeCodewords(bytes: Uint8Array, spec: VersionSpec): Uint8Array {
  const bits: number[] = [];
  const pushBits = (val: number, count: number) => {
    for (let i = count - 1; i >= 0; i--) bits.push((val >> i) & 1);
  };
  pushBits(0b0100, 4); // Byte mode
  pushBits(bytes.length, spec.version >= 10 ? 16 : 8);
  for (const b of bytes) pushBits(b, 8);
  const maxBits = spec.totalData * 8;
  pushBits(0, Math.min(4, maxBits - bits.length));
  while (bits.length % 8 !== 0) bits.push(0);
  const data = new Uint8Array(spec.totalData);
  let idx = 0;
  for (let i = 0; i < bits.length; i += 8) {
    let val = 0;
    for (let b = 0; b < 8; b++) val = (val << 1) | bits[i + b];
    data[idx++] = val;
  }
  for (let pad = 0; idx < spec.totalData; pad++) data[idx++] = pad % 2 === 0 ? 0xec : 0x11;

  const blocks: Uint8Array[] = [];
  const ecs: Uint8Array[] = [];
  let offset = 0;
  for (let i = 0; i < spec.g1Blocks; i++) {
    const slice = data.subarray(offset, offset + spec.g1Data);
    blocks.push(slice);
    ecs.push(rsRemainder(slice, spec.ecPerBlock));
    offset += spec.g1Data;
  }
  for (let i = 0; i < spec.g2Blocks; i++) {
    const slice = data.subarray(offset, offset + spec.g2Data);
    blocks.push(slice);
    ecs.push(rsRemainder(slice, spec.ecPerBlock));
    offset += spec.g2Data;
  }

  const out = new Uint8Array(spec.totalData + blocks.length * spec.ecPerBlock);
  let outPos = 0;
  const maxDataLen = Math.max(spec.g1Data, spec.g2Data);
  for (let i = 0; i < maxDataLen; i++) {
    for (const block of blocks) if (i < block.length) out[outPos++] = block[i];
  }
  for (let i = 0; i < spec.ecPerBlock; i++) {
    for (const ec of ecs) out[outPos++] = ec[i];
  }
  return out;
}

function formatBits(mask: number): number {
  const data = (0b00 << 3) | mask; // EC Level M = 00
  let rem = data << 10;
  for (let i = 14; i >= 10; i--) if ((rem >> i) & 1) rem ^= 0x537 << (i - 10);
  return ((data << 10) | rem) ^ 0x5412;
}

function versionBits(version: number): number {
  let rem = version << 12;
  for (let i = 17; i >= 12; i--) if ((rem >> i) & 1) rem ^= 0x1f25 << (i - 12);
  return (version << 12) | rem;
}

export interface QrMatrix {
  version: number;
  size: number;
  modules: Uint8Array;
}

export function encodeQrMatrix(text: string): QrMatrix {
  const bytes = new TextEncoder().encode(text);
  const spec = SPECS.find(s => bytes.length <= s.totalData - (s.version >= 10 ? 3 : 2));
  if (!spec) throw new Error("二维码内容过长");
  const n = spec.size;
  const mod = new Uint8Array(n * n);
  const fn = new Uint8Array(n * n);
  const setFn = (x: number, y: number, dark: boolean) => {
    if (x >= 0 && y >= 0 && x < n && y < n) {
      mod[y * n + x] = dark ? 1 : 0;
      fn[y * n + x] = 1;
    }
  };
  const placeFinder = (cx: number, cy: number) => {
    for (let dy = -4; dy <= 4; dy++) {
      for (let dx = -4; dx <= 4; dx++) {
        const d = Math.max(Math.abs(dx), Math.abs(dy));
        setFn(cx + dx, cy + dy, d !== 2 && d !== 4);
      }
    }
  };
  placeFinder(3, 3);
  placeFinder(n - 4, 3);
  placeFinder(3, n - 4);
  for (let i = 8; i < n - 8; i++) {
    setFn(i, 6, i % 2 === 0);
    setFn(6, i, i % 2 === 0);
  }
  for (const ay of spec.align) {
    for (const ax of spec.align) {
      if ((ax === 6 && ay === 6) || (ax === 6 && ay === n - 7) || (ax === n - 7 && ay === 6)) continue;
      for (let dy = -2; dy <= 2; dy++) {
        for (let dx = -2; dx <= 2; dx++) setFn(ax + dx, ay + dy, Math.max(Math.abs(dx), Math.abs(dy)) !== 1);
      }
    }
  }
  setFn(8, n - 8, true);
  // Reserve format & version areas before placing data.
  for (let i = 0; i <= 8; i++) {
    if (i !== 6) { setFn(8, i, false); setFn(i, 8, false); }
  }
  for (let i = 0; i < 8; i++) { setFn(n - 1 - i, 8, false); setFn(8, n - 1 - i, false); }
  if (spec.version >= 7) {
    const vb = versionBits(spec.version);
    for (let i = 0; i < 18; i++) {
      const bit = ((vb >> i) & 1) === 1;
      const a = Math.floor(i / 3);
      const b = n - 11 + (i % 3);
      setFn(a, b, bit);
      setFn(b, a, bit);
    }
  }

  const codewords = encodeCodewords(bytes, spec);
  let bitIdx = 0;
  const totalBits = codewords.length * 8;
  for (let right = n - 1; right >= 1; right -= 2) {
    if (right === 6) right = 5;
    const upward = ((right + 1) & 2) === 0;
    for (let step = 0; step < n; step++) {
      const y = upward ? n - 1 - step : step;
      for (let col = 0; col < 2; col++) {
        const x = right - col;
        if (fn[y * n + x]) continue;
        const dark = bitIdx < totalBits
          ? ((codewords[bitIdx >> 3] >> (7 - (bitIdx & 7))) & 1) === 1
          : false;
        mod[y * n + x] = dark ? 1 : 0;
        bitIdx++;
      }
    }
  }

  const maskRule = (m: number, x: number, y: number): boolean => {
    switch (m) {
      case 0: return (x + y) % 2 === 0;
      case 1: return y % 2 === 0;
      case 2: return x % 3 === 0;
      case 3: return (x + y) % 3 === 0;
      case 4: return (Math.floor(y / 2) + Math.floor(x / 3)) % 2 === 0;
      case 5: return ((x * y) % 2 + (x * y) % 3) === 0;
      case 6: return (((x * y) % 2 + (x * y) % 3) % 2) === 0;
      default: return (((x + y) % 2 + (x * y) % 3) % 2) === 0;
    }
  };
  let bestMask = 0;
  let bestModules = mod;
  let bestScore = Infinity;
  for (let m = 0; m < 8; m++) {
    const candidate = new Uint8Array(mod);
    for (let y = 0; y < n; y++) {
      for (let x = 0; x < n; x++) {
        if (!fn[y * n + x] && maskRule(m, x, y)) candidate[y * n + x] ^= 1;
      }
    }
    writeFormat(candidate, n, formatBits(m));
    const score = penaltyScore(candidate, n);
    if (score < bestScore) { bestScore = score; bestMask = m; bestModules = candidate; }
  }
  void bestMask;
  return { version: spec.version, size: n, modules: bestModules };
}

function writeFormat(mod: Uint8Array, n: number, bits: number) {
  const put = (x: number, y: number, bit: number) => { mod[y * n + x] = bit; };
  for (let i = 0; i <= 5; i++) put(8, i, (bits >> i) & 1);
  put(8, 7, (bits >> 6) & 1);
  put(8, 8, (bits >> 7) & 1);
  put(7, 8, (bits >> 8) & 1);
  for (let i = 9; i < 15; i++) put(14 - i, 8, (bits >> i) & 1);
  for (let i = 0; i < 8; i++) put(n - 1 - i, 8, (bits >> i) & 1);
  for (let i = 8; i < 15; i++) put(8, n - 15 + i, (bits >> i) & 1);
  put(8, n - 8, 1);
}

function penaltyScore(mod: Uint8Array, n: number): number {
  let score = 0;
  let dark = 0;
  for (let y = 0; y < n; y++) {
    let runX = 1;
    let runY = 1;
    for (let x = 0; x < n; x++) {
      dark += mod[y * n + x];
      if (x > 0) {
        if (mod[y * n + x] === mod[y * n + x - 1]) runX++;
        else { if (runX >= 5) score += 3 + (runX - 5); runX = 1; }
        if (mod[x * n + y] === mod[(x - 1) * n + y]) runY++;
        else { if (runY >= 5) score += 3 + (runY - 5); runY = 1; }
      }
    }
    if (runX >= 5) score += 3 + (runX - 5);
    if (runY >= 5) score += 3 + (runY - 5);
  }
  for (let y = 0; y < n - 1; y++) {
    for (let x = 0; x < n - 1; x++) {
      const c = mod[y * n + x];
      if (c === mod[y * n + x + 1] && c === mod[(y + 1) * n + x] && c === mod[(y + 1) * n + x + 1]) score += 3;
    }
  }
  const balance = Math.abs(Math.round((dark * 100) / (n * n)) - 50);
  return score + Math.floor(balance / 5) * 10;
}

export function qrToSvgPath(matrix: QrMatrix, quiet = 4): { viewBox: number; path: string } {
  const parts: string[] = [];
  for (let y = 0; y < matrix.size; y++) {
    for (let x = 0; x < matrix.size; x++) {
      if (matrix.modules[y * matrix.size + x]) {
        parts.push(`M${x + quiet},${y + quiet}h1v1h-1z`);
      }
    }
  }
  return { viewBox: matrix.size + quiet * 2, path: parts.join("") };
}

export function parseLanDropUri(uri: string): { addr: string; key: string } | null {
  try {
    const parsed = new URL(uri.trim());
    if (parsed.protocol !== "maobu-lan:" || parsed.hostname !== "v1") return null;
    const addr = (parsed.searchParams.get("addr") || "").trim();
    const key = (parsed.searchParams.get("k") || "").trim();
    if (!/^\d{1,3}(?:\.\d{1,3}){3}:\d{4,5}$/.test(addr)) return null;
    if (!/^[A-Za-z0-9_-]{43}$/.test(key)) return null;
    return { addr, key };
  } catch {
    return null;
  }
}
