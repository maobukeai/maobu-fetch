import assert from "node:assert/strict";
import path from "node:path";

export async function checkFxEmbed(page, base, results, output) {
  const post = "2012345678901234567";
  const canonical = `https://x.com/fixture/status/${post}`;
  const url = `${canonical}?s=20`;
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
  assert.deepEqual(await page.evaluate(() => window.audit.probeUrls), [canonical]);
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

export async function checkXOfficialFallback(page, base, results) {
  const post = "https://x.com/fixture/status/2012345678901234567";
  const direct = "https://video.twimg.com/amplify_video/42/vid/1280x720/fixture.mp4?tag=14";
  await page.goto(base + "?toolsMissing=1&ffmpeg=false");
  await page.waitForSelector(".new-task-form textarea");
  await page.evaluate(async (direct) => {
    const { api } = await import("/src/api.ts");
    api.mediaDetectPlatform = async () => "twitter";
    api.probeMedia = async source => {
      window.audit.probeUrls.push(source);
      return { extractor: "TwitterSyndication", media_type: "video", title: "X 原帖视频", ffmpeg_available: false,
        subtitles: [], formats: [
          { id: "http-360", label: "640×360", height: 360, has_video: true, audio_unknown: true,
            requires_ffmpeg: false, url: "https://video.twimg.com/amplify_video/42/vid/640x360/fixture.mp4?tag=14" },
          { id: "http-720", label: "1280×720", height: 720, has_video: true, audio_unknown: true,
            requires_ffmpeg: false, url: direct },
        ] };
    };
  }, direct);
  const input = ".new-task-form textarea";
  await page.$eval(input, element => element.select());
  await page.type(input, post);
  await page.click(".advanced-toggle");
  await page.type('input[placeholder="key=value; ..."]', "fixture-only-cookie");
  await page.type('input[placeholder^="Bearer "]', "Bearer fixture-only");
  await page.click(".advanced-toggle");
  await page.click(".confirm-btn");
  const format = '[aria-label="视频格式选择"]';
  await page.waitForSelector(format);
  assert.match(await page.$eval(format, e => e.textContent), /1280×720.*音轨未确认/);
  assert.equal(await page.$(".media-tools-card"), null);
  await page.click(".confirm-btn");
  await page.waitForFunction(() => window.audit.calls.length === 1);
  const actual = await page.evaluate(() => ({ urls: window.audit.probeUrls, task: window.audit.calls[0] }));
  assert.deepEqual(actual.urls, [post]);
  assert.equal(actual.task.url, post);
  assert.equal(actual.task.media.format_id, "http-720");
  assert.equal(actual.task.media.url, direct);
  assert.deepEqual(actual.task.headers, {});
  results.push("X official fallback selects the highest original MP4 and retains its signed CDN URL in the task without account headers");
  await checkXOfficialAttachments(page, base, results, post);
}

async function checkXOfficialAttachments(page, base, results, post) {
  await page.goto(base + "?toolsMissing=1&ffmpeg=false");
  const input = ".new-task-form textarea";
  await page.waitForSelector(input);
  await page.evaluate(async () => {
    const { api } = await import("/src/api.ts");
    api.mediaDetectPlatform = async () => "twitter";
    const video = (id, group, height) => ({
      id, label: height + "p", height, has_video: true, audio_unknown: true,
      requires_ffmpeg: false, url: `https://video.twimg.com/${group}/${height}.mp4`,
    });
    api.probeMedia = async () => ({
      extractor: "TwitterSyndication", media_type: "mixed", title: "原帖", subtitles: [], formats: [
        video("fx-1-1", 1, 720), video("fx-1-2", 1, 360),
        { id: "fx-2-1", image_url: "https://pbs.twimg.com/media/photo.png?name=orig", extension: "png" },
        video("fx-3-1", 3, 720),
      ],
    });
  });
  await page.$eval(input, element => element.select());
  await page.type(input, post);
  await page.click(".confirm-btn");
  await page.waitForSelector('.fx-media-picker [aria-label="视频 3画质"]');
  assert.equal(await page.$eval(".media-tag", el => el.textContent), "X 官方");
  assert.deepEqual(await page.$$eval(".fx-media-row label", labels => labels.map(el => el.textContent)),
    ["视频 1", "图片 2", "视频 3"]);
  assert.equal(await page.$(".media-tools-card"), null);
  await page.click('[aria-label="视频 1画质"]');
  await page.evaluate(() => [...document.querySelectorAll('[role="option"]')].find(el => el.textContent.includes("360p")).click());
  await page.$$eval(".fx-media-row input", inputs => inputs[2].click());
  await page.click(".confirm-btn");
  await page.waitForFunction(() => window.audit.calls.length >= 2);
  const tasks = await page.evaluate(() => window.audit.calls);
  assert.deepEqual(tasks.map(item => item.url), ["https://video.twimg.com/1/360.mp4", "https://pbs.twimg.com/media/photo.png?name=orig"]);
  assert.deepEqual(tasks.map(item => item.file_name), ["原帖_1.mp4", "原帖_2.png"]);
  for (const item of tasks) { assert.deepEqual(item.headers, {}); assert.equal(item.media, undefined); }
  results.push("X official mixed attachments keep separate selection and quality controls even for same-size videos");
}
