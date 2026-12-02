import { IGNORED_HISTORY_MAX, pushIgnoredEntry } from "./ignored-history.js";
import { buildCookieHeader } from "./auth-download.js";
import { readTargetCookies } from "./cookie-context.js";
import { baiduDownloadHeaders, baiduTakeoverBlockReason, isBaiduDownload, verifyBaiduDownload } from "./baidu-download.js";

const HTTP_URL = /^https?:/i;

// 历史记录会持久化。带认证信息、查询串或片段的链接只交给当前下载。
function historyUrl(value) {
  try {
    const url = new URL(value);
    if (HTTP_URL.test(url.protocol) && !url.username && !url.password && !url.search && !url.hash) return value;
  } catch { /* 非网页地址没有可重试的历史链接。 */ }
  return "";
}

const sleep = (milliseconds) => new Promise((resolve) => setTimeout(resolve, milliseconds));
const host = (url) => {
  try { return new URL(url).hostname.toLowerCase(); } catch { return ""; }
};
const matchesHost = (hostname, rules) => rules.some((rule) => hostname === rule || hostname.endsWith(`.${rule}`));
const basename = (value = "") => value.split(/[\\/]/).pop() || "";
const extensionFrom = (item, urls) => {
  const candidates = [basename(item.filename), ...urls.map((url) => {
    try { return basename(new URL(url).pathname); } catch { return ""; }
  })];
  for (const candidate of candidates) {
    const match = candidate.match(/\.([a-z0-9]{1,12})$/i);
    if (match) return match[1].toLowerCase();
  }
  return "";
};

/// 文件类型列表供界面/兼容调用使用；任何类型均遵守用户设定的体积阈值。
export const ARCHIVE_AND_EXEC_EXTENSIONS = new Set([
  "zip", "rar", "7z", "tar", "gz", "tgz", "bz2", "xz",
  "exe", "msi", "apk", "dmg", "pkg", "iso", "torrent"
]);

/// 解析站点记忆选择（浮层"记住对此站点的选择"）。
///
/// `settings.siteChoices` 形如 `{ "example.com": "take" | "bypass" }`，
/// 匹配规则与主机规则一致（精确或子域）。返回命中的值或 null。
/// "bypass" 放行；"take" 强制接管（跳过 allowHosts/后缀/大小检查，
/// 但不越过 blockHosts、桌面端开关与配对状态等安全限制）。
const resolveSiteChoice = (hosts, choices) => {
  for (const hostname of hosts) {
    for (const [choiceHost, value] of Object.entries(choices || {})) {
      if ((value === "take" || value === "bypass") && matchesHost(hostname, [choiceHost])) {
        return value;
      }
    }
  }
  return null;
};

export function evaluateDownload(item, settings, runtimeId, swStartTime = 0, options = {}) {
  if (!settings.intercept) return { eligible: false, reason: "disabled" };
  // 桌面端"允许浏览器扩展接管下载"关闭时不接管（扩展与桌面端设置取交集；
  // 字段缺失表示桌面端离线或为旧版本，此时不阻断，交由发送失败回退路径兜底）。
  if (settings.desktopTakeoverEnabled === false) return { eligible: false, reason: "desktop-disabled" };
  if (Date.now() < Number(settings.bypassUntil || 0)) return { eligible: false, reason: "bypass" };
  if (item.byExtensionId === runtimeId) return { eligible: false, reason: "self" };
  // 其它扩展（如其它下载管理器）发起的下载不接管，避免双重管理与互相取消。
  if (item.byExtensionId && item.byExtensionId !== runtimeId) {
    return { eligible: false, reason: "other-extension" };
  }

  // 校验浏览器重启/会话恢复载入的历史 DownloadItem：
  // 1. 若 item.startTime 早于扩展 Service Worker 启动时间（容许 30 秒误差以容纳 SW 唤醒冷启动延迟），属于历史任务。
  if (swStartTime && item.startTime) {
    const itemStartTime = new Date(item.startTime).getTime();
    if (!isNaN(itemStartTime) && itemStartTime < swStartTime - 30_000) {
      return { eligible: false, reason: "restored-history" };
    }
  }

  // 2. 若 item 处于非 in_progress 状态（interrupted / complete / cancelled）或已被暂停，属于历史恢复任务，不予拦截。
  //    注意：Chromium 在发起新下载时，网络流往往先于扩展事件到达，此时 bytesReceived > 0 且
  //    支持 Range 时 canResume 均为正常现象，绝对不能作为历史任务拒绝拦截！
  //    若文件已经 100% 下载完毕（bytesReceived >= totalBytes 且 totalBytes > 0），无需拦截。
  if (item.totalBytes > 0 && item.bytesReceived >= item.totalBytes) {
    return { eligible: false, reason: "restored-history" };
  }
  if ((!options.reevaluation && item.paused) || (item.state && item.state !== "in_progress")) {
    return { eligible: false, reason: "restored-history" };
  }

  if (item.method && item.method.toUpperCase() === "POST") {
    return { eligible: false, reason: "post-method" };
  }
  if ([item.url, item.finalUrl].some((u) => /^(?:blob|data|file|filesystem|chrome-extension|moz-extension|about):/i.test(u || ""))) {
    return { eligible: false, reason: "scheme" };
  }
  // 局域网互联打包下载是 POST 表单流。如果浏览器下载事件中捕获到的 URL 是 /api/download/batch，
  // 但 URL 中并没有包含任何 files 参数（表明是 iframe 表单触发但浏览器未保留 POST body 的裸 GET），
  // 严禁将这种裸 GET 当成有效任务拦截，否则会下发一个空 batch 任务导致服务端返回 400 且名称为 batch
  if ([item.url, item.finalUrl].some((u) => u && /\/api\/download\/batch(?:\?.*)?$/i.test(u) && !/[?&]files=/i.test(u))) {
    return { eligible: false, reason: "landisk-batch-without-body" };
  }

  const urls = [...new Set([item.finalUrl, item.url].filter((url) => HTTP_URL.test(url || "")))];
  if (!urls.length) return { eligible: false, reason: "scheme" };
  const hosts = urls.map(host).filter(Boolean);
  if (hosts.some((hostname) => matchesHost(hostname, settings.blockHosts || []))) {
    return { eligible: false, reason: "blocked-host" };
  }
  const siteChoice = resolveSiteChoice(hosts, settings.siteChoices);
  if (siteChoice === "bypass") return { eligible: false, reason: "site-bypass" };
  const forcedTake = siteChoice === "take";

  if (!forcedTake && (settings.allowHosts || []).length && !hosts.some((hostname) => matchesHost(hostname, settings.allowHosts))) {
    return { eligible: false, reason: "not-allowed-host" };
  }
  const extension = extensionFrom(item, urls);
  if (!forcedTake && (settings.extensions || []).length && !settings.extensions.includes(extension)) {
    return { eligible: false, reason: "extension" };
  }
  const minimum = Number(settings.minSizeMb || 0) * 1024 * 1024;
  if (!forcedTake && minimum > 0 && !(item.totalBytes > 0)) return { eligible: false, reason: "size-unknown" };
  if (!forcedTake && minimum > 0 && item.totalBytes > 0 && item.totalBytes < minimum) {
    return { eligible: false, reason: "size" };
  }

  return {
    eligible: true,
    url: HTTP_URL.test(item.finalUrl || "") ? item.finalUrl : item.url,
    fileName: basename(item.filename),
    headers: item.referrer ? { Referer: item.referrer } : {},
  };
}

/// 等待重定向链稳定（自适应，P1-8）。
///
/// 原实现在 onDeterminingFilename 挂起期间 `downloads.search()` 返回空 `filename`，
/// 导致轮询空跑满 ~1.9 秒。现在结合 `onDeterminingFilename` 捕获到的建议文件名与
/// `finalUrl`：一旦就绪立即 0ms 放行，否则在重定向期间按事件唤醒或短轮询推进。
export async function refreshDownload(downloads, initial, wait = sleep, options = {}) {
  const mergeDetermining = (item) => {
    const info = options.getDeterminingInfo?.(initial.id);
    if (!info) return item;
    return {
      ...item,
      filename: item.filename || info.filename || "",
      finalUrl: item.finalUrl || info.finalUrl || "",
      totalBytes: item.totalBytes > 0 ? item.totalBytes : (info.totalBytes > 0 ? info.totalBytes : item.totalBytes),
    };
  };
  let current = mergeDetermining(initial);
  let previousFinalUrl = current.finalUrl || "";
  if (previousFinalUrl && current.filename) {
    const [fresh] = await downloads.search({ id: initial.id });
    if (!fresh) throw new Error("浏览器下载已移除");
    current = mergeDetermining(fresh);
    if ((current.finalUrl || "") === previousFinalUrl && current.filename) {
      return current;
    }
    previousFinalUrl = current.finalUrl || "";
  }
  for (const delay of [40, 80, 150, 250, 350, 450]) {
    if (options.waitForDetermining && !options.getDeterminingInfo?.(initial.id)) {
      await Promise.race([wait(delay), options.waitForDetermining(initial.id, delay)]);
    } else {
      await wait(delay);
    }
    const [fresh] = await downloads.search({ id: initial.id });
    if (!fresh) throw new Error("浏览器下载已移除");
    current = mergeDetermining(fresh);
    const finalUrl = current.finalUrl || "";
    const determined = Boolean(options.getDeterminingInfo?.(initial.id)?.filename);
    const stable = Boolean(finalUrl && (finalUrl === previousFinalUrl || determined));
    previousFinalUrl = finalUrl;
    if (stable && current.filename) break;
  }
  return current;
}

// ---- 接管看门狗（P0-4）----
//
// MV3 Service Worker 随时可能被回收。如果 SW 在"已 pause、尚未 resume/cancel"
// 之间死亡，浏览器下载会永久停留在暂停状态。pause 前把下载 ID 记入
// storage.session（随浏览器会话存续，跨 SW 重启可读），退出接管流程时清除；
// background 的 alarms 看门狗定期调用 recoverStuckTakeovers 恢复超龄条目。
//
// 记录形态：{ [下载项 id]: { ts, url, phase } }
//   - ts：写入时间戳，看门狗据此判断超龄（兼容旧版纯时间戳数字）。
//   - url：下载地址，供 SW 重启后诊断。
//   - phase：恢复决策依据，见 PENDING_TAKEOVER_PHASES。
// 顺序强约束：任何 chrome.downloads.pause() 之前必须先成功写入本记录；
// 写入失败时调用方必须放弃暂停（宁可不暂停，也不留下无法恢复的暂停态）。
export const TAKEOVER_STUCK_MS = 90_000;

// 记录阶段：
//   confirming —— 已（或即将）暂停，浮层确认中，尚未进入接管流程；
//   sending    —— 接管流程进行中（刷新 URL、发送任务）；
//   task-sent  —— 桌面任务已发送、浏览器下载待取消，此阶段死亡时按"取消"
//                 恢复（防重复文件），绝不 resume。
const PENDING_TAKEOVER_PHASES = new Set(["confirming", "sending", "task-sent"]);

// storage.session 的读写是异步的，并发下载同时到达时"读-改-写"会互相覆盖、
// 丢失记录。MV3 同一时刻只有一个 SW 实例，模块级串行队列即可保证
// mark/clear 对 pendingTakeover 映射的更新互不踩踏。
let pendingTakeoverQueue = Promise.resolve();
function withPendingTakeoverLock(task) {
  const next = pendingTakeoverQueue.then(task, task);
  pendingTakeoverQueue = next.catch(() => {});
  return next;
}

/// 写入/刷新某下载项的接管恢复记录。返回是否已持久化：
/// false 表示 storage.session 不可用或写入失败，调用方不得执行首次 pause()。
export async function markPendingTakeover(id, meta = {}) {
  return withPendingTakeoverLock(async () => {
    try {
      const session = chrome.storage?.session;
      if (!session?.get || !session?.set) return false;
      const { pendingTakeover = {} } = await session.get("pendingTakeover");
      pendingTakeover[String(id)] = {
        ts: Date.now(),
        url: historyUrl(meta.url),
        phase: PENDING_TAKEOVER_PHASES.has(meta.phase) ? meta.phase : "sending",
      };
      await session.set({ pendingTakeover });
      return true;
    } catch { /* 标记失败不阻断接管；调用方据此跳过暂停。 */ return false; }
  });
}

/// 清除某下载项的接管恢复记录（幂等）。
export async function clearPendingTakeover(id) {
  return withPendingTakeoverLock(async () => {
    try {
      const session = chrome.storage?.session;
      if (!session?.get || !session?.set) return;
      const { pendingTakeover = {} } = await session.get("pendingTakeover");
      if (!(String(id) in pendingTakeover)) return;
      delete pendingTakeover[String(id)];
      await session.set({ pendingTakeover });
    } catch {}
  });
}

// 如果浏览器暂时无法恢复下载，保留接管记录供下次看门狗重试。
export async function releaseBrowserDownload(downloads, id) {
  try { await downloads.resume(id); }
  catch { return false; }
  await clearPendingTakeover(id);
  return true;
}

/// 读取记录条目的时间戳与阶段（兼容旧版纯时间戳数字形态）。
const pendingEntryInfo = (entry) => {
  if (entry && typeof entry === "object") {
    return { ts: Number(entry.ts || 0), phase: PENDING_TAKEOVER_PHASES.has(entry.phase) ? entry.phase : "sending" };
  }
  return { ts: Number(entry || 0), phase: "sending" };
};

/// 恢复卡死的接管下载：条目超过 TAKEOVER_STUCK_MS 仍未清除时：
///   - confirming / sending（含旧版数字条目）：下载仍处于暂停态则 resume 放行；
///   - task-sent：桌面任务已发送，按接管成功路径取消并移除浏览器下载（防重复
///     文件），绝不 resume——resume 会与桌面端任务产生同一文件的两份下载。
/// 检查和写回与 mark/clear 使用同一队列，避免覆盖新的接管记录。
export async function recoverStuckTakeovers(deps = {}) {
  return withPendingTakeoverLock(() => recoverPendingDownloads(deps));
}

async function recoverPendingDownloads(deps) {
  const downloads = deps.downloads || chrome.downloads;
  const session = deps.session || chrome.storage?.session;
  if (!downloads?.search || !session?.get || !session?.set) {
    return { recovered: [], cancelled: [], remaining: {} };
  }
  let pending = {};
  try {
    pending = { ...((await session.get("pendingTakeover"))?.pendingTakeover || {}) };
  } catch {
    return { recovered: [], cancelled: [], remaining: {} };
  }
  const now = deps.now || Date.now();
  const recovered = [];
  const cancelled = [];
  const processed = [];
  for (const [idText, entry] of Object.entries(pending)) {
    const id = Number(idText);
    const { ts, phase } = pendingEntryInfo(entry);
    if (!Number.isInteger(id) || now - ts < TAKEOVER_STUCK_MS) continue;
    try {
      const [item] = await downloads.search({ id });
      if (phase === "task-sent") {
        // 仍存在（未被正常流程 erase）才清理；桌面端任务继续完成下载。
        if (item) {
          if (!item.state || item.state === "in_progress") await downloads.cancel(id);
          await downloads.erase({ id });
          cancelled.push(id);
        }
      } else if (item && item.paused) {
        await downloads.resume(id);
        recovered.push(id);
      }
      processed.push(idText);
    } catch { /* 下载 API 暂不可用时，下次继续恢复。 */ }
  }
  if (processed.length) {
    try {
      const latest = { ...pending };
      for (const idText of processed) delete latest[idText];
      await session.set({ pendingTakeover: latest });
      pending = latest;
    } catch { /* 写回失败时本次不清除，下次看门狗重试。 */ }
  }
  return { recovered, cancelled, remaining: pending };
}

/// 统一记录"被放行（未接管）"的下载（P2-14）。
///
/// 同时写两处：`lastIgnored`（最近一条，向后兼容）与 `ignoredList`
/// （环形缓冲，默认 20 条，popup 诊断区展示并支持一键改用猫步下载）。
async function recordIgnored(entry) {
  try {
    const { ignoredList = [] } = await chrome.storage.local.get("ignoredList");
    await chrome.storage.local.set({
      lastIgnored: entry,
      ignoredList: pushIgnoredEntry(ignoredList, entry),
    });
  } catch {}
}

export function takeoverRecordUrl(item, baidu = isBaiduDownload(item)) {
  // The browser still owns these downloads. A signed URL is neither diagnostic text nor a retry link.
  return baidu ? "" : item.finalUrl || item.url;
}

export function recordIgnoredDownload(item, reason, baidu = isBaiduDownload(item)) {
  return recordIgnored({
    url: baidu ? "" : historyUrl(item.url),
    referrer: baidu ? "" : historyUrl(item.referrer),
    filename: basename(item.filename) || "未知文件",
    size: item.totalBytes,
    reason,
    timestamp: Date.now(),
  });
}

// 通知节流：时间戳同时写入内存与 chrome.storage.session。
// MV3 Service Worker 空闲约 30 秒即被回收，纯内存节流在 SW 重启后失效，
// 会导致开机/唤醒期每个下载都重复弹通知；storage.session 随浏览器会话存续，
// 跨 SW 重启仍然有效。未配对提示使用更长周期，避免频繁打扰。
const NOTIFY_COOLDOWNS = {
  offline: 60_000,
  error: 60_000,
  unpaired: 5 * 60_000,
  "cancel-error": 60_000,
  "added": 60_000,
  "baidu-verification-failed": 60_000,
};
const memoryNotifyLast = {};

async function readPersistedNotifyLast(kind) {
  try {
    const stored = await chrome.storage.session.get(`notifyLast:${kind}`);
    return Number(stored?.[`notifyLast:${kind}`] || 0);
  } catch {
    return 0; // storage.session 不可用（旧浏览器/测试环境）时退化为纯内存节流。
  }
}

async function notifyThrottled(kind, title, message, notify, notificationId) {
  const now = Date.now();
  const cooldown = NOTIFY_COOLDOWNS[kind] ?? 60_000;
  if (now - (memoryNotifyLast[kind] || 0) <= cooldown) return false;
  memoryNotifyLast[kind] = now; // 先占位，收窄同一 SW 内并发请求的重复窗口。
  const persisted = await readPersistedNotifyLast(kind);
  if (now - persisted <= cooldown) return false;
  try { await chrome.storage.session.set({ [`notifyLast:${kind}`]: now }); } catch {}
  notify?.(title, message, notificationId);
  return true;
}

export function resetNotificationCooldownsForTest() {
  for (const kind of Object.keys(memoryNotifyLast)) delete memoryNotifyLast[kind];
  try {
    const session = chrome.storage?.session;
    if (session?.remove) {
      void session
        .remove(Object.keys(NOTIFY_COOLDOWNS).map((kind) => `notifyLast:${kind}`))
        .catch(() => {});
    }
  } catch {}
}

/// 提取下载任务的完整认证与请求头上下文（Cookie、Referer、User-Agent、Accept、Accept-Language）。
export async function getDownloadAuthHeaders(item, { cookies, tab, url } = {}) {
  const headers = {};
  const cookiesApi = cookies || (typeof chrome !== "undefined" ? chrome.cookies : undefined);
  const targetUrl = url || item?.finalUrl || item?.url;

  // 只把实际目标的凭据交给该目标，来源页/Referer 不能扩张 Cookie 作用域。
  const matched = await readTargetCookies(cookiesApi, targetUrl, {
    tab,
    tabId: item?.tabId,
    incognito: item?.incognito,
  });
  const cookieHeader = buildCookieHeader(matched);
  if (cookieHeader) headers.Cookie = cookieHeader;

  // 2. Referer 补齐
  const referer = item?.referrer || (tab?.url && /^https?:/i.test(tab.url) ? tab.url.split("#")[0] : undefined);
  if (referer) {
    headers["Referer"] = referer;
  }

  // 3. User-Agent 透传
  if (typeof navigator !== "undefined" && navigator.userAgent) {
    headers["User-Agent"] = navigator.userAgent;
  }

  // 4. Accept 与 Accept-Language
  headers["Accept"] = "*/*";
  if (typeof navigator !== "undefined") {
    const lang = Array.isArray(navigator.languages) && navigator.languages.length > 0
      ? navigator.languages.join(",")
      : (navigator.language || "zh-CN,zh;q=0.9,en;q=0.8");
    if (lang) {
      headers["Accept-Language"] = lang;
    }
  }

  // 5. 提取 URL query 中的 token/pin 参数，转换成对应的请求头
  //    局域网互联2 / LanDisk 类服务器用 ?token= 或 ?pin= 鉴权
  const extractQueryAuth = (urlStr) => {
    if (!urlStr) return;
    try {
      const u = new URL(urlStr);
      const token = u.searchParams.get('token');
      const pin = u.searchParams.get('pin');
      if (token && !headers['x-qr-token']) headers['x-qr-token'] = token;
      if (pin && !headers['x-pin']) headers['x-pin'] = pin;
    } catch {}
  };
  extractQueryAuth(targetUrl);


  return headers;
}

export async function interceptBrowserDownload(initial, options) {
  const { downloads, settings, runtimeId, sendTask, notify, wait, isDesktopOfflineError, swStartTime, onTakenOver } = options;
  let baidu = isBaiduDownload(initial, options.tab);
  const preflight = evaluateDownload(initial, settings, runtimeId, swStartTime, { reevaluation: true });
  if (!preflight.eligible) {
    await recordIgnoredDownload(initial, preflight.reason, baidu);
    await releaseBrowserDownload(downloads, initial.id);
    return false;
  }

  // P0-4 修复：恢复记录必须先于 pause() 落盘。写入失败（storage.session 不可用）
  // 时放弃暂停——接管流程照常进行，发送成功后仍会 cancel 浏览器下载；
  // 宁可让下载在接管期间继续，也不留下无法被看门狗恢复的暂停态。
  const recorded = await markPendingTakeover(initial.id, { url: takeoverRecordUrl(initial, baidu), phase: "sending" });
  let paused = false;
  if (recorded) {
    try {
      await downloads.pause(initial.id);
      paused = true;
    } catch {}
  }

  let taskSent = false;
  try {
    const item = await refreshDownload(downloads, initial, wait, {
      getDeterminingInfo: options.getDeterminingInfo,
      waitForDetermining: options.waitForDetermining,
    });
    if (!baidu && isBaiduDownload(item, options.tab)) {
      baidu = true;
      await markPendingTakeover(initial.id, { phase: "sending" });
    }
    // 二次评估必须带 reevaluation 标记：此时下载已被本扩展 pause()，
    // paused/canResume/bytesReceived 不能再作为"历史任务"证据。
    const decision = evaluateDownload(item, settings, runtimeId, swStartTime, { reevaluation: true });
    if (!decision.eligible) {
      await recordIgnoredDownload(item, decision.reason, baidu);
      if (item.state && item.state !== "in_progress") await clearPendingTakeover(initial.id);
      else await releaseBrowserDownload(downloads, initial.id);
      return false;
    }
    let taskHeaders = { ...(options.headers || {}), ...(decision.headers || {}) };
    const cookiesApi = options.cookies !== undefined ? options.cookies : (typeof chrome !== "undefined" ? chrome.cookies : undefined);
    if (baidu) {
      const blocked = baiduTakeoverBlockReason(item, initial);
      if (blocked) {
        await releaseBrowserDownload(downloads, initial.id);
        await recordIgnoredDownload(item, blocked, true);
        return false;
      }
      const authHeaders = await getDownloadAuthHeaders(item, { cookies: cookiesApi, tab: options.tab, url: decision.url });
      taskHeaders = baiduDownloadHeaders(authHeaders, initial);
      if (!recorded || (!paused && !item.paused) || (item.state && item.state !== "in_progress")
        || decision.url !== item.finalUrl
        || !await verifyBaiduDownload(decision.url, taskHeaders, item.totalBytes)) {
        throw new Error("baidu-verification-failed");
      }
      const [current] = await downloads.search({ id: initial.id });
      if (!current || (current.state && current.state !== "in_progress") || current.paused === false
        || current.finalUrl !== decision.url || current.totalBytes !== item.totalBytes) {
        throw new Error("baidu-verification-failed");
      }
    } else if (cookiesApi?.getAll || options.tab || options.injectAuth) {
      const authHeaders = await getDownloadAuthHeaders(item, { cookies: cookiesApi, tab: options.tab, url: decision.url });
      taskHeaders = { ...authHeaders, ...taskHeaders };
    }
    const created = await sendTask(decision.url, decision.fileName, { headers: taskHeaders });
    taskSent = true;
    // 阶段推进为 task-sent：若 SW 在 cancel/erase 前死亡，看门狗按"取消浏览器
    // 下载"恢复（防重复文件），而不是 resume。
    await markPendingTakeover(initial.id, { url: baidu ? "" : decision.url, phase: "task-sent" });
    await downloads.cancel(initial.id);
    await downloads.erase({ id: initial.id });
    await clearPendingTakeover(initial.id);
    // created（含任务 id）透传给徽章撤销（P3：接管成功后 5 秒内可取消）。
    onTakenOver?.(decision, created);
    return true;
  } catch (error) {
    if (!taskSent) {
      // SubTask 13.5：桌面端离线/无响应时明确通知用户，并确保浏览器原生下载继续。
      // 不静默失败；用户下载不丢失。
      const offline = isDesktopOfflineError ? isDesktopOfflineError(error) : isDefaultOfflineError(error);
      await releaseBrowserDownload(downloads, initial.id);
      const reason = offline ? "offline" : baidu ? "baidu-verification-failed" : "error:请检查桌面端连接和配对状态";
      await recordIgnoredDownload(initial, reason, baidu);
      if (offline) {
        await notifyThrottled("offline", "桌面端离线，已回退浏览器下载", "点击此处打开猫步下载器", notify, "offline-warning");
      } else if (baidu) {
        await notifyThrottled(reason, "百度网盘下载已交还浏览器", "桌面端未能接管此次下载，请在浏览器中查看进度。", notify, "baidu-verification-failed");
      } else {
        await notifyThrottled("error", "接管失败，已回退浏览器下载", String(error?.message || error), notify, "takeover-error");
      }
      return false;
    }
    // 保留 task-sent 标记，让看门狗重试取消和清理。
    await notifyThrottled("cancel-error", "任务已发送，但浏览器下载取消失败", "请在浏览器下载列表中手动取消重复任务", notify, "takeover-cancel-error");
    return true;
  }
}

// 默认离线判断（当 background.js 未注入 isDesktopOfflineError 时使用）。
// AbortError（fetch 超时中止）与"桌面端进程僵死"等同处理：走浏览器回退。
function isDefaultOfflineError(error) {
  const message = String(error?.message || error);
  return error instanceof TypeError
    || /Failed to fetch|NetworkError|fetch failed|ECONNREFUSED|connect ECONN|abort|timed?\s*out/i.test(message);
}

// 接管前的配对预检：未持有桌面端令牌时直接放行浏览器下载，
// 并按长周期（5 分钟）节流提示一次配对引导，避免未配对状态下
// 每个下载都经历"浮层 1.5 秒 → 发送失败 → 回退"并弹出重复错误通知。
// 返回 true 表示已按未配对处理（调用方应 resume 放行，不再进入接管流程）。
export async function skipUnpairedDownload(item, notify) {
  let bridgeToken;
  try {
    ({ bridgeToken } = await chrome.storage.local.get("bridgeToken"));
  } catch {
    return false; // 存储暂时不可读时不拦截下载，交由 sendTask 的错误路径兜底。
  }
  if (bridgeToken) return false;
  await recordIgnoredDownload(item, "unpaired");
  await notifyThrottled(
    "unpaired",
    "尚未与桌面端配对，本次由浏览器下载",
    "打开猫步下载器 → 设置 → 浏览器，输入配对码完成配对",
    notify,
    "unpaired-warning"
  );
  return true;
}

export { notifyThrottled };
