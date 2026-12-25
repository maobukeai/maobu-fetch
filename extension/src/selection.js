// 猫步资源与批量链接提取器（由 background 以独立弹窗打开）。
// 支持：
//   1. 划词选中文本链接预览与发送
//   2. 网页全量资源提取（音视频、压缩包、镜像、图片、文档、磁力）
//   3. 按分类芯片（全部/视频/音频/压缩包/软件/图片/文档/磁力）一键过滤
//   4. 实时关键词 / 正则表达式筛选
//   5. 全选 / 反选 / 快捷勾选与批量发送到猫步桌面端
import { isDownloadableMagnet, isTelegramUrl } from "./links.js";

const CATEGORY_MAP = {
  video: { label: "视频", icon: "🎬", exts: ["mp4", "mkv", "avi", "webm", "mov", "flv", "ts", "m4v", "wmv", "m3u8", "mpd"] },
  audio: { label: "音频", icon: "🎵", exts: ["mp3", "flac", "aac", "ogg", "opus", "wav", "m4a", "wma"] },
  archive: { label: "压缩包", icon: "🗜️", exts: ["zip", "rar", "7z", "tar", "gz", "bz2", "xz", "iso", "tgz"] },
  installer: { label: "安装包", icon: "⚙️", exts: ["exe", "msi", "apk", "dmg", "deb", "rpm", "pkg"] },
  image: { label: "图片", icon: "🖼️", exts: ["jpg", "jpeg", "png", "gif", "webp", "svg", "bmp", "ico"] },
  doc: { label: "文档", icon: "📘", exts: ["doc", "docx", "pdf", "txt", "ppt", "pptx", "xls", "xlsx", "epub", "mobi", "md"] },
};

export function categorizeLink(link) {
  if (isDownloadableMagnet(link)) return { category: "magnet", icon: "🧲", label: "磁力" };
  if (isTelegramUrl(link)) return { category: "telegram", icon: "✈️", label: "Telegram" };
  let ext = "";
  try {
    const parsed = new URL(link);
    if (parsed.hostname.includes("chatgpt.com") && parsed.pathname.includes("/estuary/content")) {
      return { category: "image", icon: "🖼️", label: "图片" };
    }
    const pathname = parsed.pathname || "";
    const match = pathname.match(/\.([a-z0-9]{1,6})$/i);
    if (match) ext = match[1].toLowerCase();
  } catch {
    const match = String(link).match(/\.([a-z0-9]{1,6})($|\?)/i);
    if (match) ext = match[1].toLowerCase();
  }
  for (const [key, conf] of Object.entries(CATEGORY_MAP)) {
    if (conf.exts.includes(ext)) {
      return { category: key, icon: conf.icon, label: conf.label };
    }
  }
  return { category: "other", icon: "🔗", label: "链接" };
}

/// 解析 hash 载荷：兼容旧版 `string[] | object[]` 及新版 `{ items, tabId?, pageUrl? }`。
/// 返回去重后的 http(s)/magnet/tg 链接数组；载荷无效时返回空数组。
export function parseSelectionPayload(hash) {
  const raw = String(hash || "").replace(/^#/, "");
  if (!raw) return { links: [], tabId: undefined, pageUrl: "" };
  let parsed;
  try { parsed = JSON.parse(decodeURIComponent(raw)); } catch { return { links: [], tabId: undefined, pageUrl: "" }; }
  const sourceItems = Array.isArray(parsed)
    ? parsed
    : (parsed && typeof parsed === "object" && Array.isArray(parsed.items) ? parsed.items : null);
  if (!sourceItems) return { links: [], tabId: undefined, pageUrl: "" };
  const seen = new Set();
  const links = [];
  for (const item of sourceItems) {
    const link = typeof item === "string" ? item.trim() : String(item?.url || "").trim();
    if (!link || seen.has(link)) continue;
    if (!isDownloadableMagnet(link) && !isTelegramUrl(link) && !/^https?:\/\//i.test(link)) continue;
    seen.add(link);
    links.push(link);
  }
  const tabId = !Array.isArray(parsed) && Number.isInteger(parsed?.tabId) && parsed.tabId >= 0
    ? parsed.tabId
    : undefined;
  const pageUrl = !Array.isArray(parsed) && typeof parsed?.pageUrl === "string"
    ? parsed.pageUrl
    : "";
  return { links, tabId, pageUrl };
}

export function parseSelectionHash(hash) {
  return parseSelectionPayload(hash).links;
}

function labelFor(link) {
  const cat = categorizeLink(link);
  if (isDownloadableMagnet(link)) return { icon: "🧲", text: "磁力链接", category: "magnet" };
  if (isTelegramUrl(link)) {
    const match = String(link).match(/^tg:\/\/(resolve|privatepost)\?([^#]+)/i);
    const params = new URLSearchParams(match?.[2] || "");
    const getParam = (name) => {
      for (const [k, v] of params.entries()) if (k.toLowerCase() === name) return v.trim();
      return "";
    };
    const kind = (match?.[1] || "").toLowerCase();
    const post = getParam("post");
    const target = kind === "resolve"
      ? `Telegram: ${getParam("domain")}${post ? ` #${post}` : ""}`
      : `Telegram 私有频道 ${getParam("channel")}${post ? ` #${post}` : ""}`;
    return { icon: "✈️", text: target, category: "telegram" };
  }
  let name = "";
  try {
    const url = new URL(link);
    if (url.hostname.includes("chatgpt.com") && url.pathname.includes("/estuary/content")) {
      const id = url.searchParams.get("id");
      name = id ? (/\.(png|jpe?g|webp|gif)$/i.test(id) ? id : `${id}.png`) : "ChatGPT_image.png";
    } else {
      try {
        name = decodeURIComponent(url.pathname.split("/").pop() || "") || url.hostname;
      } catch { name = url.pathname.split("/").pop() || url.hostname; }
    }
  } catch { name = link; }
  return { icon: cat.icon, text: name || link, category: cat.category };
}

/// 提取 http(s) 链接的小写主机名；magnet / tg:// 或非法 URL 返回空字符串。
export function extractHostKey(link) {
  const value = String(link || "").trim();
  if (!/^https?:\/\//i.test(value)) return "";
  try {
    return new URL(value).hostname.toLowerCase();
  } catch {
    return "";
  }
}

/// 统计资源覆盖的域名分布（按条数降序、域名升序排列）。
export function summarizeHosts(links) {
  const counts = new Map();
  for (const link of links || []) {
    const host = extractHostKey(link);
    if (!host) continue;
    counts.set(host, (counts.get(host) || 0) + 1);
  }
  return [...counts.entries()]
    .sort((a, b) => (b[1] - a[1]) || a[0].localeCompare(b[0]))
    .map(([host, count]) => ({ host, count }));
}

/// 按分类、来源域名及关键词/正则表达式筛选资源列表。
export function filterSelectionItems(items, { category = "all", host = "all", keyword = "" } = {}) {
  const trimmed = String(keyword || "").trim();
  let regex = null;
  if (trimmed) {
    try {
      regex = new RegExp(trimmed, "i");
    } catch {
      regex = null;
    }
  }
  const lower = trimmed.toLowerCase();
  return (items || []).filter((item) => {
    if (category !== "all" && item.category !== category) return false;
    if (host !== "all" && (item.host ?? extractHostKey(item.link)) !== host) return false;
    if (!trimmed) return true;
    const text = String(item.text || "");
    const link = String(item.link || "");
    if (regex) return regex.test(text) || regex.test(link);
    return text.toLowerCase().includes(lower) || link.toLowerCase().includes(lower);
  });
}

/// 收集当前可见、已勾选且未禁用的链接列表（保序）。
export function collectCopyableLinks(items) {
  const urls = [];
  for (const item of items || []) {
    const visible = item.visible !== false;
    const checked = item.checkbox ? Boolean(item.checkbox.checked) : Boolean(item.checked);
    const disabled = item.checkbox ? Boolean(item.checkbox.disabled) : Boolean(item.disabled);
    if (visible && checked && !disabled && item.link) {
      urls.push(item.link);
    }
  }
  return urls;
}

/// 将已勾选且可见的链接格式化为换行分隔文本，用于一键复制。
export function formatSelectedLinksForCopy(items) {
  return collectCopyableLinks(items).join("\n");
}

function truncateMiddle(text, max) {
  if (text.length <= max) return text;
  const half = Math.floor((max - 1) / 2);
  return `${text.slice(0, half)}…${text.slice(text.length - half)}`;
}

async function copyTextToClipboard(text) {
  if (navigator.clipboard?.writeText) {
    await navigator.clipboard.writeText(text);
    return;
  }
  const area = document.createElement("textarea");
  area.value = text;
  area.setAttribute("readonly", "");
  area.style.position = "fixed";
  area.style.opacity = "0";
  document.body.appendChild(area);
  area.select();
  const ok = document.execCommand("copy");
  document.body.removeChild(area);
  if (!ok) throw new Error("copy failed");
}

const call = (payload) => new Promise((resolve) => {
  try {
    chrome.runtime.sendMessage(payload, resolve);
  } catch {
    resolve(null);
  }
});

function init() {
  const listEl = document.getElementById("selectionList");
  const statusEl = document.getElementById("status");
  const sendBtn = document.getElementById("send");
  const copyBtn = document.getElementById("copySelected");
  const selectAllEl = document.getElementById("selectAll");
  const invertBtn = document.getElementById("invertSelection");
  const countEl = document.getElementById("linkCount");
  const searchInput = document.getElementById("searchFilter");
  const chipsEl = document.getElementById("categoryChips");
  const hostChipsEl = document.getElementById("hostChips");
  const selectedSummaryEl = document.getElementById("selectedSummary");
  const filteredHint = document.getElementById("filteredHint");
  if (!listEl || !sendBtn) return;

  const { links, tabId: sourceTabId, pageUrl: sourcePageUrl } = parseSelectionPayload(location.hash);
  // Esc 关闭（发送中屏蔽误关）
  document.addEventListener("keydown", (event) => {
    if (event.key === "Escape") {
      if (sending) {
        event.preventDefault();
        statusEl.textContent = "正在发送中，请等待当前批次完成…";
        return;
      }
      window.close();
    }
  });
  if (!links.length) {
    statusEl.textContent = "没有可发送的资源或链接，本窗口可以关闭。";
    sendBtn.disabled = true;
    if (copyBtn) copyBtn.disabled = true;
    const cancelBtn = document.getElementById("cancel");
    if (cancelBtn) cancelBtn.onclick = () => window.close();
    return;
  }
  countEl.textContent = `${links.length} 条资源`;

  let activeCategory = "all";
  let activeHost = "all";
  let searchKeyword = "";
  let sending = false;
  let copyFeedbackTimer = 0;

  const rows = links.map((link) => {
    const { icon, text, category } = labelFor(link);
    const host = extractHostKey(link);
    const row = document.createElement("label");
    row.className = "link-item";

    const checkbox = document.createElement("input");
    checkbox.type = "checkbox";
    checkbox.checked = true;

    const badge = document.createElement("span");
    badge.className = "link-badge";
    badge.textContent = icon;

    const nameEl = document.createElement("b");
    nameEl.textContent = text;
    nameEl.title = link;

    const urlEl = document.createElement("small");
    urlEl.textContent = truncateMiddle(link, 60);
    urlEl.title = link;

    const info = document.createElement("div");
    info.className = "link-info";
    info.append(nameEl, urlEl);

    row.append(checkbox, badge, info);
    listEl.appendChild(row);

    return { checkbox, link, text, category, host, row, badge, visible: true };
  });

  // 渲染分类 Chips
  const categoryCounts = { all: rows.length };
  for (const item of rows) {
    categoryCounts[item.category] = (categoryCounts[item.category] || 0) + 1;
  }

  const chipDefs = [
    { key: "all", label: "全部", icon: "🌐" },
    { key: "video", label: "视频", icon: "🎬" },
    { key: "audio", label: "音频", icon: "🎵" },
    { key: "archive", label: "压缩包", icon: "🗜️" },
    { key: "installer", label: "安装包", icon: "⚙️" },
    { key: "image", label: "图片", icon: "🖼️" },
    { key: "doc", label: "文档", icon: "📘" },
    { key: "magnet", label: "磁力", icon: "🧲" },
    { key: "telegram", label: "Telegram", icon: "✈️" },
  ];

  if (chipsEl) {
    for (const def of chipDefs) {
      const count = categoryCounts[def.key] || 0;
      if (def.key !== "all" && count === 0) continue;
      const chip = document.createElement("button");
      chip.type = "button";
      chip.className = `chip ${def.key === activeCategory ? "active" : ""}`;
      chip.innerHTML = `${def.icon} ${def.label} <span class="chip-count">${count}</span>`;
      chip.onclick = () => {
        activeCategory = def.key;
        chipsEl.querySelectorAll(".chip").forEach((el) => el.classList.remove("active"));
        chip.classList.add("active");
        applyFilters();
      };
      chipsEl.appendChild(chip);
    }
  }

  // 当资源跨 ≥2 个站点时渲染来源域名快捷筛选 Chips
  const hostSummary = summarizeHosts(links);
  if (hostChipsEl && hostSummary.length >= 2) {
    hostChipsEl.classList.remove("hidden");
    const hostOptions = [
      { host: "all", label: "全部来源", count: rows.length },
      ...hostSummary.slice(0, 12).map(({ host, count }) => ({ host, label: host, count })),
    ];
    for (const opt of hostOptions) {
      const chip = document.createElement("button");
      chip.type = "button";
      chip.className = `host-chip ${opt.host === activeHost ? "active" : ""}`;
      chip.title = opt.host === "all" ? "显示全部来源站点" : `仅显示来自 ${opt.host} 的资源`;
      const labelSpan = document.createElement("span");
      labelSpan.textContent = opt.label;
      const countSpan = document.createElement("span");
      countSpan.className = "chip-count";
      countSpan.textContent = String(opt.count);
      chip.append(labelSpan, countSpan);
      chip.onclick = () => {
        activeHost = opt.host;
        hostChipsEl.querySelectorAll(".host-chip").forEach((el) => el.classList.remove("active"));
        chip.classList.add("active");
        applyFilters();
      };
      hostChipsEl.appendChild(chip);
    }
  }

  function applyFilters() {
    const matched = new Set(filterSelectionItems(rows, {
      category: activeCategory,
      host: activeHost,
      keyword: searchKeyword,
    }));

    let visibleCount = 0;
    for (const item of rows) {
      item.visible = matched.has(item);
      item.row.style.display = item.visible ? "flex" : "none";
      if (item.visible) visibleCount += 1;
    }

    if (filteredHint) {
      filteredHint.textContent = `显示 ${visibleCount} / ${rows.length} 条`;
    }
    updateSendState();
  }

  if (searchInput) {
    searchInput.addEventListener("input", () => {
      searchKeyword = searchInput.value.trim();
      applyFilters();
    });
  }

  const updateSendState = () => {
    const visibleRows = rows.filter((item) => item.visible && !item.checkbox.disabled);
    const checked = visibleRows.filter((item) => item.checkbox.checked).length;
    sendBtn.disabled = sending || checked === 0;
    sendBtn.textContent = sending ? "正在添加…" : `下载所选（${checked}）`;
    if (copyBtn) {
      copyBtn.disabled = sending || checked === 0;
    }
    if (selectedSummaryEl) {
      selectedSummaryEl.textContent = `已选 ${checked} / ${visibleRows.length}`;
      selectedSummaryEl.classList.toggle("empty", checked === 0);
    }
    if (selectAllEl) {
      selectAllEl.checked = visibleRows.length > 0 && checked === visibleRows.length;
      selectAllEl.indeterminate = checked > 0 && checked < visibleRows.length;
      selectAllEl.disabled = sending || !visibleRows.length;
    }
    if (invertBtn) invertBtn.disabled = sending || !visibleRows.length;
  };

  for (const { checkbox } of rows) {
    checkbox.addEventListener("change", updateSendState);
  }

  if (selectAllEl) {
    selectAllEl.addEventListener("change", () => {
      for (const item of rows) {
        if (item.visible && !item.checkbox.disabled) item.checkbox.checked = selectAllEl.checked;
      }
      updateSendState();
    });
  }

  if (invertBtn) {
    invertBtn.addEventListener("click", () => {
      for (const item of rows) {
        if (item.visible && !item.checkbox.disabled) item.checkbox.checked = !item.checkbox.checked;
      }
      updateSendState();
    });
  }

  if (copyBtn) {
    copyBtn.onclick = async () => {
      const urls = collectCopyableLinks(rows);
      if (!urls.length) return;
      try {
        await copyTextToClipboard(formatSelectedLinksForCopy(rows));
        statusEl.textContent = `已复制 ${urls.length} 条链接到剪贴板`;
        statusEl.classList.remove("error");
        statusEl.classList.add("ok");
        copyBtn.textContent = `已复制（${urls.length}）✓`;
        clearTimeout(copyFeedbackTimer);
        copyFeedbackTimer = setTimeout(() => {
          copyBtn.textContent = "复制所选链接";
        }, 1600);
      } catch {
        statusEl.textContent = "复制失败，请检查浏览器剪贴板权限";
        statusEl.classList.remove("ok");
        statusEl.classList.add("error");
      }
    };
  }

  updateSendState();

  const cancelBtn = document.getElementById("cancel");
  if (cancelBtn) cancelBtn.onclick = () => window.close();

  sendBtn.onclick = async () => {
    if (sending) return;
    const targets = rows.filter((item) => item.visible && item.checkbox.checked && !item.checkbox.disabled);
    if (!targets.length) return;
    sending = true;
    updateSendState();
    let added = 0;
    let failed = 0;
    for (const item of targets) {
      item.row.classList.add("pending");
      item.row.classList.remove("fail");
      const response = await call({
        type: "send",
        url: item.link,
        ...(sourceTabId !== undefined ? { tabId: sourceTabId, includeReferer: true } : {}),
        ...(sourceTabId === undefined && sourcePageUrl && /^https?:/i.test(sourcePageUrl)
          ? { extra: { headers: { Referer: sourcePageUrl.split("#")[0] } } }
          : {}),
      });
      if (response?.ok) {
        added += 1;
        item.row.classList.add("ok");
        item.checkbox.checked = false;
        item.checkbox.disabled = true;
        item.row.title = "已添加";
        item.badge.textContent = "✓";
      } else {
        failed += 1;
        item.row.classList.add("fail");
        item.row.title = String(response?.error || "发送失败");
        item.badge.textContent = "!";
      }
      item.row.classList.remove("pending");
    }
    statusEl.textContent = failed
      ? `已添加 ${added} 个任务，${failed} 个失败（详见失败项）`
      : `已添加 ${added} 个任务，本窗口将保留以便核对`;
    sending = false;
    updateSendState();
    if (failed) {
      for (const item of items) {
        if (item.row.classList.contains("fail") && !item.row.querySelector(".sel-err")) {
          const err = document.createElement("small");
          err.className = "sel-err";
          err.style.cssText = "display:block;color:#ef4444;font-size:11px;margin-top:2px;";
          err.textContent = item.row.title || "发送失败";
          item.row.appendChild(err);
        }
      }
    }
  };
}

// 仅在真实 DOM 环境（扩展页面）初始化；Node 测试环境只导入纯函数。
if (typeof document !== "undefined" && document.getElementById("selectionList")) {
  init();
}
