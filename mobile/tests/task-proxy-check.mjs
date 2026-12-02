import assert from "node:assert/strict";

async function clearInput(page, selector) {
  await page.focus(selector);
  await page.keyboard.down("Control");
  await page.keyboard.press("A");
  await page.keyboard.up("Control");
  await page.keyboard.press("Backspace");
}

export async function checkTaskProxy({ page, click, has }) {
  const custom = ".taskProxyAuth";
  const address = '.taskDetailSheet .field input[placeholder="http://127.0.0.1:7890"]';
  const username = `${custom} .field:first-child input`;
  const password = `${custom} input[type=password]`;
  const clear = `${custom} input[type=checkbox]`;
  const callHistory = () => page.evaluate(() => window.phase4Calls.filter(row => row.name === "task_proxy_test"));
  const savedAddress = await page.$eval(address, input => input.value);
  const startingCalls = (await callHistory()).length;
  const advanceCalls = await page.evaluate(() => window.phase4Calls.filter(row => row.name === "task_update_advanced").length);

  await page.locator(password).fill("sample-proxy-draft-only");
  await click("测试代理");
  await has("请输入任务代理用户名");
  assert.equal((await callHistory()).length, startingCalls);
  await clearInput(page, password);

  await click("测试代理");
  await has("连通正常 · 延迟 38 ms");
  await has("出口 203.0.113.55");
  assert.deepEqual((await callHistory()).at(-1), {
    name: "task_proxy_test", id: "http-seg", proxy_override: savedAddress,
  });
  await page.$eval(clear, input => input.click());
  await page.waitForSelector(`${custom} .notice`, { hidden: true });
  await click("测试代理");
  await page.waitForSelector(`${custom} .notice`, { visible: true });
  assert.equal((await callHistory()).at(-1).proxy_auth, null);
  await page.$eval(clear, input => input.click());

  await page.locator(address).fill("https://draft.proxy.example.org:8443");
  await page.locator(username).fill("temp-user");
  await page.locator(password).fill("temp-pass");
  await page.evaluate(() => { window.deferTaskProxyResult = true; });
  await click("测试代理");
  await page.waitForFunction(() => Boolean(window.finishTaskProxyProbe));
  assert.deepEqual((await callHistory()).at(-1), {
    name: "task_proxy_test", id: "http-seg", proxy_override: "https://draft.proxy.example.org:8443",
    proxy_auth: { username: "temp-user", password: "temp-pass" },
  });
  await page.locator(address).fill(savedAddress);
  await page.evaluate(() => { window.finishTaskProxyProbe(); delete window.finishTaskProxyProbe; });
  await page.waitForFunction(selector => !document.querySelector(`${selector} button`).disabled, {}, custom);
  assert.equal(await page.$(`${custom} .notice`), null);
  assert.equal(await page.evaluate(() => window.phase4Calls.filter(row => row.name === "task_update_advanced").length), advanceCalls);
  await clearInput(page, username);
  await clearInput(page, password);
}
