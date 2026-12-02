import { isPresetClockTime } from "../template-schedule";
import { settingsPageText } from "./settings-sub-text";

export type CategoryRuleType = "ext" | "domain" | "mime" | "regex";

export interface MobileCategoryRule {
  id: string;
  name: string;
  rule_type?: CategoryRuleType | string;
  pattern: string;
  target_directory: string;
  enabled: boolean;
  priority: number;
}

export type CollisionPolicy = "rename" | "overwrite" | "skip";

export type { MobileTaskTemplate } from "../bridge";

export const ALLOWED_CONNECTIONS = [1, 2, 4, 8, 16, 32] as const;

export function validateCategoryRule(draft: {
  name: string;
  rule_type: string;
  pattern: string;
  target_directory: string;
}): string | null {
  if (!draft.name.trim()) return settingsPageText("ruleNameMissing");
  const pattern = draft.pattern.trim();
  if (!pattern) return settingsPageText("matchContentMissing");
  const dir = draft.target_directory.trim();
  if (!dir) return settingsPageText("folderNameMissing");
  if (dir.includes("..") || /[\\/:*?"<>|]/.test(dir)) {
    return settingsPageText("folderNameInvalid");
  }
  if (draft.rule_type === "regex") {
    try {
      new RegExp(pattern);
    } catch {
      return settingsPageText("regexInvalid");
    }
  }
  return null;
}

export function validateTaskTemplate(draft: {
  name: string;
  connections: number;
  speed_limit_kbps: number;
  scheduled_at: string;
  headersText: string;
}): { error: string | null; headers?: Record<string, string> } {
  if (!draft.name.trim()) return { error: settingsPageText("templateNameMissing") };
  if (!ALLOWED_CONNECTIONS.includes(draft.connections as (typeof ALLOWED_CONNECTIONS)[number])) {
    return { error: settingsPageText("connectionsInvalid") };
  }
  if (!Number.isFinite(draft.speed_limit_kbps) || draft.speed_limit_kbps < 0) {
    return { error: settingsPageText("speedLimitInvalid") };
  }
  if (draft.scheduled_at && !isPresetClockTime(draft.scheduled_at)) {
    return { error: settingsPageText("scheduleTimeInvalid") };
  }
  const parsed = parseHeadersText(draft.headersText);
  if (parsed.error) return { error: parsed.error };
  return { error: null, headers: parsed.headers };
}

export function parseHeadersText(text: string): { headers?: Record<string, string>; error?: string } {
  const trimmed = text.trim();
  if (!trimmed) return {};
  const result: Record<string, string> = {};
  for (const [index, rawLine] of trimmed.split(/\r?\n/).entries()) {
    const line = rawLine.trim();
    if (!line) continue;
    const idx = line.indexOf(":");
    if (idx <= 0) return { error: settingsPageText("headerFormatInvalid", { line: index + 1 }) };
    const key = line.slice(0, idx).trim();
    const val = line.slice(idx + 1).trim();
    if (!/^[!#$%&'*+.^_`|~0-9A-Za-z-]+$/.test(key) || /[\u0000-\u001f\u007f]/.test(val)) {
      return { error: settingsPageText("headerCharactersInvalid", { line: index + 1 }) };
    }
    result[key] = val;
  }
  return Object.keys(result).length ? { headers: result } : {};
}

export function formatHeadersText(headers?: Record<string, string> | null): string {
  if (!headers) return "";
  return Object.entries(headers)
    .filter(([k]) => Boolean(k.trim()))
    .map(([k, v]) => `${k}: ${v}`)
    .join("\n");
}
