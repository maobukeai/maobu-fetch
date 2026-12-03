function shareHost(raw: string): string {
  try {
    const url = new URL(raw);
    return ["https:", "http:"].includes(url.protocol) && url.pathname !== "/"
      ? url.hostname.toLowerCase()
      : "";
  } catch {
    return "";
  }
}

const pan123Host = /(?:^|\.)(?:123pan\.(?:com|cn)|123(?:684|685|865|912|952|592)\.com)$/;
const lanzouOfficialHost = /(?:^|\.)(?:i?lanzou[a-z]?|lanzo[a-z]?)\.(?:com|net|cn)$/;
const lanzouAnyHost = /(?:^|\.)(?:i?lanzou[a-z]?|lanzo[a-z]?|baidupan)\.(?:com|net|cn|org|xyz|cc|icu|vip)$/;

export function isLanzouUrl(raw: string): boolean {
  return lanzouAnyHost.test(shareHost(raw));
}

export function isPan123Url(raw: string): boolean {
  try {
    const url = new URL(raw);
    return ["http:", "https:"].includes(url.protocol) && !url.username && !url.password && !url.port
      && url.pathname !== "/" && pan123Host.test(url.hostname.toLowerCase());
  } catch {
    return false;
  }
}

export function pan123SharePassword(raw: string): string | undefined {
  if (!isPan123Url(raw)) return;
  for (const [name, value] of new URL(raw).searchParams) {
    if (value && ["pwd", "p", "passcode", "pass_code", "sharepwd"].includes(name.toLowerCase())) return value;
  }
}

export function baiduEnterpriseSharePage(raw: string): string | undefined {
  const input = raw.trim();
  if (!/^https:\/\/pan\.baidu\.com(?::443)?\//i.test(input)) return;
  try {
    const url = new URL(input);
    const ids = url.searchParams.getAll("surl");
    if (url.pathname === "/apaas/share" && ids.length === 1 && /^[A-Za-z0-9_-]{1,128}$/.test(ids[0])) {
      return url.href;
    }
  } catch {
    return;
  }
}

export function officialCloudSharePage(raw: string): string | undefined {
  try {
    const url = new URL(raw);
    if (url.protocol !== "https:" || url.username || url.password || url.port || url.pathname === "/") return;
    const host = url.hostname.toLowerCase();
    if (["pan.baidu.com", "yun.baidu.com", "pan.quark.cn", "drive.quark.cn", "mypikpak.com",
      "www.mypikpak.com", "mypikpak.net", "www.mypikpak.net", "pikpak.me", "www.pikpak.me"].includes(host) ||
      lanzouOfficialHost.test(host) || pan123Host.test(host)) {
      return url.href;
    }
  } catch {
    return undefined;
  }
}
