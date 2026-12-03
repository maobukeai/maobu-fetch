import { stripShareUrlTrailingNoise } from "../../services/share-passcode";

const MAX_LAN_DROP_LINKS = 30;
const MAX_LINK_BYTES = 4096;

const LAN_DROP_URL_RE =
  /(?:https?|tg):\/\/[^\s<>"'，。！？；：（【《「『“‘）】》」』”’]+|magnet:\?[^\s<>"'，。！？；：（【《「『“‘）】》」』”’]+/gi;

function utf8ByteLength(value: string): number {
  if (typeof TextEncoder !== "undefined") {
    return new TextEncoder().encode(value).length;
  }
  return value.length;
}

function stripControlChars(value: string): string {
  let out = "";
  for (let i = 0; i < value.length; i += 1) {
    const code = value.charCodeAt(i);
    if (code >= 0x20 && code !== 0x7f) out += value[i];
  }
  return out;
}

function normalizeCandidateLink(raw: string): string | undefined {
  const withoutControls = stripControlChars(raw).trim();
  if (!withoutControls) return undefined;

  if (/^magnet:\?/i.test(withoutControls)) {
    const cleaned = withoutControls.replace(/[.,!?;:)\]}]+$/, "");
    if (cleaned.length <= "magnet:?".length || utf8ByteLength(cleaned) > MAX_LINK_BYTES) {
      return undefined;
    }
    return cleaned;
  }

  const cleaned = stripShareUrlTrailingNoise(withoutControls);
  if (!cleaned || utf8ByteLength(cleaned) > MAX_LINK_BYTES) return undefined;

  if (/^tg:\/\//i.test(cleaned)) {
    return cleaned.length > "tg://".length ? cleaned : undefined;
  }

  try {
    const parsed = new URL(cleaned);
    if (!["http:", "https:"].includes(parsed.protocol) || !parsed.hostname) return undefined;
    return cleaned;
  } catch {
    return undefined;
  }
}

/**
 * 从粘贴的文本（支持含中文前缀、多行分享文案、同行多条链接）中安全提取全部
 * http://、https://、magnet:?、tg:// 链接并去重。
 */
export function extractLanDropLinks(rawText: string): string[] {
  if (!rawText || typeof rawText !== "string") return [];
  const matches = rawText.match(LAN_DROP_URL_RE);
  if (!matches) return [];

  const seen = new Set<string>();
  const result: string[] = [];
  for (const match of matches) {
    const normalized = normalizeCandidateLink(match);
    if (!normalized || seen.has(normalized)) continue;
    seen.add(normalized);
    result.push(normalized);
    if (result.length >= MAX_LAN_DROP_LINKS) break;
  }
  return result;
}

/**
 * 从桌面端选中的下载任务中收集可投递至手机端的有效下载链接（去重、限量）。
 */
export function collectSendableTaskLinks(tasks: ReadonlyArray<{ url?: string }>): string[] {
  const joined = tasks.map((task) => task.url ?? "").filter(Boolean).join("\n");
  return extractLanDropLinks(joined);
}
