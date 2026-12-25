// 猫步下载器内容脚本（经典脚本，非 ES module——manifest content_scripts 不支持 module）。
//
// 职责：
//   1. 语义元素媒体探测（SubTask 13.6，禁止全页链接扫描）
//   2. 流嗅探缓存：接收 background 推送的媒体直链（仅用户开启嗅探的站点）
//   3. 页内媒体悬浮下载按钮（FAB）：可拖动吸附边缘、双击复位、右键菜单、
//      可按站点隐藏、page 模式显示分析状态
//   4. magnet: 链接点击拦截（BT-08）
//   5. 消息入口：接管浮层 / 成功徽章（含撤销）转发到 content-ui.js 的 UI 组件
//
// 浮层/徽章/轻提示/FAB 菜单等 UI 组件定义在 content-ui.js（先于本文件注入）。
// 使用 inline style 注入，避免触发页面 CSP；仅顶层框架（manifest 未开 all_frames）。
(() => {
  // P0-2：防重复注入守卫。background 在消息不可达时会用
  // chrome.scripting.executeScript 重新注入 content-ui.js + 本文件；没有守卫时
  // 观察器、定时器、FAB 与消息监听都会注册两份（双倍内存、双 FAB、重复消息）。
  // 扩展重载后的新隔离世界不携带旧标记，会正常重新初始化。
  if (window.__maobuFetchContentInjected) return;
  window.__maobuFetchContentInjected = true;

  const Ui = window.MaobuUi;
  const FONT_STACK = "-apple-system, BlinkMacSystemFont, 'Segoe UI', system-ui, sans-serif";
  const isContextValid = () => {
    try { return Boolean(chrome?.runtime?.id); } catch { return false; }
  };
  const isDownloadableMagnet = (value) => /^magnet:\?(?:[^#]*&)?xt(?:\.\d+)?=urn:(?:btih|btmh):[^&#\s]+/i.test(String(value || "").trim());
  const isTelegramUrl = (value) => {
    const match = String(value || "").trim().match(/^tg:\/\/(resolve|privatepost)\?([^#\s]+)(?:#[^\s]*)?$/i);
    if (!match) return false;
    const params = new URLSearchParams(match[2]);
    const getParam = (name) => {
      for (const [k, v] of params.entries()) if (k.toLowerCase() === name) return v.trim();
      return "";
    };
    const positiveInt = (v) => /^[1-9]\d*$/.test(v);
    const post = getParam("post");
    const thread = getParam("thread");
    if (post && !positiveInt(post)) return false;
    if (thread && !positiveInt(thread)) return false;
    return match[1].toLowerCase() === "resolve"
      ? /^[a-z0-9_]{3,64}$/i.test(getParam("domain"))
      : positiveInt(getParam("channel")) && Boolean(post);
  };
  const isStreamPlaylistUrl = (value) => /\.(m3u8|mpd|m4s|ts)(?:$|[?#])/i.test(String(value || ""));
  const truncate = (value, max) => {
    const text = String(value || "");
    return text.length > max ? text.slice(0, max - 1) + "…" : text;
  };
  const sendMessageSafe = (payload) => new Promise((resolve) => {
    try {
      chrome.runtime.sendMessage(payload, (response) => {
        const _ = chrome?.runtime?.lastError; // 吞掉上下文失效时的报错
        resolve(response || null);
      });
    } catch { resolve(null); }
  });
  const showBadge = (kind, text, options) => { try { Ui?.showBadge?.(kind, text, options); } catch {} };

  // ==================== 媒体探测（SubTask 13.6） ====================
  // 仅对语义元素做单元素探测：a[download]、video/audio 的 src 与 source 子元素。
  // 严格遵循 AGENTS.md §5：禁止扫描全页所有链接。
  const found = new Map();
  let lastSentPayload = "";
  let lastCollectedHref = location.href;
  const MAX_TRACKED_MEDIA = 100;

  function collectMedia(send = true) {
    if (location.href !== lastCollectedHref) {
      lastCollectedHref = location.href;
      found.clear();
      lastSentPayload = "";
    }
    document.querySelectorAll("a[download]").forEach((node) => {
      const src = node.href;
      if (src && /^https?:/.test(src)) {
        found.set(src, { url: src, type: "download", title: document.title });
      }
    });
    document.querySelectorAll("video[src], audio[src]").forEach((node) => {
      const src = node.currentSrc || node.src;
      if (src && /^https?:/.test(src)) {
        found.set(src, { url: src, type: node.tagName.toLowerCase(), title: document.title });
      }
    });
    document.querySelectorAll("video source[src], audio source[src]").forEach((node) => {
      const src = node.src;
      if (src && /^https?:/.test(src)) {
        found.set(src, { url: src, type: node.parentElement?.tagName.toLowerCase() || "media", title: document.title });
      }
    });
    while (found.size > MAX_TRACKED_MEDIA) {
      const oldest = found.keys().next().value;
      if (oldest === undefined) break;
      found.delete(oldest);
    }
    syncFab();
    if (!send) return;
    // 无新增内容不发送；与上次相同也不发送。高频 DOM 页面（视频站、无限滚动）
    // 每次 mutation 都触发查询时，这里避免把 SW 反复从休眠中唤醒。
    const items = [...found.values()].slice(-20);
    if (!items.length) return;
    const payload = JSON.stringify(items);
    if (payload === lastSentPayload) return;
    lastSentPayload = payload;
    if (!isContextValid()) return;
    void sendMessageSafe({ type: "media", items });
  }

  // ==================== 流嗅探缓存（仅用户开启嗅探的站点才收到推送） ====================
  // background 的 webRequest 观察器把页面播放器发出的媒体直链（m3u8/mp4 等）
  // 推送到这里。FAB 只对 video/audio 直连（HTTP 内核可直接下载）；stream 类
  // （m3u8/ts 分片）直连只会下载到播放列表文本或几秒片段，退回 page 模式
  // 走桌面端 yt-dlp 解析。
  let sniffedItems = [];
  function latestSniffedTarget() {
    for (const kind of ["video", "audio"]) {
      for (let i = sniffedItems.length - 1; i >= 0; i -= 1) {
        if (sniffedItems[i]?.kind === kind) return sniffedItems[i].url;
      }
    }
    return "";
  }

  // ==================== 页内悬浮下载按钮（FAB） ====================
  let fabUrl = "";
  let fabMode = "direct";
  let fabElement = null;
  let fabLabel = null;
  let fabStatusTimer = 0;
  let fabHiddenHosts = [];
  let fabPos = null; // { side: "left"|"right", offset, bottom }（吸附边缘后）
  const FAB_LABEL = "⬇ 猫步下载";

  // 站点隐藏列表与位置缓存：popup 的"恢复悬浮按钮"会改写存储，
  // 通过 onChanged 保持本页缓存同步。
  (async () => {
    try {
      const stored = await chrome.storage.local.get(["fabHiddenHosts", "fabPos"]);
      fabHiddenHosts = Array.isArray(stored.fabHiddenHosts) ? stored.fabHiddenHosts : [];
      fabPos = stored.fabPos || null;
      syncFab();
    } catch {}
  })();
  try {
    chrome.storage.onChanged.addListener((changes, area) => {
      if (area !== "local") return;
      if (changes.fabHiddenHosts) {
        fabHiddenHosts = Array.isArray(changes.fabHiddenHosts.newValue) ? changes.fabHiddenHosts.newValue : [];
        syncFab();
      }
      if (changes.fabPos) fabPos = changes.fabPos.newValue || null;
    });
  } catch {}

  const isFabHiddenHere = () => {
    const hostname = location.hostname.toLowerCase();
    return fabHiddenHosts.some((host) => hostname === host || hostname.endsWith(`.${host}`));
  };

  const hostMatches = (hostname, root) => hostname === root || hostname.endsWith(`.${root}`);

  function getDefaultFabBottom() {
    const hostname = location.hostname.toLowerCase();
    const isVideoSite = [
      "douyin.com", "douyinliving.com", "bilibili.com", "youtube.com", "tiktok.com",
      "mypikpak.com", "mypikpak.net",
      "xiaohongshu.com", "rednote.com", "redbook.com",
      "kuaishou.com", "gifshow.com", "kwai.com", "chenzhongtech.com", "ixigua.com",
      "weibo.com", "weibo.cn",
      "t.me", "telegram.me", "telegram.dog",
      "x.com", "twitter.com", "fxtwitter.com", "vxtwitter.com", "fixupx.com", "fixvx.com", "twittpr.com",
    ].some((root) => hostMatches(hostname, root));
    return isVideoSite ? 84 : 28;
  }

  // X 帖子/预览镜像页、小红书/快手/西瓜/TikTok/微博/Telegram 作品页（含图文笔记或延迟加载播放器）
  // 即使页面尚未挂载 <video>，也可通过 page 模式交给桌面端原生引擎解析。
  function isSupportedMediaPage() {
    const hostname = location.hostname.toLowerCase();
    const path = location.pathname || "";
    if (
      !hostname.startsWith("api.")
      && ["x.com", "twitter.com", "fxtwitter.com", "vxtwitter.com", "fixupx.com", "fixvx.com", "twittpr.com"].some((r) => hostMatches(hostname, r))
    ) {
      return /^\/(?:i\/(?:web\/)?|[a-zA-Z0-9_]{1,32}\/)status(?:es)?\/\d{1,20}(?:\/|$)/.test(path);
    }
    if (["xiaohongshu.com", "rednote.com", "redbook.com"].some((r) => hostMatches(hostname, r))) {
      const strippedPath = path.replace(/^\/[a-z]{2}(?:-[a-zA-Z]{2})?(?=\/)/, "");
      return /^\/(?:explore|discovery\/item|user\/profile\/[^/]+)\/[a-zA-Z0-9_-]{12,96}(?:\/|$)/i.test(strippedPath);
    }
    if (["kuaishou.com", "gifshow.com", "kwai.com", "chenzhongtech.com"].some((r) => hostMatches(hostname, r))) {
      return /^\/(?:short-video\/|fw\/photo\/|f\/)/i.test(path);
    }
    if (hostMatches(hostname, "ixigua.com")) {
      return /^\/(?:video\/|group\/|i)?\d{10,}(?:\/|$)/.test(path);
    }
    if (hostMatches(hostname, "tiktok.com")) {
      return /^\/@[^/]+\/(?:video|photo)\/\d+(?:\/|$)/.test(path);
    }
    if (["weibo.com", "weibo.cn"].some((r) => hostMatches(hostname, r))) {
      return /^\/(?:status|detail|tv\/show)\/[0-9A-Za-z:_-]+(?:\/|$)/.test(path)
        || /^\/\d{1,20}\/[0-9A-Za-z]{1,20}(?:\/|$)/.test(path);
    }
    if (["t.me", "telegram.me", "telegram.dog"].some((r) => hostMatches(hostname, r))) {
      return /^\/(?:s\/)?[a-zA-Z][a-zA-Z0-9_]{0,31}\/\d{1,10}(?:\/|$)/.test(path)
        || /^\/c\/\d{1,19}\/\d{1,10}(?:\/|$)/.test(path);
    }
    return false;
  }

  function extractDouyinActiveMedia() {
    return window.MaobuDouyinMedia?.extract?.() || null;
  }

  const isDouyinPage = () => Boolean(window.MaobuDouyinMedia?.isHost?.(location.hostname));

  function syncFab() {
    let hasMediaElement = false;
    try {
      hasMediaElement = Boolean(document.querySelector("video, audio"));
    } catch {}
    const sniffed = latestSniffedTarget();
    const pikpakCaptured = window.MaobuPikPak?.getCapturedMedia?.()?.pop();
    const isPikPakShare = window.MaobuPikPak?.isPikPakSharePage?.() ||
      ((location.hostname.includes("mypikpak.com") || location.hostname.includes("mypikpak.net")) &&
       (location.pathname.includes("/s/") || location.hash.includes("/s/")));
    const isDouyin = isDouyinPage();
    const douyinActive = extractDouyinActiveMedia();
    const supportedPage = isSupportedMediaPage();

    if (pikpakCaptured?.url) {
      fabUrl = pikpakCaptured.url;
      fabMode = "pikpak";
    } else if (isPikPakShare) {
      fabUrl = location.href;
      fabMode = "pikpak-share";
    } else if (isDouyin) {
      if (douyinActive?.url) {
        fabUrl = douyinActive.url;
        fabMode = douyinActive.isDirect ? "direct" : "page";
      } else {
        fabUrl = "";
        fabMode = douyinActive?.unavailable ? "douyin-unavailable" : "page";
      }
    } else {
      const direct = sniffed
        || (hasMediaElement
          ? [...found.values()].reverse().find(
            (item) => (item.type === "video" || item.type === "audio") && !isStreamPlaylistUrl(item.url),
          )?.url
          : "");
      if (direct) {
        fabUrl = direct;
        fabMode = "direct";
      } else if (hasMediaElement || supportedPage) {
        fabUrl = location.href;
        fabMode = "page";
      } else {
        fabUrl = "";
      }
    }
    if ((!fabUrl && fabMode !== "douyin-unavailable") || !isContextValid() || isFabHiddenHere() || Boolean(document.fullscreenElement)) {
      if (fabElement) { fabElement.remove(); fabElement = null; }
      return;
    }
    if (!fabElement) {
      fabElement = createFab();
      (document.body || document.documentElement).appendChild(fabElement);
    }
    if (fabLabel && !fabStatusTimer) fabLabel.textContent = FAB_LABEL;
    if (fabElement && fabMode === "douyin-unavailable" && !fabStatusTimer) {
      fabElement.title = "当前推荐视频尚未提供作品链接，点击查看操作提示";
    }
  }

  function applyFabPosition(fab) {
    const pos = fabPos;
    const defaultBottom = getDefaultFabBottom();
    const bottom = pos ? Number(pos.bottom || defaultBottom) : defaultBottom;
    const maxBottom = Math.max(8, window.innerHeight - 60);
    fab.style.bottom = `${Math.min(bottom, maxBottom)}px`;
    if (pos?.side === "left") {
      fab.style.left = `${Number(pos.offset || 24)}px`;
      fab.style.right = "auto";
    } else {
      fab.style.right = `${Number(pos?.offset || 24)}px`;
      fab.style.left = "auto";
    }
  }

  function createFab() {
    const fab = document.createElement("div");
    fab.id = "maobu-fetch-media-fab";
    fab.setAttribute("role", "button");
    fab.setAttribute("tabindex", "0");
    fab.setAttribute("aria-label", "使用猫步下载器下载本页媒体");
    fab.title = "发送本页视频到猫步下载器（右键：菜单；可拖动；双击复位）";
    Object.assign(fab.style, {
      position: "fixed", bottom: `${getDefaultFabBottom()}px`, right: "24px", zIndex: "2147483647",
      display: "inline-flex", alignItems: "center", gap: "6px",
      height: "34px", padding: "0 14px", borderRadius: "999px",
      background: "rgba(29, 29, 31, 0.88)", color: "#f5f5f7",
      backdropFilter: "blur(16px)", WebkitBackdropFilter: "blur(16px)",
      fontSize: "12px", fontFamily: FONT_STACK,
      cursor: "pointer", userSelect: "none", WebkitUserSelect: "none", touchAction: "none",
      boxShadow: "0 8px 24px rgba(0, 0, 0, 0.3)",
      border: "1px solid rgba(255, 255, 255, 0.2)",
      transition: "transform 0.15s ease, opacity 0.15s ease, background 0.2s ease",
      opacity: "0", transform: "translateY(6px)",
    });
    const label = document.createElement("span");
    label.textContent = FAB_LABEL;
    fab.appendChild(label);
    fabLabel = label;
    const hideBtn = document.createElement("button");
    hideBtn.type = "button";
    hideBtn.innerHTML = "<svg viewBox='0 0 12 12' width='10' height='10' fill='none' stroke='currentColor' stroke-width='1.8' stroke-linecap='round' aria-hidden='true'><path d='M2.5 2.5l7 7M9.5 2.5l-7 7'/></svg>";
    hideBtn.title = "在此站点隐藏悬浮按钮";
    hideBtn.setAttribute("aria-label", "在此站点隐藏悬浮按钮");
    Object.assign(hideBtn.style, {
      display: "none", alignItems: "center", justifyContent: "center",
      marginLeft: "2px", padding: "2px", border: "none", borderRadius: "999px",
      background: "transparent", color: "rgba(245,245,247,0.75)", cursor: "pointer",
      lineHeight: "1", fontFamily: FONT_STACK,
    });
    hideBtn.addEventListener("pointerdown", (e) => e.stopPropagation());
    hideBtn.addEventListener("click", (e) => {
      e.stopPropagation();
      e.preventDefault();
      hideFabForSite();
    });
    fab.appendChild(hideBtn);
    applyFabPosition(fab);
    let fabIdleTimer = 0;
    let fabHovered = false;
    const scheduleFabFade = () => {
      clearTimeout(fabIdleTimer);
      fabIdleTimer = setTimeout(() => {
        if (!fabHovered && !dragState && fab.isConnected) {
          fab.style.opacity = "0.42";
          hideBtn.style.display = "none";
        }
      }, 3000);
    };
    fab.addEventListener("mouseenter", () => {
      fabHovered = true;
      clearTimeout(fabIdleTimer);
      fab.style.opacity = "1";
      hideBtn.style.display = "inline-flex";
    });
    fab.addEventListener("mouseleave", () => {
      fabHovered = false;
      hideBtn.style.display = "none";
      scheduleFabFade();
    });
    requestAnimationFrame(() => {
      if (!fabElement) return;
      fab.style.opacity = "1";
      fab.style.transform = "translateY(0)";
      scheduleFabFade();
    });

    // ---- 拖动 vs 点击：位移超过 6px 视为拖动，松手后吸附最近边缘 ----
    let dragState = null;
    fab.addEventListener("pointerdown", (event) => {
      if (event.button !== 0) return;
      dragState = {
        startX: event.clientX, startY: event.clientY, moved: false,
        width: fab.offsetWidth, height: fab.offsetHeight,
      };
      try { fab.setPointerCapture(event.pointerId); } catch {}
    });
    fab.addEventListener("pointermove", (event) => {
      if (!dragState) return;
      const dx = event.clientX - dragState.startX;
      const dy = event.clientY - dragState.startY;
      if (!dragState.moved && Math.hypot(dx, dy) < 6) return;
      dragState.moved = true;
      fab.style.left = "auto";
      const maxRight = Math.max(8, window.innerWidth - dragState.width - 8);
      const maxBottom = Math.max(8, window.innerHeight - dragState.height - 8);
      const right = Math.max(8, Math.min(window.innerWidth - event.clientX - dragState.width / 2, maxRight));
      const bottom = Math.max(8, Math.min(window.innerHeight - event.clientY - dragState.height / 2, maxBottom));
      fab.style.right = `${right}px`;
      fab.style.bottom = `${bottom}px`;
      dragState.right = right;
      dragState.bottom = bottom;
    });
    fab.addEventListener("pointerup", (event) => {
      if (dragState?.moved && dragState.right != null) {
        const side = event.clientX < window.innerWidth / 2 ? "left" : "right";
        const maxBottom = Math.max(8, window.innerHeight - dragState.height - 8);
        const bottom = Math.max(8, Math.min(window.innerHeight - event.clientY - dragState.height / 2, maxBottom));
        fabPos = { side, offset: 18, bottom: Math.round(bottom) };
        try { void chrome.storage.local.set({ fabPos }); } catch {}
        applyFabPosition(fab);
      }
      const wasDrag = Boolean(dragState?.moved);
      dragState = null;
      scheduleFabFade();
      if (wasDrag) suppressNextClick();
    });
    fab.addEventListener("pointercancel", () => {
      dragState = null;
      applyFabPosition(fab);
      scheduleFabFade();
    });

    // 拖动结束后浏览器仍会派发 click；用一次性捕获拦截吞掉。
    let clickSuppressed = false;
    const suppressNextClick = () => { clickSuppressed = true; };
    // 单击发送带 260ms 去抖：双击复位时浏览器会派发两次 click，
    // 不去抖会把同一目标发送两次（桌面端 rename 策略会产生重复文件）。
    let clickSendTimer = 0;
    fab.addEventListener("click", (event) => {
      if (clickSuppressed) { clickSuppressed = false; event.stopPropagation(); return; }
      clearTimeout(clickSendTimer);
      clickSendTimer = setTimeout(() => { clickSendTimer = 0; sendToDesktop(); }, 260);
    }, true);

    // 双击：回到当前站点默认位置（视频站自动避开播放器底栏）。
    fab.addEventListener("dblclick", (event) => {
      if (clickSuppressed) return;
      event.preventDefault();
      clearTimeout(clickSendTimer);
      clickSendTimer = 0;
      fabPos = null;
      try { void chrome.storage.local.remove("fabPos"); } catch {}
      fab.style.left = "auto";
      fab.style.right = "24px";
      fab.style.bottom = `${getDefaultFabBottom()}px`;
      showBadge("info", "悬浮按钮已回到默认位置");
    });

    // 右键：菜单（复制链接 / 画质 / 隐藏按钮）。
    fab.addEventListener("contextmenu", (event) => {
      event.preventDefault();
      event.stopPropagation();
      if (!isContextValid()) return;
      void openFabMenu(sendToDesktop);
    });

    const sendToDesktop = (connectionCount = 16) => {
      if (!isContextValid()) return;
      if (isDouyinPage()) {
        const current = extractDouyinActiveMedia();
        if (!current?.url) {
          const text = "请打开当前视频的分享链接或作品详情页，再点击下载";
          showBadge("info", text);
          showFabStatus("请先打开作品页", "normal", text);
          return;
        }
        fabUrl = current.url;
        fabMode = current.isDirect ? "direct" : "page";
      }
      if (!fabUrl) return;

      // 针对 PikPak：在点击的瞬间实时检测是否有捕获到的直链或正在播放的 video
      const isPikPak = location.hostname.includes("mypikpak.com") || location.hostname.includes("mypikpak.net");
      let activePikpakUrl = "";
      let activePikpakName = "";

      if (isPikPak) {
        const latestCaptured = window.MaobuPikPak?.getCapturedMedia?.()?.pop();
        if (latestCaptured?.url) {
          activePikpakUrl = latestCaptured.url;
          activePikpakName = latestCaptured.name;
        } else {
          // 从 DOM 中的 <video> 标签实时提取
          const videos = Array.from(document.querySelectorAll("video"));
          for (const v of videos) {
            const src = v.currentSrc || v.src;
            if (src && (src.startsWith("http://") || src.startsWith("https://"))) {
              activePikpakUrl = src;
              break;
            }
          }
        }
      }

      const handleResponse = (response, successText, taskFileName = "") => {
        const ok = Boolean(response?.ok);
        const errorText = String(response?.error || "发送失败");
        if (!ok) {
          showBadge("error", `猫步下载失败：${errorText}`);
          showFabStatus(`✕ ${truncate(errorText, 32)}`, "error", errorText);
        } else {
          const displayFile = taskFileName || document.title.replace(/\s*-\s*PikPak.*$/i, "").trim();
          showBadge("added", `已推送到猫步下载器 (${connectionCount}线程)${displayFile ? `：${truncate(displayFile, 40)}` : ""}`);
          showFabStatus(successText, "success");
        }
      };

      if (activePikpakUrl) {
        label.textContent = `${connectionCount}线程发送…`;
        const fileName = activePikpakName || document.title.replace(/\s*-\s*PikPak.*$/i, "").trim() || "PikPak_Video.mp4";
        const payload = {
          type: "send-pikpak-task",
          url: activePikpakUrl,
          fileName,
          connectionCount,
        };
        void sendMessageSafe(payload).then((response) => handleResponse(response, `✓ 已推送 (${connectionCount}线程)`, fileName));
        return;
      }

      // 针对抖音：在点击瞬间实时提取当前视口正播放的具体视频
      const isDouyin = isDouyinPage();
      if (isDouyin) {
        const douyinActive = extractDouyinActiveMedia();
        if (douyinActive?.url) {
          if (douyinActive.isDirect) {
            label.textContent = `${connectionCount}线程发送…`;
            const payload = {
              type: "send",
              url: douyinActive.url,
              fileName: douyinActive.fileName || `${douyinActive.title}.mp4`,
              extra: {
                headers: {
                  Referer: "https://www.douyin.com/",
                  "User-Agent": navigator.userAgent,
                },
                connection_count: connectionCount,
              },
            };
            void sendMessageSafe(payload).then((response) => handleResponse(response, `✓ 已推送 (${connectionCount}线程)`, douyinActive.title));
            return;
          }
          label.textContent = "分析中…";
          const payload = { type: "download-page-media", url: douyinActive.url, title: douyinActive.title };
          void sendMessageSafe(payload).then((response) => handleResponse(response, "✓ 已推送到桌面端", douyinActive.title));
          return;
        }
      }

      if (fabMode === "pikpak") {
        label.textContent = `${connectionCount}线程发送…`;
        const fileName = document.title.replace(/\s*-\s*PikPak.*$/i, "").trim() || "PikPak_Video.mp4";
        const payload = {
          type: "send-pikpak-task",
          url: fabUrl,
          fileName,
          connectionCount,
        };
        void sendMessageSafe(payload).then((response) => handleResponse(response, `✓ 已推送 (${connectionCount}线程)`, fileName));
        return;
      }

      // page 模式 / 分享模式走桌面端分析，direct 模式直接下载直链。
      // 直链附带当前页 Referer：多数视频 CDN 校验 Referer，裸请求容易 403。
      label.textContent = (fabMode === "page" || fabMode === "pikpak-share") ? "分析中…" : "发送中…";
      const payload = (fabMode === "page" || fabMode === "pikpak-share")
        ? { type: "download-page-media", url: fabUrl, title: document.title }
        : { type: "send", url: fabUrl, extra: { headers: { Referer: location.href } } };
      void sendMessageSafe(payload).then((response) => handleResponse(response, "✓ 已推送到桌面端"));
    };
    fab.onkeydown = (event) => {
      if (event.key === "Enter" || event.key === " ") {
        event.preventDefault(); // 阻止默认激活（合成 click），同时阻止空格滚动页面
        if (event.repeat) return; // 按住不放的键盘自动重复不重复发送
        clearTimeout(clickSendTimer);
        clickSendTimer = setTimeout(() => { clickSendTimer = 0; sendToDesktop(); }, 260);
      }
    };
    return fab;
  }

  async function openFabMenu(sendToDesktop) {
    const items = [
      { label: "⬇ 下载当前媒体", value: "send-current" },
    ];
    if (fabUrl && (fabMode === "pikpak" || isDouyinPage())) {
      items.push(
        { label: "⚡ 16 线程极速并发下载", value: "send-16" },
        { label: "⚡ 32 线程极限加速下载", value: "send-32" }
      );
    }
    if (fabUrl) items.push({ label: "📋 复制下载链接", value: "copy" });
    items.push({ label: "📦 抓取本页全部资源与链接", value: "grab-resources" });
    if (fabMode === "page") {
      let mediaQuality = "best";
      try {
        ({ mediaQuality = "best" } = await chrome.storage.local.get("mediaQuality"));
      } catch {}
      for (const [value, text] of [["best", "最高画质"], ["1080", "≤1080p"], ["720", "≤720p"], ["audio", "仅音频"]]) {
        items.push({ label: `画质：${text}`, value: `quality:${value}`, checked: mediaQuality === value });
      }
    }
    items.push({ label: "在此站点隐藏悬浮按钮", value: "hide" });
    try {
      Ui?.showFabMenu?.(fabElement, items, (value) => {
        if (value === "send-current" || value === "send-16" || value === "send-pikpak-16") {
          sendToDesktop(16);
        } else if (value === "send-32" || value === "send-pikpak-32") {
          sendToDesktop(32);
        } else if (value === "copy") {
          void (navigator.clipboard?.writeText?.(fabUrl) || Promise.reject())
            .then(() => showBadge("info", "已复制链接"))
            .catch(() => showBadge("error", "复制失败：页面不允许访问剪贴板"));
        } else if (value === "grab-resources") {
          void sendMessageSafe({ type: "grab-page-resources" });
        } else if (value?.startsWith("quality:")) {
          const quality = value.slice("quality:".length);
          try { void chrome.storage.local.set({ mediaQuality: quality }); } catch {}
          showBadge("info", "已切换画质偏好");
        } else if (value === "hide") {
          hideFabForSite();
        }
      });
    } catch {}
  }

  function hideFabForSite() {
    const hostname = location.hostname.toLowerCase();
    if (!hostname) return;
    if (!fabHiddenHosts.includes(hostname)) {
      fabHiddenHosts = [...fabHiddenHosts.slice(-99), hostname];
      try { void chrome.storage.local.set({ fabHiddenHosts }); } catch {}
    }
    showBadge("info", "已在此站点隐藏悬浮按钮，可在扩展弹窗中恢复");
    syncFab();
  }

  document.addEventListener("fullscreenchange", () => {
    try { syncFab(); } catch {}
  });

  function showFabStatus(text, status = "normal", detail = "") {
    if (!fabLabel) return;
    fabLabel.textContent = text;
    if (fabElement) {
      if (status === "success") {
        fabElement.title = "已成功推送到猫步下载器";
        fabElement.style.background = "#147d4d";
        fabElement.style.color = "#ffffff";
        fabElement.style.boxShadow = "0 6px 18px rgba(16, 185, 129, 0.45)";
        try {
          fabElement.animate([
            { transform: "scale(0.96)" },
            { transform: "scale(1.05)" },
            { transform: "scale(1)" },
          ], { duration: 280, easing: "cubic-bezier(0.34, 1.56, 0.64, 1)" });
        } catch {}
      } else if (status === "error") {
        fabElement.title = detail ? `猫步下载器报错 (点击可重试):\n${detail}` : text;
        fabElement.style.background = "#e53e3e";
        fabElement.style.color = "#ffffff";
        fabElement.style.boxShadow = "0 6px 18px rgba(229, 62, 62, 0.45)";
      }
    }
    if (fabElement && status === "normal") fabElement.title = detail || text;
    clearTimeout(fabStatusTimer);
    const duration = status === "error" ? 10000 : status === "success" ? 3500 : 3000;
    fabStatusTimer = setTimeout(() => {
      fabStatusTimer = 0;
      if (fabLabel) fabLabel.textContent = FAB_LABEL;
      if (fabElement) {
        fabElement.title = "猫步下载器：点击推送到桌面端下载";
        fabElement.style.background = "rgba(29, 29, 31, 0.88)";
        fabElement.style.color = "#f5f5f7";
        fabElement.style.boxShadow = "0 8px 24px rgba(0, 0, 0, 0.3)";
      }
    }, duration);
  }

  // 窗口缩放时重新收拢位置，避免悬浮按钮跑出可视区域。
  window.addEventListener("resize", () => {
    if (fabElement && isContextValid()) applyFabPosition(fabElement);
  });

  // ==================== magnet: 链接点击拦截（BT-08） ====================
  // 捕获阶段拦截主键点击与键盘 Enter；把链接交给 background 校验
  // （扩展开关 / 桌面端设置 / 配对 / 在线）。任何前置条件不满足时，
  // 通过 location 赋值把链接交还浏览器原生外部协议处理（§5 离线回退）。
  const isMagnetHref = (href) => /^magnet:/i.test(String(href || "").trim());

  const interceptMagnetActivation = (url) => {
    void sendMessageSafe({ type: "send-magnet", url }).then((response) => {
      if (response?.ok) {
        showBadge("added", "磁力任务已添加到猫步下载器");
        return;
      }
      if (response && response.fallback === false) {
        showBadge("error", `磁力发送失败：${truncate(response.error || "未知错误", 60)}`);
        return;
      }
      // fallback（含 background 不可达）：交还浏览器处理，不丢失用户操作。
      try { window.location.href = url; } catch {}
    });
  };

  document.addEventListener("click", (event) => {
    if (event.defaultPrevented || event.button !== 0) return;
    if (event.altKey || event.ctrlKey || event.metaKey || event.shiftKey) return;
    const anchor = event.target?.closest?.("a[href]");
    if (!anchor || !isMagnetHref(anchor.getAttribute("href"))) return;
    event.preventDefault();
    event.stopPropagation();
    interceptMagnetActivation(anchor.href);
  }, true);

  document.addEventListener("keydown", (event) => {
    if (event.key !== "Enter" || event.altKey || event.ctrlKey || event.metaKey || event.shiftKey) return;
    const anchor = event.target?.closest?.("a[href]");
    if (!anchor || !isMagnetHref(anchor.getAttribute("href"))) return;
    event.preventDefault();
    event.stopPropagation();
    interceptMagnetActivation(anchor.href);
  }, true);

  // ==================== 消息入口 ====================
  chrome.runtime.onMessage.addListener((message, _sender, sendResponse) => {
    if (message?.type === "show-overlay") {
      // 浮层 UI 与决策状态机在 content-ui.js（P0-5 合并、倒计时、事后记住选择）。
      if (Ui?.handleOverlayMessage) {
        Ui.handleOverlayMessage(message, sendResponse);
      } else {
        try { sendResponse(null); } catch {} // UI 组件缺失时不阻塞接管
      }
      return true; // 异步响应（倒计时/用户点击后才 resolve）
    }
    if (message?.type === "show-badge") {
      const text = message.kind === "added"
        ? `已添加到猫步下载器${message.fileName ? `：${truncate(message.fileName, 48)}` : ""}`
        : String(message.text || "");
      if (text) {
        // 接管成功且带任务 id 时附"撤销"按钮（取消桌面端任务）。
        const options = message.kind === "added" && message.taskId
          ? {
            actions: [{
              label: "撤销", onClick: (btn) => {
                void sendMessageSafe({ type: "task-action", id: message.taskId, action: "cancel" }).then((response) => {
                  const ok = Boolean(response?.ok && response.result?.success);
                  showBadge(ok ? "info" : "error",
                    ok ? (response.result.paused_instead
                      ? "旧版桌面端尚不支持撤销，已暂停任务；可在桌面端删除或继续"
                      : "已取消桌面端任务（浏览器下载已结束，可重新发起）")
                      : `撤销失败：${truncate(response?.error || response?.result?.error || "未知错误", 40)}`);
                });
              },
            }],
          }
          : undefined;
        showBadge(message.kind, text, options);
      }
      sendResponse({ ok: true });
      return false;
    }
    if (message?.type === "sniffed-media") {
      sniffedItems = Array.isArray(message.items) ? message.items : [];
      syncFab();
      sendResponse({ ok: true });
      return false;
    }
    if (message?.type === "get-active-media") {
      if (isDouyinPage()) {
        const douyinActive = extractDouyinActiveMedia();
        if (douyinActive?.url) {
          sendResponse({
            ok: true,
            url: douyinActive.url,
            fileName: douyinActive.fileName || `${douyinActive.title}.mp4`,
            title: douyinActive.title,
            isDirect: Boolean(douyinActive.isDirect),
          });
          return false;
        }
      }
      sendResponse({ ok: false });
      return false;
    }
    if (message?.type === "grab-page-resources") {
      const items = [];
      const seen = new Set();
      const pushItem = (url, title, type) => {
        const raw = String(url || "").trim();
        if (!raw || seen.has(raw)) return;
        if (!isDownloadableMagnet(raw) && !isTelegramUrl(raw) && !/^https?:\/\//i.test(raw)) return;
        seen.add(raw);
        items.push({ url: raw, title: String(title || "").trim() || raw, type: type || "link" });
      };

      if (isDouyinPage()) {
        const douyinActive = extractDouyinActiveMedia();
        if (douyinActive?.url) {
          pushItem(douyinActive.url, douyinActive.title || "抖音视频", "video");
        }
      }

      document.querySelectorAll("video, audio, source").forEach((el) => {
        const src = el.currentSrc || el.src;
        if (src) pushItem(src, document.title, el.tagName.toLowerCase());
      });

      for (const el of Array.from(document.links || [])) {
        const href = el.href;
        const text = el.innerText || el.textContent || el.title || el.download || "";
        if (href) pushItem(href, text, el.hasAttribute("download") ? "download" : "link");
      }

      for (const el of Array.from(document.images || [])) {
        const src = el.currentSrc || el.src;
        let title = el.alt || el.title || "";
        if (src && /^https?:\/\//i.test(src)) {
          if ((src.includes("/backend-api/estuary/content") || src.includes("/estuary/content")) && !title) {
            title = "ChatGPT 生成图片";
          }
          pushItem(src, title, "image");
        }
      }

      for (const s of sniffedItems) {
        if (s?.url) pushItem(s.url, s.title || s.name, s.kind || "video");
      }

      for (const f of found.values()) {
        if (f?.url) pushItem(f.url, f.title, f.type);
      }

      sendResponse({ ok: true, items });
      return false;
    }
    return false;
  });

  // ==================== 初始化 ====================
  if (isContextValid()) {
    collectMedia();
    // 高频 DOM 变化（动画、无限滚动、聊天流）合并为至多每 800ms 一次查询，
    // 避免每次 mutation 都执行 querySelectorAll 并唤醒 Service Worker。
    let mutationTimer = 0;
    const observer = new MutationObserver(() => {
      if (!isContextValid()) {
        observer.disconnect();
        return;
      }
      if (!mutationTimer) {
        mutationTimer = setTimeout(() => {
          mutationTimer = 0;
          collectMedia(true);
        }, 800);
      }
    });
    if (document.documentElement) {
      observer.observe(document.documentElement, {
        childList: true,
        subtree: true,
        attributes: true,
        attributeFilter: isDouyinPage()
          ? ["src", "href", "class", "data-aweme-id", "data-item-id", "data-id"]
          : ["src", "href"],
      });
    }
    const timer = setInterval(() => {
      if (!isContextValid()) {
        clearInterval(timer);
        return;
      }
      if (document.hidden) return; // 后台标签页暂停周期探测，省 CPU
      collectMedia(true);
    }, 5000);
    // 回到前台立即探测一次，不必等下一个周期（长驻后台的标签页恢复即时性）。
    document.addEventListener("visibilitychange", () => {
      if (!document.hidden && isContextValid()) collectMedia(true);
    });

    // SPA 视频刷流与页面路由感知（抖音/快手/B站单页连续切视频）
    let scrollDebounceTimer = 0;
    window.addEventListener("wheel", () => {
      clearTimeout(scrollDebounceTimer);
      scrollDebounceTimer = setTimeout(() => {
        if (isContextValid()) collectMedia(true);
      }, 300);
    }, { passive: true });

    window.addEventListener("keydown", (e) => {
      if (e.key === "ArrowDown" || e.key === "ArrowUp" || e.key === "PageDown" || e.key === "PageUp" || e.key === " ") {
        setTimeout(() => {
          if (isContextValid()) collectMedia(true);
        }, 350);
      }
    });

    window.addEventListener("popstate", () => setTimeout(() => { if (isContextValid()) collectMedia(true); }, 200));
    window.addEventListener("hashchange", () => setTimeout(() => { if (isContextValid()) collectMedia(true); }, 200));
    document.addEventListener("play", (e) => {
      if (e.target?.tagName === "VIDEO" && isContextValid()) {
        setTimeout(() => collectMedia(true), 200);
      }
    }, true);
  }
})();
