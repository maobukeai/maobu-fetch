import type { PlatformCompatibility } from "../../types";

export function verificationScopeLabel(scope?: string): string {
  return ({ metadata: "元数据解析", download: "完整下载", merge: "音视频合并", login: "登录与权限", playback: "播放检查" } as Record<string, string>)[scope || ""] || "未记录层级";
}

function validDate(value: string): boolean {
  if (!/^\d{4}-\d{2}-\d{2}(?:T\d{2}:\d{2}:\d{2}Z)?$/.test(value)) return false;
  const timestamp = Date.parse(value.length === 10 ? `${value}T00:00:00Z` : value);
  return Number.isFinite(timestamp) && timestamp <= Date.now()
    && new Date(timestamp).toISOString().slice(0, 10) === value.slice(0, 10);
}

function normalizeVersion(value?: string): string {
  return (value || "").trim().replace(/^v/i, "");
}

function matchesAppVersion(recorded?: string, current?: string): boolean {
  const rec = normalizeVersion(recorded);
  const cur = normalizeVersion(current);
  if (!rec || !cur) return false;
  if (rec === cur) return true;
  return /^\d+\.\d+\.\d+$/.test(rec) && cur.startsWith(`${rec}.`);
}

const BADGE_LABELS = {
  unsupported: "不支持",
  unverified: "未验证",
  incomplete: "证据不完整",
  failed: "验证未通过",
  historical: "历史样本通过",
  verified: "已验证",
  metadataVerified: "解析已验证",
};

export type CompatibilityBadgeKind = keyof typeof BADGE_LABELS | "scopeOnly";

function defaultBadgeLabel(kind: CompatibilityBadgeKind, scope?: string): string {
  return kind === "scopeOnly" ? `仅${verificationScopeLabel(scope)}通过` : BADGE_LABELS[kind];
}

export function compatibilityBadge(
  item: PlatformCompatibility,
  appVersion?: string,
  describe = defaultBadgeLabel,
): { label: string; color: string } {
  const warning = "var(--warning-color, #b57408)";
  const danger = "var(--danger-color, #c94444)";
  const muted = "var(--muted)";
  if (item.level === "unsupported") return { label: describe("unsupported"), color: danger };
  const record = item.verification;
  if (!record) return { label: describe("unverified"), color: muted };
  const complete = !!record.app_version.trim() && !!record.tool_version.trim() && !!record.sample.trim()
    && validDate(item.last_tested_at || "") && ["metadata", "download", "merge", "login", "playback"].includes(record.scope);
  if (!complete) return { label: describe("incomplete"), color: warning };
  if (record.result === "failed") return { label: describe("failed"), color: danger };
  if (record.result !== "passed") return { label: describe("unverified"), color: muted };
  if (!matchesAppVersion(record.app_version, appVersion)) return { label: describe("historical"), color: warning };
  if (record.scope === "download" && item.level === "verified") return { label: describe("verified"), color: "var(--success-color, #16814c)" };
  if (record.scope === "metadata") return { label: describe("metadataVerified"), color: warning };
  return { label: describe("scopeOnly", record.scope), color: warning };
}
