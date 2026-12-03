/**
 * 任务文件校验和解析、比对与安全 cURL 命令生成（纯函数模块）。
 *
 * - `extractHashFromInput`：支持裸十六进制哈希、`sha256:xxxx` 前缀、BSD 及 GNU `*SUMS` 行。
 * - `compareChecksums`：将已计算的 SHA-256 与用户粘贴的预期值即时比对。
 * - `buildSafeCurlCommand`：基于 `stripCredentialHeaders` 构造单行安全 `curl -L` 命令，
 *   严禁包含 Cookie / Authorization / Proxy-Authorization 等认证凭据（AGENTS.md §3）。
 */
import { stripCredentialHeaders } from "../../task-headers";
import type { DownloadTask } from "../../types";

export type ChecksumAlgorithm = "MD5" | "SHA-1" | "SHA-256";

export interface ExtractedHash {
  algorithm: ChecksumAlgorithm;
  digest: string;
}

export type ChecksumCompareState =
  | "idle"
  | "invalid"
  | "algo-mismatch"
  | "matched"
  | "mismatch";

export interface ChecksumCompareResult {
  state: ChecksumCompareState;
  expectedDigest?: string;
  algorithm?: ChecksumAlgorithm;
}

const HEX_BY_LENGTH: Record<number, ChecksumAlgorithm> = {
  32: "MD5",
  40: "SHA-1",
  64: "SHA-256",
};

const EXPECTED_LENGTH_BY_PREFIX: Record<string, { algorithm: ChecksumAlgorithm; length: number }> = {
  md5: { algorithm: "MD5", length: 32 },
  sha1: { algorithm: "SHA-1", length: 40 },
  "sha-1": { algorithm: "SHA-1", length: 40 },
  sha256: { algorithm: "SHA-256", length: 64 },
  "sha-256": { algorithm: "SHA-256", length: 64 },
};

const PURE_HEX_RE = /^[0-9a-fA-F]{32}$|^[0-9a-fA-F]{40}$|^[0-9a-fA-F]{64}$/;
const PREFIXED_HASH_RE = /^(md5|sha-?1|sha-?256)\s*[:=]\s*([0-9a-fA-F]+)$/i;
const BSD_SUM_RE = /^(md5|sha-?1|sha-?256)\s*\([^)]*\)\s*=\s*([0-9a-fA-F]+)$/i;
const GNU_SUM_RE = /^([0-9a-fA-F]{32}|[0-9a-fA-F]{40}|[0-9a-fA-F]{64})\s+\*?\S.*$/;
const SHA256_HEX_RE = /^[0-9a-f]{64}$/;

/**
 * 从原始输入中提取 MD5 (32) / SHA-1 (40) / SHA-256 (64) 十六进制摘要。
 *
 * 支持格式：
 * - 裸哈希（大小写不敏感、允许首尾空白）
 * - 前缀形式：`sha256:xxxx`、`sha-256=xxxx`、`md5:xxxx`、`sha1:xxxx`
 * - BSD 校验行：`SHA256 (file.iso) = <64-hex>`
 * - GNU `*SUMS` 行：`<64-hex>  *filename.iso` 或 `<64-hex> filename.iso`
 */
export function extractHashFromInput(raw: string): ExtractedHash | null {
  if (typeof raw !== "string") return null;
  const trimmed = raw.trim();
  if (!trimmed || /[\r\n]/.test(trimmed)) return null;

  if (PURE_HEX_RE.test(trimmed)) {
    const algorithm = HEX_BY_LENGTH[trimmed.length];
    return algorithm ? { algorithm, digest: trimmed.toLowerCase() } : null;
  }

  const prefixedMatch = PREFIXED_HASH_RE.exec(trimmed) ?? BSD_SUM_RE.exec(trimmed);
  if (prefixedMatch) {
    const prefixSpec = EXPECTED_LENGTH_BY_PREFIX[prefixedMatch[1].toLowerCase()];
    const digest = prefixedMatch[2];
    if (!prefixSpec || digest.length !== prefixSpec.length) return null;
    return {
      algorithm: prefixSpec.algorithm,
      digest: digest.toLowerCase(),
    };
  }

  const gnuMatch = GNU_SUM_RE.exec(trimmed);
  if (gnuMatch) {
    const digest = gnuMatch[1];
    const algorithm = HEX_BY_LENGTH[digest.length];
    return algorithm ? { algorithm, digest: digest.toLowerCase() } : null;
  }

  return null;
}

/**
 * 将本地计算得到的 SHA-256 与用户粘贴的预期输入比对。
 *
 * - 输入为空 -> `idle`
 * - 无法识别有效哈希 -> `invalid`
 * - 识别为 MD5 / SHA-1 -> `algo-mismatch`
 * - 识别为 SHA-256 但本地尚未计算 -> `idle`（携带 `expectedDigest` / `algorithm`）
 * - 两者均为有效 SHA-256 -> `matched` 或 `mismatch`
 */
export function compareChecksums(
  actualSha256: string | null | undefined,
  expectedInput: string
): ChecksumCompareResult {
  if (!expectedInput || !expectedInput.trim()) {
    return { state: "idle" };
  }

  const extracted = extractHashFromInput(expectedInput);
  if (!extracted) {
    return { state: "invalid" };
  }

  if (extracted.algorithm !== "SHA-256") {
    return {
      state: "algo-mismatch",
      expectedDigest: extracted.digest,
      algorithm: extracted.algorithm,
    };
  }

  const actual = typeof actualSha256 === "string" ? actualSha256.trim().toLowerCase() : "";
  if (!SHA256_HEX_RE.test(actual)) {
    return {
      state: "idle",
      expectedDigest: extracted.digest,
      algorithm: "SHA-256",
    };
  }

  return {
    state: actual === extracted.digest ? "matched" : "mismatch",
    expectedDigest: extracted.digest,
    algorithm: "SHA-256",
  };
}

/** POSIX 单引号安全转义：将 `'` 替换为 `'\''`，并剥离控制换行字符。 */
function escapeSingleQuotedShellArg(value: string): string {
  return value.replace(/[\r\n\0]/g, "").replace(/'/g, "'\\''");
}

/** 判断任务是否支持复制为安全 cURL 命令（仅非 BT 的 HTTP/HTTPS 或媒体任务）。 */
export function canCopyAsCurl(
  task: Pick<DownloadTask, "task_kind" | "url">
): boolean {
  if (task.task_kind === "bt") return false;
  return /^https?:\/\//i.test(task.url.trim());
}

/**
 * 构造单行安全 `curl -L '...'` 命令。
 *
 * 严格通过 `stripCredentialHeaders(headers)` 过滤 Cookie / Authorization /
 * Proxy-Authorization，绝不输出任何认证凭据，并对单引号做安全转义。
 */
export function buildSafeCurlCommand(
  url: string,
  headers?: Record<string, string> | null
): string {
  const cleanUrl = typeof url === "string" ? url.replace(/[\r\n\0]/g, "").trim() : "";
  if (!cleanUrl) return "";

  const parts: string[] = [`curl -L '${escapeSingleQuotedShellArg(cleanUrl)}'`];
  const safeHeaders = stripCredentialHeaders(headers);

  if (safeHeaders) {
    for (const [rawName, rawValue] of Object.entries(safeHeaders)) {
      const name = rawName.replace(/[\r\n\0]/g, "").trim();
      if (!name) continue;
      const value = String(rawValue ?? "").replace(/[\r\n\0]/g, "").trim();
      parts.push(`-H '${escapeSingleQuotedShellArg(`${name}: ${value}`)}'`);
    }
  }

  return parts.join(" ");
}
