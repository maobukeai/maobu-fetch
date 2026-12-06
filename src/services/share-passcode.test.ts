import {
  detectCloudSharePlatform,
  extractPassCodeFromText,
  extractPassCodeFromUrl,
  extractShareInfo,
  normalizeShareUrl,
  stripShareUrlTrailingNoise,
} from "./share-passcode";

function assertEqual<T>(actual: T, expected: T, label: string) {
  if (JSON.stringify(actual) !== JSON.stringify(expected)) {
    throw new Error(`${label}: expected ${JSON.stringify(expected)}, got ${JSON.stringify(actual)}`);
  }
}

// 1. 百度网盘多行分享文案与 ?pwd=
const baiduText =
  "通过网盘分享的文件：project-demo.zip\n链接: https://pan.baidu.com/s/1AbCdEfG123 提取码: xy12\n复制这段内容后打开百度网盘手机App";
assertEqual(
  extractShareInfo(baiduText),
  { platform: "baidu", url: "https://pan.baidu.com/s/1AbCdEfG123", passCode: "xy12" },
  "baidu multiline share text"
);
assertEqual(
  extractShareInfo("https://pan.baidu.com/s/1AbCdEfG123?pwd=9k8j"),
  { platform: "baidu", url: "https://pan.baidu.com/s/1AbCdEfG123?pwd=9k8j", passCode: "9k8j" },
  "baidu query pwd"
);

// 2. 夸克网盘（含 hash 内 query 与全角标点）
assertEqual(
  extractShareInfo("我用夸克网盘分享了「资料」，链接：https://pan.quark.cn/s/69ba75a686aa，提取码：ab12"),
  { platform: "quark", url: "https://pan.quark.cn/s/69ba75a686aa", passCode: "ab12" },
  "quark chinese punctuation and passcode"
);
assertEqual(
  extractPassCodeFromUrl("https://pan.quark.cn/s/69ba75a686aa#/list/share?pwd=q1w2"),
  "q1w2",
  "quark hash query pwd"
);

// 3. 蓝奏云（含 ilanzou / lanzo / .cn / .net 与“密码: / 访问码”）
assertEqual(
  extractShareInfo("https://wwx.ilanzou.com/b012345 密码: 1234"),
  { platform: "lanzou", url: "https://wwx.ilanzou.com/b012345", passCode: "1234" },
  "lanzou ilanzou password"
);
assertEqual(
  extractShareInfo("链接：https://wwa.lanzox.cn/ixyz 访问码 ab12"),
  { platform: "lanzou", url: "https://wwa.lanzox.cn/ixyz", passCode: "ab12" },
  "lanzou .cn access code"
);
assertEqual(
  extractShareInfo("https://wwb.lanzouy.net/b0abc?p=a1b2c3"),
  { platform: "lanzou", url: "https://wwb.lanzouy.net/b0abc?p=a1b2c3", passCode: "a1b2c3" },
  "lanzou .net query p"
);

// 4. 123 云盘（含新域名 123685 / 123912 / 123592 与无空格紧贴提取码）
assertEqual(
  extractShareInfo("https://www.123685.com/s/Abcd-Efgh.html提取码:1234"),
  { platform: "pan123", url: "https://www.123685.com/s/Abcd-Efgh.html", passCode: "1234" },
  "123pan stuck passcode suffix"
);
assertEqual(
  extractShareInfo("https://123912.com/s/XyZ-123?SharePwd=8899"),
  { platform: "pan123", url: "https://123912.com/s/XyZ-123?SharePwd=8899", passCode: "8899" },
  "123pan 123912 SharePwd"
);
assertEqual(
  extractShareInfo("分享文件：https://www.123592.com/s/QrS-456\n提取码：qwer"),
  { platform: "pan123", url: "https://www.123592.com/s/QrS-456", passCode: "qwer" },
  "123pan 123592 multiline"
);

// 5. PikPak
assertEqual(
  extractShareInfo("https://mypikpak.com/s/VN_a123bc 访问码：5678"),
  { platform: "pikpak", url: "https://mypikpak.com/s/VN_a123bc", passCode: "5678" },
  "pikpak access code"
);
assertEqual(
  extractShareInfo("https://pikpak.me/s/VN_a123bc?passcode=abcd"),
  { platform: "pikpak", url: "https://pikpak.me/s/VN_a123bc?passcode=abcd", passCode: "abcd" },
  "pikpak.me passcode query"
);

// 6. 边界与防误报：普通 URL 不应从 ?code= 或路径中误抓提取码，保留平衡括号
assertEqual(
  extractPassCodeFromText("https://example.com/oauth?code=123456"),
  undefined,
  "ignore generic oauth code param"
);
assertEqual(
  extractPassCodeFromText("https://example.com/reset_pwd_1234/file.zip"),
  undefined,
  "ignore url path containing pwd"
);
assertEqual(
  extractPassCodeFromText("密码：请私信获取"),
  undefined,
  "ignore non-alphanumeric text after password label"
);
assertEqual(
  stripShareUrlTrailingNoise("https://cdn.example.com/archive(1).zip)"),
  "https://cdn.example.com/archive(1).zip",
  "keep balanced parentheses and trim extra closing paren"
);
assertEqual(
  stripShareUrlTrailingNoise("https://example.com/a.zip（提取码：1234）"),
  "https://example.com/a.zip",
  "strip fullwidth parenthesis and passcode"
);
assertEqual(
  extractShareInfo("https://www.123685.com/s/Abcd-Efgh（提取码：1234）"),
  { platform: "pan123", url: "https://www.123685.com/s/Abcd-Efgh", passCode: "1234" },
  "extract url and passcode inside fullwidth parens"
);
assertEqual(
  normalizeShareUrl("https://example.com/file.zip。"),
  "https://example.com/file.zip",
  "strip trailing CJK period"
);
assertEqual(
  detectCloudSharePlatform("https://example.com/s/1234"),
  undefined,
  "unknown domain returns undefined"
);
assertEqual(
  extractShareInfo("链接: https://pan.baidu.com/s/1AbCdEfG123 解压密码：9999 提取码：ab12"),
  { platform: "baidu", url: "https://pan.baidu.com/s/1AbCdEfG123", passCode: "ab12" },
  "ignore archive password and keep share passcode"
);
assertEqual(
  extractPassCodeFromText("压缩包密码：9999"),
  undefined,
  "archive password alone is ignored"
);

console.log("✔ share-passcode 单元测试全部通过");
