import assert from "node:assert/strict";

const importLabel = "导入本地字幕（SRT / VTT / ASS / SSA / TXT）";

export async function checkLocalSubtitleImport({ page, click, has, downloaded = false }) {
  const name = downloaded ? "下载视频的本机字幕.srt" : "本机视频的字幕.srt";
  const cue = downloaded ? "下载任务选中的字幕" : "本机视频选中的字幕";
  await page.evaluate(({name, cue}) => {
    window.localSubtitleSelections = [{ name, ext: "srt", content: `1\n00:00:00,000 --> 00:00:08,000\n${cue}\n` },
      null, { name: "无时间轴.txt", ext: "txt", content: "没有时间轴" }];
    window.localSubtitleCalls = [];
  }, { name, cue });
  await click("字幕");
  assert.equal(await page.$('.mpDrawer input[type="file"]'), null);
  const expectCue = expected => page.waitForFunction(text =>
    document.querySelector(".mpSubtitle .mpCueText")?.textContent === text, {}, expected);
  if (downloaded) {
    await click("演示视频.vtt");
    await expectCue("猫步下载器移动端字幕测试");
  }
  await click(importLabel);
  await expectCue(cue);
  assert.equal(await page.$$eval('.mpDrawer .mpChip[aria-pressed="true"]', (items, label) =>
    items.some(item => item.textContent === label), name), true);
  await click(importLabel);
  await page.waitForFunction(() => window.localSubtitleCalls.length === 2
    && ![...document.querySelectorAll(".mpDrawer button")].some(button => button.textContent.includes("正在选择字幕")));
  await expectCue(cue);
  await click(importLabel);
  await has("字幕文件为空或格式不支持");
  await expectCue(cue);
  assert.deepEqual(await page.evaluate(() => window.localSubtitleCalls), [{}, {}, {}]);
  if (downloaded) {
    await click("演示视频.vtt");
    await expectCue("猫步下载器移动端字幕测试");
  }
  await click("外观");
  await page.waitForFunction(text =>
    document.querySelector(".mpSubtitleSample .mpCueText")?.textContent === text,
    {}, downloaded ? "猫步下载器移动端字幕测试" : cue);
  await page.click('.mpSubTabs button[role="tab"]:first-of-type');
  await click("关闭字幕");
  await page.waitForSelector(".mpSubtitle", { hidden: true });
  await click("关闭面板");
}
