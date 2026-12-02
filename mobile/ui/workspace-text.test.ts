import { setMobileLocale } from "./locale";
import en from "./locales/workspace.en.json";
import zhCN from "./locales/workspace.zh-CN.json";
import { normalizeSavedFilter } from "./task-filter-model";
import { SORT_LABELS, translateWorkspace, workspaceSourceLabel, workspaceText } from "./workspace-text";

function equal(actual: unknown, expected: unknown, label: string) {
  if (JSON.stringify(actual) !== JSON.stringify(expected)) throw new Error(`${label}: ${actual} !== ${expected}`);
}

const keys = Object.keys(zhCN).sort() as Array<keyof typeof zhCN>;
const slots = (text: string) => (text.match(/\{\w+\}/g) ?? []).sort();
equal(Object.keys(en).sort(), keys, "Catalog keys");
for (const key of keys) {
  equal(slots(en[key]), slots(zhCN[key]), key);
  equal(/\p{Script=Han}/u.test(en[key]), false, key);
}

const legacy = JSON.stringify({ sort: "文件名", sortDirection: "asc", date: "7d", domain: "example.org" });
try {
  setMobileLocale("en");
  const filter = normalizeSavedFilter(legacy);
  equal(filter.sort, "文件名", "Saved sort key");
  equal(filter.sortDirection, "asc", "Saved sort direction");
  equal(filter.date, "7d", "Saved date interval");
  equal(workspaceText(SORT_LABELS[filter.sort]), "File name", "English sort label");
  equal(workspaceSourceLabel("mobile"), "Mobile", "Known source");
  equal(workspaceSourceLabel("unrecognized"), "unrecognized", "Unknown sources follow stored metadata");
  equal(workspaceSourceLabel("__proto__"), "__proto__", "Source labels use catalog own keys");
  equal(translateWorkspace("en", "savedView", { name: "常用筛选" }), "Saved view “常用筛选”", "View name is user data");
} finally {
  setMobileLocale("zh-CN");
}

console.log("Mobile workspace language catalogs and saved identifiers passed.");
