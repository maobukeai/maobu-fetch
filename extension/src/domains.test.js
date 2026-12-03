import test from "node:test";
import assert from "node:assert/strict";
import { matchMediaDomain, MEDIA_SYNC_DOMAINS, MEDIA_DOMAIN_ALIASES } from "./domains.js";

test("matchMediaDomain: 精确域名与子域命中", () => {
  assert.equal(matchMediaDomain("bilibili.com"), "bilibili.com");
  assert.equal(matchMediaDomain("www.bilibili.com"), "bilibili.com");
  assert.equal(matchMediaDomain("m.douyin.com"), "douyin.com");
  assert.equal(matchMediaDomain("www.xiaohongshu.com"), "xiaohongshu.com");
  assert.equal(matchMediaDomain("www.kuaishou.com"), "kuaishou.com");
  assert.equal(matchMediaDomain("m.ixigua.com"), "ixigua.com");
});

test("matchMediaDomain: 别名域归一化到基域", () => {
  assert.equal(matchMediaDomain("weibo.cn"), "weibo.com");
  assert.equal(matchMediaDomain("x.com"), "twitter.com");
  assert.equal(matchMediaDomain("mobile.x.com"), "twitter.com");
  assert.equal(matchMediaDomain("www.rednote.com"), "xiaohongshu.com");
  assert.equal(matchMediaDomain("redbook.com"), "xiaohongshu.com");
  assert.equal(matchMediaDomain("m.gifshow.com"), "kuaishou.com");
  assert.equal(matchMediaDomain("www.kwai.com"), "kuaishou.com");
  for (const host of [
    "www.123pan.cn", "123684.com", "www.123685.com", "share.123865.com",
    "www.123912.com", "123952.com", "www.123592.com",
  ]) {
    assert.equal(matchMediaDomain(host), "123pan.com", `${host} 应归一到 123pan.com`);
  }
  for (const host of [
    "www.lanzoui.com", "wwi.lanzouy.com", "pan.lanzouv.com",
    "wwp.lanzoup.com", "www.ilanzou.com",
  ]) {
    assert.equal(matchMediaDomain(host), "lanzoux.com", `${host} 应归一到 lanzoux.com`);
  }
});

test("matchMediaDomain: 非媒体平台与相似域名不命中", () => {
  assert.equal(matchMediaDomain("example.com"), null);
  assert.equal(matchMediaDomain("notbilibili.com"), null);
  assert.equal(matchMediaDomain("notxiaohongshu.com"), null);
  assert.equal(matchMediaDomain("kuaishou.com.evil.com"), null);
  assert.equal(matchMediaDomain("my123685.com"), null);
  assert.equal(matchMediaDomain("badilanzou.com"), null);
  assert.equal(matchMediaDomain(""), null);
  assert.equal(matchMediaDomain(null), null);
  // 后缀相似但非子域（evilbilibili.com.x.com 之外的反例：bilibili.com.evil.com）
  assert.equal(matchMediaDomain("bilibili.com.evil.com"), null);
});

test("MEDIA_SYNC_DOMAINS: 覆盖已知平台、无重复且不含别名死代码", () => {
  assert.equal(new Set(MEDIA_SYNC_DOMAINS).size, MEDIA_SYNC_DOMAINS.length);
  for (const [alias, canonical] of MEDIA_DOMAIN_ALIASES.entries()) {
    assert.ok(MEDIA_SYNC_DOMAINS.includes(alias), `MEDIA_DOMAIN_ALIASES 中的 ${alias} 未加入 MEDIA_SYNC_DOMAINS（死代码）`);
    assert.ok(MEDIA_SYNC_DOMAINS.includes(canonical), `归一化目标基域 ${canonical} 未加入 MEDIA_SYNC_DOMAINS`);
  }
  for (const domain of [
    "douyin.com",
    "tiktok.com",
    "bilibili.com",
    "youtube.com",
    "twitter.com",
    "weibo.com",
    "xiaohongshu.com",
    "rednote.com",
    "redbook.com",
    "kuaishou.com",
    "gifshow.com",
    "kwai.com",
    "ixigua.com",
    "123pan.com",
    "123pan.cn",
    "123684.com",
    "123685.com",
    "123865.com",
    "123912.com",
    "123952.com",
    "123592.com",
    "lanzoux.com",
    "lanzoui.com",
    "lanzouy.com",
    "lanzouv.com",
    "lanzoup.com",
    "ilanzou.com",
  ]) {
    assert.ok(MEDIA_SYNC_DOMAINS.includes(domain), `缺少 ${domain}`);
  }
  assert.equal(matchMediaDomain("1683912.share.123pan.cn"), "123pan.com");
  assert.equal(matchMediaDomain("www.lanzoui.com"), "lanzoux.com");
});

// ---- 用户自定义同步域名（P3）----

test("matchMediaDomain: 自定义域名参与匹配（精确与子域，大小写归一）", () => {
  assert.equal(matchMediaDomain("example.com", ["example.com"]), "example.com");
  assert.equal(matchMediaDomain("www.example.com", ["EXAMPLE.com"]), "example.com");
  assert.equal(matchMediaDomain("example.com", []), null);
  assert.equal(matchMediaDomain("other.com", ["example.com"]), null);
});

test("matchMediaDomain: 内置平台优先于自定义且互不干扰", () => {
  assert.equal(matchMediaDomain("bilibili.com", ["example.com"]), "bilibili.com");
  assert.equal(matchMediaDomain("sub.example.com", ["example.com", "a.com"]), "example.com");
});
