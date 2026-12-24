import { normalizeXPostUrl, xPostId } from "./fxembed";

export { normalizeXPostUrl };

export function isXMirrorUrl(input: string): boolean {
  try {
    const url = new URL(input);
    if (!["http:", "https:"].includes(url.protocol) || url.username || url.password || url.port) return false;
    return /^(?:(?:www|mobile|m|d|dl|g|c)\.)?(?:fxtwitter|vxtwitter|fixupx|fixvx|twittpr)\.com$/.test(url.hostname)
      && !!xPostId(input);
  } catch {
    return false;
  }
}

export function normalizeMediaPageUrl(input: string): string {
  return normalizeXPostUrl(input) ?? input;
}

/** 只识别抖音的具体作品页与分享短链；CDN 文件和其他域名继续普通下载。 */
export function isDouyinMediaPage(input: string): boolean {
  try {
    const url = new URL(input);
    if (url.protocol !== "https:" && url.protocol !== "http:") return false;
    const host = url.hostname.toLowerCase();
    if (host === "v.douyin.com") return true;
    if (host === "live.douyin.com" || host === "douyinliving.com" || host.endsWith(".douyinliving.com") || host === "webcast.amemv.com") {
      return /^\/(?:[a-zA-Z0-9_-]+|webcast\/reflow\/[a-zA-Z0-9_-]+)(?:\/|$)/.test(url.pathname);
    }
    if (["douyin.com", "www.douyin.com", "m.douyin.com"].includes(host)) {
      return /^\/(?:share\/)?(?:video|note|slides)\/\d+(?:\/|$)/.test(url.pathname)
        || /^\d+$/.test(url.searchParams.get("modal_id") ?? "")
        || /^\d+$/.test(url.searchParams.get("aweme_id") ?? "")
        || /^\d+$/.test(url.searchParams.get("item_id") ?? "")
        || /^\d+$/.test(url.searchParams.get("vid") ?? "");
    }
    if (host === "open.douyin.com") {
      return url.pathname === "/player/video" && /^\d+$/.test(url.searchParams.get("vid") ?? "");
    }
    return ["iesdouyin.com", "www.iesdouyin.com"].includes(host)
      && /^\/share\/(?:video|note|slides)\/\d+(?:\/|$)/.test(url.pathname);
  } catch {
    return false;
  }
}

export function isKuaishouMediaPage(input: string): boolean {
  try {
    const url = new URL(input);
    if (!["http:", "https:"].includes(url.protocol) || url.username || url.password || url.port) return false;
    const host = url.hostname.toLowerCase();
    if (/^kph[a-z0-9]{5}\.m\.chenzhongtech\.com$/.test(host))
      return /^\/fw\/photo\/[a-zA-Z0-9_-]{5,64}\/?$/.test(url.pathname);
    if (!["kuaishou.com", "www.kuaishou.com", "m.kuaishou.com", "v.kuaishou.com",
      "gifshow.com", "www.gifshow.com", "m.gifshow.com",
      "kwai.com", "www.kwai.com",
      "chenzhongtech.com", "v.m.chenzhongtech.com"].includes(host)) return false;
    return /^\/(?:short-video|fw\/photo)\/[a-zA-Z0-9_-]{5,64}\/?$/.test(url.pathname)
      || /^\/f\/[a-zA-Z0-9_-]+\/?$/.test(url.pathname)
      || host === "v.kuaishou.com" && /^\/[a-zA-Z0-9_-]+\/?$/.test(url.pathname);
  } catch {
    return false;
  }
}

export function isWeiboPublicMediaPage(input: string): boolean {
  try {
    const url = new URL(input);
    if (url.protocol !== "https:" || url.username || url.password || url.port || url.hash) return false;
    const host = url.hostname.toLowerCase();
    if (["m.weibo.cn", "weibo.cn", "www.weibo.cn"].includes(host)) {
      return /^\/(?:status|detail)\/[0-9A-Za-z]{1,20}\/?$/.test(url.pathname);
    }
    return ["weibo.com", "www.weibo.com"].includes(host)
      && (
        /^\/\d{1,20}\/[0-9A-Za-z]{1,20}\/?$/.test(url.pathname)
        || /^\/(?:status|detail)\/[0-9A-Za-z]{1,20}\/?$/.test(url.pathname)
      );
  } catch {
    return false;
  }
}

export function isWeiboVideoPage(input: string): boolean {
  try {
    const url = new URL(input);
    if (!["http:", "https:"].includes(url.protocol) || url.username || url.password || url.port || url.hash) return false;
    const host = url.hostname.toLowerCase();
    if (host === "t.cn") return /^\/[0-9A-Za-z]{4,20}\/?$/.test(url.pathname);
    if (url.protocol !== "https:") return false;
    if (host === "video.weibo.com") return /^\/show(?:\/|$)/.test(url.pathname);
    return ["weibo.com", "www.weibo.com"].includes(host)
      && /^\/tv\/show\/[0-9A-Za-z:_-]+\/?$/.test(url.pathname);
  } catch {
    return false;
  }
}

export function isTikTokMediaPage(input: string): boolean {
  try {
    const url = new URL(input);
    if (!["http:", "https:"].includes(url.protocol) || url.username || url.password || url.port) return false;
    const host = url.hostname.toLowerCase();
    if (["vm.tiktok.com", "vt.tiktok.com"].includes(host)) {
      return /^\/[a-zA-Z0-9_-]+\/?$/.test(url.pathname);
    }
    if (!["tiktok.com", "www.tiktok.com", "m.tiktok.com"].includes(host)) return false;
    return /^\/@[^/]+\/(?:video|photo)\/\d+(?:\/|$)/.test(url.pathname)
      || /^\/t\/[a-zA-Z0-9_-]+\/?$/.test(url.pathname)
      || /^\/v\/\d+(?:\.html)?\/?$/.test(url.pathname);
  } catch {
    return false;
  }
}

export function isXiguaMediaPage(input: string): boolean {
  try {
    const url = new URL(input);
    if (!["http:", "https:"].includes(url.protocol) || url.username || url.password || url.port) return false;
    const host = url.hostname.toLowerCase();
    if (host === "v.ixigua.com") return /^\/[a-zA-Z0-9_-]+\/?$/.test(url.pathname);
    if (!["ixigua.com", "www.ixigua.com", "m.ixigua.com"].includes(host)) return false;
    return /^\/(?:video\/|group\/|i)?\d{10,}(?:\/|$)/.test(url.pathname);
  } catch {
    return false;
  }
}

export type TelegramMessageLink =
  | { kind: "public" | "authorized"; url: string }
  | { kind: "copy-message" };

function isTelegramUsername(value: string): boolean {
  return /^[A-Za-z][A-Za-z0-9_]{0,31}$/.test(value)
    && !/^(?:addemoji|addlist|addstickers|auth|c|contact|invoice|joinchat|login|proxy|s|share|socks)$/i.test(value);
}

export function telegramScopeUrl(input: string): string | undefined {
  try {
    const url = new URL(input);
    if (!["t.me", "telegram.me", "telegram.dog"].includes(url.hostname)
        || url.protocol !== "https:" || url.username || url.password || url.port) return;
    const parts = url.pathname.slice(1).replace(/\/$/, "").split("/");
    const username = parts.length === 1 ? parts[0] : parts.length === 2 && parts[0] === "s" ? parts[1] : "";
    if (isTelegramUsername(username)) return `https://t.me/s/${username}`;
  } catch { /* Not a supported Telegram group or channel link. */ }
}

/** Telegram invite, channel and bot links never enter the media downloader. */
export function telegramMessageLink(input: string): TelegramMessageLink | undefined {
  try {
    const url = new URL(input);
    if (!["t.me", "telegram.me", "telegram.dog"].includes(url.hostname)) return;
    if (url.protocol !== "https:" || url.username || url.password || url.port) return { kind: "copy-message" };
    const parts = url.pathname.slice(1).replace(/\/$/, "").split("/");
    const messageId = (value: string) => /^\d{1,10}$/.test(value) && Number(value) > 0 && Number(value) <= 2_147_483_647;
    const channelId = (value: string) => /^\d{1,19}$/.test(value) && BigInt(value) > 0n && BigInt(value) <= 9_223_372_036_854_775_807n;
    const privateMessage = parts[0] === "c" && (parts.length === 3 || parts.length === 4)
      && channelId(parts[1]) && parts.slice(2).every(messageId);
    const publicParts = parts[0] === "s" ? parts.slice(1) : parts;
    const publicMessage = (publicParts.length === 2 || parts[0] !== "s" && publicParts.length === 3)
      && isTelegramUsername(publicParts[0]) && publicParts.slice(1).every(messageId);
    if (!privateMessage && !publicMessage) return { kind: "copy-message" };

    const canonical = new URL(`https://t.me/${(privateMessage ? parts : publicParts).join("/")}`);
    for (const key of ["comment", "thread"]) {
      const values = url.searchParams.getAll(key);
      if (values.length > 1 || values.length === 1 && !messageId(values[0])) return { kind: "copy-message" };
      if (values.length) canonical.searchParams.set(key, values[0]);
    }
    return { kind: privateMessage || canonical.searchParams.has("comment") ? "authorized" : "public", url: canonical.href };
  } catch {
    return undefined;
  }
}

export function isBilibiliMediaPage(input: string): boolean {
  try {
    const url = new URL(input);
    if (!["http:", "https:"].includes(url.protocol) || url.username || url.password || url.port) return false;
    if (["b23.tv", "bili2233.cn"].includes(url.hostname)) return /^\/(?:[0-9A-Za-z_-]+)\/?$/.test(url.pathname);
    if (url.protocol !== "https:") return false;
    if (url.hostname === "live.bilibili.com") return /^\/\d+\/?$/.test(url.pathname);
    if (!["bilibili.com", "www.bilibili.com", "m.bilibili.com"].includes(url.hostname)) return false;
    return /^\/(?:zh-(?:Hans|Hant)\/)?video\/(?:BV[0-9A-Za-z]{10}|av\d+)\/?$/.test(url.pathname)
      || /^\/bangumi\/play\/(?:ep|ss)\d+\/?$/.test(url.pathname);
  } catch {
    return false;
  }
}

/** 帖子路径和官方分享短链在提交前进入媒体选择。 */
export function isXiaohongshuMediaPage(input: string): boolean {
  try {
    const url = new URL(input);
    if (!["http:", "https:"].includes(url.protocol) || url.username || url.password || url.port) return false;
    if (["xhslink.com", "www.xhslink.com", "xhslink.cn", "www.xhslink.cn"].includes(url.hostname))
      return /^\/(?:[ao]\/)?[a-zA-Z0-9_-]+\/?$/.test(url.pathname);
    const domestic = ["www.xiaohongshu.com", "xiaohongshu.com"].includes(url.hostname);
    const international = ["www.rednote.com", "rednote.com", "www.redbook.com", "redbook.com"].includes(url.hostname);
    const path = international ? url.pathname.replace(/^\/[a-z]{2}(?:-[a-zA-Z]{2})?(?=\/)/, "") : url.pathname;
    return (domestic || international)
      && /^\/(?:explore|discovery\/item|user\/profile\/[^/]+)\/[a-zA-Z0-9_-]{1,96}\/?$/.test(path);
  } catch {
    return false;
  }
}

export function xiaohongshuMediaReferer(address: string): string {
  try {
    const url = new URL(address);
    if (url.protocol === "https:" && !url.port && !url.username && !url.password
        && (url.hostname === "rednotecdn.com" || url.hostname.endsWith(".rednotecdn.com"))) {
      return "https://www.rednote.com/";
    }
  } catch { /* The download engine rejects invalid addresses. */ }
  return "https://www.xiaohongshu.com/";
}

/** A selected gallery file or episode may be hosted on a separate CDN. */
export function sameOriginHeaders(source: string, target: string, headers: Record<string,string>) {
  try {
    const page = new URL(source);
    const direct = new URL(target);
    if (page.protocol === "https:" && page.origin === direct.origin) return headers;
    if (page.protocol === "http:" && page.origin === direct.origin) return headers;
  } catch { /* Invalid links will be rejected when the task is created. */ }
  return {};
}
