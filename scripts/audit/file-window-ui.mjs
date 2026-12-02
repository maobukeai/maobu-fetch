import assert from "node:assert/strict";
import { existsSync } from "node:fs";
import { mkdtemp } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import puppeteer from "puppeteer-core";
import { createAuditServer } from "./ui-server.mjs";
import { fileWindowFixture } from "./file-window-fixture.mjs";

const output = await mkdtemp(path.join(tmpdir(), "maobu-file-window-ui-"));
const server = await createAuditServer(output, { "/__files.html": fileWindowFixture });
let browser;
try {
  await server.listen();
  const base = `http://127.0.0.1:${server.httpServer.address().port}/__files.html`;
  const executablePath = [process.env.MAOBU_AUDIT_BROWSER,
    "C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe",
    "C:/Program Files/Google/Chrome/Application/chrome.exe"].find(file => file && existsSync(file));
  browser = await puppeteer.launch({ executablePath, headless: true, pipe: true });
  const page = await browser.newPage();
  page.setDefaultNavigationTimeout(120000);
  const errors = [];
  page.on("pageerror", error => { errors.push(error.message); console.error(error.message); });
  for (const view of ["image", "player"]) {
    await page.goto(base + "?" + view);
    await page.waitForFunction(() => window.audit?.waiting.has("startup"));
    await page.evaluate(() => window.audit.open(window.audit.names[0]));
    await page.waitForFunction(() => window.audit.waiting.has("old-folder"));
    await page.evaluate(() => window.audit.open(window.audit.names[1]));
    await page.waitForFunction(() => window.audit.scans.length === 2);
    await page.evaluate(() => {
      const { waiting, names, item } = window.audit;
      waiting.get("startup")([names[0], null]);
      waiting.get("old-folder")([item(names[0])]);
      waiting.get("old-info")?.(item(names[0]));
      waiting.get("old-subtitle")?.("1\n00:00:00,000 --> 00:00:10,000\nold subtitle");
    });
    if (view === "image") {
      await page.keyboard.press("i");
      await page.waitForSelector('.maobu-viewer-info-val[title="new.png"]');
      await page.keyboard.press("1");
      await page.waitForFunction(() => document.querySelector(".maobu-viewer-image")?.clientWidth === 2200);
      await page.keyboard.press("f");
      await page.waitForFunction(() => document.querySelector(".maobu-viewer-image")?.clientWidth < 2200);
      await page.keyboard.press("ArrowRight");
      await page.waitForSelector('.maobu-viewer-info-val[title="next.png"]');
      assert.equal(await page.evaluate(() => window.audit.scans.length), 2);
    } else {
      await page.click('button[title="字幕设置"]');
      await page.waitForSelector('.maobu-player-subtitle-item.active[title="new.mp4.srt"]');
      await page.click('button[title="播放列表 (L)"]');
      assert.ok(await page.evaluate(() => document.body.textContent.includes("next.mp4")));

      const source = "maobu-http-preview-0123456789abcdef0123456789abcdef";
      await page.evaluate(marker => window.audit.openPreview(marker, "HTTP sample.mp4"), source);
      await page.waitForFunction(marker => window.audit.sources.some(item => item.path === marker && item.protocol === "stream"), {}, source);
      assert.equal(await page.evaluate(() => window.audit.scans.length), 2);
      assert.equal(await page.$(".maobu-player-btn-external"), null);
      await page.evaluate(() => window.audit.open(window.audit.names[1]));
      await page.waitForFunction(marker => window.audit.released.includes(marker), {}, source);
      await page.waitForSelector(".maobu-player-btn-external");
    }
    console.log("PASS", view, "ignores stale startup and directory results");
  }
  assert.deepEqual(errors, []);
} finally {
  await browser?.close();
  await server.close();
}
