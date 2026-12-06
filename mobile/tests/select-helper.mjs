import assert from "node:assert/strict";

export async function pickSelect(page, triggerSelector, value) {
  await page.waitForSelector(triggerSelector, { visible: true });
  await page.$eval(triggerSelector, el => {
    el.scrollIntoView({ block: "center" });
    el.click();
  });
  const listId = await page.$eval(triggerSelector, el => el.getAttribute("aria-controls"));
  assert(listId, `Expected open listbox for ${triggerSelector}`);
  const optionSelector = `[id="${listId}"] [role="option"][data-value=${JSON.stringify(String(value))}]`;
  await page.waitForSelector(optionSelector, { visible: true });
  await page.$eval(optionSelector, el => el.click());
  await page.waitForSelector(`[id="${listId}"]`, { hidden: true });
}

export async function pickSelectByLabel(page, containerSelector, labelText, value) {
  const clicked = await page.evaluate((containerSel, text) => {
    const root = containerSel ? document.querySelector(containerSel) : document;
    const label = Array.from(root?.querySelectorAll("label") ?? [])
      .find(node => node.firstChild?.textContent === text);
    const trigger = label?.querySelector('[role="combobox"]');
    if (!trigger) return false;
    trigger.scrollIntoView({ block: "center" });
    trigger.click();
    return true;
  }, containerSelector, labelText);
  assert(clicked, `Expected combobox for label "${labelText}"`);
  await page.waitForFunction((containerSel, text) => {
    const root = containerSel ? document.querySelector(containerSel) : document;
    const label = Array.from(root?.querySelectorAll("label") ?? [])
      .find(node => node.firstChild?.textContent === text);
    return Boolean(label?.querySelector('[role="combobox"]')?.getAttribute("aria-controls"));
  }, {}, containerSelector, labelText);
  const listId = await page.evaluate((containerSel, text) => {
    const root = containerSel ? document.querySelector(containerSel) : document;
    const label = Array.from(root?.querySelectorAll("label") ?? [])
      .find(node => node.firstChild?.textContent === text);
    return label?.querySelector('[role="combobox"]')?.getAttribute("aria-controls") ?? null;
  }, containerSelector, labelText);
  assert(listId, `Expected open listbox for label "${labelText}"`);
  const optionSelector = `[id="${listId}"] [role="option"][data-value=${JSON.stringify(String(value))}]`;
  await page.waitForSelector(optionSelector, { visible: true });
  await page.$eval(optionSelector, el => el.click());
  await page.waitForSelector(`[id="${listId}"]`, { hidden: true });
}

export async function getSelectValue(page, triggerSelector) {
  return page.$eval(triggerSelector, el => el.dataset.value ?? "");
}

export async function readSelectOptions(page, triggerSelector) {
  await page.waitForSelector(triggerSelector, { visible: true });
  await page.$eval(triggerSelector, el => {
    el.scrollIntoView({ block: "center" });
    el.click();
  });
  const listId = await page.$eval(triggerSelector, el => el.getAttribute("aria-controls"));
  assert(listId, `Expected open listbox for ${triggerSelector}`);
  const values = await page.$$eval(`[id="${listId}"] [role="option"]`, nodes => nodes.map(node => node.dataset.value ?? ""));
  await page.$eval(triggerSelector, el => el.click());
  await page.waitForSelector(`[id="${listId}"]`, { hidden: true });
  return values;
}
