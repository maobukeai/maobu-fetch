import assert from "node:assert/strict";
import path from "node:path";

function mockPageBridge() {
  const attempts = [];
  window.pageAudit = { attempts, paired: false, pairCalls: 0, opens: 0 };
  if (location.pathname.endsWith("/selection.html")) window.close = () => { window.pageAudit.closed = true; };
  chrome.runtime.sendMessage = async (message, callback) => {
    let response = { ok: true };
    switch (message.type) {
      case "health": response.paired = window.pageAudit.paired; break;
      case "pair":
        window.pageAudit.pairCalls++;
        await new Promise((resolve) => setTimeout(resolve, 40));
        window.pageAudit.paired = true;
        break;
      case "recent-tasks":
        response.result = { tasks: [{ id: "one", status: "completed", file_name: "fixture.zip", progress: 1 }] };
        break;
      case "task-action":
        window.pageAudit.opens++;
        response.result = { success: true };
        break;
      case "send":
        attempts.push(message.url);
        if (message.url.endsWith("two.zip") && attempts.filter((url) => url === message.url).length === 1) {
          response = { ok: false, error: "测试失败，可重试" };
        }
        break;
    }
    callback?.(response);
    return response;
  };
}

async function checkPopup(page, baseUrl, browser) {
  await page.goto(baseUrl + "popup.html");
  await page.waitForSelector("#pairBox:not(.hidden)");
  await page.type("#pairCode", "123456");
  await page.keyboard.press("Enter");
  await page.waitForSelector("#pairBox.hidden");
  assert.equal(await page.evaluate(() => window.pageAudit.pairCalls), 1);
  const open = "button[data-action=open_file]";
  for (let i = 0; i < 2; i++) {
    await page.click(open);
    await page.waitForSelector(open + ":enabled");
  }
  assert.equal(await page.evaluate(() => window.pageAudit.opens), 2);
  await page.click("#editRules");
  const optionsTarget = await browser.waitForTarget((target) => target.url() === baseUrl + "options.html");
  return optionsTarget.page();
}

async function checkRules(page) {
  await page.bringToFront();
  await page.waitForSelector("#saveRules");
  await page.evaluate(async () => {
    await chrome.storage.local.set({ intercept: false, interceptMagnet: false, blockHosts: ["saved.example"] });
  });
  await page.reload();
  await page.waitForFunction(() => typeof document.querySelector("#runTest")?.onclick === "function", { polling: 50 });
  await page.type("#testUrl", "https://example.invalid/file.zip");
  await page.click("#runTest");
  await page.waitForFunction(() => document.querySelector("#testResult").textContent.includes("未开启"));
  const importRules = (data) => page.evaluate((payload) => {
    const fileInput = document.getElementById("importFile");
    const transfer = new DataTransfer();
    transfer.items.add(new File([JSON.stringify(payload)], "rules.json"));
    fileInput.files = transfer.files;
    return fileInput.onchange({ target: fileInput });
  }, data);
  await importRules({ schema_version: 1, extensions: ["ZIP"] });
  assert.equal(await page.$eval("#interceptMagnet", (node) => node.checked), false);
  assert.equal(await page.$eval("#blockHosts", (node) => node.value), "saved.example");
  await importRules({ schema_version: 1, blockHosts: 42 });
  assert.equal(await page.$eval("#blockHosts", (node) => node.value), "saved.example");
  await importRules({ schema_version: 1, interceptMagnet: true });
  assert.equal(await page.evaluate(async () => (await chrome.storage.local.get("interceptMagnet")).interceptMagnet), true);
}

async function checkBatch(page, baseUrl, checkLayout) {
  await page.bringToFront();
  const urls = ["one.zip", "two.zip", "three.pdf"].map((file) => "https://example.invalid/" + file);
  await page.goto(baseUrl + "selection.html#" + encodeURIComponent(JSON.stringify(urls)));
  await page.type("#searchFilter", "zip");
  await checkLayout(page, "selection", [[680, 560]]);
  assert.match(await page.$eval("#send", (el) => el.textContent), /2/);
  await page.click("#send");
  await page.waitForSelector(".link-item.fail");
  assert.match(await page.$eval("#send", (el) => el.textContent), /1/);
  await page.click("#send");
  await page.waitForFunction(() => document.querySelectorAll(".link-item.ok").length === 2, { polling: 50 });
  assert.deepEqual(await page.evaluate(() => window.pageAudit.attempts), [urls[0], urls[1], urls[1]]);
}

async function checkOverlay(page, baseUrl) {
  await page.bringToFront();
  await page.addScriptTag({ url: baseUrl + "content-ui.js" });
  const choices = await page.evaluate(async () => {
    const nativeTimeout = window.setTimeout;
    window.setTimeout = (handler, ms, ...args) => nativeTimeout(handler, ms === 20000 ? 50 : ms, ...args);
    try {
      const ask = () => new Promise((resolve) => window.MaobuUi.handleOverlayMessage({ mode: "ask" }, resolve));
      return await Promise.race([
        Promise.all([ask(), ask()]),
        new Promise((_, reject) => nativeTimeout(() => reject(new Error("合并询问没有返回浏览器")), 2000)),
      ]);
    } finally {
      window.setTimeout = nativeTimeout;
    }
  });
  assert.deepEqual(choices, [{ bypass: true }, { bypass: true }]);
}

export async function checkExtensionPages(browser, extensionId, auditDir, browserName) {
  const baseUrl = `chrome-extension://${extensionId}/src/`;
  const page = await browser.newPage();
  const checkLayout = async (target, name, sizes) => {
    for (const [width, height] of sizes) {
      for (const scale of [1, 1.25]) {
        await target.setViewport({ width, height, deviceScaleFactor: scale });
        for (const theme of ["light", "dark"]) {
          await target.emulateMediaFeatures([{ name: "prefers-color-scheme", value: theme }]);
          assert.ok(await target.evaluate(() => document.documentElement.scrollWidth <= innerWidth), name + " horizontal overflow");
          if (auditDir) await target.screenshot({ path: path.join(auditDir, `${browserName}-${name}-${width}-${theme}-${scale}.png`) });
        }
      }
    }
  };
  try {
    await page.evaluateOnNewDocument(mockPageBridge);
    const options = await checkPopup(page, baseUrl, browser);
    await checkLayout(page, "popup", [[360, 590]]);
    await checkRules(options);
    await checkLayout(options, "options", [[1280, 720], [1440, 900]]);
    await checkOverlay(page, baseUrl);
    await checkBatch(page, baseUrl, checkLayout);
    return { popup: true, rules: true, batch: true };
  } finally {
    await page.close();
  }
}
