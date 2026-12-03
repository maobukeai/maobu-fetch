import test from "node:test";
import assert from "node:assert/strict";
import {
  parseSelectionHash,
  categorizeLink,
  extractHostKey,
  summarizeHosts,
  filterSelectionItems,
  collectCopyableLinks,
  formatSelectedLinksForCopy,
} from "./selection.js";

const encode = (links) => `#${encodeURIComponent(JSON.stringify(links))}`;

test("parseSelectionHash: 解析合法载荷并保序（含 v2 磁力与 tg:// 链接）", () => {
  const links = [
    "magnet:?xt=urn:btih:0123456789abcdef0123456789abcdef01234567&dn=test",
    "magnet:?xt=urn:btmh:1220d1c46d6b3c26d43f9980cd67c3e9f6c2f0d6d1c",
    "tg://resolve?domain=TelegramTips&post=298",
    "tg://privatepost?channel=12345&post=99",
    "https://example.com/a.zip",
  ];
  assert.deepEqual(parseSelectionHash(encode(links)), links);
});

test("parseSelectionHash: 支持对象结构 [{ url, title }] 并提取 url 去重", () => {
  const items = [
    { url: "https://example.com/movie.mp4", title: "示例视频" },
    { url: "https://example.com/song.flac", title: "无损音乐" },
    { url: "https://example.com/movie.mp4", title: "重复视频" },
  ];
  assert.deepEqual(parseSelectionHash(encode(items)), [
    "https://example.com/movie.mp4",
    "https://example.com/song.flac",
  ]);
});

test("parseSelectionHash: 去重并过滤非法条目", () => {
  const hash = encode([
    "https://example.com/a.zip",
    "https://example.com/a.zip", // 重复
    "javascript:alert(1)",       // 非 http(s)/magnet
    "magnet:?no-hash",           // 无 infohash 的磁力
    "",
  ]);
  assert.deepEqual(parseSelectionHash(hash), ["https://example.com/a.zip"]);
});

test("parseSelectionHash: 空或损坏载荷返回空数组", () => {
  assert.deepEqual(parseSelectionHash(""), []);
  assert.deepEqual(parseSelectionHash("#"), []);
  assert.deepEqual(parseSelectionHash("#%E4%B8%8D%E6%98%AFJSON"), []);
  assert.deepEqual(parseSelectionHash(encode("not-an-array")), []);
});

test("categorizeLink: 准确识别各类媒体与资源", () => {
  assert.equal(categorizeLink("https://example.com/video.mp4").category, "video");
  assert.equal(categorizeLink("https://example.com/live/playlist.m3u8?token=123").category, "video");
  assert.equal(categorizeLink("https://example.com/audio.flac").category, "audio");
  assert.equal(categorizeLink("https://example.com/data.tar.gz").category, "archive");
  assert.equal(categorizeLink("https://example.com/setup.exe").category, "installer");
  assert.equal(categorizeLink("https://example.com/photo.webp").category, "image");
  assert.equal(
    categorizeLink("https://chatgpt.com/backend-api/estuary/content?id=file_123&ts=456").category,
    "image"
  );
  assert.equal(categorizeLink("https://example.com/book.epub").category, "doc");
  assert.equal(categorizeLink("magnet:?xt=urn:btih:0123456789abcdef0123456789abcdef01234567").category, "magnet");
  assert.equal(categorizeLink("magnet:?xt=urn:btmh:1220d1c46d6b3c26d43f9980cd67c3e9f6c2f0d6d1c").category, "magnet");
  assert.equal(categorizeLink("tg://resolve?domain=TelegramTips&post=298").category, "telegram");
  assert.equal(categorizeLink("https://example.com/page").category, "other");
});

test("extractHostKey / summarizeHosts: 统计跨站点域名并按条数降序排列", () => {
  assert.equal(extractHostKey("https://CDN.Example.COM:8443/a.mp4"), "cdn.example.com");
  assert.equal(extractHostKey("magnet:?xt=urn:btih:0123456789abcdef0123456789abcdef01234567"), "");
  assert.equal(extractHostKey("tg://resolve?domain=TelegramTips&post=298"), "");

  const summary = summarizeHosts([
    "https://b.example.com/1.zip",
    "https://a.example.com/2.mp4",
    "https://a.example.com/3.mp4",
    "https://c.example.com/4.exe",
    "magnet:?xt=urn:btih:0123456789abcdef0123456789abcdef01234567",
  ]);
  assert.deepEqual(summary, [
    { host: "a.example.com", count: 2 },
    { host: "b.example.com", count: 1 },
    { host: "c.example.com", count: 1 },
  ]);
});

test("filterSelectionItems: 支持分类、域名、正则与非法正则回退匹配", () => {
  const items = [
    { link: "https://cdn.alpha.com/movie-1080p.mp4", text: "movie-1080p.mp4", category: "video", host: "cdn.alpha.com" },
    { link: "https://cdn.alpha.com/pack[v1].zip", text: "pack[v1].zip", category: "archive", host: "cdn.alpha.com" },
    { link: "https://dl.beta.com/movie-720p.mp4", text: "movie-720p.mp4", category: "video", host: "dl.beta.com" },
  ];

  assert.equal(filterSelectionItems(items, { category: "video" }).length, 2);
  assert.equal(filterSelectionItems(items, { category: "video", host: "dl.beta.com" }).length, 1);
  assert.deepEqual(
    filterSelectionItems(items, { keyword: "\\.mp4$" }).map((x) => x.text),
    ["movie-1080p.mp4", "movie-720p.mp4"],
  );
  // 非法正则 `[v1` 回退为子串包含匹配，不抛异常
  assert.deepEqual(
    filterSelectionItems(items, { keyword: "[v1" }).map((x) => x.text),
    ["pack[v1].zip"],
  );
});

test("collectCopyableLinks / formatSelectedLinksForCopy: 仅复制可见、已勾选且未禁用的链接", () => {
  const items = [
    { link: "https://a.test/1.zip", visible: true, checkbox: { checked: true, disabled: false } },
    { link: "https://a.test/2.zip", visible: false, checkbox: { checked: true, disabled: false } },
    { link: "https://a.test/3.zip", visible: true, checkbox: { checked: false, disabled: false } },
    { link: "https://a.test/4.zip", visible: true, checkbox: { checked: true, disabled: true } },
    { link: "https://b.test/5.mp4", visible: true, checkbox: { checked: true, disabled: false } },
  ];

  assert.deepEqual(collectCopyableLinks(items), [
    "https://a.test/1.zip",
    "https://b.test/5.mp4",
  ]);
  assert.equal(
    formatSelectedLinksForCopy(items),
    "https://a.test/1.zip\nhttps://b.test/5.mp4",
  );
  assert.equal(formatSelectedLinksForCopy([]), "");
});
