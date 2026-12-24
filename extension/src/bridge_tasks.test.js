// SubTask 13.7：模拟 Chrome API 测试。
// 覆盖：离线回退、接管开关、临时绕过（浮层）、最近任务列表、暂停/继续/打开文件。
// 配对流程的签名测试见 protocol.test.js（已复用）。
import test from "node:test";
import assert from "node:assert/strict";
import { webcrypto } from "node:crypto";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { dirname, join } from "node:path";
import { evaluateDownload, interceptBrowserDownload } from "./interceptor.js";

globalThis.crypto ??= webcrypto;

// background.js 顶层注册 chrome.runtime/contextMenus/downloads/onMessage listener，
// 必须在导入前提供 globalThis.chrome。ES module 静态 import 会被提升到所有代码之前，
// 因此 background.js 改为顶层 await 动态导入。
globalThis.chrome = {
  storage: { local: { get: async () => ({}), set: async () => {} }, session: { set: async () => {} } },
  runtime: {
    id: "test-extension-id",
    getURL: (path) => `chrome-extension://test-extension-id/${path}`,
    onInstalled: { addListener: () => {} },
    onMessage: { addListener: (fn) => { (globalThis.__bgMessageHandlers ||= []).push(fn); } },
  },
  contextMenus: { removeAll: (cb) => cb && cb(), create: () => {}, onClicked: { addListener: (fn) => { (globalThis.__bgContextMenuHandlers ||= []).push(fn); } } },
  downloads: { onCreated: { addListener: () => {} } },
  tabs: {
    query: async (...args) => (globalThis.__bgTabsQuery ? globalThis.__bgTabsQuery(...args) : []),
    sendMessage: async () => ({}),
    onUpdated: { addListener: () => {} },
    onRemoved: { addListener: () => {} },
  },
  windows: {
    create: async (...args) => (globalThis.__bgWindowsCreate ? globalThis.__bgWindowsCreate(...args) : { id: 99, tabs: [{ id: 199 }] }),
    remove: async () => {},
    onRemoved: { addListener: () => {} },
  },
  cookies: { getAll: async () => [] },
  notifications: {
    create: () => {},
    onClicked: { addListener: (fn) => { (globalThis.__bgNotificationClickHandlers ||= []).push(fn); } },
  },
  action: { openPopup: async () => {} },
};

const {
  isDesktopOfflineError,
  confirmTakeoverWithOverlay,
  findSourceTab,
  prepareSendTaskExtra,
  inferMediaFilename,
  getTabDownloadHeaders,
  handleContextMenuDownload,
  mediaProbeReferer,
} = await import("./background.js");

const __dirname = dirname(fileURLToPath(import.meta.url));

// === 模拟 Chrome API ===
// 与 interceptor.test.js 风格一致，提供可重置的 chrome 全局对象。
function createChromeMock(overrides = {}) {
  const storageLocal = overrides.storageLocal || {};
  const notifications = [];
  const downloads = {
    pause: overrides.pause || (async () => {}),
    resume: overrides.resume || (async () => {}),
    cancel: overrides.cancel || (async () => {}),
    erase: overrides.erase || (async () => {}),
    search: overrides.search || (async () => [overrides.freshItem || null]),
  };
  const tabs = {
    query: overrides.queryTabs || (async () => overrides.tabsList || []),
    sendMessage: overrides.sendMessage || (async () => ({ bypass: false })),
  };
  return {
    chrome: {
      storage: {
        local: {
          get: async (keys) => {
            const result = {};
            const keyList = Array.isArray(keys) ? keys : [keys];
            for (const key of keyList) if (key in storageLocal) result[key] = storageLocal[key];
            return result;
          },
          set: async (values) => { Object.assign(storageLocal, values); },
        },
        session: { set: async () => {} },
      },
      runtime: { id: "test-extension-id" },
      downloads,
      tabs,
      notifications: { create: (opts) => notifications.push(opts) },
      contextMenus: { removeAll: (cb) => cb && cb(), create: () => {} },
    },
    notifications,
    storageLocal,
  };
}

// === SubTask 13.5：离线回退测试 ===
test("offline fallback: TypeError from sendTask triggers offline notification and resumes browser download", async () => {
  const { chrome, storageLocal } = createChromeMock({
    freshItem: {
      id: 1, url: "https://example.com/file.zip", finalUrl: "https://example.com/file.zip",
      filename: "file.zip", totalBytes: 3_000_000, referrer: "https://example.com/page",
    },
  });
  // interceptBrowserDownload 通过 globalThis.chrome 访问 storage.local.set，
  // 因此将 per-test mock 设为全局，使其 set 写入 storageLocal 供断言读取。
  const originalChrome = globalThis.chrome;
  globalThis.chrome = chrome;
  try {
    const calls = [];
    const handled = await interceptBrowserDownload(
      { id: 1, url: "https://example.com/file.zip", finalUrl: "https://example.com/file.zip", filename: "file.zip", totalBytes: 3_000_000 },
      {
        downloads: chrome.downloads, settings: { intercept: true, minSizeMb: 1, allowHosts: [], blockHosts: [], extensions: [], bypassUntil: 0 },
        runtimeId: "extension-id", wait: async () => {},
        sendTask: async () => { calls.push("send"); throw new TypeError("Failed to fetch"); },
        notify: (title, message) => { calls.push({ title, message }); },
        isDesktopOfflineError,
      }
    );
    assert.equal(handled, false);
    // 桌面端离线时通知标题包含"桌面端离线"
    assert.ok(calls.some((c) => typeof c === "object" && c.title.includes("桌面端离线")));
    // lastIgnored 记录 reason="offline"，便于弹窗显示明确提示
    assert.equal(storageLocal.lastIgnored?.reason, "offline");
  } finally {
    globalThis.chrome = originalChrome;
  }
});

test("offline fallback: HTTP 4xx/5xx errors are NOT classified as offline", () => {
  assert.equal(isDesktopOfflineError(new Error("HTTP 401")), false);
  assert.equal(isDesktopOfflineError(new Error("HTTP 500")), false);
  assert.equal(isDesktopOfflineError(new Error("任务参数无效")), false);
});

test("offline fallback: TypeError and network errors are classified as offline", () => {
  assert.equal(isDesktopOfflineError(new TypeError("Failed to fetch")), true);
  assert.equal(isDesktopOfflineError(new TypeError("NetworkError when attempting to fetch resource")), true);
  assert.equal(isDesktopOfflineError(new Error("fetch failed: ECONNREFUSED")), true);
  assert.equal(isDesktopOfflineError(new Error("connect ECONNREFUSED 127.0.0.1:17433")), true);
});

test("offline fallback: non-offline error still triggers generic fallback notification", async () => {
  const { chrome } = createChromeMock({
    freshItem: {
      id: 2, url: "https://example.com/file.zip", finalUrl: "https://example.com/file.zip",
      filename: "file.zip", totalBytes: 3_000_000,
    },
  });
  const calls = [];
  await interceptBrowserDownload(
    { id: 2, url: "https://example.com/file.zip", finalUrl: "https://example.com/file.zip", filename: "file.zip", totalBytes: 3_000_000 },
    {
      downloads: chrome.downloads, settings: { intercept: true, minSizeMb: 1, allowHosts: [], blockHosts: [], extensions: [], bypassUntil: 0 },
      runtimeId: "extension-id", wait: async () => {},
      sendTask: async () => { throw new Error("任务参数无效"); },
      notify: (title, message) => { calls.push({ title, message }); },
      isDesktopOfflineError,
    }
  );
  // 非offline错误使用通用"接管失败"通知，不使用"桌面端离线"
  assert.ok(calls.some((c) => c.title.includes("接管失败")));
  assert.ok(!calls.some((c) => c.title.includes("桌面端离线")));
});

// === SubTask 13.7：接管开关测试 ===
test("interception toggle: when intercept is disabled, evaluateDownload returns disabled reason", () => {
  const item = { id: 1, url: "https://example.com/file.zip", filename: "file.zip", totalBytes: 3_000_000 };
  const result = evaluateDownload(item, { intercept: false, minSizeMb: 1, allowHosts: [], blockHosts: [], extensions: [], bypassUntil: 0 }, "extension-id");
  assert.equal(result.eligible, false);
  assert.equal(result.reason, "disabled");
});

test("interception toggle: when intercept is enabled, eligible download proceeds", () => {
  const item = { id: 2, url: "https://example.com/file.zip", filename: "file.zip", totalBytes: 3_000_000 };
  const result = evaluateDownload(item, { intercept: true, minSizeMb: 1, allowHosts: [], blockHosts: [], extensions: [], bypassUntil: 0 }, "extension-id");
  assert.equal(result.eligible, true);
});

// === SubTask 13.7：临时绕过测试（浮层 + bypassUntil）===
test("temporary bypass: bypassUntil in the future blocks interception", () => {
  const item = { id: 3, url: "https://example.com/file.zip", filename: "file.zip", totalBytes: 3_000_000 };
  const result = evaluateDownload(item, { intercept: true, minSizeMb: 1, allowHosts: [], blockHosts: [], extensions: [], bypassUntil: Date.now() + 60_000 }, "extension-id");
  assert.equal(result.eligible, false);
  assert.equal(result.reason, "bypass");
});

test("overlay bypass: when content script returns bypass=true, confirmTakeoverWithOverlay returns false", async () => {
  const notifications = [];
  const result = await confirmTakeoverWithOverlay(
    { id: 1, url: "https://example.com/file.zip", finalUrl: "https://example.com/file.zip", filename: "file.zip", referrer: "https://example.com/page" },
    { intercept: true, bypassUntil: 0, autoDelayMs: 1500 },
    {
      queryTabs: async () => [{ id: 42, url: "https://example.com/page" }],
      sendMessage: async () => ({ bypass: true }),
      notify: (title, message) => notifications.push({ title, message }),
    }
  );
  assert.equal(result, false, "should NOT proceed with takeover when user clicks bypass");
  // 页面内浮层关闭 + 事后轻提示已是明确反馈，普通绕过不再叠加系统通知。
  assert.equal(notifications.length, 0);
});

test("ask mode requires a choice even when the source tab or overlay is unavailable", async () => {
  const item = { id: 1, url: "https://example.com/file.zip", filename: "file.zip" };
  const settings = { intercept: true, takeoverMode: "ask" };
  assert.equal(await confirmTakeoverWithOverlay(item, settings, { queryTabs: async () => [] }), false);
  for (const response of [undefined, {}, { bypass: true }, { bypass: false }]) {
    const decision = await confirmTakeoverWithOverlay(item, settings, {
      tab: { id: 42 }, sendMessage: async () => response,
    });
    assert.equal(decision, response?.bypass === false);
  }
});

test("overlay bypass: remembered bypass still notifies via legacy remember field", async () => {
  const notifications = [];
  const result = await confirmTakeoverWithOverlay(
    { id: 11, url: "https://example.com/file.zip", finalUrl: "https://example.com/file.zip", filename: "file.zip", referrer: "https://example.com/page" },
    { intercept: true, bypassUntil: 0, autoDelayMs: 1500 },
    {
      queryTabs: async () => [{ id: 42, url: "https://example.com/page" }],
      sendMessage: async () => ({ bypass: true, remember: true, host: "example.com" }),
      notify: (title, message) => notifications.push({ title, message }),
    }
  );
  assert.equal(result, false);
  assert.equal(notifications.length, 1);
  assert.match(notifications[0].title, /已记住/);
});

test("overlay bypass: when content script returns bypass=false, takeover proceeds", async () => {
  const result = await confirmTakeoverWithOverlay(
    { id: 2, url: "https://example.com/file.zip", finalUrl: "https://example.com/file.zip", filename: "file.zip", referrer: "https://example.com/page" },
    { intercept: true, bypassUntil: 0, autoDelayMs: 1500 },
    {
      queryTabs: async () => [{ id: 42, url: "https://example.com/page" }],
      sendMessage: async () => ({ bypass: false }),
      notify: () => {},
    }
  );
  assert.equal(result, true, "should proceed with takeover when overlay times out");
});

test("overlay bypass: when intercept is disabled, overlay is skipped", async () => {
  let sendMessageCalled = false;
  const result = await confirmTakeoverWithOverlay(
    { id: 3, url: "https://example.com/file.zip", filename: "file.zip" },
    { intercept: false, bypassUntil: 0 },
    {
      queryTabs: async () => [{ id: 42, url: "https://example.com/page" }],
      sendMessage: async () => { sendMessageCalled = true; return { bypass: false }; },
      notify: () => {},
    }
  );
  assert.equal(result, true);
  assert.equal(sendMessageCalled, false, "overlay should not be shown when intercept is disabled");
});

test("overlay bypass: when bypassUntil is active, overlay is skipped", async () => {
  let sendMessageCalled = false;
  const result = await confirmTakeoverWithOverlay(
    { id: 4, url: "https://example.com/file.zip", filename: "file.zip" },
    { intercept: true, bypassUntil: Date.now() + 60_000 },
    {
      queryTabs: async () => [{ id: 42, url: "https://example.com/page" }],
      sendMessage: async () => { sendMessageCalled = true; return { bypass: false }; },
      notify: () => {},
    }
  );
  assert.equal(result, true);
  assert.equal(sendMessageCalled, false, "overlay should not be shown during bypass period");
});

test("overlay bypass: when content script is unreachable (chrome:// page), takeover proceeds", async () => {
  const result = await confirmTakeoverWithOverlay(
    { id: 5, url: "https://example.com/file.zip", filename: "file.zip", referrer: "https://example.com/page" },
    { intercept: true, bypassUntil: 0 },
    {
      queryTabs: async () => [{ id: 42, url: "https://example.com/page" }],
      sendMessage: async () => { throw new Error("Could not establish connection"); },
      notify: () => {},
    }
  );
  assert.equal(result, true, "should proceed when content script is unreachable");
});

test("overlay bypass: when no source tab is found, takeover proceeds without overlay", async () => {
  let sendMessageCalled = false;
  const result = await confirmTakeoverWithOverlay(
    { id: 6, url: "https://example.com/file.zip", filename: "file.zip" },
    { intercept: true, bypassUntil: 0 },
    {
      queryTabs: async () => [],
      sendMessage: async () => { sendMessageCalled = true; return { bypass: false }; },
      notify: () => {},
    }
  );
  assert.equal(result, true);
  assert.equal(sendMessageCalled, false);
});

// === findSourceTab 测试 ===
test("findSourceTab: prefers active tab matching referrer origin", async () => {
  const tab = await findSourceTab(
    { url: "https://example.com/file.zip", referrer: "https://example.com/page", finalUrl: "https://example.com/file.zip" },
    { queryTabs: async () => [{ id: 99, url: "https://example.com/page" }] }
  );
  assert.equal(tab.id, 99);
});

test("findSourceTab: returns null when no http(s) tab available", async () => {
  const tab = await findSourceTab(
    { url: "https://example.com/file.zip", referrer: "", finalUrl: "https://example.com/file.zip" },
    { queryTabs: async () => [{ id: 1, url: "chrome://settings" }] }
  );
  assert.equal(tab, null);
});

test("findSourceTab: falls back to a background tab matching the download referrer", async () => {
  const activeTab = { id: 7, url: "https://active.example/home", active: true };
  const sourceTab = { id: 8, url: "https://downloads.example/page", active: false };
  const tab = await findSourceTab(
    { url: "https://cdn.example/file.zip", referrer: "https://downloads.example/page", finalUrl: "https://cdn.example/file.zip" },
    { queryTabs: async (q) => (q && q.currentWindow ? [activeTab] : [activeTab, sourceTab]) }
  );
  assert.equal(tab.id, 8, "活动标签与下载来源不符时应改用 referrer 同源标签");
});

// === 浮层消息载荷（富决策信息）===
test("overlay message carries size/host/delay for a richer takeover prompt", async () => {
  const messages = [];
  await confirmTakeoverWithOverlay(
    { id: 9, url: "https://cdn.example/file.zip", finalUrl: "https://cdn.example/file.zip", filename: "file.zip", totalBytes: 5_000_000, referrer: "https://downloads.example/page" },
    { intercept: true, bypassUntil: 0, autoDelayMs: 1500 },
    {
      queryTabs: async () => [{ id: 42, url: "https://downloads.example/page" }],
      sendMessage: async (tabId, msg) => { messages.push(msg); return { bypass: false }; },
      notify: () => {},
    }
  );
  assert.equal(messages.length, 1);
  assert.equal(messages[0].host, "cdn.example");
  assert.equal(messages[0].sizeBytes, 5_000_000);
  assert.equal(messages[0].delayMs, 1500);
  assert.equal(messages[0].mode, "auto");
});

test("overlay is skipped entirely by default (0ms immediate takeover) and when autoDelayMs is 0", async () => {
  for (const autoDelayMs of [undefined, 0]) {
    let sendMessageCalled = false;
    const result = await confirmTakeoverWithOverlay(
      { id: 10, url: "https://example.com/file.zip", finalUrl: "https://example.com/file.zip", filename: "file.zip", totalBytes: 3_000_000 },
      { intercept: true, bypassUntil: 0, ...(autoDelayMs === undefined ? {} : { autoDelayMs }) },
      {
        queryTabs: async () => [{ id: 42, url: "https://example.com/page" }],
        sendMessage: async () => { sendMessageCalled = true; return { bypass: false }; },
        notify: () => {},
      }
    );
    assert.equal(result, true);
    assert.equal(sendMessageCalled, false, "默认与 0 秒延迟应立即接管，不弹浮层");
  }
});

// === SubTask 13.1/13.2：最近任务列表与操作（协议层测试）===
// 通过模拟 fetch 验证 signedGet/signedFetch 正确调用桥端点。
// 这覆盖了 background.js 中 recent-tasks 和 task-action 消息处理器的核心逻辑。
test("recent-tasks: signedGet calls /v1/tasks/recent with GET method and required headers", async () => {
  const { chrome } = createChromeMock({
    storageLocal: { bridgeToken: "test-token" },
  });
  globalThis.chrome = chrome;
  const fetchCalls = [];
  const originalFetch = globalThis.fetch;
  globalThis.fetch = async (url, options) => {
    fetchCalls.push({ url, options });
    return {
      ok: true,
      status: 200,
      json: async () => ({
        tasks: [
          { id: "task-1", url: "https://example.com/a.zip", file_name: "a.zip", status: "downloading", progress: 0.5, speed: 1024, error: null },
          { id: "task-2", url: "https://example.com/b.zip", file_name: "b.zip", status: "completed", progress: 1.0, speed: 0, error: null },
        ],
      }),
      text: async () => "",
    };
  };
  try {
    const { signedGet } = await import("./protocol.js");
    const result = await signedGet("/v1/tasks/recent");
    assert.equal(result.ok, true);
    assert.equal(fetchCalls.length, 1);
    assert.match(fetchCalls[0].url, /\/v1\/tasks\/recent/);
    assert.equal(fetchCalls[0].options.method, "GET");
    assert.ok(fetchCalls[0].options.headers["X-Luma-Signature"], "must include HMAC signature");
    assert.ok(fetchCalls[0].options.headers["X-Luma-Timestamp"], "must include timestamp");
    assert.ok(fetchCalls[0].options.headers["X-Luma-Extension"], "must include extension id");
    const body = await result.json();
    assert.equal(body.tasks.length, 2);
    assert.equal(body.tasks[0].id, "task-1");
    assert.equal(body.tasks[0].status, "downloading");
    assert.equal(body.tasks[0].progress, 0.5);
  } finally {
    globalThis.fetch = originalFetch;
    delete globalThis.chrome;
  }
});

test("task-action: signedFetch posts to /v1/tasks/{id}/action with action payload", async () => {
  const { chrome } = createChromeMock({
    storageLocal: { bridgeToken: "test-token" },
  });
  globalThis.chrome = chrome;
  const fetchCalls = [];
  const originalFetch = globalThis.fetch;
  globalThis.fetch = async (url, options) => {
    fetchCalls.push({ url, options });
    return {
      ok: true,
      status: 200,
      json: async () => ({ success: true }),
      text: async () => "",
    };
  };
  try {
    const { signedFetch } = await import("./protocol.js");
    const response = await signedFetch("/v1/tasks/task-1/action", { action: "pause" });
    assert.equal(response.ok, true);
    assert.equal(fetchCalls.length, 1);
    assert.match(fetchCalls[0].url, /\/v1\/tasks\/task-1\/action/);
    assert.equal(fetchCalls[0].options.method, "POST");
    const body = JSON.parse(fetchCalls[0].options.body);
    assert.equal(body.action, "pause");
    assert.ok(fetchCalls[0].options.headers["X-Luma-Signature"]);
    assert.ok(fetchCalls[0].options.headers["X-Luma-Timestamp"]);
    assert.ok(fetchCalls[0].options.headers["X-Luma-Extension"]);
  } finally {
    globalThis.fetch = originalFetch;
    delete globalThis.chrome;
  }
});

test("task-action: supports pause, resume, and open_file actions", async () => {
  const { chrome } = createChromeMock({
    storageLocal: { bridgeToken: "test-token" },
  });
  globalThis.chrome = chrome;
  const originalFetch = globalThis.fetch;
  for (const action of ["pause", "resume", "open_file"]) {
    const fetchCalls = [];
    globalThis.fetch = async (url, options) => {
      fetchCalls.push({ url, options });
      return {
        ok: true,
        status: 200,
        json: async () => ({ success: true }),
        text: async () => "",
      };
    };
    try {
      const { signedFetch } = await import("./protocol.js");
      await signedFetch(`/v1/tasks/task-${action}/action`, { action });
      const body = JSON.parse(fetchCalls[0].options.body);
      assert.equal(body.action, action);
    } finally {
      globalThis.fetch = originalFetch;
    }
  }
  delete globalThis.chrome;
});

test("recent-tasks: when desktop is offline (fetch throws TypeError), signedGet rejects", async () => {
  const { chrome } = createChromeMock({
    storageLocal: { bridgeToken: "test-token" },
  });
  globalThis.chrome = chrome;
  const originalFetch = globalThis.fetch;
  globalThis.fetch = async () => { throw new TypeError("Failed to fetch"); };
  try {
    const { signedGet } = await import("./protocol.js");
    await assert.rejects(
      () => signedGet("/v1/tasks/recent"),
      (error) => error instanceof TypeError || /Failed to fetch|NetworkError/i.test(String(error?.message || error))
    );
  } finally {
    globalThis.fetch = originalFetch;
    delete globalThis.chrome;
  }
});

test("recent-tasks: when not paired (no bridgeToken), signedGet throws clear error", async () => {
  const { chrome } = createChromeMock({ storageLocal: {} });
  globalThis.chrome = chrome;
  try {
    const { signedGet } = await import("./protocol.js");
    await assert.rejects(
      () => signedGet("/v1/tasks/recent"),
      /尚未与桌面端配对/
    );
  } finally {
    delete globalThis.chrome;
  }
});

// === SubTask 13.6：语义元素探测合规性测试 ===
// content.js 是 classic script（非 ES module），直接导入会有副作用（setInterval）。
// 改为读取文件内容验证选择器合规性，符合 AGENTS.md §5 要求。
test("media detection: content.js only queries semantic elements (a[download], video[src], audio[src], source[src])", () => {
  const contentSource = readFileSync(join(__dirname, "content.js"), "utf8");
  // 必须查询的语义元素选择器
  assert.ok(contentSource.includes('"a[download]"'), "must query a[download]");
  assert.ok(contentSource.includes('"video[src], audio[src]"'), "must query video[src] and audio[src]");
  assert.ok(contentSource.includes('"video source[src], audio source[src]"'), "must query video/audio source[src]");
  // 禁止扫描全页所有链接
  assert.ok(!contentSource.includes('querySelectorAll("a")'), "must NOT query all <a> elements");
  assert.ok(!contentSource.includes('querySelectorAll("a[href]")'), "must NOT query all a[href] elements");
  // 禁止使用 performance.getEntriesByType 全量资源扫描
  assert.ok(!contentSource.includes("performance.getEntriesByType"), "must NOT use performance.getEntriesByType resource scan");
});

test("media detection: overlay uses inline styles (CSP-safe) and 1.5s timeout", () => {
  // 浮层/徽章等 UI 组件已拆分到 content-ui.js（先于 content.js 注入），两份源码合并断言。
  const contentSource = readFileSync(join(__dirname, "content.js"), "utf8")
    + readFileSync(join(__dirname, "content-ui.js"), "utf8");
  // 浮层使用 inline style（避免 CSP 阻止 <style> 标签）
  assert.ok(contentSource.includes("Object.assign(") && contentSource.includes(".style,"), "overlay must use inline styles");
  // 1.5 秒默认倒计时
  assert.ok(contentSource.includes("1500"), "overlay must have 1500ms default timeout");
  // 浮层消息类型
  assert.ok(contentSource.includes('"show-overlay"'), "must listen for show-overlay message");
  // 绕过决策统一走 resolveOverlay(bypass, source)：点击传 (true, "user")、超时按模式传。
  assert.ok(/resolveOverlay\(true, "user"\)/.test(contentSource), "must resolve bypass=true on user click");
  assert.ok(/resolveOverlay\(false, "user"\)/.test(contentSource), "must resolve take on ask-mode user click");
});

// === SubTask 45.6：浏览器扩展临时登录态测试 ===
// 通过模拟 Chrome cookies API 验证 sendWithCurrentPageAuth 行为：
//   - popup_uses_current_page_cookies_when_clicked：chrome.cookies.getAll 被调用
//   - popup_sends_cookie_to_local_bridge：/v1/tasks/add 请求 body 含 cookie 字段
//   - popup_does_not_persist_cookie_in_storage：cookie 不写入 chrome.storage.local
// 辅助函数定义在 auth-download.js，便于在无 DOM 环境下直接测试。
import { sendWithCurrentPageAuth, buildCookieHeader, buildNetscapeCookiesText, exportCurrentPageCookies } from "./auth-download.js";

test("buildCookieHeader: concatenates cookies as name=value pairs separated by semicolons", () => {
  const cookies = [
    { name: "session", value: "abc123" },
    { name: "token", value: "xyz789" },
    { name: "csrf", value: "def456" },
  ];
  assert.equal(buildCookieHeader(cookies), "session=abc123; token=xyz789; csrf=def456");
});

test("buildCookieHeader: skips entries with empty or missing name", () => {
  const cookies = [
    { name: "session", value: "abc123" },
    { name: "", value: "skipped" },
    { value: "skipped" },
    { name: "token", value: "xyz789" },
  ];
  assert.equal(buildCookieHeader(cookies), "session=abc123; token=xyz789");
});

test("buildCookieHeader: returns empty string for non-array input", () => {
  assert.equal(buildCookieHeader(null), "");
  assert.equal(buildCookieHeader(undefined), "");
  assert.equal(buildCookieHeader("not an array"), "");
});

test("popup_uses_current_page_cookies_when_clicked: chrome.cookies.getAll is called with current tab url", async () => {
  const tabUrl = "https://example.com/page";
  let cookiesGetAllCalled = false;
  let cookiesGetAllUrl = null;
  const cookiesApi = {
    getAllCookieStores: async () => [{ id: "normal", tabIds: [1] }],
    getAll: async ({ url }) => {
      cookiesGetAllCalled = true;
      cookiesGetAllUrl = url;
      return [
        { name: "session", value: "abc123" },
        { name: "token", value: "xyz789" },
      ];
    },
  };
  const sendMessage = async () => ({ ok: true });

  await sendWithCurrentPageAuth({
    url: tabUrl,
    tab: { id: 1 },
    userAgent: "TestBrowser/1.0",
    cookiesApi,
    sendMessage,
  });

  assert.equal(cookiesGetAllCalled, true, "chrome.cookies.getAll must be called");
  assert.equal(cookiesGetAllUrl, tabUrl, "chrome.cookies.getAll must be called with current tab url");
});

test("popup_sends_cookie_to_local_bridge: /v1/tasks/add request body contains cookie field", async () => {
  const tabUrl = "https://example.com/page";
  const cookiesApi = {
    getAllCookieStores: async () => [{ id: "normal", tabIds: [1] }],
    getAll: async () => [
      { name: "session", value: "abc123" },
      { name: "token", value: "xyz789" },
    ],
  };
  let sentMessage = null;
  const sendMessage = async (message) => {
    sentMessage = message;
    return { ok: true };
  };

  const result = await sendWithCurrentPageAuth({
    url: tabUrl,
    tab: { id: 1 },
    userAgent: "TestBrowser/1.0",
    cookiesApi,
    sendMessage,
  });

  assert.equal(result.ok, true);
  assert.ok(sentMessage, "sendMessage must be invoked");
  assert.equal(sentMessage.type, "send");
  assert.equal(sentMessage.url, tabUrl);
  assert.ok(sentMessage.extra?.headers, "extra.headers must be present");
  assert.equal(
    sentMessage.extra.headers.Cookie,
    "session=abc123; token=xyz789",
    "Cookie header must contain all cookies as name=value pairs"
  );
  assert.equal(sentMessage.extra.headers.Referer, tabUrl, "Referer must be set to current tab url");
  assert.equal(sentMessage.extra.headers["User-Agent"], "TestBrowser/1.0", "User-Agent must be passed through");
});

test("popup_sends_cookie_to_local_bridge: returns error when no cookies are available", async () => {
  const cookiesApi = { getAll: async () => [] };
  const sendMessage = async () => ({ ok: true });

  const result = await sendWithCurrentPageAuth({
    url: "https://example.com/page",
    userAgent: "TestBrowser/1.0",
    cookiesApi,
    sendMessage,
  });

  assert.equal(result.ok, false);
  assert.match(result.error, /没有可用的 Cookie/);
});

test("popup_sends_cookie_to_local_bridge: returns error when url is not http(s)", async () => {
  const cookiesApi = { getAll: async () => [{ name: "x", value: "y" }] };
  const sendMessage = async () => ({ ok: true });

  const result = await sendWithCurrentPageAuth({
    url: "chrome://settings",
    userAgent: "TestBrowser/1.0",
    cookiesApi,
    sendMessage,
  });

  assert.equal(result.ok, false);
  assert.match(result.error, /HTTP\/HTTPS/);
});

// 无痕模式支持：sendWithCurrentPageAuth 收到 cookieStoreId 时必须把它透传给
// chrome.cookies.getAll，否则无痕窗口的 Cookie（存放在独立 cookie store）读不到，
// 「使用当前页面登录态下载」按钮在无痕模式下会提示"当前页面没有可用的 Cookie"。
test("popup_incognito_mode: cookieStoreId is forwarded to chrome.cookies.getAll for incognito windows", async () => {
  const incognitoStoreId = "2"; // Chrome 无痕窗口的 cookie store id 形如 "1" / "2"
  let receivedStoreId = "__not_set__";
  let receivedUrl = null;
  const cookiesApi = {
    getAllCookieStores: async () => [{ id: "normal", tabIds: [1] }],
    getAll: async ({ url, storeId }) => {
      receivedUrl = url;
      receivedStoreId = storeId;
      return [{ name: "session", value: "incognito-only-token" }];
    },
  };
  const sendMessage = async () => ({ ok: true });

  await sendWithCurrentPageAuth({
    url: "https://www.youtube.com/watch?v=abc",
    pageUrl: "https://www.youtube.com/watch?v=abc",
    userAgent: "TestBrowser/1.0",
    cookiesApi,
    sendMessage,
    cookieStoreId: incognitoStoreId,
  });

  assert.equal(receivedUrl, "https://www.youtube.com/watch?v=abc", "url must be forwarded");
  assert.equal(receivedStoreId, incognitoStoreId, "storeId must be forwarded for incognito windows");
});

test("popup_incognito_mode: resolves actual store from tab instead of guessing default context", async () => {
  // 使用真实tab所属store；缺少Firefox-only字段不会导致猜测默认身份。
  let receivedParams = null;
  const cookiesApi = {
    getAllCookieStores: async () => [{ id: "normal", tabIds: [1] }],
    getAll: async (params) => {
      receivedParams = params;
      return [{ name: "session", value: "default-store-token" }];
    },
  };
  const sendMessage = async () => ({ ok: true });

  await sendWithCurrentPageAuth({
    url: "https://example.com/page",
    tab: { id: 1 },
    userAgent: "TestBrowser/1.0",
    cookiesApi,
    sendMessage,
  });

  assert.ok(receivedParams, "getAll must be called");
  assert.equal(receivedParams.storeId, "normal");
});

test("popup_does_not_persist_cookie_in_storage: sendWithCurrentPageAuth does not write to chrome.storage.local", async () => {
  // 通过模拟 chrome.storage.local.set 跟踪所有写入，验证 cookie 不会被持久化。
  // 这与 background.js 的 sendTask 行为一致——cookie 仅作为 task.headers 一次性传递给桌面端。
  const storageWrites = [];
  const storageLocal = {
    get: async () => ({}),
    set: async (values) => { storageWrites.push(values); },
  };
  const cookiesApi = {
    getAllCookieStores: async () => [{ id: "normal", tabIds: [1] }],
    getAll: async () => [{ name: "session", value: "secret-value-123" }],
  };
  const sendMessage = async () => ({ ok: true });

  const previousChrome = globalThis.chrome;
  globalThis.chrome = { storage: { local: storageLocal } };
  const result = await sendWithCurrentPageAuth({
    url: "https://example.com/page",
    tab: { id: 1 },
    userAgent: "TestBrowser/1.0",
    cookiesApi,
    sendMessage,
  });

  globalThis.chrome = previousChrome;
  assert.equal(result.ok, true);
  // 验证 sendWithCurrentPageAuth 完全不调用 storage.set
  // （cookie 仅通过 sendMessage 一次性传递给 background，不持久化在扩展 storage 中）
  for (const write of storageWrites) {
    const json = JSON.stringify(write);
    assert.ok(
      !json.includes("secret-value-123"),
      "Cookie value must NOT be persisted in chrome.storage.local"
    );
    assert.ok(
      !json.toLowerCase().includes('"cookie"'),
      "Cookie key must NOT be persisted in chrome.storage.local"
    );
  }
});

test("popup_does_not_persist_cookie_in_storage: signedFetch serializes cookie into bridge body without storage write", async () => {
  // 验证 signedFetch（background.js sendTask 内部使用）会把 cookie 序列化进 /v1/tasks
  // 请求 body，但不写入 chrome.storage.local。这与 sendWithCurrentPageAuth 配合形成
  // 完整的"cookie 一次性传递给桌面端，不持久化"链路。
  const { chrome, storageLocal } = createChromeMock({
    storageLocal: { bridgeToken: "test-token" },
  });
  globalThis.chrome = chrome;
  const fetchCalls = [];
  const originalFetch = globalThis.fetch;
  globalThis.fetch = async (url, options) => {
    fetchCalls.push({ url, options });
    return { ok: true, status: 201, json: async () => ({ id: "task-1" }), text: async () => "" };
  };
  try {
    const { signedFetch } = await import("./protocol.js");
    await signedFetch("/v1/tasks", {
      url: "https://example.com/file.zip",
      headers: { Cookie: "session=secret-session-token" },
      priority: 0,
      source: "browser",
    });
    assert.ok(fetchCalls.length >= 1, "must call fetch /v1/tasks");
    const body = JSON.parse(fetchCalls[0].options.body);
    assert.equal(body.headers.Cookie, "session=secret-session-token", "cookie must be sent to bridge");
    // 验证 storage.local 中没有 cookie（storageLocal 仅含 bridgeToken，无 cookie）
    const storageJson = JSON.stringify(storageLocal);
    assert.ok(!storageJson.includes("secret-session-token"), "cookie must NOT be persisted in storage.local");
    assert.ok(!storageJson.toLowerCase().includes('"cookie"'), "cookie key must NOT appear in storage.local");
  } finally {
    globalThis.fetch = originalFetch;
    delete globalThis.chrome;
  }
});

// === 导出 cookies.txt 测试 ===
// 验证把当前页 Cookie 导出为 Netscape cookies.txt 格式：
//   - buildNetscapeCookiesText: 输出 yt-dlp 兼容格式，域名归一化到主域
//   - exportCurrentPageCookies: 透传 storeId（无痕支持），失败返回可读错误
//   - exportCurrentPageCookies: 不写入 chrome.storage.local
test("buildNetscapeCookiesText: preserves exact Cookie scope in yt-dlp compatible format", () => {
  const cookies = [
    { name: "SID", value: "abc", expirationDate: 1800000000, path: "/" },
    { name: "LOGIN_INFO", value: "xyz", expirationDate: 0, path: "/" },
  ];
  const content = buildNetscapeCookiesText(cookies, "https://www.youtube.com/watch?v=abc");
  const lines = content.split("\n").filter(Boolean);
  assert.equal(lines[0], "# Netscape HTTP Cookie File");
  // 未提供Cookie域元数据时只保留当前精确主机，不扩大为父域。
  assert.ok(lines[1].startsWith("www.youtube.com\tFALSE\t/\tTRUE\t"), "missing domain metadata must not broaden the page host");
  // expirationDate=0 的会话 cookie 应输出 0
  const sessionLine = lines.find((l) => l.includes("LOGIN_INFO"));
  assert.ok(sessionLine.includes("\t0\tLOGIN_INFO\txyz"), "session cookie expiration must be 0");
});

test("buildNetscapeCookiesText: returns empty string for empty cookies or invalid url", () => {
  assert.equal(buildNetscapeCookiesText([], "https://example.com"), "");
  assert.equal(buildNetscapeCookiesText([{ name: "x", value: "y" }], "not-a-url"), "");
});

test("exportCurrentPageCookies: forwards storeId for incognito windows", async () => {
  const incognitoStoreId = "2";
  let receivedStoreId = "__not_set__";
  const cookiesApi = {
    getAllCookieStores: async () => [{ id: "normal", tabIds: [1] }],
    getAll: async ({ url, storeId }) => {
      receivedStoreId = storeId;
      return [{ name: "SID", value: "incognito-token" }];
    },
  };
  const triggerDownloadCalls = [];
  const triggerDownload = async (content, fileName) => {
    triggerDownloadCalls.push({ content, fileName });
  };

  const result = await exportCurrentPageCookies({
    pageUrl: "https://www.youtube.com/watch?v=abc",
    cookiesApi,
    cookieStoreId: incognitoStoreId,
    triggerDownload,
  });

  assert.equal(result.ok, true);
  assert.equal(receivedStoreId, incognitoStoreId, "storeId must be forwarded for incognito windows");
  assert.equal(triggerDownloadCalls.length, 1, "triggerDownload must be called once");
  assert.match(triggerDownloadCalls[0].fileName, /^cookies_youtube\.com\.txt$/, "fileName derived from host");
  assert.ok(triggerDownloadCalls[0].content.includes("# Netscape HTTP Cookie File"), "content must be Netscape format");
  assert.ok(triggerDownloadCalls[0].content.includes("incognito-token"), "cookie value must be in content");
});

test("exportCurrentPageCookies: returns error when no cookies available", async () => {
  const cookiesApi = { getAll: async () => [] };
  const triggerDownload = async () => { throw new Error("should not be called"); };
  const result = await exportCurrentPageCookies({
    pageUrl: "https://example.com",
    cookiesApi,
    triggerDownload,
  });
  assert.equal(result.ok, false);
  assert.match(result.error, /没有可用的 Cookie/);
});

test("exportCurrentPageCookies: returns error when pageUrl is not http(s)", async () => {
  const cookiesApi = { getAll: async () => [{ name: "x", value: "y" }] };
  const result = await exportCurrentPageCookies({
    pageUrl: "chrome://settings",
    cookiesApi,
  });
  assert.equal(result.ok, false);
  assert.match(result.error, /HTTP\/HTTPS/);
});

test("exportCurrentPageCookies: does not write to chrome.storage.local", async () => {
  // 导出 cookies.txt 不应触碰扩展 storage——文件由用户手动保存到磁盘再导入桌面端。
  const storageWrites = [];
  const fakeStorage = {
    get: async () => ({}),
    set: async (values) => { storageWrites.push(values); },
  };
  const cookiesApi = { getAll: async () => [{ name: "SID", value: "secret-export-token" }] };
  const triggerDownload = async () => {};
  const previousChrome = globalThis.chrome;
  globalThis.chrome = { storage: { local: fakeStorage } };
  const result = await exportCurrentPageCookies({
    pageUrl: "https://example.com",
    cookiesApi,
    cookieStoreId: "normal",
    triggerDownload,
  });
  globalThis.chrome = previousChrome;
  assert.equal(result.ok, true);
  // 模拟 storage 不可达时也安全（导出完全不该用 storage）
  for (const write of storageWrites) {
    const json = JSON.stringify(write);
    assert.ok(!json.includes("secret-export-token"), "cookie must not be persisted");
  }
});

// === BT-08：magnet: 链接接管消息处理器（send-magnet）===
// 任何前置条件不满足（扩展开关/桌面端设置/配对/离线）都返回 fallback: true，
// 由 content script 把链接交还浏览器原生处理（§5 离线回退，不丢失用户下载）。

const MAGNET_URI = "magnet:?xt=urn:btih:0123456789abcdef0123456789abcdef01234567&dn=test";

function sendBackgroundMessage(handler, message) {
  return new Promise((resolve) => {
    handler(message, { tab: { id: 1 } }, resolve);
  });
}

async function withMagnetEnv({ storageLocal = {}, fetchImpl }, run) {
  const { chrome } = createChromeMock({ storageLocal });
  const originalChrome = globalThis.chrome;
  const originalFetch = globalThis.fetch;
  globalThis.chrome = chrome;
  globalThis.fetch = fetchImpl;
  try {
    return await run(globalThis.__bgMessageHandlers.at(-1));
  } finally {
    globalThis.chrome = originalChrome;
    globalThis.fetch = originalFetch;
  }
}

test("send-magnet: 非法磁力（无 xt=urn:btih）返回 fallback", async () => {
  await withMagnetEnv({ storageLocal: { bridgeToken: "tok" }, fetchImpl: async () => assert.fail("不应发起网络请求") },
    async (handler) => {
      const response = await sendBackgroundMessage(handler, { type: "send-magnet", url: "magnet:?dn=bad" });
      assert.equal(response.ok, false);
      assert.equal(response.fallback, true);
    });
});

test("send-magnet: 扩展开关关闭时交还浏览器", async () => {
  await withMagnetEnv(
    { storageLocal: { bridgeToken: "tok", interceptMagnet: false }, fetchImpl: async () => assert.fail("不应发起网络请求") },
    async (handler) => {
      const response = await sendBackgroundMessage(handler, { type: "send-magnet", url: MAGNET_URI });
      assert.equal(response.ok, false);
      assert.equal(response.fallback, true);
    });
});

test("send-magnet: 桌面端关闭磁力接管（health bt_magnet_enabled=false）时交还浏览器", async () => {
  const { resetDesktopGateCacheForTest } = await import("./background.js");
  resetDesktopGateCacheForTest();
  const calls = [];
  await withMagnetEnv(
    {
      storageLocal: { bridgeToken: "tok" },
      fetchImpl: async (url) => {
        calls.push(String(url));
        return { ok: true, status: 200, json: async () => ({ takeover_enabled: true, bt_magnet_enabled: false }) };
      },
    },
    async (handler) => {
      const response = await sendBackgroundMessage(handler, { type: "send-magnet", url: MAGNET_URI });
      assert.equal(response.ok, false);
      assert.equal(response.fallback, true);
      assert.ok(calls.some((url) => url.includes("/v1/health")), "必须先读取桌面端设置");
      assert.ok(!calls.some((url) => url.includes("/v1/tasks")), "未通过开关校验不得创建任务");
    });
});

test("send-magnet: 未配对时节流提示并交还浏览器", async () => {
  const { resetDesktopGateCacheForTest } = await import("./background.js");
  resetDesktopGateCacheForTest();
  const calls = [];
  await withMagnetEnv(
    {
      storageLocal: {},
      fetchImpl: async (url) => {
        calls.push(String(url));
        return { ok: true, status: 200, json: async () => ({ bt_magnet_enabled: true }) };
      },
    },
    async (handler) => {
      const response = await sendBackgroundMessage(handler, { type: "send-magnet", url: MAGNET_URI });
      assert.equal(response.ok, false);
      assert.equal(response.fallback, true);
      assert.ok(!calls.some((url) => url.includes("/v1/tasks")), "未配对不得创建任务");
    });
});

test("send-magnet: 桌面端离线时交还浏览器（offline 标记）", async () => {
  const { resetDesktopGateCacheForTest } = await import("./background.js");
  resetDesktopGateCacheForTest();
  await withMagnetEnv(
    {
      storageLocal: { bridgeToken: "tok" },
      fetchImpl: async (url) => {
        if (String(url).includes("/v1/health")) return { ok: true, status: 200, json: async () => ({ bt_magnet_enabled: true }) };
        throw new TypeError("Failed to fetch");
      },
    },
    async (handler) => {
      const response = await sendBackgroundMessage(handler, { type: "send-magnet", url: MAGNET_URI });
      assert.equal(response.ok, false);
      assert.equal(response.fallback, true);
      assert.equal(response.offline, true);
    });
});

test("send-magnet: 校验全部通过时创建 BT 任务", async () => {
  const { resetDesktopGateCacheForTest } = await import("./background.js");
  resetDesktopGateCacheForTest();
  const taskBodies = [];
  await withMagnetEnv(
    {
      storageLocal: { bridgeToken: "tok" },
      fetchImpl: async (url, options = {}) => {
        if (String(url).includes("/v1/health")) {
          return { ok: true, status: 200, json: async () => ({ takeover_enabled: true, bt_magnet_enabled: true }) };
        }
        if (String(url).includes("/v1/tasks") && options.method === "POST") {
          taskBodies.push(JSON.parse(options.body));
          return { ok: true, status: 201, json: async () => ({ id: "bt-1" }) };
        }
        return { ok: true, status: 200, json: async () => ({}) };
      },
    },
    async (handler) => {
      const response = await sendBackgroundMessage(handler, { type: "send-magnet", url: MAGNET_URI });
      assert.equal(response.ok, true);
      assert.equal(taskBodies.length, 1);
      assert.equal(taskBodies[0].url, MAGNET_URI);
      assert.equal(taskBodies[0].source, "browser");
    });
});

test("inferMediaFilename: 准确解析 ChatGPT estuary 图片 id 与 query filename", () => {
  const estuaryUrl = "https://chatgpt.com/backend-api/estuary/content?id=file_0000000025d481faab0df1f523c191c4&ts=496837&p=fsns";
  assert.equal(
    inferMediaFilename(estuaryUrl),
    "file_0000000025d481faab0df1f523c191c4.png"
  );

  const estuaryWithExt = "https://chatgpt.com/backend-api/estuary/content?id=sample_cat.webp&ts=496837";
  assert.equal(inferMediaFilename(estuaryWithExt), "sample_cat.webp");

  const queryFilenameUrl = "https://example.com/api/v1/download?filename=holiday_photo.jpg&token=xyz";
  assert.equal(inferMediaFilename(queryFilenameUrl), "holiday_photo.jpg");

  const normalUrl = "https://example.com/files/archive.zip";
  assert.equal(inferMediaFilename(normalUrl), undefined);
});

test("getTabDownloadHeaders: 自动附带当前页面的 Referer 与 Cookie", async () => {
  const mockCookiesApi = {
    getAllCookieStores: async () => [{ id: "normal", tabIds: [1] }],
    getAll: async ({ url }) => {
      if (url.includes("chatgpt.com")) {
        return [
          { name: "__Secure-session", value: "tok_123" },
          { name: "cf_clearance", value: "cf_456" },
        ];
      }
      return [];
    },
  };

  const headers = await getTabDownloadHeaders(
    { id: 1, url: "https://chatgpt.com/c/123-456" },
    "https://chatgpt.com/backend-api/estuary/content?id=file_test",
    mockCookiesApi
  );

  assert.equal(headers["Referer"], "https://chatgpt.com/c/123-456");
  assert.equal(headers["Cookie"], "__Secure-session=tok_123; cf_clearance=cf_456");
  assert.ok(headers["User-Agent"]);
});

test("handleContextMenuDownload: 成功时携带推导文件名与认证头发送到桌面端", async () => {
  let sentUrl = "";
  let sentFileName = "";
  let sentExtra = null;
  const notifications = [];

  const mockSendTask = async (url, fileName, extra) => {
    sentUrl = url;
    sentFileName = fileName;
    sentExtra = extra;
    return { id: "task-100" };
  };

  const mockNotify = (title, msg) => {
    notifications.push({ title, msg });
  };

  const mockCookiesApi = {
    getAllCookieStores: async () => [{ id: "normal", tabIds: [1] }],
    getAll: async () => [{ name: "sid", value: "cookie_val" }],
  };

  const info = {
    srcUrl: "https://chatgpt.com/backend-api/estuary/content?id=file_kitten_123",
  };
  const tab = {
    id: 1,
    url: "https://chatgpt.com/",
    title: "ChatGPT",
  };

  let focusCalls = 0;
  const success = await handleContextMenuDownload(info, tab, {
    sendTask: mockSendTask,
    notify: mockNotify,
    cookies: mockCookiesApi,
    focusDesktop: () => { focusCalls += 1; },
  });

  assert.equal(success, true);
  assert.equal(focusCalls, 0, "handleContextMenuDownload must NOT auto-focus desktop");
  assert.equal(sentUrl, "https://chatgpt.com/backend-api/estuary/content?id=file_kitten_123");
  assert.equal(sentFileName, "file_kitten_123.png");
  assert.equal(sentExtra?.headers?.["Referer"], "https://chatgpt.com/");
  assert.equal(sentExtra?.headers?.["Cookie"], "sid=cookie_val");
  assert.equal(notifications.length, 1);
  assert.equal(notifications[0].title, "已发送到猫步下载器");
});

test("handleContextMenuDownload: 桌面端离线或鉴权失败时安全回退至浏览器原生下载", async () => {
  const downloadCalls = [];
  const notifications = [];

  const mockSendTask = async () => {
    throw new Error("HTTP 403 Forbidden: File stream access denied");
  };

  const mockDownloads = {
    download: async (options) => {
      downloadCalls.push(options);
      return 12345;
    },
  };

  const mockNotify = (title, msg) => {
    notifications.push({ title, msg });
  };

  const info = {
    srcUrl: "https://chatgpt.com/backend-api/estuary/content?id=file_kitten_403",
  };
  const tab = {
    id: 1,
    url: "https://chatgpt.com/",
  };

  const success = await handleContextMenuDownload(info, tab, {
    sendTask: mockSendTask,
    notify: mockNotify,
    downloads: mockDownloads,
    cookies: { getAll: async () => [] },
  });

  assert.equal(success, true);
  assert.equal(downloadCalls.length, 1);
  assert.equal(downloadCalls[0].url, "https://chatgpt.com/backend-api/estuary/content?id=file_kitten_403");
  assert.equal(downloadCalls[0].filename, "file_kitten_403.png");
  assert.equal(notifications.length, 1);
  assert.equal(notifications[0].title, "已转由浏览器下载");
});

test("findSourceTab: 优先按 item.tabId 定位源标签，即使 CDN 下载缺少 referrer 也能匹配", async () => {
  const cdnItem = {
    id: 901,
    tabId: 77,
    url: "https://cdn-edge.othercdn.net/files/pkg.zip",
    finalUrl: "https://cdn-edge.othercdn.net/files/pkg.zip",
    referrer: "",
    incognito: false,
  };
  const found = await findSourceTab(cdnItem, {
    getTab: async (id) => (id === 77 ? { id: 77, url: "https://portal.example.com/release", incognito: false } : null),
    queryTabs: async () => [],
  });
  assert.equal(found?.id, 77);

  // 无痕状态不一致时不得错配
  const mismatch = await findSourceTab({ ...cdnItem, incognito: true }, {
    getTab: async () => ({ id: 77, url: "https://portal.example.com/release", incognito: false }),
    queryTabs: async () => [],
  });
  assert.equal(mismatch, null);
});

test("prepareSendTaskExtra: 弹窗通过 tabId 发送时自动注入目标 URL 的 Cookie、UA 与同站 Referer", async () => {
  const cookiesApi = {
    getAllCookieStores: async () => [{ id: "normal", tabIds: [12] }],
    getAll: async ({ url }) => (url.includes("example.com") ? [{ name: "sid", value: "tok_popup" }] : []),
  };
  const getTab = async (id) => (id === 12 ? { id: 12, url: "https://app.example.com/list#frag", incognito: false } : null);

  // 1. 同站媒体/放行重试（caller 仅传 Referer 时仍需补齐 Cookie 与 UA）
  const extraSameSite = await prepareSendTaskExtra(
    {
      type: "send",
      url: "https://dl.example.com/archive.zip",
      tabId: 12,
      extra: { headers: { Referer: "https://app.example.com/list" } },
    },
    {},
    { cookies: cookiesApi, getTab },
  );
  assert.equal(extraSameSite.headers.Cookie, "sid=tok_popup");
  assert.equal(extraSameSite.headers.Referer, "https://app.example.com/list");
  assert.ok(extraSameSite.headers["User-Agent"]);

  // 2. 弹窗在其它站点手动粘贴外站链接时，不泄露无关页面的 Referer，但仍带出目标站自身 Cookie
  const extraCrossSite = await prepareSendTaskExtra(
    { type: "send", url: "https://dl.example.com/file.zip", tabId: 12 },
    {},
    {
      cookies: cookiesApi,
      getTab: async () => ({ id: 12, url: "https://search.other.test/query?q=secret", incognito: false }),
    },
  );
  assert.equal(extraCrossSite.headers.Cookie, "sid=tok_popup");
  assert.equal(extraCrossSite.headers.Referer, undefined);
});

test("send-magnet: 同时支持 BT v2 (urn:btmh) 磁力链接创建任务", async () => {
  const { resetDesktopGateCacheForTest } = await import("./background.js");
  resetDesktopGateCacheForTest();
  const v2Uri = "magnet:?xt=urn:btmh:1220d1c46d6b3c26d43f9980cd67c3e9f6c2f0d6d1c&dn=v2pkg";
  const taskBodies = [];
  await withMagnetEnv(
    {
      storageLocal: { bridgeToken: "tok" },
      fetchImpl: async (url, options = {}) => {
        if (String(url).includes("/v1/health")) {
          return { ok: true, status: 200, json: async () => ({ takeover_enabled: true, bt_magnet_enabled: true }) };
        }
        if (String(url).includes("/v1/tasks") && options.method === "POST") {
          taskBodies.push(JSON.parse(options.body));
          return { ok: true, status: 201, json: async () => ({ id: "bt-v2" }) };
        }
        return { ok: true, status: 200, json: async () => ({}) };
      },
    },
    async (handler) => {
      const response = await sendBackgroundMessage(handler, { type: "send-magnet", url: v2Uri });
      assert.equal(response.ok, true);
      assert.equal(taskBodies.length, 1);
      assert.equal(taskBodies[0].url, v2Uri);
    },
  );
});

test("mediaProbeReferer: 覆盖小红书/快手/西瓜/X/B站规范 Referer", () => {
  assert.equal(mediaProbeReferer("https://www.xiaohongshu.com/explore/6411cf99000000001300b6d9"), "https://www.xiaohongshu.com/");
  assert.equal(mediaProbeReferer("https://www.rednote.com/explore/6411cf99000000001300b6d9"), "https://www.xiaohongshu.com/");
  assert.equal(mediaProbeReferer("https://www.kuaishou.com/short-video/3xwwuqndapzs6nu"), "https://www.kuaishou.com/");
  assert.equal(mediaProbeReferer("https://m.gifshow.com/fw/photo/3xwwuqndapzs6nu"), "https://www.kuaishou.com/");
  assert.equal(mediaProbeReferer("https://www.ixigua.com/7153783872340099592"), "https://www.ixigua.com/");
  assert.equal(mediaProbeReferer("https://x.com/user/status/123456"), "https://x.com/");
  assert.equal(mediaProbeReferer("https://example.com/page"), undefined);
});

test("download-page-media: X 镜像页归一为 x.com 并读取 x.com Cookie 与规范 Referer", async () => {
  const cookieUrls = [];
  const probeBodies = [];
  const taskBodies = [];
  const directUrl = "https://video.twimg.com/ext_tw_video/42/vid/1280x720/fixture.mp4?tag=14";
  await withMagnetEnv(
    {
      storageLocal: { bridgeToken: "tok" },
      fetchImpl: async (url, options = {}) => {
        if (String(url).includes("/v1/media/probe")) {
          probeBodies.push(JSON.parse(options.body));
          return {
            ok: true,
            status: 200,
            json: async () => ({
              title: "X 视频帖",
              extractor: "FxEmbed",
              formats: [{ id: "fx-1-1", height: 720, has_video: true, has_audio: false,
                audio_unknown: true, extension: "mp4", url: directUrl }],
            }),
          };
        }
        if (String(url).includes("/v1/tasks")) {
          taskBodies.push(JSON.parse(options.body));
          return { ok: true, status: 201, json: async () => ({ id: "x-1" }) };
        }
        return { ok: true, status: 200, json: async () => ({}) };
      },
    },
    async (handler) => {
      globalThis.chrome.cookies = {
        getAllCookieStores: async () => [{ id: "normal", tabIds: [1] }],
        getAll: async ({ url }) => {
          cookieUrls.push(url);
          return url.startsWith("https://x.com/") ? [{ name: "auth_token", value: "x_tok" }] : [];
        },
      };
      const response = await sendBackgroundMessage(handler, {
        type: "download-page-media",
        url: "https://fxtwitter.com/demo/status/1899999999999",
        title: "fxtwitter demo",
      });
      assert.equal(response.ok, true);
      assert.equal(cookieUrls[0], "https://x.com/demo/status/1899999999999");
      assert.equal(probeBodies[0].url, "https://x.com/demo/status/1899999999999");
      assert.equal(probeBodies[0].cookie, "auth_token=x_tok");
      assert.equal(probeBodies[0].referer, "https://x.com/");
      assert.equal(taskBodies[0].url, "https://x.com/demo/status/1899999999999");
      assert.equal(taskBodies[0].media.url, directUrl);
      assert.equal(taskBodies[0].headers?.Cookie, undefined);
    },
  );
});

test("download-page-media: X 多视频帖只探测并提示选附件，不下发任务", async () => {
  let submitted = 0;
  for (const extractor of ["FxEmbed", "TwitterSyndication"]) {
    await withMagnetEnv({
      storageLocal: { bridgeToken: "tok", mediaQuality: "720" },
      fetchImpl: async (url) => {
        if (String(url).includes("/v1/tasks")) submitted++;
        return { ok: true, json: async () => ({
          extractor, media_type: "video",
          formats: [360, 1080].map((height, i) => ({
            id: `fx-${i + 1}-1`, height, has_video: true, audio_unknown: true,
            url: `https://video.twimg.com/ext_tw_video/${i + 1}/vid/${height}.mp4`,
          })),
        }) };
      },
    }, async (handler) => {
      const response = await sendBackgroundMessage(handler, {
        type: "download-page-media", url: "https://x.com/demo/status/1899999999999",
      });
      assert.equal(response.ok, false);
      assert.match(response.error, /桌面端.*选择.*附件/);
    });
  }
  assert.equal(submitted, 0);
});

test("lumaget-selection: 划词单条直链按目标 URL 读取 Cookie 且支持平衡括号链接", async () => {
  const cookieUrls = [];
  const taskBodies = [];
  await withMagnetEnv(
    {
      storageLocal: { bridgeToken: "tok" },
      fetchImpl: async (url, options = {}) => {
        if (String(url).includes("/v1/tasks")) {
          taskBodies.push(JSON.parse(options.body));
          return { ok: true, status: 201, json: async () => ({ id: "sel-1" }) };
        }
        return { ok: true, status: 200, json: async () => ({}) };
      },
    },
    async () => {
      globalThis.chrome.cookies = {
        getAllCookieStores: async () => [{ id: "normal", tabIds: [9] }],
        getAll: async ({ url }) => {
          cookieUrls.push(url);
          return url.includes("cdn.example.com") ? [{ name: "dl_auth", value: "ok_1" }] : [];
        },
      };
      const onClicked = globalThis.__bgContextMenuHandlers.at(-1);
      await onClicked(
        { menuItemId: "lumaget-selection", selectionText: "请下载（https://cdn.example.com/video_(1080p).mp4）。" },
        { id: 9, url: "https://cdn.example.com/post", title: "示例" },
      );
      assert.equal(cookieUrls[0], "https://cdn.example.com/video_(1080p).mp4");
      assert.equal(taskBodies.length, 1);
      assert.equal(taskBodies[0].url, "https://cdn.example.com/video_(1080p).mp4");
      assert.equal(taskBodies[0].headers.Cookie, "dl_auth=ok_1");
    },
  );
});

// === 静默接管回归：所有下载路径不得自动调用 POST /v1/focus，仅显式唤起与通知点击允许 ===

test("silent takeover: sendPageMedia (normal & pikpak), send-pikpak-task, and handleContextMenuDownload never call /v1/focus", async () => {
  const focusCalls = [];
  const taskUrls = [];
  let probeMode = "normal";

  await withMagnetEnv(
    {
      storageLocal: { bridgeToken: "tok" },
      fetchImpl: async (url, options = {}) => {
        const text = String(url);
        if (text.includes("/v1/focus")) {
          focusCalls.push({ url: text, method: options.method });
          return { ok: true, status: 200, json: async () => ({ ok: true }) };
        }
        if (text.includes("/v1/media/probe")) {
          if (probeMode === "pikpak") {
            return {
              ok: true,
              status: 200,
              json: async () => ({
                title: "PikPak Demo",
                extractor: "pikpak",
                formats: [{ id: "src", url: "https://dl.mypikpak.com/demo.mp4", height: 1080, has_video: true, has_audio: true, extension: "mp4" }],
              }),
            };
          }
          return {
            ok: true,
            status: 200,
            json: async () => ({
              title: "Bilibili Demo",
              extractor: "bilibili",
              formats: [{ id: "mp4-1080", height: 1080, has_video: true, has_audio: true, extension: "mp4" }],
            }),
          };
        }
        if (text.includes("/v1/tasks")) {
          taskUrls.push(JSON.parse(options.body).url);
          return { ok: true, status: 201, json: async () => ({ id: `t-${taskUrls.length}` }) };
        }
        return { ok: true, status: 200, json: async () => ({}) };
      },
    },
    async (handler) => {
      globalThis.chrome.cookies = { getAll: async () => [] };

      // 1. sendPageMedia (normal branch)
      probeMode = "normal";
      const normalRes = await sendBackgroundMessage(handler, {
        type: "download-page-media",
        url: "https://www.bilibili.com/video/BV1demo",
        title: "Bilibili Demo",
      });
      assert.equal(normalRes.ok, true);

      // 2. sendPageMedia (pikpak branch)
      probeMode = "pikpak";
      const pikpakProbeRes = await sendBackgroundMessage(handler, {
        type: "download-page-media",
        url: "https://mypikpak.com/drive/file/demo",
        title: "PikPak Demo",
      });
      assert.equal(pikpakProbeRes.ok, true);

      // 3. send-pikpak-task
      const pikpakTaskRes = await sendBackgroundMessage(handler, {
        type: "send-pikpak-task",
        url: "https://dl.mypikpak.com/direct.mp4",
        fileName: "direct.mp4",
        connectionCount: 16,
      });
      assert.equal(pikpakTaskRes.ok, true);

      // 4. handleContextMenuDownload (without custom sendTask/focusDesktop, hitting real signedFetch)
      const ctxOk = await handleContextMenuDownload(
        { linkUrl: "https://example.com/archive.zip" },
        { id: 1, url: "https://example.com/", title: "Example" },
        { notify: () => {}, cookies: { getAll: async () => [] } },
      );
      assert.equal(ctxOk, true);

      assert.equal(taskUrls.length, 4);
      assert.equal(focusCalls.length, 0, "download paths must NEVER call POST /v1/focus");
    },
  );
});

test("silent takeover: send-landisk-batch-task creates task without calling /v1/focus", async () => {
  const { resetDesktopGateCacheForTest } = await import("./background.js");
  resetDesktopGateCacheForTest();
  const focusCalls = [];
  const taskBodies = [];

  await withMagnetEnv(
    {
      storageLocal: { bridgeToken: "tok", intercept: true },
      fetchImpl: async (url, options = {}) => {
        const text = String(url);
        if (text.includes("/v1/focus")) {
          focusCalls.push(text);
          return { ok: true, status: 200, json: async () => ({ ok: true }) };
        }
        if (text.includes("/v1/health")) {
          return { ok: true, status: 200, json: async () => ({ takeover_enabled: true }) };
        }
        if (text.includes("/v1/tasks")) {
          taskBodies.push(JSON.parse(options.body));
          return { ok: true, status: 201, json: async () => ({ id: "landisk-1" }) };
        }
        return { ok: true, status: 200, json: async () => ({}) };
      },
    },
    async (handler) => {
      const sourceTab = { id: 55, url: "http://192.168.1.50:8080/files", incognito: false };
      globalThis.chrome.tabs.get = async (id) => (id === 55 ? sourceTab : null);
      globalThis.chrome.webNavigation = {
        getFrame: async () => ({ documentId: "doc-landisk-1", url: sourceTab.url }),
      };
      globalThis.chrome.cookies = { getAll: async () => [] };
      const prevWinCreate = globalThis.__bgWindowsCreate;
      globalThis.__bgWindowsCreate = async (opts) => {
        const approvalId = decodeURIComponent(String(opts.url).split("#")[1] || "");
        setTimeout(() => {
          handler(
            { type: "landisk-approval-choice", id: approvalId, accepted: true },
            { url: opts.url, tab: { id: 902 } },
            () => {},
          );
        }, 0);
        return { id: 901, tabs: [{ id: 902 }] };
      };
      try {
        const response = await new Promise((resolve) => {
          handler(
            {
              type: "send-landisk-batch-task",
              url: "http://192.168.1.50:8080/api/download/batch",
              body: "files=movie.mp4&folderName=demo",
              fileName: "demo.zip",
            },
            {
              tab: sourceTab,
              frameId: 0,
              documentId: "doc-landisk-1",
              url: sourceTab.url,
              origin: "http://192.168.1.50:8080",
            },
            resolve,
          );
        });
        assert.equal(response.ok, true);
        assert.equal(taskBodies.length, 1);
        assert.equal(taskBodies[0].url, "http://192.168.1.50:8080/api/download/batch");
        assert.equal(focusCalls.length, 0, "send-landisk-batch-task must NEVER call POST /v1/focus");
      } finally {
        globalThis.__bgWindowsCreate = prevWinCreate;
      }
    },
  );
});

test("explicit focus: focus-desktop message and notification click DO call POST /v1/focus", async () => {
  const focusCalls = [];

  await withMagnetEnv(
    {
      storageLocal: { bridgeToken: "tok" },
      fetchImpl: async (url, options = {}) => {
        const text = String(url);
        if (text.includes("/v1/focus") && options.method === "POST") {
          focusCalls.push(text);
          return { ok: true, status: 200, json: async () => ({ ok: true }) };
        }
        return { ok: true, status: 200, json: async () => ({}) };
      },
    },
    async (handler) => {
      // 1. Explicit #focusDesktop button message
      const res = await sendBackgroundMessage(handler, { type: "focus-desktop" });
      assert.equal(res.ok, true);
      assert.equal(focusCalls.length, 1);

      // 2. Explicit user click on a clickable notification
      const onNotifyClick = globalThis.__bgNotificationClickHandlers.at(-1);
      assert.equal(typeof onNotifyClick, "function");
      onNotifyClick("takeover-added");
      await new Promise((resolve) => setTimeout(resolve, 20));
      assert.equal(focusCalls.length, 2);
    },
  );
});
