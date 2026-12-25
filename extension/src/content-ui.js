// 猫步下载器内容脚本 UI 组件（经典脚本，manifest 中先于 content.js 注入）。
//
// 承载所有页面内嵌 UI：
//   1. 状态徽章（含"撤销"操作按钮）
//   2. 接管确认浮层：对话式文案、文件大小/来源主机/类型图标、秒数倒计时、
//      深浅色自适应、多下载合并（P0-5）
//   3. 事后"记住选择"轻提示与学习式建议（连续 3 次同决策 → 建议记住）
//   4. FAB 右键菜单（复制链接/画质/隐藏）
//
// 只定义 window.MaobuUi 工厂函数，不注册全局监听，可安全重复注入。
// 使用 Shadow DOM 隔离宿主页面样式，并用 inline style 注入避免触发页面 CSP。
(() => {
  const FONT_STACK = "'Segoe UI Variable Text', 'Segoe UI', -apple-system, BlinkMacSystemFont, system-ui, sans-serif";
  const truncate = (value, max) => {
    const text = String(value || "");
    return text.length > max ? text.slice(0, max - 1) + "…" : text;
  };

  const prefersDark = () => {
    try { return Boolean(window.matchMedia?.("(prefers-color-scheme: dark)")?.matches); } catch { return false; }
  };

  const prefersReducedMotion = () => {
    try { return Boolean(window.matchMedia?.("(prefers-reduced-motion: reduce)")?.matches); } catch { return false; }
  };

  function overlayTheme(dark) {
    return dark
      ? {
        background: "rgba(27, 32, 40, 0.96)",
        border: "1px solid rgba(226, 232, 240, 0.18)",
        shadow: "0 12px 28px rgba(0, 0, 0, 0.45), 0 2px 6px rgba(0, 0, 0, 0.25)",
        text: "#f1f5f9",
        muted: "#cbd5e1",
        bar: "rgba(226, 232, 240, 0.16)",
        barFill: "#60a5fa",
        buttonBorder: "1px solid rgba(226, 232, 240, 0.24)",
        buttonBg: "rgba(255, 255, 255, 0.08)",
        buttonHoverBg: "rgba(255, 255, 255, 0.15)",
        primaryBorder: "1px solid #3b82f6",
        primaryBg: "#2563eb",
        primaryHoverBg: "#3b82f6",
        primaryText: "#ffffff",
        focusOutline: "2px solid #60a5fa",
        focusShadow: "0 0 0 3px rgba(96, 165, 250, 0.34)",
        menuHoverBg: "rgba(255, 255, 255, 0.11)",
        success: "#4ade80",
        error: "#f87171",
        info: "#60a5fa",
        errorBg: "rgba(69, 18, 22, 0.96)",
        errorBorder: "1px solid rgba(248, 113, 113, 0.42)",
      }
      : {
        background: "rgba(255, 255, 255, 0.96)",
        border: "1px solid rgba(15, 23, 42, 0.16)",
        shadow: "0 10px 26px rgba(15, 23, 42, 0.16), 0 2px 6px rgba(15, 23, 42, 0.06)",
        text: "#1e293b",
        muted: "#475569",
        bar: "rgba(15, 23, 42, 0.10)",
        barFill: "#2563eb",
        buttonBorder: "1px solid rgba(15, 23, 42, 0.22)",
        buttonBg: "rgba(15, 23, 42, 0.04)",
        buttonHoverBg: "rgba(15, 23, 42, 0.09)",
        primaryBorder: "1px solid #2563eb",
        primaryBg: "#2563eb",
        primaryHoverBg: "#1d4ed8",
        primaryText: "#ffffff",
        focusOutline: "2px solid #2563eb",
        focusShadow: "0 0 0 3px rgba(37, 99, 235, 0.28)",
        menuHoverBg: "rgba(15, 23, 42, 0.06)",
        success: "#15803d",
        error: "#dc2626",
        info: "#2563eb",
        errorBg: "rgba(254, 242, 242, 0.98)",
        errorBorder: "1px solid rgba(220, 38, 38, 0.36)",
      };
  }

  function createShadowSurface(id, hostStyle, cardStyle) {
    const host = document.createElement("div");
    host.id = id;
    host.setAttribute("data-maobu", "1");
    Object.assign(host.style, {
      position: "fixed",
      zIndex: "2147483647",
      display: "block",
      margin: "0",
      padding: "0",
      border: "0",
      background: "transparent",
      ...hostStyle,
    });
    let root = host;
    if (typeof host.attachShadow === "function") {
      try {
        root = host.attachShadow({ mode: "open" });
      } catch {
        root = host;
      }
    }
    const card = document.createElement("div");
    card.style.all = "initial";
    Object.assign(card.style, {
      boxSizing: "border-box",
      fontFamily: FONT_STACK,
      fontSize: "12px",
      lineHeight: "1.45",
      fontVariantNumeric: "tabular-nums",
      ...cardStyle,
    });
    root.appendChild(card);
    return { host, root, card };
  }

  function applyFocusRing(el, theme) {
    el.addEventListener("focus", () => {
      let showRing = true;
      try { showRing = el.matches(":focus-visible"); } catch {}
      if (showRing) {
        el.style.outline = theme.focusOutline;
        el.style.outlineOffset = "2px";
        el.style.boxShadow = theme.focusShadow;
      }
    });
    el.addEventListener("blur", () => {
      el.style.outline = "none";
      el.style.outlineOffset = "";
      el.style.boxShadow = "";
    });
  }

  function formatSize(bytes) {
    const value = Number(bytes || 0);
    if (!value || value < 0) return "";
    if (value < 1024) return `${value} B`;
    if (value < 1024 * 1024) return `${(value / 1024).toFixed(1)} KB`;
    if (value < 1024 * 1024 * 1024) return `${(value / 1024 / 1024).toFixed(1)} MB`;
    return `${(value / 1024 / 1024 / 1024).toFixed(2)} GB`;
  }

  const ICON_GROUPS = [
    ["🗜️", ["zip", "rar", "7z", "tar", "gz", "bz2", "xz", "iso"]],
    ["🎬", ["mp4", "mkv", "avi", "webm", "mov", "flv", "ts", "m4v", "wmv"]],
    ["🎵", ["mp3", "flac", "aac", "ogg", "opus", "wav", "m4a", "wma"]],
    ["🖼️", ["jpg", "jpeg", "png", "gif", "webp", "svg", "bmp", "heic"]],
    ["⚙️", ["exe", "msi", "apk", "dmg", "deb", "rpm"]],
    ["📘", ["doc", "docx", "pdf", "txt", "ppt", "pptx", "xls", "xlsx", "epub"]],
  ];
  function fileIconFromName(name) {
    const match = String(name || "").match(/\.([a-z0-9]{1,6})$/i);
    const ext = match ? match[1].toLowerCase() : "";
    for (const [icon, exts] of ICON_GROUPS) {
      if (exts.includes(ext)) return icon;
    }
    return "📄";
  }

  // ==================== 状态徽章 ====================
  let badgeElement = null;
  let badgeTimer = 0;

  /// 轻提示的顶部位置：徽章可见时排在徽章下方，否则用默认 16px。
  /// 两者同用页面右上角，不堆叠会互相遮挡（ask 模式点"用猫步下载"后
  /// 接管成功徽章会盖住"记住选择"轻提示）。
  function followupTopPx() {
    let top = 16;
    if (overlayState?.element?.isConnected) {
      const rect = overlayState.element.getBoundingClientRect();
      top = Math.max(top, Math.round(rect.bottom + 8));
    }
    if (badgeElement && badgeElement.isConnected) {
      const rect = badgeElement.getBoundingClientRect();
      top = Math.max(top, Math.round(rect.bottom + 8));
    }
    return `${top}px`;
  }

  function showBadge(kind, text, options = {}) {
    if (badgeElement) badgeElement.remove();
    clearTimeout(badgeTimer);
    const theme = overlayTheme(prefersDark());
    const reduced = prefersReducedMotion();
    const isError = kind === "error";
    const icon = kind === "added" ? "✓" : isError ? "✕" : "⬇";
    const { host: badge, card } = createShadowSurface(
      "maobu-fetch-badge",
      { top: "16px", right: "16px", zIndex: "2147483647" },
      {
        maxWidth: "320px", padding: "10px 14px", borderRadius: "9px",
        background: isError ? theme.errorBg : theme.background,
        color: theme.text, border: isError ? theme.errorBorder : theme.border,
        boxShadow: theme.shadow,
        display: "flex", flexDirection: "column", gap: "6px",
        transition: reduced ? "none" : "opacity 0.18s ease, transform 0.18s ease",
        opacity: reduced ? "1" : "0",
        transform: reduced ? "none" : "translateY(-6px)",
      },
    );
    card.setAttribute("role", isError ? "alert" : "status");
    const contentRow = document.createElement("div");
    contentRow.style.display = "flex";
    contentRow.style.gap = "8px";
    contentRow.style.alignItems = "flex-start";
    const iconEl = document.createElement("span");
    iconEl.textContent = icon;
    iconEl.style.color = kind === "added" ? theme.success : isError ? theme.error : theme.info;
    iconEl.style.fontWeight = "600";
    iconEl.style.flexShrink = "0";
    const textEl = document.createElement("span");
    textEl.textContent = text;
    textEl.style.color = theme.text;
    contentRow.append(iconEl, textEl);
    card.appendChild(contentRow);

    // 可选操作按钮（如接管成功后的"撤销"），最多 2 个。
    const actions = Array.isArray(options.actions) ? options.actions.slice(0, 2) : [];
    if (actions.length) {
      const row = document.createElement("div");
      row.style.display = "flex";
      row.style.justifyContent = "flex-end";
      row.style.gap = "6px";
      for (const action of actions) {
        const btn = document.createElement("button");
        btn.type = "button";
        btn.textContent = action.label || "确定";
        Object.assign(btn.style, {
          padding: "3px 10px", borderRadius: "6px", fontSize: "11px", fontWeight: "500",
          cursor: "pointer", border: theme.buttonBorder, background: theme.buttonBg,
          color: theme.text, fontFamily: FONT_STACK, outline: "none",
          transition: reduced ? "none" : "background-color 0.14s ease",
        });
        btn.onmouseenter = () => { btn.style.background = theme.buttonHoverBg; };
        btn.onmouseleave = () => { btn.style.background = theme.buttonBg; };
        applyFocusRing(btn, theme);
        btn.onclick = (event) => {
          event.stopPropagation();
          btn.disabled = true;
          action.onClick?.(btn);
        };
        row.appendChild(btn);
      }
      card.appendChild(row);
    }

    (document.body || document.documentElement).appendChild(badge);
    badgeElement = badge;
    // 新徽章出现时，把已打开的轻提示挤到徽章下方。
    if (followupElement) followupElement.style.top = followupTopPx();
    if (!reduced) {
      requestAnimationFrame(() => {
        card.style.opacity = "1";
        card.style.transform = "translateY(0)";
      });
    }
    const duration = isError ? 5000 : actions.length ? 6500 : 3000;
    let remaining = duration;
    let startedAt = Date.now();
    let paused = false;
    const removeBadge = () => {
      clearTimeout(badgeTimer);
      document.removeEventListener("keydown", onBadgeKey, true);
      badge.remove();
      if (badgeElement === badge) {
        badgeElement = null;
        if (followupElement) followupElement.style.top = followupTopPx();
      }
    };
    const dismissBadge = () => {
      clearTimeout(badgeTimer);
      if (reduced) { removeBadge(); return; }
      card.style.opacity = "0";
      setTimeout(removeBadge, 200);
    };
    const scheduleBadge = () => {
      clearTimeout(badgeTimer);
      startedAt = Date.now();
      badgeTimer = setTimeout(dismissBadge, Math.max(300, remaining));
    };
    const pauseBadge = () => {
      if (paused) return;
      paused = true;
      remaining = Math.max(300, remaining - (Date.now() - startedAt));
      clearTimeout(badgeTimer);
    };
    const resumeBadge = () => {
      if (!paused) return;
      paused = false;
      scheduleBadge();
    };
    const onBadgeKey = (event) => {
      if (event.key === "Escape") dismissBadge();
    };
    const closeBtn = document.createElement("button");
    closeBtn.type = "button";
    closeBtn.textContent = "×";
    closeBtn.setAttribute("aria-label", "关闭提示");
    Object.assign(closeBtn.style, {
      marginLeft: "auto", padding: "0 4px", border: "none", background: "transparent",
      color: theme.muted, cursor: "pointer", fontSize: "14px", lineHeight: "1", flexShrink: "0",
    });
    closeBtn.onclick = (event) => { event.stopPropagation(); dismissBadge(); };
    contentRow.appendChild(closeBtn);
    card.addEventListener("mouseenter", pauseBadge);
    card.addEventListener("mouseleave", resumeBadge);
    card.addEventListener("focusin", pauseBadge);
    card.addEventListener("focusout", resumeBadge);
    document.addEventListener("keydown", onBadgeKey, true);
    scheduleBadge();
  }

  // ==================== 轻提示（记住选择 / 学习式建议） ====================
  let followupElement = null;
  let followupTimer = 0;

  /// 页面右上角（徽章下方）的小确认条：`onConfirm` 点击"记住"时触发；
  /// `onDismiss` 仅在用户显式点"不了"时触发（超时消失不算拒绝）。
  function showFollowup({ text, confirmLabel = "记住", dismissLabel = "不了", ms = 8000, onConfirm, onDismiss }) {
    if (followupElement) followupElement.remove();
    clearTimeout(followupTimer);
    const theme = overlayTheme(prefersDark());
    const reduced = prefersReducedMotion();
    const { host: chip, card } = createShadowSurface(
      "maobu-fetch-followup",
      { top: followupTopPx(), right: "16px", zIndex: "2147483646" },
      {
        maxWidth: "330px", padding: "10px 14px", borderRadius: "9px",
        background: theme.background, color: theme.text,
        border: theme.border, boxShadow: theme.shadow,
        display: "flex", alignItems: "center", gap: "10px", flexWrap: "wrap",
        transition: reduced ? "none" : "opacity 0.18s ease, transform 0.18s ease",
        opacity: reduced ? "1" : "0",
        transform: reduced ? "none" : "translateY(-6px)",
      },
    );
    card.setAttribute("role", "status");
    const label = document.createElement("span");
    label.textContent = text;
    label.style.flex = "1 1 auto";
    label.style.color = theme.text;
    card.appendChild(label);
    const makeChipButton = (btnText, primary) => {
      const btn = document.createElement("button");
      btn.type = "button";
      btn.textContent = btnText;
      Object.assign(btn.style, {
        padding: "3px 10px", borderRadius: "6px", fontSize: "11px", fontWeight: primary ? "600" : "500",
        cursor: "pointer", fontFamily: FONT_STACK, outline: "none",
        border: primary ? theme.primaryBorder : theme.buttonBorder,
        background: primary ? theme.primaryBg : theme.buttonBg,
        color: primary ? theme.primaryText : theme.text,
        transition: reduced ? "none" : "background-color 0.14s ease",
      });
      btn.onmouseenter = () => { btn.style.background = primary ? theme.primaryHoverBg : theme.buttonHoverBg; };
      btn.onmouseleave = () => { btn.style.background = primary ? theme.primaryBg : theme.buttonBg; };
      applyFocusRing(btn, theme);
      return btn;
    };
    const confirmBtn = makeChipButton(confirmLabel, true);
    const dismissBtn = makeChipButton(dismissLabel, false);
    let remaining = ms;
    let startedAt = Date.now();
    let paused = false;
    const onFollowupKey = (event) => {
      if (event.key === "Escape") close();
    };
    const close = () => {
      clearTimeout(followupTimer);
      document.removeEventListener("keydown", onFollowupKey, true);
      chip.remove();
      if (followupElement === chip) followupElement = null;
    };
    const schedule = () => {
      clearTimeout(followupTimer);
      startedAt = Date.now();
      followupTimer = setTimeout(close, Math.max(400, remaining));
    };
    const pause = () => {
      if (paused) return;
      paused = true;
      remaining = Math.max(400, remaining - (Date.now() - startedAt));
      clearTimeout(followupTimer);
    };
    const resume = () => {
      if (!paused) return;
      paused = false;
      schedule();
    };
    const closeBtn = document.createElement("button");
    closeBtn.type = "button";
    closeBtn.textContent = "×";
    closeBtn.setAttribute("aria-label", "关闭提示");
    Object.assign(closeBtn.style, {
      padding: "0 4px", border: "none", background: "transparent",
      color: theme.muted, cursor: "pointer", fontSize: "14px", lineHeight: "1", flexShrink: "0",
    });
    closeBtn.onclick = () => close();
    confirmBtn.onclick = () => { close(); onConfirm?.(); };
    dismissBtn.onclick = () => { close(); onDismiss?.(); };
    card.append(confirmBtn, dismissBtn, closeBtn);
    (document.body || document.documentElement).appendChild(chip);
    followupElement = chip;
    card.addEventListener("mouseenter", pause);
    card.addEventListener("mouseleave", resume);
    card.addEventListener("focusin", pause);
    card.addEventListener("focusout", resume);
    document.addEventListener("keydown", onFollowupKey, true);
    if (!reduced) {
      requestAnimationFrame(() => {
        card.style.opacity = "1";
        card.style.transform = "translateY(0)";
      });
    }
    schedule();
  }

  // ==================== FAB 右键菜单 ====================
  let menuElement = null;
  let menuAnchor = null;
  const onMenuOutside = (event) => {
    const path = typeof event.composedPath === "function" ? event.composedPath() : [];
    if (menuElement && !menuElement.contains(event.target) && !path.includes(menuElement)) closeFabMenu();
  };
  const onMenuKey = (event) => {
    if (event.key === "Escape") {
      event.preventDefault();
      closeFabMenu(true);
      return;
    }
    if (!menuElement) return;
    const rows = Array.from(menuElement.shadowRoot?.querySelectorAll("[role='menuitem']") ?? []);
    if (!rows.length) return;
    const active = menuElement.shadowRoot?.activeElement;
    const idx = rows.indexOf(active);
    if (event.key === "ArrowDown" || event.key === "ArrowUp") {
      event.preventDefault();
      const delta = event.key === "ArrowDown" ? 1 : -1;
      rows[(idx + delta + rows.length) % rows.length]?.focus();
    } else if (event.key === "Home" || event.key === "End") {
      event.preventDefault();
      rows[event.key === "Home" ? 0 : rows.length - 1]?.focus();
    }
  };
  function closeFabMenu(restoreFocus = false) {
    const anchorToRestore = menuAnchor;
    menuAnchor = null;
    if (menuElement) { menuElement.remove(); menuElement = null; }
    try {
      document.removeEventListener("pointerdown", onMenuOutside, true);
      document.removeEventListener("keydown", onMenuKey, true);
    } catch {}
    if (restoreFocus && anchorToRestore?.isConnected) {
      try { anchorToRestore.focus({ preventScroll: true }); } catch {}
    }
  }
  /// 在锚点元素上方/下方自适应弹出深浅色菜单。items：[{label, value, checked?}]；
  /// 选中后回调 onPick(value) 并自动关闭。点击外部 / Esc 关闭并归还焦点。
  function showFabMenu(anchor, items, onPick) {
    closeFabMenu();
    const list = (Array.isArray(items) ? items : []).slice(0, 8);
    if (!list.length) return;
    menuAnchor = anchor;
    const theme = overlayTheme(prefersDark());
    const reduced = prefersReducedMotion();
    let anchorRect = { right: 18, top: window.innerHeight - 60, bottom: window.innerHeight - 24 };
    try { anchorRect = anchor.getBoundingClientRect(); } catch {}
    const rightPx = `${Math.max(8, Math.round(window.innerWidth - anchorRect.right))}px`;
    const estHeight = list.length * 32 + 12;
    const openBelow = anchorRect.top < estHeight + 16 && (window.innerHeight - anchorRect.bottom) > anchorRect.top;
    const posStyle = openBelow
      ? { right: rightPx, top: `${Math.max(8, Math.min(window.innerHeight - 60, Math.round(anchorRect.bottom + 8)))}px`, zIndex: "2147483647" }
      : { right: rightPx, bottom: `${Math.max(8, Math.min(window.innerHeight - 24, Math.round(window.innerHeight - anchorRect.top + 8)))}px`, zIndex: "2147483647" };
    const { host: menu, card } = createShadowSurface(
      "maobu-fetch-fab-menu",
      posStyle,
      {
        minWidth: "184px", padding: "5px", borderRadius: "9px",
        background: theme.background, color: theme.text,
        border: theme.border, boxShadow: theme.shadow,
        backdropFilter: "blur(12px) saturate(160%)",
        webkitBackdropFilter: "blur(12px) saturate(160%)",
        display: "flex", flexDirection: "column", gap: "2px",
      },
    );
    card.setAttribute("role", "menu");
    for (const item of list) {
      const row = document.createElement("div");
      row.setAttribute("role", "menuitem");
      row.setAttribute("tabindex", "0");
      Object.assign(row.style, {
        display: "flex", alignItems: "center", justifyContent: "space-between",
        gap: "12px", padding: "6px 10px", borderRadius: "6px", cursor: "pointer",
        color: theme.text, outline: "none",
        transition: reduced ? "none" : "background-color 0.12s ease",
      });
      row.onmouseenter = () => { row.style.background = theme.menuHoverBg; };
      row.onmouseleave = () => { row.style.background = "transparent"; };
      applyFocusRing(row, theme);
      const label = document.createElement("span");
      label.textContent = item.label || "";
      row.appendChild(label);
      if (item.checked) {
        const mark = document.createElement("span");
        mark.textContent = "✓";
        mark.style.color = theme.success;
        mark.style.fontWeight = "600";
        row.appendChild(mark);
      }
      const pick = () => { closeFabMenu(); onPick?.(item.value); };
      row.onclick = pick;
      row.onkeydown = (event) => {
        if (event.key === "Enter" || event.key === " ") { event.preventDefault(); pick(); }
      };
      card.appendChild(row);
    }
    (document.body || document.documentElement).appendChild(menu);
    menuElement = menu;
    try {
      document.addEventListener("pointerdown", onMenuOutside, true);
      document.addEventListener("keydown", onMenuKey, true);
    } catch {}
    const firstRow = card.querySelector("[role='menuitem']");
    try { firstRow?.focus({ preventScroll: true }); } catch {}
  }

  // ==================== 接管确认浮层 ====================
  // auto 模式：倒计时（默认 1.5 秒，可由设置调整为 0–5000）后自动接管；
  //            "本次用浏览器"可打断。秒数实时可见。
  // ask 模式：等待用户在"用猫步下载器 / 用浏览器下载"间选择，20 秒超时放行浏览器。
  // 同一时刻多个下载到达时合并为一个浮层（显示文件数），批量决策。
  // 显式用户决策后弹出"记住选择"轻提示；连续 3 次同决策时升级为学习式建议。
  const AUTO_TAKEOVER_MS = 1500;
  const ASK_TIMEOUT_MS = 20_000;
  const LEARN_THRESHOLD = 3;
  let overlayState = null;

  function createOverlayElement(mode, meta) {
    const dark = prefersDark();
    const theme = overlayTheme(dark);
    const reduced = prefersReducedMotion();
    const { host: overlay, root, card } = createShadowSurface(
      "maobu-fetch-takeover-overlay",
      { top: "16px", right: "16px", zIndex: "2147483647" },
      {
        maxWidth: "328px", minWidth: "256px", padding: "12px 14px", borderRadius: "9px",
        background: theme.background,
        backdropFilter: "blur(12px) saturate(160%)",
        webkitBackdropFilter: "blur(12px) saturate(160%)",
        border: theme.border,
        boxShadow: theme.shadow,
        color: theme.text,
        display: "flex", flexDirection: "column", gap: "8px",
        transition: reduced ? "none" : "opacity 0.18s ease, transform 0.18s ease",
        opacity: reduced ? "1" : "0",
        transform: reduced ? "none" : "translateY(-6px)",
      },
    );
    card.setAttribute("role", "dialog");
    card.setAttribute("aria-label", mode === "ask" ? "下载接管确认" : "正在接管下载");
    if (!reduced) {
      requestAnimationFrame(() => {
        card.style.opacity = "1";
        card.style.transform = "translateY(0)";
      });
    }

    const title = document.createElement("div");
    title.textContent = mode === "ask" ? "用猫步下载器下载这个文件？" : "交给猫步下载器下载";
    Object.assign(title.style, { fontWeight: "600", color: theme.text, fontSize: "13px", display: "flex", gap: "6px", alignItems: "center" });
    const titleIcon = document.createElement("span");
    titleIcon.textContent = fileIconFromName(meta.fileName);
    title.prepend(titleIcon);
    card.appendChild(title);

    const subtitle = document.createElement("div");
    subtitle.className = "maobu-subtitle";
    Object.assign(subtitle.style, {
      color: theme.muted, fontSize: "11px", overflow: "hidden",
      textOverflow: "ellipsis", whiteSpace: "nowrap",
    });
    card.appendChild(subtitle);

    // 倒计时进度条 + 实时秒数文本：让"还有多久自动开始/放行"可见。
    const countdown = document.createElement("div");
    countdown.className = "maobu-countdown";
    Object.assign(countdown.style, { color: theme.muted, fontSize: "11px", textAlign: "right" });
    card.appendChild(countdown);
    const bar = document.createElement("div");
    bar.className = "maobu-bar";
    Object.assign(bar.style, {
      height: "3px", borderRadius: "999px", background: theme.bar, overflow: "hidden",
    });
    const barFill = document.createElement("span");
    barFill.style.display = "block";
    barFill.style.height = "100%";
    barFill.style.width = "100%";
    barFill.style.background = theme.barFill;
    bar.appendChild(barFill);
    card.appendChild(bar);

    const buttonRow = document.createElement("div");
    buttonRow.style.display = "flex";
    buttonRow.style.justifyContent = "flex-end";
    buttonRow.style.gap = "8px";

    const makeButton = (text, className, primary) => {
      const button = document.createElement("button");
      button.type = "button";
      button.textContent = text;
      button.className = className;
      Object.assign(button.style, {
        padding: "5px 12px", borderRadius: "6px", fontSize: "11.5px", fontWeight: primary ? "600" : "500",
        cursor: "pointer", fontFamily: FONT_STACK, outline: "none",
        transition: reduced ? "none" : "background-color 0.14s ease, border-color 0.14s ease",
        border: primary ? theme.primaryBorder : theme.buttonBorder,
        background: primary ? theme.primaryBg : theme.buttonBg,
        color: primary ? theme.primaryText : theme.text,
      });
      button.onmouseenter = () => { button.style.background = primary ? theme.primaryHoverBg : theme.buttonHoverBg; };
      button.onmouseleave = () => { button.style.background = primary ? theme.primaryBg : theme.buttonBg; };
      applyFocusRing(button, theme);
      return button;
    };

    const bypassBtn = makeButton(mode === "ask" ? "用浏览器下载" : "本次用浏览器", "maobu-bypass", false);
    bypassBtn.onclick = () => resolveOverlay(true, "user");
    buttonRow.appendChild(bypassBtn);

    if (mode === "ask") {
      const takeBtn = makeButton("用猫步下载", "maobu-take", true);
      takeBtn.onclick = () => resolveOverlay(false, "user");
      buttonRow.appendChild(takeBtn);
    }
    card.appendChild(buttonRow);

    // Esc 挂到 document，保证焦点离开卡片时依然可取消接管。
    const onOverlayKey = (event) => {
      if (event.key === "Escape") {
        event.preventDefault();
        resolveOverlay(true, "user");
      }
    };
    card.tabIndex = -1;
    card.addEventListener("mouseenter", () => pauseOverlayCountdown());
    card.addEventListener("mouseleave", () => resumeOverlayCountdown());
    card.addEventListener("focusin", () => pauseOverlayCountdown());
    card.addEventListener("focusout", () => resumeOverlayCountdown());
    document.addEventListener("keydown", onOverlayKey, true);
    overlay._maobuCleanup = () => document.removeEventListener("keydown", onOverlayKey, true);
    return { element: overlay, root };
  }

  function updateOverlaySubtitle() {
    if (!overlayState) return;
    const subtitle = overlayState.root.querySelector(".maobu-subtitle");
    if (!subtitle) return;
    const meta = overlayState;
    if (meta.count > 1) {
      subtitle.textContent = `共 ${meta.count} 个文件将被接管`;
      return;
    }
    const parts = [truncate(meta.fileNames[0], 60) || "本次下载将转交桌面端处理"];
    const details = [meta.host, formatSize(meta.sizeBytes)].filter(Boolean);
    if (details.length) parts.push(details.join(" · "));
    subtitle.textContent = parts.join(" · ");
  }

  function startOverlayCountdown(customRemainingMs) {
    if (!overlayState) return;
    const state = overlayState;
    const baseDuration = state.mode === "ask" ? ASK_TIMEOUT_MS
      : Math.max(0, Number(state.delayMs ?? AUTO_TAKEOVER_MS) || AUTO_TAKEOVER_MS);
    const duration = customRemainingMs !== undefined ? Math.max(0, customRemainingMs) : baseDuration;
    state.remainingMs = duration;
    state.startedAt = Date.now();
    state.paused = false;
    const deadline = Date.now() + duration;
    const label = state.root.querySelector(".maobu-countdown");
    const barFill = state.root.querySelector(".maobu-bar > span");
    const reduced = prefersReducedMotion();
    const tick = () => {
      if (overlayState !== state) return;
      const remaining = Math.max(0, deadline - Date.now());
      state.remainingMs = remaining;
      const seconds = Math.ceil(remaining / 1000);
      if (label) {
        label.textContent = state.mode === "ask"
          ? `${seconds} 秒后由浏览器下载`
          : remaining === 0 ? "" : `${seconds} 秒后自动开始`;
      }
      if (reduced && barFill && baseDuration > 0) {
        barFill.style.transition = "none";
        barFill.style.width = `${Math.max(0, Math.min(100, Math.round((remaining / baseDuration) * 100)))}%`;
      }
      if (remaining <= 0) return;
    };
    tick();
    state.tickId = setInterval(tick, 250);
    if (barFill && duration > 0 && !reduced) {
      barFill.style.transition = "none";
      barFill.style.width = `${baseDuration > 0 ? Math.min(100, (duration / baseDuration) * 100) : 100}%`;
      void barFill.offsetWidth; // 强制 reflow，重启动画
      barFill.style.transition = `width ${duration}ms linear`;
      barFill.style.width = "0%";
    }
    state.timeoutId = setTimeout(() => {
      resolveOverlay(state.mode === "ask", "timeout");
    }, duration);
  }

  function pauseOverlayCountdown() {
    if (!overlayState || overlayState.paused) return;
    const state = overlayState;
    state.paused = true;
    state.remainingMs = Math.max(300, (state.remainingMs ?? 0) - (Date.now() - (state.startedAt ?? Date.now())));
    stopOverlayTimers(state);
    const label = state.root.querySelector(".maobu-countdown");
    if (label) label.textContent = "已暂停倒计时";
    const barFill = state.root.querySelector(".maobu-bar > span");
    if (barFill) {
      const computed = getComputedStyle(barFill).width;
      barFill.style.transition = "none";
      barFill.style.width = computed;
    }
  }

  function resumeOverlayCountdown() {
    if (!overlayState || !overlayState.paused) return;
    startOverlayCountdown(overlayState.remainingMs);
  }

  function stopOverlayTimers(state) {
    clearInterval(state.tickId);
    clearTimeout(state.timeoutId);
  }

  function restartOverlayCountdown() {
    if (!overlayState || overlayState.mode === "ask") return;
    stopOverlayTimers(overlayState);
    startOverlayCountdown();
  }

  function resolveOverlay(bypass, source = "timeout") {
    if (!overlayState) return;
    const state = overlayState;
    stopOverlayTimers(state);
    overlayState = null;
    try { state.element._maobuCleanup?.(); } catch {}
    for (const waiter of state.waiters) {
      try { waiter({ bypass }); } catch {}
    }
    state.element.remove();
    if (followupElement) followupElement.style.top = followupTopPx();
    if (source === "user") void maybeFollowupAfterDecision(state.host, bypass);
  }

  function joinOverlay(message, sendResponse) {
    if (overlayState && (!overlayState.element.isConnected || (message.mode === "ask" && overlayState.mode !== "ask"))) {
      resolveOverlay(true, "unavailable");
    }
    if (overlayState && overlayState.element.isConnected) {
      overlayState.waiters.push(sendResponse);
      overlayState.count += 1;
      overlayState.fileNames.push(message.fileName || "");
      updateOverlaySubtitle();
      restartOverlayCountdown();
      return;
    }
    const mode = message.mode === "ask" ? "ask" : "auto";
    const { element, root } = createOverlayElement(mode, { fileName: message.fileName || "" });
    overlayState = {
      mode, count: 1,
      fileNames: [message.fileName || ""],
      host: String(message.host || location.hostname || ""),
      sizeBytes: Number(message.sizeBytes || 0),
      delayMs: Number(message.delayMs ?? AUTO_TAKEOVER_MS),
      waiters: [sendResponse],
      element,
      root,
      timeoutId: 0, tickId: 0,
    };
    (document.body || document.documentElement).appendChild(overlayState.element);
    updateOverlaySubtitle();
    startOverlayCountdown();
    // 默认焦点：auto → 绕过按钮（一键打断）；ask → 主按钮（回车即接管）。
    const focusTarget = overlayState.root.querySelector(mode === "ask" ? ".maobu-take" : ".maobu-bypass");
    focusTarget?.focus({ preventScroll: true });
  }

  // ---- 学习式站点记忆 ----
  // 每次显式决策计数；第 1 次问"记住吗"，达到阈值（3 次）时改问
  // "最近 n 次都…，要记住吗"；用户点"不了"后该站点不再打扰。
  async function maybeFollowupAfterDecision(host, bypass) {
    if (!host) return;
    let counts = {};
    let dismissed = {};
    try {
      const stored = await chrome.storage.local.get(["siteDecisionCounts", "sitePromptDismissed"]);
      counts = stored.siteDecisionCounts || {};
      dismissed = stored.sitePromptDismissed || {};
    } catch { return; }
    const kind = bypass ? "bypass" : "take";
    const hostCounts = counts[host] || { take: 0, bypass: 0 };
    hostCounts[kind] += 1;
    hostCounts[kind === "bypass" ? "take" : "bypass"] = 0; // 反向决策重置计数
    counts[host] = hostCounts;
    try { await chrome.storage.local.set({ siteDecisionCounts: counts }); } catch {}

    if (dismissed[host]) return;
    const n = hostCounts[kind];
    const decisionText = bypass ? "用浏览器下载" : "用猫步下载器下载";
    const isSuggestion = n >= LEARN_THRESHOLD;
    showFollowup({
      text: isSuggestion
        ? `最近 ${n} 次都${decisionText} ${host} 的文件，要记住这个选择吗？`
        : `记住对 ${host} 的选择（${decisionText}）吗？`,
      onConfirm: async () => {
        try {
          const { siteChoices = {} } = await chrome.storage.local.get("siteChoices");
          siteChoices[host] = kind;
          delete counts[host];
          await chrome.storage.local.set({ siteChoices, siteDecisionCounts: counts });
          showBadge("info", `已记住：${host} ${decisionText}`);
        } catch {}
      },
      onDismiss: isSuggestion
        ? async () => {
          dismissed[host] = true;
          try { await chrome.storage.local.set({ sitePromptDismissed: dismissed }); } catch {}
        }
        : null,
    });
  }

  window.MaobuUi = {
    formatSize,
    fileIconFromName,
    prefersDark,
    prefersReducedMotion,
    overlayTheme,
    showBadge,
    showFollowup,
    showFabMenu,
    closeFabMenu,
    handleOverlayMessage: joinOverlay,
  };
})();
