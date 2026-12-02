import assert from "node:assert/strict";
import path from "node:path";

export async function checkFxEmbed(page, base, results, output) {
  const post = "2012345678901234567";
  const url = `https://x.com/fixture/status/${post}?s=20`;
  await page.goto(base);
  await page.waitForSelector(".new-task-form textarea");
  await page.evaluate(async () => {
    const { api } = await import("/src/api.ts");
    const audit = window.audit;
    audit.credentialReads = 0;
    api.mediaDetectPlatform = async () => "twitter";
    api.mediaCredentialGet = async () => { audit.credentialReads++; return { cookie: "fixture-only-cookie" }; };
    api.probeMedia = async (source, options) => {
      audit.probeUrls.push(source); audit.probeOptions.push(options);
      const video = (id, height) => ({ id, label: height + "p", height, has_video: true, has_audio: false,
        audio_unknown: true, requires_ffmpeg: false, url: `https://video.twimg.com/item/${height}.mp4` });
      return { extractor: "FxEmbed", media_type: "mixed", title: "公开帖子", subtitles: [], formats: [
        video("fx-1-2", 360), video("fx-1-1", 1080),
        { id: "fx-2-1", label: "图片", image_url: "https://pbs.twimg.com/media/photo", extension: "jpg" }] };
    };
    api.precheck = async request => { (audit.precheckRequests ??= []).push(request); throw new Error("测试预检"); };
  });
  async function paste(input) {
    await page.focus(".new-task-form textarea"); await page.keyboard.down("Control");
    await page.keyboard.press("KeyA"); await page.keyboard.up("Control"); await page.keyboard.type(input);
  }
  await paste(url);
  await page.click(".advanced-toggle");
  await page.type('input[placeholder="key=value; ..."]', "fixture-only-cookie");
  await page.type('input[placeholder^="Bearer "]', "Bearer fixture-only");
  await page.click(".advanced-toggle");
  assert.equal(await page.$(".fx-consent"), null);
  assert.deepEqual(await page.evaluate(() => window.audit.probeUrls), []);
  await page.click(".confirm-btn");
  await page.waitForSelector('.fx-media-picker [aria-label="视频 1画质"]');
  assert.deepEqual(await page.evaluate(() => window.audit.probeUrls), [url]);
  assert.equal(await page.evaluate(() => window.audit.probeOptions[0].cookie), "fixture-only-cookie");
  assert.equal(await page.evaluate(() => window.audit.calls.length), 0);
  assert.equal(await page.evaluate(() => window.audit.credentialReads), 0);
  assert.match(await page.$eval('[aria-label="视频 1画质"]', e => e.textContent), /最高.*1080p/);
  for (const [width, height] of [[1280,720], [1440,900]]) for (const zoom of [1,1.25]) for (const theme of ["light","dark"]) {
    await page.setViewport({width, height, deviceScaleFactor:zoom});
    await page.evaluate((scale, color) => {
      document.documentElement.style.zoom = String(scale);
      document.documentElement.dataset.theme = color;
      document.querySelector(".fx-media-picker").scrollIntoView({block:"center"});
    }, zoom, theme);
    const visible = await page.$eval(".fx-media-picker", e =>
      [...e.querySelectorAll('label,[role="combobox"]')].every(child => {
        const r = child.getBoundingClientRect();
        return r.width > 0 && r.right <= innerWidth && r.left >= 0;
      }));
    assert.ok(visible, `Clipped FxEmbed controls at ${width}x${height}, ${zoom}, ${theme}`);
    await page.screenshot({path:path.join(output,`fx-${width}x${height}-${zoom}-${theme}.png`)});
  }
  await page.evaluate(() => { document.documentElement.style.zoom="1"; document.documentElement.dataset.theme="light"; });
  await page.click('[aria-label="视频 1画质"]');
  await page.evaluate(() => [...document.querySelectorAll('[role="option"]')].find(el => el.textContent.includes("360p")).click());
  const toggleImage = () => page.evaluate(() => [...document.querySelectorAll(".fx-media-row label")].find(el => el.textContent.includes("图片")).querySelector("input").click());
  await toggleImage();
  await page.waitForFunction(() => window.audit.precheckRequests?.some(r => r.url === "https://video.twimg.com/item/360.mp4"));
  assert.equal(await page.evaluate(() => window.audit.precheckRequests.find(r => r.url.includes("video.twimg.com")).headers), undefined);
  await toggleImage();
  await page.click(".confirm-btn");
  await page.waitForFunction(() => window.audit.calls.length === 2);
  const tasks = await page.evaluate(() => window.audit.calls);
  assert.deepEqual(tasks.map(item => item.url), ["https://video.twimg.com/item/360.mp4", "https://pbs.twimg.com/media/photo"]);
  assert.deepEqual(tasks.map(item => item.file_name), ["公开帖子_1.mp4", "公开帖子_2.jpg"]);
  for (const item of tasks) { assert.deepEqual(item.headers, {}); assert.equal(item.media, undefined); }
  results.push("X default public resolver, no idle credential reads, mixed-media/manual quality and isolated native transfers");
}
