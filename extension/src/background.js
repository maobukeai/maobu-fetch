import { signedFetch, signedGet, compatFetch, focusDesktop, PROBE_TIMEOUT_MS } from "./protocol.js";
import { interceptBrowserDownload, evaluateDownload, skipUnpairedDownload, notifyThrottled, recoverStuckTakeovers, recordIgnoredDownload, takeoverRecordUrl, markPendingTakeover, releaseBrowserDownload } from "./interceptor.js";
import { bridgeMediaTask, isPublicXExtractor } from "./media-selection.js";
import { requestPageWithTrackingFallback } from "./rules.js";
import { buildCookieHeader, readQuarkCredentialJar } from "./auth-download.js";
import { readTargetCookies } from "./cookie-context.js";
import { validateLanDiskRequest } from "./landisk-security.js";
import { createLanDiskApproval } from "./landisk-approval.js";
import { performBridgeTaskAction } from "./task-action.js";
const landiskApproval = createLanDiskApproval({ chrome });
import { matchMediaDomain } from "./domains.js";
import { extractLinksFromText, isDownloadableMagnet, normalizeMediaPageUrl } from "./links.js";
import { attachSniffer, toggleSniffHost } from "./sniffer.js";

const swStartTime = Date.now();
const defaults = {
  intercept: true, minSizeMb: 0, allowHosts: [], blockHosts: [], extensions: [], bypassUntil: 0,
  // 接管模式："auto"（默认，短暂浮层倒计时后自动接管）/ "ask"（每次询问，等用户选择）。
  takeoverMode: "auto",
  // auto 模式浮层倒计时（毫秒，0–5000；0 = 立即接管不弹浮层）。
  autoDelayMs: 0,
  // 字幕语言偏好："all" / "zh" / "none"，作用于页面媒体探测任务的字幕列表。
  subtitlePref: "all",
  // magnet: 链接接管开关（默认开，可关；桌面端设置经 /v1/health 同步生效）。
  interceptMagnet: true,
  // 浮层"记住对此站点的选择"：{ [host]: "take" | "bypass" }。
  siteChoices: {},
  // 流嗅探按站点开关（默认全关，AGENTS.md §5：仅记录用户显式开启站点的媒体直链）。
  snifferHosts: [],
};
const config = async () => {
  const stored = await chrome.storage.local.get(Object.keys(defaults));
  const cfg = { ...defaults, ...stored };
  return cfg;
};

/// 长操作期间保活：MV3 SW 空闲约 30 秒即被回收；周期性自调用重置空闲计时器，
/// 防止 60 秒的 /v1/media/probe 中途死亡导致页面 FAB 停留在"分析中…"。
function withKeepAlive(promise) {
  const timer = setInterval(() => {
    try { void chrome.runtime?.getPlatformInfo?.(); } catch { /* 测试环境无此 API */ }
  }, 20_000);
  return Promise.resolve(promise).finally(() => clearInterval(timer));
}

// 桌面端接管设置缓存（health 的 takeover_enabled / min_file_size_mb / bt_magnet_enabled）。
// SW 生命周期内缓存 30 秒；桌面端离线/请求失败返回 null，此时不阻断——
// 接管尝试会在 sendTask 阶段失败并走离线回退路径。
let desktopGateCache = null;
const DESKTOP_GATE_TTL_MS = 30_000;
async function fetchDesktopGate() {
  const current = Date.now();
  if (desktopGateCache && current - desktopGateCache.at < DESKTOP_GATE_TTL_MS) return desktopGateCache;
  try {
    const response = await compatFetch("/v1/health");
    if (!response.ok) return null;
    const data = await response.json();
    desktopGateCache = {
      at: current,
      enabled: data.takeover_enabled !== false,
      minSizeMb: Number(data.min_file_size_mb || 0),
      btMagnetEnabled: data.bt_magnet_enabled !== false,
    };
    return desktopGateCache;
  } catch {
    return null;
  }
}

/// 测试辅助：清除桌面端设置缓存，避免用例间通过 30 秒 TTL 缓存互相污染。
export function resetDesktopGateCacheForTest() {
  desktopGateCache = null;
}

async function sendTask(url, fileName, extra = {}) {
  const response = await signedFetch("/v1/tasks", {
    url, file_name: fileName || undefined, headers: extra.headers || {}, priority: 0,
    per_task_speed_limit: 0, collision_policy: "rename", source: "browser", media: extra.media,
    connection_count: extra.connection_count || extra.connectionCount || undefined,
    method: extra.method || undefined,
    body: extra.body || undefined,
  });
  if (!response.ok) throw new Error(await response.text() || `HTTP ${response.status}`);
  return response.json();
}

// 流嗅探接线（webRequest 不可用的环境返回 null，嗅探功能整体降级关闭）。
const snifferBridge = attachSniffer({ chrome });

// 判断错误是否为桌面端离线/连接失败/无响应（SubTask 13.5 + P0-3）。
// fetch 无法建立 TCP 连接时抛 TypeError，是离线的可靠信号；
// AbortError（P0-3 超时中止）说明桌面端进程僵死，同样走浏览器回退。
// HTTP 4xx/5xx 不算离线，仍按正常错误处理。
export function isDesktopOfflineError(error) {
  const message = String(error?.message || error);
  return error instanceof TypeError
    || /Failed to fetch|NetworkError|fetch failed|ECONNREFUSED|connect ECONN|abort|timed?\s*out/i.test(message);
}

chrome.runtime.onInstalled.addListener(() => {
  chrome.contextMenus.removeAll(() => {
    chrome.contextMenus.create({ id: "lumaget-link", title: "使用猫步下载器下载链接", contexts: ["link"] });
    chrome.contextMenus.create({ id: "lumaget-media", title: "使用猫步下载器下载媒体", contexts: ["video", "audio", "image"] });
    chrome.contextMenus.create({ id: "lumaget-page-grab", title: "使用猫步下载器批量抓取本页资源与链接", contexts: ["page"] });
    chrome.contextMenus.create({ id: "lumaget-page", title: "使用猫步下载器分析当前页面", contexts: ["page"] });
    chrome.contextMenus.create({ id: "lumaget-selection", title: "使用猫步下载器下载选中文字中的链接", contexts: ["selection"] });
  });
});

async function openResourceGrabberForTab(tab) {
  if (!tab?.id) return;
  let items = [];
  try {
    const res = await chrome.tabs.sendMessage(tab.id, { type: "grab-page-resources" });
    if (res?.items) items = res.items;
  } catch {
    try {
      if (chrome.scripting?.executeScript) {
        await chrome.scripting.executeScript({ target: { tabId: tab.id }, files: ["src/content-ui.js", "src/pikpak-adapter.js", "src/landisk-bridge.js", "src/douyin-media.js", "src/content.js"] });
        const res = await chrome.tabs.sendMessage(tab.id, { type: "grab-page-resources" });
        if (res?.items) items = res.items;
      }
    } catch {}
  }
  if (snifferBridge) {
    const sniffed = snifferBridge.getItems(tab.id) || [];
    for (const s of sniffed) {
      if (s?.url && !items.some((it) => (it.url || it) === s.url)) {
        items.push({ url: s.url, title: s.title || s.name, type: s.kind || "video" });
      }
    }
  }
  if (!items.length) {
    notify("本页暂无资源", "未在当前页面探测到音视频、图片或下载链接");
    return;
  }
  const payload = { items, tabId: tab.id, pageUrl: tab.url || "" };
  const selectionUrl = chrome.runtime.getURL(`src/selection.html#${encodeURIComponent(JSON.stringify(payload))}`);
  try {
    if (chrome.windows?.create) {
      await chrome.windows.create({
        url: selectionUrl,
        type: "popup",
        width: 680,
        height: 560,
      });
    } else {
      await chrome.tabs.create({ url: selectionUrl });
    }
  } catch {
    try {
      await chrome.tabs.create({ url: selectionUrl });
    } catch {
      notify("打开失败", "无法创建提取器窗口");
    }
  }
}

// 为已知媒体平台提供规范 Referer（避免防盗链 / 412 / 403）。
const MEDIA_PROBE_REFERERS = [
  [["bilibili.com", "b23.tv", "bili2233.cn"], "https://www.bilibili.com/"],
  [["xiaohongshu.com", "rednote.com", "redbook.com", "xhslink.com", "xhslink.cn"], "https://www.xiaohongshu.com/"],
  [["kuaishou.com", "gifshow.com", "kwai.com", "chenzhongtech.com"], "https://www.kuaishou.com/"],
  [["ixigua.com"], "https://www.ixigua.com/"],
  [["douyin.com", "iesdouyin.com", "douyinliving.com", "webcast.amemv.com"], "https://www.douyin.com/"],
  [["tiktok.com"], "https://www.tiktok.com/"],
  [["youtube.com", "youtu.be"], "https://www.youtube.com/"],
  [["weibo.com", "weibo.cn", "t.cn"], "https://weibo.com/"],
  [["x.com", "twitter.com", "t.co"], "https://x.com/"],
  [["t.me", "telegram.me", "telegram.dog"], "https://t.me/"],
];

export function mediaProbeReferer(url) {
  try {
    const hostname = new URL(String(url || "")).hostname.toLowerCase();
    for (const [roots, referer] of MEDIA_PROBE_REFERERS) {
      if (roots.some((root) => hostname === root || hostname.endsWith(`.${root}`))) {
        return referer;
      }
    }
  } catch {}
  return undefined;
}

// ---- 页面媒体发送（右键"分析当前页面"、悬浮按钮 page 模式、快捷键共用） ----
// 附带当前页 Cookie：B 站/小红书/快手/西瓜等平台风控要求登录或访客 Cookie，裸请求容易拦截。
// 一次性传递给探针，不持久化（凭证库同步由常规浏览流程负责）。
// X 第三方预览镜像页（fxtwitter / vxtwitter / fixupx 等）先归一化为 x.com，
// 确保能复用 x.com 凭证并被桌面端原生引擎准确识别。
// 根据真实 tab 解析 CookieStore.tabIds；无痕身份不回退普通上下文。
async function sendPageMedia(url, title, tab) {
  const probeUrl = normalizeMediaPageUrl(url);
  const pageCookie = buildCookieHeader(await readTargetCookies(chrome.cookies, probeUrl, { tab }));
  const referer = mediaProbeReferer(probeUrl);
  const userAgent = typeof navigator !== "undefined" && navigator.userAgent ? navigator.userAgent : undefined;
  const response = await withKeepAlive(requestPageWithTrackingFallback(
    (candidate) => signedFetch("/v1/media/probe", {
      url: candidate,
      cookie: pageCookie || undefined,
      referer,
      user_agent: userAgent,
    }, { timeoutMs: PROBE_TIMEOUT_MS }),
    probeUrl,
  ));
  if (!response.ok) throw new Error(await response.text());
  const probeData = await response.json();
  const { mediaQuality, subtitlePref } = await chrome.storage.local.get(["mediaQuality", "subtitlePref"]);
  const task = bridgeMediaTask(probeData, title, mediaQuality || "best", subtitlePref || "all");
  const format = task.format;

  if (format?.url && probeData?.extractor === "pikpak") {
    const fileName = task.fileName || "PikPak_Video.mp4";
    await sendTask(format.url, fileName, {
      headers: {
        "Referer": "https://mypikpak.com/",
        "User-Agent": "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/120.0.0.0 Safari/537.36",
      },
      connection_count: 16,
    });
    notify("已添加到猫步下载器", `已开启 16 线程极速下载：${fileName}`);
    return;
  }

  const mediaHeaders = {};
  if (pageCookie && !isPublicXExtractor(probeData?.extractor)) mediaHeaders.Cookie = pageCookie;
  if (referer) mediaHeaders.Referer = referer;
  if (userAgent) mediaHeaders["User-Agent"] = userAgent;
  await sendTask(probeUrl, task.fileName, {
    media: task.media,
    ...(Object.keys(mediaHeaders).length > 0 ? { headers: mediaHeaders } : {}),
  });
}

/// 从媒体 URL 推导规范文件名（特别针对 ChatGPT 生成图片从 id 参数推导）。
export function inferMediaFilename(url) {
  if (!url || typeof url !== "string") return undefined;
  try {
    const parsed = new URL(url);
    // 针对 ChatGPT estuary 内容接口：/backend-api/estuary/content?id=file_xxx...
    if (parsed.hostname.includes("chatgpt.com") && parsed.pathname.includes("/estuary/content")) {
      const id = parsed.searchParams.get("id");
      if (id) {
        return /\.(png|jpe?g|webp|gif)$/i.test(id) ? id : `${id}.png`;
      }
      return `ChatGPT_image_${Date.now()}.png`;
    }
    const queryFilename = parsed.searchParams.get("filename") || parsed.searchParams.get("file_name");
    if (queryFilename && queryFilename.trim()) {
      return queryFilename.trim();
    }
  } catch {}
  return undefined;
}

/// 提取当前标签页与目标 URL 的下载认证与防盗链请求头（Cookie、Referer、User-Agent、Accept、Accept-Language）。
export async function getTabDownloadHeaders(tab, targetUrl, cookiesApi = chrome?.cookies) {
  const headers = {};
  const cookieHeader = buildCookieHeader(await readTargetCookies(cookiesApi, targetUrl, { tab }));
  if (cookieHeader) headers.Cookie = cookieHeader;
  if (tab?.url && /^https?:/i.test(tab.url)) {
    headers["Referer"] = tab.url.split("#")[0];
  }
  if (typeof navigator !== "undefined" && navigator.userAgent) {
    headers["User-Agent"] = navigator.userAgent;
  }
  headers["Accept"] = "*/*";
  if (typeof navigator !== "undefined") {
    const lang = Array.isArray(navigator.languages) && navigator.languages.length > 0
      ? navigator.languages.join(",")
      : (navigator.language || "zh-CN,zh;q=0.9,en;q=0.8");
    if (lang) {
      headers["Accept-Language"] = lang;
    }
  }
  return headers;
}

/// 处理右键菜单的直接媒体/链接下载，附带登录凭证并在失败时自动回退到浏览器下载。
export async function handleContextMenuDownload(info, tab, deps = {}) {
  const sendTaskFn = deps.sendTask || sendTask;
  const notifyFn = deps.notify || notify;
  const downloadsApi = deps.downloads || (typeof chrome !== "undefined" ? chrome?.downloads : undefined);
  const cookiesApi = deps.cookies || (typeof chrome !== "undefined" ? chrome?.cookies : undefined);

  let url = info.linkUrl || info.srcUrl || info.pageUrl;
  if (!url) return false;

  let specifiedFileName = "";
  if ((url.startsWith("blob:") || /douyin\.com/i.test(tab?.url || "")) && tab?.id) {
    try {
      const activeRes = await chrome.tabs.sendMessage(tab.id, { type: "get-active-media" });
      if (activeRes?.ok && activeRes.url) {
        url = activeRes.url;
        if (activeRes.fileName) specifiedFileName = activeRes.fileName;
      }
    } catch {}
  }

  const fileName = specifiedFileName || inferMediaFilename(url);
  const headers = await getTabDownloadHeaders(tab, url, cookiesApi);

  try {
    await sendTaskFn(url, fileName, { headers });
    notifyFn("已发送到猫步下载器", fileName || tab?.title || url);
    return true;
  } catch (error) {
    // 桌面端未开启、离线或受到网络/Cloudflare/403拦截时，自动安全回退至浏览器下载
    if (downloadsApi?.download && /^https?:/i.test(url)) {
      try {
        await downloadsApi.download({
          url,
          filename: fileName || undefined,
          saveAs: false,
        });
        notifyFn("已转由浏览器下载", `${fileName || "文件"}（桌面端未响应或受风控保护）`);
        return true;
      } catch (dlErr) {
        // 浏览器下载也失败，通知错误
      }
    }
    notifyFn("发送失败", String(error.message || error));
    throw error;
  }
}

chrome.contextMenus.onClicked.addListener(async (info, tab) => {
  if (info.menuItemId === "lumaget-page-grab") {
    await openResourceGrabberForTab(tab);
    return;
  }
  // 选中文字链接：提取磁力、Telegram 与 HTTP(S) 链接（最多 5 条）。
  // 单条直接发送；多条先打开预览页勾选确认，避免一次性批量添加任务。
  if (info.menuItemId === "lumaget-selection") {
    const { magnets, urls } = extractLinksFromText(info.selectionText || "", 5);
    const links = [...magnets, ...urls];
    if (!links.length) {
      notify("未发现可下载链接", "选中文本中没有磁力、Telegram 或 HTTP(S) 链接");
      return;
    }
    if (links.length === 1) {
      try {
        const headers = await getTabDownloadHeaders(tab, links[0]);
        const fileName = inferMediaFilename(links[0]);
        await sendTask(links[0], fileName, { headers });
        notify("已发送到猫步下载器", tab?.title || links[0]);
      } catch (error) {
        if (chrome.downloads?.download && /^https?:/i.test(links[0])) {
          try {
            await chrome.downloads.download({ url: links[0], saveAs: false });
            notify("已转由浏览器下载", tab?.title || links[0]);
            return;
          } catch {}
        }
        notify("发送失败", String(error.message || error));
      }
      return;
    }
    let opened = null;
    try {
      opened = await chrome.windows?.create?.({
        url: `src/selection.html#${encodeURIComponent(JSON.stringify(links))}`,
        type: "popup", width: 500, height: 440,
      });
    } catch { /* windows API 不可用时退回逐条发送。 */ }
    if (opened) return;
    let added = 0;
    let failed = 0;
    for (const link of links) {
      try {
        const headers = await getTabDownloadHeaders(tab, link);
        const fileName = inferMediaFilename(link);
        await sendTask(link, fileName, { headers });
        added += 1;
      } catch { failed += 1; }
    }
    notify(added ? "已发送到猫步下载器" : "发送失败",
      `${added} 个任务已添加${failed ? `，${failed} 个失败` : ""}`);
    return;
  }
  const url = info.linkUrl || info.srcUrl || info.pageUrl;
  if (!url) return;
  try {
    if (info.menuItemId === "lumaget-page") {
      await sendPageMedia(url, tab?.title, tab);
    } else {
      // 右键"下载链接/下载媒体"：提取当前页面 Cookie 与 Referer，支持受保护与防盗链媒体，
      // 若桌面端未响应或返回鉴权/风控拦截，自动回退到浏览器原生下载。
      await handleContextMenuDownload(info, tab);
    }
  }
  catch (error) {
    // handleContextMenuDownload 内部已处理通知，此处捕获避免未捕获 Promise
  }
});

// ---- 压制原生浏览器“另存为”对话框的核心机制 ----
// 当浏览器（特别是在设置中开启了“下载前询问每个文件的保存位置”时）发起下载，
// 会在确定文件名阶段弹出系统“另存为”模态窗口。
// 必须注册 onDeterminingFilename，并在接管判定期间返回 true 挂起该过程。
// 待桌面端接管成功调用 cancel() 取消原生下载后，另存为对话框自始至终不会被拉起。
const pendingDetermining = new Map();
const determiningInfo = new Map();
const determiningWaiters = new Map();

function resolveDetermining(id, suggestion) {
  determiningInfo.delete(id);
  const waiter = determiningWaiters.get(id);
  if (waiter) {
    determiningWaiters.delete(id);
    try { waiter(null); } catch {}
  }
  const entry = pendingDetermining.get(id);
  if (!entry) return;
  pendingDetermining.delete(id);
  if (entry.timer) clearTimeout(entry.timer);
  try {
    if (suggestion) entry.suggest(suggestion);
    else entry.suggest();
  } catch {}
}

function waitForDetermining(id, timeoutMs) {
  if (determiningInfo.has(id)) return Promise.resolve(determiningInfo.get(id));
  return new Promise((resolve) => {
    let timer = null;
    const finish = (info) => {
      if (timer) clearTimeout(timer);
      if (determiningWaiters.get(id) === finish) determiningWaiters.delete(id);
      resolve(info || null);
    };
    timer = setTimeout(() => finish(null), timeoutMs);
    determiningWaiters.set(id, finish);
  });
}

if (typeof chrome !== "undefined" && chrome.downloads?.onDeterminingFilename?.addListener) {
  chrome.downloads.onDeterminingFilename.addListener((item, suggest) => {
    // 快速预检：其它扩展发起的下载或特殊协议，立即放行，不挂起
    if (item.byExtensionId && item.byExtensionId !== chrome.runtime?.id) {
      suggest();
      return false;
    }
    if ([item.url, item.finalUrl].some((u) => /^(?:blob|data|file|filesystem|chrome-extension|moz-extension|about):/i.test(u || ""))) {
      suggest();
      return false;
    }
    const info = {
      filename: item.filename || "",
      finalUrl: item.finalUrl || "",
      totalBytes: Number(item.totalBytes || 0),
    };
    determiningInfo.set(item.id, info);
    const waiter = determiningWaiters.get(item.id);
    if (waiter) {
      determiningWaiters.delete(item.id);
      waiter(info);
    }
    // 异步安全超时：最多挂起 25 秒（必须大于 ask 浮层 20 秒确认超时，避免中途弹出原生另存为）
    const timer = setTimeout(() => {
      resolveDetermining(item.id);
    }, 25_000);
    pendingDetermining.set(item.id, { suggest, timer });
    return true; // 告知 Chromium 异步处理，在此期间绝对不弹出“另存为”对话框！
  });
}

chrome.downloads.onCreated.addListener(async (item) => {
  const settings = await config();
  // 桌面端接管设置接线：桌面端"设置 → 浏览器"中的开关与最小体积阈值
  // 通过 health 端点同步，扩展侧取两者中更严格的限制。
  const desktopGate = await fetchDesktopGate();
  if (desktopGate) {
    settings.desktopTakeoverEnabled = desktopGate.enabled;
    const gateMinSize = Number(desktopGate.minSizeMb || 0);
    if (gateMinSize > 0) {
      settings.minSizeMb = Math.max(Number(settings.minSizeMb || 0), gateMinSize);
    }
  }
  let evalItem = item;
  let evalResult = evaluateDownload(evalItem, settings, chrome.runtime.id, swStartTime);
  // 若因 onCreated 时文件名/体积尚未就绪而被 extension / size-unknown 拒绝，等待 onDeterminingFilename 补齐后再判定一次
  if (
    !evalResult.eligible
    && (evalResult.reason === "extension" || evalResult.reason === "size-unknown")
    && typeof chrome !== "undefined"
    && chrome.downloads?.onDeterminingFilename?.addListener
    && (!evalItem.filename || !(Number(evalItem.totalBytes) > 0))
  ) {
    const det = await waitForDetermining(item.id, 1200);
    if (det) {
      evalItem = {
        ...evalItem,
        filename: det.filename || evalItem.filename,
        finalUrl: det.finalUrl || evalItem.finalUrl,
        totalBytes: det.totalBytes > 0 ? det.totalBytes : evalItem.totalBytes,
      };
      evalResult = evaluateDownload(evalItem, settings, chrome.runtime.id, swStartTime);
    }
  }
  if (!evalResult.eligible) {
    resolveDetermining(item.id);
    await recordIgnoredDownload(evalItem, evalResult.reason);
    return;
  }
  // 配对预检：未配对时不进入浮层与接管流程，直接由浏览器下载。
  // 避免未配对状态下每个下载都弹浮层 + 重复"接管失败"通知。
  if (await skipUnpairedDownload(item, notify)) {
    resolveDetermining(item.id);
    return;
  }
  // 满足接管条件且已配对：先持久化接管恢复记录（phase=confirming），再暂停
  // 原生下载。顺序强约束（P0-4 修复）：此前 pause 先于 pendingTakeover 记录
  // 发生，若 MV3 SW 在浮层确认期（ask 最长 20 秒）被回收或扩展重载，下载会
  // 永久停留在暂停态且无恢复记录，看门狗无从恢复。记录失败时放弃暂停——
  // 宁可让下载在浮层期间继续跑，也不留下无法恢复的暂停态。
  const recorded = await markPendingTakeover(item.id, { url: takeoverRecordUrl(item), phase: "confirming" });
  if (recorded) {
    try { await chrome.downloads.pause(item.id); } catch {}
  }
  let proceed = false;
  let tab;
  try {
    tab = await findSourceTab(item);
    proceed = await confirmTakeoverWithOverlay(item, settings, { tab });
  } catch {
    proceed = settings.takeoverMode !== "ask";
  }
  if (!proceed) {
    resolveDetermining(item.id);
    await releaseBrowserDownload(chrome.downloads, item.id);
    return;
  }
  await interceptBrowserDownload(item, {
    downloads: chrome.downloads, settings, runtimeId: chrome.runtime.id, sendTask, notify,
    isDesktopOfflineError, swStartTime,
    cookies: chrome.cookies,
    tab,
    getDeterminingInfo: (id) => determiningInfo.get(id),
    waitForDetermining,
    // P2-11：接管成功后在源页面显示徽章；页面不可达时退回可点击系统通知。
    // created（含任务 id）用于徽章上的"撤销"按钮（取消桌面端任务）。
    onTakenOver: (decision, created) => { void announceTakeover(tab, decision?.fileName || "", created?.id); },
  });
  // 接管流程完毕：释放文件名确定等待，无论成功 cancel 还是回退 resume 均完成闭环
  resolveDetermining(item.id);
});

async function announceTakeover(tab, fileName, taskId) {
  if (tab?.id != null) {
    try {
      await chrome.tabs.sendMessage(tab.id, { type: "show-badge", kind: "added", fileName, taskId });
      return;
    } catch {}
  }
  await notifyThrottled("added", "已添加到猫步下载器", fileName || "点击查看任务", notify, "takeover-added");
}

// SubTask 13.4 + P2-10/P2-13：接管确认浮层。
// 流程：
//   1. 通过 item.referrer / finalUrl 定位源 tab。
//   2. 向 content script 发送 show-overlay 消息（带模式：auto/ask、倒计时毫秒、
//      文件大小与来源主机，供浮层展示更完整的决策信息）。
//      auto：倒计时（默认 1.5 秒，用户可调 0–5000）后自动接管；ask：等待用户
//      选择，20 秒超时放行浏览器。delayMs=0 时不弹浮层直接接管。
//   3. 用户点击"绕过"返回 { bypass: true }；"记住选择"由 content script 的
//      事后轻提示完成（兼容旧浮层的 remember 字段）。
//   4. 确认浮层不可用时，询问模式交还浏览器，自动模式按原设置继续。
const clampAutoDelayMs = (value) => Math.max(0, Math.min(5000, Math.round(Number(value ?? 0)) || 0));

export async function confirmTakeoverWithOverlay(item, settings, deps = {}) {
  const sendMessage = deps.sendMessage || ((tabId, msg) => chrome.tabs.sendMessage(tabId, msg));
  const notifyFn = deps.notify || notify;
  if (!settings.intercept) return true;
  if (Date.now() < Number(settings.bypassUntil || 0)) return true;
  const runtimeId = deps.runtimeId || chrome.runtime?.id;
  const swTime = deps.swStartTime || swStartTime;
  const evalResult = evaluateDownload(item, settings, runtimeId, swTime, { reevaluation: true });
  if (!evalResult.eligible) return false;
  const mode = settings.takeoverMode === "ask" ? "ask" : "auto";
  const tab = deps.tab || await findSourceTab(item, deps);
  if (!tab) return mode === "auto";
  const delayMs = clampAutoDelayMs(settings.autoDelayMs);
  if (mode === "auto" && delayMs <= 0) return true; // 0 秒 = 总是接管，不打扰。
  let downloadHost = "";
  try { downloadHost = new URL(item.finalUrl || item.url || "").hostname; } catch {}
  let response = null;
  const askOverlay = async () => sendMessage(tab.id, {
    type: "show-overlay",
    fileName: item.filename || "",
    mode,
    delayMs,
    sizeBytes: Number(item.totalBytes || 0),
    host: downloadHost,
  });
  try {
    response = await askOverlay();
  } catch {
    try {
      if (chrome.scripting?.executeScript) {
        await chrome.scripting.executeScript({ target: { tabId: tab.id }, files: ["src/content-ui.js", "src/pikpak-adapter.js", "src/landisk-bridge.js", "src/douyin-media.js", "src/content.js"] });
        response = await askOverlay();
      }
    } catch {}
  }
  if (typeof response?.bypass !== "boolean") return mode === "auto";
  if (response.remember && response.host) {
    await rememberSiteChoice(response.host, response.bypass ? "bypass" : "take");
  }
  if (response.bypass) {
    // 用户能点到绕过按钮说明正看着页面：浮层关闭 + "记住选择"轻提示已是
    // 明确反馈，不再叠加系统通知（减少打扰）。
    if (response.remember && response.host) {
      notifyFn("已记住：此站点由浏览器下载", "可在扩展弹窗中清除站点记忆");
    }
    return false;
  }
  return true;
}

/// 写入站点记忆选择；config() 每次下载都重新读存储，立即生效。
async function rememberSiteChoice(host, value) {
  try {
    const { siteChoices = {} } = await chrome.storage.local.get("siteChoices");
    siteChoices[host] = value;
    await chrome.storage.local.set({ siteChoices });
  } catch {}
}

const originOf = (url) => {
  try { return new URL(url).origin; } catch { return ""; }
};

/// 定位下载的来源标签页。
///
/// 优先级：当前活动标签（若与下载 referrer 同源，或无 referrer）→
/// 与 referrer 同源的任意标签（后台标签/其它窗口发起的下载也能正确投放
/// 浮层与成功徽章）→ 当前活动标签 → 任意活动标签。
export async function findSourceTab(item, deps = {}) {
  const queryTabs = deps.queryTabs || ((q) => chrome.tabs.query(q));
  const getTab = deps.getTab || ((id) => chrome.tabs?.get?.(id));
  const matchesIncognito = (tab) =>
    typeof item?.incognito !== "boolean" || Boolean(tab.incognito) === item.incognito;
  if (Number.isInteger(item?.tabId) && item.tabId >= 0) {
    try {
      const direct = await getTab(item.tabId);
      if (direct && /^https?:/i.test(direct.url || "") && matchesIncognito(direct)) {
        return direct;
      }
    } catch {}
  }
  const sourceOrigin = originOf(item?.referrer) || originOf(item?.url) || originOf(item?.finalUrl);
  const matches = (tab) => /^https?:/i.test(tab?.url || "")
    && originOf(tab.url) === sourceOrigin
    && matchesIncognito(tab);
  try {
    const active = (await queryTabs({ active: true, currentWindow: true }))?.find(matches);
    if (active) return active;
    const all = (await queryTabs({})) || [];
    return all.find((tab) => matches(tab) && tab.active) || all.find(matches) || null;
  } catch { return null; }
}

function hasHeaderIgnoreCase(headers, name) {
  const target = name.toLowerCase();
  return Object.keys(headers || {}).some((key) => key.toLowerCase() === target);
}

function sameSiteOrHost(urlA, urlB) {
  try {
    const a = new URL(urlA).hostname.toLowerCase();
    const b = new URL(urlB).hostname.toLowerCase();
    if (!a || !b) return false;
    if (a === b || a.endsWith(`.${b}`) || b.endsWith(`.${a}`)) return true;
    const partsA = a.split(".");
    const partsB = b.split(".");
    if (partsA.length >= 2 && partsB.length >= 2) {
      return partsA.slice(-2).join(".") === partsB.slice(-2).join(".");
    }
    return false;
  } catch {
    return false;
  }
}

export async function prepareSendTaskExtra(message, sender = {}, deps = {}) {
  const extra = { ...(message?.extra || {}) };
  const callerHeaders = { ...(extra.headers || {}) };
  const cookiesApi = deps.cookies ?? (typeof chrome !== "undefined" ? chrome?.cookies : undefined);
  const getTab = deps.getTab ?? ((id) => chrome.tabs?.get?.(id));
  let targetTab = sender?.tab || null;
  const senderIsExtensionPage = Boolean(targetTab?.url && /^chrome-extension:|^moz-extension:/i.test(targetTab.url));
  if ((!targetTab || senderIsExtensionPage) && Number.isInteger(message?.tabId) && message.tabId >= 0) {
    try { targetTab = await getTab(message.tabId); } catch {}
  }

  const baseHeaders = {};
  if (targetTab && /^https?:/i.test(message?.url || "")) {
    const cookies = await readTargetCookies(cookiesApi, message.url, {
      tab: targetTab,
      incognito: typeof targetTab.incognito === "boolean" ? targetTab.incognito : undefined,
    });
    const cookieHeader = buildCookieHeader(cookies);
    if (cookieHeader && !hasHeaderIgnoreCase(callerHeaders, "cookie")) {
      baseHeaders.Cookie = cookieHeader;
    }
    if (
      targetTab.url
      && /^https?:/i.test(targetTab.url)
      && !hasHeaderIgnoreCase(callerHeaders, "referer")
      && (sender?.tab || message?.includeReferer || sameSiteOrHost(targetTab.url, message.url))
    ) {
      baseHeaders.Referer = targetTab.url.split("#")[0];
    }
  }
  if (!hasHeaderIgnoreCase(callerHeaders, "user-agent") && typeof navigator !== "undefined" && navigator.userAgent) {
    baseHeaders["User-Agent"] = navigator.userAgent;
  }
  if (!hasHeaderIgnoreCase(callerHeaders, "accept")) {
    baseHeaders.Accept = "*/*";
  }
  if (!hasHeaderIgnoreCase(callerHeaders, "accept-language") && typeof navigator !== "undefined") {
    const lang = Array.isArray(navigator.languages) && navigator.languages.length > 0
      ? navigator.languages.join(",")
      : (navigator.language || "zh-CN,zh;q=0.9,en;q=0.8");
    if (lang) baseHeaders["Accept-Language"] = lang;
  }

  const mergedHeaders = { ...baseHeaders, ...callerHeaders };
  if (Object.keys(mergedHeaders).length > 0) {
    extra.headers = mergedHeaders;
  }
  return extra;
}

// 桥接错误转用户可读文案：剥离桌面端内部前缀，补上可操作指引。
function friendlyBridgeError(error) {
  const message = String(error?.message || error);
  if (message.startsWith("MEDIA_YT_DLP_MISSING:")) {
    return `${message.slice("MEDIA_YT_DLP_MISSING:".length).trim()}。请打开猫步下载器 → 设置 → 媒体工具，安装基础组件后重试。`;
  }
  return message;
}

function notify(title, message, notificationId) {
  // 图标路径相对扩展根目录解析（构建产物中位于 src/ 下）。
  const options = { type: "basic", iconUrl: "src/icon128.png", title, message };
  if (notificationId) {
    chrome.notifications.create(notificationId, options);
  } else {
    chrome.notifications.create(options);
  }
}

chrome.runtime.onMessage.addListener((message, sender, respond) => {
  (async () => {
    if (message.type === "media") { await chrome.storage.session.set({ [`media:${sender.tab?.id}`]: message.items }); return { ok: true }; }
    if (message.type === "pair") {
      const response = await compatFetch("/v1/pair", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ code: message.code, extension_id: chrome.runtime.id }) });
      if (!response.ok) throw new Error(await response.text()); const result = await response.json();
      await chrome.storage.local.set({ bridgeToken: result.token }); return { ok: true };
    }
    if (message.type === "health") {
      const response = await compatFetch("/v1/health");
      if (!response.ok) return { ok: false, paired: false };
      // 透传桌面端版本号：popup 用于比较扩展版本并提示更新/重载。
      const desktopVersion = await response.json().then((data) => String(data?.version || "")).catch(() => "");
      const stored = await chrome.storage.local.get("bridgeToken");
      if (!stored.bridgeToken) return { ok: true, paired: false, version: desktopVersion };
      try {
        const checkRes = await signedGet("/v1/tasks/recent");
        if (!checkRes.ok) {
          if (checkRes.status === 401) {
            await chrome.storage.local.remove("bridgeToken").catch(() => {});
            return { ok: true, paired: false, version: desktopVersion };
          }
        }
      } catch {
        const storedAfter = await chrome.storage.local.get("bridgeToken");
        if (!storedAfter.bridgeToken) {
          return { ok: true, paired: false, version: desktopVersion };
        }
      }
      const hasToken = Boolean((await chrome.storage.local.get("bridgeToken")).bridgeToken);
      return { ok: true, paired: hasToken, version: desktopVersion };
    }
    if (message.type === "send") {
      const fileName = message.fileName || inferMediaFilename(message.url);
      const extra = await prepareSendTaskExtra(message, sender);
      return { ok: true, item: await sendTask(message.url, fileName, extra) };
    }
    if (message.type === "send-pikpak-task") {
      try {
        const connectionCount = Number(message.connectionCount) || 16;
        const pikpakHeaders = {
          "Referer": "https://mypikpak.com/",
          "User-Agent": "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/120.0.0.0 Safari/537.36",
          ...(message.headers || {}),
        };
        const task = await sendTask(message.url, message.fileName, {
          headers: pikpakHeaders,
          connection_count: connectionCount,
        });
        notify("猫步下载器", `已添加 PikPak 任务 (${connectionCount} 线程)：${message.fileName || "文件"}`);
        return { ok: true, item: task };
      } catch (error) {
        const friendly = friendlyBridgeError(error);
        notify("猫步下载器发送失败", friendly);
        return { ok: false, error: friendly };
      }
    }
    if (message.type === "landisk-approval-details" || message.type === "landisk-approval-choice") {
      return landiskApproval.message(message, sender);
    }
    // 网页消息没有权限；必须在扩展 origin 的安全确认窗口批准当前绑定请求。
    if (message.type === "send-landisk-batch-task") {
      const gate = await fetchDesktopGate();
      const request = validateLanDiskRequest(message, sender, await config(), gate);
      const { bridgeToken } = await chrome.storage.local.get("bridgeToken");
      if (!bridgeToken || !gate) return { ok: false, fallback: true, error: "桌面端离线或尚未配对，已交还网页下载" };
      if (!await withKeepAlive(landiskApproval.ask(request, sender))) return { ok: false, fallback: true, error: "已交还网页下载" };
      const currentTab = await chrome.tabs.get(sender.tab.id);
      const frame = await chrome.webNavigation.getFrame({ tabId: sender.tab.id, frameId: 0 });
      if (frame?.documentId !== sender.documentId || frame.url !== (sender.url || sender.tab.url)) {
        throw new Error("来源页面已变化，请重新发起下载");
      }
      validateLanDiskRequest(message, { ...sender, tab: currentTab }, await config(), await fetchDesktopGate());
      const headers = await getTabDownloadHeaders(sender.tab, request.url);
      headers["Content-Type"] = "application/x-www-form-urlencoded";
      if (request.pin) headers["x-pin"] = request.pin;
      const task = await sendTask(request.url, request.fileName, {
        headers, method: "POST", body: request.body, connection_count: 16,
      });
      notify("猫步下载器", `已添加打包下载：${request.fileName}`);
      return { ok: true, item: task };
    }
    // 页内悬浮按钮（page 模式）：MSE 站点（B 站/YouTube 等）拿不到 http(s) 直链，
    // 发送页面 URL，与右键菜单"使用猫步下载器下载媒体"走相同的探测与任务构造流程。
    if (message.type === "download-page-media") {
      try {
        await sendPageMedia(message.url, message.title || sender.tab?.title, sender.tab);
        return { ok: true };
      } catch (error) {
        // 完整错误用系统通知展示（悬浮按钮空间有限只显示截断文案），
        // 内部前缀（如 MEDIA_YT_DLP_MISSING）翻译为带安装指引的中文。
        const friendly = friendlyBridgeError(error);
        notify("猫步下载器发送失败", friendly);
        return { ok: false, error: friendly };
      }
    }
    if (message.type === "probe") { const response = await signedFetch("/v1/media/probe", { url: normalizeMediaPageUrl(message.url) }, { timeoutMs: PROBE_TIMEOUT_MS }); if (!response.ok) throw new Error(await response.text()); return { ok: true, result: await response.json() }; }
    // magnet: 链接接管（BT-08）：content script 拦截页面磁力点击后发来。
    // 任何前置条件不满足（扩展开关/桌面端设置/配对/离线）都返回 fallback: true，
    // 由 content script 把链接交还浏览器原生处理（§5 离线回退，不丢失用户下载）。
    if (message.type === "send-magnet") {
      const url = String(message.url || "");
      if (!isDownloadableMagnet(url)) return { ok: false, fallback: true, error: "不是有效的磁力链接" };
      const settings = await config();
      if (!settings.intercept || !settings.interceptMagnet || Date.now() < Number(settings.bypassUntil || 0)) {
        return { ok: false, fallback: true };
      }
      const gate = await fetchDesktopGate();
      if (gate && (gate.btMagnetEnabled === false || gate.enabled === false)) return { ok: false, fallback: true };
      const { bridgeToken } = await chrome.storage.local.get("bridgeToken").catch(() => ({}));
      if (!bridgeToken) {
        await notifyThrottled(
          "unpaired",
          "尚未与桌面端配对，磁力已交还浏览器处理",
          "打开猫步下载器 → 设置 → 浏览器，输入配对码完成配对",
          notify,
          "unpaired-warning"
        );
        return { ok: false, fallback: true };
      }
      try {
        await sendTask(url);
        return { ok: true };
      } catch (error) {
        if (isDesktopOfflineError(error)) {
          await notifyThrottled("offline", "桌面端离线，磁力已交还浏览器处理", "点击此处打开猫步下载器", notify, "offline-warning");
          return { ok: false, fallback: true, offline: true };
        }
        const friendly = friendlyBridgeError(error);
        return { ok: false, fallback: true, error: friendly };
      }
    }
    if (message.type === "bypass") {
      if (message.cancel) {
        await chrome.storage.local.set({ bypassUntil: 0 });
        return { ok: true, active: false };
      }
      const until = Date.now() + Number(message.minutes || 10) * 60_000;
      await chrome.storage.local.set({ bypassUntil: until });
      return { ok: true, active: true, until };
    }
    // 流嗅探：popup 查询当前标签的嗅探记录与站点开关状态。
    if (message.type === "sniffed-media") {
      const items = snifferBridge ? snifferBridge.getItems(Number(message.tabId)) : [];
      return { ok: true, items, enabled: Boolean(snifferBridge?.isHostEnabled(message.host)) };
    }
    // 流嗅探站点开关：popup 为当前站点一键开启/关闭。
    if (message.type === "sniff-toggle") {
      const host = String(message.host || "").toLowerCase();
      if (!host) return { ok: false, error: "无效域名" };
      const { snifferHosts = [] } = await chrome.storage.local.get("snifferHosts");
      const hosts = toggleSniffHost(snifferHosts, host, Boolean(message.enabled));
      await chrome.storage.local.set({ snifferHosts: hosts });
      return { ok: true, enabled: Boolean(message.enabled), hosts };
    }
    // SubTask 13.1/13.2：弹窗查询最近任务、触发任务操作。
    if (message.type === "recent-tasks") {
      const response = await signedGet("/v1/tasks/recent");
      if (!response.ok) throw new Error(await response.text() || `HTTP ${response.status}`);
      return { ok: true, result: await response.json() };
    }
    if (message.type === "task-action") {
      return { ok: true, result: await performBridgeTaskAction(message.id, message.action, signedFetch) };
    }
    if (message.type === "sync-cookies") {
      const response = await signedFetch("/v1/media/credentials/sync", {
        domain: message.domain,
        cookie: message.cookie,
        force: Boolean(message.force),
        user_agent: typeof message.userAgent === "string" && message.userAgent ? message.userAgent : undefined,
      });
      if (!response.ok) throw new Error(await response.text() || `HTTP ${response.status}`);
      return { ok: true };
    }
    if (message.type === "grab-page-resources") {
      let targetTab = null;
      if (message.tabId) {
        try { targetTab = await chrome.tabs.get(Number(message.tabId)); } catch {}
      }
      if (!targetTab) targetTab = sender.tab;
      if (!targetTab) {
        const tabs = await chrome.tabs.query({ active: true, currentWindow: true });
        targetTab = tabs[0];
      }
      if (targetTab) {
        await openResourceGrabberForTab(targetTab);
      }
      return { ok: true };
    }
    if (message.type === "focus-desktop") {
      const focused = await focusDesktop();
      return { ok: Boolean(focused), error: focused ? undefined : "桌面端离线或未配对" };
    }
    return { ok: false, error: "未知请求" };
  })().then(respond).catch((error) => respond({ ok: false, error: error.message || String(error) }));
  return true;
});

// ---- 通知点击闭环（P0-1）----
// 所有带固定 ID 的通知被点击时唤起桌面端主窗口（POST /v1/focus）；
// 桌面端离线唤起失败时尝试打开扩展弹窗，给出配对/连接引导。
// 此前离线通知文案写着"点击此处打开猫步下载器"但没有任何点击监听，
// 点击毫无反应——本监听补上这一闭环。
const CLICKABLE_NOTIFICATIONS = new Set([
  "offline-warning",
  "unpaired-warning",
  "takeover-error",
  "takeover-cancel-error",
  "takeover-added",
]);
chrome.notifications.onClicked?.addListener?.((notificationId) => {
  if (!CLICKABLE_NOTIFICATIONS.has(notificationId)) return;
  void (async () => {
    // 未配对时 focusDesktop（需签名）必然失败，直接打开扩展弹窗给配对引导。
    let bridgeToken = null;
    try { ({ bridgeToken } = await chrome.storage.local.get("bridgeToken")); } catch {}
    const focused = bridgeToken ? await focusDesktop() : false;
    if (!focused) {
      try { await chrome.action.openPopup(); } catch { /* Chrome <127 不支持编程打开弹窗 */ }
    }
  })();
});

// ---- 接管看门狗（P0-4）----
// 每分钟检查 storage.session 中超龄的待接管标记：SW 崩溃/被回收导致下载
// 永久卡在暂停态时，由这里恢复放行。SW 启动时也立即检查一次。
const WATCHDOG_ALARM = "takeover-watchdog";
try {
  chrome.alarms?.create?.(WATCHDOG_ALARM, { periodInMinutes: 1 });
  chrome.alarms?.onAlarm?.addListener?.((alarm) => {
    if (alarm?.name === WATCHDOG_ALARM) void recoverStuckTakeovers();
  });
} catch { /* alarms 不可用（旧浏览器/测试环境）时退化为 SW 启动时检查。 */ }
void recoverStuckTakeovers();

// ---- 快捷键（P3-19）----
// toggle-takeover：临时暂停/恢复接管 10 分钟（与弹窗按钮同一存储位）。
// send-page-media：把当前页媒体发送到桌面端（与悬浮按钮 page 模式一致）。
chrome.commands?.onCommand?.addListener?.((command) => {
  void (async () => {
    if (command === "toggle-takeover") {
      const { bypassUntil } = await chrome.storage.local.get("bypassUntil").catch(() => ({}));
      if (Number(bypassUntil || 0) > Date.now()) {
        await chrome.storage.local.set({ bypassUntil: 0 });
        notify("已恢复接管", "浏览器下载将继续交给猫步下载器");
      } else {
        await chrome.storage.local.set({ bypassUntil: Date.now() + 10 * 60_000 });
        notify("接管已暂停 10 分钟", "期间下载由浏览器处理");
      }
      return;
    }
    if (command === "send-page-media") {
      try {
        const [tab] = await chrome.tabs.query({ active: true, currentWindow: true });
        if (!tab?.url || !/^https?:/i.test(tab.url)) {
          notify("无法发送页面媒体", "当前标签页不是 HTTP/HTTPS 页面");
          return;
        }
        await sendPageMedia(tab.url, tab.title, tab);
        notify("已发送到猫步下载器", tab.title || tab.url);
      } catch (error) {
        notify("猫步下载器发送失败", friendlyBridgeError(error));
      }
    }
  })();
});

// ---- 媒体平台 Cookie 同步（P1-7）----
// 节流时间戳持久化到 storage.session，同时在内存中记录上次成功同步的 Cookie 指纹：
// 同一平台 Cookie 内容发生变化（例如用户在网盘页完成登录后刷新）会立即同步，
// 未变化时才按 5 分钟节流，避免先开未登录页导致后续登录态被跳过 5 分钟。
// 域名表统一来自 domains.js（此前 background 与 popup 各复制一份）。
const SYNC_INTERVAL_MS = 5 * 60_000;
const lastSyncFingerprints = new Map();

function fingerprintCookieHeader(cookieHeader) {
  let hash = 2166136261;
  for (let i = 0; i < cookieHeader.length; i += 1) {
    hash ^= cookieHeader.charCodeAt(i);
    hash = Math.imul(hash, 16777619);
  }
  return `${cookieHeader.length}:${hash >>> 0}`;
}

const PAN123_HOST_RE = /(?:^|\.)(?:123pan\.(?:com|cn)|123(?:684|685|865|912|952|592)\.com)$/;

function credentialSyncTargetUrl(baseDomain, pageUrl) {
  if (baseDomain === "pan.baidu.com") return "https://pan.baidu.com/";
  if (baseDomain === "pan.quark.cn") return "https://pan.quark.cn/";
  if (baseDomain === "123pan.com") {
    try {
      const parsed = new URL(pageUrl);
      if (PAN123_HOST_RE.test(parsed.hostname.toLowerCase())) {
        return `${parsed.origin}/`;
      }
    } catch {}
    return "https://www.123pan.com/";
  }
  return pageUrl;
}

function isUsableSyncedCookies(baseDomain, cookieHeader) {
  if (!cookieHeader) return false;
  // 访问 www.baidu.com 等非网盘页时仅在已存在 BDUSS 登录态的情况下同步，避免未登录搜索页写入残缺 Cookie。
  if (baseDomain === "pan.baidu.com") {
    return /(?:^|;\s*)BDUSS=[^;\s]+/.test(cookieHeader);
  }
  return true;
}

async function shouldSyncNow(baseDomain, fingerprint) {
  if (fingerprint && lastSyncFingerprints.get(baseDomain) !== fingerprint) {
    return true;
  }
  try {
    const session = chrome.storage?.session;
    if (!session?.get) return true;
    const { mediaSyncLast = {} } = await session.get("mediaSyncLast");
    return Date.now() - Number(mediaSyncLast[baseDomain] || 0) > SYNC_INTERVAL_MS;
  } catch {
    return true; // storage 暂不可用时宁可多同步一次，不丢凭证。
  }
}

async function recordSyncedDomain(baseDomain, fingerprint) {
  if (fingerprint) lastSyncFingerprints.set(baseDomain, fingerprint);
  try {
    const session = chrome.storage?.session;
    if (!session?.get || !session?.set) return;
    const { mediaSyncLast = {} } = await session.get("mediaSyncLast");
    mediaSyncLast[baseDomain] = Date.now();
    await session.set({ mediaSyncLast });
  } catch {}
}

async function syncCookiesForDomain(domain, url, tab) {
  if (tab?.incognito) return; // 无痕登录态不得自动写入持久凭证库。
  try {
    const { bridgeToken } = await chrome.storage.local.get("bridgeToken");
    if (!bridgeToken) return;
    const targetUrl = credentialSyncTargetUrl(domain, url);
    let cookieHeader = "";
    if (domain === "pan.quark.cn") {
      cookieHeader = await readQuarkCredentialJar(chrome.cookies, tab).catch(() => "");
      if (!cookieHeader) {
        const [panCookies, driveCookies] = await Promise.all([
          readTargetCookies(chrome.cookies, "https://pan.quark.cn/", { tab }),
          readTargetCookies(chrome.cookies, "https://drive.quark.cn/", { tab }),
        ]);
        const merged = new Map();
        for (const c of [...panCookies, ...driveCookies]) {
          if (c?.name) merged.set(c.name, c);
        }
        cookieHeader = buildCookieHeader([...merged.values()]);
      }
    } else {
      cookieHeader = buildCookieHeader(await readTargetCookies(chrome.cookies, targetUrl, { tab }));
    }
    if (!isUsableSyncedCookies(domain, cookieHeader)) return;
    const fingerprint = fingerprintCookieHeader(cookieHeader);
    if (!await shouldSyncNow(domain, fingerprint)) return;
    const response = await signedFetch("/v1/media/credentials/sync", { domain, cookie: cookieHeader });
    if (response?.ok) {
      await recordSyncedDomain(domain, fingerprint);
    }
  } catch { /* 认证失败不输出 Cookie 或包含认证信息的上游错误。 */ }
}

async function maybeSyncTabCookies(tab) {
  if (tab?.incognito) return;
  try {
    const hostname = new URL(tab.url).hostname.toLowerCase();
    const { customMediaDomains = [] } = await chrome.storage.local.get("customMediaDomains");
    const baseDomain = matchMediaDomain(hostname, customMediaDomains);
    if (baseDomain) {
      await syncCookiesForDomain(baseDomain, tab.url, tab);
    }
  } catch {}
}

chrome.tabs.onUpdated.addListener((tabId, changeInfo, tab) => {
  if (changeInfo.status === "complete" && tab.url) {
    return maybeSyncTabCookies(tab);
  }
});

async function syncAllOpenTabs() {
  try {
    const tabs = await chrome.tabs.query({});
    for (const tab of tabs) {
      if (tab.url) await maybeSyncTabCookies(tab);
    }
  } catch (err) {
    console.error("Failed to query open tabs on startup:", err);
  }
}

// Call on startup
void syncAllOpenTabs();
