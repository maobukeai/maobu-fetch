// 媒体平台域名表（纯函数）。
//
// background.js 的 Cookie 自动同步与 popup.js 打开时的同步共用这一份表；
// 此前两处各复制一份，新增平台时容易漏改（P1-7 修复）。

/// 已知媒体平台域名 → 归一化基域。Cookie 按基域同步给桌面端凭证库。
export const MEDIA_DOMAIN_ALIASES = new Map([
  ["iesdouyin.com", "douyin.com"],
  ["douyinliving.com", "douyin.com"],
  ["amemv.com", "douyin.com"],
  ["weibo.cn", "weibo.com"],
  ["x.com", "twitter.com"],
  ["mypikpak.net", "mypikpak.com"],
  ["drive.quark.cn", "pan.quark.cn"],
  ["quark.cn", "pan.quark.cn"],
  ["yun.baidu.com", "pan.baidu.com"],
  ["baidu.com", "pan.baidu.com"],
  ["123pan.cn", "123pan.com"],
  ["123684.com", "123pan.com"],
  ["123685.com", "123pan.com"],
  ["123865.com", "123pan.com"],
  ["123912.com", "123pan.com"],
  ["123952.com", "123pan.com"],
  ["123592.com", "123pan.com"],
  ["lanzou.com", "lanzoux.com"],
  ["lanzoui.com", "lanzoux.com"],
  ["lanzouy.com", "lanzoux.com"],
  ["lanzouv.com", "lanzoux.com"],
  ["lanzoup.com", "lanzoux.com"],
  ["lanzouq.com", "lanzoux.com"],
  ["lanzouw.com", "lanzoux.com"],
  ["lanzoul.com", "lanzoux.com"],
  ["lanzouo.com", "lanzoux.com"],
  ["lanzoum.com", "lanzoux.com"],
  ["lanzoun.com", "lanzoux.com"],
  ["ilanzou.com", "lanzoux.com"],
  ["ilanzou.cn", "lanzoux.com"],
  ["rednote.com", "xiaohongshu.com"],
  ["redbook.com", "xiaohongshu.com"],
  ["gifshow.com", "kuaishou.com"],
  ["kwai.com", "kuaishou.com"],
  ["chenzhongtech.com", "kuaishou.com"],
]);

export const MEDIA_SYNC_DOMAINS = [
  "douyin.com",
  "iesdouyin.com",
  "douyinliving.com",
  "amemv.com",
  "tiktok.com",
  "bilibili.com",
  "weibo.com",
  "weibo.cn",
  "youtube.com",
  "twitter.com",
  "x.com",
  "xiaohongshu.com",
  "rednote.com",
  "redbook.com",
  "kuaishou.com",
  "gifshow.com",
  "kwai.com",
  "chenzhongtech.com",
  "ixigua.com",
  "mypikpak.com",
  "mypikpak.net",
  "pan.quark.cn",
  "drive.quark.cn",
  "quark.cn",
  "pan.baidu.com",
  "yun.baidu.com",
  "baidu.com",
  "123pan.com",
  "123pan.cn",
  "123684.com",
  "123685.com",
  "123865.com",
  "123912.com",
  "123952.com",
  "123592.com",
  "lanzoux.com",
  "lanzou.com",
  "lanzoui.com",
  "lanzouy.com",
  "lanzouv.com",
  "lanzoup.com",
  "lanzouq.com",
  "lanzouw.com",
  "lanzoul.com",
  "lanzouo.com",
  "lanzoum.com",
  "lanzoun.com",
  "ilanzou.com",
  "ilanzou.cn",
];

/// 判断 hostname 是否属于已知媒体平台；命中返回归一化基域，否则返回 null。
/// 匹配规则与接管规则的 host 匹配一致：精确等于或子域（`.example.com`）。
/// `extraDomains`：用户在扩展选项中自定义追加的同步域名（options 维护）。
export function matchMediaDomain(hostname, extraDomains = []) {
  const host = String(hostname || "").trim().toLowerCase().replace(/\.$/, "");
  if (!host) return null;
  const extras = Array.isArray(extraDomains) ? extraDomains : [];
  for (const domain of [...MEDIA_SYNC_DOMAINS, ...extras]) {
    const rule = String(domain || "").trim().toLowerCase().replace(/\.$/, "");
    if (!rule) continue;
    if (host === rule || host.endsWith(`.${rule}`)) {
      return MEDIA_DOMAIN_ALIASES.get(rule) || rule;
    }
  }
  return null;
}
