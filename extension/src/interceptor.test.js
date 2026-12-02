import test from "node:test";
import assert from "node:assert/strict";
import { evaluateDownload, interceptBrowserDownload, refreshDownload, resetNotificationCooldownsForTest, skipUnpairedDownload, getDownloadAuthHeaders } from "./interceptor.js";

// storage.session 内存模拟：接管恢复记录（pendingTakeover）与通知节流时间戳
// 都存放于此，语义与真实 storage.session 一致（键值深拷贝隔离引用）。
const sessionStore = {};

globalThis.chrome = {
  storage: {
    local: {
      set: async () => {},
      get: async () => ({}),
    },
    session: {
      get: async (key) => (key in sessionStore ? { [key]: JSON.parse(JSON.stringify(sessionStore[key])) } : {}),
      set: async (entries) => {
        for (const [k, v] of Object.entries(entries)) sessionStore[k] = JSON.parse(JSON.stringify(v));
      },
      remove: async (keys) => {
        for (const k of [].concat(keys)) delete sessionStore[k];
      },
    },
  }
};

const settings = {
  intercept: true, minSizeMb: 1, allowHosts: [], blockHosts: [], extensions: [], bypassUntil: 0,
};

test("uses the final GitHub redirect URL while matching the original host", () => {
  const item = {
    id: 1,
    url: "https://github.com/example/project/archive/refs/tags/v1.0.0.zip",
    finalUrl: "https://codeload.github.com/example/project/zip/refs/tags/v1.0.0",
    filename: "project-1.0.0.zip",
    totalBytes: 4 * 1024 * 1024,
  };
  const result = evaluateDownload(item, { ...settings, allowHosts: ["github.com"] }, "extension-id");
  assert.equal(result.eligible, true);
  assert.equal(result.url, item.finalUrl);
  assert.equal(result.fileName, "project-1.0.0.zip");
});

test("blocks a redirect when either original or final host is blocked", () => {
  const result = evaluateDownload({
    id: 2, url: "https://github.com/a/b.zip", finalUrl: "https://objects.githubusercontent.com/file", filename: "b.zip", totalBytes: 3_000_000,
  }, { ...settings, blockHosts: ["objects.githubusercontent.com"] }, "extension-id");
  assert.equal(result.eligible, false);
  assert.equal(result.reason, "blocked-host");
});

test("applies file-type rules without intercepting unknown extensions", () => {
  const allowed = evaluateDownload({
    id: 20, url: "https://example.com/archive.zip", filename: "archive.zip", totalBytes: 3_000_000,
  }, { ...settings, extensions: ["zip", "7z"] }, "extension-id");
  const blocked = evaluateDownload({
    id: 21, url: "https://example.com/readme.pdf", filename: "readme.pdf", totalBytes: 3_000_000,
  }, { ...settings, extensions: ["zip", "7z"] }, "extension-id");
  assert.equal(allowed.eligible, true);
  assert.equal(blocked.eligible, false);
  assert.equal(blocked.reason, "extension");
});

test("skips downloads initiated by other extensions to avoid double management", () => {
  const result = evaluateDownload({
    id: 30, url: "https://example.com/a.zip", filename: "a.zip", totalBytes: 3_000_000,
    byExtensionId: "another-download-manager",
  }, settings, "extension-id");
  assert.equal(result.eligible, false);
  assert.equal(result.reason, "other-extension");
  // 浏览器自身发起（byExtensionId 缺省）不受影响。
  assert.equal(evaluateDownload({
    id: 31, url: "https://example.com/a.zip", filename: "a.zip", totalBytes: 3_000_000,
  }, settings, "extension-id").eligible, true);
});

test("passes the created desktop task to onTakenOver for undo support", async () => {
  const fresh = {
    id: 34, url: "https://example.com/file.zip", finalUrl: "https://example.com/file.zip",
    filename: "file.zip", totalBytes: 3_000_000, referrer: "https://example.com/page",
  };
  const downloads = {
    pause: async () => {}, search: async () => [fresh],
    cancel: async () => {}, erase: async () => {}, resume: async () => {},
  };
  const taken = [];
  const handled = await interceptBrowserDownload(fresh, {
    downloads, settings, runtimeId: "extension-id", wait: async () => {},
    sendTask: async () => ({ id: "task-undo-1", status: "queued" }),
    onTakenOver: (decision, created) => taken.push({ decision, created }),
  });
  assert.equal(handled, true);
  assert.equal(taken.length, 1);
  assert.equal(taken[0].decision.fileName, "file.zip");
  assert.equal(taken[0].created.id, "task-undo-1", "创建的任务 id 需透传给徽章撤销");
});

test("refreshes a download until the redirected URL and filename stabilize", async () => {
  const snapshots = [
    { id: 3, url: "https://github.com/a/b.zip", finalUrl: "https://codeload.github.com/a/b", filename: "" },
    { id: 3, url: "https://github.com/a/b.zip", finalUrl: "https://codeload.github.com/a/b", filename: "b.zip" },
  ];
  const downloads = { search: async () => [snapshots.shift()] };
  const result = await refreshDownload(downloads, { id: 3, url: "https://github.com/a/b.zip", finalUrl: "", filename: "" }, async () => {});
  assert.equal(result.finalUrl, "https://codeload.github.com/a/b");
  assert.equal(result.filename, "b.zip");
});

test("refreshDownload returns immediately when onDeterminingFilename metadata is ready despite empty search filename", async () => {
  let waitCalls = 0;
  const downloads = {
    search: async () => [{ id: 31, url: "https://example.com/setup.exe", finalUrl: "https://cdn.example.com/setup.exe", filename: "" }],
  };
  const info = { filename: "Maobu.Fetch-setup.exe", finalUrl: "https://cdn.example.com/setup.exe", totalBytes: 12_000_000 };
  const result = await refreshDownload(
    downloads,
    { id: 31, url: "https://example.com/setup.exe", finalUrl: "https://cdn.example.com/setup.exe", filename: "" },
    async () => { waitCalls += 1; },
    { getDeterminingInfo: () => info }
  );
  assert.equal(waitCalls, 0);
  assert.equal(result.filename, "Maobu.Fetch-setup.exe");
  assert.equal(result.finalUrl, "https://cdn.example.com/setup.exe");
});

test("refreshDownload wakes up immediately when waitForDetermining resolves during redirect polling", async () => {
  let currentInfo = null;
  const downloads = {
    search: async () => [{ id: 32, url: "https://example.com/dl", finalUrl: currentInfo?.finalUrl || "", filename: "" }],
  };
  const result = await refreshDownload(
    downloads,
    { id: 32, url: "https://example.com/dl", finalUrl: "", filename: "" },
    () => new Promise(() => {}),
    {
      getDeterminingInfo: () => currentInfo,
      waitForDetermining: async () => {
        currentInfo = { filename: "archive.zip", finalUrl: "https://cdn.example.com/archive.zip", totalBytes: 2048 };
        return currentInfo;
      },
    }
  );
  assert.equal(result.filename, "archive.zip");
  assert.equal(result.finalUrl, "https://cdn.example.com/archive.zip");
});

test("pauses first, sends the stable final URL, then cancels browser download", async () => {
  const calls = [];
  const fresh = { id: 4, url: "https://github.com/a/b.zip", finalUrl: "https://codeload.github.com/a/b", filename: "b.zip", totalBytes: 3_000_000, referrer: "https://github.com/a/b/releases" };
  const downloads = {
    pause: async () => calls.push("pause"), search: async () => [fresh],
    cancel: async () => calls.push("cancel"), erase: async () => calls.push("erase"), resume: async () => calls.push("resume"),
  };
  const sent = [];
  const handled = await interceptBrowserDownload(fresh, {
    downloads, settings, runtimeId: "extension-id", wait: async () => {},
    sendTask: async (...args) => { calls.push("send"); sent.push(args); },
  });
  assert.equal(handled, true);
  assert.deepEqual(calls, ["pause", "send", "cancel", "erase"]);
  assert.equal(sent[0][0], fresh.finalUrl);
  assert.deepEqual(sent[0][2].headers, { Referer: fresh.referrer });
});

test("resumes browser download when the desktop bridge fails", async () => {
  resetNotificationCooldownsForTest();
  const calls = [];
  const item = { id: 5, url: "https://example.com/file.zip", finalUrl: "https://example.com/file.zip", filename: "file.zip", totalBytes: 3_000_000 };
  const downloads = {
    pause: async () => calls.push("pause"), search: async () => [item],
    resume: async () => calls.push("resume"), cancel: async () => calls.push("cancel"), erase: async () => calls.push("erase"),
  };
  const messages = [];
  const handled = await interceptBrowserDownload(item, {
    downloads, settings, runtimeId: "extension-id", wait: async () => {},
    sendTask: async () => { throw new Error("desktop offline"); },
    notify: (...args) => messages.push(args),
  });
  assert.equal(handled, false);
  assert.deepEqual(calls, ["pause", "resume"]);
  assert.match(messages[0][0], /回退浏览器下载/);
});

test("throttles repeated failure notifications within cooldown period", async () => {
  resetNotificationCooldownsForTest();
  const item = { id: 6, url: "https://example.com/file.zip", finalUrl: "https://example.com/file.zip", filename: "file.zip", totalBytes: 3_000_000 };
  const downloads = {
    pause: async () => {}, search: async () => [item], resume: async () => {}, cancel: async () => {}, erase: async () => {},
  };
  const messages = [];
  const options = {
    downloads, settings, runtimeId: "extension-id", wait: async () => {},
    sendTask: async () => { throw new Error("请求过于频繁"); },
    notify: (...args) => messages.push(args),
    isDesktopOfflineError: () => false,
  };

  const handled1 = await interceptBrowserDownload(item, options);
  const handled2 = await interceptBrowserDownload(item, options);

  assert.equal(handled1, false);
  assert.equal(handled2, false);
  // First call should trigger notification, second call should be throttled by cooldown
  assert.equal(messages.length, 1);
  assert.equal(messages[0][0], "接管失败，已回退浏览器下载");
  assert.equal(messages[0][1], "请求过于频繁");
  assert.equal(messages[0][2], "takeover-error");
});

test("ignores restored history download items with past startTime or completed progress", () => {
  const swStartTime = 1000000;
  // 1. 过去的 startTime（超过 30 秒）
  const oldItem = {
    id: 10,
    url: "https://example.com/old.zip",
    filename: "old.zip",
    totalBytes: 5_000_000,
    startTime: new Date(swStartTime - 35000).toISOString(),
  };
  const resultOld = evaluateDownload(oldItem, settings, "extension-id", swStartTime);
  assert.equal(resultOld.eligible, false);
  assert.equal(resultOld.reason, "restored-history");

  // 2. 真实网络中刚开始传输已有字节与 canResume 的活跃任务：必须放行接管，绝不能误判为历史恢复
  const activeItem = {
    id: 11,
    url: "https://example.com/active.zip",
    filename: "active.zip",
    totalBytes: 5_000_000,
    bytesReceived: 1024,
    canResume: true,
    paused: false,
    state: "in_progress",
    startTime: new Date(swStartTime + 100).toISOString(),
  };
  const resultActive = evaluateDownload(activeItem, settings, "extension-id", swStartTime);
  assert.equal(resultActive.eligible, true, "active in-progress download with received bytes must be eligible");

  // 3. 已 100% 下载完毕的文件：无需拦截
  const completedItem = {
    id: 12,
    url: "https://example.com/completed.zip",
    filename: "completed.zip",
    totalBytes: 5_000_000,
    bytesReceived: 5_000_000,
    startTime: new Date(swStartTime + 100).toISOString(),
  };
  const resultCompleted = evaluateDownload(completedItem, settings, "extension-id", swStartTime);
  assert.equal(resultCompleted.eligible, false);
  assert.equal(resultCompleted.reason, "restored-history");

  // 4. 被暂停的任务（未带 reevaluation）
  const pausedItem = {
    id: 13,
    url: "https://example.com/paused.zip",
    filename: "paused.zip",
    totalBytes: 5_000_000,
    paused: true,
    startTime: new Date(swStartTime + 100).toISOString(),
  };
  const resultPaused = evaluateDownload(pausedItem, settings, "extension-id", swStartTime);
  assert.equal(resultPaused.eligible, false);
  assert.equal(resultPaused.reason, "restored-history");

  // 5. 真正的新新建任务
  const newItem = {
    id: 14,
    url: "https://example.com/new.zip",
    filename: "new.zip",
    totalBytes: 5_000_000,
    bytesReceived: 0,
    paused: false,
    state: "in_progress",
    startTime: new Date(swStartTime + 500).toISOString(),
  };
  const resultNew = evaluateDownload(newItem, settings, "extension-id", swStartTime);
  assert.equal(resultNew.eligible, true);
});

test("rejects downloads with interrupted/complete/cancelled state as restored-history", () => {
  const swStartTime = Date.now();
  for (const state of ["interrupted", "complete", "cancelled"]) {
    const item = {
      id: 20, url: "https://example.com/file.zip", filename: "file.zip",
      totalBytes: 5_000_000, state,
      startTime: new Date(swStartTime + 100).toISOString(),
    };
    const result = evaluateDownload(item, settings, "extension-id", swStartTime);
    assert.equal(result.eligible, false, `state=${state} should be rejected`);
    assert.equal(result.reason, "restored-history");
  }
});

test("allows in-progress downloads with canResume=true", () => {
  const swStartTime = Date.now();
  const item = {
    id: 21, url: "https://example.com/file.zip", filename: "file.zip",
    totalBytes: 5_000_000, canResume: true, state: "in_progress",
    startTime: new Date(swStartTime + 100).toISOString(),
  };
  const result = evaluateDownload(item, settings, "extension-id", swStartTime);
  assert.equal(result.eligible, true, "in-progress download with canResume=true should pass");
});

test("timestamp check uses 30-second tolerance correctly", () => {
  const swStartTime = 1000000;
  // 10 秒前：在 30 秒容差内（覆盖 SW 唤醒延迟），应该通过时间检查
  const withinTolerance = {
    id: 22, url: "https://example.com/edge.zip", filename: "edge.zip",
    totalBytes: 5_000_000, bytesReceived: 0, paused: false, state: "in_progress",
    startTime: new Date(swStartTime - 10000).toISOString(),
  };
  const result1 = evaluateDownload(withinTolerance, settings, "extension-id", swStartTime);
  assert.equal(result1.eligible, true, "item within 30s tolerance should pass");

  // 恰好 30 秒前：边界值，不应被拦截（需要严格小于 swStartTime - 30_000）
  const exactBoundary = {
    id: 23, url: "https://example.com/boundary.zip", filename: "boundary.zip",
    totalBytes: 5_000_000, bytesReceived: 0, paused: false, state: "in_progress",
    startTime: new Date(swStartTime - 30000).toISOString(),
  };
  const result2 = evaluateDownload(exactBoundary, settings, "extension-id", swStartTime);
  assert.equal(result2.eligible, true, "item at exact 30s boundary should pass (not strictly less)");

  // 31 秒前：超出容差，应被拦截为历史任务
  const beyondTolerance = {
    id: 24, url: "https://example.com/old.zip", filename: "old.zip",
    totalBytes: 5_000_000,
    startTime: new Date(swStartTime - 31000).toISOString(),
  };
  const result3 = evaluateDownload(beyondTolerance, settings, "extension-id", swStartTime);
  assert.equal(result3.eligible, false, "item beyond 30s tolerance should be rejected");
  assert.equal(result3.reason, "restored-history");
});

test("without swStartTime, falls back to state/progress checks only", () => {
  // swStartTime=0 时跳过时间校验，仅靠 bytesReceived/paused/state 兜底
  const pausedItem = {
    id: 30, url: "https://example.com/file.zip", filename: "file.zip",
    totalBytes: 5_000_000, paused: true,
    startTime: new Date(Date.now() - 86400000).toISOString(),
  };
  const result1 = evaluateDownload(pausedItem, settings, "extension-id", 0);
  assert.equal(result1.eligible, false, "paused item should be rejected even without swStartTime");
  assert.equal(result1.reason, "restored-history");

  // 干净的新任务，无 swStartTime 时应通过
  const freshItem = {
    id: 31, url: "https://example.com/file.zip", filename: "file.zip",
    totalBytes: 5_000_000, bytesReceived: 0, paused: false, state: "in_progress",
  };
  const result2 = evaluateDownload(freshItem, settings, "extension-id", 0);
  assert.equal(result2.eligible, true, "fresh item should pass without swStartTime");
});

test("interceptBrowserDownload skips restored history items without sending task", async () => {
  resetNotificationCooldownsForTest();
  const swStartTime = Date.now();
  const calls = [];
  const restoredItem = {
    id: 40, url: "https://example.com/restored.zip", finalUrl: "https://example.com/restored.zip",
    filename: "restored.zip", totalBytes: 5_000_000,
    startTime: new Date(swStartTime - 60000).toISOString(),
  };
  const downloads = {
    pause: async () => calls.push("pause"),
    search: async () => [restoredItem],
    resume: async () => calls.push("resume"),
    cancel: async () => calls.push("cancel"),
    erase: async () => calls.push("erase"),
  };
  const handled = await interceptBrowserDownload(restoredItem, {
    downloads, settings, runtimeId: "extension-id", wait: async () => {},
    sendTask: async () => { calls.push("send"); },
    swStartTime,
  });
  assert.equal(handled, false, "restored item should not be handled");
  assert.ok(!calls.includes("send"), "sendTask must NOT be called for restored items");
  assert.ok(!calls.includes("pause"), "pause must NOT be called for restored items");
  assert.ok(calls.includes("resume"), "resume should be called to let browser handle it");
});

test("re-evaluation passes for a download paused by the extension itself", () => {
  const swStartTime = Date.now();
  const pausedItem = {
    id: 50, url: "https://example.com/file.zip", finalUrl: "https://example.com/file.zip",
    filename: "file.zip", totalBytes: 3_000_000,
    paused: true, canResume: true, bytesReceived: 2048, state: "in_progress",
    startTime: new Date(swStartTime + 100).toISOString(),
  };
  // 首次评估（onCreated 入口）应拒绝：这些标志在真实新下载上意味着会话恢复。
  const first = evaluateDownload(pausedItem, settings, "extension-id", swStartTime);
  assert.equal(first.eligible, false);
  assert.equal(first.reason, "restored-history");
  // 重评估（扩展自己 pause() 之后）应放行：标志由拦截流程自身造成。
  const reevaluation = evaluateDownload(pausedItem, settings, "extension-id", swStartTime, { reevaluation: true });
  assert.equal(reevaluation.eligible, true);
  assert.equal(reevaluation.url, pausedItem.finalUrl);
});

test("interceptBrowserDownload completes takeover when search reflects the extension pause", async () => {
  // 回归测试（v0.6.9 修复）：真实 Chrome 中 pause() 之后 search() 返回的快照带
  // paused/canResume/bytesReceived，此前二次评估必被误判 restored-history，
  // 导致接管 100% 失效、下载全部回退浏览器。
  resetNotificationCooldownsForTest();
  const swStartTime = Date.now();
  const calls = [];
  const sent = [];
  const pausedSnapshot = {
    id: 51, url: "https://example.com/file.zip", finalUrl: "https://example.com/file.zip",
    filename: "file.zip", totalBytes: 3_000_000,
    paused: true, canResume: true, bytesReceived: 4096, state: "in_progress",
    startTime: new Date(swStartTime + 100).toISOString(),
  };
  const downloads = {
    pause: async () => calls.push("pause"),
    search: async () => [pausedSnapshot],
    cancel: async () => calls.push("cancel"),
    erase: async () => calls.push("erase"),
    resume: async () => calls.push("resume"),
  };
  const initial = { ...pausedSnapshot, paused: false, canResume: undefined, bytesReceived: 0 };
  const handled = await interceptBrowserDownload(initial, {
    downloads, settings, runtimeId: "extension-id", wait: async () => {},
    sendTask: async (...args) => { calls.push("send"); sent.push(args); },
    swStartTime,
  });
  assert.equal(handled, true, "paused-by-extension download must still be taken over");
  assert.deepEqual(calls, ["pause", "send", "cancel", "erase"]);
  assert.equal(sent[0][0], pausedSnapshot.finalUrl);
});

test("interceptBrowserDownload intercepts downloads that already received bytes before onCreated", async () => {
  resetNotificationCooldownsForTest();
  const swStartTime = Date.now();
  const calls = [];
  const sent = [];
  const activeItem = {
    id: 52, url: "https://example.com/file.zip", finalUrl: "https://example.com/file.zip",
    filename: "file.zip", totalBytes: 3_000_000,
    paused: false, canResume: true, bytesReceived: 65536, state: "in_progress",
    startTime: new Date(swStartTime + 100).toISOString(),
  };
  const downloads = {
    pause: async () => calls.push("pause"),
    search: async () => [{ ...activeItem, paused: true, bytesReceived: 131072 }],
    cancel: async () => calls.push("cancel"),
    erase: async () => calls.push("erase"),
    resume: async () => calls.push("resume"),
  };
  const handled = await interceptBrowserDownload(activeItem, {
    downloads, settings, runtimeId: "extension-id", wait: async () => {},
    sendTask: async (...args) => { calls.push("send"); sent.push(args); },
    swStartTime,
  });
  assert.equal(handled, true, "active download with initial bytesReceived > 0 must be taken over");
  assert.deepEqual(calls, ["pause", "send", "cancel", "erase"]);
  assert.equal(sent[0][0], activeItem.finalUrl);
});

test("skipUnpairedDownload falls back to browser and records reason when unpaired", async () => {
  resetNotificationCooldownsForTest();
  const originalChrome = globalThis.chrome;
  const stored = {};
  const messages = [];
  globalThis.chrome = {
    storage: {
      local: {
        get: async (key) => (key === "bridgeToken" ? {} : {}),
        set: async (entries) => { Object.assign(stored, entries); },
      },
      session: { get: async () => ({}), set: async () => {}, remove: async () => {} },
    },
  };
  try {
    const item = {
      id: 60, url: "https://example.com/file.zip", finalUrl: "https://example.com/file.zip",
      filename: "file.zip", totalBytes: 3_000_000,
    };
    const skipped = await skipUnpairedDownload(item, (...args) => messages.push(args));
    assert.equal(skipped, true, "unpaired download should be skipped (browser fallback)");
    assert.equal(stored.lastIgnored?.reason, "unpaired");
    assert.equal(messages.length, 1);
    assert.match(messages[0][0], /尚未与桌面端配对/);
    // 未配对提示按 5 分钟长周期节流，第二次不再弹。
    const skippedAgain = await skipUnpairedDownload(item, (...args) => messages.push(args));
    assert.equal(skippedAgain, true);
    assert.equal(messages.length, 1, "unpaired notification must be throttled");
  } finally {
    globalThis.chrome = originalChrome;
  }
});

test("skipUnpairedDownload returns false when bridge token exists", async () => {
  resetNotificationCooldownsForTest();
  const originalChrome = globalThis.chrome;
  globalThis.chrome = {
    storage: {
      local: { get: async () => ({ bridgeToken: "token" }), set: async () => {} },
      session: { get: async () => ({}), set: async () => {}, remove: async () => {} },
    },
  };
  try {
    const skipped = await skipUnpairedDownload(
      { url: "https://example.com/a.zip", filename: "a.zip" },
      () => assert.fail("已配对时不应发通知"),
    );
    assert.equal(skipped, false);
  } finally {
    globalThis.chrome = originalChrome;
  }
});

test("respects desktop-side takeover switch when provided", () => {
  const swStartTime = Date.now();
  const item = {
    id: 70, url: "https://example.com/file.zip", finalUrl: "https://example.com/file.zip",
    filename: "file.zip", totalBytes: 3_000_000,
    startTime: new Date(swStartTime + 100).toISOString(),
  };
  // 桌面端开关未知（旧桌面端/离线，字段缺失）：不阻断。
  const unknown = evaluateDownload(item, settings, "extension-id", swStartTime);
  assert.equal(unknown.eligible, true);
  // 桌面端显式关闭接管：拒绝并给出独立原因。
  const disabled = evaluateDownload(item, { ...settings, desktopTakeoverEnabled: false }, "extension-id", swStartTime);
  assert.equal(disabled.eligible, false);
  assert.equal(disabled.reason, "desktop-disabled");
  // 桌面端开启（true）：正常评估。
  const enabled = evaluateDownload(item, { ...settings, desktopTakeoverEnabled: true }, "extension-id", swStartTime);
  assert.equal(enabled.eligible, true);
});

// ---- P2-10：站点记忆选择（siteChoices） ----

const siteItem = {
  id: 80, url: "https://cdn.example.com/file.zip", finalUrl: "https://cdn.example.com/file.zip",
  filename: "file.zip", totalBytes: 3_000_000,
};

test("siteChoices: 记住 bypass 的站点直接放行", () => {
  const result = evaluateDownload(siteItem, {
    ...settings, siteChoices: { "example.com": "bypass" },
  }, "extension-id");
  assert.equal(result.eligible, false);
  assert.equal(result.reason, "site-bypass");
});

test("siteChoices: 记住 take 的站点跳过大小/类型/白名单限制", () => {
  const restrictive = {
    ...settings,
    minSizeMb: 100,           // 3 MB 文件本应因大小放行
    extensions: ["iso"],      // zip 本应因类型放行
    allowHosts: ["other.com"], // 本应因白名单放行
    siteChoices: { "example.com": "take" },
  };
  const result = evaluateDownload(siteItem, restrictive, "extension-id");
  assert.equal(result.eligible, true);
});

test("siteChoices: take 不越过黑名单与桌面端开关等安全限制", () => {
  const blocked = evaluateDownload(siteItem, {
    ...settings, blockHosts: ["cdn.example.com"], siteChoices: { "example.com": "take" },
  }, "extension-id");
  assert.equal(blocked.eligible, false);
  assert.equal(blocked.reason, "blocked-host");

  const desktopOff = evaluateDownload(siteItem, {
    ...settings, desktopTakeoverEnabled: false, siteChoices: { "example.com": "take" },
  }, "extension-id");
  assert.equal(desktopOff.eligible, false);
  assert.equal(desktopOff.reason, "desktop-disabled");
});

test("siteChoices: 仅精确域名或子域命中，无关域名不受影响", () => {
  const unrelated = evaluateDownload(siteItem, {
    ...settings, siteChoices: { "notexample.com": "bypass" },
  }, "extension-id");
  assert.equal(unrelated.eligible, true);
  // 非法取值不生效。
  const invalidValue = evaluateDownload(siteItem, {
    ...settings, siteChoices: { "example.com": "whatever" },
  }, "extension-id");
  assert.equal(invalidValue.eligible, true);
});

// ---- P0-4：接管看门狗 recoverStuckTakeovers ----

import { recoverStuckTakeovers, TAKEOVER_STUCK_MS, markPendingTakeover } from "./interceptor.js";

function makeWatchdogDeps({ sessionData, downloadsById, now }) {
  const sessionStore = { ...sessionData };
  const resumed = [];
  const downloads = {
    search: async ({ id }) => [downloadsById[id]] ?? [],
    resume: async (id) => { resumed.push(id); },
  };
  const session = {
    get: async (key) => ({ [key]: { ...sessionStore[key] } }),
    set: async (entries) => { Object.assign(sessionStore, entries); },
  };
  return { downloads, session, resumed, sessionStore, now: now || Date.now() };
}

test("watchdog: 超龄且仍暂停的下载被恢复并移除标记", async () => {
  const now = Date.now();
  const deps = makeWatchdogDeps({
    now,
    sessionData: { pendingTakeover: { 101: now - TAKEOVER_STUCK_MS - 1000 } },
    downloadsById: { 101: { id: 101, paused: true } },
  });
  const { recovered, remaining } = await recoverStuckTakeovers(deps);
  assert.deepEqual(recovered, [101]);
  assert.deepEqual(remaining, {});
  assert.deepEqual(deps.resumed, [101]);
});

test("watchdog: 未超龄的标记保留不动", async () => {
  const now = Date.now();
  const pending = { 102: now - 1000 };
  const deps = makeWatchdogDeps({
    now, sessionData: { pendingTakeover: pending },
    downloadsById: { 102: { id: 102, paused: true } },
  });
  const { recovered, remaining } = await recoverStuckTakeovers(deps);
  assert.deepEqual(recovered, []);
  assert.deepEqual(remaining, pending);
  assert.deepEqual(deps.resumed, []);
});

test("恢复 API 暂时失败时保留恢复记录，成功后再清理", async () => {
  const now = Date.now();
  const pendingTakeover = {
    201: now - TAKEOVER_STUCK_MS,
    202: { ts: now - TAKEOVER_STUCK_MS, phase: "task-sent" },
  };
  const deps = makeWatchdogDeps({ now, sessionData: { pendingTakeover }, downloadsById: {
    201: { paused: true }, 202: { paused: true },
  } });
  const unavailable = async () => { throw new Error("浏览器暂不可用"); };
  deps.downloads.resume = deps.downloads.cancel = unavailable;
  let erased = false;
  deps.downloads.erase = async () => { erased = true; };
  assert.deepEqual((await recoverStuckTakeovers(deps)).remaining, pendingTakeover);
  assert.equal(erased, false);
  deps.downloads.resume = deps.downloads.cancel = async () => {};
  const result = await recoverStuckTakeovers(deps);
  assert.deepEqual(result, { recovered: [201], cancelled: [202], remaining: {} });
  assert.ok(erased);
});

test("临时下载地址和桥接原始错误不会保存在接管历史或恢复记录", async (t) => {
  const { recordIgnoredDownload } = await import("./interceptor.js");
  const writes = [];
  t.mock.method(chrome.storage.local, "set", async (entry) => { writes.push(entry); });
  const url = "https://example.com/file.zip?token=fixture-private";
  const item = { id: 203, url, referrer: "https://user:fixture-private@example.com/", totalBytes: 2000000 };
  await recordIgnoredDownload(item, "bypass");
  await markPendingTakeover(item.id, { url });
  assert.equal(sessionStore.pendingTakeover["203"].url, "");
  await interceptBrowserDownload(item, {
    downloads: { search: async () => [item], pause: async () => {}, resume: async () => {} },
    settings, runtimeId: "extension-id", wait: async () => {},
    sendTask: async () => { throw new Error("upstream fixture-private"); },
  });
  assert.ok(writes.length >= 2);
  assert.ok(!JSON.stringify(writes).includes("fixture-private"));
});

test("确认期间被删除、取消或已完成的浏览器下载不会创建桌面任务", async () => {
  const item = { id: 321, url: "https://example.com/file", totalBytes: 2000000, state: "in_progress" };
  for (const fresh of [[], [{ ...item, state: "interrupted" }], [{ ...item, state: "complete" }]]) {
    let sent = false;
    const handled = await interceptBrowserDownload(item, {
      downloads: { search: async () => fresh, resume: async () => {}, pause: async () => {} },
      settings, runtimeId: "extension-id", wait: async () => {},
      sendTask: async () => { sent = true; },
    });
    assert.equal(handled, false);
    assert.equal(sent, false);
  }
});

test("watchdog: 下载已被接管完成（不存在/非暂停）时只清除标记，不误恢复", async () => {
  const now = Date.now();
  const deps = makeWatchdogDeps({
    now,
    sessionData: { pendingTakeover: { 103: now - TAKEOVER_STUCK_MS, 104: now - TAKEOVER_STUCK_MS } },
    downloadsById: { 104: { id: 104, paused: false, state: "complete" } },
  });
  const { recovered, remaining } = await recoverStuckTakeovers(deps);
  assert.deepEqual(recovered, []);
  assert.deepEqual(remaining, {});
  assert.deepEqual(deps.resumed, []);
});

test("watchdog: storage.session 不可用时安全返回空结果", async () => {
  const result = await recoverStuckTakeovers({ session: undefined, downloads: { search: async () => [] } });
  assert.deepEqual(result.recovered, []);
  assert.deepEqual(result.remaining, {});
});

// ---- P0-4 修复：pause 前必须先持久化恢复记录（浮层确认期死亡可恢复）----

test("watchdog: SW 在浮层确认期死亡（已 pause 未进入接管流程），重启后恢复该下载", async () => {
  // 1. 复现 background onCreated 修复后的顺序：先经 markPendingTakeover 把恢复
  //    记录（phase=confirming）写入 storage.session，再执行 pause()。随后 SW
  //    终止——内存态全部丢失，仅剩记录与浏览器里被暂停的下载。
  const persisted = await markPendingTakeover(105, { url: "https://example.com/big.zip", phase: "confirming" });
  assert.equal(persisted, true, "首次 pause 之前恢复记录必须已持久化");
  const record = sessionStore.pendingTakeover?.["105"];
  assert.equal(record.phase, "confirming");
  assert.equal(record.url, "https://example.com/big.zip");
  assert.ok(Number.isFinite(record.ts), "记录应包含写入时间戳");

  // 2. SW 重启：background 启动时立即执行一次看门狗检查，此时已超龄。
  const deps = makeWatchdogDeps({
    now: record.ts + TAKEOVER_STUCK_MS + 1000,
    sessionData: { pendingTakeover: JSON.parse(JSON.stringify(sessionStore.pendingTakeover)) },
    downloadsById: { 105: { id: 105, paused: true } },
  });
  const { recovered, remaining } = await recoverStuckTakeovers(deps);
  assert.deepEqual(recovered, [105], "已暂停但未接管的下载应被看门狗恢复放行");
  assert.deepEqual(deps.resumed, [105]);
  assert.deepEqual(remaining, {});
  delete sessionStore.pendingTakeover["105"]; // 清理，避免影响同文件后续用例
});

test("watchdog: 任务已发送（task-sent）后 SW 死亡，重启后取消浏览器下载而非 resume（防重复文件）", async () => {
  const now = Date.now();
  const calls = [];
  const deps = makeWatchdogDeps({
    now,
    sessionData: {
      pendingTakeover: {
        106: { ts: now - TAKEOVER_STUCK_MS - 1, url: "https://example.com/a.zip", phase: "task-sent" },
      },
    },
    downloadsById: { 106: { id: 106, paused: true } },
  });
  deps.downloads.cancel = async (id) => calls.push(`cancel:${id}`);
  deps.downloads.erase = async (query) => calls.push(`erase:${query.id}`);
  const { recovered, cancelled, remaining } = await recoverStuckTakeovers(deps);
  assert.deepEqual(recovered, [], "task-sent 阶段绝不能 resume，否则与桌面任务产生重复文件");
  assert.deepEqual(cancelled, [106]);
  assert.deepEqual(calls, ["cancel:106", "erase:106"]);
  assert.deepEqual(remaining, {});
});

test("接管成功后清除恢复记录，且记录先于 pause 落盘", async () => {
  const calls = [];
  const fresh = { id: 107, url: "https://example.com/f.zip", finalUrl: "https://example.com/f.zip", filename: "f.zip", totalBytes: 3_000_000 };
  const downloads = {
    pause: async () => {
      calls.push("pause");
      assert.ok(sessionStore.pendingTakeover?.["107"], "pause 发生时恢复记录必须已存在");
    },
    search: async () => [fresh],
    cancel: async () => calls.push("cancel"),
    erase: async () => calls.push("erase"),
    resume: async () => calls.push("resume"),
  };
  const handled = await interceptBrowserDownload(fresh, {
    downloads, settings, runtimeId: "extension-id", wait: async () => {},
    sendTask: async () => { calls.push("send"); return { id: "task-lifecycle-1" }; },
  });
  assert.equal(handled, true);
  assert.deepEqual(calls, ["pause", "send", "cancel", "erase"]);
  assert.equal(sessionStore.pendingTakeover?.["107"], undefined, "接管完成后恢复记录应被清除");
});

test("桌面端离线回退时恢复下载并清除恢复记录", async () => {
  resetNotificationCooldownsForTest();
  const calls = [];
  const item = { id: 108, url: "https://example.com/offline.zip", finalUrl: "https://example.com/offline.zip", filename: "offline.zip", totalBytes: 3_000_000 };
  const downloads = {
    pause: async () => calls.push("pause"),
    search: async () => [item],
    resume: async () => calls.push("resume"),
    cancel: async () => calls.push("cancel"),
    erase: async () => calls.push("erase"),
  };
  const handled = await interceptBrowserDownload(item, {
    downloads, settings, runtimeId: "extension-id", wait: async () => {},
    sendTask: async () => { throw new TypeError("Failed to fetch"); },
    notify: () => {},
  });
  assert.equal(handled, false);
  assert.deepEqual(calls, ["pause", "resume"], "离线回退必须恢复浏览器下载");
  assert.equal(sessionStore.pendingTakeover?.["108"], undefined, "回退后恢复记录必须被清除");
});

// ---- 最小文件大小与归档/安装包免除过滤测试 ----

test("evaluateDownload: 默认 minSizeMb=0 时不限文件大小，小文件正常接管", () => {
  const smallItem = {
    id: 501,
    url: "https://example.com/small.pdf",
    finalUrl: "https://example.com/small.pdf",
    filename: "small.pdf",
    totalBytes: 50_000,
    bytesReceived: 0,
    state: "in_progress",
  };
  const res = evaluateDownload(smallItem, { ...settings, minSizeMb: 0 }, "extension-id");
  assert.equal(res.eligible, true);
  assert.equal(res.fileName, "small.pdf");
});

test("evaluateDownload: 归档文件与其他格式同样遵守明确大小阈值", () => {
  const m8Item = {
    id: 519,
    url: "https://github.com/maobukeai/M8/releases/download/v3.7.8/M8.zip",
    finalUrl: "https://release-assets.githubusercontent.com/github-production-release-asset/1184278929/fba40628.zip",
    filename: "M8.zip",
    totalBytes: 1010747,
    bytesReceived: 0,
    state: "in_progress",
  };
  // 1. 默认 0 MB（不限）：接管
  const resDefault = evaluateDownload(m8Item, { ...settings, minSizeMb: 0 }, "extension-id");
  assert.equal(resDefault.eligible, true);
  assert.equal(resDefault.fileName, "M8.zip");

  // 用户设置 5 MB 时，较小的 ZIP 也必须交还浏览器。
  const resExempt = evaluateDownload(m8Item, { ...settings, minSizeMb: 5 }, "extension-id");
  assert.equal(resExempt.eligible, false);
  assert.equal(resExempt.reason, "size");
});

test("evaluateDownload: 非归档/非安装包文件在设定 minSizeMb > 0 时正常受阈值限制", () => {
  const pdfItem = {
    id: 520,
    url: "https://example.com/paper.pdf",
    finalUrl: "https://example.com/paper.pdf",
    filename: "paper.pdf",
    totalBytes: 500_000, // 约 0.5 MB
    bytesReceived: 0,
    state: "in_progress",
  };
  // minSizeMb = 1 (1MB)，0.5 MB < 1 MB 拒绝
  const resBlocked = evaluateDownload(pdfItem, { ...settings, minSizeMb: 1 }, "extension-id");
  assert.equal(resBlocked.eligible, false);
  assert.equal(resBlocked.reason, "size");

  // minSizeMb = 0 (不限大小) 放行
  const resAllowed = evaluateDownload(pdfItem, { ...settings, minSizeMb: 0 }, "extension-id");
  assert.equal(resAllowed.eligible, true);
});

test("Unknown file sizes safely remain in browser when a minimum was explicitly set", () => {
  for (const totalBytes of [-1, 0]) {
    const result = evaluateDownload({ url: "https://example.com/archive.zip", filename: "archive.zip", totalBytes },
      { ...settings, minSizeMb: 1 }, "extension-id");
    assert.equal(result.eligible, false);
    assert.equal(result.reason, "size-unknown");
  }
});

test("evaluateDownload: POST 表单导出与 blob/data 特殊协议安全放行由浏览器原生下载", () => {
  const postItem = {
    id: 530,
    url: "https://example.com/api/export",
    method: "POST",
    filename: "export.xlsx",
    totalBytes: 200_000,
    state: "in_progress",
  };
  const resPost = evaluateDownload(postItem, settings, "extension-id");
  assert.equal(resPost.eligible, false);
  assert.equal(resPost.reason, "post-method");

  const blobItem = {
    id: 531,
    url: "blob:https://example.com/uuid-blob-1234",
    filename: "report.pdf",
    totalBytes: 150_000,
    state: "in_progress",
  };
  const resBlob = evaluateDownload(blobItem, settings, "extension-id");
  assert.equal(resBlob.eligible, false);
  assert.equal(resBlob.reason, "scheme");

  const dataItem = {
    id: 532,
    url: "data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==",
    filename: "tiny.png",
    totalBytes: 100,
    state: "in_progress",
  };
  const resData = evaluateDownload(dataItem, settings, "extension-id");
  assert.equal(resData.eligible, false);
  assert.equal(resData.reason, "scheme");
});

test("getDownloadAuthHeaders: 自动按目标 URL 提取 Cookie 并注入完整 User-Agent/Referer/Accept 上下文", async () => {
  const mockCookiesApi = {
    getAllCookieStores: async () => [{ id: "normal", tabIds: [1] }],
    getAll: async ({ url }) => {
      if (url.includes("download.internal.net")) {
        return [
          { name: "download_token", value: "sec_987" },
          { name: "auth_session", value: "sess_654" },
        ];
      }
      return [];
    },
  };

  const item = {
    url: "https://download.internal.net/files/package.tar.gz",
    referrer: "https://portal.internal.net/downloads",
  };
  const tab = {
    id: 1,
    url: "https://portal.internal.net/downloads",
  };

  const headers = await getDownloadAuthHeaders(item, { cookies: mockCookiesApi, tab });
  assert.equal(headers["Cookie"], "download_token=sec_987; auth_session=sess_654");
  assert.equal(headers["Referer"], "https://portal.internal.net/downloads");
  assert.equal(headers["Accept"], "*/*");
  assert.ok(headers["User-Agent"]);
  assert.ok(headers["Accept-Language"]);
});

test("interceptBrowserDownload: 携带 cookies 与 tab 时自动向 sendTask 注入完整认证头", async () => {
  const calls = [];
  const fresh = {
    id: 777,
    url: "https://auth.example.com/files/dataset.zip",
    finalUrl: "https://auth.example.com/files/dataset.zip",
    filename: "dataset.zip",
    totalBytes: 5_000_000,
    referrer: "https://auth.example.com/dashboard",
  };
  const downloads = {
    pause: async () => calls.push("pause"),
    search: async () => [fresh],
    cancel: async () => calls.push("cancel"),
    erase: async () => calls.push("erase"),
    resume: async () => calls.push("resume"),
  };
  const mockCookies = {
    getAllCookieStores: async () => [{ id: "normal", tabIds: [1] }],
    getAll: async () => [
      { name: "token", value: "jwt_abc" },
      { name: "env", value: "prod" },
    ],
  };
  const tab = { id: 1, url: "https://auth.example.com/dashboard" };
  const sent = [];

  const handled = await interceptBrowserDownload(fresh, {
    downloads,
    settings,
    runtimeId: "extension-id",
    wait: async () => {},
    cookies: mockCookies,
    tab,
    sendTask: async (...args) => {
      calls.push("send");
      sent.push(args);
      return { id: "desktop-task-123" };
    },
  });

  assert.equal(handled, true);
  assert.deepEqual(calls, ["pause", "send", "cancel", "erase"]);
  assert.equal(sent[0][0], fresh.finalUrl);
  const headers = sent[0][2].headers;
  assert.equal(headers["Cookie"], "token=jwt_abc; env=prod");
  assert.equal(headers["Referer"], fresh.referrer);
  assert.equal(headers["Accept"], "*/*");
  assert.ok(headers["User-Agent"]);
  assert.ok(headers["Accept-Language"]);
});

test("interceptBrowserDownload: 桌面端返回 500 错误时安全回退并恢复浏览器原生下载", async () => {
  resetNotificationCooldownsForTest();
  const calls = [];
  const item = {
    id: 888,
    url: "https://example.com/report.zip",
    finalUrl: "https://example.com/report.zip",
    filename: "report.zip",
    totalBytes: 2_000_000,
  };
  const downloads = {
    pause: async () => calls.push("pause"),
    search: async () => [item],
    resume: async () => calls.push("resume"),
    cancel: async () => calls.push("cancel"),
    erase: async () => calls.push("erase"),
  };
  const messages = [];
  const handled = await interceptBrowserDownload(item, {
    downloads,
    settings,
    runtimeId: "extension-id",
    wait: async () => {},
    sendTask: async () => {
      throw new Error("HTTP 500 Internal Server Error");
    },
    notify: (...args) => messages.push(args),
  });

  assert.equal(handled, false);
  assert.deepEqual(calls, ["pause", "resume"]);
  assert.ok(messages.some((m) => m[0].includes("接管失败") || m[1].includes("500")));
});

test("getDownloadAuthHeaders: 跨域 CDN 仅接收目标域 Cookie，不拼接来源页面身份", async () => {
  const mockCookiesApi = {
    getAllCookieStores: async () => [{ id: "normal", tabIds: [1] }],
    getAll: async ({ url }) => {
      if (url.includes("files.example.com")) {
        return [
          { name: "token", value: "file_token_123" },
          { name: "shared", value: "from_files" },
        ];
      }
      if (url.includes("app.example.com")) {
        return [
          { name: "session_id", value: "sess_web_789" },
          { name: "shared", value: "from_app" },
        ];
      }
      return [];
    },
  };

  const item = {
    url: "https://files.example.com/export/data.csv",
    referrer: "https://app.example.com/reports",
  };
  const tab = {
    id: 1,
    url: "https://app.example.com/reports",
  };

  const headers = await getDownloadAuthHeaders(item, { cookies: mockCookiesApi, tab });
  assert.equal(headers["Cookie"], "token=file_token_123; shared=from_files");
  assert.equal(headers["Referer"], "https://app.example.com/reports");
});

test("evaluateDownload: 只要 url 或 finalUrl 包含 filesystem/chrome-extension/blob 均安全放行", () => {
  const fsItem = {
    id: 533,
    url: "filesystem:chrome-extension://some-ext/temporary/exported.txt",
    finalUrl: "https://example.com/exported.txt",
    state: "in_progress",
  };
  const resFs = evaluateDownload(fsItem, settings, "extension-id");
  assert.equal(resFs.eligible, false);
  assert.equal(resFs.reason, "scheme");

  const extItem = {
    id: 534,
    url: "https://example.com/file.zip",
    finalUrl: "chrome-extension://abcdefghijklmnop/download.zip",
    state: "in_progress",
  };
  const resExt = evaluateDownload(extItem, settings, "extension-id");
  assert.equal(resExt.eligible, false);
  assert.equal(resExt.reason, "scheme");
});

test("getDownloadAuthHeaders: 自动提取 URL query 中的 token 与 pin 转化为 x-qr-token 与 x-pin 请求头", async () => {
  const item = {
    url: "http://192.168.1.50:8080/api/download/file.bin?token=qr_tok_abc123&pin=8899",
    referrer: "http://192.168.1.50:8080/share?token=fallback_tok",
  };
  const headers = await getDownloadAuthHeaders(item, {});
  assert.equal(headers["x-qr-token"], "qr_tok_abc123");
  assert.equal(headers["x-pin"], "8899");
});
