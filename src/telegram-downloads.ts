import { telegramMessageLink, telegramScopeUrl } from "./media-page-url";

export const TELEGRAM_MESSAGE_LIMIT = 30;

export type TelegramScanInput = { urls: string[] } | {
  scope_url: string;
  date_from: string;
  date_to: string;
  utc_offset_minutes: number;
  before?: number;
};

export interface TelegramAttachment {
  url: string;
  kind: "video" | "image" | "audio" | "document";
  filename: string;
  bytes?: number;
}

export interface TelegramPost {
  url: string;
  title: string;
  date?: string;
  attachments: TelegramAttachment[];
  error?: string;
  official_url?: string;
}

export interface TelegramScanResult {
  posts: TelegramPost[];
  next_before?: number;
  truncated?: boolean;
}

export type TelegramInput =
  | { kind: "messages"; urls: string[] }
  | { kind: "authorized"; url: string }
  | { kind: "history"; url: string }
  | { kind: "invalid"; message: string };

const TELEGRAM_HOSTS = new Set(["t.me", "telegram.me", "telegram.dog"]);
const TRAILING_PUNCTUATION = /[，。；、！,;!）)\]】'"]+$/u;
const USERNAME_RE = /^[A-Za-z][A-Za-z0-9_]{0,31}$/;
const RESERVED_RE = /^(?:addemoji|addlist|addstickers|auth|c|contact|invoice|joinchat|login|proxy|s|share|socks)$/i;

function isMessageId(value: string): boolean {
  return /^\d{1,10}$/.test(value) && Number(value) > 0 && Number(value) <= 2_147_483_647;
}

function isChannelId(value: string): boolean {
  return /^\d{1,19}$/.test(value) && BigInt(value) > 0n && BigInt(value) <= 9_223_372_036_854_775_807n;
}

function isTelegramUsername(value: string): boolean {
  return USERNAME_RE.test(value) && !RESERVED_RE.test(value);
}

function privateChatScopeUrl(raw: string): string | undefined {
  try {
    const url = new URL(raw);
    if (url.protocol !== "https:" || !TELEGRAM_HOSTS.has(url.hostname) || url.username || url.password || url.port) {
      return;
    }
    const parts = url.pathname.slice(1).replace(/\/$/, "").split("/");
    if (parts.length === 2 && parts[0] === "c" && isChannelId(parts[1])) {
      return `https://t.me/c/${parts[1]}`;
    }
  } catch { /* ignore */ }
}

/** Normalizes Telegram links (http->https, www, tg://, trailing punctuation, /s/topic, ?single). */
export function normalizeTelegramUrl(raw: string): string {
  const cleaned = raw.trim().replace(TRAILING_PUNCTUATION, "");
  if (!cleaned) return "";
  try {
    const parsed = new URL(cleaned);
    if (parsed.protocol === "tg:") {
      const host = parsed.hostname.toLowerCase();
      if (host === "resolve") {
        const domain = parsed.searchParams.get("domain") || "";
        const post = parsed.searchParams.get("post") || "";
        const thread = parsed.searchParams.get("thread") || "";
        if (!isTelegramUsername(domain)) return cleaned;
        let path = `/${domain}`;
        if (post && isMessageId(post)) {
          path = thread && isMessageId(thread) ? `/${domain}/${thread}/${post}` : `/${domain}/${post}`;
        }
        const out = new URL(`https://t.me${path}`);
        copyAllowedQuery(parsed, out);
        return out.href;
      }
      if (host === "privatepost") {
        const channel = parsed.searchParams.get("channel") || "";
        const post = parsed.searchParams.get("post") || "";
        const thread = parsed.searchParams.get("thread") || "";
        if (!isChannelId(channel) || !isMessageId(post)) return cleaned;
        const path = thread && isMessageId(thread) ? `/c/${channel}/${thread}/${post}` : `/c/${channel}/${post}`;
        const out = new URL(`https://t.me${path}`);
        copyAllowedQuery(parsed, out);
        return out.href;
      }
      return cleaned;
    }
    const bareHost = parsed.hostname.toLowerCase().replace(/^www\./, "");
    if (!TELEGRAM_HOSTS.has(bareHost)) return cleaned;
    if (parsed.username || parsed.password) return cleaned;
    if ((parsed.protocol === "http:" && (!parsed.port || parsed.port === "80"))
      || (parsed.protocol === "https:" && (!parsed.port || parsed.port === "443"))) {
      parsed.protocol = "https:";
      parsed.port = "";
      parsed.hostname = bareHost;
      parsed.hash = "";
      return parsed.href;
    }
    return cleaned;
  } catch {
    return cleaned;
  }
}

function copyAllowedQuery(source: URL, target: URL) {
  for (const key of ["single", "comment", "thread", "t"]) {
    if (!source.searchParams.has(key)) continue;
    const value = source.searchParams.get(key) || "";
    if (key === "single") {
      target.searchParams.set("single", value === "1" ? "1" : "");
    } else if (key === "t") {
      if (/^[0-9hms:]{1,32}$/i.test(value)) target.searchParams.set("t", value);
    } else if (isMessageId(value)) {
      target.searchParams.set(key, value);
    }
  }
}

function parseTelegramLine(raw: string) {
  const normalized = normalizeTelegramUrl(raw);
  const direct = telegramMessageLink(normalized);
  if (direct && direct.kind !== "copy-message") {
    try {
      const source = new URL(normalized);
      const out = new URL(direct.url);
      if (source.searchParams.has("single")) out.searchParams.set("single", source.searchParams.get("single") || "");
      const t = source.searchParams.get("t");
      if (t && /^[0-9hms:]{1,32}$/i.test(t)) out.searchParams.set("t", t);
      return { kind: direct.kind, url: out.href } as const;
    } catch {
      return direct;
    }
  }
  // Handle /s/{username}/{topic}/{id} which media-page-url.ts skips.
  try {
    const url = new URL(normalized);
    if (url.protocol === "https:" && TELEGRAM_HOSTS.has(url.hostname) && !url.username && !url.password && !url.port) {
      const parts = url.pathname.slice(1).replace(/\/$/, "").split("/");
      if (parts.length === 4 && parts[0] === "s" && isTelegramUsername(parts[1])
        && isMessageId(parts[2]) && isMessageId(parts[3])) {
        const out = new URL(`https://t.me/${parts[1]}/${parts[2]}/${parts[3]}`);
        copyAllowedQuery(url, out);
        return { kind: out.searchParams.has("comment") ? "authorized" : "public", url: out.href } as const;
      }
    }
  } catch { /* fall through */ }
  return direct;
}

export function telegramInput(lines: readonly string[]): TelegramInput | undefined {
  const normalized = lines.map(normalizeTelegramUrl);
  const links = normalized.map(parseTelegramLine);
  if (!links.some(Boolean)) return;
  if (links.length === 1) {
    const link = links[0];
    if (link?.kind === "authorized") return { kind: "authorized", url: link.url };
    const privateChat = privateChatScopeUrl(normalized[0]);
    if (privateChat) return { kind: "authorized", url: privateChat };
    const scope = telegramScopeUrl(normalized[0]);
    if (scope) return { kind: "history", url: scope };
  }
  const messageUrls = links.flatMap(link => link && link.kind !== "copy-message" ? [link.url] : []);
  if (messageUrls.length !== links.length) {
    return { kind: "invalid", message: "请粘贴具体的 Telegram 消息链接。群组或频道主页请单独添加，邀请链接请在 Telegram 中打开。" };
  }
  const urls = [...new Set(messageUrls)];
  if (urls.length > TELEGRAM_MESSAGE_LIMIT) {
    return { kind: "invalid", message: `每次最多解析 ${TELEGRAM_MESSAGE_LIMIT} 条 Telegram 消息，请分批粘贴。` };
  }
  return { kind: "messages", urls };
}

export interface TelegramFile extends TelegramAttachment {
  key: string;
  post: string;
}

export function telegramFiles(posts: readonly TelegramPost[]): TelegramFile[] {
  const seen = new Set<string>();
  return posts.flatMap(post => post.attachments.flatMap((file, index) => {
    if (seen.has(file.url)) return [];
    seen.add(file.url);
    return [{ ...file, key: `${post.url}#${index}`, post: post.url }];
  }));
}

export function mergeTelegramPosts(previous: readonly TelegramPost[], incoming: readonly TelegramPost[]) {
  return [...new Map([...previous, ...incoming].map(post => [post.url, post])).values()];
}
