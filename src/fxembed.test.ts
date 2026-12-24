import { fxFiles, fxGroups, isXSpacePage, normalizeXPostUrl, usesXAttachmentPicker, xPostId, xSyndicationVideoUrl } from "./fxembed";
import { isXMirrorUrl, normalizeMediaPageUrl } from "./media-page-url";
import type { MediaFormat, MediaProbeResult } from "./types";

function equal(actual: unknown, expected: unknown, input = "") {
  if (JSON.stringify(actual) !== JSON.stringify(expected))
    throw new Error(`${input}: expected ${JSON.stringify(expected)}, got ${JSON.stringify(actual)}`);
}
const post = "2012345678901234567";
for (const input of [
  `https://x.com/author/status/${post}?s=21`, `https://mobile.twitter.com/i/web/status/${post}`,
  `https://www.x.com/i/status/${post}/photo/2`, `https://twitter.com/author/status/${post}。`,
  `https://fxtwitter.com/author/status/${post}?s=20`, `https://vxtwitter.com/author/status/${post}`,
  `https://fixupx.com/i/web/status/${post}`, `https://fixvx.com/author/status/${post}/video/1`,
  `https://twittpr.com/author/status/${post}`, `https://d.fxtwitter.com/author/status/${post}`,
]) equal(xPostId(input), post, input);
equal(normalizeXPostUrl(`https://fxtwitter.com/author/status/${post}?s=20`), `https://x.com/author/status/${post}`);
equal(normalizeXPostUrl(`https://vxtwitter.com/author/status/${post}/photo/1`), `https://x.com/author/status/${post}`);
equal(normalizeXPostUrl(`https://fixupx.com/i/web/status/${post}`), `https://x.com/i/web/status/${post}`);
equal(normalizeXPostUrl(`https://fixvx.com/author/status/${post}`), `https://x.com/author/status/${post}`);
equal(normalizeXPostUrl(`https://twittpr.com/author/status/${post}`), `https://x.com/author/status/${post}`);
equal(isXMirrorUrl(`https://fxtwitter.com/author/status/${post}`), true);
equal(isXMirrorUrl(`https://x.com/author/status/${post}`), false);
equal(normalizeMediaPageUrl(`https://vxtwitter.com/author/status/${post}`), `https://x.com/author/status/${post}`);
equal(normalizeMediaPageUrl("https://example.com/file.mp4"), "https://example.com/file.mp4");
const original = `https://x.com/author/status/${post}`;
equal(xPostId("https://t.co/example", original), post);
for (const input of [
  "https://not-x.example/status/42", "https://x.com.example/status/42", "https://x.com/author",
  "https://fxtwitter.com.evil.example/author/status/42", "https://user@fixupx.com/author/status/42",
  "https://vxtwitter.com:8443/author/status/42",
  "https://x.com@other.example/author/status/42", "https://user@x.com/author/status/42",
  "https://x.com:8443/author/status/42", "https://x.com/i/spaces/42",
  "https://x.com/author/status/42malformed", "https://x.com/author/status/42/other",
]) equal(xPostId(input, original), undefined, input);
const space = "https://x.com/i/spaces/1WXKPoAdYjngJK";
equal(isXSpacePage(space), true);
equal(isXSpacePage("https://t.co/public", space), true);
equal(isXSpacePage("https://twitter.com/i/spaces/1WXKPoAdYjngJK/peek?s=20"), true);
equal(isXSpacePage("https://x.com.example.test/i/spaces/1WXKPoAdYjngJK"), false);
equal(isXSpacePage("https://x.com/i/spaces/42"), false);

const video = (id: string, height: number, url = `https://video.twimg.com/sample/${height}.mp4?tag=4`): MediaFormat =>
  ({ id, height, url, extension: "mp4", label: `${height}p`, has_video: true, has_audio: false, audio_unknown: true, requires_ffmpeg: false });
const photo = { ...video("fx-2-1", 0), image_url: "https://pbs.twimg.com/media/photo?format=png", has_video: false, extension: "png" };
const media: MediaProbeResult = { extractor: "FxEmbed", media_type: "mixed", title: "示例", drm: false, subtitles: [],
  formats: [photo, video("fx-1-2", 360), video("fx-1-1", 1080), video("fx-1-1", 1080),
    video("fx-3-1", 2160, "https://video.twimg.com.evil.example/test.mp4"),
    video("fx-3-2", 2160, "https://user@video.twimg.com/test.mp4"),
    video("fx-3-3", 2160, "https://video.twimg.com/master.m3u8")] };
const groups = fxGroups(media);
equal(groups.map(g => g.formats.map(f => f.id)), [["fx-1-1", "fx-1-2"], ["fx-2-1"]]);
equal(fxFiles(groups, { 1: "fx-2-2" }, "示例"), []);
equal(fxFiles(groups, { 1: "fx-1-2", 2: "fx-2-1" }, "示例.mp4"), [
  { url: "https://video.twimg.com/sample/360.mp4?tag=4", file_name: "示例_1.mp4" },
  { url: photo.image_url, file_name: "示例_2.png" },
]);
equal(fxGroups({ ...media, extractor: "Twitter" }), []);
equal(fxFiles(groups, { 1: "fx-2-1" }, "示例"), []);
const avif = fxGroups({ ...media, formats: [{ ...photo, extension: "avif" }] });
equal(fxFiles(avif, { 2: photo.id }, "原图.avif")[0].file_name, "原图.avif");
const native = video("http-720", 720);
equal(xSyndicationVideoUrl(native), native.url);
equal(xSyndicationVideoUrl(photo), undefined);
equal(xSyndicationVideoUrl({ ...native, requires_ffmpeg: true }), undefined);
equal(xSyndicationVideoUrl({ ...native, url: "https://video.twimg.com.evil.example/720.mp4" }), undefined);
equal(xSyndicationVideoUrl({ ...native, url: "https://video.twimg.com/master.m3u8" }), undefined);

const official: MediaProbeResult = { ...media, extractor: "TwitterSyndication", media_type: "video",
  formats: [native, video("http-360", 360)] };
equal(usesXAttachmentPicker(official), false);
equal(fxGroups(official), []);
equal(usesXAttachmentPicker({ ...official, media_type: "gallery", formats: [{ ...photo, id: "image-1" }] }), false);
const second = video("fx-2-1", 720, "https://video.twimg.com/other/720.mp4");
const videos = [video("fx-1-2", 360), video("fx-1-1", 720), second];
const sameSize = fxGroups({ ...official, formats: videos });
equal(sameSize.map(group => group.formats.map(item => item.id)), [["fx-1-1", "fx-1-2"], ["fx-2-1"]]);
equal(fxFiles(sameSize, { 2: second.id }, "原帖"), [{ url: second.url, file_name: "原帖_2.mp4" }]);
const mixed = fxGroups({ ...official, media_type: "mixed", formats: [...videos, { ...photo, id: "fx-3-1" }] });
equal(fxFiles(mixed, { 1: "fx-1-2", 3: "fx-3-1" }, "原帖"), [
  { url: videos[0].url, file_name: "原帖_1.mp4" },
  { url: photo.image_url, file_name: "原帖_3.png" },
]);
