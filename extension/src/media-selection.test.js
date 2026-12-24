import test from "node:test";
import assert from "node:assert/strict";
import { bridgeMediaTask, filterSubtitles, selectBridgeMediaFormat } from "./media-selection.js";

test("bridge carries only actual probe live metadata and defaults legacy results to VOD",()=>{
  const base={formats:[{id:'known',has_video:true,has_audio:true,extension:'mp4'}]};
  assert.equal(bridgeMediaTask({...base,is_live:true}).media.is_live,true);
  assert.equal(bridgeMediaTask(base).media.is_live,false);
});

test("unknown audio is never reported or selected as confirmed audible", () => {
  const unknown={id:"unknown",height:2160,has_video:true,has_audio:true,audio_unknown:true};
  assert.throws(()=>selectBridgeMediaFormat({formats:[unknown],ffmpeg_available:true}),/未确认/);
  assert.equal(selectBridgeMediaFormat({formats:[unknown,{id:"audible",height:360,has_video:true,has_audio:true}],ffmpeg_available:true}).id,"audible");
});

test("browser bridge prefers a lightweight combined format", () => {
  const formats = [
    { id: "bestvideo+bestaudio", has_video: true, has_audio: true, requires_ffmpeg: true },
    { id: "18", has_video: true, has_audio: true, requires_ffmpeg: false, extension: "mp4" },
  ];
  assert.equal(selectBridgeMediaFormat({ formats }).id, "18");
});

test("browser bridge preserves the selected component requirement", () => {
  const task = bridgeMediaTask({
    title: "示例:视频",
    ffmpeg_available: true,
    formats: [{ id: "high", label: "最高画质", extension: "mp4", has_video: true, has_audio: true, requires_ffmpeg: true }],
  });
  assert.equal(task.fileName, "示例_视频.mp4");
  assert.equal(task.media.requires_ffmpeg, true);
});

test("FFmpeg capability selects best audible resolution without choosing silent video", () => {
  const formats = [
    { id: "silent-4k", height: 2160, has_video: true, has_audio: false },
    { id: "merged-1080", height: 1080, has_video: true, has_audio: true, requires_ffmpeg: true },
    { id: "direct-360", height: 360, has_video: true, has_audio: true },
  ];
  assert.equal(selectBridgeMediaFormat({ formats, ffmpeg_available: true }).id, "merged-1080");
  assert.equal(selectBridgeMediaFormat({ formats, ffmpeg_available: false }).id, "direct-360");
  assert.equal(selectBridgeMediaFormat({ formats }).id, "direct-360");
  assert.equal(selectBridgeMediaFormat({ formats: [...formats, { id: "direct-1080", height: 1080, has_video: true, has_audio: true }], ffmpeg_available: true }).id, "direct-1080");
});

test("missing components and missing audio are actionable, never silent automatic downloads", () => {
  assert.throws(() => bridgeMediaTask({ formats: [{ id: "merge", has_video: true, has_audio: true, requires_ffmpeg: true }] }), /FFmpeg/);
  assert.throws(() => bridgeMediaTask({ formats: [{ id: "silent", has_video: true, has_audio: false }] }), /音轨/);
  const audio = { id: "audio", has_video: false, has_audio: true };
  assert.throws(() => bridgeMediaTask({ formats: [audio] }), /音轨/);
  assert.equal(selectBridgeMediaFormat({ formats: [audio], media_type: "audio" }).id, "audio");
  assert.equal(selectBridgeMediaFormat({ formats: [audio] }, "audio").id, "audio");
});

test("gallery remains explicit image selection and collection requests desktop episode choices", () => {
  const image = { id: "image-1", image_url: "https://example.test/image.webp" };
  assert.equal(selectBridgeMediaFormat({ media_type: "gallery", formats: [image] }), image);
  const task = bridgeMediaTask({ title: "小红书笔记", extractor: "Xiaohongshu", media_type: "gallery", formats: [image] });
  assert.equal(task.fileName, "小红书笔记.webp");
  assert.equal(task.media.url, "https://example.test/image.webp");
  const fallbackImg = bridgeMediaTask({ title: "快手图集", extractor: "KuaishouPublic", media_type: "gallery", formats: [{ id: "img-0", image_url: "https://cdn.example.test/pic?id=1" }] });
  assert.equal(fallbackImg.fileName, "快手图集.jpg");
  assert.throws(() => bridgeMediaTask({ media_type: "collection", formats: [] }), /分集/);
});

test("same resolution uses actual bitrate before direct preference, missing bitrate stays optional", () => {
  const direct = { id:"direct",height:1080,has_video:true,has_audio:true,bitrate_kbps:1000 };
  const merged = { ...direct,id:"merged",requires_ffmpeg:true,bitrate_kbps:3000 };
  assert.equal(selectBridgeMediaFormat({formats:[direct,merged],ffmpeg_available:true}).id,"merged");
  assert.equal(selectBridgeMediaFormat({formats:[direct,merged],ffmpeg_available:false}).id,"direct");
  assert.equal(selectBridgeMediaFormat({formats:[{...direct,bitrate_kbps:3000},merged],ffmpeg_available:true}).id,"direct");
  const unknown = { ...direct,bitrate_kbps:undefined };
  selectBridgeMediaFormat({formats:[unknown,merged],ffmpeg_available:true});
  assert.equal(unknown.bitrate_kbps,undefined);
});

test("explicit PikPak original files keep real filename and unknown tracks, never become an audible video default", () => {
  const original = {id:"original",label:"原文件（音视频属性待检测）",original_file:true,has_video:false,has_audio:false,extension:"flac"};
  const result = {title:"actual.flac",extractor:"pikpak",media_type:"audio",formats:[original]};
  assert.equal(bridgeMediaTask(result).fileName,"actual.flac");
  assert.equal(selectBridgeMediaFormat(result),original);
  assert.throws(()=>selectBridgeMediaFormat({...result,extractor:"youtube"}),/原文件/);
  assert.throws(()=>selectBridgeMediaFormat({formats:[{...original,original_file:false}]}),/音轨/);
});

test("browser bridge refuses DRM media", () => {
  assert.throws(() => bridgeMediaTask({ drm: true, formats: [] }), /DRM/);
});

// ---- 清晰度偏好（P3-17）----

const QUALITY_FORMATS = [
  { id: "2160", has_video: true, has_audio: true, requires_ffmpeg: false, height: 2160 },
  { id: "1080", has_video: true, has_audio: true, requires_ffmpeg: false, height: 1080 },
  { id: "720", has_video: true, has_audio: true, requires_ffmpeg: false, height: 720 },
  { id: "audio-only", has_video: false, has_audio: true, requires_ffmpeg: false },
];

test("quality preference: 默认 best 选最高清晰度", () => {
  assert.equal(selectBridgeMediaFormat({ formats: QUALITY_FORMATS }).id, "2160");
  assert.equal(selectBridgeMediaFormat({ formats: QUALITY_FORMATS }, "best").id, "2160");
  assert.equal(selectBridgeMediaFormat({ formats: QUALITY_FORMATS }, "未知值").id, "2160");
});

test("quality preference: 1080/720 上限选不超过上限的最高清晰度", () => {
  assert.equal(selectBridgeMediaFormat({ formats: QUALITY_FORMATS }, "1080").id, "1080");
  assert.equal(selectBridgeMediaFormat({ formats: QUALITY_FORMATS }, "720").id, "720");
});

test("quality preference: 上限低于所有清晰度时回退 best，不空手而归", () => {
  const only4k = QUALITY_FORMATS.filter((f) => f.height >= 2160);
  assert.equal(selectBridgeMediaFormat({ formats: only4k }, "720").id, "2160");
});

test("quality preference: audio 优先纯音频流", () => {
  assert.equal(selectBridgeMediaFormat({ formats: QUALITY_FORMATS }, "audio").id, "audio-only");
});

test("quality preference: audio 但无纯音频流时回退最高清晰度", () => {
  const noAudioOnly = QUALITY_FORMATS.filter((f) => f.has_video);
  assert.equal(selectBridgeMediaFormat({ formats: noAudioOnly }, "audio").id, "2160");
});

test("subtitles: 探测结果的字幕语言列表透传给任务", () => {
  const task = bridgeMediaTask({
    title: "示例",
    subtitles: ["zh-Hans", "en", "ja"],
    formats: [{ id: "18", has_video: true, has_audio: true, requires_ffmpeg: false, extension: "mp4" }],
  });
  assert.deepEqual(task.media.subtitles, ["zh-Hans", "en", "ja"]);
});

test("subtitles: 探测结果缺失字幕字段时任务携带空数组", () => {
  const task = bridgeMediaTask({
    title: "示例",
    formats: [{ id: "18", has_video: true, has_audio: true, requires_ffmpeg: false, extension: "mp4" }],
  });
  assert.deepEqual(task.media.subtitles, []);
});

// ---- 字幕语言偏好（P3）----

test("subtitles preference: all 保留全部语言", () => {
  assert.deepEqual(filterSubtitles(["zh-Hans", "en", "ja"], "all"), ["zh-Hans", "en", "ja"]);
  assert.deepEqual(filterSubtitles(["zh-Hans", "en"], undefined), ["zh-Hans", "en"]);
});

test("subtitles preference: none 清空字幕列表", () => {
  assert.deepEqual(filterSubtitles(["zh-Hans", "en"], "none"), []);
});

test("subtitles preference: zh 只保留中文字幕，无中文时保留全部", () => {
  assert.deepEqual(filterSubtitles(["zh-Hans", "zh-CN", "en", "ja"], "zh"), ["zh-Hans", "zh-CN"]);
  assert.deepEqual(filterSubtitles(["en", "ja"], "zh"), ["en", "ja"]);
});

test("subtitles preference: 偏好传入 bridgeMediaTask 生效", () => {
  const probe = {
    title: "示例",
    subtitles: ["zh-Hans", "en"],
    formats: [{ id: "18", has_video: true, has_audio: true, requires_ffmpeg: false, extension: "mp4" }],
  };
  assert.deepEqual(bridgeMediaTask(probe, "示例", "best", "zh").media.subtitles, ["zh-Hans"]);
  assert.deepEqual(bridgeMediaTask(probe, "示例", "best", "none").media.subtitles, []);
});

test("public direct extractors allow audio_unknown direct video while generic extractors still reject", () => {
  const direct = {
    id: "public-hd",
    height: 1080,
    has_video: true,
    has_audio: false,
    audio_unknown: true,
    requires_ffmpeg: false,
    extension: "mp4",
    url: "https://cdn.example.test/video.mp4",
  };
  for (const extractor of ["TikTokPublic", "KuaishouPublic", "Xiaohongshu", "XiguaPublic", "WeiboPublic"]) {
    const task = bridgeMediaTask({ title: "公开作品", extractor, formats: [direct] });
    assert.equal(task.format.id, "public-hd");
    assert.equal(task.media.url, direct.url);
  }
  assert.throws(() => selectBridgeMediaFormat({ extractor: "Generic", formats: [direct] }), /未确认/);
});

test("real public X format shapes require a standalone official MP4 and preserve known-audio preference", () => {
  const high = {id: "http-1080", height: 1080, has_video: true, audio_unknown: true,
    url: "https://video.twimg.com/ext_tw_video/42/vid/1920x1080/clip.mp4?tag=14"};
  const low = {id: "http-720", height: 720, has_video: true, audio_unknown: true,
    url: "https://video.twimg.com/ext_tw_video/42/vid/1280x720/clip.mp4?tag=14"};
  const audible = {...low, id: "confirmed", has_audio: true, audio_unknown: false};
  for (const extractor of ["FxEmbed", "TwitterSyndication"]) {
    assert.equal(bridgeMediaTask({extractor, formats: [low, high]}).media.url, high.url);
    assert.equal(bridgeMediaTask({extractor, formats: [low, high]}, "X", "720").media.url, low.url);
    assert.equal(bridgeMediaTask({extractor, formats: [high, audible]}).format, audible);
    assert.throws(() => selectBridgeMediaFormat({extractor, formats: [high]}, "audio"), /未找到可下载的音轨/);
    for (const url of [
      "http://video.twimg.com/a.mp4",
      "https://video.twimg.com.evil.test/a.mp4",
      "https://pbs.twimg.com/a.mp4",
      "https://user@video.twimg.com/a.mp4",
      "https://video.twimg.com:444/a.mp4",
      "https://video.twimg.com/master.m3u8?view=clip.mp4",
      "https://video.twimg.com/a.mp4#other",
    ]) {
      assert.throws(() => bridgeMediaTask({extractor, formats: [{...high, url}]}), /原始 MP4/);
      assert.throws(() => bridgeMediaTask({extractor, formats: [{...audible, url}]}), /原始 MP4/);
    }
  }
});

test("X 多附件必须先选附件，不能按清晰度、音轨或可播放性替用户选帖内文件", () => {
  const video = (id, item, height) => ({
    id, height, has_video: true, audio_unknown: true,
    url: `https://video.twimg.com/ext_tw_video/${item}/vid/${height}.mp4`,
  });
  const low = video("fx-1-1", 42, 360);
  const high = video("fx-2-1", 43, 1080);
  const image = { id: "fx-3-1", image_url: "https://pbs.twimg.com/media/3.jpg" };
  for (const extractor of ["FxEmbed", "TwitterSyndication"]) {
    for (const [media_type, formats] of [
      ["video", [low, high]],
      ["video", [low, video("fx-2-1", 43, 360)]],
      ["video", [low, { ...high, requires_ffmpeg: true }]],
      ["video", [low, image]],
      ["mixed", [low, high, image]],
      ["gallery", [image, { id: "image-2", image_url: "https://pbs.twimg.com/media/2.jpg" }]],
      ["video", [video("http-360", 42, 360), video("http-1080", 43, 1080)]],
    ]) {
      for (const quality of ["best", "720", "1080", "audio"]) {
        assert.throws(() => bridgeMediaTask({ extractor, media_type, formats }, "X", quality), /桌面端.*选择.*附件/);
      }
    }
    const single = { extractor, media_type: "video", formats: [low, video("fx-1-2", 42, 1080)] };
    assert.equal(bridgeMediaTask(single, "X", "best").media.format_id, "fx-1-2");
    assert.equal(bridgeMediaTask(single, "X", "720").media.format_id, "fx-1-1");
    assert.equal(bridgeMediaTask({ extractor, media_type: "gallery", formats: [image] }).media.url, image.image_url);
  }
});
