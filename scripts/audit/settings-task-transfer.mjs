// Exercise the built desktop entry with only local browser IPC fixtures.
import assert from "node:assert/strict";
import { existsSync } from "node:fs";
import { mkdtemp } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import puppeteer from "puppeteer-core";
import { preview } from "vite";

const output = await mkdtemp(path.join(tmpdir(), "maobu-settings-task-transfer-"));
const outDir = path.resolve(process.env.MAOBU_AUDIT_DIST || "dist");
assert.ok(existsSync(path.join(outDir, "index.html")), "Build the desktop web bundle before running the audit.");
const server = await preview({ configFile: false, build: { outDir }, preview: { host: "127.0.0.1", port: 0 } });
const origin = `http://127.0.0.1:${server.httpServer.address().port}`;
let browser, page;
const errors = [];

try {
  const executablePath = [process.env.MAOBU_AUDIT_BROWSER,
    "C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe",
    "C:/Program Files/Google/Chrome/Application/chrome.exe"].find(file => file && existsSync(file));
  assert.ok(executablePath, "Use an installed browser.");
  browser = await puppeteer.launch({ executablePath, headless: true, pipe: true });
  page = await browser.newPage();
  page.setDefaultTimeout(10_000);
  page.on("pageerror", error => errors.push(error.message));
  await page.setRequestInterception(true);
  page.on("request", request => request.url().startsWith(`${origin}/`) || request.url().startsWith("data:")
    ? request.continue() : request.abort());

  await page.evaluateOnNewDocument(() => {
    const calls = [], dialogResults = [];
    let callbackId = 0;
    window.taskTransferAudit = { calls, dialogResults, importResult: { task_count: 2, skipped_tasks: 3, failed_tasks: 1 } };
    window.__TAURI_EVENT_PLUGIN_INTERNALS__ = { unregisterListener() {} };
    window.__TAURI_INTERNALS__ = {
      metadata: { currentWindow: { label: "main" }, currentWebview: { windowLabel: "main", label: "main" } },
      transformCallback: () => ++callbackId,
      unregisterCallback() {},
      async invoke(command, args) {
        if ((command.startsWith("tasks_") && command !== "tasks_list") || command.startsWith("plugin:dialog|")) {
          calls.push([command, args]);
        }
        switch (command) {
          case "tasks_list": case "tag_list": case "saved_view_list": return [];
          case "task_tags_list_all": return {};
          case "settings_get": return {
            download_dir: "C:/AuditFixtures/Default", language: "zh-CN", color_scheme: "system", theme: "system",
            accent_color: "blue", auto_check_app_update: false, default_retry_policy: {},
          };
          case "power_action_get": return { action: "none", phase: "idle", remaining_seconds: 0, target_count: 0 };
          case "cache_inspect": return { total_bytes: 0, file_count: 0 };
          case "app_get_info": return { version: "0.0.0", portable_mode: false };
          case "plugin:window|inner_size": case "plugin:window|outer_size": return { width: 1280, height: 720 };
          case "plugin:window|scale_factor": return 1;
          case "plugin:event|listen": return args.handler;
          case "plugin:dialog|open": case "plugin:dialog|save": return dialogResults.shift() ?? null;
          case "tasks_export": return 4;
          case "tasks_export_portable": return { task_count: 3, skipped_tasks: 2 };
          case "tasks_import_report": return window.taskTransferAudit.importResult;
          default: return false;
        }
      },
    };
  });

  const actions = ".task-migration-actions";
  const buttons = ["导出任务 JSON", "导出跨端任务清单", "导入任务 JSON"];
  const jsonFilter = [{ name: "JSON", extensions: ["json"] }];
  const click = label => page.click(`${actions} button::-p-text(${label})`);
  const queue = (...results) => page.evaluate(values => window.taskTransferAudit.dialogResults.push(...values), results);
  const calls = () => page.evaluate(() => window.taskTransferAudit.calls);
  const toast = label => page.waitForFunction(text => document.querySelector(".toast-stack")?.innerText.includes(text), {}, label);
  const count = expected => page.waitForFunction(value => window.taskTransferAudit.calls.length >= value, {}, expected);

  await page.setViewport({ width: 1280, height: 720, deviceScaleFactor: 1 });
  await page.emulateMediaFeatures([{ name: "prefers-color-scheme", value: "light" }]);
  await page.goto(origin);
  await page.waitForSelector(".nav-settings", { visible: true });
  await page.waitForSelector("#splash-screen", { hidden: true });
  await page.click(".nav-settings");
  await page.waitForSelector(".settings-nav-list .nav-item", { visible: true });
  await page.click(".settings-nav-list .nav-item::-p-text(高级)");
  await page.waitForSelector(actions, { visible: true });
  assert.deepEqual(await page.$$eval(`${actions} button`, nodes => nodes.map(node => node.textContent.trim())), buttons);
  await page.waitForFunction(() => getComputedStyle(document.querySelector(".settings-content-anim")).opacity === "1");
  await page.screenshot({ path: path.join(output, "1280-100-light.png") });

  await queue("C:/AuditFixtures/legacy.json");
  await click(buttons[0]);
  await toast("已安全导出 4 个任务");
  await queue("C:/AuditFixtures/cross-device.json");
  await click(buttons[1]);
  await toast("已导出 3 项，跳过 2 项");

  await queue(null);
  await click(buttons[2]);
  await count(5);
  await queue("C:/AuditFixtures/cross-device.json", null);
  await click(buttons[2]);
  await count(7);
  await queue("C:/AuditFixtures/cross-device.json", "C:/AuditFixtures/Downloads");
  await click(buttons[2]);
  await toast("已导入 2 项，跳过 3 项，失败 1 项。导入的任务保持暂停。");

  const openFile = ["plugin:dialog|open", { options: { multiple: false, filters: jsonFilter } }];
  const openDirectory = ["plugin:dialog|open", { options: { directory: true, multiple: false, title: "选择导入任务的下载目录" } }];
  const report = ["tasks_import_report", { path: "C:/AuditFixtures/cross-device.json", destination: "C:/AuditFixtures/Downloads" }];
  const expectedCalls = [
    ["plugin:dialog|save", { options: { defaultPath: "maobu-tasks.json", filters: jsonFilter } }],
    ["tasks_export", { path: "C:/AuditFixtures/legacy.json" }],
    ["plugin:dialog|save", { options: { defaultPath: "maobu-portable-tasks.json", filters: jsonFilter } }],
    ["tasks_export_portable", { path: "C:/AuditFixtures/cross-device.json" }],
    openFile, openFile, openDirectory, openFile, openDirectory, report,
  ];
  assert.deepEqual(await calls(), expectedCalls);

  await page.setViewport({ width: 780, height: 540, deviceScaleFactor: 1.25 });
  await page.emulateMediaFeatures([{ name: "prefers-color-scheme", value: "dark" }]);
  await page.evaluate(() => { document.documentElement.style.zoom = "1.25"; });
  await page.waitForFunction(() => document.documentElement.dataset.theme === "dark");
  assert.equal(await page.$eval(actions, element => element.scrollWidth <= element.clientWidth), true);
  await page.evaluate(() => { window.taskTransferAudit.importResult = { task_count: 2, skipped_tasks: 0, failed_tasks: 0 }; });
  await queue("C:/AuditFixtures/cross-device.json", "C:/AuditFixtures/Downloads");
  await click(buttons[2]);
  await toast("已导入 2 项，任务保持暂停");
  assert.deepEqual(await calls(), [...expectedCalls, openFile, openDirectory, report]);
  await page.screenshot({ path: path.join(output, "780-125-dark.png") });
  assert.deepEqual(errors, []);
  console.log("PASS Windows production task transfer dialogs, IPC, skipped/failed counts and responsive Settings", output);
} catch (error) {
  await page?.screenshot({ path: path.join(output, "failed.png") });
  console.error("Windows task transfer audit failure", { output, errors });
  throw error;
} finally {
  await browser?.close();
  await server.close();
}
