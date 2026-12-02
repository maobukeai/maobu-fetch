import assert from "node:assert/strict";
import { getMobileLocale, setMobileLocale } from "../locale";
import en from "../locales/settings-pages.en.json";
import zhCN from "../locales/settings-pages.zh-CN.json";
import { parseHeadersText, validateCategoryRule } from "./category-templates-model";
import { cleanupRuleLabel, formatSpeedPresetLabel, validateCleanupRuleDraft } from "./rules-model";
import { settingsSiteLabel } from "./settings-site-label";
import { translateSettingsPage, type SettingsPageMessage } from "./settings-sub-text";

const placeholders = (value: string) => [...value.matchAll(/\{(\w+)\}/g)].map(match => match[1]).sort();
assert.deepEqual(Object.keys(en).sort(), Object.keys(zhCN).sort());
for (const key of Object.keys(zhCN) as SettingsPageMessage[]) {
  assert.deepEqual(placeholders(en[key]), placeholders(zhCN[key]), key);
  assert.doesNotMatch(en[key], /\p{Script=Han}/u, key);
}

const previous = getMobileLocale();
const factoryRule = { id: "remove-bracket-site", name: "去除 [站点] 标记" };
const badRule = { name: "", rule_type: "ext", pattern: "mp4", target_directory: "视频" };
try {
  setMobileLocale("en");
  assert.equal(validateCategoryRule(badRule), "Enter a rule name.");
  assert.equal(validateCleanupRuleDraft({ name: "分类", pattern: "" }), "Enter a regex pattern.");
  assert.equal(parseHeadersText("Referer: https://example.org\nBad header").error, "Header on line 2 must be in Key: Value format.");
  assert.deepEqual(parseHeadersText("Referer: https://example.org"), { headers: { Referer: "https://example.org" } });
  assert.equal(formatSpeedPresetLabel(0), "Unlimited");
  assert.equal(cleanupRuleLabel(factoryRule), "Remove [site] tags");
  assert.equal(cleanupRuleLabel({ ...factoryRule, name: "保留这个名字" }), "保留这个名字");
  assert.equal(settingsSiteLabel("douyin", "抖音"), "Douyin");
  assert.equal(settingsSiteLabel("custom", "原站点"), "原站点");
  assert.equal(translateSettingsPage("en", "domainMatch", { name: "站点限速" }), "Matched template “站点限速”.");

  setMobileLocale("zh-CN");
  assert.equal(validateCategoryRule(badRule), "请输入规则名称");
  assert.equal(formatSpeedPresetLabel(0), "不限速");
  assert.equal(cleanupRuleLabel(factoryRule), factoryRule.name);
  assert.equal(settingsSiteLabel("douyin", "抖音"), "抖音");
} finally {
  setMobileLocale(previous);
}

console.log("Mobile settings subpage catalogs and localized validation passed.");
