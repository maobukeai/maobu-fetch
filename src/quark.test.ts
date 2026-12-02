/**
 * 夸克网盘解析单元测试（quark.ts）。
 *
 * 覆盖：URL 格式识别、提取码解析（query/文本）、分享 ID 提取。
 * 遵循项目零外部测试框架规范（AGENTS.md §8），通过 `npx tsx src/quark.test.ts` 运行。
 */

import { mockIPC } from "@tauri-apps/api/mocks";
import { inspectQuarkShare, isQuarkUrl, parseQuarkUrl, quarkDirectHeaders, QUARK_API_HOST, resolveQuarkFile } from "./services/quark";

function assertEqual<T>(actual: T, expected: T, message: string): void {
  if (actual !== expected) {
    throw new Error(
      `${message}: expected ${JSON.stringify(expected)}, got ${JSON.stringify(
        actual
      )}`
    );
  }
}

function assertTrue(value: unknown, message: string): void {
  if (!value) {
    throw new Error(message);
  }
}

// 1. isQuarkUrl 测试
console.log("▶ 测试 isQuarkUrl...");
assertEqual(isQuarkUrl("https://pan.quark.cn/s/69ba75a686aa#/list/share"), true, "标准分享链接");
assertEqual(isQuarkUrl("http://quark.cn/s/abc123xyz"), true, "短域名分享链接");
assertEqual(isQuarkUrl("https://drive.quark.cn/s/test_id"), true, "drive 子域名");
assertEqual(isQuarkUrl("https://mypikpak.com/s/abc"), false, "非夸克链接");
assertEqual(isQuarkUrl("https://example.com/s/123"), false, "普通 URL");
assertEqual(isQuarkUrl(""), false, "空字符串");
console.log("✔ isQuarkUrl 测试通过");

// 2. parseQuarkUrl 测试
console.log("▶ 测试 parseQuarkUrl...");
const res1 = parseQuarkUrl("https://pan.quark.cn/s/69ba75a686aa#/list/share");
assertTrue(res1 !== null, "res1 非空");
if (res1) {
  assertEqual(res1.pwdId, "69ba75a686aa", "提取 pwdId");
  assertEqual(res1.passCode, undefined, "无提取码");
}

const res2 = parseQuarkUrl("https://pan.quark.cn/s/69ba75a686aa?pwd=abcd");
assertTrue(res2 !== null, "res2 非空");
if (res2) {
  assertEqual(res2.pwdId, "69ba75a686aa", "提取 pwdId");
  assertEqual(res2.passCode, "abcd", "提取 passCode");
}

const res3 = parseQuarkUrl("链接：https://pan.quark.cn/s/xyz987 提取码：1234 复制这段内容后打开夸克");
assertTrue(res3 !== null, "res3 非空");
if (res3) {
  assertEqual(res3.pwdId, "xyz987", "从文本中提取 pwdId");
  assertEqual(res3.passCode, "1234", "从文本中提取 passCode");
}
console.log("✔ parseQuarkUrl 测试通过");
assertEqual(quarkDirectHeaders(QUARK_API_HOST + "/file", "test=value").Cookie, "test=value", "同源直链认证");
assertEqual(quarkDirectHeaders("https://cdn.example.test/file", "test=value").Cookie, undefined, "外域直链不携带分享凭证");

const originalFetch = globalThis.fetch;
const originalWindow = Object.getOwnPropertyDescriptor(globalThis, "window");
Object.defineProperty(globalThis, "window", { value: {}, configurable: true });
const requests: string[] = [];
let savedIds = ["saved-selected-fid"];
globalThis.fetch = async (input, init) => {
  const path = new URL(String(input)).pathname;
  requests.push(path);
  if (path.endsWith("/download")) {
    const payload = JSON.parse(String(init?.body));
    if (payload.fids[0] === "listed-fid") return Response.json({ code: 23018 });
    assertEqual(payload.fids[0], "saved-selected-fid", "下载此轮转存任务返回的文件");
    return Response.json({ data: { download_url: "https://cdn.example.test/file" } });
  }
  if (path.endsWith("/save")) return Response.json({ data: { task_id: "transfer-id" } });
  if (path.endsWith("/task")) {
    return Response.json({ data: { status: 2, save_as: { save_as_top_fids: savedIds } } });
  }
  throw new Error(`不应请求 ${path}`);
};
try {
  const resolve = (consent?: boolean) =>
    resolveQuarkFile("share-id", "listed-fid", "file-token", "share-token", "sid=synthetic", consent);
  const denied = await resolve().then(() => "", (error: Error) => error.message);
  assertTrue(denied.includes("可勾选"), "免转存受限时提示用户选择");
  assertEqual(requests.length, 1, "默认只尝试直链，不写入网盘");
  await resolve("true" as unknown as boolean).then(
    () => { throw new Error("文本标记不得授权转存"); },
    (error: Error) => assertTrue(error.message.includes("可勾选"), "仅接受明确的布尔确认")
  );
  assertEqual(requests.length, 2, "文本标记也只尝试直链");

  requests.length = 0;
  const allowed = await resolve(true);
  assertEqual(allowed.url, "https://cdn.example.test/file", "确认后下载正确副本");
  assertEqual(requests.filter(path => path.endsWith("/save")).length, 1, "仅转存一次");

  requests.length = 0;
  savedIds = ["unknown-one", "unknown-two"];
  const ambiguous = await resolve(true).then(() => "", (error: Error) => error.message);
  assertTrue(ambiguous.includes("未返回所选文件的转存编号"), "含多个副本时明确失败");
  assertEqual(requests.filter(path => path.endsWith("/download")).length, 1, "含多个副本时停止下载且不遍历个人文件");

  const cloudRefresh = { platform: "quark", share_id: "share-id", file_id: "listed-fid", quark: { expected_size: 12 } };
  mockIPC((command, args) => {
    if (command === "quark_inspect_share") {
      return {
        pwdId: "share-id", title: "测试分享", passCodeRequired: false, totalSize: 12, fileCount: 1, folderCount: 0,
        stoken: "fixture-token",
        files: [{ id: "listed-fid", name: "测试文件", kind: "drive#file", size: 12, path: "测试文件", shareFidToken: "fixture-file-token" }],
      };
    }
    if (command === "quark_resolve_file") {
      const payload = args as Record<string, unknown>;
      assertEqual(payload.shareFidToken, "fixture-file-token", "转交所选文件的原生凭证");
      assertEqual(payload.trackRefresh, true, "为分享任务请求续传来源");
      assertEqual(payload.passCode, "test", "转交经过选择流程的提取码");
      assertEqual(payload.expectedSize, 12, "转交已选择文件的大小");
      return { url: "https://cdn.example.test/file", headers: {}, cloudRefresh };
    }
    throw new Error(`不应调用 ${command}`);
  });
  const share = await inspectQuarkShare("https://pan.quark.cn/s/share-id?pwd=test");
  assertEqual(share.pwd_id, "share-id", "桌面列表的分享编号");
  assertEqual(share.files[0].share_fid_token, "fixture-file-token", "桌面列表的文件令牌");
  const direct = await resolveQuarkFile(share.pwd_id, share.files[0].id, share.files[0].share_fid_token,
    share.stoken, undefined, false, { passCode: "test", expectedSize: share.files[0].size });
  assertEqual(direct.cloudRefresh, cloudRefresh, "保留 Rust 返回的换链元数据");
} finally {
  globalThis.fetch = originalFetch;
  if (originalWindow) Object.defineProperty(globalThis, "window", originalWindow);
  else Reflect.deleteProperty(globalThis, "window");
}
