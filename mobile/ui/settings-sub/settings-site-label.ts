import { getMobileLocale } from "../locale";

const englishSiteNames: Readonly<Record<string, string>> = {
  douyin: "Douyin",
  bilibili: "Bilibili",
  weibo: "Weibo",
  xiaohongshu: "RedNote",
  kuaishou: "Kuaishou",
  xigua: "Xigua Video",
  baidupan: "Baidu Netdisk",
  quark: "Quark Drive",
  pan123: "123Pan",
  lanzou: "Lanzou Cloud",
};

export function settingsSiteLabel(key: string, name: string): string {
  return getMobileLocale() === "en" && Object.prototype.hasOwnProperty.call(englishSiteNames, key)
    ? englishSiteNames[key]
    : name;
}
