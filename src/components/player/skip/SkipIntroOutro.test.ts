/**
 * 跳过片头片尾与剧集识别纯逻辑单元测试 (SkipIntroOutro.test.ts)
 */

declare const process: { exitCode: number; argv: string[] };

import {
  canSkipIntro,
  canSkipOutro,
  clampSkipSeconds,
  getSeriesKey,
  isEpisodeLike,
  matchChaptersFromList,
  parseSkipDurationInput,
  resolveSkipSettings,
} from "./SkipIntroOutroManager";
import type { SkipIntroOutroConfig } from "./SkipTypes";

function assertEqual<T>(actual: T, expected: T, message: string): void {
  if (actual !== expected) {
    throw new Error(`${message}: expected ${JSON.stringify(expected)}, got ${JSON.stringify(actual)}`);
  }
}

function assertTrue(value: boolean, message: string): void {
  if (!value) {
    throw new Error(`${message}: expected true, got false`);
  }
}

function assertFalse(value: boolean, message: string): void {
  if (value) {
    throw new Error(`${message}: expected false, got true`);
  }
}

type TestCase = { name: string; fn: () => void };
const tests: TestCase[] = [];
const test = (name: string, fn: () => void) => {
  tests.push({ name, fn });
};

const mockConfig: SkipIntroOutroConfig = {
  enabled: true,
  autoDetect: true,
  defaultIntroSeconds: 90,
  defaultOutroSeconds: 85,
  autoPlayNextOnOutro: true,
  seriesSettings: {
    "folder:Frieren": {
      introSeconds: 95,
      outroSeconds: 90,
      updatedAt: 1700000000,
    },
  },
};

test("getSeriesKey: 正确从父目录或文件名提取剧集归属", () => {
  // 1. 父目录提取
  assertEqual(
    getSeriesKey("D:/Anime/Frieren/S01E01.mp4"),
    "folder:Frieren",
    "anime folder extraction"
  );
  assertEqual(
    getSeriesKey("C:\\Downloads\\电视剧\\庆余年第二季\\EP05.mkv"),
    "folder:庆余年第二季",
    "windows path series extraction"
  );

  // 2. 无特殊父目录时从文件名清洗
  const key1 = getSeriesKey("C:/Downloads/[Moe] Frieren - 02 [1080P].mp4");
  assertTrue(key1.includes("Frieren"), "filename series extraction");

  // 3. 根目录兜底
  assertEqual(getSeriesKey(""), "default_series", "fallback to default");
});

test("isEpisodeLike: 仅凭明确剧集编号识别，不因普通多视频目录误判", () => {
  // 普通多视频目录但无剧集命名，不应误判为连续剧
  assertFalse(isEpisodeLike("sample.mp4", 5), "plain video in multi-video folder");
  assertFalse(isEpisodeLike("2026_demo_1080p_x264.mp4", 5), "year/resolution must not false-trigger");

  // 常见剧集命名模式
  assertTrue(isEpisodeLike("Frieren.S01E03.1080p.mkv", 1), "S01E03 format");
  assertTrue(isEpisodeLike("凡人修仙传_EP102_4K.mp4", 1), "EP102 format");
  assertTrue(isEpisodeLike("庆余年 第二季 第08集.mp4", 1), "chinese episode format");
  assertTrue(isEpisodeLike("[ANi] 鬼灭之刃 [01] [1080P].mp4", 1), "bracket format");

  // 普通单一视频/电影
  assertFalse(isEpisodeLike("Inception.2010.BluRay.mp4", 1), "single movie");
  assertFalse(isEpisodeLike("MyHomeVideo.mp4", 1), "single home video");
});

test("matchChaptersFromList: 识别真实容器章节（含冷开场非零起点 OP 与 ED）", () => {
  const dur = 1440;
  const matched = matchChaptersFromList(
    [
      { title: "Prologue", start_seconds: 0, end_seconds: 92 },
      { title: "OP - 勇者", start_seconds: 92, end_seconds: 182 },
      { title: "Part A", start_seconds: 182, end_seconds: 1320 },
      { title: "ED", start_seconds: 1320, end_seconds: 1410 },
      { title: "Next Preview", start_seconds: 1410, end_seconds: 1440 },
    ],
    dur
  );
  assertTrue(matched !== null, "should match OP and ED chapters");
  assertEqual(matched!.introStartSeconds, 92, "cold-open OP start");
  assertEqual(matched!.introEndSeconds, 182, "cold-open OP end");
  assertEqual(matched!.introSeconds, 90, "cold-open OP length");
  assertEqual(matched!.outroStartSeconds, 1320, "ED start");
  assertEqual(matched!.outroSeconds, 120, "remaining from ED start");

  // 仅包含正片章节（无 OP/ED）应返回 null
  const noOpEd = matchChaptersFromList(
    [
      { title: "Chapter 1", start_seconds: 0, end_seconds: 600 },
      { title: "Chapter 2", start_seconds: 600, end_seconds: 1200 },
    ],
    1200
  );
  assertEqual(noOpEd, null, "generic chapter names should not trigger skip");
});

test("canSkipIntro: 支持 0s 片头与冷开场非零起点区间", () => {
  const dur = 1440; // 24分钟典型剧集

  // 1. 开头 0~2秒 且满足时长，应当跳过
  assertTrue(canSkipIntro(0, 90, dur, false), "start at 0s");
  assertTrue(canSkipIntro(1.5, 90, dur, false), "start at 1.5s");

  // 2. 超过3秒后（用户已在看正片），不应突兀跳过
  assertFalse(canSkipIntro(5, 90, dur, false), "at 5s");
  assertFalse(canSkipIntro(100, 90, dur, false), "at 100s");

  // 3. 冷开场 OP (92s..182s)：0s 不跳，播到 92s~94.9s 触发跳过
  assertFalse(canSkipIntro(0, 90, dur, false, 92), "cold open at 0s must not skip");
  assertTrue(canSkipIntro(92.5, 90, dur, false, 92), "cold open at OP start triggers skip");
  assertFalse(canSkipIntro(96, 90, dur, false, 92), "cold open past trigger window");

  // 4. 已跳过标记为 true，不再重复跳过
  assertFalse(canSkipIntro(0, 90, dur, true), "already skipped");

  // 5. 短视频保护机制不予跳过
  assertFalse(canSkipIntro(0, 90, 120, false), "short video");

  // 6. 片头秒数为0时不跳过
  assertFalse(canSkipIntro(0, 0, dur, false), "zero intro");
});

test("canSkipOutro: 边界与跳过片尾条件判定", () => {
  const dur = 1440; // 24分钟
  const outro = 85;

  // 1. 恰好进入片尾区间（剩余时间 <= 85s 且 > 1s）
  assertTrue(canSkipOutro(dur - 84, outro, dur, false), "within outro region");
  assertTrue(canSkipOutro(dur - 10, outro, dur, false), "near end");

  // 2. 还在正片中（剩余时间 > 85s），不跳过
  assertFalse(canSkipOutro(dur - 120, outro, dur, false), "in main content");

  // 3. 已经快播完了（剩余 <= 1s），自然结束即可
  assertFalse(canSkipOutro(dur - 0.5, outro, dur, false), "final second");

  // 4. 已跳过标记为 true，不再重复跳过
  assertFalse(canSkipOutro(dur - 50, outro, dur, true), "already skipped outro");

  // 5. 短视频保护
  assertFalse(canSkipOutro(50, 40, 100, false), "short video outro");
});

test("resolveSkipSettings: 优先级与决策正确", () => {
  // 1. 全局禁用
  const disabledRes = resolveSkipSettings(
    "D:/Anime/Frieren/01.mp4",
    "01.mp4",
    { ...mockConfig, enabled: false }
  );
  assertEqual(disabledRes.enabled, false, "disabled enabled flag");
  assertEqual(disabledRes.source, "disabled", "disabled source");

  // 2. 视频内置章节优先级最高（仅识别到片头时绝不硬塞假 90s 片尾）
  const chapterRes = resolveSkipSettings(
    "D:/Anime/Frieren/01.mp4",
    "01.mp4",
    mockConfig,
    1,
    { introStartSeconds: 92, introEndSeconds: 180, introSeconds: 88, introTitle: "OP - 勇者" }
  );
  assertEqual(chapterRes.source, "chapter", "chapter source");
  assertEqual(chapterRes.introStartSeconds, 92, "chapter intro start");
  assertEqual(chapterRes.introEndSeconds, 180, "chapter intro end");
  assertEqual(chapterRes.introSeconds, 88, "chapter intro");
  assertEqual(chapterRes.outroSeconds, 0, "unmatched outro must stay 0, not fake default");

  // 3. 剧集专属记忆命中
  const seriesRes = resolveSkipSettings(
    "D:/Anime/Frieren/02.mp4",
    "02.mp4",
    mockConfig,
    1
  );
  assertEqual(seriesRes.source, "series", "series source");
  assertEqual(seriesRes.introSeconds, 95, "series intro");
  assertEqual(seriesRes.outroSeconds, 90, "series outro");

  // 4. 自动识别模式下无记忆无章节：不盲跳 90s
  const noneRes = resolveSkipSettings(
    "D:/Other/Movie/01.mp4",
    "01.mp4",
    mockConfig,
    1
  );
  assertEqual(noneRes.source, "none", "no blind jump in auto mode");
  assertEqual(noneRes.introSeconds, 0, "no blind intro");
  assertEqual(noneRes.outroSeconds, 0, "no blind outro");

  // 5. 手动固定模式下使用用户全局固定时长
  const manualRes = resolveSkipSettings(
    "D:/Other/Movie/01.mp4",
    "01.mp4",
    { ...mockConfig, autoDetect: false },
    1
  );
  assertEqual(manualRes.source, "manual", "manual fallback");
  assertEqual(manualRes.introSeconds, 90, "manual intro");
  assertEqual(manualRes.outroSeconds, 85, "manual outro");
});

test("parseSkipDurationInput: 支持秒数与分秒格式手动输入及边界截断", () => {
  assertEqual(parseSkipDurationInput("0"), 0, "zero seconds");
  assertEqual(parseSkipDurationInput("90"), 90, "plain seconds");
  assertEqual(parseSkipDurationInput(" 105s "), 105, "seconds with s suffix");
  assertEqual(parseSkipDurationInput("75秒"), 75, "seconds with chinese suffix");
  assertEqual(parseSkipDurationInput("1:30"), 90, "m:ss format");
  assertEqual(parseSkipDurationInput("02:05"), 125, "mm:ss format");
  assertEqual(parseSkipDurationInput("1：45"), 105, "fullwidth colon format");
  assertEqual(parseSkipDurationInput("999"), 600, "clamp above max");
  assertEqual(parseSkipDurationInput("12:00"), 600, "clamp mm:ss above max");
  assertEqual(parseSkipDurationInput(""), null, "empty input");
  assertEqual(parseSkipDurationInput("1:65"), null, "invalid seconds >= 60");
  assertEqual(parseSkipDurationInput("abc"), null, "non-numeric input");
  assertEqual(clampSkipSeconds(-10), 0, "clamp negative");
});

let failed = 0;
for (const t of tests) {
  try {
    t.fn();
    console.log(`✓ ${t.name}`);
  } catch (e) {
    failed++;
    console.error(`✗ ${t.name}: ${(e as Error).message}`);
  }
}

if (failed > 0) {
  console.error(`\n${failed} skip intro outro tests failed`);
  process.exitCode = 1;
} else {
  console.log(`\nPassed ${tests.length} / ${tests.length} skip intro outro tests.\n`);
}
