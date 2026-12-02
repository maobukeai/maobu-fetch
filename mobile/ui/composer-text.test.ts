import { composerHeaders, mobilePriorities } from "./composer-options";
import { ComposerError } from "./composer-text";
import { createMobileMessages } from "./locale";
import { parsePageFileLinks } from "./page-file-links";
import en from "./locales/composer.en.json";
import zhCN from "./locales/composer.zh-CN.json";

function equal(actual: unknown, expected: unknown, detail: string) {
  if (actual !== expected) throw new Error(`${detail}: expected ${expected}, received ${actual}`);
}

const keys = Object.keys(zhCN).sort() as Array<keyof typeof zhCN>;
equal(keys.join(), Object.keys(en).sort().join(), "Composer catalog keys match");
for (const key of keys) {
  equal(Boolean(en[key].trim()), true, `English value for ${key}`);
  equal(/\p{Script=Han}/u.test(en[key]), false, `English value has no Chinese characters for ${key}`);
  const params = (value: string) => (value.match(/\{\w+\}/g) || []).sort().join();
  equal(params(en[key]), params(zhCN[key]), `Composer placeholders match for ${key}`);
}

const { translate } = createMobileMessages(zhCN, en);
const invalidHeader = new ComposerError("error.headerLine", { name: "Referer" });
equal(invalidHeader.message, "Referer 请求头必须为一行，且不能超过 4096 字节", "Runtime error stays actionable in Chinese");
equal(invalidHeader.localized((key, values) => translate("en", key, values)),
  "The Referer header must fit on one line and be at most 4096 bytes", "English validation preserves header name");
const origin = "https://example.test/source";
try {
  composerHeaders(origin, origin, { Cookie: "synthetic\nvalue" });
  throw new Error("Expected a header validation error");
} catch (error) {
  equal(error instanceof ComposerError && error.key, "error.headerLine", "Invalid header uses the same error key");
  equal(String(error).includes("synthetic"), false, "Error excludes header contents");
}
equal(composerHeaders(origin, "https://other.test/file", { Cookie: "synthetic" }), undefined, "Headers remain scoped to origin");
equal(mobilePriorities.map(option => option.value).join(), "-1,0,1", "Priority keeps the same numeric values");

const filename = "示例.mp4";
const magnet = "magnet:?xt=urn:btih:" + "1".repeat(40);
const selected = parsePageFileLinks({ links: [`https://example.test/${encodeURIComponent(filename)}`, magnet] });
equal(selected.links[0]?.name, filename, "Actual link filenames retain their original language");
equal(selected.links[1]?.url, magnet, "The magnetic link passed to Composer stays intact");
equal(selected.links[1]?.name, "", "The magnet placeholder is resolved by the view");
equal(translate("zh-CN", "page.magnetName"), "磁力链接", "Default magnet placeholder");
equal(translate("en", "page.magnetName"), "Magnet link", "English magnet placeholder");

console.log("Mobile composer and picker localization tests passed.");
