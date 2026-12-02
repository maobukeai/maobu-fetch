import { getMobileLocale, setMobileLocale } from "./locale";
import en from "./locales/settings-en.json";
import zhCN from "./locales/settings-zh-CN.json";
import { settingsText, translateSettings } from "./settings-text";

const placeholders = (message: string) => [...message.matchAll(/\{(\w+)\}/g)].map(match => match[1]).sort();
function equal(actual: unknown, expected: unknown, label = "message") {
  if (JSON.stringify(actual) !== JSON.stringify(expected)) throw new Error(`${label}: ${actual} !== ${expected}`);
}

equal(Object.keys(en).sort(), Object.keys(zhCN).sort(), "catalog keys");
for (const key of Object.keys(zhCN) as Array<keyof typeof zhCN>) {
  equal(placeholders(en[key]), placeholders(zhCN[key]), key);
  equal(/\p{Script=Han}/u.test(en[key]), false, key);
}

equal(translateSettings("en", "taskListExported", { count: 2, skipped: ", 1 skipped" }), "Exported task list (2 tasks, 1 skipped)");
equal(translateSettings("zh-CN", "taskListExported", { count: 2, skipped: "，跳过 1 项" }), "已导出任务清单（2 项，跳过 1 项）");
equal(translateSettings("en", "folderChanged", { folder: "存档/测试" }), "Download folder changed to 存档/测试");

const previous = getMobileLocale();
try {
  setMobileLocale("en");
  equal(settingsText("mediaSystem"), "Default apps on this device");
  setMobileLocale("unknown");
  equal(settingsText("mediaSystem"), "系统默认应用");
} finally {
  setMobileLocale(previous);
}

console.log("Mobile settings catalogs and formatting checks passed.");
