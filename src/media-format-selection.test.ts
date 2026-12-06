import { collectionFormatSelector, formatTrackDescription, selectDefaultVideoFormat, selectInitialVideoFormat, selectOriginalFileFormat } from "./media-format-selection";
import type { MediaFormat, MediaProbeResult } from "./types";
import { isBilibiliMediaPage, isDouyinMediaPage, isKuaishouMediaPage, isTikTokMediaPage, isWeiboPublicMediaPage, isWeiboVideoPage, isXiaohongshuMediaPage, isXiguaMediaPage, telegramMessageLink, xiaohongshuMediaReferer } from "./media-page-url";

const assert = {
  equal(actual: unknown, expected: unknown) {
    if (actual !== expected) throw new Error(`expected ${String(expected)}, got ${String(actual)}`);
  },
  throws(action: () => unknown, pattern: RegExp) {
    try { action(); } catch (error) {
      if (pattern.test(String(error))) return;
      throw error;
    }
    throw new Error(`expected error matching ${String(pattern)}`);
  },
};

const format = (id: string, height: number, video: boolean, audio: boolean, merge = false): MediaFormat => ({
  id, label: id, height, has_video: video, has_audio: audio, requires_ffmpeg: merge,
});
const formats = [format("silent-4k", 2160, true, false), format("direct-360", 360, true, true), format("merged-1080", 1080, true, true, true)];
assert.equal(selectDefaultVideoFormat(formats, true).id, "merged-1080");
assert.equal(selectDefaultVideoFormat(formats, false).id, "direct-360");
assert.equal(selectDefaultVideoFormat([format("merged", 1080, true, true, true), format("direct", 1080, true, true)], true).id, "direct");
assert.throws(() => selectDefaultVideoFormat([format("silent", 1080, true, false)], true), /音轨/);
assert.throws(() => selectDefaultVideoFormat([format("audio", 0, false, true)], true), /音轨/);
const unknown = { ...format("unknown-4k",2160,true,false),audio_unknown:true };
assert.equal(selectDefaultVideoFormat([unknown,format("audible-360",360,true,true)],true).id,"audible-360");
assert.throws(()=>selectDefaultVideoFormat([unknown],true),/未确认/);
assert.equal(formatTrackDescription(unknown).includes("无声"),false);
assert.throws(() => selectDefaultVideoFormat([format("merge", 1080, true, true, true)], false), /FFmpeg/);
assert.equal(collectionFormatSelector("720p", true), "bestvideo*[height<=720]+bestaudio/best[height<=720][vcodec!=none][acodec!=none]");
assert.equal(collectionFormatSelector("480p", false), "best[height<=480][vcodec!=none][acodec!=none]");
assert.equal(collectionFormatSelector("360p", true), "bestvideo*[height<=360]+bestaudio/best[height<=360][vcodec!=none][acodec!=none]");
const highBitrateMerge = { ...format("merge-high-bitrate", 1080, true, true, true), bitrate_kbps: 3000 };
const lowerBitrateDirect = { ...format("direct-lower-bitrate", 1080, true, true), bitrate_kbps: 1000 };
assert.equal(selectDefaultVideoFormat([lowerBitrateDirect, highBitrateMerge], true).id, "merge-high-bitrate");
assert.equal(selectDefaultVideoFormat([lowerBitrateDirect, highBitrateMerge], false).id, "direct-lower-bitrate");
assert.equal(selectDefaultVideoFormat([{ ...lowerBitrateDirect, bitrate_kbps: 3000 }, highBitrateMerge], true).id, "direct-lower-bitrate");
const original: MediaProbeResult = {title:"actual-360p.mp4",extractor:"pikpak",formats:[{...format("original",0,false,false),original_file:true}],subtitles:[],drm:false,media_type:"video"};
assert.equal(selectOriginalFileFormat(original).id,"original");
assert.throws(() => selectDefaultVideoFormat(original.formats,true),/音轨/);
assert.throws(() => selectOriginalFileFormat({...original,extractor:"youtube"}),/网盘/);
const manual = selectInitialVideoFormat([unknown], false);
assert.equal(manual.formatId, "");
assert.equal(manual.notice, "已找到原片，来源未提供音轨信息，请选择原片后下载");
assert.equal(selectInitialVideoFormat([unknown], true).formatId, "");
assert.equal(selectInitialVideoFormat([unknown, format("audible", 360, true, true)], false).formatId, "audible");
assert.equal(selectInitialVideoFormat(formats, true).formatId, "merged-1080");
assert.throws(() => selectInitialVideoFormat([unknown, format("merge", 1080, true, true, true)], false), /FFmpeg/);
assert.throws(() => selectInitialVideoFormat([{ ...unknown, requires_ffmpeg: true }], false), /FFmpeg/);
assert.throws(() => selectInitialVideoFormat([], false), /未找到/);
assert.throws(() => selectInitialVideoFormat([format("silent", 1080, true, false)], false), /音轨/);
console.log("Passed 26 media default/collection/original-file/unknown-audio selector checks.");

const douyinPages = [
  "https://v.douyin.com/SyntheticShare/",
  "http://V.DOUYIN.COM/SyntheticShare/",
  "https://douyin.com/video/1234567890",
  "https://www.douyin.com/video/1234567890/",
  "https://www.douyin.com/note/1234567890?source=share",
  "https://m.douyin.com/video/1234567890",
  "https://www.douyin.com/?modal_id=1234567890",
  "https://www.douyin.com/user/author?modal_id=1234567890",
  "https://iesdouyin.com/share/video/1234567890/",
  "https://www.iesdouyin.com/share/note/1234567890/",
];
const ordinaryUrls = [
  "https://example.test/file.bin",
  "https://v3-web.douyinvod.com/video/tos/file.mp4",
  "https://vod.douyin.com/video/1234567890",
  "https://douyin.com.example.test/video/1234567890",
  "https://douyin.com@example.test/video/1234567890",
  "https://www.douyin.com/user/author",
  "https://www.douyin.com/?modal_id=invalid",
  "https://www.iesdouyin.com/share/user/1234567890",
  "https://example.test/file.bin?source=https://v.douyin.com/code",
  "ftp://www.douyin.com/video/1234567890",
  "not a URL",
];
for (const url of douyinPages) assert.equal(isDouyinMediaPage(url), true);
for (const url of ordinaryUrls) assert.equal(isDouyinMediaPage(url), false);
assert.equal(isKuaishouMediaPage("https://v.kuaishou.com/EYhNCZ"), true);
assert.equal(isKuaishouMediaPage("https://v.m.chenzhongtech.com/fw/photo/3xmagnan6udtivg"), true);
assert.equal(isKuaishouMediaPage("https://kph1tf76.m.chenzhongtech.com/fw/photo/3xmagnan6udtivg"), true);
assert.equal(isKuaishouMediaPage("https://kph1tf76.m.chenzhongtech.com/redirect/3xmagnan6udtivg"), false);
assert.equal(isKuaishouMediaPage("https://kph1tf76.m.chenzhongtech.com.example.test/fw/photo/3xmagnan6udtivg"), false);
assert.equal(isKuaishouMediaPage("https://www.kuaishou.com/short-video/3xmagnan6udtivg"), true);
assert.equal(isKuaishouMediaPage("https://p2.a.yximgs.com/ufile/atlas/example.jpg"), false);
assert.equal(isKuaishouMediaPage("https://v.kuaishou.com.example.test/EYhNCZ"), false);
for (const url of [
  "https://www.xiaohongshu.com/explore/abc123", "https://www.xiaohongshu.com/discovery/item/abc123?source=share",
  "https://xiaohongshu.com/user/profile/creator/abc123", "http://xhslink.com/o/example",
  "https://xhslink.cn/o/example", "https://xhslink.com/wdjJND",
  "https://www.rednote.com/en/discovery/item/abc123?xsec_token=fixture",
  "https://rednote.com/zh-HK/explore/example/",
]) assert.equal(isXiaohongshuMediaPage(url), true);
for (const url of [
  "https://www.xiaohongshu.com/login?next=/explore/abc","https://www.xiaohongshu.com/user/profile/creator",
  "https://xhscdn.com/video.mp4","https://xhslink.cn.evil.test/o/example",
  "https://creator@xhslink.com/o/example","https://xhslink.com:444/o/example","https://xhslink.cn/media/test.png",
  "https://www.rednote.com/en/login?redirect=/explore/abc123",
  "https://rednote.com.example.test/zh/discovery/item/abc123",
  "https://sns-web-i10.rednotecdn.com/abc.webp",
]) assert.equal(isXiaohongshuMediaPage(url), false);
assert.equal(xiaohongshuMediaReferer("https://sns-web-i10.rednotecdn.com/photo.webp"), "https://www.rednote.com/");
assert.equal(xiaohongshuMediaReferer("https://pic.xhscdn.com/photo.webp"), "https://www.xiaohongshu.com/");
assert.equal(isBilibiliMediaPage("https://b23.tv/AIbnit0"), true);
assert.equal(isBilibiliMediaPage("https://www.bilibili.com/zh-Hans/video/BV177Hf6HE5Z/?p=2"), true);
assert.equal(isBilibiliMediaPage("https://www.bilibili.com/bangumi/play/ep334570"), true);
assert.equal(isBilibiliMediaPage("https://live.bilibili.com/123456"), true);
assert.equal(isBilibiliMediaPage("https://b23.tv.example.test/AIbnit0"), false);
assert.equal(isBilibiliMediaPage("https://cdn.bilivideo.com/file.mp4"), false);
assert.equal(isWeiboPublicMediaPage("https://m.weibo.cn/detail/FBqgOmDxO"), true);
assert.equal(isWeiboPublicMediaPage("https://weibo.com/5926682210/FBqgOmDxO"), true);
assert.equal(isWeiboPublicMediaPage("https://weibo.com/tv/show/1034:123456"), false);
assert.equal(isWeiboPublicMediaPage("https://user@weibo.com/5926682210/FBqgOmDxO"), false);
for (const [input, kind, canonical] of [
  ["https://t.me/s/example_group/123?tracking=ignored#link", "public", "https://t.me/example_group/123"],
  ["https://telegram.me/example_group/12/123", "public", "https://t.me/example_group/12/123"],
  ["https://telegram.dog/example_group/123?thread=12", "public", "https://t.me/example_group/123?thread=12"],
  ["https://telegram.me/c/3221225472/12/123", "authorized", "https://t.me/c/3221225472/12/123"],
  ["https://t.me/example_group/1?comment=123&token=fixture", "authorized", "https://t.me/example_group/1?comment=123"],
] as const) {
  const link = telegramMessageLink(input);
  assert.equal(link?.kind, kind);
  assert.equal(link && "url" in link ? link.url : "", canonical);
}
for (const input of ["https://t.me/+synthetic", "https://t.me/joinchat/123", "https://t.me/example_group",
  "https://t.me/example_group/2147483648", "http://t.me/example_group/123", "https://t.me:404/example_group/123",
  "https://person@t.me/example_group/123", "https://t.me/example_group/1?comment=non-numeric"]) {
  assert.equal(telegramMessageLink(input)?.kind, "copy-message");
}
assert.equal(telegramMessageLink("https://t.me.example.test/example_group/123"), undefined);
assert.equal(telegramMessageLink("https://cdn4.telesco.pe/file/clip.mp4"), undefined);
assert.equal(isTikTokMediaPage("https://www.tiktok.com/@creator/photo/7345678901234567890"), true);
assert.equal(isTikTokMediaPage("https://vm.tiktok.com/ZM6abc123/"), true);
assert.equal(isXiguaMediaPage("https://www.ixigua.com/7345678901234567890"), true);
assert.equal(isXiguaMediaPage("https://v.ixigua.com/iAbCdEf/"), true);
assert.equal(isWeiboVideoPage("https://weibo.com/tv/show/1034:123456"), true);
assert.equal(isWeiboVideoPage("https://video.weibo.com/show?fid=1034:123456"), true);
assert.equal(isDouyinMediaPage("https://douyinliving.com/123456"), true);
assert.equal(isKuaishouMediaPage("https://www.kwai.com/short-video/3xmagnan6udtivg"), true);
console.log("Official media-page URLs and direct asset boundaries passed.");
