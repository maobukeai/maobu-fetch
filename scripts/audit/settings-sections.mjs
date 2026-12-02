import assert from "node:assert/strict";
import { existsSync } from "node:fs";
import { mkdtemp } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import puppeteer from "puppeteer-core";
import { createAuditServer } from "./ui-server.mjs";

const output = await mkdtemp(path.join(tmpdir(), "maobu-settings-ui-"));
const server = await createAuditServer(output);
let browser;
try {
  await server.listen();
  const executablePath = [process.env.MAOBU_AUDIT_BROWSER,
    "C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe",
    "C:/Program Files/Google/Chrome/Application/chrome.exe"].find(file => file && existsSync(file));
  browser = await puppeteer.launch({ executablePath, headless: true, pipe: true });
  const page = await browser.newPage();
  page.setDefaultNavigationTimeout(120000);
  const errors = [];
  page.on("pageerror", error => { errors.push(error.message); console.error(error.message); });
  await page.goto(`http://127.0.0.1:${server.httpServer.address().port}/__audit.html`);
  await page.waitForSelector("#splash-screen", { hidden: true });
  await page.click(".nav-settings");
  await page.click(".settings-actions button.primary");
  await page.waitForSelector(".settings-page", { hidden: true });
  await page.evaluate(async () => {
    const { api } = await import("/src/api.ts");
    api.pairing = async () => { throw new Error("测试读取失败"); };
    api.cacheInspect = async () => ({ total_bytes: 0 });
  });
  await page.evaluate(() => document.querySelector(".nav-settings").click());
  const nav = ".settings-nav-list .nav-item";
  await page.waitForSelector(nav);
  const sections = await page.$$eval(nav, list => list.map(button => button.querySelector(".settings-nav-item-label").textContent));
  assert.equal(sections.length, 17);
  for (const [width, height] of [[780, 540], [1280, 720], [1440, 900]]) {
    for (const scale of [1, 1.25]) {
      await page.setViewport({ width, height, deviceScaleFactor: scale });
      for (const theme of ["light", "dark"]) {
        await page.emulateMediaFeatures([{ name: "prefers-color-scheme", value: theme }]);
        await page.evaluate(zoom => document.documentElement.style.zoom = String(zoom), scale);
        for (const title of sections) {
          await page.$$eval(nav, (buttons, title) => buttons.find(button =>
            button.querySelector(".settings-nav-item-label").textContent === title).click(), title);
          await page.waitForFunction(title => document.querySelector(".settings-title")?.textContent.includes(title), {}, title);
          assert.ok(await page.$(".settings-actions button.primary"));
        }
        await page.screenshot({ path: path.join(output, `${width}-${scale}-${theme}.png`) });
      }
    }
  }
  const select = title => page.$$eval(nav, (buttons, title) => buttons.find(button =>
    button.querySelector(".settings-nav-item-label").textContent === title).click(), title);
  await select(sections.find(title => title.includes("浏览器")));
  await page.waitForSelector(".settings-page [role=alert] button");
  await page.evaluate(async () => {
    const { api } = await import("/src/api.ts");
    api.pairing = async () => ({ code: "000000" });
    document.querySelector(".settings-page [role=alert] button").click();
  });
  await page.waitForSelector(".pair-code-wrapper code");
  assert.equal(await page.$eval(".pair-code-wrapper code", element => element.textContent), "000000");
  await page.evaluate(() => window.audit.updateSettings({ ...window.audit.saved, concurrent_downloads: 7 }));
  await page.waitForFunction(() => !document.querySelector(".settings-floating-capsule.dirty"));
  await page.evaluate(() => document.querySelector(".settings-actions button.primary").click());
  await page.waitForSelector(".settings-page", { hidden: true });
  assert.equal(await page.evaluate(() => window.audit.saved.concurrent_downloads), 7);
  assert.deepEqual(errors, []);
  console.log("PASS", sections.length, "settings sections in 12 combinations, pairing recovery and external settings merge", output);
} finally {
  await browser?.close();
  await server.close();
}
