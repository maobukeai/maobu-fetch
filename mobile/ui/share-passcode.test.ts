import { links, platform } from "./model";
import { extractPasscodeFromText, extractPasscodeFromUrl, extractSharePasscode } from "./share-passcode";
import { parsePageFileLinks } from "./page-file-links";
import {
  countSelectedMediaGroups,
  invertEpisodesMatching,
  invertMediaGroups,
  selectAllMediaGroups,
  selectCurrentEpisodeOnly,
  selectEpisodesMatching,
  selectFirstMediaGroupOnly,
  selectFirstNEpisodes,
  type MediaGroupEntry,
} from "./media-picker-actions";

function equal(actual: unknown, expected: unknown, detail: string) {
  const a = JSON.stringify(actual);
  const b = JSON.stringify(expected);
  if (a !== b) throw new Error(`${detail}: expected ${b}, received ${a}`);
}

// 1. Share passcode extraction across all 5 cloud drives + English/Chinese variants
equal(
  extractSharePasscode("通过网盘分享的文件：报告.zip\n链接: https://pan.baidu.com/s/1AbCdEfGhIjK?pwd=a1b2 提取码: a1b2"),
  "a1b2",
  "Baidu share URL ?pwd= and text",
);
equal(
  extractSharePasscode("链接：https://pan.baidu.com/s/1AbCdEfGhIjK 提取码：8x9y --来自百度网盘"),
  "8x9y",
  "Baidu share Chinese label",
);
equal(
  extractSharePasscode("我用夸克网盘给你分享了「2026课程」\n链接：https://pan.quark.cn/s/abcdef123456\n提取码【Q8k2】"),
  "Q8k2",
  "Quark bracketed passcode",
);
equal(
  extractSharePasscode("蓝奏云分享：https://wwa.lanzouy.com/iAbCd12345 （密码：6688）"),
  "6688",
  "Lanzou parenthesized password",
);
equal(
  extractSharePasscode("https://demo.ilanzou.com/b0123456?p=ab34"),
  "ab34",
  "ilanzou ?p= query param",
);
equal(
  extractSharePasscode("https://demo.lanzouo.cn/i123456 密码: xy78"),
  "xy78",
  "lanzou .cn domain password",
);
equal(
  extractSharePasscode("123云盘分享：https://www.123592.com/s/abc-def 访问码：m3n4"),
  "m3n4",
  "123pan 123592.com access code",
);
equal(
  extractSharePasscode("https://www.123685.com/s/abc-def?SharePwd=9k8j"),
  "9k8j",
  "123pan SharePwd query param",
);
equal(
  extractSharePasscode("PikPak Share: https://mypikpak.com/s/VNu12345 Passcode: p8k2"),
  "p8k2",
  "PikPak English passcode",
);
equal(
  extractSharePasscode("https://pikpak.me/s/VNu12345?pwd=7788"),
  "7788",
  "PikPak short domain ?pwd=",
);
equal(
  extractSharePasscode("https://pan.baidu.com/s/1AbCdEfGhIjK提取码：ef56"),
  "ef56",
  "Baidu URL without whitespace before Chinese label",
);
equal(
  extractPasscodeFromUrl("https://www.bilibili.com/video/BV1xx411c7mD?p=2"),
  "",
  "Non-drive ?p= parameter is ignored",
);
equal(
  extractSharePasscode("https://example.com/archive.zip password: secret"),
  "",
  "Non-drive link does not auto-extract text password",
);
equal(
  extractPasscodeFromText("公开分享链接，无需提取码"),
  "",
  "Public share text without passcode returns empty",
);

// 2. Platform detection & URL extraction upgrades in model.ts
for (const mirror of [
  "https://fxtwitter.com/demo/status/123",
  "https://d.fxtwitter.com/demo/status/123",
  "https://vxtwitter.com/demo/status/123",
  "https://g.vxtwitter.com/demo/status/123",
  "https://fixupx.com/demo/status/123",
  "https://fixvx.com/demo/status/123",
  "https://twittpr.com/demo/status/123",
]) {
  equal(platform(mirror), "X / Twitter", `X mirror platform for ${mirror}`);
}
equal(platform("https://www.123592.com/s/abc-def"), "pan123", "123592.com recognized as pan123");
equal(platform("https://demo.ilanzou.com/b0123"), "lanzou", "ilanzou.com recognized as lanzou");
equal(platform("https://wwa.lanzouo.cn/i0123"), "lanzou", "lanzou*.cn recognized as lanzou");
equal(platform("https://wwa.lanzouq.net/i0123"), "lanzou", "lanzou*.net recognized as lanzou");
equal(platform("https://video.weibo.com/show?fid=1034:123456"), "网页媒体", "video.weibo.com recognized as media");

equal(
  links("下载链接：https://example.com/file_(1080p).mp4（高清版），请查收！"),
  ["https://example.com/file_(1080p).mp4"],
  "Balanced parentheses preserved and Chinese punctuation excluded",
);
equal(
  links("See (https://en.wikipedia.org/wiki/Rust_(programming_language))."),
  ["https://en.wikipedia.org/wiki/Rust_(programming_language)"],
  "Unmatched outer parenthesis stripped while balanced inner parenthesis kept",
);
equal(
  links("批量：https://example.com/img_[01-10].jpg；结束。"),
  ["https://example.com/img_[01-10].jpg"],
  "Sequence brackets preserved without trailing Chinese punctuation",
);
const btmh = "magnet:?xt=urn:btmh:1220" + "a1b2c3d4".repeat(8) + "&dn=Demo_(v2).iso";
equal(links(`BT v2 磁力：${btmh}！`), [btmh], "BT v2 magnet link extracted intact");
equal(
  parsePageFileLinks({ links: [btmh] }).links.map(item => [item.type, item.url]),
  [["magnet", btmh]],
  "Page file link parser accepts BT v2 btmh magnet",
);

// 3. MediaPicker batch action helpers
const mediaEntries: MediaGroupEntry[] = [
  ["img-0", [{ id: 0, label: "图片 1", kind: "image", group: "img-0", height: 0 }]],
  ["img-1", [{ id: 1, label: "图片 2", kind: "image", group: "img-1", height: 0 }]],
  ["img-2", [{ id: 2, label: "图片 3", kind: "image", group: "img-2", height: 0 }]],
];
const allPicks = { "img-0": 0, "img-1": 1, "img-2": 2 };
equal(countSelectedMediaGroups(mediaEntries, allPicks), 3, "Initial all selected");
const firstOnly = selectFirstMediaGroupOnly(mediaEntries, allPicks);
equal(firstOnly, { "img-0": 0, "img-1": -1, "img-2": -1 }, "Select first media item only");
const inverted = invertMediaGroups(mediaEntries, firstOnly);
equal(inverted, { "img-0": -1, "img-1": 1, "img-2": 2 }, "Invert media items");
equal(selectAllMediaGroups(mediaEntries, inverted), allPicks, "Select all media items");

const episodes = Array.from({ length: 12 }, (_, idx) => ({
  id: `ep${idx + 1}`,
  label: `第 ${idx + 1} 集`,
  current: idx === 2,
}));
equal(selectFirstNEpisodes(episodes, 10).length, 10, "First 10 episodes selected");
equal(selectCurrentEpisodeOnly(episodes), ["ep3"], "Current episode only");
equal(invertEpisodesMatching(episodes, episodes, ["ep3"]).length, 11, "Invert all episodes");
equal(
  selectEpisodesMatching(episodes, episodes.slice(0, 3), ["ep5"]),
  ["ep1", "ep2", "ep3", "ep5"],
  "Select matching filtered episodes preserves order",
);

console.log("Mobile share-passcode, URL alignment, and MediaPicker helper tests passed.");
