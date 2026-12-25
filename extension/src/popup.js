import { sendWithCurrentPageAuth, buildCookieHeader, exportCurrentPageCookies, readQuarkCredentialJar } from "./auth-download.js";
import { readTargetCookies } from "./cookie-context.js";
import { describeIgnoredReason, shortReasonLabel } from "./reasons.js";
import { matchMediaDomain } from "./domains.js";
import { isCurlCommand, parseExtensionCurl } from "./curl-extract.js";

// ---- 放行历史批量补发纯函数（供 popup 与单元测试共用） ----
export function isResendableIgnoredEntry(entry) {
  return /^https?:\/\//i.test(String(entry?.url || "").trim());
}

export function collectResendableIgnoredEntries(entries, limit = 10) {
  if (!Array.isArray(entries) || !entries.length) return [];
  const maxItems = Math.max(0, Number(limit) || 0);
  const visible = maxItems > 0 ? entries.slice(-maxItems).reverse() : [];
  return visible.filter(isResendableIgnoredEntry);
}

export function buildIgnoredSendPayload(entry, tabId) {
  const url = String(entry?.url || "").trim();
  const referrer = String(entry?.referrer || "").trim();
  return {
    type: "send",
    url,
    fileName: entry?.filename || undefined,
    tabId: Number.isInteger(tabId) ? tabId : undefined,
    extra: referrer ? { headers: { Referer: referrer } } : undefined,
  };
}

export async function resendIgnoredEntries(entries, sendCall, tabId) {
  const valid = Array.isArray(entries) ? entries.filter(isResendableIgnoredEntry) : [];
  let sent = 0;
  let failed = 0;
  for (const entry of valid) {
    const response = await sendCall(buildIgnoredSendPayload(entry, tabId));
    if (response?.ok) sent += 1;
    else failed += 1;
  }
  return { sent, failed, total: valid.length };
}

async function initPopup() {
const $ = (id) => document.getElementById(id);
const [tab] = await chrome.tabs.query({ active: true, currentWindow: true }).catch(() => [null]);
const currentTabUrl = tab?.url || "";
const isHttpTab = /^https?:/i.test(currentTabUrl);
const stored = await chrome.storage.local.get([
  "intercept", "minSizeMb", "bypassUntil", "takeoverMode", "interceptMagnet", "mediaQuality",
  "autoDelayMs", "subtitlePref",
]).catch(() => ({}));

const interceptEl = $("intercept");
if (interceptEl) interceptEl.checked = stored.intercept ?? true;

// ---- 最小文件大小：预设下拉 + 自定义输入（P3-21） ----
const MIN_SIZE_PRESETS = [0, 1, 5, 20, 100];
const minSizeEl = $("minSize");
const minSizeCustomEl = $("minSizeCustom");
function syncMinSizeUi(value) {
  if (!minSizeEl || !minSizeCustomEl) return;
  const numeric = Number(value ?? 0);
  if (MIN_SIZE_PRESETS.includes(numeric)) {
    minSizeEl.value = String(numeric);
    minSizeCustomEl.classList.add("hidden");
    minSizeCustomEl.value = "";
  } else {
    minSizeEl.value = "custom";
    minSizeCustomEl.classList.remove("hidden");
    minSizeCustomEl.value = String(Math.max(1, Math.floor(numeric || 1)));
  }
}
syncMinSizeUi(stored.minSizeMb ?? 0);

const takeoverModeEl = $("takeoverMode");
if (takeoverModeEl) takeoverModeEl.value = stored.takeoverMode === "ask" ? "ask" : "auto";
// 自动接管倒计时（0–5000ms，默认 0）。不在预设中的值就近吸附到最近的档位。
const autoDelayEl = $("autoDelay");
const AUTO_DELAY_PRESETS = [0, 1000, 1500, 2000, 3000, 5000];
if (autoDelayEl) {
  const value = Number(stored.autoDelayMs ?? 0);
  const nearest = AUTO_DELAY_PRESETS.reduce((best, preset) =>
    Math.abs(preset - value) < Math.abs(best - value) ? preset : best, 0);
  autoDelayEl.value = String(nearest);
}
const interceptMagnetEl = $("interceptMagnet");
if (interceptMagnetEl) interceptMagnetEl.checked = stored.interceptMagnet ?? true;
const mediaQualityEl = $("mediaQuality");
if (mediaQualityEl) mediaQualityEl.value = ["best", "1080", "720", "audio"].includes(stored.mediaQuality) ? stored.mediaQuality : "best";
const subtitlePrefEl = $("subtitlePref");
if (subtitlePrefEl) subtitlePrefEl.value = ["all", "zh", "none"].includes(stored.subtitlePref) ? stored.subtitlePref : "all";

function message(text, error = false) {
  const el = $("message");
  if (el) {
    el.textContent = text;
    el.classList.toggle("error", error);
  }
}
function call(payload) {
  return new Promise((resolve) => {
    try {
      chrome.runtime.sendMessage(payload, resolve);
    } catch {
      resolve(null);
    }
  });
}

async function health() {
  const response = await call({ type: "health" });
  const online = Boolean(response?.ok);
  const paired = Boolean(response?.paired);
  const desktopVersion = String(response?.version || "");
  const extVersion = chrome.runtime.getManifest()?.version || "";
  const statusEl = $("status");
  if (statusEl) {
    statusEl.classList.toggle("online", online && paired);
    statusEl.classList.toggle("unpaired", online && !paired);
  }
  const connEl = $("connection");
  if (connEl) {
    if (!online) connEl.textContent = "桌面端未连接";
    else if (!paired) connEl.textContent = "桌面端在线（未配对）";
    else connEl.textContent = "桌面端已连接";
  }
  // 版本一致性提示：扩展与桌面端版本同步发布，不一致时引导更新扩展并重载。
  const updateBoxEl = $("updateBox");
  const updateTextEl = $("updateText");
  if (updateBoxEl && updateTextEl) {
    const mismatch = online && desktopVersion && extVersion && desktopVersion !== extVersion;
    updateBoxEl.classList.toggle("hidden", !mismatch);
    if (mismatch) {
      updateTextEl.textContent = `桌面端为 v${desktopVersion}，扩展为 v${extVersion}。请在桌面端「设置 → 关于」一键更新扩展后，点击下方按钮重载。`;
    }
  }
  const pairBoxEl = $("pairBox");
  if (pairBoxEl) pairBoxEl.classList.toggle("hidden", !online || paired);
  // 配对框可见时自动聚焦输入框：打开弹窗即可直接键入/粘贴配对码。
  if (online && !paired) $("pairCode")?.focus();
  message(!online ? "请先启动猫步下载器；下载会保留在浏览器中" : paired ? "连接安全，可以发送下载" : "需要先在下方输入 6 位配对码完成授权", !online || !paired);
}
await health().catch(() => {});
const reloadExtEl = $("reloadExt");
if (reloadExtEl) reloadExtEl.onclick = () => chrome.runtime.reload();
const openGithubEl = $("openGithub");
if (openGithubEl) {
  openGithubEl.onclick = () => {
    chrome.tabs.create({ url: "https://github.com/maobukeai/maobu-fetch" });
  };
}
const focusDesktopEl = $("focusDesktop");
if (focusDesktopEl) {
  focusDesktopEl.onclick = async () => {
    if (focusDesktopEl.disabled) return;
    focusDesktopEl.disabled = true;
    try {
      message("正在唤起猫步下载器…");
      const response = await call({ type: "focus-desktop" });
      if (response?.ok) {
        message("已唤起猫步下载器主界面");
      } else {
        message(`唤起失败：${response?.error || "桌面端离线或未配对"}`, true);
      }
    } finally {
      focusDesktopEl.disabled = false;
    }
  };
}
const refreshEl = $("refresh");
if (refreshEl) refreshEl.onclick = async () => {
  await health().catch(() => {});
  await renderTasks().catch(() => {});
};

// ---- 配对（P2-12：粘贴自动去非数字、满 6 位自动提交） ----
async function doPair() {
  const codeEl = $("pairCode");
  if (!codeEl || $("pair")?.disabled || $("pairBox")?.classList.contains("hidden")) return;
  const code = codeEl.value.replace(/\D/g, "").slice(0, 6);
  codeEl.value = code;
  if (!/^\d{6}$/.test(code)) return message("请输入 6 位配对码", true);
  const pairBtn = $("pair");
  if (pairBtn) pairBtn.disabled = true;
  try {
    const result = await call({ type: "pair", code });
    if (result?.ok) {
      codeEl.value = "";
      message("配对成功");
      await health().catch(() => {});
    } else {
      message(`配对失败：${result?.error || "未知错误"}`, true);
    }
  } finally {
    if (pairBtn) pairBtn.disabled = false;
  }
}
const pairEl = $("pair");
if (pairEl) pairEl.onclick = doPair;
const pairCodeEl = $("pairCode");
if (pairCodeEl) {
  pairCodeEl.addEventListener("input", () => {
    const digits = pairCodeEl.value.replace(/\D/g, "").slice(0, 6);
    if (pairCodeEl.value !== digits) pairCodeEl.value = digits;
    if (digits.length === 6) void doPair();
  });
  pairCodeEl.addEventListener("keydown", (event) => {
    if (event.key === "Enter") void doPair();
  });
}

const STREAM_URL_RE = /\.(?:m3u8|mpd|m4s|ts)(?:$|[?#])/i;

function isDirectMediaItem(item) {
  const url = String(item?.url || "");
  if (!/^https?:\/\//i.test(url)) return false;
  if (item?.kind === "stream" || item?.type === "stream") return false;
  return !STREAM_URL_RE.test(url);
}

function mediaDisplayName(item) {
  let name = item.name || item.title || "媒体资源";
  if (!item.name && item.url) {
    try {
      name = decodeURIComponent(item.url.split("/").pop()?.split("?")[0] || "") || name;
    } catch { /* 保留原始段 */ }
  }
  return String(name).slice(0, 80);
}

async function copyUrlWithFeedback(url, buttonEl, label = "已复制链接") {
  if (!url) return;
  try {
    await navigator.clipboard.writeText(url);
    message(label);
    if (buttonEl) {
      const original = buttonEl.textContent;
      buttonEl.textContent = "✓";
      buttonEl.classList.add("copied");
      setTimeout(() => {
        buttonEl.textContent = original;
        buttonEl.classList.remove("copied");
      }, 1200);
    }
  } catch {
    message("复制失败，请检查剪贴板权限", true);
  }
}

async function sendDirectMediaBatch(buttonEl, directItems) {
  if (!directItems.length || buttonEl?.disabled) return;
  if (buttonEl) buttonEl.disabled = true;
  try {
    message(`正在批量发送 ${directItems.length} 条媒体…`);
    const extra = currentTabUrl ? { headers: { Referer: currentTabUrl } } : undefined;
    let sent = 0;
    let failed = 0;
    for (const item of directItems) {
      const response = await call({
        type: "send",
        url: item.url,
        fileName: mediaDisplayName(item),
        tabId: Number.isInteger(tab?.id) ? tab.id : undefined,
        extra,
      });
      if (response?.ok) sent += 1;
      else failed += 1;
    }
    if (failed === 0) {
      message(`已发送全部 ${sent} 条媒体到桌面端`);
    } else {
      message(`已发送 ${sent} 条媒体，${failed} 条失败`, sent === 0);
    }
  } finally {
    if (buttonEl) buttonEl.disabled = false;
  }
}

const tabId = tab?.id;
const key = tabId ? `media:${tabId}` : "";
let items = [];
if (key && chrome.storage.session) {
  try {
    const session = await chrome.storage.session.get(key);
    items = session[key] || [];
  } catch {}
}
const countEl = $("count");
if (countEl) countEl.textContent = String(items.length);

const visiblePageMedia = items.slice(-10).reverse();
const directPageMedia = visiblePageMedia.filter(isDirectMediaItem);
const sendAllMediaEl = $("sendAllMedia");
if (sendAllMediaEl) {
  sendAllMediaEl.classList.toggle("hidden", directPageMedia.length < 2);
  sendAllMediaEl.title = `一键发送 ${directPageMedia.length} 条直链媒体到桌面端`;
  sendAllMediaEl.onclick = () => void sendDirectMediaBatch(sendAllMediaEl, directPageMedia);
}

if (visiblePageMedia.length) {
  const mediaEl = $("media");
  if (mediaEl) {
    mediaEl.innerHTML = "";
    visiblePageMedia.forEach((item) => {
      const row = document.createElement("div");
      row.className = "media-item";
      const name = mediaDisplayName(item);
      row.innerHTML = "<i>↓</i><div><b></b><small></small></div>"
        + "<div class='media-actions'>"
        + "<button class='media-copy' type='button' title='复制链接' aria-label='复制链接'>⎘</button>"
        + "<button class='media-send' type='button' title='发送' aria-label='发送'>＋</button>"
        + "</div>";
      row.querySelector("b").textContent = name;
      row.querySelector("b").title = item.url || "";
      row.querySelector("small").textContent = item.type;
      const copyBtn = row.querySelector(".media-copy");
      copyBtn.onclick = () => void copyUrlWithFeedback(item.url, copyBtn, "已复制媒体链接");
      // 媒体 URL 来自当前页面元素，附带页面 Referer 提升鉴权 CDN 的成功率。
      const mediaSendBtn = row.querySelector(".media-send");
      mediaSendBtn.onclick = async () => {
        const ok = await send(item.url, name, { headers: { Referer: currentTabUrl } });
        if (ok) {
          mediaSendBtn.textContent = "✓";
          setTimeout(() => { mediaSendBtn.textContent = "＋"; }, 1400);
        }
      };
      mediaEl.append(row);
    });
  }
}

async function send(url, fileName, extra) {
  if (!url) return false;
  message("正在发送…");
  const response = await call({
    type: "send",
    url,
    fileName,
    tabId: Number.isInteger(tab?.id) ? tab.id : undefined,
    extra,
  });
  message(response?.ok ? "已发送到桌面端" : `发送失败：${response?.error || "请检查配对状态"}`, !response?.ok);
  return Boolean(response?.ok);
}

const sendEl = $("send");
const urlEl = $("url");
// 磁力 / cURL 徽标 + 剪贴板粘贴（P3）：识别 magnet: 显示 🧲，识别 cURL 显示 cURL 徽标。
const magnetBadgeEl = $("magnetBadge");
const curlBadgeEl = $("curlBadge");
const urlWrapEl = $("urlWrap");
const pasteEl = $("paste");

function normalizePastedInput(raw) {
  const trimmed = String(raw || "").trim();
  if (!isCurlCommand(trimmed)) return trimmed;
  return trimmed
    .replace(/\\\r?\n\s*/g, " ")
    .replace(/\^\r?\n\s*/g, " ")
    .replace(/\r?\n/g, " ");
}

const syncUrlBadges = () => {
  if (!urlEl) return;
  const raw = urlEl.value.trim();
  const isMagnet = /^magnet:/i.test(raw);
  const parsedCurl = !isMagnet ? parseExtensionCurl(raw) : null;
  const isCurl = !isMagnet && (Boolean(parsedCurl) || isCurlCommand(raw));
  if (magnetBadgeEl) magnetBadgeEl.classList.toggle("hidden", !isMagnet);
  if (curlBadgeEl) {
    curlBadgeEl.classList.toggle("hidden", !isCurl);
    if (parsedCurl) {
      const headerNames = Object.keys(parsedCurl.headers);
      curlBadgeEl.title = headerNames.length
        ? `检测到 cURL 命令，将提取链接与公开请求头（${headerNames.join(" / ")}）`
        : "检测到 cURL 命令，将自动提取下载链接";
    } else if (isCurl) {
      curlBadgeEl.title = "检测到 cURL 命令，请确认包含有效的 http(s) 链接";
    }
  }
  urlWrapEl?.classList.toggle("has-magnet", isMagnet);
  urlWrapEl?.classList.toggle("has-curl", isCurl);
};

if (urlEl) {
  urlEl.addEventListener("input", syncUrlBadges);
  urlEl.addEventListener("paste", (event) => {
    const text = event.clipboardData?.getData("text");
    if (!text || !/[\r\n]/.test(text) || !isCurlCommand(text)) return;
    event.preventDefault();
    urlEl.value = normalizePastedInput(text);
    syncUrlBadges();
  });
}
if (pasteEl) {
  pasteEl.onclick = async () => {
    try {
      const text = normalizePastedInput(await navigator.clipboard.readText());
      if (!text) { message("剪贴板为空", true); return; }
      if (urlEl) { urlEl.value = text; syncUrlBadges(); urlEl.focus(); }
    } catch {
      message("无法读取剪贴板，请手动粘贴", true);
    }
  };
}
if (sendEl && urlEl) {
  sendEl.onclick = () => {
    const raw = urlEl.value.trim();
    if (!raw) return;
    const parsedCurl = parseExtensionCurl(raw);
    if (parsedCurl) {
      return send(parsedCurl.url, undefined, { headers: parsedCurl.headers });
    }
    if (isCurlCommand(raw)) {
      message("未在 cURL 命令中找到有效的 http(s) 下载链接", true);
      return;
    }
    return send(raw);
  };
  urlEl.onkeydown = (event) => {
    if (event.key === "Enter") sendEl.click();
  };
}

// SubTask 45.1～45.5：使用当前页面登录态下载。
// 仅在当前 tab 是 http(s) 页面时显示按钮；点击后调用 auth-download.js 中的
// sendWithCurrentPageAuth 辅助函数：从 chrome.cookies.getAll 获取当前页 Cookie，
// 通过本地桥一次性传递给桌面端，不写入扩展 storage。
const authDownloadSection = $("authDownload");
const useAuthDownloadEl = $("useAuthDownload");
if (authDownloadSection && isHttpTab) {
  authDownloadSection.classList.remove("hidden");
}

const PAN123_SYNC_HOST_RE = /(?:^|\.)(?:123pan\.(?:com|cn)|123(?:684|685|865|912|952|592)\.com)$/;

function credentialSyncUrl(baseDomain, pageUrl) {
  if (baseDomain === "pan.baidu.com") return "https://pan.baidu.com/";
  if (baseDomain === "pan.quark.cn") return "https://pan.quark.cn/";
  if (baseDomain === "123pan.com") {
    try {
      const parsed = new URL(pageUrl);
      if (PAN123_SYNC_HOST_RE.test(parsed.hostname.toLowerCase())) {
        return `${parsed.origin}/`;
      }
    } catch {}
    return "https://www.123pan.com/";
  }
  return pageUrl;
}

// 打开弹窗时同步当前媒体平台 Cookie（域名表统一来自 domains.js，
// 含用户在选项页配置的自定义同步域名，与 background 的逻辑保持一致）。
if (isHttpTab && !tab?.incognito) {
  (async () => {
    try {
      const urlObj = new URL(currentTabUrl);
      const { customMediaDomains = [] } = await chrome.storage.local.get("customMediaDomains").catch(() => ({}));
      const baseDomain = matchMediaDomain(urlObj.hostname, customMediaDomains);
      if (!baseDomain) return;
      let cookieHeader = "";
      if (baseDomain === "pan.quark.cn") {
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
        const cookies = await readTargetCookies(chrome.cookies, credentialSyncUrl(baseDomain, currentTabUrl), { tab });
        cookieHeader = buildCookieHeader(cookies);
      }
      if (baseDomain === "pan.baidu.com" && !/(?:^|;\s*)BDUSS=[^;\s]+/.test(cookieHeader)) return;
      if (cookieHeader) {
        await call({ type: "sync-cookies", domain: baseDomain, cookie: cookieHeader }).catch(() => {});
      }
    } catch {}
  })();
}
if (useAuthDownloadEl) {
  const authMenuEl = $("authMenu");
  const authOneShotEl = $("authOneShot");
  const authSyncCredentialEl = $("authSyncCredential");
  const authExportCookiesEl = $("authExportCookies");

  const closeAuthMenu = (restoreFocus = false) => {
    if (authMenuEl) authMenuEl.classList.add("hidden");
    useAuthDownloadEl.setAttribute("aria-expanded", "false");
    if (restoreFocus) useAuthDownloadEl.focus();
  };
  const toggleAuthMenu = () => {
    if (!authMenuEl) return;
    const willOpen = authMenuEl.classList.contains("hidden");
    authMenuEl.classList.toggle("hidden", !willOpen);
    useAuthDownloadEl.setAttribute("aria-expanded", willOpen ? "true" : "false");
    if (willOpen) authMenuEl.querySelector("[role='menuitem']")?.focus();
  };

  useAuthDownloadEl.onclick = () => {
    if (!isHttpTab) {
      message("当前页面不是 HTTP/HTTPS 页面，无法获取登录态", true);
      return;
    }
    toggleAuthMenu();
  };

  // 点击下拉外部收起菜单
  document.addEventListener("click", (event) => {
    if (authMenuEl?.classList.contains("hidden")) return;
    const dropdown = $("authDropdown");
    if (dropdown && !dropdown.contains(event.target)) closeAuthMenu(false);
  });
  // ESC 收起并方向键导航
  document.addEventListener("keydown", (event) => {
    if (authMenuEl?.classList.contains("hidden")) return;
    if (event.key === "Escape") {
      event.preventDefault();
      closeAuthMenu(true);
      return;
    }
    const items = Array.from(authMenuEl.querySelectorAll("[role='menuitem']"));
    if (!items.length) return;
    const idx = items.indexOf(document.activeElement);
    if (event.key === "ArrowDown" || event.key === "ArrowUp") {
      event.preventDefault();
      const delta = event.key === "ArrowDown" ? 1 : -1;
      items[(idx + delta + items.length) % items.length]?.focus();
    } else if (event.key === "Home" || event.key === "End") {
      event.preventDefault();
      items[event.key === "Home" ? 0 : items.length - 1]?.focus();
    }
  });

  if (authOneShotEl) {
    authOneShotEl.onclick = async () => {
      closeAuthMenu();
      if (!isHttpTab) {
        message("当前页面不是 HTTP/HTTPS 页面，无法获取登录态", true);
        return;
      }
      if (!useAuthDownloadEl.disabled) useAuthDownloadEl.disabled = true;
      try {
        // 下载 URL 优先使用快速下载输入框的值（若为 cURL 则提取目标链接），否则使用当前页 URL。
        const rawInput = urlEl?.value?.trim() || "";
        const downloadUrl = parseExtensionCurl(rawInput)?.url || rawInput || currentTabUrl;
        message("正在发送登录态…");
        const result = await sendWithCurrentPageAuth({
          url: downloadUrl,
          pageUrl: currentTabUrl,
          userAgent: navigator.userAgent,
          cookiesApi: chrome.cookies,
          sendMessage: call,
          tab,
        });
        if (result.ok) {
          message("已发送登录态到桌面端");
        } else {
          message(`登录态发送失败：${result.error}`, true);
        }
      } catch (error) {
        message(`登录态发送失败：${error?.message || error}`, true);
      } finally {
        useAuthDownloadEl.disabled = false;
      }
    };
  }

  if (authSyncCredentialEl) {
    authSyncCredentialEl.onclick = async () => {
      closeAuthMenu();
      if (!isHttpTab) {
        message("当前页面不是 HTTP/HTTPS 页面，无法获取登录态", true);
        return;
      }
      if (!authSyncCredentialEl.disabled) authSyncCredentialEl.disabled = true;
      let quarkSync = false;
      try {
        const urlObj = new URL(currentTabUrl);
        const { customMediaDomains = [] } = await chrome.storage.local.get("customMediaDomains").catch(() => ({}));
        const baseDomain = matchMediaDomain(urlObj.hostname, customMediaDomains);
        const targetDomain = baseDomain || urlObj.hostname.toLowerCase().replace(/^www\./, "");
        const targetUrl = credentialSyncUrl(baseDomain, currentTabUrl);
        quarkSync = targetDomain === "pan.quark.cn";
        message("正在读取并同步当前站点 Cookie…");
        const cookieHeader = quarkSync
          ? await readQuarkCredentialJar(chrome.cookies, tab)
          : buildCookieHeader(await readTargetCookies(chrome.cookies, targetUrl, { tab }));
        if (!cookieHeader) {
          message(quarkSync
            ? "请在 Chrome 或 Edge 的普通窗口打开夸克网盘，在官方页面登录后再同步"
            : "未读取到当前站点的可用 Cookie，请确认已登录（无痕模式需使用导出 cookies.txt）", true);
          return;
        }
        if (targetDomain === "pan.baidu.com") {
          const hasBduss = /(?:^|;\s*)BDUSS=[^;\s]+/.test(cookieHeader);
          if (!hasBduss) {
            message("未检测到百度网盘登录 Cookie（缺少 BDUSS），请先登录 pan.baidu.com", true);
            return;
          }
          const hasStoken = /(?:^|;\s*)STOKEN=[^;\s]+/.test(cookieHeader);
          if (!hasStoken && urlObj.hostname !== "pan.baidu.com" && urlObj.hostname !== "yun.baidu.com") {
            message("请先切换到 pan.baidu.com 网盘页面后再同步，以获取完整 STOKEN", true);
            return;
          }
        }
        const response = await call({
          type: "sync-cookies",
          domain: targetDomain,
          cookie: cookieHeader,
          force: true,
          userAgent: navigator.userAgent,
        });
        if (response?.ok) {
          message(`已将 ${targetDomain} 凭证同步到桌面端（可在设置页点击检测确认）`);
        } else {
          const reason = quarkSync ? "请检查桌面端是否已连接并配对" : response?.error || "请检查桌面端是否已连接并配对";
          message(`同步失败：${reason}`, true);
        }
      } catch (error) {
        message(quarkSync ? "夸克登录态同步失败，请检查配对后重试" : `同步失败：${error?.message || error}`, true);
      } finally {
        authSyncCredentialEl.disabled = false;
      }
    };
  }

  if (authExportCookiesEl) {
    authExportCookiesEl.onclick = async () => {
      closeAuthMenu();
      if (!isHttpTab) {
        message("当前页面不是 HTTP/HTTPS 页面，无法获取登录态", true);
        return;
      }
      if (!authExportCookiesEl.disabled) authExportCookiesEl.disabled = true;
      try {
        message("正在导出 cookies.txt…");
        const triggerDownload = (content, fileName) => new Promise((resolve, reject) => {
          try {
            const blob = new Blob([content], { type: "text/plain" });
            const url = URL.createObjectURL(blob);
            const a = document.createElement("a");
            a.href = url;
            a.download = fileName;
            document.body.appendChild(a);
            a.click();
            setTimeout(() => {
              document.body.removeChild(a);
              URL.revokeObjectURL(url);
              resolve();
            }, 100);
          } catch (e) {
            reject(e);
          }
        });
        const result = await exportCurrentPageCookies({
          pageUrl: currentTabUrl,
          cookiesApi: chrome.cookies,
          tab,
          triggerDownload,
        });
        if (result.ok) {
          message(`已导出 ${result.fileName}，请在「设置 → 媒体凭证」中导入`);
        } else {
          message(`导出失败：${result.error}`, true);
        }
      } catch (error) {
        message(`导出失败：${error?.message || error}`, true);
      } finally {
        authExportCookiesEl.disabled = false;
      }
    };
  }
}

// ---- 设置项 ----
if (interceptEl) {
  interceptEl.onchange = async (event) => {
    await chrome.storage.local.set({ intercept: event.target.checked }).catch(() => {});
  };
}
if (takeoverModeEl) {
  takeoverModeEl.onchange = async (event) => {
    await chrome.storage.local.set({ takeoverMode: event.target.value === "ask" ? "ask" : "auto" }).catch(() => {});
  };
}
if (autoDelayEl) {
  autoDelayEl.onchange = async (event) => {
    await chrome.storage.local.set({ autoDelayMs: Number(event.target.value) || 0 }).catch(() => {});
  };
}
if (subtitlePrefEl) {
  subtitlePrefEl.onchange = async (event) => {
    await chrome.storage.local.set({ subtitlePref: event.target.value }).catch(() => {});
  };
}
if (interceptMagnetEl) {
  interceptMagnetEl.onchange = async (event) => {
    await chrome.storage.local.set({ interceptMagnet: event.target.checked }).catch(() => {});
  };
}
if (mediaQualityEl) {
  mediaQualityEl.onchange = async (event) => {
    await chrome.storage.local.set({ mediaQuality: event.target.value }).catch(() => {});
  };
}
if (minSizeEl) {
  minSizeEl.onchange = async (event) => {
    if (event.target.value === "custom") {
      minSizeCustomEl?.classList.remove("hidden");
      minSizeCustomEl?.focus();
      return;
    }
    minSizeCustomEl?.classList.add("hidden");
    await chrome.storage.local.set({ minSizeMb: Number(event.target.value) }).catch(() => {});
    await renderDiag().catch(() => {});
  };
}
if (minSizeCustomEl) {
  minSizeCustomEl.onchange = async (event) => {
    const value = Math.max(1, Math.floor(Number(event.target.value) || 0));
    event.target.value = String(value);
    await chrome.storage.local.set({ minSizeMb: value }).catch(() => {});
    await renderDiag().catch(() => {});
  };
}

const editRulesEl = $("editRules");
if (editRulesEl) {
  editRulesEl.onclick = async () => {
    try {
      await chrome.runtime.openOptionsPage();
    } catch {
      message("无法打开规则页，请从浏览器扩展管理页打开扩展选项", true);
    }
  };
}

// ---- 当前站点快捷决策（P2-10） ----
const siteMatches = (hostname, key) => hostname === key || hostname.endsWith(`.${key}`);
const currentHost = (() => {
  if (!isHttpTab) return "";
  try { return new URL(currentTabUrl).hostname.toLowerCase(); } catch { return ""; }
})();

function resolveSiteChoice(siteChoices, hostname) {
  for (const [key, value] of Object.entries(siteChoices || {})) {
    if ((value === "take" || value === "bypass") && siteMatches(hostname, key)) return value;
  }
  return null;
}

async function renderSite() {
  const box = $("siteBox");
  if (!box || !currentHost) return;
  box.classList.remove("hidden");
  const hostLabel = $("siteHostLabel");
  if (hostLabel) hostLabel.textContent = currentHost;
  const { siteChoices = {}, fabHiddenHosts = [] } = await chrome.storage.local
    .get(["siteChoices", "fabHiddenHosts"]).catch(() => ({}));
  const choice = resolveSiteChoice(siteChoices, currentHost);
  const badge = $("siteChoiceBadge");
  if (badge) {
    badge.classList.toggle("hidden", !choice);
    badge.textContent = choice === "take" ? "总是接管" : "总是放行";
    badge.classList.toggle("take", choice === "take");
    badge.classList.toggle("bypass", choice === "bypass");
  }
  const clearEl = $("siteClearChoice");
  if (clearEl) clearEl.classList.toggle("hidden", !choice);
  const restoreEl = $("restoreFab");
  if (restoreEl) {
    restoreEl.classList.toggle("hidden", !fabHiddenHosts.some((h) => siteMatches(currentHost, h)));
  }
}

async function writeSiteChoice(value) {
  try {
    const { siteChoices = {} } = await chrome.storage.local.get("siteChoices");
    if (value) siteChoices[currentHost] = value;
    else for (const key of Object.keys(siteChoices)) {
      if (siteMatches(currentHost, key)) delete siteChoices[key];
    }
    await chrome.storage.local.set({ siteChoices });
  } catch {}
  await renderSite().catch(() => {});
}

const siteAlwaysTakeEl = $("siteAlwaysTake");
if (siteAlwaysTakeEl) siteAlwaysTakeEl.onclick = () => { void writeSiteChoice("take"); message("已记住：此站点总是接管"); };
const siteAlwaysBypassEl = $("siteAlwaysBypass");
if (siteAlwaysBypassEl) siteAlwaysBypassEl.onclick = () => { void writeSiteChoice("bypass"); message("已记住：此站点由浏览器下载"); };
const grabPageResourcesEl = $("grabPageResources");
if (grabPageResourcesEl) grabPageResourcesEl.onclick = async () => {
  try {
    await call({ type: "grab-page-resources", tabId });
    window.close();
  } catch (e) {
    message(`抓取失败：${e?.message || e}`, true);
  }
};
const siteClearChoiceEl = $("siteClearChoice");
if (siteClearChoiceEl) siteClearChoiceEl.onclick = () => { void writeSiteChoice(null); message("已清除站点记忆"); };
const restoreFabEl = $("restoreFab");
if (restoreFabEl) restoreFabEl.onclick = async () => {
  try {
    const { fabHiddenHosts = [] } = await chrome.storage.local.get("fabHiddenHosts");
    await chrome.storage.local.set({
      fabHiddenHosts: fabHiddenHosts.filter((h) => !siteMatches(currentHost, h)),
    });
    message("已恢复此站点的悬浮下载按钮");
  } catch {}
  await renderSite().catch(() => {});
};
await renderSite().catch(() => {});

// ---- 流嗅探（按站点开关，仅内存，AGENTS.md §5）----
// 列表按 URL 签名差量渲染：2 秒刷新与用户点击不竞争
// （全量重建会替换掉正要点击的按钮，与任务列表 P1-9 同理）。
let lastSniffSignature = "";
let latestDirectSniffItems = [];
const sendAllSniffEl = $("sendAllSniff");
if (sendAllSniffEl) {
  sendAllSniffEl.onclick = () => void sendDirectMediaBatch(sendAllSniffEl, latestDirectSniffItems);
}

async function renderSniffer() {
  const toggleEl = $("sniffToggle");
  const boxEl = $("sniffBox");
  const listEl = $("sniffList");
  if (!toggleEl || !currentHost || !tabId) return;
  toggleEl.classList.remove("hidden");
  const response = await call({ type: "sniffed-media", tabId, host: currentHost }).catch(() => null);
  const enabled = Boolean(response?.enabled);
  const items = Array.isArray(response?.items) ? response.items : [];
  toggleEl.textContent = enabled ? "流嗅探：开" : "流嗅探：关";
  toggleEl.classList.toggle("active", enabled);
  if (!boxEl || !listEl) return;
  const signature = JSON.stringify([enabled, items.map((item) => item.url)]);
  if (!enabled || !items.length) {
    boxEl.classList.add("hidden");
    lastSniffSignature = "";
    latestDirectSniffItems = [];
    if (sendAllSniffEl) sendAllSniffEl.classList.add("hidden");
    return;
  }
  boxEl.classList.remove("hidden");
  const countEl = $("sniffCount");
  if (countEl) countEl.textContent = String(items.length);
  const visibleSniffItems = items.slice(0, 8);
  latestDirectSniffItems = visibleSniffItems.filter(isDirectMediaItem);
  if (sendAllSniffEl) {
    sendAllSniffEl.classList.toggle("hidden", latestDirectSniffItems.length < 2);
    sendAllSniffEl.title = `一键发送 ${latestDirectSniffItems.length} 条直链媒体到桌面端`;
  }
  if (signature === lastSniffSignature) return; // 内容未变，保留现有 DOM
  lastSniffSignature = signature;
  listEl.innerHTML = "";
  for (const item of visibleSniffItems) {
    const row = document.createElement("div");
    row.className = "media-item";
    const kindIcon = item.kind === "stream" ? "📶" : item.kind === "video" ? "🎬" : item.kind === "audio" ? "🎵" : "⬇";
    const name = (item.name || item.url || "媒体资源").slice(0, 80);
    // stream 类（m3u8/mpd/ts 分片）不能直连下载（只会得到播放列表文本或片段），
    // 改走桌面端媒体解析（yt-dlp 原生支持 HLS/DASH）。
    const isStream = item.kind === "stream";
    row.innerHTML = `<i>${kindIcon}</i><div><b></b><small></small></div>`
      + `<div class="media-actions">`
      + `<button class="media-copy" type="button" title="复制链接" aria-label="复制链接">⎘</button>`
      + `<button class="media-send" type="button" title='${isStream ? "通过桌面端媒体解析下载（HLS 流需要 yt-dlp）" : "发送"}' aria-label='${isStream ? "解析下载" : "发送"}'>${isStream ? "⚡" : "＋"}</button>`
      + `</div>`;
    row.querySelector("b").textContent = name;
    row.querySelector("b").title = item.url || "";
    row.querySelector("small").textContent = isStream ? "流媒体（解析下载）" : item.kind || "";
    const copyBtn = row.querySelector(".media-copy");
    copyBtn.onclick = () => void copyUrlWithFeedback(item.url, copyBtn, "已复制媒体链接");
    row.querySelector(".media-send").onclick = () => {
      if (!isStream) return send(item.url, name, { headers: { Referer: currentTabUrl } });
      message("正在解析流媒体…（可能需要安装 yt-dlp）");
      void call({ type: "download-page-media", url: item.url, title: name }).then((response) => {
        message(response?.ok ? "已发送到桌面端解析下载" : `解析失败：${response?.error || "请检查桌面端连接"}`, !response?.ok);
      });
    };
    listEl.append(row);
  }
}
const sniffToggleEl = $("sniffToggle");
if (sniffToggleEl) {
  sniffToggleEl.onclick = async () => {
    const response = await call({ type: "sniffed-media", tabId, host: currentHost }).catch(() => null);
    await call({ type: "sniff-toggle", host: currentHost, enabled: !response?.enabled }).catch(() => {});
    message(response?.enabled ? "已关闭此站点的流嗅探" : "已开启此站点的流嗅探（仅记录媒体直链，不上传）");
    await renderSniffer().catch(() => {});
  };
}
await renderSniffer().catch(() => {});

// ---- 临时绕过 ----
async function updateBypassButton() {
  const bypassEl = $("bypass");
  const topBypassEl = $("topBypass");
  const { bypassUntil } = await chrome.storage.local.get("bypassUntil").catch(() => ({}));
  const remainingMs = Number(bypassUntil || 0) - Date.now();
  if (remainingMs > 0) {
    const remainingMins = Math.ceil(remainingMs / 60_000);
    if (bypassEl) {
      bypassEl.textContent = `恢复接管（接管已暂停，剩余 ${remainingMins} 分钟）`;
      bypassEl.classList.add("active");
    }
    if (topBypassEl) {
      topBypassEl.textContent = `▶ 恢复接管 (${remainingMins}m)`;
      topBypassEl.classList.add("active");
      topBypassEl.title = `接管已暂停，剩余 ${remainingMins} 分钟。点击恢复接管`;
    }
  } else {
    if (bypassEl) {
      bypassEl.textContent = "暂停接管 10 分钟";
      bypassEl.classList.remove("active");
    }
    if (topBypassEl) {
      topBypassEl.textContent = "⏸ 暂停接管 10m";
      topBypassEl.classList.remove("active");
      topBypassEl.title = "点击临时暂停接管 10 分钟";
    }
  }
}
await updateBypassButton().catch(() => {});

const toggleBypass = async () => {
  const { bypassUntil } = await chrome.storage.local.get("bypassUntil").catch(() => ({}));
  const isActive = Number(bypassUntil || 0) > Date.now();
  if (isActive) {
    await call({ type: "bypass", cancel: true });
    message("已取消绕过，恢复下载接管");
  } else {
    await call({ type: "bypass", minutes: 10 });
    message("接管已暂停 10 分钟");
  }
  await updateBypassButton().catch(() => {});
};

const bypassEl = $("bypass");
if (bypassEl) bypassEl.onclick = toggleBypass;
const topBypassEl = $("topBypass");
if (topBypassEl) topBypassEl.onclick = toggleBypass;

// ---- 放行历史（P2-14：环形缓冲 + 一键改用猫步下载） ----
function formatClock(timestamp) {
  const date = new Date(Number(timestamp || 0));
  if (isNaN(date.getTime())) return "";
  return `${String(date.getHours()).padStart(2, "0")}:${String(date.getMinutes()).padStart(2, "0")}`;
}

let latestResendableIgnored = [];
const resendAllIgnoredEl = $("resendAllIgnored");

async function resendAllIgnoredBatch(buttonEl, entries) {
  if (!entries.length || buttonEl?.disabled) return;
  if (buttonEl) buttonEl.disabled = true;
  try {
    message(`正在补发 ${entries.length} 条下载…`);
    const { sent, failed } = await resendIgnoredEntries(entries, call, tab?.id);
    if (failed === 0) {
      message(`已补发 ${sent} 条下载到猫步下载器`);
    } else if (sent > 0) {
      message(`已补发 ${sent} 条下载到猫步下载器（${failed} 条失败）`, false);
    } else {
      message(`补发失败（${failed} 条未送达，请检查桌面端连接）`, true);
    }
  } finally {
    if (buttonEl) buttonEl.disabled = false;
  }
}

if (resendAllIgnoredEl) {
  resendAllIgnoredEl.onclick = () => void resendAllIgnoredBatch(resendAllIgnoredEl, latestResendableIgnored);
}

async function renderDiag() {
  const diagBox = $("diagBox");
  const listEl = $("ignoredList");
  if (!diagBox || !listEl) return;
  const data = await chrome.storage.local.get(["ignoredList", "lastIgnored", "minSizeMb"]).catch(() => ({}));
  const entries = Array.isArray(data.ignoredList) && data.ignoredList.length
    ? data.ignoredList
    : (data.lastIgnored ? [data.lastIgnored] : []);
  if (!entries.length) {
    diagBox.classList.add("hidden");
    latestResendableIgnored = [];
    if (resendAllIgnoredEl) resendAllIgnoredEl.classList.add("hidden");
    return;
  }
  diagBox.classList.remove("hidden");
  // 按原因分组统计（最多展示 3 种，帮助用户一眼看出"为什么没被接管"）。
  const summaryEl = $("diagSummary");
  if (summaryEl) {
    const counts = new Map();
    for (const entry of entries) {
      const label = shortReasonLabel(entry.reason);
      counts.set(label, (counts.get(label) || 0) + 1);
    }
    const parts = [...counts.entries()].sort((a, b) => b[1] - a[1]).slice(0, 3)
      .map(([label, count]) => `${label} ×${count}`);
    const rest = counts.size - parts.length;
    summaryEl.textContent = `原因分布：${parts.join(" · ")}${rest > 0 ? ` · 另 ${rest} 种` : ""}`;
  }
  const visibleIgnored = entries.slice(-10).reverse();
  latestResendableIgnored = collectResendableIgnoredEntries(entries, 10);
  if (resendAllIgnoredEl) {
    resendAllIgnoredEl.classList.toggle("hidden", latestResendableIgnored.length < 2);
    resendAllIgnoredEl.title = `将列表中的 ${latestResendableIgnored.length} 条有效下载全部补发到猫步下载器`;
  }
  listEl.innerHTML = "";
  for (const entry of visibleIgnored) {
    const row = document.createElement("div");
    row.className = "ignored-item";
    const info = document.createElement("div");
    info.className = "ignored-info";
    const name = document.createElement("b");
    name.textContent = entry.filename || "未知文件";
    name.title = entry.url || "";
    const meta = document.createElement("small");
    const sizeText = formatSize(entry.size) || "未知大小";
    meta.textContent = `${describeIgnoredReason(entry.reason, data.minSizeMb)} · ${sizeText}${formatClock(entry.timestamp) ? ` · ${formatClock(entry.timestamp)}` : ""}`;
    info.append(name, meta);
    row.append(info);
    if (isResendableIgnoredEntry(entry)) {
      const resend = document.createElement("button");
      resend.textContent = "猫步下载";
      resend.title = "把这条下载改用猫步下载器重新下载";
      resend.onclick = () => send(
        entry.url,
        entry.filename,
        entry.referrer ? { headers: { Referer: entry.referrer } } : undefined,
      );
      row.append(resend);
    }
    listEl.append(row);
  }
}
await renderDiag().catch(() => {});

const clearDiagEl = $("clearDiag");
if (clearDiagEl) {
  let clearConfirmTimer = 0;
  let clearArmed = false;
  clearDiagEl.onclick = async () => {
    if (!clearArmed) {
      clearArmed = true;
      const orig = clearDiagEl.textContent;
      clearDiagEl.textContent = "确定清除？";
      clearTimeout(clearConfirmTimer);
      clearConfirmTimer = setTimeout(() => {
        clearArmed = false;
        clearDiagEl.textContent = orig;
      }, 3000);
      return;
    }
    clearArmed = false;
    clearTimeout(clearConfirmTimer);
    clearDiagEl.textContent = "清除";
    await chrome.storage.local.remove(["lastIgnored", "ignoredList"]).catch(() => {});
    await renderDiag().catch(() => {});
    message("已清除放行历史");
  };
}

// ---- 最近桌面端任务（SubTask 13.3 + P1-9 差量渲染 + P3-22 大小/ETA/重试） ----
const STATUS_ICON = {
  queued: "⏳", downloading: "↓", paused: "⏸", completed: "✓", failed: "✕", cancelled: "–",
  scheduled: "🕖", verifying: "✓", interrupted: "!", "waiting-network": "!", "remote-changed": "↻", "paused-by-low-disk": "⏸",
};
const STATUS_LABEL = {
  queued: "等待中", downloading: "下载中", paused: "已暂停", completed: "已完成",
  failed: "失败", cancelled: "已取消", scheduled: "已计划", verifying: "校验中",
  interrupted: "已中断", "waiting-network": "等待网络", "remote-changed": "远端变化",
  "paused-by-low-disk": "磁盘不足",
};
const PAUSABLE = new Set(["downloading", "queued", "scheduled", "verifying"]);
const RESUMABLE = new Set(["paused", "failed", "cancelled", "interrupted", "waiting-network", "remote-changed", "paused-by-low-disk"]);

function formatSpeed(bytesPerSec) {
  if (!bytesPerSec || bytesPerSec <= 0) return "—";
  if (bytesPerSec < 1024) return `${bytesPerSec} B/s`;
  if (bytesPerSec < 1024 * 1024) return `${(bytesPerSec / 1024).toFixed(1)} KB/s`;
  if (bytesPerSec < 1024 * 1024 * 1024) return `${(bytesPerSec / 1024 / 1024).toFixed(2)} MB/s`;
  return `${(bytesPerSec / 1024 / 1024 / 1024).toFixed(2)} GB/s`;
}

function formatSize(totalBytes) {
  const bytes = Number(totalBytes || 0);
  if (!bytes || bytes < 0) return "";
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
  if (bytes < 1024 * 1024 * 1024) return `${(bytes / 1024 / 1024).toFixed(1)} MB`;
  return `${(bytes / 1024 / 1024 / 1024).toFixed(2)} GB`;
}

function formatEta(task) {
  if (task.status !== "downloading" || !task.total_bytes || !task.speed) return "";
  const remainingSec = Math.round((task.total_bytes * (1 - (task.progress || 0))) / task.speed);
  if (remainingSec < 1) return "";
  if (remainingSec >= 3600) return `剩余 ${Math.floor(remainingSec / 3600)} 时 ${Math.floor((remainingSec % 3600) / 60)} 分`;
  return `剩余 ${Math.floor(remainingSec / 60)}:${String(remainingSec % 60).padStart(2, "0")}`;
}

function buildTaskRow(task) {
  const row = document.createElement("div");
  row.className = "task-item";
  row.dataset.taskId = task.id;
  const label = STATUS_LABEL[task.status] || task.status;
  const canPause = PAUSABLE.has(task.status);
  const isFailed = task.status === "failed";
  const canResume = RESUMABLE.has(task.status);
  const canOpen = task.status === "completed";
  const actionBtn = canPause
    ? `<button class="pause" title="暂停" data-action="pause">⏸</button>`
    : canResume
    ? `<button class="resume" title="${isFailed ? "重试" : "继续"}" data-action="resume">${isFailed ? "⟳" : "▶"}</button>`
    : `<button class="pause" title="不可暂停" disabled>⏸</button>`;
  const openBtn = canOpen
    ? `<button class="open" title="打开文件" data-action="open_file">📂</button>`
    : `<button class="open" title="未完成" disabled>📂</button>`;
  row.innerHTML = `<i class="${task.status}" title="${label}">${STATUS_ICON[task.status] || "•"}</i>`
    + `<div class="task-info">`
    + `<b class="task-name" title=""></b>`
    + `<div class="task-bar ${task.status}"><span style="width:0%"></span></div>`
    + `<div class="task-meta"><span class="task-label">${label}</span><span>·</span><span class="task-speed"></span><span class="task-size-wrap">· <span class="task-size"></span></span><span class="task-eta-wrap">· <span class="task-eta"></span></span><span>·</span><span class="task-pct"></span></div>`
    + `<div class="task-error"></div>`
    + `</div>`
    + `<div class="task-actions">${actionBtn}${openBtn}</div>`;
  row.querySelectorAll("button[data-action]").forEach((btn) => {
    btn.onclick = async (event) => {
      const action = event.currentTarget.dataset.action;
      btn.disabled = true;
      const result = await call({ type: "task-action", id: task.id, action });
      if (!result?.ok || !result.result?.success) {
        message(`操作失败：${result?.error || result?.result?.error || "未知错误"}`, true);
      } else {
        message(action === "open_file" ? "已请求打开文件" : action === "pause" ? "已暂停" : "已继续");
      }
      await renderTasks().catch(() => {});
      btn.disabled = false;
    };
  });
  updateTaskRow(row, task);
  return row;
}

function updateTaskRow(row, task) {
  const name = task.file_name || task.url || "未知文件";
  const nameEl = row.querySelector(".task-name");
  if (nameEl.textContent !== name) {
    nameEl.textContent = name;
    nameEl.title = name;
  }
  const progress = Math.round((task.progress || 0) * 100);
  row.querySelector(".task-bar > span").style.width = `${progress}%`;
  row.querySelector(".task-speed").textContent = formatSpeed(task.speed);
  row.querySelector(".task-pct").textContent = `${progress}%`;
  const sizeEl = row.querySelector(".task-size");
  const sizeWrap = row.querySelector(".task-size-wrap");
  const sizeText = formatSize(task.total_bytes);
  if (sizeEl) sizeEl.textContent = sizeText;
  if (sizeWrap) sizeWrap.style.display = sizeText ? "" : "none";
  const etaEl = row.querySelector(".task-eta");
  const etaWrap = row.querySelector(".task-eta-wrap");
  const etaText = formatEta(task);
  if (etaEl) etaEl.textContent = etaText;
  if (etaWrap) etaWrap.style.display = etaText ? "" : "none";
  const errEl = row.querySelector(".task-error");
  if (errEl) {
    errEl.textContent = task.error || "";
    errEl.style.display = task.error ? "" : "none";
  }
}

// 差量渲染（P1-9）：同一任务状态不变时只更新进度/速度/ETA 文本节点，
// 不重建 DOM——此前每秒全量重建会替换掉用户正要点击的按钮。
const taskRows = new Map();
let taskRequest = 0;

async function renderTasks() {
  const tasksEl = $("tasks");
  const countEl2 = $("taskCount");
  if (!tasksEl) return;
  const request = ++taskRequest;
  const response = await call({ type: "recent-tasks" });
  if (request !== taskRequest) return;
  if (!response?.ok) {
    // 桌面端错误文本可能含 URL/尖括号，用 textContent 渲染避免注入。
    const errReason = response?.error || "桌面端离线或未配对";
    tasksEl.innerHTML = "";
    const emptyRow = document.createElement("div");
    emptyRow.className = "empty";
    emptyRow.textContent = errReason;
    tasksEl.appendChild(emptyRow);
    if (countEl2) countEl2.textContent = "0";
    taskRows.clear();
    updateTaskSummary([]);
    return;
  }
  const tasks = response.result?.tasks || [];
  if (countEl2) countEl2.textContent = String(tasks.length);
  updateTaskSummary(tasks);
  if (!tasks.length) {
    tasksEl.innerHTML = '<div class="empty">暂无桌面端任务</div>';
    taskRows.clear();
    return;
  }
  const emptyEl = tasksEl.querySelector(".empty");
  if (emptyEl) emptyEl.remove();
  const activeIds = new Set(tasks.map((task) => task.id));
  for (const [id, entry] of taskRows) {
    if (!activeIds.has(id)) {
      entry.row.remove();
      taskRows.delete(id);
    }
  }
  for (const task of tasks) {
    const existing = taskRows.get(task.id);
    if (existing && existing.status === task.status) {
      updateTaskRow(existing.row, task);
    } else {
      // 状态变化时重建行，必须同步移除旧行——否则同任务出现重复行
      //（如 downloading → paused → completed 的长任务生命周期）。
      if (existing) existing.row.remove();
      const row = buildTaskRow(task);
      taskRows.set(task.id, { row, status: task.status });
    }
  }
  // 按最新顺序重排（appendChild 会移动既有节点，不触发重建）。
  for (const [index, task] of tasks.entries()) {
    const row = taskRows.get(task.id).row;
    const atIndex = tasksEl.children[index];
    if (row !== atIndex) tasksEl.insertBefore(row, atIndex || null);
  }
}

// ---- 活动任务聚合条与批量操作（暂停 / 继续 / 重试失败）----
const ACTIVE_STATUSES = new Set(["downloading", "queued", "verifying", "scheduled"]);

function updateTaskSummary(tasks) {
  const rowEl = $("taskSummaryRow");
  const summaryEl = $("taskSummary");
  const pauseAllEl = $("pauseAllTasks");
  const resumeAllEl = $("resumeAllTasks");
  const retryEl = $("retryFailed");
  if (!rowEl || !summaryEl) return;
  const active = tasks.filter((task) => ACTIVE_STATUSES.has(task.status));
  const pausable = tasks.filter((task) => PAUSABLE.has(task.status));
  const resumable = tasks.filter((task) => RESUMABLE.has(task.status));
  const failed = tasks.filter((task) => task.status === "failed");
  const totalSpeed = tasks.reduce((sum, task) => sum + (task.status === "downloading" ? Number(task.speed || 0) : 0), 0);
  const summaryText = active.length
    ? `${active.length} 个进行中${totalSpeed > 0 ? ` · 合计 ${formatSpeed(totalSpeed)}` : ""}`
    : resumable.length
    ? `${resumable.length} 个可继续`
    : "";
  summaryEl.textContent = summaryText;
  if (pauseAllEl) {
    pauseAllEl.classList.toggle("hidden", pausable.length === 0);
    pauseAllEl.title = `暂停所有进行中任务（${pausable.length} 个）`;
  }
  if (resumeAllEl) {
    resumeAllEl.classList.toggle("hidden", resumable.length === 0);
    resumeAllEl.title = `继续所有可继续任务（${resumable.length} 个）`;
  }
  if (retryEl) {
    retryEl.classList.toggle("hidden", failed.length === 0);
    retryEl.textContent = `重试失败（${failed.length}）`;
  }
  rowEl.classList.toggle(
    "hidden",
    !summaryText && pausable.length === 0 && resumable.length === 0 && failed.length === 0,
  );
}

async function runBatchTaskAction(buttonEl, filterFn, action, { done, empty }) {
  if (!buttonEl || buttonEl.disabled) return;
  buttonEl.disabled = true;
  try {
    const response = await call({ type: "recent-tasks" }).catch(() => null);
    const targets = (response?.result?.tasks || []).filter(filterFn);
    let succeeded = 0;
    for (const task of targets) {
      const result = await call({ type: "task-action", id: task.id, action });
      if (result?.ok && result.result?.success) succeeded += 1;
    }
    message(
      succeeded
        ? done(succeeded)
        : `${empty}${targets.length ? "（桌面端拒绝了操作）" : ""}`,
      succeeded === 0 && targets.length > 0,
    );
    await renderTasks().catch(() => {});
  } finally {
    buttonEl.disabled = false;
  }
}

const pauseAllTasksEl = $("pauseAllTasks");
if (pauseAllTasksEl) {
  pauseAllTasksEl.onclick = () => void runBatchTaskAction(
    pauseAllTasksEl,
    (task) => PAUSABLE.has(task.status),
    "pause",
    {
      done: (count) => `已暂停 ${count} 个任务`,
      empty: "没有任务被暂停",
    },
  );
}

const resumeAllTasksEl = $("resumeAllTasks");
if (resumeAllTasksEl) {
  resumeAllTasksEl.onclick = () => void runBatchTaskAction(
    resumeAllTasksEl,
    (task) => RESUMABLE.has(task.status),
    "resume",
    {
      done: (count) => `已继续 ${count} 个任务`,
      empty: "没有任务被继续",
    },
  );
}

const retryFailedEl = $("retryFailed");
if (retryFailedEl) {
  retryFailedEl.onclick = () => void runBatchTaskAction(
    retryFailedEl,
    (task) => task.status === "failed",
    "resume",
    {
      done: (count) => `已重新开始 ${count} 个失败任务`,
      empty: "没有任务被重试",
    },
  );
}

// 智能轮询：有活动任务时 1 秒刷新进度；空闲时降到 3 秒，减少无意义的桥接请求。
// （AGENTS §8：仅弹窗打开期间轮询，桌面端仍为事件驱动增量更新，非全量高频轮询。）
async function pollTasks() {
  await renderTasks().catch(() => {});
  const active = [...taskRows.values()].some((entry) => ACTIVE_STATUSES.has(entry.status));
  setTimeout(pollTasks, active ? 1000 : 3000);
}
void pollTasks();

// 弹窗打开期间低频刷新嗅探列表（页面播放器可能持续产生新的媒体请求）。
setInterval(() => {
  if (document.visibilityState === "visible") void renderSniffer().catch(() => {});
}, 2000);
}

// 仅在真实扩展弹窗 DOM 环境初始化；Node 测试环境只导入纯函数。
if (typeof document !== "undefined" && typeof chrome !== "undefined" && document.getElementById("url")) {
  void initPopup();
}
