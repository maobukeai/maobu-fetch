// Exercises the production bundle with an in-memory stand-in for the Android bridge.
import assert from "node:assert/strict";
import { createServer } from "node:http";
import { readFile, mkdir } from "node:fs/promises";
import { existsSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { tmpdir } from "node:os";
import puppeteer from "puppeteer-core";
import { checkTaskTagEditor } from "./task-tag-editor.mjs";
import { getSelectValue, pickSelect, pickSelectByLabel, readSelectOptions } from "./select-helper.mjs";
import { checkLocalSubtitleImport } from "./player-local-subtitles.mjs";
import { checkTaskConnectionDiagnostics } from "./task-connection-diagnostics.mjs";
import { checkWorkspaceLanguage } from "./workspace-language.mjs";
import { checkQueuePlacement } from "./queue-position.mjs";
import { checkTaskLinkParity } from "./task-link-parity.mjs";
import { checkTaskProxy } from "./task-proxy-check.mjs";
import { checkBtTaskFacts } from "./bt-task-facts.mjs";
import { checkBtFileProgress } from "./bt-file-progress.mjs";
import { checkHistoryRedownload } from "./history-redownload.mjs";
import { checkMobileUpgrades } from "./mobile-upgrades.mjs";
import { checkMobileUiOverhaul } from "./mobile-ui-overhaul.mjs";
import { checkMobileRound3Showcase } from "./mobile-round3-showcase.mjs";
import { checkMobileRound4Showcase } from "./mobile-round4-showcase.mjs";
import { checkMobileRound5RemediationAudit } from "./mobile-round5-remediation-audit.mjs";

const assets = process.env.MAOBU_TEST_ANDROID_WEB_ASSETS
  || fileURLToPath(new URL("../app/build/generated/webAssets/", import.meta.url));
const chrome = [process.env.CHROME_PATH, "C:/Program Files/Google/Chrome/Application/chrome.exe",
  "C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe"].find(p => p && existsSync(p));
assert(chrome, "Set CHROME_PATH to an installed browser.");

// 32x24 solid blue PNG for same-origin preview / thumbnail verification under strict CSP.
const samplePng = Buffer.from(
  "iVBORw0KGgoAAAANSUhEUgAAACAAAAAYCAYAAACbU/80AAAAQElEQVR42u3NQQ0AAAgEIHXXP7M1gQ0k2T1mZk1QVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVX1Bw7sAQK/Y3q3AAAAAElFTkSuQmCC",
  "base64"
);
// A one-second 32x24 synthetic H.264 clip for the HTML5 playback fallback.
const sampleVideo = Buffer.from([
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
const sampleVtt = Buffer.from("WEBVTT\n\n00:00:00.000 --> 00:00:05.000\n猫步下载器移动端字幕测试\n", "utf8");

const server = createServer(async (req, res) => {
  const pathname = new URL(req.url, "http://localhost").pathname;
  if (pathname === "/preview/img-done-img") {
    res.writeHead(200, { "content-type": "image/svg+xml", "cache-control": "no-store" })
      .end('<svg xmlns="http://www.w3.org/2000/svg" width="1600" height="1200"><rect width="1600" height="1200" fill="#426da9"/></svg>');
    return;
  }
  if (pathname.startsWith("/preview/img-") || /^\/local-image\/picked-photo-[123]$/.test(pathname)) {
    res.writeHead(200, { "content-type": "image/png", "cache-control": "no-store" }).end(samplePng); return;
  }
  if (pathname.startsWith("/preview/sub-")) {
    res.writeHead(200, { "content-type": "text/vtt;charset=utf-8", "cache-control": "no-store" }).end(sampleVtt); return;
  }
  if (pathname.startsWith("/preview/vid-")) {
    res.writeHead(200, { "content-type": "video/mp4", "cache-control": "no-store" }).end(sampleVideo); return;
  }
  if (!/^\/(?:index\.html|assets\/[\w.-]+)?$/.test(pathname)) { res.writeHead(404).end(); return; }
  try {
    const body = await readFile(join(assets, pathname === "/" ? "index.html" : pathname.slice(1)));
    const mime = pathname.endsWith(".js") ? "text/javascript" : pathname.endsWith(".css") ? "text/css" : pathname.endsWith(".svg") ? "image/svg+xml" : "text/html";
    res.writeHead(200, { "content-type": mime + ";charset=utf-8" }).end(body);
  } catch { res.writeHead(404).end(); }
});
await new Promise(r => server.listen(0, "127.0.0.1", r));
const browser = await puppeteer.launch({ headless: true, executablePath: chrome });
const out = process.env.MAOBU_SCREENSHOT_DIR || join(tmpdir(), "maobu-mobile-ui");
await mkdir(out, { recursive: true });

try {
  const page = await browser.newPage(), exceptions = [];
  page.on("pageerror", error => exceptions.push(error.message));
  await page.evaluateOnNewDocument(() => {
    // Android 8 can ship a WebView without either of these newer built-ins.
    delete Object.fromEntries;
    delete Array.prototype.flatMap;
    const settings = {
      language: sessionStorage.getItem("maobu-fixture-language") || "zh-CN",
      concurrent_downloads: 3, connections_per_download: 8, speed_limit_kbps: 0,
      default_collision_policy: "rename", bt_seed_enabled: false, bt_upload_limit_kbps: 0,
      bt_dht_enabled: true, bt_pex_enabled: true, bt_listen_port: 0,
      default_retry_max: 5, default_retry_base_ms: 1000, default_retry_max_ms: 30000,
      default_retry_policy: { connection_timeout_secs: 60, task_timeout_secs: null, max_retries: 5,
        backoff: "exponential", initial_backoff_ms: 1000, max_backoff_ms: 30000 },
      completion_sound_enabled: true,
      live_remux_mp4: true,
      metered_auto_pause: true, proxy_mode: "system", proxy_url: "", proxy_username: "",
      proxy_has_password: true, bt_tracker_subscribe_url: "",
    };
    let dirConfig = {
      mode: "default_downloads", label: "Download/MaobuFetch", treeUri: "",
      autoSaveOnComplete: true, autoCategorySubfolder: false,
    };
    let categoryRules = [
      { id: "cat-video", name: "视频归档", rule_type: "ext", pattern: "mp4,mkv,mov,flv,webm", target_directory: "视频", enabled: true, priority: 10 },
      { id: "cat-image", name: "图片归档", rule_type: "ext", pattern: "jpg,jpeg,png,webp,gif", target_directory: "图片", enabled: true, priority: 20 },
    ];
    let taskTemplates = [
      { id: "tpl-fast", name: "高速 16 路", connections: 16, speed_limit_kbps: 0, collision_policy: "rename" },
      { id: "tpl-lite", name: "省流 2 路", connections: 2, speed_limit_kbps: 1024, collision_policy: "rename" },
    ];
    let domainTemplates = [];
    let platformNamingTemplates = [{ id: "twitter-default", platform: "twitter", template: "{title}_{id}", enabled: true, is_builtin: true }];
    window.settingsRestoreCalls = [];
    window.settingsExportCalls = [];
    window.backupDocuments = [];
    window.taskListCalls = [];
    window.downloadCacheClearCalls = [];
    let downloadCacheRevision = 0;
    window.taskListDocuments = [];
    window.pickProtectedFixture = false;
    window.seedPrivateBackupTemplate = () => {
      taskTemplates.push({ id: "tpl-private-fixture", name: "本地模板", connections: 4, speed_limit_kbps: 128,
        collision_policy: "rename", save_dir_uri: "content://fixture/private", save_dir_label: "private fixture",
        headers: { Authorization: "synthetic-local-only" } });
    };
    window.mobileBackupState = () => ({ taskTemplates, mobilePrefs, clipboardEnabled: enabled });
    const mobilePrefs = { media_quality_max: 0, theme_mode: "system" };
    let extractor = { installed: true, version: "2026.11.23", size_bytes: 3186416, total_bytes: 3186416 };
    let tags = [
      { id: "tag-work", name: "工作资料", color: "#0866be" },
      { id: "tag-media", name: "精选影音", color: "#177a48" },
    ];
    const taskTagsMap = { "http-seg": [tags[0]], "done-vid": [tags[1]] };
    window.taskTagEditorCalls = [];
    const verified = { app_version: "0.10.29", tool_version: "builtin", sample: "公开视频 BV1Sp4y1n7hn 实测通过", scope: "download", result: "passed" };
    const metaVerified = { app_version: "0.10.29", tool_version: "builtin", sample: "公开元数据解析通过", scope: "metadata", result: "passed" };
    let compatList = [
      { platform: "bilibili", level: "verified", notes: "支持多 P、番剧与 FLV/HLS 直播录制", verification: verified, last_tested_at: "2026-11-29" },
      { platform: "douyin", level: "experimental", notes: "支持无水印视频、图集与直播录制", verification: metaVerified, last_tested_at: "2026-11-29" },
      { platform: "telegram", level: "verified", notes: "公开消息、频道按日期查找与多客户端分享导入", verification: verified, last_tested_at: "2026-11-29" },
      { platform: "youtube", level: "experimental", notes: "支持增强解析组件按需获取高画质", verification: metaVerified, last_tested_at: "2026-11-29" },
      { platform: "baidupan", level: "experimental", notes: "百度网盘分享解析与登录态直链", verification: null, last_tested_at: "" },
      { platform: "quark", level: "experimental", notes: "夸克网盘分享文件高速直链", verification: null, last_tested_at: "" },
    ];
    let updatePrefs = { auto_check_update: true, last_check_at: Date.now() - 3600_000 };
    const updateSha = "a1b2c3d4e5f60718293a4b5c6d7e8f90a1b2c3d4e5f60718293a4b5c6d7e8f90";
    let siteSessions = [
      { key: "douyin", name: "抖音", category: "media", host: "www.douyin.com", logged_in: true },
      { key: "bilibili", name: "哔哩哔哩", category: "media", host: "www.bilibili.com", logged_in: true },
      { key: "twitter", name: "X / Twitter", category: "media", host: "x.com", logged_in: false },
      { key: "baidupan", name: "百度网盘", category: "drive", host: "pan.baidu.com", logged_in: true },
      { key: "quark", name: "夸克网盘", category: "drive", host: "pan.quark.cn", logged_in: false },
    ];
    let cleanupRules = [
      { id: "builtin-brackets", name: "去除常见网站前缀", pattern: "^\\[[^\\]]+\\]\\s*", replacement: "", enabled: true, priority: 10 },
      { id: "custom-promo", name: "去除广告水印", pattern: "_广告后缀", replacement: "", enabled: true, priority: 50 },
    ];
    let savedViews = [];
    window.lastCall = null; window.mediaCalls = []; window.telegramCalls = []; window.quarkSaveCalls = [];
    window.taskAddCalls = []; window.frameCalls = []; window.composerPrecheckCalls = []; window.composerDuplicateCalls = [];
    let composerHistory = [];
    window.copiedTexts = []; window.releasedPreviews = []; window.batchCalls = []; window.phase4Calls = []; let enabled = true;
    window.selectionActionCalls = [];
    window.refreshUrlCalls = [];
    window.httpPreviewCalls = [];
    window.scheduledStartCalls = [];

    window.Maobu = {
      request: (id, name, args) => {
        window.lastCall = { name, args: JSON.parse(args) };
        const a = window.lastCall.args;
        if (a.id === "bt-completed-ui") (window.completedBtCalls ||= []).push({ name, args: a });
        if (a.id === "http-preview-ui") window.httpPreviewCalls.push({ name, args: a });
        const ok = value => queueMicrotask(() => window.maobuReply(id, { ok: true, value }));
        const fail = msg => queueMicrotask(() => window.maobuReply(id, { ok: false, error: msg }));
        if (name === "page_extract_links") {
          window.webpageLinkRequest = a;
          ok({ truncated: true, links: ["https://files.example.org/archive).zip?ticket=alpha!",
            "https://files.example.org/manual.pdf", "data:text/plain,broken", "https://t.me/restricted.pdf"] });
          return;
        }
        if (name === "page_filter_links") {
          try {
            const expression = new RegExp(a.pattern, "i");
            const matching = [];
            a.subjects.forEach((subject, index) => { if (expression.test(subject)) matching.push(index); });
            ok(matching);
          } catch { fail("正则表达式无效或过于复杂，请检查语法"); }
          return;
        }
        if (name === "task_open_source") {
          if (window.sourceBrowserUnavailable) fail("没有可用的浏览器，请安装或启用浏览器后重试");
          else ok(true);
          return;
        }
        if (name === "task_refresh_url" || (name === "task_action" && a.action === "resume")) {
          window.refreshUrlCalls.push({ name, args: a });
        }
        if (name.startsWith("media_") && name !== "media_thumb" && name !== "media_subtitles") window.mediaCalls.push({ name, ...a });
        if (name === "copy_text") { window.copiedTexts.push(a); ok(true); return; }
        if (name === "task_add") { window.taskAddCalls.push(a); ok({ id: "fixture-task" }); return; }
        if (name === "composer_duplicate_check") {
          window.composerDuplicateCalls.push(a);
          ok(a.url.endsWith("/existing-composer-file.zip") ? [
            { conflict_type: "duplicate-url", existing_task_id: "http-seg", existing_task_label: "本机文件样本" },
          ] : []);
          return;
        }
        if (name === "composer_history_remember") {
          if (!new URL(a.url).search && !new URL(a.url).hash) {
            composerHistory = [{ url: a.url, last_used: Date.now() }, ...composerHistory.filter(item => item.url !== a.url)];
          }
          ok(null); return;
        }
        if (name === "composer_history_list") { ok(composerHistory); return; }
        if (name === "composer_history_clear") { composerHistory = []; ok(null); return; }
        if (name === "settings_save") {
          if (a.language && window.failLanguageSave) { fail("界面语言暂时无法保存"); return; }
          if (a.language) sessionStorage.setItem("maobu-fixture-language", a.language);
          Object.assign(settings, a);
          window.lastSavedSettings = { ...a };
          window.maobuEvents([{ name: "settings-updated", payload: { ...settings } }]);
          ok(null); return;
        }
        if (name === "open") {
          (window.fileOpenCalls ||= []).push(a);
          if (window.failFileOpen) fail("没有可打开此文件的应用");
          else ok(true);
          return;
        }
        if (name === "notification_access") {
          window.notificationAccessReads = (window.notificationAccessReads ?? 0) + 1;
          ok({ ...(window.notificationAccess ?? { appEnabled: true, completed: "not_created", failed: "not_created" }) }); return;
        }
        if (name === "notification_settings_open") {
          (window.notificationSettingsCalls ||= []).push(a);
          ok(true); return;
        }
        if (name === "mobile_prefs_get") { ok({ ...mobilePrefs }); return; }
        if (name === "mobile_prefs_set") {
          if ("media_quality_max" in a) mobilePrefs.media_quality_max = Number(a.media_quality_max) || 0;
          if ("theme_mode" in a) mobilePrefs.theme_mode = a.theme_mode;
          if ("default_completion_action" in a) mobilePrefs.default_completion_action = a.default_completion_action;
          ok({ ...mobilePrefs }); return;
        }
        if (name === "app_info") {
          ok({
            version: "0.10.29", core_version: "0.10.29", version_code: 1029, abi: "arm64-v8a",
            supported_abis: ["arm64-v8a"], android_sdk: 35,
            engines: ["Rust HTTP Range", "librqbit BT", "原生混流"],
            used_bytes: 134217728, available_bytes: 25769803776, file_count: 6,
            total_tasks: 14, completed_tasks: 12, total_downloaded_bytes: 2147483648,
          }); return;
        }
        if (name === "update_prefs_get") { ok({ ...updatePrefs }); return; }
        if (name === "update_prefs_set") {
          updatePrefs = { ...updatePrefs, auto_check_update: a.auto_check_update !== false };
          window.phase4Calls.push({ name, ...a });
          ok({ ...updatePrefs }); return;
        }
        if (name === "app_check_update") {
          updatePrefs.last_check_at = Date.now();
          ok({
            current_version: "0.10.29", has_update: true, abi: "arm64-v8a", checked_at: updatePrefs.last_check_at,
            latest: {
              version: "0.10.30", release_date: "2026-12-01",
              release_notes: "- 真机状态栏物理安全区根治\n- 手机端同源自动更新与独立关于页\n- 全量 15 平台双端适配加固",
              html_url: "https://github.com/maobukeai/maobu-fetch/releases/tag/v0.10.30",
              sha256: updateSha,
            },
            selected_apk: {
              name: "maobu-fetch-android-v0.10.30-arm64-v8a.apk",
              download_url: "https://github.com/maobukeai/maobu-fetch/releases/download/v0.10.30/maobu-fetch-android-v0.10.30-arm64-v8a.apk",
              size_bytes: 38654705, sha256: updateSha, abi: "arm64-v8a",
            },
          }); return;
        }
        if (name === "app_update_download") {
          window.phase4Calls.push({ name, ...a });
          if (window.failUpdateChecksum) {
            fail("安装包 SHA-256 校验失败，已自动清理损坏文件");
            return;
          }
          setTimeout(() => window.maobuEvents([{ name: "update-progress", payload: { kind: "app", downloaded: 19327352, total: 38654705, percent: 50, stage: "downloading" } }]), 15);
          setTimeout(() => window.maobuEvents([{ name: "update-progress", payload: { kind: "app", downloaded: 38654705, total: 38654705, percent: 100, stage: "verifying" } }]), 35);
          setTimeout(() => ok({ path: "/downloads/updates/maobu-fetch-android-v0.10.30-arm64-v8a.apk", version: "0.10.30", size: 38654705, sha256: updateSha }), 55);
          return;
        }
        if (name === "app_install_apk") {
          window.phase4Calls.push({ name, ...a });
          ok({ started: true, needs_permission: false, message: "已调起 Android 系统安装器" }); return;
        }
        if (name === "diagnostics_export_recent") {
          window.phase4Calls.push({ name, args: a });
          window.finishDiagnosticsExport = (result, error) => error ? fail(error) : ok(result);
          return;
        }
        if (name === "open_external_url") { window.phase4Calls.push({ name, ...a }); ok(true); return; }
        if (name === "site_sessions_list") { ok(siteSessions.map(s => ({ ...s }))); return; }
        if (name === "platform_naming_list") {
          ok({ platforms: [{ id: "twitter", label: "Twitter/X" }], items: platformNamingTemplates }); return;
        }
        if (name === "platform_naming_preview") {
          window.phase4Calls.push({ name, ...a }); ok("twitter_作品标题_1234567890.mp4"); return;
        }
        if (name === "platform_naming_save") {
          window.phase4Calls.push({ name, ...a });
          const item = { ...a, id: a.id || "browser-naming-template" };
          platformNamingTemplates = [item, ...platformNamingTemplates.filter(row => row.id !== item.id)]; ok(item); return;
        }
        if (name === "platform_naming_delete") {
          platformNamingTemplates = platformNamingTemplates.filter(row => row.id !== a.id); ok(null); return;
        }
        if (name === "site_session_open") { window.phase4Calls.push({ name, ...a }); ok(siteSessions.map(s => ({ ...s }))); return; }
        if (name === "site_session_clear") {
          window.phase4Calls.push({ name, ...a });
          if (a.all) siteSessions = siteSessions.map(s => ({ ...s, logged_in: false }));
          else if (a.key) siteSessions = siteSessions.map(s => s.key === a.key ? { ...s, logged_in: false } : s);
          ok({ cleared: true, sites: siteSessions.map(s => ({ ...s })) }); return;
        }
        if (name === "cleanup_rules_list") { ok(cleanupRules.map(r => ({ ...r }))); return; }
        if (name === "cleanup_rule_save") {
          window.phase4Calls.push({ name, ...a });
          const idx = cleanupRules.findIndex(r => r.id === a.id);
          if (idx >= 0) cleanupRules[idx] = { ...cleanupRules[idx], ...a };
          else cleanupRules = [...cleanupRules, { ...a, id: a.id || "rule-" + (cleanupRules.length + 1) }];
          ok(a); return;
        }
        if (name === "cleanup_rule_delete") {
          window.phase4Calls.push({ name, ...a });
          cleanupRules = cleanupRules.filter(r => r.id !== a.id);
          ok(true); return;
        }
        if (name === "saved_views_list") { ok(savedViews.map(v => ({ ...v }))); return; }
        if (name === "saved_view_save") {
          window.phase4Calls.push({ name, ...a });
          const item = { id: a.id || "view-" + (savedViews.length + 1), name: a.name, filter: a.filter };
          savedViews = [...savedViews.filter(v => v.id !== item.id), item];
          ok(item); return;
        }
        if (name === "saved_view_delete") {
          window.phase4Calls.push({ name, ...a });
          savedViews = savedViews.filter(v => v.id !== a.id);
          ok(true); return;
        }
        if (name === "task_wait_reason") {
          if (a.id !== "queue-normal") { ok({ kind: "not-waiting" }); return; }
          window.queueReasonCalls = (window.queueReasonCalls || 0) + 1;
          ok(window.queueReason || { kind: "queued-behind", ahead_count: 2 }); return;
        }
        if (name === "task_history_output_available") {
          (window.historyOutputChecks ||= []).push(a);
          ok(a.id === "history-retained"); return;
        }
        if (name === "task_completion_action_get") { ok(window.taskCompletionActions?.[a.id] || "none"); return; }
        if (name === "task_completion_action_set") {
          window.taskCompletionActions ||= {};
          window.taskCompletionActions[a.id] = a.action;
          ok(a.action); return;
        }
        if (name === "task_proxy_test") {
          window.phase4Calls.push({ name, ...a });
          const complete = () => ok({ success: true, latency_ms: 38, exit_ip: "203.0.113.55" });
          if (window.deferTaskProxyResult) {
            window.deferTaskProxyResult = false;
            window.finishTaskProxyProbe = complete;
          } else complete();
          return;
        }
        if (name === "task_update_advanced") {
          window.phase4Calls.push({ name, ...a });
          const task = window.queueFixtures?.find(row => row.id === a.id);
          if (task && typeof a.priority === "number") {
            task.priority = a.priority;
            window.maobuEvents([{ name: "task-updated", payload: { task: { ...task } } }]);
          }
          ok({ id: a.id, ...a }); return;
        }
        if (name === "dir_get") { ok({ ...dirConfig }); return; }
        if (name === "dir_pick") {
          dirConfig = { ...dirConfig, mode: "saf_tree", label: "Documents/MyDownloads", treeUri: "content://tree/my-downloads" };
          window.phase4Calls.push({ name }); ok({ ...dirConfig }); return;
        }
        if (name === "dir_pick_for_task") {
          window.phase4Calls.push({ name }); ok({ treeUri: "content://tree/task-dir", label: "Download/SpecialFolder" }); return;
        }
        if (name === "dir_reset") {
          dirConfig = { ...dirConfig, mode: "default_downloads", label: "Download/MaobuFetch", treeUri: "" };
          window.phase4Calls.push({ name }); ok({ ...dirConfig }); return;
        }
        if (name === "dir_open") { window.phase4Calls.push({ name }); ok(true); return; }
        if (name === "dir_set_auto_save") {
          if ("autoSaveOnComplete" in a) dirConfig.autoSaveOnComplete = Boolean(a.autoSaveOnComplete);
          if ("autoCategorySubfolder" in a) dirConfig.autoCategorySubfolder = Boolean(a.autoCategorySubfolder);
          window.phase4Calls.push({ name, ...a }); ok({ ...dirConfig }); return;
        }
        if (name === "share_file") { window.phase4Calls.push({ name, ...a }); ok(true); return; }
        if (name === "tasks_export_links") {
          window.phase4Calls.push({ name, ...a });
          const known = new Map([
            ["http-seg", "https://mirror.example.org/linux.iso"],
            ["done-vid", "https://media.example.org/city-4k.mp4"],
          ]);
          if (window.linkParityFixture) known.set(window.linkParityFixture.id, window.linkParityFixture.original);
          const links = [...new Set(a.ids ? a.ids.map(id => known.get(id)).filter(Boolean) : known.values())];
          ok({ count: links.length, text: links.join("\n") }); return;
        }
        if (name === "task_start_scheduled_now") {
          window.scheduledStartCalls.push(a);
          if (Array.isArray(window.scheduledBatchFixtures)) {
            const idx = window.scheduledBatchFixtures.findIndex(item => item.id === a.id);
            if (idx >= 0) {
              const next = { ...window.scheduledBatchFixtures[idx], status: "queued", scheduled_at: null };
              window.scheduledBatchFixtures[idx] = next;
              window.maobuEvents([{ name: "task-updated", payload: { task: next } }]);
              ok(null); return;
            }
          }
        }
        if (a.id === "sched-1" && window.scheduledFixture && (name === "task_action" || name === "task_start_scheduled_now")) {
          if (name === "task_start_scheduled_now" && window.failStartScheduled) {
            window.failStartScheduled = false;
            fail("任务的计划已变化，请返回计划列表查看最新状态"); return;
          }
          const task = window.scheduledFixture;
          if (name === "task_start_scheduled_now") window.scheduledFixture = { ...task, status: "queued", scheduled_at: null };
          else window.scheduledFixture = { ...task, status: a.action === "pause" ? "paused" : "scheduled" };
          window.maobuEvents([{ name: "task-updated", payload: { task: window.scheduledFixture } }]);
          ok(null); return;
        }
        if (name === "task_action" && a.id.startsWith("recovery-ui-")) {
          window.recoveryActions.push(a);
          if (window.failNextRecovery) { window.failNextRecovery = false; fail("测试任务无法开始重新下载"); }
          else ok(null);
          return;
        }
        if (name === "task_action" && window.selectionActionTest) {
          window.selectionActionCalls.push(a);
          if (a.id === "http-seg") fail("测试任务暂时无法暂停");
          else ok(true);
          return;
        }
        if (name === "queue_reorder") {
          if (a.anchor_id && window.onQueueAnchorReorder) { window.onQueueAnchorReorder(a, ok); return; }
          window.lastQueueReorder = a;
          const ids = ['queue-high', 'queue-scheduled', 'queue-normal', 'queue-low'];
          window.maobuEvents([{ name: 'queue-updated', payload: ids }]);
          ok(ids); return;
        }
        if (name === "queue_priority_batch") {
          window.lastQueuePriority = a;
          const updates = window.queueFixtures.filter(row => a.ids.includes(row.id)).map((row, index) => ({
            id: row.id, priority: 1000, queue_position: 10 + index,
          }));
          window.maobuEvents([{ name: 'queue-priority-updated', payload: updates }]);
          ok({ affected: updates.length, skipped: a.ids.length - updates.length });
          return;
        }
        if (name === "task_archive" && window.queueFixtures) {
          window.lastArchived = a;
          const task = window.queueFixtures.find(row => row.id === a.id);
          if (!task) { fail('任务不存在'); return; }
          window.maobuEvents([{ name: 'task-updated', payload: { task: { ...task, status: 'cancelled', completed_at: Date.now() } } }]);
          ok(null); return;
        }
        if (name === "category_rules_list") { ok(categoryRules.map(r => ({ ...r }))); return; }
        if (name === "category_rule_save") {
          window.phase4Calls.push({ name, ...a });
          const idx = categoryRules.findIndex(r => r.id === a.id);
          if (idx >= 0) categoryRules[idx] = { ...categoryRules[idx], ...a };
          else categoryRules = [...categoryRules, { ...a, id: a.id || "cat-" + (categoryRules.length + 1) }];
          ok(a); return;
        }
        if (name === "category_rule_delete") { categoryRules = categoryRules.filter(r => r.id !== a.id); ok(true); return; }
        if (name === "task_templates_list") { ok(taskTemplates.map(t => ({ ...t }))); return; }
        if (name === "task_template_save") {
          window.phase4Calls.push({ name, ...a });
          const idx = taskTemplates.findIndex(t => t.id === a.id);
          if (idx >= 0) taskTemplates[idx] = { ...taskTemplates[idx], ...a };
          else taskTemplates = [...taskTemplates, { ...a, id: a.id || "tpl-" + (taskTemplates.length + 1) }];
          ok(a); return;
        }
        if (name === "task_template_delete") { taskTemplates = taskTemplates.filter(t => t.id !== a.id); ok(true); return; }
        if (name === "native_player_load") {
          if (window.mockNativePlayer || a.id === "bt-completed-ui") {
            ok({ ok: true, durationMs: 185000, width: 1280, height: 720, backend: "android-media-player" });
          } else {
            fail("Desktop Playwright mock falls back to HTML5 video");
          }
          return;
        }
        if (name === "pick_local_videos" || name === "native_player_load_local" || name === "release_local_videos") {
          (window.localVideoCalls ||= []).push({ name, args: a });
          if (name === "pick_local_videos") ok(window.localVideoSelections?.shift() ?? null);
          else if (name === "native_player_load_local") {
            const rate = a.rate === 3 && window.mockReject3x ? 1 : a.rate;
            window.mockEffectiveRate = rate;
            ok({ ok: true, durationMs: window.mockLocalVideoDurationMs ?? 8000, width: 640, height: 360, rate });
          }
          else ok(true);
          return;
        }
        if (name === "pick_local_images" || name === "release_local_images") {
          (window.localImageCalls ||= []).push({ name, args: a });
          ok(name === "pick_local_images" ? window.localImageSelections?.shift() ?? null : true);
          return;
        }
        if (name === "pick_local_subtitle") {
          (window.localSubtitleCalls ||= []).push(a);
          ok(window.localSubtitleSelections?.shift() ?? null);
          return;
        }
        if (name === "native_player_load_bt") {
          window.lastBtPreview = a;
          fail("播放位置的 BT 分片尚未校验，请稍后重试"); return;
        }
        if (name === "http_preview_available") { ok(window.mockHttpPreviewAvailable === true); return; }
        if (name === "native_player_load_http") {
          if (window.mockHttpPreviewError) fail("该播放位置的数据未下载，请稍后重试");
          else ok({ ok: true, durationMs: 185000, width: 1280, height: 720 });
          return;
        }
        if (name === "native_player_tracks") {
          ok({ tracks: window.mockPlayerTracks || [
            { index: 1, kind: "audio", language: "zh", label: "中文音轨 (AAC)", selected: true },
            { index: 2, kind: "audio", language: "en", label: "English (AAC)", selected: false },
            { index: 3, kind: "subtitle", language: "zh", label: "内封中文字幕", selected: false },
          ] }); return;
        }
        if (name === "native_player_select_track") {
          window.phase4Calls.push({ name, ...a });
          const list = window.mockPlayerTracks || [
            { index: 1, kind: "audio", language: "zh", label: "中文音轨 (AAC)", selected: true },
            { index: 2, kind: "audio", language: "en", label: "English (AAC)", selected: false },
            { index: 3, kind: "subtitle", language: "zh", label: "内封中文字幕", selected: false },
          ];
          const picked = list.find(x => x.index === a.index);
          window.mockPlayerTracks = list.map(x => picked && x.kind === picked.kind ? { ...x, selected: x.index === a.index } : x);
          ok({ ok: true, tracks: window.mockPlayerTracks }); return;
        }
        if (name === "native_player_enter_pip") { window.phase4Calls.push({ name }); ok({ ok: true, active: true }); return; }
        if (name === "native_player_save_frame") {
          window.frameCalls.push(a); ok({ saved: true, name: "fixture-frame.png" }); return;
        }
        if (name === "native_player_copy_frame") {
          (window.frameCopyCalls ||= []).push(a);
          if (window.failFrameCopy) { window.failFrameCopy = false; fail("无法复制当前画面，请保持播放器打开后重试"); }
          else ok(true);
          return;
        }
        if (name === "native_player_seek") { (window.nativePlayerSeeks ||= []).push(a.ms); ok(true); return; }
        if (name === "native_player_set_rate") {
          const accepted = a.rate !== 3 || !window.mockReject3x;
          if (accepted) window.mockEffectiveRate = a.rate;
          (window.nativeRateCalls ||= []).push(a.rate);
          ok({ ok: accepted, rate: window.mockEffectiveRate ?? 1 });
          return;
        }
        if (name.startsWith("native_player_")) { ok(true); return; }
        if (name === "extractor_status") { ok({ ...extractor }); return; }
        if (name === "extractor_clear") {
          const cleared = extractor.total_bytes;
          extractor = { installed: false, version: "", size_bytes: 0, total_bytes: 0 };
          ok({ cleared_bytes: cleared, installed: false }); return;
        }
        if (name === "storage_info") { ok({ used_bytes: 134217728, file_count: 6, available_bytes: 25769803776 }); return; }
        if (name === "tags_list") { ok([...tags]); return; }
        if (name === "task_tags_map") { ok({ ...taskTagsMap }); return; }
        if (name === "tag_create") {
          window.taskTagEditorCalls.push({ name, args: a });
          if (tags.some(tag => tag.name === a.name)) { fail("标签名称已存在"); return; }
          const item = { id: "tag-" + (tags.length + 1), name: a.name, color: a.color || "#0866be" };
          tags = [...tags, item]; ok(item); return;
        }
        if (name === "tag_update") {
          const existing = tags.find(tag => tag.id === a.id);
          if (!existing) { fail("标签不存在"); return; }
          Object.assign(existing, { name: a.name, color: a.color });
          window.updatedTag = { ...existing };
          ok(null); return;
        }
        if (name === "tag_delete") { tags = tags.filter(t => t.id !== a.id); ok(null); return; }
        if (name === "task_set_tags") {
          window.taskTagEditorCalls.push({ name, args: a });
          if (window.rejectNextTagAttach) { window.rejectNextTagAttach = false; fail("标签或任务暂不可用"); return; }
          const tid = a.task_id || a.id;
          const next = tags.filter(t => (a.tag_ids || []).includes(t.id));
          taskTagsMap[tid] = next; ok({ task_id: tid, tags: next }); return;
        }
        if (name === "platform_compatibility_list") { ok(compatList.map(c => ({ ...c }))); return; }
        if (name === "platform_compatibility_verify") {
          window.phase4Calls.push({ name, ...a });
          const target = compatList.find(c => c.platform === a.platform) || { platform: a.platform, level: "experimental", notes: "" };
          const updated = {
            ...target, level: "verified", last_tested_at: "2026-11-29",
            verification: { app_version: "0.10.29", tool_version: "builtin", sample: "本地真实下载任务校验通过", scope: "download", result: "passed" },
          };
          compatList = compatList.map(c => c.platform === a.platform ? updated : c);
          setTimeout(() => window.maobuEvents([{ name: "platform-compatibility-updated", payload: updated }]), 5);
          ok(updated); return;
        }
        if (name === "proxy_test") { ok({ success: true, exit_ip: "203.0.113.8", latency_ms: 42, error: null }); return; }
        if (name === "bt_update_trackers") { ok({ count: 68, trackers: "https://tracker.example.org/announce" }); return; }
        if (name === "bt_task_add") { window.phase4Calls.push({ name, ...a }); ok({ id: "bt-sone", task_kind: "bt", status: "downloading" }); return; }
        if (name === "bt_task_files") {
          if (a.id === "bt-completed-ui") { ok(window.completedBtFiles); return; }
          ok([
            { index: 1, path: "SONE-454-UC.mp4", length_bytes: 4799000000, selected: true },
            { index: 2, path: "宣传说明.txt", length_bytes: 1024, selected: true },
          ]); return;
        }
        if (name === "bt_select_files") { window.phase4Calls.push({ name, ...a }); ok(null); return; }
        if (name === "settings_export") {
          const encrypted = typeof a.password === "string";
          window.settingsExportCalls.push(a);
          const payload = encrypted ? { format: "maobu-mobile-backup-encrypted-v1", ciphertext: "simulated-ciphertext" } : { schema_version: 1, tasks: [] };
          ok({ json: JSON.stringify(payload), task_count: 6, tag_count: tags.length, encrypted }); return;
        }
        if (name === "task_list_export") {
          window.taskListCalls.push({ name, args: a });
          const tasks = [{ kind: "http", url: "https://example.test/fixture.zip", file_name: "fixture.zip", connection_count: 4 }];
          if (!a.task_ids) tasks.push({ kind: "media-file", url: "https://example.test/fixture.mp4", file_name: "fixture.mp4", connection_count: 2 });
          const json = JSON.stringify({ schema_version: 1, format: "task-list-fixture", tasks });
          ok({ json, task_count: tasks.length, skipped_tasks: a.task_ids ? 0 : 1,
            media_task_count: a.task_ids ? 0 : 1, magnet_task_count: 0 }); return;
        }
        if (name === "task_list_import_preview") {
          window.taskListCalls.push({ name, args: a });
          const list = JSON.parse(a.json);
          if (list.settings || !Array.isArray(list.tasks)) { fail("请选择任务清单 JSON 文件"); return; }
          const tasks = list.tasks.filter(task => task.url && !task.url.includes("?"));
          ok({ task_count: tasks.length, skipped_tasks: list.tasks.length - tasks.length,
            media_task_count: tasks.filter(task => task.kind === "media-file").length, magnet_task_count: 0 }); return;
        }
        if (name === "task_list_import") {
          window.taskListCalls.push({ name, args: a });
          ok({ tasks_imported: 1, tasks_skipped: 0, tasks_failed: 1 }); return;
        }
        if (name === "export_json_file") {
          (a.filename?.startsWith("maobu-tasks-") ? window.taskListDocuments : window.backupDocuments).push(a);
          ok({ saved: true, name: a.filename || "maobu-backup.json" }); return;
        }
        if (name === "pick_json_file") {
          if ("nextTaskListDocument" in window) {
            const file = window.nextTaskListDocument;
            delete window.nextTaskListDocument;
            ok(file); return;
          }
          if (window.pickDuplicateBackupFixture) {
            window.pickDuplicateBackupFixture = false;
            ok({ name: "已有任务备份.json", content: '{"schema_version":1,"tasks":[{"url":"https://example.test/duplicate-backup.zip"}]}' });
            return;
          }
          ok(window.pickProtectedFixture ? { name: "encrypted.json", content: '{"format":"maobu-mobile-backup-encrypted-v1"}' }
            : { name: "maobu-backup.json", content: '{"schema_version":1,"settings":{"connections_per_download":8}}' }); return;
        }
        if (name === "settings_import_preview") {
          const document = JSON.parse(a.json);
          const encrypted = document.format === "maobu-mobile-backup-encrypted-v1";
          if (encrypted && !a.password) { ok({ requires_password: true }); return; }
          if (encrypted && a.password !== "test-password") { fail("备份密码错误或文件已损坏"); return; }
          if (document.tasks?.[0]?.url === "https://example.test/duplicate-backup.zip") {
            ok({ has_settings: false, tag_count: 0, task_count: 0, skipped_tasks: 1 }); return;
          }
          ok({ has_settings: true, tag_count: 1, task_count: 2, media_task_count: 1, magnet_task_count: 1,
            ...(encrypted ? { workspace_count: 4, recent_url_count: 2, has_mobile_prefs: true, skipped_tasks: 2 } : {}) }); return;
        }
        if (name === "settings_import") {
          window.settingsRestoreCalls.push(a);
          ok({ settings_applied: a.include_settings, tags_imported: a.include_tags ? 1 : 0,
            tasks_imported: a.include_tasks ? 2 : 0, tasks_skipped: 0,
            workspace_imported: a.include_workspace ? 2 : 0, recent_urls_imported: a.include_recent_urls ? 2 : 0,
            client_workspace: {
              ...(a.include_workspace ? { speed_presets_kbps: [317], manual_templates: [
                { id: "tpl-fast", name: "保留原模板", connections: 32, speed_limit_kbps: 0, collision_policy: "rename" },
                { id: "portable-preset", name: "已恢复模板", connections: 4, speed_limit_kbps: 317, collision_policy: "rename" },
              ] } : {}),
              ...(a.include_mobile_prefs ? { mobile_prefs: { theme_mode: "light", media_quality_max: 720,
                default_completion_action: "none", clipboard_enabled: true } } : {}),
            },
          });
          return;
        }
        if (name === "domain_templates_list") { ok(domainTemplates); return; }
        if (name === "domain_template_save") {
          const template = { ...a, id: a.id || "mock-template" };
          domainTemplates = [...domainTemplates.filter(item => item.id !== template.id), template];
          ok(template); return;
        }
        if (name === "domain_template_from_task") {
          const template = { id: "mock-task-template", name: a.name, domain_pattern: "mirror.example.org", connections: 4, enabled: true };
          domainTemplates = [...domainTemplates, template];
          ok(template); return;
        }
        if (name === "domain_template_delete") { domainTemplates = domainTemplates.filter(item => item.id !== a.id); ok(null); return; }
        if (name === "domain_template_test") {
          const match = domainTemplates.find(item => item.enabled && new URL(a.url).hostname === item.domain_pattern);
          ok({ matched: !!match, matched_template_name: match?.name }); return;
        }
        if (name === "domain_template_defaults") {
          const match = domainTemplates.find(item => item.enabled && new URL(a.url).hostname === item.domain_pattern);
          ok({ save_dir_label: match?.save_dir_label, mobile_completion_action: match?.mobile_completion_action,
            directory_authorized: match?.directory_authorized }); return;
        }
        if (name === "batch_action") {
          window.batchCalls.push(a);
          if (a.action === "clear_completed_records") {
            window.maobuEvents(a.records.map(record => ({ name: "task-removed", payload: { id: record.id } })));
            ok({ affected: a.records.length, skipped: 0, failed: 0 });
          } else {
            ok({ affected: 2 });
          }
          return;
        }
        if (name === "precheck_url") {
          if (a.url) window.composerPrecheckCalls.push(a);
          const reply = {
            original_url: a.url, final_url: a.url, redirect_chain: [], file_name: "Ubuntu-26.04-arm64.iso",
            file_size: 2147483648, accepts_ranges: true, supports_resume: true, content_type: "application/octet-stream",
            suggested_connections: 8, target_directory: "/downloads", available_disk_bytes: 25769803776,
            required_disk_bytes: 2147483648, disk_ok: true, disk_state: "sufficient",
            conflicts: a.url && a.url === window.composerConflictFixture?.url ? window.composerConflictFixture.conflicts : [], warnings: [],
          };
          if (a.url && a.url === window.composerDiskFixture) {
            Object.assign(reply, { available_disk_bytes: 1048576, disk_ok: false, disk_state: "insufficient" });
          }
          if (a.url && window.deferComposerPrecheck) {
            window.deferComposerPrecheck = false;
            window.releaseComposerPrecheck = () => ok(reply);
            return;
          }
          ok(reply); return;
        }
        if (name === "diagnose_task") {
          ok({
            category: "auth-expired", title: "临时下载链接已失效",
            description: "服务器返回 HTTP 403，签名直链可能已过期。请刷新有效链接后继续断点续传。",
            suggested_actions: [
              { action_id: "refetch_url", label: "刷新下载链接" },
              { action_id: "retry", label: "直接重试" },
            ],
            raw_error_redacted: "HTTP 403 Forbidden (token=***)",
          }); return;
        }
        if (name === "task_rename") { ok({ id: a.id, file_name: a.file_name || a.new_filename }); return; }
        if (name === "lan_drop_parse_uri") {
          const parsed = new URL(a.uri);
          if (parsed.protocol !== "maobu-lan:" || parsed.hostname.toLowerCase() !== "v1" || (parsed.pathname && parsed.pathname !== "/")) {
            fail("无法识别此局域网二维码链接");
            return;
          }
          ok({ addr: parsed.searchParams.get("addr") || "", key: parsed.searchParams.get("k") || "" }); return;
        }
        if (name === "lan_drop_scan_qr") {
          window.lanDropScanCalls = (window.lanDropScanCalls || 0) + 1;
          ok({ uri: window.mockLanScanUri || "", cancelled: !window.mockLanScanUri }); return;
        }
        if (name === "lan_drop_pull") {
          window.lanDropCalls = [...(window.lanDropCalls || []), { name, ...a }];
          if (window.mockLanDropPullResult) {
            const next = typeof window.mockLanDropPullResult === "function"
              ? window.mockLanDropPullResult(a)
              : window.mockLanDropPullResult;
            ok(next);
            return;
          }
          ok({ device: "桌面工作站", links: ["https://mirror.example.org/from-desktop.iso", "https://example.org/notes.pdf"], expires_at: Date.now() + 300000 }); return;
        }
        if (name === "lan_drop_push") {
          window.lanDropCalls = [...(window.lanDropCalls || []), { name, ...a }];
          ok({ accepted: (a.links || []).length, device: "桌面工作站" }); return;
        }
        if (name === "task_verify") {
          if (window.failTaskVerification) fail("MD5 校验不一致");
          else ok({ id: a.id, checksum_sha256: "0123456789abcdef".repeat(2) });
          return;
        }
        if (name === "cache_clear") { ok({ freed_bytes: 2097152, cleared_bytes: 2097152 }); return; }
        if (name === "download_residue_inspect") {
          ok({ review: "cache-review-" + (++downloadCacheRevision), file_count: 3, total_bytes: 4096 }); return;
        }
        if (name === "download_residue_clear") {
          window.downloadCacheClearCalls.push(a.review);
          ok({ freed_bytes: 4096, deleted_files_count: 3 }); return;
        }
        if (name === "screen_orientation") { ok(true); return; }
        if (name === "subtitle_read") {
          const line = a.token === "bt-sub-second" ? "第二个同名视频的字幕" : "猫步下载器移动端字幕测试";
          ok(`WEBVTT\n\n00:00:00.000 --> 00:00:05.000\n${line}\n`); return;
        }
        if (name === "preview_prepare") {
          const isVideo = a.id === "done-vid" || a.id === "done-vid-two";
          const token = (isVideo ? "vid-" : "img-") + a.id;
          ok({
            token, url: "/preview/" + token,
            mime: isVideo ? "video/mp4" : "image/png",
            kind: isVideo ? "video" : "image",
            size: isVideo ? 52428800 : 204800,
          }); return;
        }
        if (name === "image_file_info") {
          ok({ ext: "png", mime: "image/png", modified_ms: 1760000000000, size_bytes: 204800 }); return;
        }
        if (name === "image_copy") { window.phase4Calls.push({ name, ...a }); ok(true); return; }
        if (name === "media_thumb") {
          const token = "img-thumb-" + a.id;
          ok({ token, url: "/preview/" + token, width: 1920, height: 1080, duration_ms: a.id === "done-vid" ? 185000 : 0 }); return;
        }
        if (name === "media_subtitles") {
          if (a.id === "bt-completed-ui") {
            ok({ items: a.relative?.startsWith("第二目录/")
              ? [{ name: "同名样片.zh.vtt", ext: "vtt", language: "zh", token: "bt-sub-second", size: 64 }] : [] });
            return;
          }
          ok({ items: [{ name: "演示视频.vtt", ext: "vtt", language: "zh", token: "sub-1", url: "/preview/sub-1", size: 64 }] }); return;
        }
        if (name === "preview_release") { window.releasedPreviews.push(a.token); ok(true); return; }
        if (name === "export") { ok({ name: "样片封面.png", size: 204800 }); return; }
        if (name.startsWith("telegram_")) {
          window.telegramCalls.push({ name, ...a });
          let value = true;
          if (name === "telegram_scan") {
            let fileId = 0;
            const urls = a.urls || [a.before ? "https://t.me/TelegramTips/297" : "https://t.me/TelegramTips/730"];
            const posts = urls.map((url, pid) => {
              if (url.includes("/c/")) return { id: pid, url, title: "Telegram 受限消息", attachments: [], canOpen: true, error: "请在 Telegram 中打开原消息并使用有访问权限的账号" };
              const files = url.endsWith("/730")
                ? [["image", "活动相册一.jpg"], ["image", "活动相册二.jpg"], ["audio", "语音说明.ogg"], ["document", "使用说明.pdf"]]
                : [["video", "Telegram 公开视频.mp4"]];
              return { id: pid, url, title: url.endsWith("/730") ? "活动消息" : "Telegram 公开视频", date: "2026-08-08",
                attachments: a.urls ? files.map(([kind, filename]) => ({ id: fileId++, kind, filename, bytes: 1024 })) : [] };
            });
            value = { key: "tg-review", posts, next_before: a.scope_url && !a.before ? 730 : undefined };
          } else if (name === "telegram_add") {
            const remaining = window.failTelegramAdd ? a.ids.slice(-1) : [];
            value = { added: a.ids.length - remaining.length, remaining };
          } else if (name === "telegram_open") {
            value = { message: "https://t.me/c/123456/7/9?t=5" };
          } else if (name === "telegram_pick_saved" && window.cancelTelegramPick) {
            value = null;
          }
          ok(value); return;
        }
        if (name === "drive_add" && a.key === "quark") window.quarkSaveCalls.push(a);
        if (name === "drive_inspect" && a.provider === "quark" && a.url.includes("missing-fixture")) {
          if (!a.allow_visible) {
            window.maobuReply(id, { ok: false, error: "夸克网盘文件列表未完整：目录分页未返回全部条目" });
            return;
          }
          ok({ key: "quark", omitted_items: 7, files: [
            { index: 1, name: "服务已返回的附件.mp4", size: 1024 },
            { index: 2, name: "服务已返回的说明.txt", size: 80 },
          ] });
          return;
        }
        if (name === "resolve_page") { window.lastSourcePage = a.url; ok(null); return; }
        if (name === "clipboard_enabled" && "value" in a) enabled = a.value;
        const part = a.episode || "ep1";
        const media = {
          key: part, title: "测试剧集",
          formats: [{ id: 0, height: 1080, kind: "tracks", label: "1080p", group: "" }, { id: 1, height: 720, kind: "tracks", label: "720p", group: "" }],
          episodes: ["ep1", "ep2"].map(ep => ({ id: ep, label: ep, current: ep === part })),
        };
        const x = a.url?.includes("x.com") || a.url?.startsWith("https://t.co/");
        const gatedMedia = { key: "g", access: "请在 X 中确认", canAuthorize: true, source: "X 官方" };
        const fxMedia = { key: "fx", title: "第三方视频样例", canAuthorize: true, source: "FxEmbed", episodes: [],
          formats: [{ id: 0, height: 1080, kind: "http", label: "1080p", group: "video-1" }, { id: 1, height: 480, kind: "http", label: "480p", group: "video-1" }] };
        const telegram = /^https:\/\/(?:t\.me|telegram\.me|telegram\.dog)\//.test(a.url || "");
        const telegramMedia = a.url?.includes("/c/")
          ? { key: "tg-access", access: "请在 Telegram 中打开原消息并使用有访问权限的账号", canAuthorize: true, source: "Telegram" }
          : { key: "tg-public", title: "Telegram 公开视频", source: "Telegram", episodes: [], formats: [{ id: 0, height: 0, kind: "http", label: "公开 MP4", group: "video-1" }] };
        if (a.url?.includes("gallery")) {
          media.episodes = [];
          media.formats = [0, 1, 2].map(fid => ({ id: fid, height: 0, label: "图片 " + (fid + 1), kind: "image", group: "image-" + fid }));
        }
        if (a.url?.includes("BV1multiCourse15")) {
          media.title = "测试课程合集（15 集）";
          media.episodes = Array.from({ length: 15 }, (_, idx) => {
            const epId = `course-${idx + 1}`;
            return { id: epId, label: `P${idx + 1} 课程章节 ${idx + 1}`, current: epId === (a.episode || "course-1") };
          });
        }
        if (a.url?.includes("/detail/portraitFixture")) {
          media.key = "portrait"; media.title = "竖屏公开视频"; media.episodes = [];
          media.formats = [
            { id: 10, width: 1080, height: 1920, label: "1080×1920 原片", kind: "http", group: "video" },
            { id: 11, width: 480, height: 854, label: "480×854 原片", kind: "http", group: "video" },
            { id: 12, width: 720, height: 1280, label: "720×1280 原片", kind: "http", group: "video" },
          ];
        }
        if (name === "media_authorize" && a.key !== "tg-access") window.authenticated = true;
        const inspected = telegram ? telegramMedia : x && !window.authenticated ? (window.fxUnavailable ? gatedMedia : fxMedia) : media;
        if (name === "bootstrap" && location.search === "?startup-recovery") {
          const task = { id: "recovery-fixture", file_name: "上次中断的文件.bin", status: "interrupted", task_kind: "http",
            total_bytes: 8192, downloaded_bytes: 4096, created_at: Date.now(), url: "https://example.test/prior.bin",
            priority: 0, source: "mobile", queue_position: 0, speed: 0, connection_count: 1, segments: [] };
          ok({ tasks: [task], version: "0.10.29", startup_recovery: sessionStorage.getItem("dismiss-fixture-recovery") ? undefined
            : { interrupted_count: 1, dropped_shards: 0, recovered_tasks: [task.id] } }); return;
        }
        if (name === "startup_recovery_dismiss") { sessionStorage.setItem("dismiss-fixture-recovery", "1"); ok(null); return; }
        const values = {
          bootstrap: { tasks: [], version: "0.10.29", theme_mode: "system", language: settings.language },
          settings_get: settings, clipboard: "https://example.org/file.zip", clipboard_enabled: enabled,
          media_inspect: inspected, media_authorize: a.key !== "tg-access", media_add: true,
          drive_inspect: a.provider === "quark"
            ? { key: "quark", files: [{ index: 1, name: "quark-original.mkv", size: 1024 },
              { index: 2, name: "说明/readme.txt", size: 80 }] }
            : { key: "pikpak", files: [{ index: 4, name: "original.mkv", size: 1024 }] },
        };
        if (name === "media_inspect" && window.holdX && x) { window.pendingX = () => window.maobuReply(id, { ok: true, value: null }); return; }
        if (name === "media_cancel" && window.pendingX) { window.pendingX(); window.pendingX = undefined; }
        ok(values[name] ?? {});
      },
    };
  });

  await page.setViewport({ width: 390, height: 844, deviceScaleFactor: 2 });
  await page.goto("http://127.0.0.1:" + server.address().port);

  async function click(text) {
    await page.waitForFunction(label => {
      const target = Array.from(document.querySelectorAll("button")).find(
        b => b.innerText.trim() === label || b.getAttribute("aria-label") === label
      );
      return Boolean(target && !target.disabled);
    }, { timeout: 5000 }, text).catch(() => { throw new Error("Button unavailable: " + text); });
    const found = await page.evaluate(label => {
      const target = Array.from(document.querySelectorAll("button")).find(
        b => b.innerText.trim() === label || b.getAttribute("aria-label") === label
      );
      if (target && !target.disabled) { target.click(); return true; }
      return false;
    }, text);
    assert(found, "Button unavailable: " + text);
    if (text === "关闭") {
      await page.waitForSelector(".sheet", { hidden: true, timeout: 3000 }).catch(() => {});
    }
  }
  async function has(text) { await page.waitForFunction(t => document.body.innerText.includes(t), {}, text); }
  async function openHub(rowId) {
    await page.waitForSelector(`.settingsHubPage [data-hub-row="${rowId}"]`, { timeout: 5000 });
    await page.click(`[data-hub-row="${rowId}"]`);
    await page.waitForSelector(".settingsSubPage", { timeout: 5000 });
  }
  async function backToHub() {
    await page.evaluate(() => window.maobuBack());
    await page.waitForSelector(".settingsHubPage", { timeout: 5000 });
  }
  async function nativePosition(currentMs, state = {}) {
    await page.evaluate((currentMs, state) => window.maobuEvents([{
      name: "native-player-state",
      payload: { currentMs, durationMs: 185000, playing: true, buffering: false, ...state },
    }]), currentMs, state);
  }

  await page.setViewport({ width: 320, height: 568, deviceScaleFactor: 1.25 });
  await page.goto("http://127.0.0.1:" + server.address().port + "?startup-recovery");
  await has("上次有 1 个任务意外中断");
  for (const theme of ["light", "dark"]) {
    await page.emulateMediaFeatures([{ name: "prefers-color-scheme", value: theme }]);
    assert.equal(await page.$eval(".startupRecovery", el => el.scrollWidth <= el.clientWidth), true);
    await page.screenshot({ path: join(out, `startup-recovery-320-${theme}.png`) });
  }
  await click("查看恢复任务");
  await page.waitForFunction(() => document.querySelector(".sheetTitles")?.textContent.includes("上次中断的文件.bin"));
  await page.waitForFunction(() => sessionStorage.getItem("dismiss-fixture-recovery") === "1");
  await page.reload();
  await has("上次中断的文件.bin");
  assert.equal(await page.$(".startupRecovery"), null);
  await page.setViewport({ width: 390, height: 844, deviceScaleFactor: 2 });
  await page.goto("http://127.0.0.1:" + server.address().port);

  // 1. Empty state + Composer with Precheck + Dedicated Settings Tab (light & dark)
  for (const theme of ["light", "dark"]) {
    await page.emulateMediaFeatures([{ name: "prefers-color-scheme", value: theme }]);
    await has("还没有下载任务");
    await page.screenshot({ path: join(out, "empty-" + theme + ".png") });
    await click("粘贴链接"); await page.waitForSelector("textarea");
    assert.equal(await page.$eval("textarea", e => e.value), "https://example.org/file.zip");
    if (theme === "light") {
      await click("预检链接");
      await has("Ubuntu-26.04-arm64.iso");
      await has("支持多线程断点");
    }
    await page.screenshot({ path: join(out, "compose-" + theme + ".png") });
    await click("开始下载"); await has("已添加 1 个下载任务");
    assert.equal(await page.evaluate(() => window.taskAddCalls.at(-1)?.url), "https://example.org/file.zip");
    await click("下载设置");
    await has("跟随系统"); await has("界面语言"); await has("下载保存目录"); await has("下载与限速");
    await has("网络与 BT"); await has("通知与归档"); await has("实用工具");
    await has("数据与备份"); await has("关于与检查更新");
    assert.equal(await page.$(".topBar .verPill"), null, "Settings topBar must not duplicate version pill");
    assert.equal(await page.$(".settingsSaveBar"), null, "Clean Settings hub must hide save bar");
    if (theme === "light") {
      await openHub("downloads");
      await click("低内存模式");
      await click("完成后校验 SHA-256");
      await page.waitForSelector(".settingsSaveBar.isDirty");
      await backToHub();
    }
    await page.evaluate(() => { document.querySelector(".toast")?.click(); });
    await page.screenshot({ path: join(out, "settings-top-" + theme + ".png") });
    if (theme === "light") {
      await click("保存设置");
      await page.waitForFunction(() => window.lastSavedSettings?.low_memory_mode === true
        && window.lastSavedSettings?.verify_after_download === true);
      await page.waitForSelector(".settingsSaveBar", { hidden: true });
    }
    await click("任务列表");
  }

  // Cache inspection is read-only, cancellation discards the preview, and confirmation uses the reviewed key.
  await click("下载设置");
  await page.click('[data-hub-row="storage"]');
  await page.waitForSelector(".settingsHubStorageDrawer");
  await click("检查下载残留");
  await has("找到 3 个没有关联任务的临时分片，占用 4.0 KB。");
  assert.deepEqual(await page.evaluate(() => window.downloadCacheClearCalls), []);
  const cacheDialog = '[aria-label="确认清理下载残留"]';
  await page.$$eval(cacheDialog + " button", buttons => buttons.find(button => button.innerText === "取消").click());
  await page.waitForSelector(cacheDialog, { hidden: true });
  assert.deepEqual(await page.evaluate(() => window.downloadCacheClearCalls), []);
  await click("检查下载残留");
  await page.waitForSelector(cacheDialog);
  assert.equal(await page.$(".toast"), null);
  await page.setViewport({ width: 320, height: 568, deviceScaleFactor: 1.25 });
  await page.$eval(cacheDialog, review => review.scrollIntoView({ block: "center" }));
  for (const theme of ["light", "dark"]) {
    await page.emulateMediaFeatures([{ name: "prefers-color-scheme", value: theme }]);
    assert.equal(await page.$eval(cacheDialog, review => review.scrollWidth <= review.clientWidth &&
      [...review.querySelectorAll("button")].every(button => button.offsetHeight >= 44)), true);
    await page.screenshot({ path: join(out, "download-cache-320-" + theme + ".png") });
  }
  await click("确认清理分片");
  await has("已清理 3 个下载分片（4.0 KB）");
  assert.deepEqual(await page.evaluate(() => window.downloadCacheClearCalls), ["cache-review-2"]);
  await page.click('[data-hub-row="storage"]');
  await page.waitForSelector(".settingsHubStorageDrawer", { hidden: true });
  await page.setViewport({ width: 390, height: 844, deviceScaleFactor: 2 });
  await click("任务列表");

  // Read webpage links, filter, then separately confirm the exact selected URLs.
  await click("新建下载");
  const publicationPage = "https://publication.example.org/downloads";
  await page.locator(".sheet textarea").fill(publicationPage);
  const addsBeforeExtract = await page.evaluate(() => window.taskAddCalls.length);
  await click("提取网页链接");
  await has("网页文件链接");
  assert.deepEqual(await page.evaluate(() => window.webpageLinkRequest), { url: publicationPage });
  await has("已到本次读取上限");
  await click("正则");
  await page.locator('input[aria-label="搜索网页文件链接"]').fill("[");
  await has("正则表达式无效或过于复杂");
  await page.locator('input[aria-label="搜索网页文件链接"]').fill("\\.zip\\?");
  await has("1 条符合");
  await click("全选结果");
  await click("正则");
  await page.locator('input[aria-label="搜索网页文件链接"]').fill("manual");
  await page.$$eval('[aria-label="网页文件类型"] button', buttons => buttons.find(b => b.innerText === "文档").click());
  await click("全选结果");
  const pageSelectionViewport = page.viewport();
  await page.setViewport({ ...pageSelectionViewport, width: 320 });
  for (const theme of ["light", "dark"]) {
    await page.emulateMediaFeatures([{ name: "prefers-color-scheme", value: theme }]);
    await page.waitForFunction(() => {
      const body = document.querySelector(".sheetBody");
      return body && body.scrollWidth <= body.clientWidth + 1;
    });
    await page.screenshot({ path: join(out, `page-file-links-${theme}.png`) });
  }
  await page.setViewport(pageSelectionViewport);
  await click("带入新建下载（2）");
  const extractedUrls = ["https://files.example.org/archive).zip?ticket=alpha!", "https://files.example.org/manual.pdf"];
  assert.equal(await page.$eval(".sheet textarea", area => area.value), extractedUrls.join("\n"));
  assert.equal(await page.evaluate(() => window.taskAddCalls.length), addsBeforeExtract);
  await click("开始下载");
  await page.waitForSelector(".sheet", { hidden: true });
  assert.deepEqual(await page.evaluate(start => window.taskAddCalls.slice(start).map(task => task.url), addsBeforeExtract), extractedUrls);

  // Incoming browser shares wait for the edited draft without inheriting its options.
  await click("新建下载");
  const draftText = "https://example.org/in-progress-draft.zip";
  const firstShare = "https://example.org/shared-one.zip\nhttps://other.example/shared-two.zip";
  const lastShare = "https://example.org/shared-next.zip";
  const addsBeforeShare = await page.evaluate(() => window.taskAddCalls.length);
  await page.locator(".sheet textarea").fill(draftText);
  await click("下载选项与高级请求头");
  await page.$eval('.sheet input[placeholder="可选，仅用于当前 HTTPS 站点"]', input => {
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value").set.call(input, "Bearer draft-fixture");
    input.dispatchEvent(new Event("input", { bubbles: true }));
  });
  await page.evaluate((first, last) => {
    window.maobuIncoming({ text: first });
    window.maobuIncoming({ text: last });
  }, firstShare, lastShare);
  await has("还有 2 次分享待处理");
  assert.equal(await page.$eval(".sheet textarea", e => e.value), draftText);
  assert.equal(await page.$eval('.sheet input[placeholder="可选，仅用于当前 HTTPS 站点"]', e => e.value), "Bearer draft-fixture");
  const shareViewport = page.viewport();
  await page.setViewport({ ...shareViewport, width: 320 });
  for (const theme of ["light", "dark"]) {
    await page.emulateMediaFeatures([{ name: "prefers-color-scheme", value: theme }]);
    await page.waitForFunction(() => {
      const body = document.querySelector(".sheetBody");
      return body && body.scrollWidth <= body.clientWidth + 1;
    });
    await page.screenshot({ path: join(out, `incoming-share-queue-${theme}.png`) });
  }
  await page.setViewport(shareViewport);
  assert.equal(await page.evaluate(() => window.taskAddCalls.length), addsBeforeShare);
  await click("关闭");
  await page.waitForFunction(text => document.querySelector(".sheet textarea")?.value === text, {}, firstShare);
  await has("还有 1 次分享待处理");
  await click("开始下载");
  await page.waitForFunction(text => document.querySelector(".sheet textarea")?.value === text, {}, lastShare);
  const sharedAdds = await page.evaluate(start => window.taskAddCalls.slice(start), addsBeforeShare);
  assert.deepEqual(sharedAdds.map(({ url, headers }) => [url, headers || null]),
    firstShare.split("\n").map(url => [url, null]));
  await click("关闭");
  await page.waitForSelector(".sheet", { hidden: true });

  // 2. Existing Media, Gallery, Portrait quality, Telegram, X, Drive flows
  const clip = () => page.evaluate(() => window.maobuIncoming({ clipboard: true, text: "https://b23.tv/ep334570" }));
  const lastFormats = () => page.evaluate(() => window.mediaCalls.filter(c => c.name === "media_add").map(c => [c.key, c.format]));
  await clip(); await has("默认最高可用画质"); await click("开始下载"); await page.waitForSelector(".sheet", { hidden: true });
  assert.deepEqual(await lastFormats(), [["ep1", 0]]);
  await page.evaluate(() => document.querySelector(".toast")?.click());
  await clip(); await click("画质与选集"); await has("测试剧集");
  await page.click('.mediaGroup button[role="radio"][data-format-id="1"]'); await click("全选"); await click("开始下载"); await has("已添加 2 个下载任务");
  assert.deepEqual((await lastFormats()).slice(-2), [["ep1", 1], ["ep2", 1]]);
  await page.evaluate(() => window.maobuIncoming({ text: "https://www.douyin.com/note/gallery" }));
  await click("画质与选集"); await has("图片 3");
  await page.click('.mediaGroup:nth-of-type(2) button[role="switch"]'); await click("开始下载"); await page.waitForSelector(".sheet", { hidden: true });
  assert.deepEqual((await lastFormats()).slice(-2), [["ep1", 0], ["ep1", 2]]);
  await page.evaluate(() => {
    localStorage.setItem("media-quality-max", "720");
    window.maobuIncoming({ text: "https://m.weibo.cn/detail/portraitFixture" });
  });
  await has("720p 优先"); await click("画质与选集"); await has("竖屏公开视频");
  assert.equal(await page.$eval('.mediaGroup button[role="radio"][aria-checked="true"]', e => e.dataset.formatId), "12");
  await click("开始下载"); await page.waitForSelector(".sheet", { hidden: true });
  await page.evaluate(() => localStorage.removeItem("media-quality-max"));

  // Telegram public album + restricted flow
  await page.evaluate(() => window.maobuIncoming({ text: "来自 Telegram：https://t.me/s/TelegramTips/298" }));
  await has("Telegram · 公开预览可免登录"); await click("查看消息附件"); await has("Telegram 公开视频.mp4");
  await click("下载全部 1 项"); await page.waitForSelector(".sheet", { hidden: true });
  await page.evaluate(() => window.maobuIncoming({ text: "https://t.me/c/123456/7/9?t=5" }));
  await click("查看消息附件"); await has("请在 Telegram 中打开原消息并使用有访问权限的账号");
  await click("在 Telegram 中打开"); await page.waitForFunction(() => window.lastCall?.name === "telegram_open");
  await click("选择已保存附件"); await page.waitForSelector(".sheet", { hidden: true });

  // X FxEmbed, fallback access CTA & cancel
  await page.evaluate(() => window.maobuIncoming({ text: "https://x.com/demo/status/123456" }));
  await has("FxEmbed 免登录"); await click("开始下载"); await page.waitForSelector(".sheet", { hidden: true });
  await page.evaluate(() => { window.fxUnavailable = true; window.authenticated = false; window.maobuIncoming({ text: "https://x.com/demo/status/123457" }); });
  await click("开始下载"); await has("请在 X 中确认");
  assert.deepEqual(await page.$eval(".composerSubmitBtn", btn => ({ disabled: btn.disabled, text: btn.innerText.trim() })),
    { disabled: false, text: "打开 X 原帖" }, "X access fallback must keep primary footer action actionable");
  await page.click(".composerSubmitBtn");
  await page.waitForSelector(".sheet", { hidden: true });
  await page.evaluate(() => { window.fxUnavailable = false; window.authenticated = false; });
  await page.evaluate(() => { window.holdX = true; window.maobuIncoming({ text: "https://x.com/demo/status/2" }); });
  await has("画质与选集"); await click("开始下载"); await has("正在读取画质");
  await click("关闭"); await page.waitForSelector(".sheet", { hidden: true });
  assert.equal(await page.evaluate(() => window.mediaCalls.at(-1).name), "media_cancel");
  await page.evaluate(() => { window.holdX = false; });

  // Quark & Baidu Enterprise
  await page.evaluate(() => window.maobuIncoming({ text: "https://pan.quark.cn/s/synthetic" }));
  await click("下载选项与高级请求头");
  assert.equal(await page.$$eval("select", nodes => nodes.length), 0, "Composer must use CustomSelect instead of raw <select>");
  await pickSelect(page, '.sheet [role="combobox"][aria-label="完成后动作"]', "export");
  await click("查看分享文件"); await has("quark-original.mkv");
  const fileSearch = page.locator('[aria-label="搜索分享文件"]');
  await fileSearch.fill("README");
  await has("说明/readme.txt");
  assert.equal(await page.$eval('.choices', list => list.innerText.includes("quark-original.mkv")), false);
  await click("取消选中结果");
  await fileSearch.fill("");
  await click("仅看已选");
  assert.equal(await page.$eval('.choices', list => list.innerText.includes("说明/readme.txt")), false);
  await click("更改目录");
  await has("Download/SpecialFolder");
  await click("下载所选文件"); await page.waitForSelector(".sheet", { hidden: true });
  assert.deepEqual(await page.evaluate(() => window.quarkSaveCalls.map(({ index, options }) => [
    index, options.allow_save, options.save_dir_uri, options.completion_action,
  ])), [[1, false, "content://tree/task-dir", "export"]]);

  await page.evaluate(() => window.maobuIncoming({ text: "https://pan.quark.cn/s/missing-fixture" }));
  await click("查看分享文件");
  await has("目录分页未返回全部条目");
  await click("查看夸克已返回的文件");
  await has("夸克未返回 7 项目录记录");
  assert.equal(await page.$eval(".sheetFooter button", button => button.disabled), true);
  assert.equal(await page.$$eval(".choices input:checked", choices => choices.length), 0);
  assert.equal(await page.$$eval(".sheet button", buttons => buttons.some(button => button.textContent.trim() === "全选")), false);
  await page.click(".choices label:nth-of-type(2) input");
  await click("下载所选文件");
  await page.waitForSelector(".sheet", { hidden: true });
  assert.equal(await page.evaluate(() => window.quarkSaveCalls.at(-1).index), 2);

  // 3. Rich 3-Tab Workspace, Filters, 2-Tab Detail, Diagnosis, Rename, Tags, Batch
  await page.evaluate(() => {
    const now = Date.now();
    window.maobuEvents([
      { name: "network", payload: true },
      { name: "metered", payload: true },
      { name: "snapshot", payload: [
        {
          id: "http-seg", file_name: "Linux-2026-ARM64.iso", status: "downloading",
          source: "mobile",
          downloaded_bytes: 67108864, total_bytes: 104857600, speed: 3774873, eta_seconds: 10,
          created_at: now + 7, task_kind: "http", url: "https://mirror.example.org/linux.iso",
          connection_count: 4, active_connections: 4, per_task_speed_limit: 0,
          priority: -37, max_retries: 5, collision_policy: "rename",
          proxy_override: "https://proxy.example.org:8443", proxy_has_auth: true,
          response_status: 206, content_type: "application/octet-stream", etag: '"linux-2026-etag"',
          accepts_ranges: true, destination: "/storage/emulated/0/Android/data/app.maobu.fetch/files/downloads/Linux-2026-ARM64.iso",
          segments: [
            { index: 0, start_byte: 0, end_byte: 26214399, downloaded_bytes: 26214400, status: "completed" },
            { index: 1, start_byte: 26214400, end_byte: 52428799, downloaded_bytes: 20971520, status: "downloading" },
            { index: 2, start_byte: 52428800, end_byte: 78643199, downloaded_bytes: 12582912, status: "downloading" },
            { index: 3, start_byte: 78643200, end_byte: 104857599, downloaded_bytes: 7340032, status: "downloading" },
          ],
        },
        {
          id: "live-rec", file_name: "抖音直播间-晚间场.flv", status: "downloading",
          downloaded_bytes: 29360128, total_bytes: 0, speed: 1258291, created_at: now + 6,
          task_kind: "http", url: "https://live.example.org/room.flv", connection_count: 1, active_connections: 1,
          media: { is_live: true, extractor: "native-live-flv", subtitles: [] },
        },
        {
          id: "bt-task", file_name: "开源数据集-2026.tar", status: "downloading",
          downloaded_bytes: 157286400, total_bytes: 524288000, speed: 2097152, created_at: now + 5,
          task_kind: "bt", url: "magnet:?xt=urn:btih:0123456789abcdef",
          bt_meta: { info_hash: "0123456789abcdef", selected_files: [], metadata_ready: true },
          bt_runtime: { num_peers: 14, num_seeds: 5, seeds_known: true, upload_speed: 131072, fetching_metadata: false },
        },
        {
          id: "failed-url", file_name: "临时直链安装包.zip", status: "failed",
          source: "clipboard",
          downloaded_bytes: 12582912, total_bytes: 52428800, speed: 0, created_at: now + 4,
          task_kind: "http", url: "https://cdn.example.org/expired.zip", connection_count: 8,
          active_connections: 0, error: "HTTP 403 下载链接已过期",
        },
        {
          id: "metered-task", file_name: "大模型权重切片.bin", status: "paused-by-metered",
          downloaded_bytes: 4194304, total_bytes: 104857600, speed: 0, created_at: now + 3,
          task_kind: "http", url: "https://cdn.example.org/weights.bin", connection_count: 8, active_connections: 0,
        },
        {
          id: "done-vid", file_name: "航拍城市夜景-4K.mp4", status: "completed",
          downloaded_bytes: 52428800, total_bytes: 52428800, speed: 0, created_at: now + 2,
          task_kind: "http", url: "https://media.example.org/city-4k.mp4",
          saved_location: "Download/MaobuFetch/视频/航拍城市夜景-4K.mp4",
          media: { format_label: "2160p", subtitles: [] },
        },
        {
          id: "done-img", file_name: "样片封面.png", status: "completed",
          downloaded_bytes: 204800, total_bytes: 204800, speed: 0, created_at: now - 12 * 86400_000,
          task_kind: "http", url: "https://cdn.example.org/cover.png",
          checksum_sha256: "0123456789abcdef".repeat(2),
          expected_checksum: "md5:" + "0123456789abcdef".repeat(2),
        },
      ] },
    ]);
  });

  await has("Linux-2026-ARM64.iso");
  await has("直播录制");
  await has("14\u00A0节点 · 5\u00A0种子");
  await has("计量网络下已暂停 1 个任务");
  // Note: SegmentedSlider renders badges with .mbSegBadge
  const tabCounts = await page.$$eval(".tabs .mbSegBadge", els => els.map(e => e.innerText.trim()));
  assert.deepEqual(tabCounts, ["7", "3", "2", "2", "0"]);
  const thumbBefore = await page.$eval(".tabs .mbSegThumb", el => el.style.transform);
  await click("进行中");
  await page.waitForFunction(prev => document.querySelector(".tabs .mbSegThumb")?.style.transform !== prev, {}, thumbBefore);
  await click("全部");
  await page.evaluate(() => { document.querySelector(".toast")?.click(); });
  for (const theme of ["light", "dark"]) {
    await page.emulateMediaFeatures([{ name: "prefers-color-scheme", value: theme }]);
    await page.screenshot({ path: join(out, `v2-tasks-${theme}.png`) });
  }

  // Type pill filter, quick sort & InlineFilterDrawer (zero modal sheet)
  await click("视频");
  assert.equal(await page.$$eval(".taskRow", r => r.length), 2);
  await page.click('.typeStrip button:first-child');
  assert.equal(await page.$eval('[data-task-sort]', b => b.getAttribute('data-task-sort')), "最新添加");
  await page.click('[data-task-sort]');
  assert.equal(await page.$eval('[data-task-sort]', b => b.getAttribute('data-task-sort')), "文件名");
  await has("排序：文件名");
  await click("清除筛选");
  assert.equal(await page.$eval('[data-task-sort]', b => b.getAttribute('data-task-sort')), "最新添加");
  await click("排序与筛选");
  await page.waitForSelector(".inlineFilterDrawer");
  assert.equal(await page.$(".sheet"), null, "Inline filter drawer must not open a modal sheet");
  await click("近 7 天"); await click("文件大小");
  assert.equal(await page.$$eval(".taskRow", r => r.length), 6, "Date filter 7d should exclude 12-day-old task");
  await click("排序与筛选");
  await page.waitForSelector(".inlineFilterDrawer", { hidden: true });
  await has("近 7 天"); await has("排序：文件大小");
  await click("清除筛选");
  assert.equal(await page.$$eval(".taskRow", r => r.length), 7);

  // Visible-only selection, mobile long press, recoverable bulk failures and accessible navigation.
  await page.focus('#main-tab-tasks');
  await page.keyboard.press('ArrowRight');
  await page.waitForSelector('#main-panel-media');
  assert.equal(await page.$eval('.bottomNav [role="tab"][aria-selected="true"]', tab => tab.id), 'main-tab-media');
  await page.keyboard.press('Home');
  await page.waitForSelector('#main-panel-tasks');
  assert.equal(await page.evaluate(() => document.activeElement.id), 'main-tab-tasks');

  await page.evaluate(() => {
    const row = Array.from(document.querySelectorAll('.taskMain')).find(button => button.textContent.includes('Linux-2026-ARM64.iso'));
    row.dispatchEvent(new PointerEvent('pointerdown', { button: 0, isPrimary: true, pointerType: 'touch', bubbles: true }));
  });
  await has('已选 1 / 7 项');
  await page.evaluate(() => {
    const row = Array.from(document.querySelectorAll('.taskMain')).find(button => button.textContent.includes('Linux-2026-ARM64.iso'));
    row.dispatchEvent(new PointerEvent('pointerup', { pointerType: 'touch', bubbles: true }));
    row.dispatchEvent(new MouseEvent('click', { detail: 1, bubbles: true }));
  });
  await has('已选 1 / 7 项');
  await click('视频');
  await has('已选 0 / 2 项');
  assert.equal(await page.$eval('.selectActions button:last-child', button => button.disabled), true);
  await click('批量操作');
  await page.waitForSelector('.wsBatchDialog[data-state="open"]');
  assert.equal(await page.$('.sheet'), null, 'Batch menu must open as top-right popover without modal sheet');
  assert.equal(await page.$eval('.wsBatchDialog', menu => menu.textContent.includes('导出所选任务 JSON')), false);
  await click('批量操作');
  await page.waitForSelector('.wsBatchDialog', { hidden: true });
  await page.evaluate(() => Array.from(document.querySelectorAll('.taskMain')).find(button => button.textContent.includes('航拍城市夜景-4K.mp4')).click());
  await click('批量操作');
  await click('导出所选任务 JSON（1）');
  await has('已导出任务清单（1 项）');
  assert.deepEqual(await page.evaluate(() => window.taskListCalls.at(-1)), {
    name: 'task_list_export', args: { task_ids: ['done-vid'] },
  });
  await click('更多已选操作');
  await click('导出链接');
  assert.deepEqual(await page.evaluate(() => window.phase4Calls.findLast(entry => entry.name === 'tasks_export_links').ids), ['done-vid']);
  await page.click('.typeStrip button:first-child');

  await click('进行中');
  await click('选择多个任务');
  await click('全选可见');
  await has('已选 3 / 3 项');
  await click('取消全选');
  await has('已选 0 / 3 项');
  await click('全选可见');
  await page.evaluate(() => { window.selectionActionTest = true; });
  await click('暂停');
  await has('已处理 2 项，1 项失败');
  await has('已选 1 / 3 项');
  assert.deepEqual(await page.evaluate(() => window.selectionActionCalls.map(entry => entry.id)), ['http-seg', 'live-rec', 'bt-task']);
  await click('移除');
  await has('仅移除记录'); await has('删除记录和文件');
  await click('关闭');
  await click('结束多选');
  await click('全部');
  await page.evaluate(() => { window.selectionActionTest = false; document.querySelector('.toast')?.click(); });

  // Each status routes its actual engine action. Clearing old partial bytes always requires confirmation.
  const recoveryNames = { failed: '恢复用例失败.bin', paused: '恢复用例暂停.bin',
    'remote-changed': '恢复用例资源变化.bin', cancelled: '恢复用例归档.bin', completed: '恢复用例成品.bin' };
  await page.evaluate(names => {
    window.recoveryActions = [];
    window.maobuEvents(Object.entries(names).map(([status, file_name]) => ({ name: 'task-updated', payload: { task: {
      id: `recovery-ui-${status}`, file_name, status, url: `https://example.org/${status}`,
      task_kind: 'http', source: 'manual', created_at: Date.now(), queue_position: 99, priority: 0,
      total_bytes: 1024, downloaded_bytes: status === 'completed' ? 1024 : 256, speed: 0, connection_count: 1,
    } } })));
  }, recoveryNames);
  const recoveryRow = status => `.taskRow:has([aria-label="更多操作 ${recoveryNames[status]}"])`;
  const clickRecoveryTask = status => page.evaluate(name => [...document.querySelectorAll('.taskMain')]
    .find(button => button.querySelector('.taskTitle')?.textContent === name).click(), recoveryNames[status]);
  const clickRecoveryDetail = async label => {
    await page.waitForFunction(text => [...document.querySelectorAll('.sheet button')]
      .some(button => !button.disabled && button.textContent.trim() === text), { timeout: 5000 }, label);
    await page.$eval('.sheet', (sheet, text) => [...sheet.querySelectorAll('button')]
      .find(button => !button.disabled && button.textContent.trim() === text).click(), label);
  };
  const expectRecovery = async (status, action) => {
    await page.waitForFunction((id, expected) => window.recoveryActions.at(-1)?.id === id
      && window.recoveryActions.at(-1)?.action === expected, {}, `recovery-ui-${status}`, action);
  };
  await page.locator(`${recoveryRow('failed')} [aria-label="重试下载"]`).click();
  await expectRecovery('failed', 'retry');
  await click(`更多操作 ${recoveryNames.failed}`);
  await page.locator('.mbActionItem:has(svg.lucide-rotate-cw)').click();
  await expectRecovery('failed', 'retry');
  await page.waitForFunction(() => window.recoveryActions.length === 2);
  await page.locator(`${recoveryRow('failed')} .taskMain`).click();
  await clickRecoveryDetail('重试下载');
  await page.waitForFunction(() => window.recoveryActions.length === 3);
  await expectRecovery('failed', 'retry');
  await click('关闭');

  await click('选择多个任务');
  await clickRecoveryTask('failed');
  await clickRecoveryTask('paused');
  await clickRecoveryTask('remote-changed');
  await click('继续');
  await has('已恢复 2 个任务');
  assert.deepEqual(await page.evaluate(() => window.recoveryActions.slice(3).sort((a, b) => a.id.localeCompare(b.id))), [
    { id: 'recovery-ui-failed', action: 'retry' }, { id: 'recovery-ui-paused', action: 'resume' },
  ]);
  await click('结束多选');

  await page.locator(`${recoveryRow('remote-changed')} [aria-label="从头下载"]`).click();
  await page.waitForSelector('.sheet[data-state="open"]');
  await has('将清除这项任务的临时分片');
  assert.equal(await page.evaluate(() => window.recoveryActions.length), 5, 'The row only opens a confirmation');
  assert.equal(await page.$('.toast'), null, 'Previous notices must not cover the redownload warning');
  const recoveryViewport = page.viewport();
  await page.setViewport({ width: 320, height: 568, deviceScaleFactor: 1.25 });
  for (const theme of ['light', 'dark']) {
    await page.emulateMediaFeatures([{ name: 'prefers-color-scheme', value: theme }]);
    assert.equal(await page.$eval('.sheetBody', body => body.scrollWidth <= body.clientWidth), true);
    await page.screenshot({ path: join(out, `redownload-confirmation-320-${theme}.png`) });
  }
  await page.emulateMediaFeatures([]);
  await page.setViewport(recoveryViewport);
  await page.locator('.sheetClose').click();
  await page.waitForFunction(expected => document.querySelector('.sheet.taskDetailSheet[data-state="open"] h2')?.textContent === expected, {}, recoveryNames['remote-changed']);
  assert.equal(await page.evaluate(() => window.recoveryActions.length), 5, 'Cancelling from the sheet never clears parts');
  await click('移除');
  await has('请选择是否同时删除已下载的文件');
  await page.locator('.sheetClose').click();
  await page.waitForFunction(expected => document.querySelector('.sheet.taskDetailSheet[data-state="open"] h2')?.textContent === expected, {}, recoveryNames['remote-changed']);
  await click('关闭');
  await click(`更多操作 ${recoveryNames['remote-changed']}`);
  await page.locator('.mbActionItem:has(svg.lucide-rotate-cw)').click();
  await has('将清除这项任务的临时分片');
  await page.evaluate(() => { window.failNextRecovery = true; });
  await click('确认重新下载');
  await has('测试任务无法开始重新下载');
  await expectRecovery('remote-changed', 'redownload');
  await click('确认重新下载');
  await has('已发起重新下载');
  await expectRecovery('remote-changed', 'redownload');
  await click('关闭');

  await click('历史（含已取消）');
  await page.locator(`${recoveryRow('cancelled')} .taskMain`).click();
  await clickRecoveryDetail('重新下载');
  await has('将清除这项任务的临时分片');
  assert.equal(await page.evaluate(() => window.recoveryActions.length), 7);
  await click('确认重新下载');
  await expectRecovery('cancelled', 'redownload');
  await has('已发起重新下载');
  await click('关闭');
  await click('全部');
  await click(`更多操作 ${recoveryNames.completed}`);
  await page.locator('.mbActionItem:has(svg.lucide-rotate-cw)').click();
  await click('返回详情');
  assert.equal(await page.evaluate(() => window.recoveryActions.length), 8, 'Cancelling protects the existing completed file');
  await click('关闭');
  await page.evaluate(names => {
    window.maobuEvents(Object.keys(names).map(status => ({ name: 'task-removed', payload: { id: `recovery-ui-${status}` } })));
    document.querySelector('.toast')?.click();
  }, recoveryNames);

  await click('排序与筛选');
  await page.waitForSelector('.inlineFilterDrawer');
  await click('文件大小');
  assert.equal(await page.$eval('.taskTitle', title => title.textContent), '开源数据集-2026.tar');
  await click('文件大小');
  assert.equal(await page.$eval('.taskTitle', title => title.textContent), '样片封面.png');
  await click('清除筛选');
  await click('异常待处理');
  assert.deepEqual(await page.$$eval('.taskTitle', titles => titles.map(title => title.textContent)), ['临时直链安装包.zip']);
  await click('清除筛选');
  await click('排序与筛选');
  await page.waitForSelector('.inlineFilterDrawer', { hidden: true });
  await click('搜索任务');
  await page.type('input[aria-label="搜索文件名、链接或标签"]', '工作资料');
  assert.deepEqual(await page.$$eval('.taskTitle', titles => titles.map(title => title.textContent)), ['Linux-2026-ARM64.iso']);
  await click('搜索任务');

  // Batch menu
  await click("批量操作"); await has("全部暂停"); await click("全部暂停（3）");
  assert.equal(await page.evaluate(() => window.batchCalls.at(-1).action), "pause_all");
  await page.evaluate(() => { document.querySelector(".toast")?.click(); });

  // 2-Tab TaskDetail: Progress + Segments + SpeedSpark
  await page.evaluate(() => {
    Array.from(document.querySelectorAll(".taskMain")).find(b => b.innerText.includes("Linux-2026-ARM64.iso")).click();
  });
  await has("实时速率曲线"); await has("并发分片"); await has("1/4 完成");
  await checkTaskConnectionDiagnostics({ page });
  for (const theme of ["light", "dark"]) {
    await page.emulateMediaFeatures([{ name: "prefers-color-scheme", value: theme }]);
    await page.screenshot({ path: join(out, `v2-detail-progress-${theme}.png`) });
  }
  await click("信息与操作");
  await checkTaskTagEditor({ page, click, has, out });
  await click("复制链接");
  assert.equal(await page.evaluate(() => window.copiedTexts.at(-1).text), "https://mirror.example.org/linux.iso");
  await page.evaluate(() => {
    Array.from(document.querySelectorAll(".sheet summary")).find(s => s.innerText.includes("响应与存储元信息")).click();
    Array.from(document.querySelectorAll(".sheet summary")).find(s => s.innerText.includes("高级策略与队列")).click();
  });
  await has("206"); await has("application/octet-stream"); await has("linux-2026-etag"); await has("支持 HTTP Range");
  assert.equal(await page.$eval(".taskProxyAuth input[type=password]", input => input.value), "");
  await checkTaskProxy({ page, click, has });
  const priorityField = 'input[aria-label="任务优先级"]';
  assert.equal(await page.$eval(priorityField, input => input.value), "-37");
  await click("保存高级策略");
  assert.equal(await page.evaluate(() => window.lastCall.args.priority), -37);
  assert.equal(await page.evaluate(() => window.lastCall.args.proxy_override), "https://proxy.example.org:8443");
  assert.equal(await page.evaluate(() => "proxy_auth" in window.lastCall.args), false);
  await page.locator(".taskProxyAuth .field:first-child input").fill("fixture-user");
  await page.locator(".taskProxyAuth input[type=password]").fill("fixture-password");
  await click("保存高级策略");
  assert.deepEqual(await page.evaluate(() => window.lastCall.args.proxy_auth), { username: "fixture-user", password: "fixture-password" });
  await page.waitForFunction(() => document.querySelector(".taskProxyAuth input[type=password]").value === "");
  const priorityCalls = await page.evaluate(() => window.phase4Calls.length);
  await page.locator(priorityField).fill("1001");
  await click("保存高级策略");
  await has("任务优先级须为 -1000 至 1000 的整数");
  assert.equal(await page.evaluate(() => window.phase4Calls.length), priorityCalls);
  await click("低优先");
  assert.equal(await page.$eval(priorityField, input => input.value), "1");
  await page.evaluate(() => {
    const input = document.querySelector('input[aria-label="最大重试次数"]');
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value").set.call(input, "8");
    input.dispatchEvent(new Event("input", { bubbles: true }));
  });
  await pickSelect(page, '[role="combobox"][aria-label="单任务重名策略"]', "skip");
  await pickSelect(page, '[role="combobox"][aria-label="单任务代理覆盖"]', "direct");
  await click("保存高级策略");
  assert.deepEqual(await page.evaluate(() => window.lastCall), {
    name: "task_update_advanced",
    args: { id: "http-seg", priority: 1, max_retries: 8, collision_policy: "skip", proxy_override: "", move_to_top: false },
  });
  await click("队列置顶");
  assert.equal(await page.evaluate(() => window.lastCall.args.move_to_top), true);
  await page.setViewport({ width: 320, height: 568, deviceScaleFactor: 1.25 });
  for (const theme of ["light", "dark"]) {
    await page.emulateMediaFeatures([{ name: "prefers-color-scheme", value: theme }]);
    await page.$eval('[aria-label="任务优先级预设"]', group => group.scrollIntoView({ block: "center" }));
    assert.equal(await page.$eval(".sheetBody", body => body.scrollWidth <= body.clientWidth), true);
    await page.screenshot({ path: join(out, `detail-priority-320-${theme}.png`) });
  }
  await page.setViewport({ width: 390, height: 844, deviceScaleFactor: 2 });
  await page.$eval(".taskTemplateForm", form => { form.parentElement.open = true; });
  await page.waitForSelector(".taskTemplateForm", { visible: true });
  const taskTemplateText = await page.$eval(".taskTemplateForm", form => form.innerText);
  assert.match(taskTemplateText, /mirror\.example\.org/);
  assert.match(taskTemplateText, /4 路/);
  await page.locator('.taskTemplateForm input[aria-label="模板名称"]').fill("镜像站传输参数");
  await click("保存域名模板");
  await has("已保存域名模板");
  assert.deepEqual(await page.evaluate(() => window.lastCall), {
    name: "domain_template_from_task", args: { id: "http-seg", name: "镜像站传输参数" },
  });
  for (const theme of ["light", "dark"]) {
    await page.emulateMediaFeatures([{ name: "prefers-color-scheme", value: theme }]);
    await page.screenshot({ path: join(out, `v4-detail-advanced-${theme}.png`) });
  }
  await click("关闭");

  // Failed task: Diagnosis + Rename + Refresh URL + Set Connections
  await page.evaluate(() => {
    Array.from(document.querySelectorAll(".taskMain")).find(b => b.innerText.includes("临时直链安装包.zip")).click();
  });
  await has("临时下载链接已失效");
  await click("查看原始错误（已脱敏）");
  await click("复制脱敏诊断");
  assert.match(await page.evaluate(() => window.copiedTexts.at(-1).text), /token=\*\*\*/);
  await click("信息与操作");
  await page.$eval(".taskNetworkSection > summary", summary => summary.click());
  await click("检查下载链接");
  assert.deepEqual(await page.evaluate(() => window.lastCall), { name: "precheck_url", args: { task_id: "failed-url" } });
  await page.waitForSelector('[aria-label="下载预检结果"]');
  await page.evaluate(() => {
    [...document.querySelectorAll(".taskNetworkSection > summary")].find(summary => summary.textContent === "任务重试与超时").click();
  });
  await click("自定义重试策略");
  await page.locator(".taskNetworkGrid label:first-child input").fill("45");
  await click("保存任务重试策略");
  assert.deepEqual(await page.evaluate(() => window.lastCall), {
    name: "task_update_advanced", args: { id: "failed-url", retry_policy: {
      connection_timeout_secs: 45, task_timeout_secs: null, max_retries: 5,
      backoff: "exponential", initial_backoff_ms: 1000, max_backoff_ms: 30000,
    } },
  });
  await has("刷新失效链接");
  await page.evaluate(() => { window.sourceBrowserUnavailable = true; });
  const updatesBeforeOpeningSource = await page.evaluate(() => window.refreshUrlCalls.length);
  await click("打开原链接");
  await has("没有可用的浏览器，请安装或启用浏览器后重试");
  assert.deepEqual(await page.evaluate(() => window.lastCall), { name: "task_open_source", args: { id: "failed-url" } });
  await page.evaluate(() => { window.sourceBrowserUnavailable = false; });
  await click("打开原链接");
  await page.waitForFunction(() => !document.body.innerText.includes("没有可用的浏览器"));
  assert.equal(await page.evaluate(() => window.refreshUrlCalls.length), updatesBeforeOpeningSource);
  await page.type('.sheet input[placeholder^="粘贴新的 HTTP(S) 下载链接"]', "https://cdn.example.org/fresh.zip");
  await click("更新链接");
  assert.deepEqual(await page.evaluate(() => window.lastCall), { name: "task_refresh_url", args: { id: "failed-url", url: "https://cdn.example.org/fresh.zip" } });
  await page.$eval(".taskRefreshFields > summary", summary => summary.click());
  assert.equal(await page.$$eval(".taskRefreshHeaderGrid input[type=password]", inputs => inputs.length), 2);
  for (const theme of ["light", "dark"]) {
    await page.emulateMediaFeatures([{ name: "prefers-color-scheme", value: theme }]);
    await page.setViewport({ width: 320, height: 568, deviceScaleFactor: 1.25 });
    await page.waitForFunction(() => {
      const body = document.querySelector(".sheetBody");
      return body.scrollWidth <= body.clientWidth;
    });
    await page.$eval(".taskRefreshFields", fields => fields.scrollIntoView({ block: "center" }));
    await page.screenshot({ path: join(out, `detail-refresh-${theme}.png`) });
  }
  await page.setViewport({ width: 390, height: 844, deviceScaleFactor: 2 });
  const refreshInput = '.sheet input[placeholder^="粘贴新的 HTTP(S) 下载链接"]';
  await page.locator(refreshInput).fill("http://cdn.example.org/reissued.zip");
  await page.locator(".taskRefreshHeaderGrid label:nth-child(2) input").fill("Example/1.0");
  await page.locator(".taskRefreshHeaderGrid label:nth-child(3) input").fill("sid=fixture");
  const callsBeforeInvalidRefresh = await page.evaluate(() => window.refreshUrlCalls.length);
  await click("更新并继续");
  await has("请使用 HTTPS 下载链接来更新 Cookie 或 Authorization");
  assert.equal(await page.evaluate(() => window.refreshUrlCalls.length), callsBeforeInvalidRefresh);
  await page.locator(refreshInput).fill("https://cdn.example.org/reissued.zip");
  await click("更新并继续");
  await has("链接已更新，已发起续传");
  assert.deepEqual(await page.evaluate(() => window.refreshUrlCalls.slice(-2)), [
    { name: "task_refresh_url", args: { id: "failed-url", url: "https://cdn.example.org/reissued.zip", header_updates: { "User-Agent": "Example/1.0", Cookie: "sid=fixture" } } },
    { name: "task_action", args: { id: "failed-url", action: "resume" } },
  ]);
  await page.evaluate(() => {
    Array.from(document.querySelectorAll(".sheet summary")).find(s => s.innerText.includes("重命名任务")).click();
  });
  await page.evaluate(() => {
    const input = document.querySelector('.sheet input[placeholder="输入新的文件名"]');
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value").set.call(input, "新安装包.zip");
    input.dispatchEvent(new Event("input", { bubbles: true }));
  });
  await click("保存文件名");
  assert.equal(await page.evaluate(() => window.lastCall.name), "task_rename");
  await click("关闭");

  await page.evaluate(() => {
    Array.from(document.querySelectorAll(".taskMain")).find(b => b.innerText.includes("样片封面.png")).click();
  });
  await click("复制 MD5");
  assert.equal(await page.evaluate(() => window.copiedTexts.at(-1).text), "0123456789abcdef".repeat(2));
  await click("重新校验");
  await has("完整性校验已完成");
  assert.deepEqual(await page.evaluate(() => window.lastCall), { name: "task_verify", args: { id: "done-img" } });
  await page.evaluate(() => { window.failTaskVerification = true; });
  await click("重新校验"); await has("MD5 校验不一致");
  await page.evaluate(() => { window.failTaskVerification = false; });
  await click("关闭");

  // Older Android WebViews need to fit a full digest even without overflow-wrap:anywhere.
  const shaFixture = { id: "sha-layout-ui", status: "completed", task_kind: "http", file_name: "SHA-256 布局检查.txt",
    url: "https://example.test/check.txt", source: "mobile", created_at: Date.now(),
    completed_at: Date.now(), total_bytes: 1024, downloaded_bytes: 1024, checksum_sha256: "0123456789abcdef".repeat(4) };
  await page.evaluate(task => window.maobuEvents([{ name: "task-updated", payload: { task } }]), shaFixture);
  await page.waitForFunction(name => [...document.querySelectorAll('.taskMain')].some(button => button.innerText.includes(name)), {}, shaFixture.file_name);
  const oldWrap = await page.addStyleTag({ content: ".taskDetailSheet .hash { overflow-wrap: normal !important; }" });
  await page.setViewport({ width: 320, height: 568, deviceScaleFactor: 1.25 });
  await page.evaluate(name => [...document.querySelectorAll('.taskMain')].find(button => button.innerText.includes(name)).click(), shaFixture.file_name);
  await page.waitForSelector('.taskDetailSheet .hash');
  await page.waitForFunction(() => {
    const sheet = document.querySelector('.taskDetailSheet .sheetBody');
    const tagButton = [...sheet.querySelectorAll('button')].find(button => button.textContent.includes('新建标签'));
    const bounds = tagButton.getBoundingClientRect();
    return sheet.scrollWidth <= sheet.clientWidth && bounds.left >= 0 && bounds.right <= window.innerWidth;
  });
  await click("复制 SHA-256");
  assert.equal(await page.evaluate(() => window.copiedTexts.at(-1).text), shaFixture.checksum_sha256);
  await click("关闭");
  await oldWrap.evaluate(style => style.remove());
  await page.setViewport({ width: 390, height: 844, deviceScaleFactor: 2 });
  await page.evaluate(id => window.maobuEvents([{ name: "task-removed", payload: { id } }]), shaFixture.id);

  // Completed multi-file BT tasks route exact selected members across file actions and viewers.
  await page.evaluate(() => {
    const paths = ["第一目录/同名样片.mp4", "第二目录/同名样片.mp4", "封面/成品封面.png", "未选/不应出现.png"];
    window.completedBtFiles = paths.map((path, index) => ({ index: index + 1, path, length_bytes: (index + 1) * 1024, selected: index < 3 }));
    const positions = "maobu_mobile_player_positions_v1";
    localStorage.setItem(positions, JSON.stringify({ ...JSON.parse(localStorage.getItem(positions) ?? "{}"),
      [JSON.stringify(["bt-completed-ui", paths[0]])]: { time: 28, updated: Date.now() },
      "bt-completed-ui": { time: 70, updated: Date.now() },
    }));
    const task = { id: "bt-completed-ui", status: "completed", task_kind: "bt", file_name: "合辑容器.mp4",
      bt_meta: { metadata_ready: true, selected_files: [1, 2, 3] }, completed_bt_files: paths.slice(0, 3),
      created_at: Date.now(), completed_at: Date.now(), total_bytes: 6144, downloaded_bytes: 6144, source: "mobile" };
    window.maobuEvents([{ name: "task-updated", payload: { task } }]);
  });
  const completedBtSelect = '[role="combobox"][aria-label="选择已下载文件"]';
  const completedBtLast = name => page.evaluate(command => window.completedBtCalls?.findLast(call => call.name === command)?.args, name);
  await has("合辑容器.mp4");
  await click("更多操作 合辑容器.mp4");
  await page.waitForSelector('.mbActionSheet[data-state="open"]');
  assert.deepEqual(await page.$$eval('.mbActionSheet .mbActionItem strong', items => items.map(item => item.textContent).filter(label =>
    ['选择已下载文件', '内置播放', '分享文件', '另存到手机目录'].includes(label))), ['选择已下载文件']);
  await page.$eval('.mbActionSheet .mbActionItem:has(svg.lucide-folder-output)', button => button.click());
  await page.waitForSelector(completedBtSelect);
  assert.deepEqual(await readSelectOptions(page, completedBtSelect),
    ["", "第一目录/同名样片.mp4", "第二目录/同名样片.mp4", "封面/成品封面.png"]);
  assert.equal(await getSelectValue(page, completedBtSelect), "");
  assert.equal(await page.$$eval('.sheet button', buttons => buttons.find(button => button.textContent === "打开文件")?.disabled), true);
  assert.equal(await completedBtLast("open"), undefined);

  await pickSelect(page, completedBtSelect, "第一目录/同名样片.mp4");
  await click("分享文件");
  assert.deepEqual(await completedBtLast("share_file"), { id: "bt-completed-ui", relative: "第一目录/同名样片.mp4" });
  await click("播放");
  await page.waitForSelector('.mpOverlay.native-player-active');
  assert.equal((await completedBtLast("native_player_load")).relative, "第一目录/同名样片.mp4");
  assert.equal((await completedBtLast("native_player_load")).startMs, 28000);
  await click("播放列表");
  await page.waitForSelector('.mpQueueItem[title="第一目录/同名样片.mp4"][aria-current="true"]');
  assert.equal(await page.$$eval('.mpQueueItem', items => items.length), 2);
  const btQueueViewport = page.viewport();
  await page.setViewport({ width: 320, height: 568, deviceScaleFactor: 1.25 });
  await page.waitForFunction(() => [...document.querySelectorAll('.mpQueueRow')].every(row => {
    const box = row.getBoundingClientRect();
    return box.left >= 0 && box.right <= window.innerWidth;
  }));
  await page.screenshot({ path: join(out, "bt-same-name-playlist-320.png") });
  await page.setViewport(btQueueViewport);
  await click("移出队列 第二目录/同名样片.mp4");
  await page.waitForSelector('.mpQueueItem[title="第二目录/同名样片.mp4"]', { hidden: true });
  await click("恢复队列");
  await page.$eval('.mpQueueItem[title="第二目录/同名样片.mp4"]', button => button.click());
  await page.waitForFunction(() => window.completedBtCalls.findLast(x => x.name === "native_player_load")?.args.relative === "第二目录/同名样片.mp4");
  assert.equal((await completedBtLast("native_player_load")).startMs, 0);
  await click("播放列表");
  await page.waitForSelector('.mpQueueItem[title="第二目录/同名样片.mp4"][aria-current="true"]');
  await page.$eval('.mpQueueItem[title="第一目录/同名样片.mp4"]', button => button.click());
  await page.waitForFunction(() => window.completedBtCalls.findLast(x => x.name === "media_subtitles")?.args.relative === "第一目录/同名样片.mp4");
  await page.evaluate(() => window.maobuEvents([{ name: "native-player-state", payload: {
    active: true, playing: false, ended: true, currentMs: 185000, durationMs: 185000,
  } }]));
  await page.waitForFunction(() => window.completedBtCalls.findLast(x => x.name === "native_player_load")?.args.relative === "第二目录/同名样片.mp4");
  await click("返回");
  await page.waitForSelector('.mpOverlay', { hidden: true });

  async function reopenCompletedBt() {
    await page.evaluate(() => [...document.querySelectorAll('.taskMain')].find(button => button.innerText.includes("合辑容器.mp4")).click());
    await page.waitForSelector(completedBtSelect);
  }
  await reopenCompletedBt();
  await pickSelect(page, completedBtSelect, "第二目录/同名样片.mp4");
  await click("另存到手机");
  assert.deepEqual(await completedBtLast("export"), { id: "bt-completed-ui", relative: "第二目录/同名样片.mp4" });
  await click("播放");
  await page.waitForSelector('.mpOverlay.native-player-active');
  assert.equal((await completedBtLast("native_player_load")).relative, "第二目录/同名样片.mp4");
  assert.equal((await completedBtLast("native_player_load")).startMs, 0);
  await page.waitForFunction(() => window.completedBtCalls.findLast(x => x.name === "media_subtitles")?.args.relative === "第二目录/同名样片.mp4");
  assert.deepEqual(await completedBtLast("media_subtitles"), { id: "bt-completed-ui", relative: "第二目录/同名样片.mp4" });
  await click("字幕");
  await click("同名样片.zh.vtt");
  await click("外观");
  await page.waitForFunction(() => document.querySelector(".mpSubtitleSample .mpCueText")?.textContent === "第二个同名视频的字幕");
  await page.evaluate(() => window.maobuBack());
  await click("返回");
  await page.waitForSelector('.mpOverlay', { hidden: true });

  await reopenCompletedBt();
  await pickSelect(page, completedBtSelect, "封面/成品封面.png");
  await click("看图");
  await page.waitForSelector('.mvOverlay');
  await page.waitForFunction(() => window.completedBtCalls.some(call => call.name === "preview_prepare"));
  await click("图片信息");
  await page.waitForFunction(() => window.completedBtCalls.some(call => call.name === "image_file_info"));
  assert.deepEqual(await completedBtLast("preview_prepare"), { id: "bt-completed-ui", relative: "封面/成品封面.png" });
  assert.deepEqual(await completedBtLast("image_file_info"), { id: "bt-completed-ui", relative: "封面/成品封面.png" });
  await page.evaluate(() => window.maobuBack());
  await page.waitForSelector('.mvInfoMask', { hidden: true });
  await page.evaluate(() => window.maobuBack());
  await page.waitForSelector('.mvOverlay', { hidden: true });
  await click("媒体库");
  await page.waitForSelector('.mlRoot');
  assert.equal(await page.$eval('.mlRoot', root => root.innerText.includes("合辑容器.mp4")), false);
  for (const label of ["打开视频 第一目录/同名样片.mp4", "打开视频 第二目录/同名样片.mp4", "打开图片 封面/成品封面.png"]) {
    await page.waitForSelector(`.mlRoot [aria-label="${label}"]`);
  }
  assert.equal(await page.$('.mlRoot [aria-label="打开图片 未选/不应出现.png"]'), null);
  await page.click('.topBar [data-media-search-toggle]');
  await page.waitForSelector('.mlSearch input');
  await page.type('.mlSearch input', "第二目录");
  await page.waitForFunction(() => document.querySelectorAll('.mlCard').length === 1);
  await click("打开视频 第二目录/同名样片.mp4");
  await page.waitForSelector('.mpOverlay.native-player-active');
  assert.equal((await completedBtLast("native_player_load")).relative, "第二目录/同名样片.mp4");
  await click("返回");
  await page.waitForSelector('.mpOverlay', { hidden: true });
  await click("清空媒体搜索");
  await page.click('.topBar [data-media-search-toggle]');
  await page.waitForSelector('.mlSearchBar', { hidden: true });

  const mediaOpenChoice = '[role="combobox"][aria-label="媒体打开方式"]';
  await click("下载设置");
  await openHub("downloads");
  await page.waitForSelector(mediaOpenChoice);
  assert.equal(await page.$$eval("select", nodes => nodes.length), 0, "Settings must use CustomSelect instead of raw <select>");
  assert.equal(await getSelectValue(page, mediaOpenChoice), "builtin");
  await pickSelect(page, mediaOpenChoice, "system");
  await click("保存设置");
  await page.waitForFunction(() => window.lastSavedSettings?.open_file_action === "system");
  await backToHub();
  await click("任务列表");
  const openSystem = '[aria-label="用系统应用打开"]';
  const doneVideoRow = '.taskRow:has([aria-label="更多操作 航拍城市夜景-4K.mp4"])';
  const doneImageRow = '.taskRow:has([aria-label="更多操作 样片封面.png"])';
  await page.$eval(`${doneVideoRow} ${openSystem}`, button => button.click());
  assert.deepEqual(await page.evaluate(() => window.fileOpenCalls.at(-1)), { id: "done-vid" });
  await page.$eval(`${doneImageRow} ${openSystem}`, button => button.click());
  assert.deepEqual(await page.evaluate(() => window.fileOpenCalls.at(-1)), { id: "done-img" });
  assert.equal(await page.$('.mpOverlay, .mvOverlay'), null);
  await click("更多操作 航拍城市夜景-4K.mp4");
  await page.waitForSelector('.mbActionSheet .mbActionItem');
  assert.deepEqual(await page.$$eval('.mbActionSheet .mbActionItem strong', items => items.slice(0, 2).map(item => item.textContent)),
    ["用系统应用打开", "内置播放"]);
  await page.locator('.mbActionSheet .mbActionItem:has(svg.lucide-play)').click();
  await page.waitForSelector('.mpOverlay');
  await click("返回");
  await page.waitForSelector('.mpOverlay', { hidden: true });

  await reopenCompletedBt();
  await pickSelect(page, completedBtSelect, "第二目录/同名样片.mp4");
  assert.equal(await page.$eval('.taskDetailSheet .tools button.primary:has(svg.lucide-external-link)',
    button => button.textContent.trim()), "打开文件");
  await click("打开文件");
  assert.deepEqual(await completedBtLast("open"), { id: "bt-completed-ui", relative: "第二目录/同名样片.mp4" });
  await click("关闭");
  await click("媒体库");
  await click("打开图片 封面/成品封面.png");
  assert.deepEqual(await completedBtLast("open"), { id: "bt-completed-ui", relative: "封面/成品封面.png" });
  assert.equal(await page.$('.mvOverlay'), null);
  await page.evaluate(() => { window.failFileOpen = true; });
  await click("打开视频 第一目录/同名样片.mp4");
  await has("没有可打开此文件的应用");
  assert.equal(await page.$('.mpOverlay'), null);
  await page.evaluate(() => { window.failFileOpen = false; });
  await click("下载设置");
  await openHub("downloads");
  await page.waitForSelector(mediaOpenChoice);
  assert.equal(await getSelectValue(page, mediaOpenChoice), "system");
  await pickSelect(page, mediaOpenChoice, "builtin");
  await click("保存设置");
  await page.waitForFunction(() => window.lastSavedSettings?.open_file_action === "builtin");
  await backToHub();
  await click("任务列表");
  await page.evaluate(() => window.maobuEvents([{ name: "task-removed", payload: { id: "bt-completed-ui" } }]));

  // 4. Dedicated Media Library Tab -> Fullscreen Player (360x800 portrait & 800x360 landscape Precision Cinema Dock) -> Image Viewer
  await click("媒体库");
  await has("航拍城市夜景-4K.mp4"); await has("样片封面.png");

  // Local image sessions show exactly the system selection and release their own tokens on return.
  const localImageViewport = page.viewport();
  await page.setViewport({ width: 320, height: 568, deviceScaleFactor: 1.25 });
  for (const theme of ["light", "dark"]) {
    await page.emulateMediaFeatures([{ name: "prefers-color-scheme", value: theme }]);
    await page.waitForFunction(() => {
      const row = document.querySelector(".topBar .iconGroup");
      const pickers = row ? [
        row.querySelector("[data-media-import-video]"),
        row.querySelector("[data-media-import-image]"),
      ].filter(Boolean) : [];
      return row && pickers.length === 2 && row.scrollWidth <= row.clientWidth && pickers.every(button => {
        const box = button.getBoundingClientRect();
        return box.width > 0 && box.height > 0
          && button.contains(document.elementFromPoint(box.left + box.width / 2, box.top + box.height / 2));
      });
    });
    await page.screenshot({ path: join(out, `media-local-pickers-320-${theme}.png`) });
  }
  await page.setViewport(localImageViewport);
  await page.emulateMediaFeatures([{ name: "prefers-color-scheme", value: "light" }]);
  const beforePickingPhotos = await page.evaluate(() => window.taskAddCalls.length);
  await page.evaluate(() => {
    const photo = (index, name, size) => ({ token: `picked-photo-${index}`, name, size, mime: "image/png", url: `/local-image/picked-photo-${index}` });
    window.localImageSelections = [null, { skipped: 0, items: [photo(1, "单选照片.png", 256)] },
      { skipped: 0, items: [photo(2, "所选图集 A.png", 256), photo(3, "所选图集 B.png", 0)] }];
  });
  await click("打开本地图片");
  await page.waitForSelector('button[aria-label="打开本地图片"]:not(:disabled)');
  assert.equal(await page.$(".mvOverlay"), null);
  await click("打开本地图片");
  await page.waitForFunction(() => document.querySelector('.mvCanvasImg[alt="单选照片.png"]')?.naturalWidth === 32);
  assert.equal(await page.$(".mvFilmstrip"), null);
  await page.click('.mvTopBar button[aria-label="返回"]');
  await page.waitForFunction(() => window.localImageCalls.some(call => call.name === "release_local_images"));
  await click("打开本地图片");
  await page.waitForFunction(() => document.querySelector('.mvCanvasImg[alt="所选图集 A.png"]')?.naturalWidth === 32);
  assert.deepEqual(await page.$$eval(".mvFilmstrip button", buttons => buttons.map(button => button.getAttribute("aria-label"))),
    ["第 1 张 所选图集 A.png", "第 2 张 所选图集 B.png"]);
  await click("下一张");
  await page.waitForFunction(() => document.querySelector('.mvCanvasImg[alt="所选图集 B.png"]')?.naturalWidth === 32);
  await click("图片信息");
  await has("大小未知");
  assert.equal(await page.$eval(".mvInfoDrawer", drawer => drawer.textContent.includes("本机图片") && !drawer.textContent.includes("查看任务详情")), true);
  await click("关闭图片信息");
  await click("第 1 张 所选图集 A.png");
  await page.waitForFunction(() => document.querySelector('.mvCanvasImg[alt="所选图集 A.png"]')?.naturalWidth === 32);
  await page.click('.mvTopBar button[aria-label="返回"]');
  await page.waitForFunction(() => window.localImageCalls.filter(call => call.name === "release_local_images").length === 2);
  assert.deepEqual(await page.evaluate(() => window.localImageCalls.filter(call => call.name === "release_local_images").map(call => call.args.tokens)),
    [["picked-photo-1"], ["picked-photo-2", "picked-photo-3"]]);
  assert.equal(await page.evaluate(() => window.taskAddCalls.length), beforePickingPhotos);

  await page.evaluate(() => {
    window.localVideoSelections = [null,
      { items: [{ token: "picked-video-one", name: "本机样片 1.mp4", size: 4096 }], skipped: 0 },
      { items: [{ token: "picked-video-two", name: "本机样片 2.mp4", size: 8192 }], skipped: 0 }];
  });
  await click("打开本地视频");
  await page.waitForSelector('button[aria-label="打开本地视频"]:not(:disabled)');
  assert.equal(await page.$(".mpOverlay"), null);
  await click("打开本地视频");
  await page.waitForSelector(".mpOverlay.native-player-active");
  await has("本机样片 1.mp4");
  await checkLocalSubtitleImport({ page, click, has });
  await click("播放倍速");
  await click("3x");
  await has("倍速：3x");
  assert.match(await page.$eval(".mpRateBtn", rate => rate.textContent), /^3(?:\.0)?×$/);
  await nativePosition(400, { durationMs: 8000, rate: 2 });
  await has("无法使用 3x，当前为 2x");
  assert.match(await page.$eval(".mpRateBtn", rate => rate.textContent), /^2(?:\.0)?×$/);
  await page.evaluate(() => { window.mockEffectiveRate = 2; window.mockReject3x = true; });
  await click("播放倍速");
  await click("3x");
  await has("无法使用 3x，当前为 2x");
  await click("播放倍速");
  await page.waitForSelector('.mpChip[aria-pressed="true"]');
  assert.equal(await page.$eval('.mpChip[aria-pressed="true"]', rate => rate.textContent), "2x");
  await page.evaluate(() => { window.mockReject3x = false; });
  await click("3x");
  await has("倍速：3x");
  await page.evaluate(() => { window.mockReject3x = true; });
  await click("播放列表");
  await click("添加本地视频");
  await has("本机样片 2.mp4");
  await page.evaluate(() => {
    [...document.querySelectorAll("button.mpQueueItem")].find(button => button.innerText.includes("本机样片 2.mp4")).click();
  });
  await page.waitForFunction(() => window.localVideoCalls?.some(call => call.name === "native_player_load_local" && call.args.token === "picked-video-two"));
  assert.equal(await page.$eval(".mpTitle strong", title => title.textContent), "本机样片 2.mp4");
  await has("无法使用 3x，当前为 1x");
  assert.equal(await page.evaluate(() => window.localVideoCalls.find(call => call.args.token === "picked-video-two").args.rate), 3);
  assert.deepEqual(await page.evaluate(() => window.nativeRateCalls), [3, 3, 3]);
  await page.evaluate(() => { window.mockReject3x = false; });
  await click("返回");
  await page.waitForSelector(".mpOverlay", { hidden: true });
  await page.waitForFunction(() => window.localVideoCalls?.some(call => call.name === "release_local_videos"));
  assert.deepEqual(await page.evaluate(() => window.localVideoCalls.filter(call => call.name === "native_player_load_local").map(call => [call.args.token, "id" in call.args, "uri" in call.args])), [
    ["picked-video-one", false, false], ["picked-video-two", false, false],
  ]);
  assert.deepEqual(await page.evaluate(() => window.localVideoCalls.find(call => call.name === "release_local_videos").args.tokens), ["picked-video-one", "picked-video-two"]);
  assert.equal(await page.$$eval(".mlCard", cards => cards.length), 2, "Local files should never enter the downloaded media library");

  // Exercise skip actions and cancellation through the native player event dispatcher.
  const skipNotice = ".mpSkipToast";
  const expectPlayingEpisode = async number => {
    await page.waitForFunction((number) => document.querySelector(".mpTitle strong")?.textContent === `片头片尾样片第 ${number} 集.mp4`
      && document.querySelector('.mpDock button[aria-label="暂停"]'), {}, number);
  };
  await page.evaluate(() => {
    window.mockLocalVideoDurationMs = 185000;
    window.localVideoSelections = [{ skipped: 0, items: [1, 2, 3].map(number => ({
      token: `skips-${number}`, name: `片头片尾样片第 ${number} 集.mp4`, size: 4096,
    })) }];
    window.nativePlayerSeeks = [];
    localStorage.setItem("maobu_player_skip_intro_outro_config", JSON.stringify({
      enabled: true, autoDetect: false, defaultIntroSeconds: 30, defaultOutroSeconds: 30, autoPlayNextOnOutro: true,
    }));
  });
  await page.setViewport({ width: 320, height: 568, deviceScaleFactor: 1.25 });
  await click("打开本地视频");
  await expectPlayingEpisode(1);
  await nativePosition(1000);
  await has("已跳过片头 30 秒");
  await page.click(`${skipNotice} button`);
  await nativePosition(1000);
  assert.deepEqual(await page.evaluate(() => window.nativePlayerSeeks), [30000, 0]);
  await nativePosition(160000);
  await page.waitForSelector(`${skipNotice} [role="timer"]`, { visible: true });
  assert.equal(await page.$eval(`${skipNotice} [role="timer"]`, timer => timer.textContent), "5 秒");
  const skipButtonRects = await page.$eval(skipNotice, async panel => {
    await Promise.all(panel.getAnimations().map(anim => anim.finished.catch(() => {})));
    return [...panel.querySelectorAll("button")].map(button => {
      const rect = button.getBoundingClientRect();
      return { text: button.innerText, left: rect.left, right: rect.right, height: rect.height, innerWidth: window.innerWidth };
    });
  });
  assert(
    skipButtonRects.every(r => r.left >= 0 && r.right <= r.innerWidth && r.height >= 44),
    "Skip actions should be fully reachable at 320 CSS pixels: " + JSON.stringify(skipButtonRects),
  );
  for (const theme of ["light", "dark"]) {
    await page.emulateMediaFeatures([{ name: "prefers-color-scheme", value: theme }]);
    await page.screenshot({ path: join(out, `player-skip-${theme}.png`) });
  }

  await nativePosition(161000, { buffering: true });
  await page.waitForSelector(skipNotice, { hidden: true });
  await nativePosition(161000);
  await page.waitForSelector(skipNotice, { visible: true });
  await click("暂停");
  await nativePosition(162000);
  await page.waitForSelector(skipNotice, { hidden: true });
  await new Promise(resolve => setTimeout(resolve, 5100));
  assert.equal(await page.$eval(".mpTitle strong", title => title.textContent), "片头片尾样片第 1 集.mp4");
  await click("播放");
  await nativePosition(162000);
  assert.equal(await page.$(skipNotice), null);

  await page.setViewport({ width: 800, height: 360, deviceScaleFactor: 1.25 });
  await click("下一项");
  await expectPlayingEpisode(2);
  await nativePosition(160000);
  await page.waitForSelector(skipNotice, { visible: true });
  const range = await page.$eval('.mpDock input[aria-label="播放进度"]', input => {
    const bounds = input.getBoundingClientRect();
    return { x: bounds.x + bounds.width / 2, y: bounds.y + bounds.height / 2 };
  });
  await page.mouse.move(range.x, range.y);
  await page.mouse.down();
  await page.waitForSelector(skipNotice, { hidden: true });
  await nativePosition(162000);
  await page.mouse.up();
  await page.waitForFunction(() => window.nativePlayerSeeks.length === 3);
  await nativePosition(163000);
  assert.equal(await page.$(skipNotice), null);

  // Starting the next episode resets the decision. Finishing the credits still plays the queue normally.
  await click("上一项");
  await expectPlayingEpisode(1);
  await nativePosition(160000);
  await click("播完片尾");
  await nativePosition(162000);
  assert.equal(await page.$(skipNotice), null);
  await nativePosition(185000, { playing: false, ended: true });
  await expectPlayingEpisode(2);
  await nativePosition(160000);
  await click("立即跳过");
  await expectPlayingEpisode(3);

  await click("上一项");
  await expectPlayingEpisode(2);
  await nativePosition(160000);
  await expectPlayingEpisode(3);
  await click("上一项");
  await expectPlayingEpisode(2);
  await nativePosition(160000);
  await page.waitForSelector(skipNotice, { visible: true });
  await click("下一项");
  await expectPlayingEpisode(3);
  await nativePosition(160000);
  assert.equal(await page.$(skipNotice), null);
  await click("上一项");
  await expectPlayingEpisode(2);
  await nativePosition(160000);
  await page.waitForSelector(skipNotice, { visible: true });
  await click("返回");
  await page.waitForSelector(".mpOverlay", { hidden: true });
  await page.evaluate(() => {
    delete window.mockLocalVideoDurationMs;
    localStorage.removeItem("maobu_player_skip_intro_outro_config");
  });
  await page.setViewport({ width: 390, height: 844, deviceScaleFactor: 2 });

  for (const theme of ["light", "dark"]) {
    await page.emulateMediaFeatures([{ name: "prefers-color-scheme", value: theme }]);
    await page.screenshot({ path: join(out, `v2-media-${theme}.png`) });
  }
  await page.setViewport({ width: 360, height: 800, deviceScaleFactor: 2 });
  await page.evaluate(() => window.maobuEvents([{ name: "task-updated", payload: { task: {
    id: "done-vid-two", file_name: "样片队列第 2 集.mp4", status: "completed", created_at: Date.now(),
    downloaded_bytes: 10485760, total_bytes: 10485760, speed: 0, task_kind: "http", url: "https://media.example.org/next.mp4",
  } } }]));
  await click("打开视频 航拍城市夜景-4K.mp4");
  await page.waitForSelector("video");
  await page.waitForSelector(".mpDock");
  await checkLocalSubtitleImport({ page, click, has, downloaded: true });
  await click("播放列表");
  await click("搜索与排序");
  await page.locator(".mpQueueFilters input").fill("第 2 集");
  assert.deepEqual(await page.$$eval(".mpQueueText > span", nodes => nodes.map(node => node.textContent)), ["样片队列第 2 集.mp4"]);
  await page.focus(".mpQueueFilters input");
  await page.keyboard.down("Control"); await page.keyboard.press("KeyA"); await page.keyboard.up("Control");
  await page.keyboard.press("Backspace");
  await page.waitForFunction(() => document.querySelectorAll(".mpQueueItem").length === 2);
  await pickSelect(page, '.mpQueueFilters [role="combobox"]', "size-desc");
  assert.deepEqual(await page.$$eval(".mpQueueText > span", nodes => nodes.map(node => node.textContent)), ["航拍城市夜景-4K.mp4", "样片队列第 2 集.mp4"]);
  await pickSelect(page, '.mpQueueFilters [role="combobox"]', "size-asc");
  assert.deepEqual(await page.$$eval(".mpQueueText > span", nodes => nodes.map(node => node.textContent)), ["样片队列第 2 集.mp4", "航拍城市夜景-4K.mp4"]);
  await page.waitForFunction(() => {
    const drawer = document.querySelector(".mpDrawer");
    return drawer && getComputedStyle(drawer).transform === "none";
  });
  await page.screenshot({ path: join(out, "player-queue-search.png") });
  await click("移出队列 样片队列第 2 集.mp4");
  await page.waitForFunction(() => document.querySelector('.mpQueueItem[aria-current="true"] .mpQueueText span')?.textContent === "航拍城市夜景-4K.mp4"
    && document.querySelectorAll(".mpQueueItem").length === 1);
  assert.equal(await page.$('.mpDock button[aria-label="下一项"]'), null);
  await click("关闭面板");
  await click("播放列表");
  await click("恢复队列");
  await page.waitForFunction(() => document.querySelectorAll(".mpQueueItem").length === 2);
  await page.setViewport({ width: 320, height: 568, deviceScaleFactor: 1.25 });
  for (const theme of ["light", "dark"]) {
    await page.emulateMediaFeatures([{ name: "prefers-color-scheme", value: theme }]);
    await page.waitForFunction(() => {
      const drawer = document.querySelector(".mpDrawerBody");
      const remove = drawer?.querySelector(".mpQueueRemove");
      return drawer && drawer.scrollWidth <= drawer.clientWidth && remove?.offsetWidth >= 44 && remove?.offsetHeight >= 44
        && getComputedStyle(drawer.closest(".mpDrawer")).transform === "none"
        && getComputedStyle(drawer.closest(".mpDrawerMask")).opacity === "1";
    });
    await page.screenshot({ path: join(out, `player-queue-edit-${theme}.png`) });
  }
  await page.setViewport({ width: 360, height: 800, deviceScaleFactor: 2 });
  await click("仅保留当前");
  await page.waitForFunction(() => document.querySelectorAll(".mpQueueItem").length === 1);
  assert.equal(await page.$eval(".mpTopBar strong", node => node.textContent), "航拍城市夜景-4K.mp4");
  await click("恢复队列");
  await page.waitForFunction(() => document.querySelectorAll(".mpQueueItem").length === 2);
  await click("关闭面板");
  await click("播放倍速");
  await click("顺序连播"); await click("列表循环"); await click("单曲循环");
  await has("随机播放");
  await click("关闭面板");
  await new Promise(r => setTimeout(r, 220));
  const portraitAudit = await page.evaluate(() => {
    const dock = document.querySelector(".mpDock");
    const top = document.querySelector(".mpTopBar");
    const btns = Array.from(document.querySelectorAll(".mpDock button, .mpTopBar button"));
    const rate = document.querySelector(".mpRateBtn");
    const times = Array.from(document.querySelectorAll(".mpDock .mpTime"));
    return {
      dockOverflow: dock.scrollWidth - dock.clientWidth,
      topOverflow: top.scrollWidth - top.clientWidth,
      maxRight: Math.max(...btns.map(b => b.getBoundingClientRect().right)),
      minLeft: Math.min(...btns.map(b => b.getBoundingClientRect().left)),
      rateHeight: rate ? rate.getBoundingClientRect().height : 0,
      maxTimeHeight: Math.max(0, ...times.map(t => t.getBoundingClientRect().height)),
      innerWidth: window.innerWidth,
    };
  });
  assert(portraitAudit.dockOverflow <= 1, `360px portrait dock overflow: ${JSON.stringify(portraitAudit)}`);
  assert(portraitAudit.topOverflow <= 1, `360px portrait topBar overflow: ${JSON.stringify(portraitAudit)}`);
  assert(portraitAudit.minLeft >= 0 && portraitAudit.maxRight <= portraitAudit.innerWidth + 1, `360px portrait button clipped: ${JSON.stringify(portraitAudit)}`);
  assert(portraitAudit.rateHeight <= 42 && portraitAudit.maxTimeHeight <= 24, `360px portrait text wrapped: ${JSON.stringify(portraitAudit)}`);
  await page.screenshot({ path: join(out, "v6-player-portrait-360.png") });
  await page.screenshot({ path: join(out, "v2-player-dark.png") });

  // Volume boost popover toggle & geometry inside 360px portrait
  await click("音量增益");
  await page.waitForSelector(".mpVolPopover");
  const popRect = await page.$eval(".mpVolPopover", el => {
    const r = el.getBoundingClientRect();
    return { left: r.left, right: r.right, innerWidth: window.innerWidth };
  });
  assert(popRect.left >= 0 && popRect.right <= popRect.innerWidth + 1, `Volume popover overflow: ${JSON.stringify(popRect)}`);
  await page.focus('.mpVolPopover input[type="range"]');
  for (let i = 0; i < 10; i++) await page.keyboard.press("ArrowRight");
  await has("150%");
  await click("音量增益");

  // 800x360 Landscape Precision Cinema Dock single-row geometry
  await page.setViewport({ width: 800, height: 360, deviceScaleFactor: 2 });
  await page.evaluate(() => window.maobuEvents([{ name: "orientation-changed", payload: { landscape: true } }]));
  await page.waitForSelector(".mpLandscapeRow");
  await click("下一项");
  await page.waitForFunction(() => document.querySelector(".mpTopBar strong")?.textContent === "样片队列第 2 集.mp4");
  await click("下一项");
  await page.waitForFunction(() => document.querySelector(".mpTopBar strong")?.textContent === "航拍城市夜景-4K.mp4");
  await new Promise(r => setTimeout(r, 220));
  const landscapeAudit = await page.evaluate(() => {
    const dock = document.querySelector(".mpDock");
    const row = document.querySelector(".mpLandscapeRow");
    const btns = Array.from(document.querySelectorAll(".mpDock button, .mpTopBar button"));
    return {
      dockOverflow: dock.scrollWidth - dock.clientWidth,
      rowOverflow: row.scrollWidth - row.clientWidth,
      maxRight: Math.max(...btns.map(b => b.getBoundingClientRect().right)),
      minLeft: Math.min(...btns.map(b => b.getBoundingClientRect().left)),
      innerWidth: window.innerWidth,
    };
  });
  assert(landscapeAudit.dockOverflow <= 1 && landscapeAudit.rowOverflow <= 1, `800px landscape dock overflow: ${JSON.stringify(landscapeAudit)}`);
  assert(landscapeAudit.minLeft >= 0 && landscapeAudit.maxRight <= landscapeAudit.innerWidth + 1, `800px landscape button clipped: ${JSON.stringify(landscapeAudit)}`);
  await page.screenshot({ path: join(out, "v6-player-landscape-800.png") });
  await page.evaluate(() => window.maobuEvents([{ name: "orientation-changed", payload: { landscape: false } }]));
  await page.setViewport({ width: 390, height: 844, deviceScaleFactor: 2 });
  await click("播放列表");
  await click("仅保留当前");
  await click("关闭面板");
  await page.waitForSelector(".mpDrawer", { hidden: true });
  await page.evaluate(() => window.maobuBack());
  await page.waitForSelector(".mpOverlay", { hidden: true });
  await has("样片队列第 2 集.mp4");
  await click("打开视频 航拍城市夜景-4K.mp4");
  await click("播放列表");
  await page.waitForFunction(() => document.querySelectorAll(".mpQueueItem").length === 2);
  await click("关闭面板");
  await click("返回");
  await page.waitForSelector(".mpOverlay", { hidden: true });
  await page.evaluate(() => window.maobuEvents([{ name: "task-removed", payload: { id: "done-vid-two" } }]));

  await page.evaluate(() => window.maobuEvents([{ name: "task-updated", payload: { task: {
    id: "done-img-two", file_name: "另一张图片.png", status: "completed", created_at: Date.now(),
    downloaded_bytes: 204800, total_bytes: 204800, speed: 0, task_kind: "http", url: "https://cdn.example.org/cover-two.png",
  } } }]));
  await click("打开图片 样片封面.png");
  await page.waitForSelector(".mvCanvasImg.hasDimensions");
  assert.match(await page.$eval(".mvScaleLabel", node => node.textContent), /^\d{1,2}%$/);
  await click("原始尺寸");
  assert.equal(await page.$eval(".mvScaleLabel", node => node.textContent), "100%");
  assert.equal(await page.$eval(".mvCanvasImg", node => node.getBoundingClientRect().width), 1600);
  await page.keyboard.press("0");
  assert.match(await page.$eval(".mvScaleLabel", node => node.textContent), /^\d{1,2}%$/);
  const viewportHeight = await page.$eval(".mvStage", node => {
    const rect = node.getBoundingClientRect();
    return Math.round(rect.top + rect.height / 2);
  });
  const touch = await page.createCDPSession();
  await touch.send("Input.dispatchTouchEvent", { type: "touchStart", touchPoints: [{ x: 80, y: viewportHeight, id: 1 }, { x: 160, y: viewportHeight, id: 2 }] });
  await touch.send("Input.dispatchTouchEvent", { type: "touchMove", touchPoints: [{ x: 30, y: viewportHeight, id: 1 }, { x: 210, y: viewportHeight, id: 2 }] });
  await touch.send("Input.dispatchTouchEvent", { type: "touchEnd", touchPoints: [] });
  await touch.detach();
  assert(await page.$eval(".mvCanvasImg", node => /translate\([1-9][\d.]*px, 0px\) scale\(2\.25\)/.test(node.style.transform)), "pinch pans toward the off-center anchor");
  await page.keyboard.press("0");
  const previousImage = await page.$('.mvNavPrev') !== null;
  await page.keyboard.press(previousImage ? "ArrowLeft" : "ArrowRight");
  await has("另一张图片.png");
  assert.equal(await page.$eval(".mvTitle strong", node => node.textContent), "另一张图片.png");
  await page.keyboard.press(previousImage ? "ArrowRight" : "ArrowLeft");
  assert.equal(await page.$eval(".mvTitle strong", node => node.textContent), "样片封面.png");
  await page.waitForSelector(".mvCanvasImg.hasDimensions");
  await click("更多看图工具");
  await click("水平翻转");
  assert.match(await page.$eval(".mvCanvasImg", node => node.style.transform), /scaleX\(-1\)/);
  await click("滤镜：原图");
  await page.waitForSelector(".mvFilter-contrast");
  await click("滤镜：高对比");
  await page.waitForSelector(".mvFilter-grayscale");
  await click("滤镜：黑白");
  await page.waitForSelector(".mvFilter-invert");
  await click("透明棋盘格");
  await page.waitForSelector(".mvStage.mvCheckerboard");
  await page.screenshot({ path: join(out, "viewer-tools.png") });
  await click("播放幻灯片");
  await page.waitForFunction(() => document.querySelector(".mvTitle strong")?.textContent === "另一张图片.png", { timeout: 5500 });
  await page.waitForFunction(() => document.querySelector(".mvTitle strong")?.textContent === "样片封面.png", { timeout: 5500 });
  await click("暂停幻灯片");
  await page.waitForSelector('.mvTopBar button[aria-label="暂停幻灯片"]', { hidden: true });
  await click("图片信息");
  await page.waitForFunction(() => document.querySelector(".mvInfoBody")?.innerText.includes("修改时间"));
  const infoViewport = page.viewport();
  await page.setViewport({ width: 320, height: 568, deviceScaleFactor: 1.25 });
  await page.waitForFunction(() => {
    const body = document.querySelector(".mvInfoBody");
    return body && parseFloat(getComputedStyle(body).paddingLeft) >= 12 && body.scrollWidth <= body.clientWidth + 1;
  });
  await page.setViewport(infoViewport);
  await click("复制图片");
  await has("已复制原图");
  assert.deepEqual(await page.evaluate(() => window.phase4Calls.at(-1)), { name: "image_copy", id: "done-img" });
  await click("分享图片");
  assert.deepEqual(await page.evaluate(() => window.phase4Calls.at(-1)), { name: "share_file", id: "done-img" });
  await page.evaluate(() => window.maobuBack());
  await page.waitForSelector(".mvInfoDrawer", { hidden: true });
  assert(await page.$(".mvOverlay"));
  await page.screenshot({ path: join(out, "v2-viewer-dark.png") });
  await page.evaluate(() => window.maobuBack());
  await page.evaluate(() => window.maobuEvents([{ name: "task-removed", payload: { id: "done-img-two" } }]));

  // 5. Settings Hub Inline Theme & Sub-pages: Downloads, Alerts, Network/Proxy/Tracker, Data/Tags
  await click("下载设置");
  await click("浅色");
  assert.equal(await page.evaluate(() => document.documentElement.dataset.theme), "light");
  await click("深色");
  assert.equal(await page.evaluate(() => document.documentElement.dataset.theme), "dark");
  await click("跟随系统");
  await openHub("downloads");
  await page.evaluate(() => window.maobuEvents([{ name: "network", payload: true }, { name: "metered", payload: true }]));
  await has("当前为计量网络");
  await page.evaluate(() => window.maobuEvents([{ name: "network", payload: false }, { name: "metered", payload: false }]));
  await has("当前离线");
  await page.evaluate(() => window.maobuEvents([{ name: "network", payload: true }, { name: "metered", payload: false }]));
  await has("当前为非计量网络");
  await backToHub();
  await openHub("alerts");
  await page.waitForFunction(() => Number.isInteger(window.notificationAccessReads));
  const readsBeforeNotificationResume = await page.evaluate(() => window.notificationAccessReads);
  await page.evaluate(() => {
    window.notificationAccess = { appEnabled: false, completed: "blocked", failed: "blocked" };
    window.dispatchEvent(new Event("maobu-notification-resumed"));
  });
  await has("Android 系统已关闭应用通知");
  assert.equal(await page.evaluate(() => window.notificationAccessReads), readsBeforeNotificationResume + 1);
  assert.equal(await page.$eval('[aria-label="下载通知"]', control => control.getAttribute("aria-checked")), "true");
  await click("打开系统通知设置");
  assert.deepEqual(await page.evaluate(() => window.notificationSettingsCalls), [{}]);
  await page.evaluate(() => {
    window.notificationAccess = { appEnabled: true, completed: "blocked", failed: "not_created" };
    window.dispatchEvent(new Event("maobu-notification-resumed"));
  });
  await has("下载完成渠道：已被系统关闭");
  await has("下载失败渠道：尚未创建");
  await click("完成渠道设置");
  assert.deepEqual(await page.evaluate(() => window.notificationSettingsCalls), [{}, { channel: "completed" }]);
  await page.evaluate(() => {
    window.notificationAccess.failed = "blocked";
    window.dispatchEvent(new Event("maobu-notification-resumed"));
  });
  await has("下载失败渠道：已被系统关闭");
  await click("失败渠道设置");
  assert.deepEqual(await page.evaluate(() => window.notificationSettingsCalls), [{}, { channel: "completed" }, { channel: "failed" }]);
  await click("下载通知");
  await page.waitForSelector('[aria-label="下载完成通知"]:disabled');
  await page.waitForSelector('[aria-label="下载失败提示音"]:disabled');
  await click("下载通知");
  await click("下载完成提示音");
  await click("下载失败提示音");
  await click("下载完成通知");
  await page.waitForSelector('[aria-label="下载完成提示音"]:disabled');
  await page.setViewport({ width: 320, height: 568, deviceScaleFactor: 1.25 });
  for (const theme of ["light", "dark"]) {
    await page.emulateMediaFeatures([{ name: "prefers-color-scheme", value: theme }]);
    await page.$eval('[aria-label="下载通知"]', element => element.closest("details").scrollIntoView({ block: "center" }));
    assert.equal(await page.$eval(".settingsPage", panel => panel.scrollWidth <= panel.clientWidth), true);
    await page.screenshot({ path: join(out, `settings-notifications-320-${theme}.png`) });
  }
  await page.setViewport({ width: 390, height: 844, deviceScaleFactor: 2 });
  await page.emulateMediaFeatures([{ name: "prefers-color-scheme", value: "light" }]);
  await backToHub();
  await openHub("downloads");
  await click("分时段限速");
  for (const [label, time] of [["限速开始时间", "22:30"], ["限速结束时间", "06:15"]]) {
    await page.$eval(`input[aria-label="${label}"]`, (input, value) => {
      Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value").set.call(input, value);
      input.dispatchEvent(new Event("input", { bubbles: true }));
      input.dispatchEvent(new Event("change", { bubbles: true }));
    }, time);
  }
  await page.locator('input[aria-label="时段内下载限速"]').fill("0");
  await click("保存设置");
  await page.waitForFunction(() => window.lastSavedSettings?.scheduled_limit?.start_minutes === 1350);
  assert.deepEqual(await page.evaluate(() => window.lastSavedSettings.scheduled_limit), {
    enabled: true, start_minutes: 1350, end_minutes: 375, limit_kbps: 0,
  });
  assert.deepEqual(await page.evaluate(() => {
    const saved = window.lastSavedSettings;
    return [saved.notifications, saved.notify_on_complete, saved.completion_sound_enabled,
      saved.notify_on_failure, saved.notify_failure_sound_enabled];
  }), [true, false, false, true, true]);
  await backToHub();
  await click("任务列表"); await click("下载设置");
  await openHub("downloads");
  await page.waitForSelector('button[role="switch"][aria-label="分时段限速"][aria-checked="true"]');
  assert.deepEqual(await page.$$eval('.settingsSpeedCard input[type="time"]', fields => fields.map(field => field.value)), ["22:30", "06:15"]);
  await click("5 MB/s");
  await backToHub();
  await openHub("network");
  await page.evaluate(() => {
    Array.from(document.querySelectorAll("details.settingsFold")).forEach(fold => { fold.open = true; });
  });
  await click("更新 Tracker"); await has("已更新 68 个 BT Tracker");
  await pickSelectByLabel(page, ".settingsPage", "文件下载代理", "manual");
  await page.locator('input[placeholder="http://主机:端口"]').fill("https://proxy.example.org:8443");
  await page.locator('input[autocomplete="new-password"]').fill("synthetic-password");
  await click("测试代理"); await has("延迟 42 ms");
  assert.deepEqual(await page.evaluate(() => window.lastCall), { name: "proxy_test", args: {
    proxy_url: "https://proxy.example.org:8443", username: "", password: "synthetic-password", use_saved_password: false,
  } });
  await backToHub();
  await openHub("data");
  await page.type('input[aria-label="新标签名称"]', "重要归档");
  await click("添加"); await has("重要归档");
  await click("编辑标签 工作资料");
  assert.equal(await page.$eval('input[aria-label="编辑标签名称"]', input => input.value), "工作资料");
  await page.locator('input[aria-label="编辑标签名称"]').fill("项目资料");
  await click("颜色 #6f42c1");
  await click("保存标签"); await has("已更新标签「项目资料」");
  assert.deepEqual(await page.evaluate(() => window.updatedTag), { id: "tag-work", name: "项目资料", color: "#6f42c1" });
  await backToHub();
  await click("任务列表");
  await click("搜索任务");
  await page.locator('input[aria-label="搜索文件名、链接或标签"]').fill("项目资料");
  await page.waitForFunction(() => [...document.querySelectorAll(".taskTitle")].some(el => el.textContent === "Linux-2026-ARM64.iso"));
  await click("搜索任务");
  await click("下载设置");
  await openHub("network");
  await page.waitForSelector(".settingsFold");
  await page.evaluate(() => { document.querySelectorAll("details.settingsFold").forEach(fold => { fold.open = true; }); });
  await page.evaluate(() => { document.querySelector(".toast")?.click(); });
  for (const theme of ["light", "dark"]) {
    await page.emulateMediaFeatures([{ name: "prefers-color-scheme", value: theme }]);
    await page.$eval(".settingsFold", n => n.scrollIntoView());
    await page.screenshot({ path: join(out, `v2-settings-advanced-${theme}.png`) });
  }
  await backToHub();

  // 5b. Phase 4: Startup Update Reminder, UpdateModal (checksum failure -> download progress -> verify -> install), About, Sessions, Rules
  assert.equal(await page.$eval(".app", el => el.getAttribute("data-has-update")), "true", "Expected Settings tab update badge");
  await page.$eval('[data-hub-row="about"]', n => n.scrollIntoView());
  await page.evaluate(() => {
    Array.from(document.querySelectorAll(".settingsNavRow")).find(b => b.innerText.includes("关于与检查更新")).click();
  });
  await has("猫步下载器 · Maobu Fetch"); await has("arm64-v8a"); await has("启动时自动检查更新"); await has("MIT 开源协议");
  const diagnostics = '[aria-labelledby="about-diagnostics-heading"]';
  const diagnosticsButton = `${diagnostics} button`;
  const diagnosticCalls = () => page.evaluate(() => window.phase4Calls.filter(call => call.name === "diagnostics_export_recent"));
  assert.deepEqual(await diagnosticCalls(), []);
  await has("最近 24 小时的脱敏应用日志");
  await page.setViewport({ width: 320, height: 568, deviceScaleFactor: 1.25 });
  for (const theme of ["light", "dark"]) {
    await page.emulateMediaFeatures([{ name: "prefers-color-scheme", value: theme }]);
    await page.$eval(diagnostics, section => section.scrollIntoView({ block: "center" }));
    assert.equal(await page.$eval(diagnostics, section => {
      const button = section.querySelector("button");
      const rect = button.getBoundingClientRect();
      return section.scrollWidth <= section.clientWidth
        && button.contains(document.elementFromPoint(rect.left + rect.width / 2, rect.top + rect.height / 2));
    }), true);
    assert.equal(await page.$eval(".aboutLinks", row => {
      const buttons = Array.from(row.querySelectorAll("button"));
      if (buttons.length !== 2) return false;
      const rects = buttons.map(b => b.getBoundingClientRect());
      const spans = buttons.map(b => b.querySelector("span"));
      return Math.abs(rects[0].top - rects[1].top) <= 1
        && Math.abs(rects[0].height - rects[1].height) <= 1
        && rects.every(r => r.height <= 42)
        && spans.every(s => s && s.scrollWidth <= s.clientWidth + 1);
    }), true, `AboutPage links must stay single-line on 320px (${theme})`);
    await page.screenshot({ path: join(out, `about-diagnostics-320-${theme}.png`) });
  }
  await page.setViewport({ width: 390, height: 844, deviceScaleFactor: 2 });
  await click("导出诊断日志");
  await page.waitForSelector(`${diagnosticsButton}:disabled`);
  await has("正在导出诊断日志");
  await page.$eval(diagnosticsButton, button => button.click());
  assert.deepEqual(await diagnosticCalls(), [{ name: "diagnostics_export_recent", args: {} }]);
  await page.evaluate(() => window.finishDiagnosticsExport({ saved: false, name: "" }));
  await page.waitForSelector(`${diagnosticsButton}:enabled`);
  assert.equal(await page.$(".toast"), null, "Cancelling a save should not show a result");

  await click("导出诊断日志");
  await page.evaluate(() => window.finishDiagnosticsExport(null, "无法保存诊断日志，请选择其他位置后重试"));
  await has("无法保存诊断日志，请选择其他位置后重试");
  await page.waitForSelector(`${diagnosticsButton}:enabled`);
  await click("导出诊断日志");
  await page.evaluate(() => window.finishDiagnosticsExport({ saved: true, name: "maobu-diagnostics.txt" }));
  await has("诊断日志已保存");
  assert.equal((await diagnosticCalls()).length, 3);
  await page.evaluate(() => document.querySelector(".toast")?.click());
  await click("平台支持矩阵");
  await has("平台支持与兼容矩阵"); await has("哔哩哔哩"); await has("已验证"); await has("解析已验证");
  await page.$eval(".subScroll", scroller => scroller.scrollTop = 0);
  await click("网盘直链"); await has("百度网盘"); await has("未验证");
  // Verify on-demand single-platform check flips Quark from 未验证 -> 已验证 live
  await click("验证 夸克网盘");
  await page.waitForFunction(() => {
    const items = Array.from(document.querySelectorAll(".compatItem"));
    const quark = items.find(el => el.innerText.includes("夸克网盘"));
    return Boolean(quark && quark.innerText.includes("已验证") && !quark.innerText.includes("未验证"));
  }, { timeout: 5000 });
  assert.equal(await page.evaluate(() => window.phase4Calls.at(-1).name), "platform_compatibility_verify");
  await click("全部（6）");
  await page.evaluate(() => { document.querySelector(".toast")?.click(); });
  for (const theme of ["light", "dark"]) {
    await page.emulateMediaFeatures([{ name: "prefers-color-scheme", value: theme }]);
    await page.screenshot({ path: join(out, `v4-about-${theme}.png`) });
    await page.screenshot({ path: join(out, `v6-about-verified-${theme}.png`) });
  }

  // Open UpdateModal -> verify checksum failure handling -> retry -> progress -> verified -> install handoff
  await click("应用与更新");
  await click("查看更新");
  await has("发现新版本 v0.10.30"); await has("maobu-fetch-android-v0.10.30-arm64-v8a.apk");
  await page.evaluate(() => { window.failUpdateChecksum = true; });
  await click("下载并校验更新");
  await has("SHA-256 校验失败");
  await page.evaluate(() => { window.failUpdateChecksum = false; });
  await click("重新下载并校验");
  await has("SHA-256 校验通过");
  await page.evaluate(() => { document.querySelector(".toast")?.click(); });
  for (const theme of ["light", "dark"]) {
    await page.emulateMediaFeatures([{ name: "prefers-color-scheme", value: theme }]);
    await page.screenshot({ path: join(out, `v4-update-modal-${theme}.png`) });
  }
  await click("安装更新");
  await has("已调起 Android 系统安装器");
  await click("稍后安装");
  await click("返回设置");

  // Site Sessions accordion inside Tools
  await openHub("tools");
  await page.click('[data-tool-toggle="sessions"]');
  await page.waitForSelector(".sessPage");
  await has("已登录 3 个站点"); await has("绝不展示明文 Cookie");
  assert(!(await page.evaluate(() => /SESSDATA|BDUSS|auth_token=/i.test(document.body.innerText))), "Must never leak raw cookie tokens");
  await page.evaluate(() => { document.querySelector(".toast")?.click(); });
  for (const theme of ["light", "dark"]) {
    await page.emulateMediaFeatures([{ name: "prefers-color-scheme", value: theme }]);
    await page.screenshot({ path: join(out, `v4-sessions-${theme}.png`) });
  }
  await click("清除 抖音 会话");
  await has("已登录 2 个站点");
  await page.evaluate(() => {
    [...document.querySelectorAll("summary")].find(el => el.innerText === "媒体平台命名模板").click();
  });
  await click("新增命名模板");
  await page.locator('input[aria-label="命名模板"]').fill("{platform}/{title}_{id}");
  await click("预览文件名"); await has("twitter_作品标题_1234567890.mp4");
  assert.deepEqual(await page.evaluate(() => window.phase4Calls.at(-1)), {
    name: "platform_naming_preview", platform: "twitter", template: "{platform}/{title}_{id}",
  });
  await click("保存命名模板"); await has("已保存平台命名模板");
  await click("删除 Twitter/X 命名模板"); await click("确认删除模板");
  await has("已删除平台命名模板");
  assert.equal(await page.$('button[aria-label="删除 Twitter/X 命名模板"]'), null);

  // Rules & Presets accordion inside Tools
  await page.click('[data-tool-toggle="rules"]');
  await page.waitForSelector(".rulesPage");
  await has("文件名自动清理规则"); await has("快捷限速档位");
  await click("新增");
  await page.type('.ruleForm input[placeholder="例如：去除广告后缀"]', "去掉测试后缀");
  await page.type('.ruleForm input[placeholder="例如：【[^】]+】"]', "_无水印");
  await click("保存规则");
  await has("去掉测试后缀");
  await click("10 MB/s");
  await page.evaluate(() => { document.querySelector(".toast")?.click(); });
  for (const theme of ["light", "dark"]) {
    await page.emulateMediaFeatures([{ name: "prefers-color-scheme", value: theme }]);
    await page.screenshot({ path: join(out, `v4-rules-${theme}.png`) });
  }
  await backToHub();

  // 6. Phase 3: LAN Drop Sheet (deep-link pull -> Composer, TaskDetail push, SSRF/port-17433 rejection)
  await click("任务列表");
  const validLanKey = "ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijk012345";
  const validLanUri = `maobu-lan://v1?addr=192.168.1.10:54321&k=${validLanKey}`;
  await click("新建下载");
  const draftBeforeLan = "https://example.org/keep-draft-before-lan.zip";
  await page.locator(".sheet textarea").fill(draftBeforeLan);
  await page.evaluate(uri => window.maobuIncoming({ lanDrop: uri }), validLanUri);
  await has("局域网传链接");
  await has("已识别电脑连接信息");
  await click("拉取电脑链接");
  await has("来自「桌面工作站」· 2 条");
  for (const theme of ["light", "dark"]) {
    await page.emulateMediaFeatures([{ name: "prefers-color-scheme", value: theme }]);
    await page.screenshot({ path: join(out, `v3-landrop-${theme}.png`) });
  }
  await click("带入新建下载");
  await has("还有 1 次分享待处理");
  assert.equal(await page.$eval(".sheet textarea", e => e.value), draftBeforeLan);
  await click("关闭");
  await page.waitForFunction(() => document.querySelector(".sheet textarea")?.value.includes("from-desktop.iso"));
  assert(await page.$eval(".sheet textarea", e => e.value.includes("from-desktop.iso")), "Expected pulled link in Composer");
  await click("关闭");

  // Security validation: reject public IP & forbidden port 17433 before native call
  const callsBeforeReject = await page.evaluate(() => (window.lanDropCalls || []).length);
  await click("批量操作"); await click("局域网扫码传链接");
  await page.type('.sheet input[placeholder="例如 192.168.1.10:54321"]', "8.8.8.8:54321");
  await page.type('.sheet input[placeholder="扫码自动填入或粘贴电脑端临时口令"]', validLanKey);
  await click("拉取电脑链接");
  await has("仅允许连接局域网私有 IPv4 地址");
  await page.evaluate(() => {
    const input = document.querySelector('.sheet input[placeholder="例如 192.168.1.10:54321"]');
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value").set.call(input, "192.168.1.10:17433");
    input.dispatchEvent(new Event("input", { bubbles: true }));
  });
  await click("拉取电脑链接");
  await has("不可为 17433");
  assert.equal(await page.evaluate(() => (window.lanDropCalls || []).length), callsBeforeReject);
  await click("关闭");

  // Push from TaskDetail ("发给电脑")
  await page.evaluate(() => {
    Array.from(document.querySelectorAll(".taskMain")).find(b => b.innerText.includes("Linux-2026-ARM64.iso")).click();
  });
  await click("信息与操作");
  await click("发给电脑");
  await has("局域网传链接");
  assert(await page.$eval(".sheet textarea", e => e.value.includes("mirror.example.org/linux.iso")), "Expected task URL prefilled for push");
  await page.type('.sheet input[placeholder="例如 192.168.1.10:54321"]', "192.168.1.10:54321");
  await page.type('.sheet input[placeholder="扫码自动填入或粘贴电脑端临时口令"]', validLanKey);
  await click("发送到电脑");
  await has("已发送 1 条链接至电脑「桌面工作站」");
  await click("关闭");

  // QR scanner button in LanDropSheet ("扫码连接电脑")
  await page.evaluate(uri => { window.mockLanScanUri = uri; }, validLanUri);
  await click("批量操作"); await click("局域网扫码传链接");
  const scanPullsBefore = await page.evaluate(() => (window.lanDropCalls || []).length);
  await click("扫码连接电脑");
  await has("来自「桌面工作站」· 2 条");
  assert.equal(await page.evaluate(() => window.lanDropScanCalls), 1);
  assert.equal(await page.evaluate(() => (window.lanDropCalls || []).length), scanPullsBefore + 1);
  await click("带入新建下载");
  await page.waitForFunction(() => document.querySelector(".sheet textarea")?.value.includes("from-desktop.iso"));
  await click("关闭");

  // 6b. Wave 5: Download Save Directory, Category & Templates, ToggleSwitch, SegmentedSlider, Composer Templates/Headers, ActionMenu & Export Links
  await click("下载设置");
  await page.click('[data-hub-row="storage"]');
  await page.waitForSelector(".settingsHubStorageDrawer");
  await has("下载保存目录"); await has("Download/MaobuFetch");
  assert(await page.$$eval('button[role="switch"]', els => els.length >= 2), "Expected ToggleSwitch role=switch controls in inline storage drawer");
  await click("更改目录");
  await has("Documents/MyDownloads");
  await click("按文件类型自动分目录归档");
  assert.equal(await page.evaluate(() => window.phase4Calls.at(-1).name), "dir_set_auto_save");
  const settle = () => new Promise(r => setTimeout(r, 280));
  await page.evaluate(() => { document.querySelector(".toast")?.click(); });
  await page.$eval(".settingsPage", n => n.scrollIntoView());
  await settle();
  for (const theme of ["light", "dark"]) {
    await page.emulateMediaFeatures([{ name: "prefers-color-scheme", value: theme }]);
    await page.screenshot({ path: join(out, `v5-settings-dir-${theme}.png`) });
  }
  await click("恢复默认");
  await has("Download/MaobuFetch");
  await page.click('[data-hub-row="storage"]');
  await page.waitForSelector(".settingsHubStorageDrawer", { hidden: true });
  assert(await page.$(".bottomNav .navSlider") !== null, "Expected BottomNav sliding pill indicator");

  // Category & Templates accordion inside Tools
  await openHub("tools");
  await page.click('[data-tool-toggle="categories"]');
  await page.waitForSelector(".catPage");
  await has("分类归档规则"); await has("视频归档");
  await page.evaluate(() => { document.querySelector(".toast")?.click(); });
  await page.emulateMediaFeatures([{ name: "prefers-color-scheme", value: "light" }]);
  await settle();
  await page.screenshot({ path: join(out, "v5-categories-light.png") });
  await click("下载任务模板");
  await has("高速 16 路");
  await click("编辑模板 高速 16 路");
  await page.$eval('.ruleForm input[type="time"]', input => {
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value").set.call(input, "23:59");
    input.dispatchEvent(new Event("input", { bubbles: true }));
    input.dispatchEvent(new Event("change", { bubbles: true }));
  });
  await click("保存模板");
  await has("23:59 后开始");
  assert.equal(await page.evaluate(() => window.phase4Calls.find(call => call.id === "tpl-fast")?.scheduled_at), "23:59");
  await has("自动域名模板");
  await page.evaluate(() => {
    [...document.querySelectorAll(".subSectionCard")].find(card => card.innerText.includes("自动域名模板")).querySelector("button").click();
  });
  await page.locator('[aria-label="编辑自动域名模板"] label:first-child input').fill("站点限速");
  await page.locator('[aria-label="编辑自动域名模板"] input[placeholder="example.com 或 *.example.com"]').fill("cdn.example.org");
  await click("选择模板目录");
  await has("Download/SpecialFolder");
  await pickSelect(page, '[aria-label="编辑自动域名模板"] [role="combobox"][aria-label="模板完成动作"]', "export");
  await click("保存域名模板");
  await has("已保存域名模板");
  await page.locator('.subSectionCard input[type="url"]').fill("https://cdn.example.org/file.zip");
  await click("测试模板匹配");
  await has("命中模板「站点限速」");
  await page.emulateMediaFeatures([{ name: "prefers-color-scheme", value: "dark" }]);
  await settle();
  await page.screenshot({ path: join(out, "v5-templates-dark.png") });
  await page.emulateMediaFeatures([{ name: "prefers-color-scheme", value: "light" }]);
  await backToHub();

  await page.evaluate(() => window.maobuIncoming({ text: "https://cdn.example.org/template-file.zip" }));
  await has("域名模板保存到");
  await has("域名模板完成动作 · 导出到目录");
  await click("使用全局目录");
  assert.equal(await page.$eval(".dirPickBar", bar => bar.textContent.includes("Download/SpecialFolder")), false);
  await click("下载选项与高级请求头");
  assert.equal(await getSelectValue(page, '[role="combobox"][aria-label="完成后动作"]'), "export");
  await pickSelect(page, '[role="combobox"][aria-label="完成后动作"]', "none");
  await click("开始下载");
  await page.waitForSelector(".sheet", { hidden: true });
  const explicitDomainTask = await page.evaluate(() => window.taskAddCalls.at(-1));
  assert.equal(explicitDomainTask.use_global_directory, true);
  assert.equal(explicitDomainTask.domain_completion_shown, "export");
  assert.equal(explicitDomainTask.completion_action_explicit, true);
  assert.equal(explicitDomainTask.completion_action, "none");
  await page.evaluate(() => window.maobuIncoming({ text: "https://cdn.example.org/a.zip\nhttps://cdn.example.org/b.zip\nhttps://other.example.org/c.zip" }));
  await has("直接下载优先使用各链接的域名模板目录。");
  await click("开始下载");
  await page.waitForSelector(".sheet", { hidden: true });
  const domainBatch = await page.evaluate(() => window.taskAddCalls.slice(-3));
  assert.deepEqual(domainBatch.map(task => task.url), ["https://cdn.example.org/a.zip", "https://cdn.example.org/b.zip", "https://other.example.org/c.zip"]);
  assert(domainBatch.every(task => task.use_domain_defaults && !task.domain_completion_shown && !task.use_global_directory));
  await click("下载设置");
  await openHub("network");
  await has("默认重试策略");
  await page.evaluate(() => {
    [...document.querySelectorAll(".settingsFold > summary")].find(n => n.textContent === "默认重试策略").parentElement.open = true;
  });
  await page.locator('input[aria-label="全局最大重试次数"]').fill("7");
  await click("保存设置");
  assert.equal(await page.evaluate(() => window.lastSavedSettings.default_retry_policy.max_retries), 7);
  assert.equal(await page.evaluate(() => "bt_pex_enabled" in window.lastSavedSettings), false);
  await backToHub();

  await openHub("data");
  await page.evaluate(() => {
    [...document.querySelectorAll(".settingsFold > summary")].find(n => n.textContent === "配置备份与恢复").parentElement.open = true;
  });
  await click("选择备份文件");
  await has("maobu-backup.json");
  assert.equal(await page.evaluate(() => window.settingsRestoreCalls.length), 0);
  assert.equal(await page.evaluate(() => window.maobuBack()), true);
  await page.waitForSelector(".backupRestoreSheet", { hidden: true });
  await click("选择备份文件");
  await page.waitForSelector('.backupRestoreSheet[data-state="open"]');
  await page.setViewport({ width: 320, height: 568, deviceScaleFactor: 1.25 });
  for (const theme of ["light", "dark"]) {
    await page.emulateMediaFeatures([{ name: "prefers-color-scheme", value: theme }]);
    await page.$eval('[aria-label="选择要导入的内容"]', element => element.scrollIntoView({ block: "center" }));
    assert.equal(await page.$eval(".settingsPage", element => element.scrollWidth <= element.clientWidth), true);
    await page.screenshot({ path: join(out, `settings-backup-320-${theme}.png`) });
  }
  await page.setViewport({ width: 390, height: 844, deviceScaleFactor: 2 });
  await page.emulateMediaFeatures([{ name: "prefers-color-scheme", value: "light" }]);
  await click("确认导入");
  await has("已完成导入");
  assert.deepEqual(await page.evaluate(() => {
    const { json, ...selection } = window.settingsRestoreCalls[0];
    return selection;
  }), { include_settings: true, include_tags: true, include_tasks: false });

  await click("导出脱敏配置");
  await page.waitForFunction(() => window.backupDocuments.length === 1);
  assert.deepEqual(await page.evaluate(() => window.settingsExportCalls[0]), {});
  await page.evaluate(() => window.seedPrivateBackupTemplate());
  await click("使用密码保护备份");
  assert.equal(await page.$eval('[aria-label="备份最近下载链接"]', node => node.getAttribute("aria-checked")), "false");
  await click("备份最近下载链接");
  await page.locator('input[aria-label="备份密码"]').fill("test-password");
  await page.locator('input[aria-label="确认备份密码"]').fill("test-password");
  await click("导出加密备份");
  await page.waitForFunction(() => window.backupDocuments.some(file => file.filename.endsWith("-encrypted.json")));
  const exported = await page.evaluate(() => window.backupDocuments.find(file => file.filename.endsWith("-encrypted.json")));
  assert.equal(JSON.parse(exported.content).format, "maobu-mobile-backup-encrypted-v1");
  assert(!exported.content.includes("test-password"));
  const exportArguments = await page.evaluate(() => window.settingsExportCalls[1]);
  assert.equal(exportArguments.include_recent_urls, true);
  assert.equal(exportArguments.client_workspace.mobile_prefs.default_completion_action, "none");
  assert.deepEqual(exportArguments.client_workspace.manual_templates.find(t => t.id === "tpl-private-fixture"), {
    id: "tpl-private-fixture", name: "本地模板", connections: 4, speed_limit_kbps: 128, collision_policy: "rename",
  });
  await page.waitForFunction(() => document.querySelector(".toast")?.innerText.includes("-encrypted.json"));

  await page.evaluate(() => { window.pickProtectedFixture = true; });
  await click("选择备份文件");
  await page.waitForSelector('[aria-label="解锁备份文件"]');
  assert.equal(await page.$(".toast"), null);
  await page.locator('[aria-label="解锁备份文件"] input').fill("wrong-password");
  await click("解锁并预览");
  await has("备份密码错误或文件已损坏");
  assert.equal(await page.evaluate(() => window.settingsRestoreCalls.length), 1);
  await page.locator('[aria-label="解锁备份文件"] input').fill("test-password");
  await click("解锁并预览");
  await has("1 项影音文件、1 项磁力");
  await has("将跳过 2 项任务（本机已有、备份内重复、受保护或不支持）。");
  assert.equal(await page.$$eval('.backupRestoreSheet [aria-label="选择要导入的内容"] > .mutedSmall', ([counts, skipped]) =>
    skipped.getBoundingClientRect().top >= counts.getBoundingClientRect().bottom), true);
  assert.equal(await page.evaluate(() => window.settingsRestoreCalls.length), 1);
  const workspaceImportToggles = ["合并规则、预设和视图（4）", "恢复手机偏好", "导入最近下载链接（2）"];
  for (const label of workspaceImportToggles) {
    assert.equal(await page.$eval(`[aria-label="${label}"]`, node => node.getAttribute("aria-checked")), "false");
  }
  await page.setViewport({ width: 320, height: 568, deviceScaleFactor: 1.25 });
  for (const theme of ["light", "dark"]) {
    await page.emulateMediaFeatures([{ name: "prefers-color-scheme", value: theme }]);
    await page.$eval(".backupRestoreSheet .mutedSmall:last-child", skipped => skipped.scrollIntoView({ block: "nearest" }));
    await page.waitForFunction(() => {
      const sheet = document.querySelector(".backupRestoreSheet");
      const confirm = sheet.querySelector(".sheetFooter button.primary");
      const box = confirm.getBoundingClientRect();
      return sheet.scrollWidth <= sheet.clientWidth
        && confirm.contains(document.elementFromPoint(box.left + box.width / 2, box.top + box.height / 2));
    });
    await page.screenshot({ path: join(out, `settings-backup-encrypted-320-${theme}.png`) });
  }
  await page.setViewport({ width: 390, height: 844, deviceScaleFactor: 2 });
  await page.emulateMediaFeatures([{ name: "prefers-color-scheme", value: "light" }]);
  for (const label of workspaceImportToggles) await click(label);
  await click("确认导入");
  await page.waitForFunction(() => window.mobileBackupState().taskTemplates.some(t => t.id === "portable-preset"));
  const protectedRestore = await page.evaluate(() => window.settingsRestoreCalls[1]);
  assert.equal(protectedRestore.password, "test-password");
  assert.equal(protectedRestore.include_workspace, true);
  assert.equal(protectedRestore.include_mobile_prefs, true);
  assert.equal(protectedRestore.include_recent_urls, true);
  const recovered = await page.evaluate(() => window.mobileBackupState());
  assert.equal(recovered.taskTemplates.find(t => t.id === "tpl-fast").connections, 16);
  assert.deepEqual(recovered.mobilePrefs, { theme_mode: "light", media_quality_max: 720, default_completion_action: "none" });
  assert.equal(recovered.clipboardEnabled, true);
  assert((await page.evaluate(() => JSON.parse(localStorage.getItem("maobu_mobile_custom_speed_presets_v1")))).includes(317));

  await page.evaluate(() => { window.pickDuplicateBackupFixture = true; });
  await click("选择备份文件");
  await has("将跳过 1 项任务（本机已有、备份内重复、受保护或不支持）。");
  assert.equal(await page.$('.backupRestoreSheet [aria-label^="导入任务"]'), null);
  assert.equal(await page.$eval(".backupRestoreSheet .primary", button => button.disabled), true);
  assert.equal(await page.evaluate(() => window.settingsRestoreCalls.length), 2);
  await page.evaluate(() => window.maobuBack());
  await page.waitForSelector(".backupRestoreSheet", { hidden: true });

  // Standalone task JSON uses SAF and a task-only confirmation sheet.
  const settingsRestoreCountBeforeTaskList = await page.evaluate(() => window.settingsRestoreCalls.length);
  await page.evaluate(() => {
    const details = Array.from(document.querySelectorAll("summary"))
      .find(summary => summary.textContent === "任务清单 JSON")?.parentElement;
    if (details) details.open = true;
  });
  await click("导出任务 JSON");
  await has("已导出任务清单（2 项，跳过 1 项）");
  assert.deepEqual(await page.evaluate(() => window.taskListCalls.at(-1)), { name: "task_list_export", args: {} });
  const taskListFile = await page.evaluate(() => window.taskListDocuments.at(-1));
  assert.match(taskListFile.filename, /^maobu-tasks-\d{4}-\d{2}-\d{2}\.json$/);
  assert.equal(JSON.parse(taskListFile.content).tasks.length, 2);
  assert(!/settings|cookie|authorization|download_dir/i.test(taskListFile.content));
  await page.evaluate(() => { window.nextTaskListDocument = null; });
  await click("选择任务 JSON");
  assert.equal(await page.$(".taskListImportSheet"), null);
  assert.equal(await page.evaluate(() => window.taskListCalls.filter(call => call.name.startsWith("task_list_import")).length), 0);

  await page.evaluate(() => {
    window.nextTaskListDocument = { name: "完整备份.json", content: '{"schema_version":1,"settings":{"connections_per_download":8},"tasks":[]}' };
  });
  await click("选择任务 JSON");
  await has("请选择任务清单 JSON 文件");
  assert.equal(await page.$(".taskListImportSheet"), null);
  await page.evaluate(() => {
    window.nextTaskListDocument = { name: "已跳过任务.json", content: '{"tasks":[{"url":"https://example.test/file.zip?token=fixture-only"}]}' };
  });
  await click("选择任务 JSON");
  await has("这份清单中没有可导入的任务。");
  assert.equal(await page.$eval(".taskListImportSheet .primary", button => button.disabled), true);
  await page.evaluate(() => window.maobuBack());
  await page.waitForSelector(".taskListImportSheet", { hidden: true });

  const pickExportedTasks = async () => {
    await page.evaluate(file => { window.nextTaskListDocument = { name: file.filename, content: file.content }; }, taskListFile);
    await click("选择任务 JSON");
    await page.waitForSelector('.taskListImportSheet[data-state="open"]');
  };
  await pickExportedTasks();
  await has("确认后，任务将以暂停状态添加。");
  assert.deepEqual(await page.$$eval(".taskListImportSheet .facts dd", nodes => nodes.map(node => node.textContent)), ["2 项", "0 项"]);
  assert.equal(await page.$(".taskListImportSheet [role=switch]"), null);
  assert.equal(await page.evaluate(() => window.taskListCalls.filter(call => call.name === "task_list_import").length), 0);
  await page.setViewport({ width: 320, height: 568, deviceScaleFactor: 1.25 });
  for (const theme of ["light", "dark"]) {
    await page.emulateMediaFeatures([{ name: "prefers-color-scheme", value: theme }]);
    await page.waitForFunction(() => {
      const sheet = document.querySelector(".taskListImportSheet");
      const confirm = sheet.querySelector(".primary");
      const box = confirm.getBoundingClientRect();
      return sheet.scrollWidth <= sheet.clientWidth
        && confirm.contains(document.elementFromPoint(box.left + box.width / 2, box.top + box.height / 2));
    });
    await page.screenshot({ path: join(out, `settings-task-list-320-${theme}.png`) });
  }
  await page.setViewport({ width: 390, height: 844, deviceScaleFactor: 2 });
  await page.emulateMediaFeatures([{ name: "prefers-color-scheme", value: "light" }]);
  await click("确认导入任务");
  await has("已导入 1 项任务，1 项导入失败");
  assert.deepEqual(await page.evaluate(() => window.taskListCalls.filter(call => call.name === "task_list_import")), [
    { name: "task_list_import", args: { json: taskListFile.content } },
  ]);
  assert.equal(await page.evaluate(() => window.settingsRestoreCalls.length), settingsRestoreCountBeforeTaskList);


  // Composer: per-task dir picker, template apply, custom headers & completion action
  await backToHub();
  await click("任务列表");
  await click("新建下载");
  await page.waitForSelector('.sheet[data-state="open"]');
  assert(await page.$(".sheet.composerDialog") !== null, "Expected bottom sheet Composer");
  await click("最近链接");
  await click("https://example.org/file.zip");
  assert.equal(await page.$eval(".sheet textarea", node => node.value), "https://example.org/file.zip");
  await page.$eval(".sheet textarea", node => { node.focus(); node.select(); });
  await page.type(".sheet textarea", "https://example.org/wave5-release.bin");
  await click("更改目录");
  await has("Download/SpecialFolder");
  await click("高速 16 路");
  await has("23:59 后开始");
  await click("省流 2 路");
  await page.waitForFunction(() => !document.querySelector('.sheet small[role="status"]')?.textContent.includes("计划于"));
  await click("高速 16 路");
  await click("下载选项与高级请求头");
  await page.type('.sheet input[placeholder="可选，来源页地址"]', "https://ref.example.org/");
  await page.type('.sheet input[placeholder="可选，仅用于当前 HTTPS 站点"]', "Bearer synthetic");
  await pickSelectByLabel(page, ".sheet", "优先级", "-1");
  await pickSelect(page, '.sheet [role="combobox"][aria-label="完成后动作"]', "export");
  await click("预检链接");
  await has("Ubuntu-26.04-arm64.iso");
  assert.equal(await page.evaluate(() => window.composerPrecheckCalls.at(-1).headers.Authorization), "Bearer synthetic");
  await settle();
  for (const theme of ["light", "dark"]) {
    await page.emulateMediaFeatures([{ name: "prefers-color-scheme", value: theme }]);
    await page.screenshot({ path: join(out, `v5-composer-${theme}.png`) });
  }
  const checksumField = '.sheet input[placeholder="可选，MD5、SHA-1 或 SHA-256"]';
  const fixtureMd5 = "MD5:" + "0123456789ABCDEF".repeat(2);
  await page.locator(checksumField).fill(fixtureMd5);
  await click("创建计划下载");
  await page.waitForSelector(".sheet", { hidden: true });
  const addedArgs = await page.evaluate(() => window.taskAddCalls.at(-1));
  assert.equal(addedArgs.connections, 16);
  assert.equal(addedArgs.expected_checksum, fixtureMd5);
  const scheduledStart = new Date(addedArgs.scheduled_at);
  assert(scheduledStart.getTime() > Date.now());
  assert.equal(scheduledStart.getHours(), 23);
  assert.equal(scheduledStart.getMinutes(), 59);
  assert.equal(addedArgs.save_dir_label, "Download/SpecialFolder");
  assert.equal(addedArgs.headers.Referer, "https://ref.example.org/");
  assert.equal(addedArgs.headers.Authorization, "Bearer synthetic");
  assert.equal(addedArgs.completion_action, "export");
  assert.equal(addedArgs.priority, -1);

  await page.evaluate(() => window.maobuIncoming({ text: "https://example.org/first.zip\nhttps://other.example/second.zip" }));
  await page.waitForSelector('.sheet[data-state="open"]');
  await page.evaluate(() => { document.querySelector(".toast")?.click(); });
  await click("下载选项与高级请求头");
  await page.waitForSelector(".sheet .composerAdvPanel");
  await page.locator('.sheet input[placeholder="可选，仅用于当前站点"]').fill("sid=fixture");
  await page.locator('.sheet input[placeholder="可选，仅用于当前 HTTPS 站点"]').fill("Bearer synthetic");
  await click("开始下载");
  await page.waitForSelector(".sheet", { hidden: true });
  const batchHeaders = await page.evaluate(() => window.taskAddCalls.slice(-2).map(({ url, headers }) => [url, headers || null]));
  assert.deepEqual(batchHeaders, [
    ["https://example.org/first.zip", { Cookie: "sid=fixture", Authorization: "Bearer synthetic" }],
    ["https://other.example/second.zip", null],
  ]);

  // Explicit link precheck locates every conflict, including archived tasks, and gates duplicate creation.
  const duplicateUrl = "https://example.test/composer-duplicate.zip";
  const conflictNames = ["预检现有下载.zip", "预检历史任务.zip", "预检同名文件.zip"];
  await page.evaluate((url, names) => {
    const ids = ["composer-current", "composer-history", "composer-path"];
    const kinds = ["duplicate-url", "duplicate-final-url", "duplicate-target-path"];
    window.composerConflictFixture = { url, conflicts: names.map((name, i) => ({
      existing_task_id: ids[i], existing_task_label: name, conflict_type: kinds[i],
    })) };
    window.maobuEvents(names.map((name, i) => ({ name: "task-updated", payload: { task: {
      id: ids[i], file_name: name, url, status: i === 1 ? "cancelled" : "paused",
      destination: "/downloads", total_bytes: 1024, downloaded_bytes: 0, speed: 0,
      task_kind: "http", created_at: Date.now(), segments: [], source: "mobile",
    } } })));
  }, duplicateUrl, conflictNames);
  await click("图片");
  await click("搜索任务");
  await page.locator('input[aria-label="搜索文件名、链接或标签"]').fill("不会匹配预检任务");
  await click("新建下载");
  await page.locator(".sheet textarea").fill(duplicateUrl);
  const actionsBeforeDuplicates = await page.evaluate(() => ({
    prechecks: window.composerPrecheckCalls.length, adds: window.taskAddCalls.length, batches: window.batchCalls.length,
  }));
  await click("预检链接");
  await has("发现 3 项冲突");
  assert.deepEqual(await page.$$eval(".composerConflictTask strong", rows => rows.map(row => row.textContent)), conflictNames);
  await page.setViewport({ width: 320, height: 568, deviceScaleFactor: 1.25 });
  for (const theme of ["light", "dark"]) {
    await page.emulateMediaFeatures([{ name: "prefers-color-scheme", value: theme }]);
    await page.waitForFunction(() => {
      const list = document.querySelector(".composerConflictList");
      return list && list.scrollWidth <= list.clientWidth
        && Array.from(list.querySelectorAll("button")).every(button => button.offsetHeight >= 44);
    });
    await page.$eval(".composerConflictList", list => list.scrollIntoView({ block: "center" }));
    await page.screenshot({ path: join(out, `composer-conflicts-320-${theme}.png`) });
  }
  await page.setViewport({ width: 390, height: 844, deviceScaleFactor: 2 });
  await page.emulateMediaFeatures([{ name: "prefers-color-scheme", value: "light" }]);
  const conflictReasons = ["下载链接相同", "最终下载链接相同", "目标文件路径相同"];
  for (const [i, name] of conflictNames.entries()) {
    await click(`定位任务 ${name}（${conflictReasons[i]}）`);
    await page.waitForFunction(label => document.querySelector(".sheet.taskDetailSheet h2")?.textContent === label, {}, name);
    assert.equal(await page.$eval('.tabs button[aria-selected="true"]', node => node.getAttribute("aria-label")),
      i === 1 ? "历史（含已取消）" : "全部");
    assert.equal(await page.$('input[aria-label="搜索文件名、链接或标签"]'), null);
    assert.equal(await page.$eval('.typeStrip [aria-pressed="true"]', node => node.textContent.trim()), "全部");
    await page.evaluate(() => window.maobuBack());
    await page.waitForFunction(() => document.querySelectorAll(".composerConflictTask").length === 3);
    assert.equal(await page.$eval(".sheet textarea", input => input.value), duplicateUrl);
  }
  assert.equal(await page.evaluate(() => window.composerPrecheckCalls.length), actionsBeforeDuplicates.prechecks + 1);
  await click("开始下载");
  await has("仍要创建下载任务吗？");
  assert.equal(await page.evaluate(() => window.taskAddCalls.length), actionsBeforeDuplicates.adds);
  await click("返回检查");
  assert.equal(await page.evaluate(() => window.taskAddCalls.length), actionsBeforeDuplicates.adds);
  await click("开始下载");
  await click("仍然创建");
  await page.waitForSelector(".sheet", { hidden: true });
  assert.equal(await page.evaluate(() => window.taskAddCalls.length), actionsBeforeDuplicates.adds + 1);
  assert.equal(await page.evaluate(() => window.taskAddCalls.at(-1).url), duplicateUrl);
  assert.equal(await page.evaluate(() => window.batchCalls.length), actionsBeforeDuplicates.batches);

  // A late conflicting precheck for the old draft cannot gate or create the new URL.
  const changedUrl = "https://example.test/composer-new.zip";
  await page.evaluate(url => { window.deferComposerPrecheck = true; window.maobuIncoming({ text: url }); }, duplicateUrl);
  await click("预检链接");
  await page.waitForFunction(() => typeof window.releaseComposerPrecheck === "function");
  assert.equal(await page.$eval(".sheetFooter .primary", button => button.disabled), true);
  await page.locator(".sheet textarea").fill(changedUrl);
  await page.evaluate(() => { window.releaseComposerPrecheck(); delete window.releaseComposerPrecheck; });
  await settle();
  assert.equal(await page.$(".composerConflictList"), null);
  await click("开始下载");
  await page.waitForSelector(".sheet", { hidden: true });
  assert.equal(await page.evaluate(() => window.taskAddCalls.at(-1).url), changedUrl);
  assert.equal(await page.evaluate(() => window.taskAddCalls.length), actionsBeforeDuplicates.adds + 2);

  // Confirm the known disk shortage separately, even when the draft also has a duplicate warning.
  const beforeDiskCheck = await page.evaluate(url => {
    window.composerDiskFixture = url;
    window.maobuIncoming({ text: url });
    return window.taskAddCalls.length;
  }, duplicateUrl);
  await click("预检链接");
  await has("设备可用空间不足");
  await click("开始下载");
  await click("仍然创建");
  await has("下载暂存空间不足。可用 1.0 MB，本次下载需要 2.0 GB。");
  assert.equal(await page.$(".toast"), null);
  assert.equal(await page.evaluate(() => window.taskAddCalls.length), beforeDiskCheck);
  const themeBeforeDisk = await page.$eval("html", root => root.getAttribute("data-theme"));
  await page.setViewport({ width: 320, height: 568, deviceScaleFactor: 1.25 });
  for (const theme of ["light", "dark"]) {
    await page.evaluate(value => { document.documentElement.dataset.theme = value; }, theme);
    await page.waitForFunction(() => {
      const confirmation = document.querySelector(".composerConfirmation");
      const speed = document.querySelector(".topBar .speedPill");
      const controls = document.querySelector(".topBar .iconGroup");
      return confirmation && confirmation.scrollWidth <= confirmation.clientWidth
        && [...confirmation.querySelectorAll("button")].every(button => button.offsetHeight >= 44)
        && speed && controls && speed.getBoundingClientRect().right <= controls.getBoundingClientRect().left;
    });
    await page.screenshot({ path: join(out, `composer-disk-shortage-320-${theme}.png`) });
  }
  await page.evaluate(() => window.maobuBack());
  await click("开始下载");
  await click("仍然创建");
  await click("返回检查");
  assert.equal(await page.evaluate(() => window.taskAddCalls.length), beforeDiskCheck);
  await click("开始下载");
  await click("仍然创建");
  await click("仍然创建任务");
  await page.waitForSelector(".sheet", { hidden: true });
  assert.equal(await page.evaluate(() => window.taskAddCalls.length), beforeDiskCheck + 1);
  assert.equal(await page.evaluate(() => window.taskAddCalls.at(-1).url), duplicateUrl);
  await page.evaluate(() => { delete window.composerDiskFixture; });
  await page.setViewport({ width: 390, height: 844, deviceScaleFactor: 2 });
  await page.evaluate(theme => {
    if (theme === null) delete document.documentElement.dataset.theme;
    else document.documentElement.dataset.theme = theme;
  }, themeBeforeDisk);

  // Submitting a direct URL checks the local task inventory without opening network precheck.
  const localDuplicateUrl = "https://example.test/existing-composer-file.zip";
  const beforeLocalCheck = await page.evaluate(() => ({
    adds: window.taskAddCalls.length, prechecks: window.composerPrecheckCalls.length,
    local: window.composerDuplicateCalls.length,
  }));
  await page.evaluate(url => window.maobuIncoming({ text: url }), localDuplicateUrl);
  await click("开始下载");
  await has("本机找到 1 项冲突");
  await page.waitForSelector('[aria-label="本机已有的相似任务"] .composerConflictTask');
  assert.deepEqual(await page.evaluate(() => window.composerDuplicateCalls.at(-1)), { url: localDuplicateUrl });
  assert.equal(await page.evaluate(() => window.composerPrecheckCalls.length), beforeLocalCheck.prechecks);
  assert.equal(await page.evaluate(() => window.taskAddCalls.length), beforeLocalCheck.adds);
  await click("返回检查");
  await click("开始下载");
  await click("仍然创建");
  await page.waitForSelector(".sheet", { hidden: true });
  assert.equal(await page.evaluate(() => window.composerDuplicateCalls.length), beforeLocalCheck.local + 1);
  assert.equal(await page.evaluate(() => window.taskAddCalls.length), beforeLocalCheck.adds + 1);
  assert.equal(await page.evaluate(() => window.taskAddCalls.at(-1).url), localDuplicateUrl);
  await page.evaluate(() => {
    window.maobuEvents(["composer-current", "composer-history", "composer-path"].map(id => ({ name: "task-removed", payload: { id } })));
  });

  // TaskRow ActionMenu (⋮ button -> share_file) + Global Export Links + TaskDetail saved_location
  await checkTaskLinkParity({ page, click });
  await checkBtTaskFacts({ page });
  await checkBtFileProgress({ page });
  await checkHistoryRedownload({ page });
  await click("更多操作 航拍城市夜景-4K.mp4");
  await has("内置播放"); await has("分享文件"); await has("另存到手机目录");
  await page.evaluate(() => { document.querySelector(".toast")?.click(); });
  await settle();
  for (const theme of ["light", "dark"]) {
    await page.emulateMediaFeatures([{ name: "prefers-color-scheme", value: theme }]);
    await page.screenshot({ path: join(out, `v5-action-menu-${theme}.png`) });
  }
  await page.evaluate(() => {
    Array.from(document.querySelectorAll(".mbActionItem")).find(b => b.innerText.includes("分享文件")).click();
  });
  await page.waitForSelector(".sheet", { hidden: true });
  assert.equal(await page.evaluate(() => window.phase4Calls.at(-1).name), "share_file");

  await click("批量操作");
  await page.evaluate(() => {
    Array.from(document.querySelectorAll(".sortItem")).find(b => b.innerText.includes("导出全部链接")).click();
  });
  await page.waitForSelector(".wsBatchDialog", { hidden: true });
  assert.equal(await page.evaluate(() => window.phase4Calls.at(-1).name), "tasks_export_links");

  await page.evaluate(() => {
    Array.from(document.querySelectorAll(".taskMain")).find(b => b.innerText.includes("航拍城市夜景-4K.mp4")).click();
  });
  await has("Download/MaobuFetch/视频/航拍城市夜景-4K.mp4");
  await click("关闭");

  // 6c. Wave 7: Uppercase MAGNET: + [javdb.com] + Chinese + trailing punctuation + BT metadata fetching & video-only file picker
  await click("新建下载");
  await page.waitForSelector('.sheet[data-state="open"]');
  const rawMagnet = "MAGNET:?xt=urn:btih:f6f04fd0892f7f4dc4b8dfea3b6f2b6690bf9925&dn=[javdb.com]SONE-454-UC.torrent.无码破解。";
  await page.type(".sheet textarea", rawMagnet);
  assert.equal(await page.evaluate(() => Array.from(document.querySelectorAll(".sheet button")).some(b => b.innerText.includes("预检链接"))), false, "Uppercase MAGNET: must be detected as BT (not HTTP precheck)");
  await click("更改目录");
  await has("Download/SpecialFolder");
  await page.evaluate(() => {
    Array.from(document.querySelectorAll(".sheet summary")).find(s => s.innerText.includes("BT 下载选项")).click();
  });
  await page.type('.sheet input[placeholder="0 为不限"]', "2048");
  await pickSelect(page, '.sheet [role="combobox"][aria-label="BT 重名策略"]', "skip");
  await click("先添加为暂停");
  await click("优先下载预览片段");
  await click("添加为暂停");
  await page.waitForSelector(".sheet", { hidden: true });
  const btAddCall = await page.evaluate(() => window.lastCall);
  assert.equal(btAddCall.name, "bt_task_add");
  assert.equal(btAddCall.args.source, "MAGNET:?xt=urn:btih:f6f04fd0892f7f4dc4b8dfea3b6f2b6690bf9925&dn=[javdb.com]SONE-454-UC.torrent.无码破解");
  assert.equal(btAddCall.args.save_dir_label, "Download/SpecialFolder");
  assert.equal(btAddCall.args.save_dir_uri, "content://tree/task-dir");
  assert.equal(btAddCall.args.per_task_speed_limit, 2048 * 1024);
  assert.equal(btAddCall.args.collision_policy, "skip");
  assert.equal(btAddCall.args.start_paused, true);
  assert.equal(btAddCall.args.streaming_priority, true);

  await page.evaluate(() => {
    window.maobuEvents([{
      name: "task-updated",
      payload: {
        task: {
          id: "bt-sone", url: "magnet:?xt=urn:btih:f6f04fd0892f7f4dc4b8dfea3b6f2b6690bf9925",
          file_name: "[javdb.com]SONE-454-UC.torrent.无码破解", destination: "/downloads",
          total_bytes: 0, downloaded_bytes: 0, speed: 0, status: "downloading",
          created_at: Date.now(), category: "BT", queue_position: 0, priority: 0, retry_count: 0, max_retries: 3,
          source: "mobile", headers: {}, per_task_speed_limit: 0, collision_policy: "rename",
          completion_action: "none", connection_count: 1, active_connections: 0, segments: [], task_kind: "bt",
          bt_meta: { info_hash: "f6f04fd0892f7f4dc4b8dfea3b6f2b6690bf9925", selected_files: [], metadata_ready: false },
          bt_runtime: { num_peers: 2, num_seeds: 0, seeds_known: false, upload_speed: 0, fetching_metadata: true },
        },
      },
    }]);
  });
  await has("正在获取磁力元数据（搜索 DHT / Tracker 节点中）…");
  await page.evaluate(() => {
    Array.from(document.querySelectorAll(".taskMain")).find(b => b.innerText.includes("正在获取磁力元数据")).click();
  });
  await page.waitForSelector('.sheet[data-state="open"]');
  await has("正在获取磁力元数据（搜索 DHT / Tracker 节点中）… 获取完成后可勾选要下载的视频文件。");
  await page.evaluate(() => { document.querySelector(".toast")?.click(); });
  await settle();
  for (const theme of ["light", "dark"]) {
    await page.emulateMediaFeatures([{ name: "prefers-color-scheme", value: theme }]);
    await page.screenshot({ path: join(out, `v7-bt-fetching-${theme}.png`) });
  }
  await page.emulateMediaFeatures([{ name: "prefers-color-scheme", value: "light" }]);
  await page.evaluate(() => {
    window.maobuEvents([{
      name: "task-updated",
      payload: {
        task: {
          id: "bt-sone", url: "magnet:?xt=urn:btih:f6f04fd0892f7f4dc4b8dfea3b6f2b6690bf9925",
          file_name: "SONE-454-UC", destination: "/downloads",
          total_bytes: 4800000000, downloaded_bytes: 24000000, speed: 3200000, status: "downloading",
          created_at: Date.now(), category: "BT", queue_position: 0, priority: 0, retry_count: 0, max_retries: 3,
          source: "mobile", headers: {}, per_task_speed_limit: 0, collision_policy: "rename",
          completion_action: "none", connection_count: 1, active_connections: 8, segments: [], task_kind: "bt",
          bt_meta: { info_hash: "f6f04fd0892f7f4dc4b8dfea3b6f2b6690bf9925", selected_files: [1, 2], metadata_ready: true, display_name: "SONE-454-UC" },
          bt_runtime: { num_peers: 8, num_seeds: 3, seeds_known: true, upload_speed: 0, fetching_metadata: false },
        },
      },
    }]);
  });
  await has("SONE-454-UC.mp4");
  await has("种子文件选择（2/2）");
  await click("仅选视频");
  await has("种子文件选择（1/2）");
  await click("保存选择");
  const btSelectCall = await page.evaluate(() => window.phase4Calls.at(-1));
  assert.equal(btSelectCall.name, "bt_select_files");
  assert.deepEqual(btSelectCall.indices, [1]);
  await settle();
  await page.screenshot({ path: join(out, "v7-bt-ready-light.png") });

  await click("边下边播 SONE-454-UC.mp4");
  await has("播放位置的 BT 分片尚未校验，请稍后重试");
  assert.deepEqual(await page.evaluate(() => [window.lastBtPreview.id, window.lastBtPreview.fileIndex]), ["bt-sone", 1]);
  assert.equal(await page.$(".mpFallback button"), null, "Incomplete BT content cannot fall back to a normal file player");
  await click("返回");
  await page.waitForSelector(".mpOverlay", { hidden: true });

  // Active HTTP playback is offered only after the native engine confirms committed bytes.
  await page.evaluate(() => {
    const task = {
      id: "http-preview-ui", url: "https://media.example.org/preview.mp4", file_name: "preview-range.mp4",
      destination: "/downloads", status: "downloading", task_kind: "http", accepts_ranges: false,
      total_bytes: 10_000_000, downloaded_bytes: 1_000_000, speed: 1_000_000,
      created_at: Date.now(), category: "视频", queue_position: 0, priority: 0, retry_count: 0, max_retries: 3,
      source: "mobile", headers: {}, per_task_speed_limit: 0, collision_policy: "rename",
      completion_action: "none", connection_count: 2, active_connections: 2,
      segments: [{ index: 0, start_byte: 0, end_byte: 4_999_999, downloaded_bytes: 0, status: "downloading" }],
    };
    window.setHttpPreviewTask = changes => {
      Object.assign(task, changes);
      window.maobuEvents([{ name: "task-updated", payload: { task: { ...task } } }]);
    };
    window.setHttpPreviewTask({});
  });
  await has("preview-range.mp4");
  const openHttpDetail = async (name = "preview-range.mp4") => {
    await page.evaluate(label => Array.from(document.querySelectorAll(".taskMain"))
      .find(button => button.innerText.includes(label)).click(), name);
    await page.waitForSelector('.sheet[data-state="open"]');
  };
  const hasHttpPreviewButton = () => page.evaluate(() => Array.from(document.querySelectorAll(".sheet button"))
    .some(button => button.innerText.trim() === "边下边播"));
  await openHttpDetail();
  assert.equal(await hasHttpPreviewButton(), false);
  assert.deepEqual(await page.evaluate(() => window.httpPreviewCalls), []);
  await page.evaluate(() => window.setHttpPreviewTask({ accepts_ranges: true }));
  await page.waitForFunction(() => window.httpPreviewCalls.some(call => call.name === "http_preview_available"));
  assert.equal(await hasHttpPreviewButton(), false);
  await page.evaluate(() => {
    window.mockHttpPreviewAvailable = true;
    window.maobuEvents([{ name: "http-preview-availability", payload: { id: "http-preview-ui", ready: true } }]);
  });
  await click("边下边播");
  await page.waitForSelector("html.native-player-active .mpOverlay");
  assert.equal(await page.$(".mpOverlay video"), null);
  const seekCountBeforePreview = await page.evaluate(() => window.nativePlayerSeeks?.length || 0);
  await nativePosition(1000);
  await nativePosition(160000);
  assert.equal(await page.$(".mpSkipToast"), null);
  assert.equal(await page.evaluate(() => window.nativePlayerSeeks?.length || 0), seekCountBeforePreview);
  await click("返回");
  await page.waitForSelector(".mpOverlay", { hidden: true });
  assert.equal(await page.$("html.native-player-active"), null);
  await page.evaluate(() => { window.mockHttpPreviewError = true; });
  await openHttpDetail();
  await page.waitForFunction(() => document.querySelector(".sheet")?.textContent.includes("边下边播"));
  await page.evaluate(() => window.maobuEvents([
    { name: "http-preview-availability", payload: { id: "http-preview-ui", ready: false } },
  ]));
  await page.waitForFunction(() => !document.querySelector(".sheet")?.textContent.includes("边下边播"));
  await page.evaluate(() => window.maobuEvents([
    { name: "http-preview-availability", payload: { id: "http-preview-ui", ready: true } },
  ]));
  await click("边下边播");
  await has("该播放位置的数据未下载，请稍后重试");
  assert.equal(await page.$(".mpFallback button"), null);
  const httpPreviewCalls = await page.evaluate(() => window.httpPreviewCalls);
  assert.equal(httpPreviewCalls.filter(call => call.name === "native_player_load_http").length, 2);
  for (const { args } of httpPreviewCalls.filter(call => call.name === "native_player_load_http")) {
    assert.equal(args.startMs, 0);
    assert.equal(args.fileIndex, undefined);
    assert.equal(args.relative, undefined);
  }
  assert(!httpPreviewCalls.some(call => ["native_player_load", "preview_prepare", "media_subtitles", "export", "open"].includes(call.name)));
  await click("返回");
  await page.waitForSelector(".mpOverlay", { hidden: true });
  await page.evaluate(() => {
    window.mockHttpPreviewError = false;
    window.setHttpPreviewTask({ file_name: "preview-range.m4a" });
  });
  await has("preview-range.m4a");
  await openHttpDetail("preview-range.m4a");
  await click("边下边播");
  await page.waitForSelector("html.native-player-active .mpAudioStage");
  assert.equal(await page.$(".mpAudioStage audio"), null);
  await click("返回");
  await page.waitForSelector(".mpOverlay", { hidden: true });
  await page.evaluate(() => window.maobuEvents([{ name: "task-removed", payload: { id: "http-preview-ui" } }]));

  await page.evaluate(() => {
    Array.from(document.querySelectorAll(".taskMain")).find(b => b.innerText.includes("SONE-454-UC")).click();
  });
  await page.waitForSelector('.sheet[data-state="open"]');

  // 6d. Wave 8: BT live diagnostics + fetched_bytes buffer hint (without forging verified progress), live_remux_mp4 toggle, ScheduleAndStatsPage & pip-changed forwarding
  await page.evaluate(() => {
    window.maobuEvents([{
      name: "task-updated",
      payload: {
        task: {
          id: "bt-sone", url: "magnet:?xt=urn:btih:f6f04fd0892f7f4dc4b8dfea3b6f2b6690bf9925",
          file_name: "SONE-454-UC", destination: "/downloads",
          total_bytes: 4800000000, downloaded_bytes: 0, speed: 1200000, status: "downloading",
          created_at: Date.now(), category: "BT", queue_position: 0, priority: 0, retry_count: 0, max_retries: 3,
          source: "mobile", headers: {}, per_task_speed_limit: 0, collision_policy: "rename",
          completion_action: "none", connection_count: 1, active_connections: 4, segments: [], task_kind: "bt",
          bt_meta: { info_hash: "f6f04fd0892f7f4dc4b8dfea3b6f2b6690bf9925", selected_files: [1], metadata_ready: true, display_name: "SONE-454-UC" },
          bt_runtime: {
            num_peers: 4, num_seeds: 2, seeds_known: true, upload_speed: 0, fetching_metadata: false,
            dht_nodes: 158, live_peers: 4, queued_peers: 12, connecting_peers: 2,
            fetched_bytes: 5242880, tracker_count: 33,
          },
        },
      },
    }]);
  });
  await has("DHT 158 节点 · 活跃 4 / 候选 12 / 握手中 2 · 33 Trackers");
  await has("已接收缓冲 5.0 MB，等待分片校验完成");
  await page.evaluate(() => { document.querySelector(".toast")?.click(); });
  await settle();
  for (const theme of ["light", "dark"]) {
    await page.emulateMediaFeatures([{ name: "prefers-color-scheme", value: theme }]);
    await page.screenshot({ path: join(out, `v8-bt-diag-${theme}.png`) });
  }
  await page.emulateMediaFeatures([{ name: "prefers-color-scheme", value: "light" }]);
  await click("关闭");

  // Push a scheduled task + verify live_remux_mp4 toggle + ScheduleAndStatsPage (both tabs)
  await page.evaluate(() => {
    window.scheduledFixture = {
      id: "sched-1", url: "https://mirror.example.org/nightly-build.iso",
      file_name: "nightly-build.iso", destination: "/downloads",
      total_bytes: 1073741824, downloaded_bytes: 0, speed: 0, status: "scheduled",
      created_at: Date.now(), scheduled_at: Date.now() + 7200_000,
      category: "压缩包", queue_position: 0, priority: 0, retry_count: 0, max_retries: 3,
      source: "mobile", headers: {}, per_task_speed_limit: 0, collision_policy: "rename",
      completion_action: "none", connection_count: 8, active_connections: 0, segments: [], task_kind: "http",
    };
    window.maobuEvents([{
      name: "task-updated",
      payload: { task: window.scheduledFixture },
    }]);
  });
  await click("下载设置");
  await openHub("downloads");
  await has("直播录制自动转 MP4");
  await click("直播录制自动转 MP4");
  await click("保存设置");
  await has("设置已保存");
  assert.equal(await page.evaluate(() => window.lastSavedSettings?.live_remux_mp4), false, "Expected live_remux_mp4=false persisted");
  await click("直播录制自动转 MP4");
  await click("保存设置");
  await page.waitForFunction(() => window.lastSavedSettings?.live_remux_mp4 === true);
  await backToHub();

  await openHub("tools");
  await page.click('[data-tool-toggle="schedule"]');
  await page.waitForSelector(".schedPage");
  await has("定时计划任务");
  await has("nightly-build.iso");
  const scheduleViewport = page.viewport();
  await page.setViewport({ width: 320, height: 568, deviceScaleFactor: 1.25 });
  await page.waitForFunction(() => {
    const row = document.querySelector(".scheduledTaskRow");
    return row && row.scrollWidth <= row.clientWidth
      && row.querySelector(".sessionActions").getBoundingClientRect().top >= row.querySelector(".ruleMeta").getBoundingClientRect().bottom;
  });
  await page.setViewport(scheduleViewport);
  const originalSchedule = await page.evaluate(() => window.scheduledFixture.scheduled_at);
  await click("暂停计划");
  await has("已暂停计划，保留原定时间");
  await click("恢复计划");
  await has("已恢复任务");
  assert.equal(await page.evaluate(() => window.scheduledFixture.scheduled_at), originalSchedule);
  await page.evaluate(() => { window.failStartScheduled = true; });
  await click("立即开始");
  await has("任务的计划已变化，请返回计划列表查看最新状态");
  assert.equal(await page.evaluate(() => window.scheduledFixture.status), "scheduled");
  await click("立即开始");
  await has("已加入下载队列");
  await has("暂无定时计划任务");
  assert.deepEqual(await page.evaluate(() => window.lastCall), { name: "task_start_scheduled_now", args: { id: "sched-1" } });
  await click("下载统计趋势");
  await has("近 7 天下载趋势");
  await has("文件类型分布");
  assert(await page.$$eval(".schedChartSvg rect.schedBarRect", els => els.length === 7), "Expected 7 SVG bars in 7-day trend chart");
  assert(await page.$$eval(".schedBarTrack", els => els.length >= 1), "Expected type proportion bars");
  await page.evaluate(() => { document.querySelector(".toast")?.click(); });
  await settle();
  for (const theme of ["light", "dark"]) {
    await page.emulateMediaFeatures([{ name: "prefers-color-scheme", value: theme }]);
    await page.screenshot({ path: join(out, `v8-schedule-stats-${theme}.png`) });
  }
  await page.emulateMediaFeatures([{ name: "prefers-color-scheme", value: "light" }]);
  await backToHub();
  await click("任务列表");

  // Verify native PiP HUD hiding (.mpOverlay.isPip) + multi-track selector (audio + embedded subtitle)
  await page.evaluate(() => { window.mockNativePlayer = true; });
  await click("播放媒体");
  await page.waitForSelector(".mpOverlay");
  await page.waitForSelector('button[aria-label="画中画"]');
  await click("更多播放操作");
  await page.waitForSelector(".mpPopActions .mpActionList");
  await click("保存当前画面");
  await has("图片已保存：fixture-frame.png");
  assert.equal(await page.evaluate(() => window.frameCalls.length), 1);
  assert.equal(await page.evaluate(() => window.frameCopyCalls?.length ?? 0), 0, "Saving a frame must leave the clipboard untouched");
  await click("更多播放操作");
  const frameActionsViewport = page.viewport();
  await page.setViewport({ width: 320, height: 568, deviceScaleFactor: 1.25 });
  for (const theme of ["light", "dark"]) {
    await page.emulateMediaFeatures([{ name: "prefers-color-scheme", value: theme }]);
    await page.waitForFunction(() => {
      const actions = document.querySelector(".mpActionList");
      return actions && getComputedStyle(actions.closest(".mpDrawerMask")).opacity === "1"
        && getComputedStyle(actions.closest(".mpDrawer")).opacity === "1"
        && actions.scrollWidth <= actions.clientWidth && [...actions.querySelectorAll("button")].every(button => {
        const box = button.getBoundingClientRect();
        const style = getComputedStyle(button);
        return button.contains(document.elementFromPoint(box.left + box.width / 2, box.top + box.height / 2))
          && style.backgroundColor === "rgba(0, 0, 0, 0)" && style.color === "rgba(235, 242, 252, 0.92)";
      });
    });
    await page.screenshot({ path: join(out, `player-frame-actions-320-${theme}.png`) });
  }
  await page.setViewport(frameActionsViewport);
  await page.emulateMediaFeatures([{ name: "prefers-color-scheme", value: "light" }]);
  await page.evaluate(() => { window.failFrameCopy = true; });
  await click("复制当前画面");
  await has("无法复制当前画面，请保持播放器打开后重试");
  await click("更多播放操作");
  await click("复制当前画面");
  await has("已复制当前画面，可在 5 分钟内粘贴");
  assert.deepEqual(await page.evaluate(() => window.frameCopyCalls), [{}, {}]);
  assert.equal(await page.evaluate(() => window.frameCalls.length), 1, "Copying a frame must not open the save workflow");
  await click("播放倍速");
  await click("3x");
  await has("倍速：3x");
  await click("画中画");
  assert.equal(await page.evaluate(() => window.phase4Calls.at(-1)?.name), "native_player_enter_pip");
  await page.evaluate(() => window.maobuEvents([{ name: "pip-changed", payload: { active: true } }]));
  await page.waitForSelector(".mpOverlay.isPip");
  await nativePosition(1000, { rate: 2, durationMs: 100000 });
  await page.evaluate(() => window.maobuEvents([{ name: "pip-changed", payload: { active: false } }]));
  await page.waitForFunction(() => !document.querySelector(".mpOverlay.isPip"));
  await has("无法使用 3x，当前为 2x");
  await click("字幕");
  await page.waitForSelector('[aria-label="音轨与内封字幕"]');
  await has("音轨切换");
  await has("内封字幕轨");
  await has("English (AAC)");
  await page.evaluate(() => {
    Array.from(document.querySelectorAll(".mpDrawer button")).find(b => b.innerText.includes("English (AAC)")).click();
  });
  await page.waitForFunction(() => window.phase4Calls.some(c => c.name === "native_player_select_track" && c.index === 2));
  await click("演示视频.vtt");
  await click("外观");
  await page.waitForFunction(() => document.querySelector(".mpSubtitleSample .mpCueText")?.textContent === "猫步下载器移动端字幕测试");
  await click("字幕颜色 暖黄");
  await click("字幕底衬");
  for (const label of ["字幕字号", "字幕距底"]) {
    await page.focus(`input[aria-label="${label}"]`);
    await page.keyboard.press("End");
  }
  await page.$eval(".mpSubtitleAppearance", panel => panel.scrollIntoView({ block: "end" }));
  await page.evaluate(() => Promise.all(document.querySelector(".mpDrawerMask").getAnimations({ subtree: true }).map(a => a.finished)));
  await page.screenshot({ path: join(out, "subtitle-appearance.png") });
  await page.evaluate(() => window.maobuBack());
  assert.deepEqual(await page.$eval(".mpSubtitle .mpCueText", cue => {
    const style = getComputedStyle(cue);
    return [style.color, style.fontSize, style.backgroundColor, style.getPropertyValue("--mp-cue-offset").trim()];
  }), ["rgb(253, 224, 71)", "36px", "rgba(8, 10, 14, 0)", "28%"]);
  await click("返回");
  await page.waitForSelector(".mpOverlay", { hidden: true });
  await click("播放媒体");
  await click("字幕");
  await click("外观");
  await page.waitForSelector('button[aria-label="字幕颜色 暖黄"][aria-pressed="true"]');
  assert.equal(await page.$eval('input[aria-label="字幕字号"]', el => el.value), "36");
  await page.evaluate(() => window.maobuBack());
  await click("返回");
  await page.waitForSelector(".mpOverlay", { hidden: true });
  await page.evaluate(() => { window.mockNativePlayer = false; });

  await page.evaluate(() => window.maobuEvents([{ name: "preview-completed", payload: { id: "done-vid" } }]));
  await page.waitForSelector(".mpOverlay");
  await has("航拍城市夜景-4K.mp4");
  await click("返回");
  await page.waitForSelector(".mpOverlay", { hidden: true });

  // 7. Safe-area 100% container fit + Responsive overflow & tab-clipping verification across 320px .. 1440px
  for (const [width, height, scale] of [[320, 568, 1], [390, 844, 1.25], [1280, 720, 1], [1440, 900, 1.25]]) {
    await page.setViewport({ width, height, deviceScaleFactor: scale });
    assert(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth), "Horizontal overflow at " + width);
    assert(await page.evaluate(() => {
      const app = document.querySelector(".app").getBoundingClientRect();
      const top = document.querySelector(".topBar").getBoundingClientRect();
      const nav = document.querySelector(".bottomNav").getBoundingClientRect();
      return app.height <= innerHeight + 1 && top.top >= 0 && nav.bottom <= innerHeight + 1;
    }), "Safe-area container overflow at " + width + "x" + height);
    assert(await page.$eval(".tabs", n => n.scrollWidth <= n.clientWidth), "Task filters clipped at " + width);
  }

  // Dense task lists at the smallest supported test viewport, with long names and batch actions visible.
  await page.setViewport({ width: 320, height: 568, deviceScaleFactor: 1 });
  await page.evaluate(() => window.maobuEvents([{ name: 'snapshot', payload: Array.from({ length: 240 }, (_, index) => ({
    id: `dense-${index}`, file_name: `带有非常长文件名的模拟批量下载任务-${'很长的文件名'.repeat(10)}-${index}.zip`,
    status: 'paused', task_kind: 'http', url: `https://example.test/${index}.zip`, source: 'mobile',
    created_at: Date.now() - index, downloaded_bytes: 100, total_bytes: 1024, speed: 0,
  })) }]));
  await page.waitForFunction(() => document.querySelectorAll('.taskRow').length === 240);
  await click('选择多个任务'); await click('全选可见'); await has('已选 240 / 240 项');
  assert.equal(await page.$eval('.selectBar', bar => bar.scrollWidth <= bar.clientWidth), true);
  assert.equal(await page.$eval('.selectBar strong', count => count.getBoundingClientRect().height < 28), true);
  assert.equal(await page.$eval('.taskTitle', title => title.scrollWidth > title.clientWidth), true);
  assert.equal(await page.$$eval('.tabs .mbSegLabel', labels => labels.every(label => label.scrollWidth <= label.clientWidth)), true);
  const selectionTheme = await page.evaluate(() => document.documentElement.dataset.theme);
  for (const theme of ['light', 'dark']) {
    await page.evaluate(value => { document.documentElement.dataset.theme = value; }, theme);
    await page.screenshot({ path: join(out, `task-selection-narrow-${theme}.png`) });
  }
  await page.evaluate(value => {
    if (value) document.documentElement.dataset.theme = value;
    else delete document.documentElement.dataset.theme;
  }, selectionTheme);
  await click('结束多选');

  // Queue steps are relative to waiting tasks of the same priority, even across status filters.
  await page.evaluate(() => {
    window.queueFixtures = [
      ['queue-high', '高优先级任务', 'queued', -1],
      ['queue-normal', '普通任务', 'queued', 0],
      ['queue-scheduled', '计划下载', 'scheduled', 0],
      ['queue-low', '低优先级任务', 'queued', 1],
    ].map(([id, file_name, status, priority], queue_position) => ({
      id, file_name, status, priority, queue_position, task_kind: 'http', url: `https://example.test/${id}.bin`,
      source: 'mobile', created_at: Date.now() - queue_position, downloaded_bytes: 0, total_bytes: 1024, speed: 0,
    }));
    window.maobuEvents([{ name: 'snapshot', payload: window.queueFixtures }]);
  });
  await has('普通任务');
  async function openNormalTaskDetails() {
    await page.evaluate(() => [...document.querySelectorAll('.taskMain')]
      .find(button => button.querySelector('.taskTitle')?.textContent === '普通任务').click());
    await page.waitForSelector('.sheet[data-state="open"]');
  }
  await openNormalTaskDetails();
  await has('前面还有 2 个排队任务');
  await page.evaluate(() => {
    window.queueReason = { kind: "waiting-concurrency-limit", active_count: 4 };
    window.maobuEvents([{ name: 'task-updated', payload: { task: { ...window.queueFixtures[0], status: 'downloading' } } }]);
  });
  await has('已有 4 个任务占用并发名额');
  const reasonCalls = await page.evaluate(() => window.queueReasonCalls);
  await page.evaluate(() => window.maobuEvents([{ name: 'task-updated', payload: {
    task: { ...window.queueFixtures[0], status: 'downloading', speed: 512 },
  } }]));
  await settle();
  assert.equal(await page.evaluate(() => window.queueReasonCalls), reasonCalls);
  await click('信息与操作');
  await page.evaluate(() => [...document.querySelectorAll('.sheet details > summary')]
    .find(summary => summary.textContent.trim() === '完成后动作').click());
  await page.waitForSelector('[aria-label="任务完成后动作"]:enabled');
  assert.equal(await getSelectValue(page, '[aria-label="任务完成后动作"]'), 'none');
  await pickSelect(page, '[aria-label="任务完成后动作"]', 'export');
  await click('保存完成动作');
  await has('完成动作已保存');
  await click('关闭');
  await openNormalTaskDetails();
  await click('信息与操作');
  await page.evaluate(() => [...document.querySelectorAll('.sheet details > summary')]
    .find(summary => summary.textContent.trim() === '完成后动作').click());
  await page.waitForSelector('[aria-label="任务完成后动作"]:enabled');
  assert.equal(await getSelectValue(page, '[aria-label="任务完成后动作"]'), 'export');
  await pickSelect(page, '[aria-label="任务完成后动作"]', 'none');
  await click('保存完成动作');
  await page.waitForFunction(() => window.taskCompletionActions['queue-normal'] === 'none');
  await click('关闭');
  await page.evaluate(() => window.maobuEvents([{ name: 'snapshot', payload: window.queueFixtures }]));

  await click('排序与筛选'); await click('队列顺序'); await click('排序与筛选');
  const queuedNames = () => page.$$eval('.taskTitle', titles => titles.map(title => title.textContent));
  const saveQueuePriority = async (label, expected) => {
    await openNormalTaskDetails(); await click('信息与操作');
    await page.evaluate(() => [...document.querySelectorAll('.sheet details > summary')]
      .find(summary => summary.textContent.includes('高级策略与队列')).click());
    await click(label);
    assert.equal(await page.$eval(priorityField, input => input.value), String(expected));
    await click('保存高级策略'); await has('高级策略已保存');
    assert.equal(await page.evaluate(() => window.queueFixtures.find(row => row.id === 'queue-normal').priority), expected);
    await click('关闭');
  };
  await saveQueuePriority('低优先', 1);
  assert.deepEqual(await queuedNames(), ['高优先级任务', '计划下载', '普通任务', '低优先级任务']);
  await saveQueuePriority('高优先', -1);
  assert.deepEqual(await queuedNames(), ['高优先级任务', '普通任务', '计划下载', '低优先级任务']);
  await saveQueuePriority('普通', 0);
  assert.deepEqual(await queuedNames(), ['高优先级任务', '普通任务', '计划下载', '低优先级任务']);

  await click('选择多个任务');
  await click('更多已选操作');
  assert.equal(await page.$eval('.selectBar button[aria-label="队列优先级"]', button => button.disabled), true);
  await click('更多已选操作');
  await page.evaluate(() => [...document.querySelectorAll('.taskMain')]
    .filter(button => ['高优先级任务', '普通任务'].includes(button.querySelector('.taskTitle')?.textContent)).forEach(button => button.click()));
  await click('更多已选操作');
  await click('队列优先级'); await has('批量调整队列优先级');
  await page.evaluate(() => window.maobuBack());
  await page.waitForSelector('.sheet', { hidden: true });
  await has('已选 2 / 4 项');
  await click('更多已选操作');
  await click('队列优先级'); await click('移到队尾'); await has('已调整 2 项队列优先级');
  assert.deepEqual(await page.evaluate(() => window.lastQueuePriority), { ids: ['queue-high', 'queue-normal'], action: 'tail' });
  await page.waitForFunction(() => [...document.querySelectorAll('.taskTitle')].map(title => title.textContent).join() ===
    '计划下载,低优先级任务,高优先级任务,普通任务');
  await has('已选 2 / 4 项');
  await click('结束多选');
  await page.evaluate(() => { document.querySelector('.toast')?.click(); window.maobuEvents([{ name: 'snapshot', payload: window.queueFixtures }]); });
  await click('清除筛选');

  await click('更多操作 普通任务');
  await has('同优先级队列 1 / 2');
  assert.equal(await page.$$eval('.mbActionItem', items => items.find(item => item.textContent === '上移队列')?.disabled), true);
  await click('下移队列');
  await has('队列顺序已更新');
  await page.evaluate(() => document.querySelector('.toast')?.click());
  assert.deepEqual(await page.evaluate(() => window.lastQueueReorder), { id: 'queue-normal', direction: 'down' });
  assert.deepEqual(await page.$$eval('.taskTitle', titles => titles.map(title => title.textContent)), ['高优先级任务', '计划下载', '普通任务', '低优先级任务']);
  await click('更多操作 普通任务');
  await has('同优先级队列 2 / 2');
  assert.equal(await page.$$eval('.mbActionItem', items => items.find(item => item.textContent === '下移队列')?.disabled), true);
  await checkQueuePlacement(page);
  await page.locator('.mbActionItem:has(svg.lucide-archive)').click();
  await has('归档会停止任务并保留下载链接和已下载的文件');
  await click('归档到历史并保留文件');
  await has('已归档 1 个任务，文件已保留');
  assert.deepEqual(await page.evaluate(() => window.lastArchived), { id: 'queue-normal' });
  assert.equal(await page.$$eval('.taskTitle', titles => titles.some(title => title.textContent === '普通任务')), false);
  await click('历史（含已取消）');
  await has('普通任务');
  await click('更多操作 普通任务');
  await has('重新下载');
  await click('更多操作 普通任务');
  await page.waitForSelector('.mbActionSheet', { hidden: true });

  const historyOutputButtons = '[role="dialog"] button';
  async function openHistoryOutputTask(name, id) {
    await page.evaluate(label => [...document.querySelectorAll('.taskMain')]
      .find(button => button.querySelector('.taskTitle')?.textContent === label).click(), name);
    await page.waitForSelector('.sheet[data-state="open"]');
    await page.waitForFunction(taskId => window.historyOutputChecks?.some(check => check.id === taskId), {}, id);
  }
  await openHistoryOutputTask('普通任务', 'queue-normal');
  assert.equal(await page.$$eval(historyOutputButtons, buttons => buttons.some(button => button.textContent.includes('打开文件'))), false);
  await click('关闭');
  await page.evaluate(() => {
    const now = Date.now();
    const archived = [
      ['history-retained', '仍可访问的归档.mp4'], ['history-absent', '已搬走的归档.mp4'],
    ].map(([id, file_name]) => ({ id, file_name, status: 'cancelled', task_kind: 'http',
      url: `https://example.test/${id}.mp4`, created_at: now - 1000, completed_at: now,
      downloaded_bytes: 512, total_bytes: 512, speed: 0, priority: 0 }));
    window.maobuEvents(archived.map(task => ({ name: 'task-updated', payload: { task } })));
  });
  await has('仍可访问的归档.mp4');
  await openHistoryOutputTask('仍可访问的归档.mp4', 'history-retained');
  await click('打开文件');
  assert.deepEqual(await page.evaluate(() => window.lastCall), { name: 'open', args: { id: 'history-retained' } });
  await click('分享文件');
  await has('已唤起系统分享');
  assert.deepEqual(await page.evaluate(() => window.lastCall), { name: 'share_file', args: { id: 'history-retained' } });
  await click('另存到手机');
  await has('已另存');
  assert.deepEqual(await page.evaluate(() => window.lastCall), { name: 'export', args: { id: 'history-retained' } });
  await click('关闭');
  await openHistoryOutputTask('已搬走的归档.mp4', 'history-absent');
  assert.equal(await page.$$eval(historyOutputButtons, buttons => buttons.some(button => button.textContent.includes('打开文件'))), false);
  await click('关闭');
  await page.evaluate(() => window.maobuEvents(['history-retained', 'history-absent']
    .map(id => ({ name: 'task-removed', payload: { id } }))));

  // Completed history groups real finished timestamps without changing task records.
  await page.evaluate(() => {
    const now = Date.now(), day = 86_400_000;
    const finished = [
      ["history-old", "超过归档天数.pdf", now - 40 * day],
      ["history-overflow", "超过主列表条数.pdf", now - 2 * day],
      ["history-recent", "新完成的任务.pdf", now],
    ].map(([id, file_name, completed_at]) => ({
      id, file_name, completed_at, status: "completed", task_kind: "http", url: `https://example.test/${id}.pdf`,
      created_at: completed_at - day, downloaded_bytes: 512, total_bytes: 512, speed: 0, priority: 0,
    }));
    window.completedHistoryFixture = finished[2];
    window.maobuEvents(finished.map(task => ({ name: "task-updated", payload: { task } })));
  });
  await has("普通任务");
  assert.deepEqual(await page.$$eval('.taskTitle', titles => titles.map(title => title.textContent)), ['普通任务']);
  async function openCompletedHistorySettings() {
    await click('下载设置');
    await openHub('alerts');
    await has('已完成任务归档');
    await page.evaluate(() => {
      const d = [...document.querySelectorAll('.settingsPage details.settingsFold > summary')]
        .find(summary => summary.textContent.trim() === '已完成任务归档')?.parentElement;
      if (d) d.open = true;
    });
  }
  await openCompletedHistorySettings();
  await page.waitForSelector('[aria-label="自动归入历史"][aria-checked="false"]');
  await click('自动归入历史');
  await page.locator('[aria-label="自动归档天数"]').fill("30");
  await page.locator('[aria-label="主列表完成数上限"]').fill("1");
  await page.evaluate(() => document.querySelector('.toast')?.click());
  await page.setViewport({ width: 320, height: 568, deviceScaleFactor: 1.25 });
  for (const theme of ["light", "dark"]) {
    await page.emulateMediaFeatures([{ name: "prefers-color-scheme", value: theme }]);
    await page.$eval('[aria-label="自动归入历史"]', element => element.closest("details").scrollIntoView({ block: "center" }));
    assert.equal(await page.$eval(".settingsPage", panel => panel.scrollWidth <= panel.clientWidth), true);
    await page.screenshot({ path: join(out, `settings-completed-history-320-${theme}.png`) });
  }
  await click('保存设置');
  await page.waitForFunction(() => JSON.parse(localStorage.getItem("maobu_mobile_completed_history_v1") || "{}").keepCompleted === 1);
  await backToHub();
  await click('任务列表');
  await has('超过归档天数.pdf');
  assert.deepEqual(await page.$$eval('.taskTitle', titles => titles.map(title => title.textContent).sort()),
    ['普通任务', '超过主列表条数.pdf', '超过归档天数.pdf'].sort());
  await page.evaluate(() => document.querySelector('.toast')?.click());
  await click('排序与筛选');
  await page.waitForSelector('.inlineFilterDrawer');
  assert.equal(await page.$('.sheet'), null);
  await click('近 7 天');
  assert.deepEqual(await page.$$eval('.taskTitle', titles => titles.map(title => title.textContent).sort()),
    ['普通任务', '超过主列表条数.pdf'].sort());
  for (const theme of ['light', 'dark']) {
    await page.emulateMediaFeatures([{ name: 'prefers-color-scheme', value: theme }]);
    assert.equal(await page.$eval('.inlineFilterDrawer', panel => panel.scrollWidth <= panel.clientWidth + 1), true);
    await page.screenshot({ path: join(out, `filter-history-date-320-${theme}.png`) });
  }
  await click('排序与筛选');
  await page.waitForSelector('.inlineFilterDrawer', { hidden: true });
  await has('完成日期 · 近 7 天');
  await click('清除筛选');
  assert.equal(await page.$$eval('.taskTitle', titles => titles.length), 3);
  await click('已完成');
  await has('新完成的任务.pdf');
  assert.deepEqual(await page.$$eval('.taskTitle', titles => titles.map(title => title.textContent)), ['新完成的任务.pdf']);
  await click('排序与筛选'); await click('今天'); await click('排序与筛选');
  assert.deepEqual(await page.$$eval('.taskTitle', titles => titles.map(title => title.textContent)), ['新完成的任务.pdf']);
  await click('清除筛选');

  async function reviewCompletedClear() {
    await click('批量操作');
    await click('清理已完成记录（1，保留文件）');
    await has('将移除「已完成」分类中的 1 条任务记录。历史记录和已下载文件会保留。');
  }
  const completedClearRequests = () => page.evaluate(() => window.batchCalls.filter(a => a.action.startsWith('clear_completed')));
  const confirmCompletedClear = '[role="dialog"] button.danger';
  await reviewCompletedClear();
  assert.deepEqual(await completedClearRequests(), []);
  assert.equal(await page.$eval('.sheetBody', body => body.scrollWidth <= body.clientWidth), true);
  assert.equal(await page.evaluate(() => window.maobuBack()), true);
  await page.waitForSelector(confirmCompletedClear, { hidden: true });
  assert.deepEqual(await completedClearRequests(), []);

  await reviewCompletedClear();
  await page.evaluate(() => {
    const replacement = { ...window.completedHistoryFixture, id: 'history-newer', file_name: '确认期间新完成.pdf', completed_at: Date.now() + 1_000 };
    window.maobuEvents([{ name: 'task-updated', payload: { task: replacement } }]);
  });
  await has('这些记录已变化，目前没有可清理的记录。');
  await page.waitForSelector(`${confirmCompletedClear}:disabled`);
  await click('取消');
  assert.deepEqual(await completedClearRequests(), []);
  await page.evaluate(() => window.maobuEvents([{ name: 'task-removed', payload: { id: 'history-newer' } }]));

  await reviewCompletedClear();
  await click('确认清理记录');
  await has('已清理 1 条已完成记录');
  assert.deepEqual(await completedClearRequests(), [{ action: 'clear_completed_records', records: [
    { id: 'history-recent', completed_at: await page.evaluate(() => window.completedHistoryFixture.completed_at) },
  ] }]);
  await has('超过主列表条数.pdf');
  assert.deepEqual(await page.$$eval('.taskTitle', titles => titles.map(title => title.textContent)), ['超过主列表条数.pdf']);
  await click('历史（含已取消）');
  await has('超过归档天数.pdf');
  await click('已完成');

  await openCompletedHistorySettings();
  await page.waitForSelector('[aria-label="自动归入历史"][aria-checked="true"]');
  assert.equal(await page.$eval('[aria-label="主列表完成数上限"]', input => input.value), "1");
  await click('自动归入历史');
  await click('保存设置');
  await page.waitForFunction(() => JSON.parse(localStorage.getItem("maobu_mobile_completed_history_v1") || "{}").enabled === false);
  await backToHub();
  await click('任务列表');
  await has('超过归档天数.pdf');
  assert.equal(await page.$$eval('.taskTitle', titles => titles.length), 2);
  await click('历史（含已取消）');
  await has('普通任务');
  assert.deepEqual(await page.$$eval('.taskTitle', titles => titles.map(title => title.textContent)), ['普通任务']);
  assert.deepEqual(await page.evaluate(() => window.lastArchived), { id: 'queue-normal' });

  // Global completion preference is a composer default, not a background or batch action.
  await click('下载设置');
  await openHub('downloads');
  const defaultCompletionField = '[aria-label="默认完成动作"]';
  await page.waitForSelector(`${defaultCompletionField}:enabled`);
  assert.equal(await getSelectValue(page, defaultCompletionField), 'none');
  await pickSelect(page, defaultCompletionField, 'open');
  await page.evaluate(() => document.querySelector('.toast')?.click());
  for (const theme of ["light", "dark"]) {
    await page.evaluate(t => { document.documentElement.dataset.theme = t; }, theme);
    await page.$eval(defaultCompletionField, select => select.scrollIntoView({ block: "center" }));
    assert.equal(await page.$eval(".settingsPage", panel => panel.scrollWidth <= panel.clientWidth), true);
    await page.screenshot({ path: join(out, `settings-default-completion-320-${theme}.png`) });
  }
  await page.evaluate(() => { document.documentElement.dataset.theme = "light"; });
  await click('保存设置');
  await page.waitForFunction(() => window.mobileBackupState().mobilePrefs.default_completion_action === 'open');
  assert.equal(await page.evaluate(() => window.taskCompletionActions['queue-normal']), 'none');
  await backToHub();
  await click('任务列表');
  async function openDefaultCompletionDraft(url) {
    await page.evaluate(text => window.maobuIncoming({ text }), url);
    await page.waitForSelector('.sheet[data-state="open"]');
    await page.evaluate(() => {
      document.querySelector('.toast')?.click();
    });
    await click("下载选项与高级请求头");
    await page.waitForSelector('.sheet [role="combobox"][aria-label="完成后动作"]:enabled');
  }
  const completionField = '.sheet [role="combobox"][aria-label="完成后动作"]';
  await openDefaultCompletionDraft('https://example.org/default-completion.mp4');
  assert.equal(await getSelectValue(page, completionField), 'open');
  await click('开始下载');
  await page.waitForSelector('.sheet', { hidden: true });
  assert.equal(await page.evaluate(() => window.taskAddCalls.at(-1).completion_action), 'open');
  await openDefaultCompletionDraft('https://example.org/override-completion.mp4');
  await pickSelect(page, completionField, 'none');
  await click('开始下载');
  await page.waitForSelector('.sheet', { hidden: true });
  assert.equal(await page.evaluate(() => window.taskAddCalls.at(-1).completion_action), 'none');
  await openDefaultCompletionDraft('https://example.org/batch-completion-1.mp4\nhttps://example.org/batch-completion-2.mp4');
  await click('开始下载');
  await page.waitForSelector('.sheet', { hidden: true });
  assert.deepEqual(await page.evaluate(() => window.taskAddCalls.slice(-2).map(task => 'completion_action' in task)), [false, false]);
  await openDefaultCompletionDraft('https://x.com/demo/status/8800');
  await click('开始下载');
  await page.waitForSelector('.sheet', { hidden: true });
  assert.equal(await page.evaluate(() => window.mediaCalls.findLast(call => call.name === 'media_add')?.options?.completion_action), 'open');

  await checkMobileUpgrades({ page, click, has });
  await checkMobileUiOverhaul({ page, click, has, out });
  await checkMobileRound3Showcase(page, "http://127.0.0.1:" + server.address().port, {
    out,
    showcaseDir: process.env.MAOBU_SHOWCASE_DIR,
  });
  await checkMobileRound4Showcase(page, "http://127.0.0.1:" + server.address().port, {
    out,
    showcaseDir: process.env.MAOBU_SHOWCASE_DIR,
  });
  await checkMobileRound5RemediationAudit(page, "http://127.0.0.1:" + server.address().port, {
    out,
    showcaseDir: process.env.MAOBU_SHOWCASE_DIR,
  });
  await checkWorkspaceLanguage({ page, click, has, out });
  assert.deepEqual(exceptions, []);
  console.log("Mobile UI checks passed. Screenshots: " + out);
} finally {
  await browser.close();
  server.close();
}
