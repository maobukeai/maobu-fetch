import {
  classifyPlatformCategory,
  computeUpdatePercent,
  FALLBACK_PLATFORMS,
  filterCompatibilityByCategory,
  formatCheckedTime,
  formatEngineSummary,
  formatReleaseDate,
  formatReleaseNotesLines,
  formatShortSha256,
  isSafeReleaseUrl,
  isValidSha256,
  mergeCompatibilityItem,
  mobileCompatibilityBadge,
  platformLabel,
  platformNotes,
  RELEASES_PAGE_URL,
  resolveReleasePageUrl,
} from "./update-model";
import { getMobileLocale, mobileText, setMobileLocale } from "../locale";
import en from "../locales/en.json";
import zhCN from "../locales/zh-CN.json";
import {
  DEFAULT_SITE_SESSIONS,
  formatSpeedPresetLabel,
  previewCleanupFilename,
  siteLoginUrl,
  validateCleanupRuleDraft,
} from "../settings-sub/rules-model";
import {
  formatHeadersText,
  parseHeadersText,
  validateCategoryRule,
  validateTaskTemplate,
} from "../settings-sub/category-templates-model";

function assert(cond: unknown, msg: string) {
  if (!cond) throw new Error(`Assertion failed: ${msg}`);
}
function eq(a: unknown, b: unknown, msg: string) {
  if (a !== b) throw new Error(`Assertion failed: ${msg}\n  actual:   ${String(a)}\n  expected: ${String(b)}`);
}

// 1. SHA-256 validation & short formatting
const validSha = "30da553eaf26fe1fb4017a0050dbddc90c96b59d79d99df799e2f0e9c306eedd";
assert(isValidSha256(validSha), "valid 64-hex sha256 passes");
assert(isValidSha256(validSha.toUpperCase()), "uppercase 64-hex sha256 passes");
assert(!isValidSha256("abc123"), "short sha256 rejected");
assert(!isValidSha256("z".repeat(64)), "non-hex sha256 rejected");
assert(!isValidSha256(""), "empty sha256 rejected");
eq(formatShortSha256(validSha), "30da553eaf26…f0e9c306eedd", "short sha256 keeps 12 head/tail chars");

// 2. Release URL whitelist & fallback
assert(isSafeReleaseUrl("https://github.com/maobukeai/maobu-fetch/releases/tag/v0.10.30"), "official release URL allowed");
assert(!isSafeReleaseUrl("http://github.com/maobukeai/maobu-fetch/releases"), "http downgraded release URL rejected");
assert(!isSafeReleaseUrl("https://evil.example/maobukeai/maobu-fetch/releases"), "non-github host rejected");
assert(!isSafeReleaseUrl("https://github.com/other/repo/releases"), "other github repo rejected");
assert(!isSafeReleaseUrl("javascript:alert(1)"), "javascript scheme rejected");
eq(
  resolveReleasePageUrl({
    current_version: "0.10.29",
    has_update: true,
    latest: { version: "0.10.30", html_url: "https://evil.example/phish" },
  }),
  RELEASES_PAGE_URL,
  "unsafe html_url falls back to official releases page",
);
eq(
  resolveReleasePageUrl({
    current_version: "0.10.29",
    has_update: true,
    latest: { version: "0.10.30", html_url: "https://github.com/maobukeai/maobu-fetch/releases/tag/v0.10.30" },
  }),
  "https://github.com/maobukeai/maobu-fetch/releases/tag/v0.10.30",
  "safe html_url is preserved",
);

// 3. Progress percentage & date/time formatting
eq(computeUpdatePercent({ downloaded: 50, total: 200 }), 25, "percent computed from downloaded/total");
eq(computeUpdatePercent({ downloaded: 0, total: 0, percent: 87.6 }), 88, "explicit percent field honored");
eq(computeUpdatePercent({ downloaded: 300, total: 100 }), 100, "percent clamped to 100");
eq(computeUpdatePercent(null), 0, "null progress returns 0");
eq(formatReleaseDate("2026-11-29T08:00:00Z"), "2026-11-29", "ISO date normalized to YYYY-MM-DD");
eq(formatCheckedTime(0), "尚未检查", "zero timestamp formats as unchecked");
assert(formatCheckedTime(1795920000).startsWith("2026-"), "unix seconds timestamp formatted");
eq(formatReleaseNotesLines("line 1\r\n\r\n  line 2  \n").length, 2, "release notes splits non-empty lines");
const htmlNotes = formatReleaseNotesLines("<h1>猫步下载器 v0.10.43</h1><p>欢迎使用 <strong>v0.10.43</strong>！</p><ul><li>修复超长文件名</li></ul>");
eq(htmlNotes.length, 3, "HTML release notes splits into clean lines");
eq(htmlNotes[0], "猫步下载器 v0.10.43", "HTML heading stripped");
eq(htmlNotes[1], "欢迎使用 v0.10.43！", "HTML paragraph and strong stripped");
eq(htmlNotes[2], "- 修复超长文件名", "HTML list item normalized");
const mdNotes = formatReleaseNotesLines("## 更新\n---\n- **重点** 修复 `os error 36`\n| :--- | :--- |");
eq(mdNotes.length, 2, "Markdown hr and table separator skipped");
eq(mdNotes[0], "更新", "Markdown heading stripped");
eq(mdNotes[1], "- 重点 修复 os error 36", "Markdown bold and code stripped");

// 4. 15-platform category classification & filtering
eq(FALLBACK_PLATFORMS.length, 15, "fallback matrix covers all 15 platforms");
eq(filterCompatibilityByCategory(FALLBACK_PLATFORMS, "media").length, 10, "10 media/social platforms");
eq(filterCompatibilityByCategory(FALLBACK_PLATFORMS, "drive").length, 5, "5 cloud drive platforms");
eq(classifyPlatformCategory("baidupan"), "drive", "baidupan classified as drive");
eq(classifyPlatformCategory("telegram"), "media", "telegram classified as media");
eq(platformLabel("xiaohongshu"), "小红书", "platform label localized");

// 5. Site sessions & login URLs (zero plaintext cookies)
eq(DEFAULT_SITE_SESSIONS.length, 12, "default session list covers 12 mainstream login sites");
eq(DEFAULT_SITE_SESSIONS.filter(s => s.category === "media").length, 8, "8 media/social login sites");
eq(DEFAULT_SITE_SESSIONS.filter(s => s.category === "drive").length, 4, "4 cloud drive login sites including pan123");
eq(siteLoginUrl({ key: "twitter", host: "x.com" }), "https://x.com/i/flow/login", "twitter login URL mapped");
eq(siteLoginUrl({ key: "custom", host: "example.com" }), "https://example.com/", "unknown key falls back to https host");

// 6. Cleanup rules validation, preview, and speed preset formatting
eq(validateCleanupRuleDraft({ name: "", pattern: "a" }), "请输入规则名称", "empty name rejected");
eq(validateCleanupRuleDraft({ name: "x", pattern: "" }), "请输入匹配正则模式", "empty pattern rejected");
assert(validateCleanupRuleDraft({ name: "bad", pattern: "[unclosed" }) !== null, "invalid regex rejected");
eq(validateCleanupRuleDraft({ name: "ok", pattern: "【[^】]+】" }), null, "valid rule accepted");
eq(
  previewCleanupFilename("【首发】[site.cc] 示例视频_无水印.mp4", [
    { id: "r1", name: "a", pattern: "【[^】]+】", replacement: "", enabled: true, priority: 10 },
    { id: "r2", name: "b", pattern: "\\[[^\\]]+\\]", replacement: "", enabled: true, priority: 20 },
    { id: "r3", name: "c", pattern: "_无水印", replacement: "", enabled: true, priority: 30 },
    { id: "r4", name: "disabled", pattern: "示例", replacement: "X", enabled: false, priority: 40 },
  ]),
  "示例视频.mp4",
  "enabled cleanup rules apply in priority order preserving extension",
);
eq(formatSpeedPresetLabel(0), "不限速", "0 kbps formats as unlimited");
eq(formatSpeedPresetLabel(512), "512 KB/s", "sub-MB formats as KB/s");
eq(formatSpeedPresetLabel(5120), "5 MB/s", "exact MB formats cleanly");

// 7. Category rules & task templates validation
eq(validateCategoryRule({ name: "视频", rule_type: "ext", pattern: "mp4,mkv", target_directory: "视频" }), null, "valid category rule");
assert(validateCategoryRule({ name: "坏目录", rule_type: "ext", pattern: "mp4", target_directory: "../evil" }) !== null, "path traversal dir rejected");
assert(validateCategoryRule({ name: "坏正则", rule_type: "regex", pattern: "[bad", target_directory: "视频" }) !== null, "invalid category regex rejected");
const goodTpl = validateTaskTemplate({ name: "高速 16 路", connections: 16, speed_limit_kbps: 0, headersText: "Referer: https://example.com/\nUser-Agent: Maobu" });
eq(goodTpl.error, null, "valid template accepted");
eq(goodTpl.headers?.Referer, "https://example.com/", "template headers parsed");
eq(formatHeadersText(goodTpl.headers), "Referer: https://example.com/\nUser-Agent: Maobu", "template headers formatted");
assert(validateTaskTemplate({ name: "非法连接", connections: 3, speed_limit_kbps: 0, headersText: "" }).error !== null, "non-power-of-two connections rejected");
assert(parseHeadersText("InvalidHeaderWithoutColon").error !== undefined, "malformed header rejected");

// 8. Live platform compatibility merge update
const merged = mergeCompatibilityItem(FALLBACK_PLATFORMS, {
  platform: "douyin",
  level: "verified",
  notes: "实测通过",
  last_tested_at: "2026-11-29",
  verification: {
    app_version: "0.10.29",
    tool_version: "builtin",
    sample: "本地真实下载完成",
    scope: "download",
    result: "passed",
  },
});
eq(merged.length, FALLBACK_PLATFORMS.length, "merge replaces existing platform without duplicating");
eq(merged.find(i => i.platform === "douyin")?.last_tested_at, "2026-11-29", "merged platform retains latest verification date");

const localeKeys = Object.keys(zhCN).sort() as Array<keyof typeof zhCN>;
eq(JSON.stringify(Object.keys(en).sort()), JSON.stringify(localeKeys), "mobile catalogs have the same keys");
for (const key of localeKeys) {
  assert(en[key].trim(), `English value is present for ${key}`);
  assert(!/\p{Script=Han}/u.test(en[key]), `English value contains no Han characters for ${key}`);
  const placeholders = (value: string) => (value.match(/\{\w+\}/g) || []).sort().join();
  eq(placeholders(en[key]), placeholders(zhCN[key]), `matching placeholders for ${key}`);
}
eq(getMobileLocale(), "zh-CN", "Android starts in Simplified Chinese");
eq(mobileText("update.newVersion", { version: "0.10.30" }), "发现新版本 v0.10.30", "default update title");

const evidence = {
  platform: "quark", level: "verified", last_tested_at: "2025-01-01",
  verification: { app_version: "0.10.29", tool_version: "builtin", sample: "sample", scope: "merge", result: "passed" },
};
const previousBadge = mobileCompatibilityBadge(evidence, "0.10.29");
eq(previousBadge.label, "仅音视频合并通过", "Chinese badge preserves evidence scope");
try {
  setMobileLocale("en");
  eq(mobileText("about.back"), "Back to settings", "About accessibility label changes locale");
  eq(mobileText("update.newVersion", { version: "0.10.30" }), "Version v0.10.30 is available", "English update title");
  eq(formatCheckedTime(0), "Never checked", "unchecked status follows English");
  eq(formatEngineSummary({ version: "0.10.29", abi: "arm64-v8a", engines: ["原生 HLS/DASH/FLV 混流"] }),
    "Native HLS/DASH/FLV muxing", "native engine label localized");
  eq(platformLabel(" 123pan "), "123 Cloud Drive", "platform alias picks the localized name");
  eq(platformNotes({ platform: "quark", level: "experimental" }), "Direct links for Quark Drive share files", "known fallback capability localized");
  eq(platformNotes({ platform: "quark", level: "experimental", notes: "测试报告" }), "测试报告", "source report retained verbatim");
  const englishBadge = mobileCompatibilityBadge(evidence, "0.10.29");
  eq(englishBadge.label, "Verified only: Audio/video muxing", "English badge preserves evidence scope");
  eq(englishBadge.color, previousBadge.color, "translation does not change evidence classification");
  eq(mobileCompatibilityBadge(evidence, "0.10.30").label, "Past sample passed", "previous-version evidence remains historical");
  setMobileLocale("unsupported-locale");
  eq(mobileText("common.close"), "关闭", "unsupported locale falls back to Simplified Chinese");
} finally {
  setMobileLocale("zh-CN");
}

console.log("Mobile about/update & rules-subpage unit tests passed!");
