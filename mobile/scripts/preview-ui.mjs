#!/usr/bin/env node
// Local developer preview server for mobile/ui (strictly bound to 127.0.0.1).
// Never modifies mobile/ui source or production APK CSP.
import { createServer } from "node:http";
import { execFile } from "node:child_process";
import { promisify } from "node:util";
import { readFile } from "node:fs/promises";
import { existsSync } from "node:fs";
import { dirname, extname, join, normalize, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const execFileAsync = promisify(execFile);
const __dirname = dirname(fileURLToPath(import.meta.url));
const rootDir = resolve(__dirname, "../..");
const webAssetsDir = join(rootDir, "mobile", "app", "build", "generated", "webAssets");
const appIconSvgPath = join(rootDir, "src-tauri", "icons", "app-icon.svg");
const studioHtmlPath = join(__dirname, "preview-studio.html");
const bridgeJsPath = join(__dirname, "preview-mock-bridge.js");

const MIME = {
  ".html": "text/html;charset=utf-8",
  ".js": "text/javascript;charset=utf-8",
  ".css": "text/css;charset=utf-8",
  ".svg": "image/svg+xml;charset=utf-8",
  ".png": "image/png",
  ".jpg": "image/jpeg",
  ".webp": "image/webp",
  ".json": "application/json;charset=utf-8",
};

const SAMPLE_VIDEO_MP4 = Buffer.from([
  "AAAAIGZ0eXBpc29tAAACAGlzb21pc28yYXZjMW1wNDEAAAMybW9vdgAAAGxtdmhkAAAAAAAAAAAAAAAAAAAD6AAAA+gAAQAA",
  "AQAAAAAAAAAAAAAAAAEAAAAAAAAAAAAAAAAAAAABAAAAAAAAAAAAAAAAAABAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA",
  "AAAAAgAAAl10cmFrAAAAXHRraGQAAAADAAAAAAAAAAAAAAABAAAAAAAAA+gAAAAAAAAAAAAAAAAAAAAAAAEAAAAAAAAAAAAA",
  "AAAAAAABAAAAAAAAAAAAAAAAAABAAAAAACAAAAAYAAAAAAAkZWR0cwAAABxlbHN0AAAAAAAAAAEAAAPoAAAAAAABAAAAAAHV",
  "bWRpYQAAACBtZGhkAAAAAAAAAAAAAAAAAABAAAAAQABVxAAAAAAALWhkbHIAAAAAAAAAAHZpZGUAAAAAAAAAAAAAAABWaWRl",
  "b0hhbmRsZXIAAAABgG1pbmYAAAAUdm1oZAAAAAEAAAAAAAAAAAAAACRkaW5mAAAAHGRyZWYAAAAAAAAAAQAAAAx1cmwgAAAA",
  "AQAAAUBzdGJsAAAAuHN0c2QAAAAAAAAAAQAAAKhhdmMxAAAAAAAAAAEAAAAAAAAAAAAAAAAAAAAAACAAGABIAAAASAAAAAAA",
  "AAABDExhdmMgbGlieDI2NAAAAAAAAAAAAAAAAAAAAAAAAAAAGP//AAAALmF2Y0MBQsAK/+EAF2dCwAraJflwEQAAAwABAAAD",
  "AAgPEiagAQAEaM4PyAAAABBwYXNwAAAAAQAAAAEAAAAUYnRydAAAAAAAABQoAAAAAAAAABhzdHRzAAAAAAAAAAEAAAAEAAAQ",
  "AAAAABRzdHNzAAAAAAAAAAEAAAABAAAAHHN0c2MAAAAAAAAAAQAAAAEAAAAEAAAAAQAAACRzdHN6AAAAAAAAAAAAAAAEAAAC",
  "ZwAAAAoAAAAKAAAACgAAABRzdGNvAAAAAAAAAAEAAANiAAAAYXVkdGEAAABZbWV0YQAAAAAAAAAhaGRscgAAAAAAAAAAbWRp",
  "cmFwcGwAAAAAAAAAAAAAAAAsaWxzdAAAACSpdG9vAAAAHGRhdGEAAAABAAAAAExhdmY2My4xLjEwMAAAAAhmcmVlAAACjW1k",
  "YXQAAAJTBgX//0/cRem95tlIt5Ys2CDZI+7veDI2NCAtIGNvcmUgMTY1IHIzMjIzIDA0ODBjYjAgLSBILjI2NC9NUEVHLTQg",
  "QVZDIGNvZGVjIC0gQ29weWxlZnQgMjAwMy0yMDI1IC0gaHR0cDovL3d3dy52aWRlb2xhbi5vcmcveDI2NC5odG1sIC0gb3B0",
  "aW9uczogY2FiYWM9MCByZWY9MSBkZWJsb2NrPTA6MDowIGFuYWx5c2U9MDowIG1lPWRpYSBzdWJtZT0wIHBzeT0xIHBzeV9y",
  "ZD0xLjAwOjAuMDAgbWl4ZWRfcmVmPTAgbWVfcmFuZ2U9MTYgY2hyb21hX21lPTEgdHJlbGxpcz0wIDh4OGRjdD0wIGNxbT0w",
  "IGRlYWR6b25lPTIxLDExIGZhc3RfcHNraXA9MSBjaHJvbWFfcXBfb2Zmc2V0PTAgdGhyZWFkcz0xIGxvb2thaGVhZF90aHJl",
  "YWRzPTEgc2xpY2VkX3RocmVhZHM9MCBucj0wIGRlY2ltYXRlPTEgaW50ZXJsYWNlZD0wIGJsdXJheV9jb21wYXQ9MCBjb25z",
  "dHJhaW5lZF9pbnRyYT0wIGJmcmFtZXM9MCB3ZWlnaHRwPTAga2V5aW50PTI1MCBrZXlpbnRfbWluPTQgc2NlbmVjdXQ9MCBp",
  "bnRyYV9yZWZyZXNoPTAgcmM9Y3JmIG1idHJlZT0wIGNyZj0yMy4wIHFjb21wPTAuNjAgcXBtaW49MCBxcG1heD02OSBxcHN0",
  "ZXA9NCBpcF9yYXRpbz0xLjQwIGFxPTAAgAAAAAxliIQ6JigACQLJ114AAAAGQZogEKLAAAAABkGaQBCiwAAAAAZBmmAQosA=",
].join(""), "base64");

const POSTER_ALPHA_SVG = `<svg xmlns="http://www.w3.org/2000/svg" width="1200" height="900" viewBox="0 0 1200 900">
  <rect x="110" y="90" width="980" height="720" rx="48" fill="#0866be" fill-opacity="0.16" stroke="#0866be" stroke-width="6"/>
  <circle cx="420" cy="430" r="210" fill="#0866be" fill-opacity="0.86"/>
  <circle cx="710" cy="470" r="180" fill="#177a48" fill-opacity="0.82"/>
  <rect x="490" y="250" width="260" height="260" rx="32" fill="#f59e0b" fill-opacity="0.72"/>
  <text x="600" y="750" text-anchor="middle" font-family="sans-serif" font-size="38" font-weight="600" fill="#1a1d22">Maobu Fetch · 透明通道看图器预览</text>
</svg>`;

const ARCH_POSTER_SVG = `<svg xmlns="http://www.w3.org/2000/svg" width="1200" height="900" viewBox="0 0 1200 900">
  <rect width="1200" height="900" fill="#1d2636"/>
  <rect x="140" y="160" width="380" height="580" rx="14" fill="#324766"/>
  <rect x="570" y="260" width="490" height="480" rx="14" fill="#4f6d9a"/>
  <circle cx="890" cy="180" r="64" fill="#e5b869"/>
  <text x="600" y="835" text-anchor="middle" font-family="sans-serif" font-size="34" fill="#e2e8f0">极简建筑摄影集 · 示例图 02</text>
</svg>`;

const SAMPLE_VTT = Buffer.from("WEBVTT\n\n00:00:00.000 --> 00:00:05.000\n猫步下载器移动端内置影院字幕预览\n", "utf8");

async function buildMobileWeb() {
  const viteBin = join(rootDir, "node_modules", "vite", "bin", "vite.js");
  const config = join(rootDir, "mobile", "ui", "vite.config.ts");
  await execFileAsync(process.execPath, [viteBin, "build", "--config", config], { cwd: rootDir });
}

function safeAssetPath(pathname) {
  const clean = normalize(pathname.replace(/^\/+/, "")).replace(/^(\.\.[/\\])+/, "");
  const full = resolve(webAssetsDir, clean);
  if (!full.startsWith(resolve(webAssetsDir))) return null;
  return full;
}

const server = createServer(async (req, res) => {
  const url = new URL(req.url || "/", "http://127.0.0.1");
  const pathname = url.pathname;

  try {
    if (req.method === "POST" && pathname === "/__rebuild") {
      await buildMobileWeb();
      res.writeHead(200, { "content-type": "application/json;charset=utf-8" }).end(JSON.stringify({ ok: true }));
      return;
    }

    if (pathname === "/favicon.ico" || pathname === "/app-icon.svg") {
      const svg = await readFile(appIconSvgPath, "utf8");
      res.writeHead(200, { "content-type": MIME[".svg"], "cache-control": "no-store" }).end(svg);
      return;
    }

    if (pathname === "/") {
      const html = await readFile(studioHtmlPath, "utf8");
      res.writeHead(200, { "content-type": MIME[".html"], "cache-control": "no-store" }).end(html);
      return;
    }

    if (pathname === "/__preview_bridge.js") {
      const js = await readFile(bridgeJsPath, "utf8");
      res.writeHead(200, { "content-type": MIME[".js"], "cache-control": "no-store" }).end(js);
      return;
    }

    if (pathname === "/app.html" || pathname === "/index.html") {
      const rawHtml = await readFile(join(webAssetsDir, "index.html"), "utf8");
      const injected = rawHtml.replace(
        /<script\s+defer\s+src=/,
        '<script src="./__preview_bridge.js"></script><script defer src='
      );
      res.writeHead(200, { "content-type": MIME[".html"], "cache-control": "no-store" }).end(injected);
      return;
    }

    if (pathname.startsWith("/preview/sub-")) {
      res.writeHead(200, { "content-type": "text/vtt;charset=utf-8", "cache-control": "no-store" }).end(SAMPLE_VTT);
      return;
    }
    if (pathname.startsWith("/preview/vid-") || pathname.startsWith("/preview/aud-")) {
      res.writeHead(200, { "content-type": "video/mp4", "cache-control": "no-store" }).end(SAMPLE_VIDEO_MP4);
      return;
    }
    if (pathname.startsWith("/preview/img-")) {
      const svg = pathname.includes("done-img-2") ? ARCH_POSTER_SVG : POSTER_ALPHA_SVG;
      res.writeHead(200, { "content-type": MIME[".svg"], "cache-control": "no-store" }).end(svg);
      return;
    }

    const assetPath = safeAssetPath(pathname);
    if (assetPath && existsSync(assetPath)) {
      const content = await readFile(assetPath);
      const mime = MIME[extname(assetPath).toLowerCase()] || "application/octet-stream";
      res.writeHead(200, { "content-type": mime, "cache-control": "no-store" }).end(content);
      return;
    }

    res.writeHead(404, { "content-type": "text/plain;charset=utf-8" }).end("Not Found");
  } catch (error) {
    res.writeHead(500, { "content-type": "application/json;charset=utf-8" })
      .end(JSON.stringify({ ok: false, error: error instanceof Error ? error.message : String(error) }));
  }
});

async function listenOnAvailablePort() {
  for (let port = 1428; port <= 1435; port++) {
    try {
      await new Promise((resolveListen, rejectListen) => {
        server.once("error", rejectListen);
        server.listen(port, "127.0.0.1", () => {
          server.off("error", rejectListen);
          resolveListen();
        });
      });
      return port;
    } catch (err) {
      if (err && err.code === "EADDRINUSE") continue;
      throw err;
    }
  }
  throw new Error("端口 1428-1435 均已被占用，请释放其中一个本地端口后重试");
}

console.log("[mobile:preview] 正在构建最新手机端前端资源 (mobile/ui)...");
await buildMobileWeb();
const port = await listenOnAvailablePort();
console.log(`[mobile:preview] 手机端 UI 预览工作台已启动: http://127.0.0.1:${port}/`);
console.log(`[mobile:preview] 纯手机页面直链 (可配合 F12 手机模式): http://127.0.0.1:${port}/app.html`);
