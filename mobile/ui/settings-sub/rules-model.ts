import { settingsPageText, translateSettingsPage, type SettingsPageMessage } from "./settings-sub-text";

export interface SiteSession {
  key: string;
  name: string;
  category: "media" | "drive";
  host: string;
  logged_in: boolean;
}

export interface CleanupRule {
  id: string;
  name: string;
  pattern: string;
  replacement: string;
  enabled: boolean;
  priority: number;
}

export interface SpeedPreset {
  kbps: number;
  label: string;
  builtin?: boolean;
}

export const BUILTIN_CLEANUP_RULE_IDS = new Set([
  "remove-bracket-site",
  "remove-chinese-bracket-site",
  "remove-chinese-bracket-promo",
  "remove-paren-quality",
  "remove-square-bracket-quality",
  "remove-media-codec-tags",
  "remove-underscore-site",
  "remove-copy-suffix",
  "collapse-spaces",
  "strip-trailing-spaces",
]);

const BUILTIN_CLEANUP_LABELS = new Map<string, SettingsPageMessage>([
  ["remove-bracket-site", "builtinStripSiteTag"],
  ["remove-chinese-bracket-site", "builtinStripFullWidthSiteTag"],
  ["remove-chinese-bracket-promo", "builtinStripPromoTag"],
  ["remove-paren-quality", "builtinStripParenQuality"],
  ["remove-square-bracket-quality", "builtinStripBracketQuality"],
  ["remove-media-codec-tags", "builtinStripCodec"],
  ["remove-underscore-site", "builtinStripUnderscoreSite"],
  ["remove-hash-tags", "builtinStripHashtag"],
  ["remove-copy-suffix", "builtinStripCopySuffix"],
  ["collapse-spaces", "builtinCollapseSpaces"],
  ["strip-trailing-spaces", "builtinStripTrailingSpaces"],
]);

export function cleanupRuleLabel(rule: Pick<CleanupRule, "id" | "name">): string {
  const key = BUILTIN_CLEANUP_LABELS.get(rule.id);
  return key && rule.name === translateSettingsPage("zh-CN", key) ? settingsPageText(key) : rule.name;
}

export const DEFAULT_SITE_SESSIONS: SiteSession[] = [
  { key: "douyin", name: "抖音", category: "media", host: "www.douyin.com", logged_in: false },
  { key: "tiktok", name: "TikTok", category: "media", host: "www.tiktok.com", logged_in: false },
  { key: "twitter", name: "X / Twitter", category: "media", host: "x.com", logged_in: false },
  { key: "bilibili", name: "哔哩哔哩", category: "media", host: "www.bilibili.com", logged_in: false },
  { key: "youtube", name: "YouTube", category: "media", host: "www.youtube.com", logged_in: false },
  { key: "weibo", name: "微博", category: "media", host: "m.weibo.cn", logged_in: false },
  { key: "xiaohongshu", name: "小红书", category: "media", host: "www.xiaohongshu.com", logged_in: false },
  { key: "kuaishou", name: "快手", category: "media", host: "www.kuaishou.com", logged_in: false },
  { key: "xigua", name: "西瓜视频", category: "media", host: "www.ixigua.com", logged_in: false },
  { key: "baidupan", name: "百度网盘", category: "drive", host: "pan.baidu.com", logged_in: false },
  { key: "quark", name: "夸克网盘", category: "drive", host: "pan.quark.cn", logged_in: false },
  { key: "pikpak", name: "PikPak", category: "drive", host: "mypikpak.com", logged_in: false },
  { key: "pan123", name: "123云盘", category: "drive", host: "www.123684.com", logged_in: false },
  { key: "lanzou", name: "蓝奏云", category: "drive", host: "up.woozooo.com", logged_in: false },
];

const SITE_LOGIN_URLS: Record<string, string> = {
  douyin: "https://www.douyin.com/",
  tiktok: "https://www.tiktok.com/login",
  twitter: "https://x.com/i/flow/login",
  x: "https://x.com/i/flow/login",
  bilibili: "https://www.bilibili.com/",
  youtube: "https://www.youtube.com/",
  weibo: "https://m.weibo.cn/",
  xiaohongshu: "https://www.xiaohongshu.com/",
  kuaishou: "https://www.kuaishou.com/",
  xigua: "https://www.ixigua.com/",
  baidupan: "https://pan.baidu.com/",
  quark: "https://pan.quark.cn/",
  pikpak: "https://mypikpak.com/",
  pan123: "https://www.123684.com/",
  lanzou: "https://up.woozooo.com/",
};

export const BUILTIN_SPEED_PRESETS = [0, 512, 1024, 2048, 5120, 10240] as const;

export const QUICK_RULE_TEMPLATES = [
  { label: "stripAdTag", pattern: "【[^】]{1,24}】", replacement: "" },
  { label: "stripSiteTag", pattern: "\\[[^\\]]{1,24}\\]", replacement: "" },
  { label: "stripPromoWords", pattern: "_(?:无水印|超清|高清|原画)", replacement: "" },
] as const;

export function siteLoginUrl(site: Pick<SiteSession, "key" | "host">): string {
  const mapped = SITE_LOGIN_URLS[site.key.trim().toLowerCase()];
  if (mapped) return mapped;
  const host = site.host.trim().replace(/^https?:\/\//i, "").replace(/\/.*$/, "");
  return host ? `https://${host}/` : "";
}

export function formatSpeedPresetLabel(kbps: number): string {
  if (!Number.isFinite(kbps) || kbps <= 0) return settingsPageText("unlimited");
  if (kbps >= 1024 && kbps % 1024 === 0) return `${kbps / 1024} MB/s`;
  if (kbps >= 1024) return `${(kbps / 1024).toFixed(1)} MB/s`;
  return `${Math.round(kbps)} KB/s`;
}

export function validateCleanupRuleDraft(draft: { name: string; pattern: string }): string | null {
  if (!draft.name.trim()) return settingsPageText("ruleNameMissing");
  const pattern = draft.pattern.trim();
  if (!pattern) return settingsPageText("regexMissing");
  if (pattern.length > 200) return settingsPageText("regexTooLong");
  try {
    new RegExp(pattern, "g");
  } catch {
    return settingsPageText("regexInvalidDetail");
  }
  return null;
}

export function previewCleanupFilename(input: string, rules: CleanupRule[]): string {
  const trimmed = input.trim();
  if (!trimmed) return "";
  const dot = trimmed.lastIndexOf(".");
  const hasExt = dot > 0 && dot < trimmed.length - 1;
  let stem = hasExt ? trimmed.slice(0, dot) : trimmed;
  const ext = hasExt ? trimmed.slice(dot) : "";
  const ordered = [...rules].filter(r => r.enabled).sort((a, b) => a.priority - b.priority);
  for (const rule of ordered) {
    try {
      const re = new RegExp(rule.pattern, "g");
      stem = stem.replace(re, rule.replacement);
    } catch {
      // Skip unsupported Rust-only regex features during JS preview.
    }
  }
  stem = stem.replace(/\s{2,}/g, " ").trim();
  return (stem || (hasExt ? trimmed.slice(0, dot) : trimmed)) + ext;
}
