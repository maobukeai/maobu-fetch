import test from "node:test";
import assert from "node:assert/strict";
import {
  isMagnetUrl,
  isDownloadableMagnet,
  isTelegramUrl,
  isXMirrorPostUrl,
  normalizeMediaPageUrl,
  extractLinksFromText,
} from "./links.js";

test("isMagnetUrl：大小写与空白容忍，非磁力返回 false", () => {
  assert.equal(isMagnetUrl("magnet:?xt=urn:btih:abc"), true);
  assert.equal(isMagnetUrl("  MAGNET:?xt=urn:btih:abc "), true);
  assert.equal(isMagnetUrl("https://example.com/file.zip"), false);
  assert.equal(isMagnetUrl(""), false);
  assert.equal(isMagnetUrl(null), false);
});

test("isDownloadableMagnet：同时支持 BT v1 (urn:btih) 与 v2/混合 (urn:btmh)", () => {
  assert.equal(isDownloadableMagnet("magnet:?xt=urn:btih:0123456789abcdef"), true);
  assert.equal(isDownloadableMagnet("magnet:?xt=urn:btih:ABCDEF0123456789"), true);
  assert.equal(isDownloadableMagnet("magnet:?xt=urn:btmh:1220d1c46d6b3c26d43f9980cd67c3e9f6c2f0d6d1c"), true);
  assert.equal(isDownloadableMagnet("magnet:?dn=hybrid&xt=urn:btmh:1220abcdef&xt=urn:btih:0123456789"), true);
  assert.equal(isDownloadableMagnet("magnet:?dn=numbered&xt.1=urn:btmh:1220abcdef"), true);
  // 只有前缀、无有效 infohash 或伪造在 dn 中 → 不可下载
  assert.equal(isDownloadableMagnet("magnet:?dn=only-name"), false);
  assert.equal(isDownloadableMagnet("magnet:?xt=urn:btih:"), false);
  assert.equal(isDownloadableMagnet("magnet:?xt=urn:btmh:"), false);
  assert.equal(isDownloadableMagnet("magnet:?dn=xt=urn:btih:fake"), false);
  assert.equal(isDownloadableMagnet("magnet:"), false);
  assert.equal(isDownloadableMagnet("https://example.com/a.torrent"), false);
});

test("isTelegramUrl：识别合法 tg://resolve 与 tg://privatepost 链接", () => {
  assert.equal(isTelegramUrl("tg://resolve?domain=TelegramTips&post=298"), true);
  assert.equal(isTelegramUrl("TG://resolve?domain=TelegramTips"), true);
  assert.equal(isTelegramUrl("tg://privatepost?channel=123456789&post=42&thread=7"), true);
  assert.equal(isTelegramUrl("tg://resolve?"), false);
  assert.equal(isTelegramUrl("tg://resolve?domain=ab"), false);
  assert.equal(isTelegramUrl("tg://privatepost?channel=123456789"), false);
  assert.equal(isTelegramUrl("tg://privatepost?channel=abc&post=42"), false);
  assert.equal(isTelegramUrl("tg://login?token=secret"), false);
});

test("extractLinksFromText：磁力与 http(s) 各自去重保序", () => {
  const text = [
    "分享两个链接：",
    "magnet:?xt=urn:btih:aaa&dn=1",
    "magnet:?xt=urn:btmh:1220bbb&dn=v2",
    "https://example.com/a.zip",
    "magnet:?xt=urn:btih:aaa&dn=1", // 重复
    "magnet:?dn=no-hash",            // 无 infohash，丢弃
    "https://example.com/b.iso",
  ].join(" ");
  const { magnets, urls } = extractLinksFromText(text, 10);
  assert.deepEqual(magnets, [
    "magnet:?xt=urn:btih:aaa&dn=1",
    "magnet:?xt=urn:btmh:1220bbb&dn=v2",
  ]);
  assert.deepEqual(urls, ["https://example.com/a.zip", "https://example.com/b.iso"]);
});

test("extractLinksFromText：剥离句尾标点并受 max 限制", () => {
  const text = "看这个 https://example.com/x.exe，还有 magnet:?xt=urn:btih:bbb。";
  const { magnets, urls } = extractLinksFromText(text, 10);
  assert.deepEqual(magnets, ["magnet:?xt=urn:btih:bbb"]);
  assert.deepEqual(urls, ["https://example.com/x.exe"]);
  const many = Array.from({ length: 8 }, (_, i) => `https://example.com/${i}.zip`).join(" ");
  assert.equal(extractLinksFromText(many, 3).urls.length, 3);
});

test("extractLinksFromText：保留平衡括号直链并剥离外层不配对括号与标点", () => {
  const text = [
    "视频 https://example.com/file_(1080p).mp4，",
    "压缩包 [下载](https://example.com/pkg[v2].zip)后面",
    "百科 (https://example.com/wiki/Foo_(bar)).",
    "方括号包裹 [https://example.com/app[1.0].exe]！",
    "尾部多余开括号 https://example.com/tail.zip(",
  ].join(" ");
  const { urls } = extractLinksFromText(text, 10);
  assert.deepEqual(urls, [
    "https://example.com/file_(1080p).mp4",
    "https://example.com/pkg[v2].zip",
    "https://example.com/wiki/Foo_(bar)",
    "https://example.com/app[1.0].exe",
    "https://example.com/tail.zip",
  ]);
});

test("extractLinksFromText：识别 tg://resolve 与 tg://privatepost 链接", () => {
  const text = "频道消息 tg://resolve?domain=TelegramTips&post=298，私有群 tg://privatepost?channel=12345&post=99。忽略 tg://login?token=1";
  const { magnets, urls } = extractLinksFromText(text, 10);
  assert.deepEqual(magnets, []);
  assert.deepEqual(urls, [
    "tg://resolve?domain=TelegramTips&post=298",
    "tg://privatepost?channel=12345&post=99",
  ]);
});

test("extractLinksFromText：引号/尖括号内的链接不越界", () => {
  const text = '<a href="https://example.com/in-tag.zip">x</a> magnet:?xt=urn:btih:ccc<finish>';
  const { magnets, urls } = extractLinksFromText(text, 10);
  assert.deepEqual(magnets, ["magnet:?xt=urn:btih:ccc"]);
  assert.deepEqual(urls, ["https://example.com/in-tag.zip"]);
});

test("normalizeMediaPageUrl：归一化 X 第三方预览镜像帖子链接并忽略非目标地址", () => {
  assert.equal(isXMirrorPostUrl("https://fxtwitter.com/user/status/1234567890"), true);
  assert.equal(normalizeMediaPageUrl("https://fxtwitter.com/user/status/1234567890"), "https://x.com/user/status/1234567890");
  assert.equal(normalizeMediaPageUrl("https://d.vxtwitter.com/user/statuses/1234567890?s=20"), "https://x.com/user/status/1234567890?s=20");
  assert.equal(normalizeMediaPageUrl("https://www.fixupx.com/i/status/1234567890"), "https://x.com/i/status/1234567890");
  assert.equal(normalizeMediaPageUrl("https://fixvx.com/user/status/1234567890"), "https://x.com/user/status/1234567890");
  assert.equal(normalizeMediaPageUrl("https://twittpr.com/user/status/1234567890"), "https://x.com/user/status/1234567890");
  // API 域与非帖子首页不误改
  assert.equal(isXMirrorPostUrl("https://api.fxtwitter.com/status/1234567890"), false);
  assert.equal(normalizeMediaPageUrl("https://api.fxtwitter.com/status/1234567890"), "https://api.fxtwitter.com/status/1234567890");
  assert.equal(normalizeMediaPageUrl("https://fxtwitter.com/"), "https://fxtwitter.com/");
  assert.equal(normalizeMediaPageUrl("https://www.xiaohongshu.com/explore/6411cf99000000001300b6d9"), "https://www.xiaohongshu.com/explore/6411cf99000000001300b6d9");
});
