// 无头 Edge 合成器：将多份真实截取的高分辨率界面视图合成克制、规范的 Win11 展示图与 Social Preview。
import fs from "node:fs";
import path from "node:path";

function toDataUri(buf, mime = "image/png") {
  return `data:${mime};base64,${buf.toString("base64")}`;
}

function escapeHtml(text) {
  return String(text || "")
    .replaceAll("&", "&amp;")
    .replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;")
    .replaceAll('"', "&quot;");
}

function baseCanvasStyles(theme) {
  const isDark = theme === "dark";
  return {
    bg: isDark ? "#111419" : "#eef2f6",
    surface: isDark ? "#181c23" : "#ffffff",
    border: isDark ? "rgba(255, 255, 255, 0.11)" : "rgba(15, 23, 42, 0.11)",
    text: isDark ? "#f1f5f9" : "#0f172a",
    muted: isDark ? "#94a3b8" : "#475569",
    chipBg: isDark ? "rgba(255, 255, 255, 0.06)" : "rgba(15, 23, 42, 0.05)",
    shadow: isDark
      ? "0 18px 46px rgba(0, 0, 0, 0.56), 0 2px 8px rgba(0, 0, 0, 0.4)"
      : "0 16px 40px rgba(15, 23, 42, 0.12), 0 2px 8px rgba(15, 23, 42, 0.06)",
    gridLine: isDark ? "rgba(255, 255, 255, 0.035)" : "rgba(15, 23, 42, 0.035)",
  };
}

async function renderHtmlToFile(browser, { html, width, height, scaleFactor = 2, outPath, type = "webp", quality = 90 }) {
  const page = await browser.newPage();
  await page.setViewport({ width, height, deviceScaleFactor: scaleFactor });
  await page.setContent(html, { waitUntil: "load" });
  await page.evaluate(async () => {
    const imgs = Array.from(document.querySelectorAll("img"));
    await Promise.all(imgs.map((img) => (img.complete ? Promise.resolve() : new Promise((r) => { img.onload = r; img.onerror = r; }))));
  });
  await page.screenshot({
    path: outPath,
    type,
    ...(type === "webp" ? { quality } : {}),
  });
  await page.close();
}

export async function composeFramedSingle(browser, { buffer, theme = "light", width = 1320, height = 840, outPath }) {
  const s = baseCanvasStyles(theme);
  const src = toDataUri(buffer);
  const html = `<!doctype html><html><head><meta charset="UTF-8"><style>
    *{box-sizing:border-box;margin:0;padding:0;}
    body{width:${width}px;height:${height}px;background:${s.bg};display:flex;align-items:center;justify-content:center;overflow:hidden;font-family:"Segoe UI Variable","Segoe UI","Microsoft YaHei UI",sans-serif;}
    .frame{width:${width - 40}px;height:${height - 40}px;border-radius:12px;overflow:hidden;border:1px solid ${s.border};box-shadow:${s.shadow};background:${s.surface};display:flex;}
    .frame img{width:100%;height:100%;object-fit:cover;display:block;}
  </style></head><body><div class="frame"><img src="${src}" alt=""></div></body></html>`;
  await renderHtmlToFile(browser, { html, width, height, scaleFactor: 1.5, outPath, type: "webp", quality: 88 });
}

export async function composeSideBySide(browser, {
  leftBuffer,
  rightBuffer,
  leftTitle,
  rightTitle,
  leftFlex = 1,
  rightFlex = 1,
  theme = "light",
  width = 1360,
  height = 760,
  fit = "contain",
  outPath,
}) {
  const s = baseCanvasStyles(theme);
  const leftSrc = toDataUri(leftBuffer);
  const rightSrc = toDataUri(rightBuffer);
  const html = `<!doctype html><html><head><meta charset="UTF-8"><style>
    *{box-sizing:border-box;margin:0;padding:0;}
    body{
      width:${width}px;height:${height}px;
      background:${s.bg};
      background-image:linear-gradient(${s.gridLine} 1px, transparent 1px),linear-gradient(90deg, ${s.gridLine} 1px, transparent 1px);
      background-size:32px 32px;
      display:flex;align-items:stretch;gap:22px;padding:24px;
      font-family:"Segoe UI Variable","Segoe UI","Microsoft YaHei UI",sans-serif;
      color:${s.text};
    }
    .col{display:flex;flex-direction:column;gap:10px;min-width:0;}
    .col-left{flex:${leftFlex};}
    .col-right{flex:${rightFlex};}
    .cap{display:flex;align-items:center;gap:8px;font-size:13px;font-weight:600;color:${s.text};padding:0 2px;letter-spacing:0.01em;}
    .dot{width:7px;height:7px;border-radius:50%;background:#0067c0;flex-shrink:0;}
    .card{
      flex:1;min-height:0;border-radius:12px;overflow:hidden;
      border:1px solid ${s.border};box-shadow:${s.shadow};
      background:${s.surface};display:flex;align-items:center;justify-content:center;
    }
    .card img{width:100%;height:100%;object-fit:${fit};display:block;}
  </style></head><body>
    <div class="col col-left">
      <div class="cap"><span class="dot"></span><span>${escapeHtml(leftTitle)}</span></div>
      <div class="card"><img src="${leftSrc}" alt=""></div>
    </div>
    <div class="col col-right">
      <div class="cap"><span class="dot"></span><span>${escapeHtml(rightTitle)}</span></div>
      <div class="card"><img src="${rightSrc}" alt=""></div>
    </div>
  </body></html>`;
  await renderHtmlToFile(browser, { html, width, height, scaleFactor: 1.5, outPath, type: "webp", quality: 88 });
}

export async function composeDesktopCorner(browser, {
  stripBuffer,
  expandedBuffer,
  completionBuffer,
  theme = "light",
  width = 1280,
  height = 560,
  outPath,
}) {
  const s = baseCanvasStyles(theme);
  const stripSrc = toDataUri(stripBuffer);
  const expandedSrc = toDataUri(expandedBuffer);
  const completionSrc = toDataUri(completionBuffer);
  const desktopSurface = theme === "dark" ? "#161a21" : "#dde4ed";
  const taskbarBg = theme === "dark" ? "rgba(24, 28, 35, 0.94)" : "rgba(245, 247, 250, 0.94)";

  const html = `<!doctype html><html><head><meta charset="UTF-8"><style>
    *{box-sizing:border-box;margin:0;padding:0;}
    body{
      width:${width}px;height:${height}px;
      background:${desktopSurface};
      background-image:linear-gradient(${s.gridLine} 1px, transparent 1px),linear-gradient(90deg, ${s.gridLine} 1px, transparent 1px);
      background-size:36px 36px;
      position:relative;overflow:hidden;
      font-family:"Segoe UI Variable","Segoe UI","Microsoft YaHei UI",sans-serif;
      color:${s.text};
    }
    .scene-grid{
      display:grid;grid-template-columns:1fr 1fr 1.25fr;gap:24px;
      padding:32px 34px 72px;height:100%;align-items:end;
    }
    .panel-col{display:flex;flex-direction:column;align-items:center;gap:12px;}
    .label{
      font-size:12px;font-weight:600;color:${s.muted};
      background:${s.surface};border:1px solid ${s.border};
      padding:4px 10px;border-radius:999px;
    }
    .widget-frame{
      border-radius:10px;overflow:hidden;
      box-shadow:${s.shadow};border:1px solid ${s.border};
      background:transparent;display:inline-flex;
    }
    .widget-strip{width:224px;}
    .widget-expanded{width:224px;}
    .widget-completion{width:352px;}
    .widget-frame img{width:100%;height:auto;display:block;}
    .taskbar{
      position:absolute;left:0;right:0;bottom:0;height:44px;
      background:${taskbarBg};border-top:1px solid ${s.border};
      display:flex;align-items:center;justify-content:space-between;
      padding:0 24px;font-size:12px;color:${s.muted};
    }
    .tb-left{display:flex;align-items:center;gap:10px;font-weight:600;color:${s.text};}
    .tb-pill{padding:3px 10px;border-radius:6px;background:${s.chipBg};border:1px solid ${s.border};font-size:11px;color:${s.muted};}
  </style></head><body>
    <div class="scene-grid">
      <div class="panel-col">
        <span class="label">1. 桌面边缘紧凑条（224×28）</span>
        <div class="widget-frame widget-strip"><img src="${stripSrc}" alt=""></div>
      </div>
      <div class="panel-col">
        <span class="label">2. 悬停展开多任务浮窗（实时控速 / 暂停）</span>
        <div class="widget-frame widget-expanded"><img src="${expandedSrc}" alt=""></div>
      </div>
      <div class="panel-col">
        <span class="label">3. 独立桌面完成提醒卡（直达打开 / 倒计时）</span>
        <div class="widget-frame widget-completion"><img src="${completionSrc}" alt=""></div>
      </div>
    </div>
    <div class="taskbar">
      <div class="tb-left">Windows 11 桌面角落体验 · 置顶不抢焦点</div>
      <div style="display:flex;gap:10px;">
        <span class="tb-pill">进度浮窗：已开启</span>
        <span class="tb-pill">完成提醒：独立桌面窗</span>
        <span class="tb-pill">16:40 · 2026</span>
      </div>
    </div>
  </body></html>`;
  await renderHtmlToFile(browser, { html, width, height, scaleFactor: 1.5, outPath, type: "webp", quality: 90 });
}

export async function composeSocialPreview(browser, { heroDarkBuffer, svgIconPath, appVersion, outPath }) {
  const iconSvgRaw = fs.readFileSync(svgIconPath, "utf8");
  const iconSrc = `data:image/svg+xml;charset=utf-8,${encodeURIComponent(iconSvgRaw)}`;
  const heroSrc = toDataUri(heroDarkBuffer);

  const html = `<!doctype html><html><head><meta charset="UTF-8"><style>
    *{box-sizing:border-box;margin:0;padding:0;}
    body{
      width:1280px;height:640px;
      background:#11141a;
      background-image:linear-gradient(rgba(255,255,255,0.032) 1px, transparent 1px),linear-gradient(90deg, rgba(255,255,255,0.032) 1px, transparent 1px);
      background-size:40px 40px;
      color:#f8fafc;
      font-family:"Segoe UI Variable","Segoe UI","Microsoft YaHei UI",sans-serif;
      display:grid;grid-template-columns:490px 1fr;gap:34px;padding:48px 0 48px 56px;
      overflow:hidden;position:relative;
    }
    .left{display:flex;flex-direction:column;justify-content:center;gap:22px;z-index:2;}
    .brand-row{display:flex;align-items:center;gap:18px;}
    .brand-icon{width:76px;height:76px;border-radius:18px;box-shadow:0 10px 28px rgba(0,0,0,0.45);display:block;}
    .ver-badge{
      display:inline-flex;align-items:center;gap:6px;
      padding:4px 10px;border-radius:6px;
      background:rgba(10,132,255,0.14);border:1px solid rgba(10,132,255,0.35);
      color:#60a5fa;font-size:13px;font-weight:600;width:fit-content;margin-bottom:6px;
    }
    h1{font-size:38px;line-height:1.15;font-weight:700;letter-spacing:-0.015em;color:#ffffff;}
    .en-name{font-size:18px;font-weight:600;color:#94a3b8;margin-top:4px;}
    .desc{font-size:16px;line-height:1.62;color:#cbd5e1;max-width:430px;}
    .tags{display:flex;flex-wrap:wrap;gap:9px;margin-top:4px;}
    .tag{
      font-size:13px;font-weight:500;color:#e2e8f0;
      padding:6px 12px;border-radius:7px;
      background:#1a202c;border:1px solid rgba(255,255,255,0.12);
    }
    .right{display:flex;align-items:center;justify-content:flex-start;position:relative;}
    .shot-card{
      width:860px;height:540px;border-radius:12px 0 0 12px;overflow:hidden;
      border:1px solid rgba(255,255,255,0.14);border-right:none;
      box-shadow:0 24px 60px rgba(0,0,0,0.62);background:#181c23;
    }
    .shot-card img{width:100%;height:100%;object-fit:cover;object-position:left top;display:block;}
  </style></head><body>
    <div class="left">
      <div class="brand-row">
        <img class="brand-icon" src="${iconSrc}" alt="Maobu Fetch">
        <div>
          <div class="ver-badge">v${escapeHtml(appVersion)} · Windows 10/11</div>
          <h1>猫步下载器</h1>
          <div class="en-name">Maobu Fetch</div>
        </div>
      </div>
      <p class="desc">本地优先的高效紧凑型桌面下载管理器。无广告、无遥测、无云端账号，基础安装包不足 7 MB，开箱即用。</p>
      <div class="tags">
        <span class="tag">HTTP 1–32 并发分片</span>
        <span class="tag">Rust librqbit BT/磁力</span>
        <span class="tag">Chrome / Edge MV3 扩展</span>
        <span class="tag">影院播控 · 原生看图</span>
      </div>
    </div>
    <div class="right">
      <div class="shot-card"><img src="${heroSrc}" alt=""></div>
    </div>
  </body></html>`;

  await renderHtmlToFile(browser, {
    html,
    width: 1280,
    height: 640,
    scaleFactor: 1,
    outPath: path.resolve(outPath),
    type: "png",
  });
}
