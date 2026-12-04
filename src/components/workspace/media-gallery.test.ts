import type { DownloadTask } from "../../types";
import {
  buildTaskFilePath,
  classifyGalleryMediaKind,
  computeTopDomains,
  extractGalleryExtension,
  extractGalleryHost,
  filterAndSortGalleryItems,
  summarizeGalleryItems,
} from "./media-gallery-model";

declare const process: { exitCode: number; argv: string[] };

const assert = {
  equal<T>(actual: T, expected: T, message?: string) {
    if (actual !== expected) {
      throw new Error(
        `${message ?? "assert.equal"}: expected ${JSON.stringify(expected)}, got ${JSON.stringify(actual)}`
      );
    }
  },
  deepEqual<T>(actual: T, expected: T, message?: string) {
    const a = JSON.stringify(actual);
    const b = JSON.stringify(expected);
    if (a !== b) {
      throw new Error(`${message ?? "assert.deepEqual"}: expected ${b}, got ${a}`);
    }
  },
};

function makeTask(overrides: Partial<DownloadTask>): DownloadTask {
  return {
    id: "task-default",
    url: "https://cdn.example.com/media/sample.mp4",
    file_name: "sample.mp4",
    destination: "C:\\Users\\demo\\Downloads",
    total_bytes: 1_048_576,
    downloaded_bytes: 1_048_576,
    speed: 0,
    status: "completed",
    created_at: 1_700_000_000_000,
    completed_at: 1_700_000_060_000,
    category: "other",
    queue_position: 0,
    priority: 0,
    retry_count: 0,
    max_retries: 3,
    source: "manual",
    headers: {},
    per_task_speed_limit: 0,
    collision_policy: "rename",
    completion_action: "none",
    connection_count: 8,
    active_connections: 0,
    segments: [],
    ...overrides,
  };
}

type TestCase = { name: string; fn: () => void };
const tests: TestCase[] = [];
const test = (name: string, fn: () => void) => {
  tests.push({ name, fn });
};

test("classifyGalleryMediaKind 仅识别已完成任务的视频、图片与音频扩展名", () => {
  assert.equal(classifyGalleryMediaKind(makeTask({ file_name: "clip.MP4" })), "video", "mp4 video");
  assert.equal(classifyGalleryMediaKind(makeTask({ file_name: "movie.mkv" })), "video", "mkv video");
  assert.equal(classifyGalleryMediaKind(makeTask({ file_name: "stream.ts" })), "video", "ts video");
  assert.equal(classifyGalleryMediaKind(makeTask({ file_name: "demo.m4v" })), "video", "m4v video");

  assert.equal(classifyGalleryMediaKind(makeTask({ file_name: "photo.JPG" })), "image", "jpg image");
  assert.equal(classifyGalleryMediaKind(makeTask({ file_name: "banner.webp" })), "image", "webp image");
  assert.equal(classifyGalleryMediaKind(makeTask({ file_name: "render.avif" })), "image", "avif image");
  assert.equal(classifyGalleryMediaKind(makeTask({ file_name: "icon.svg" })), "image", "svg image");

  assert.equal(classifyGalleryMediaKind(makeTask({ file_name: "track.mp3" })), "audio", "mp3 audio");
  assert.equal(classifyGalleryMediaKind(makeTask({ file_name: "lossless.FLAC" })), "audio", "flac audio");
  assert.equal(classifyGalleryMediaKind(makeTask({ file_name: "voice.opus" })), "audio", "opus audio");
  assert.equal(classifyGalleryMediaKind(makeTask({ file_name: "podcast.m4a" })), "audio", "m4a audio");

  // 非媒体文件返回 null
  assert.equal(classifyGalleryMediaKind(makeTask({ file_name: "archive.zip" })), null, "zip ignored");
  assert.equal(classifyGalleryMediaKind(makeTask({ file_name: "notes.pdf" })), null, "pdf ignored");
  assert.equal(classifyGalleryMediaKind(makeTask({ file_name: ".mp4" })), null, "dotfile ignored");

  // 未完成任务返回 null
  assert.equal(
    classifyGalleryMediaKind(makeTask({ file_name: "movie.mp4", status: "downloading" })),
    null,
    "downloading ignored"
  );
  assert.equal(
    classifyGalleryMediaKind(makeTask({ file_name: "photo.png", status: "paused" })),
    null,
    "paused ignored"
  );
  assert.equal(
    classifyGalleryMediaKind(makeTask({ file_name: "song.flac", status: "failed" })),
    null,
    "failed ignored"
  );
});

test("buildTaskFilePath 安全拼接 Windows/POSIX/UNC 路径且不产生重复分隔符", () => {
  assert.equal(
    buildTaskFilePath({ destination: "C:\\Downloads", file_name: "movie.mp4" }),
    "C:\\Downloads\\movie.mp4",
    "standard windows path"
  );
  assert.equal(
    buildTaskFilePath({ destination: "C:\\Downloads\\", file_name: "movie.mp4" }),
    "C:\\Downloads\\movie.mp4",
    "trailing backslash deduplicated"
  );
  assert.equal(
    buildTaskFilePath({ destination: "C:\\Downloads\\\\", file_name: "\\\\movie.mp4" }),
    "C:\\Downloads\\movie.mp4",
    "both sides slashes deduplicated"
  );
  assert.equal(
    buildTaskFilePath({ destination: "D:\\", file_name: "cover.png" }),
    "D:\\cover.png",
    "windows drive root"
  );
  assert.equal(
    buildTaskFilePath({ destination: "/home/user/Downloads/", file_name: "/track.flac" }),
    "/home/user/Downloads/track.flac",
    "posix path deduplicated"
  );
  assert.equal(
    buildTaskFilePath({ destination: "/", file_name: "track.mp3" }),
    "/track.mp3",
    "posix root"
  );
  assert.equal(
    buildTaskFilePath({ destination: "\\\\nas\\media\\", file_name: "clip.mkv" }),
    "\\\\nas\\media\\clip.mkv",
    "unc path"
  );
  assert.equal(
    buildTaskFilePath({ destination: "", file_name: "solo.jpg" }),
    "solo.jpg",
    "empty destination fallback"
  );
});

test("filterAndSortGalleryItems 正确过滤类型、搜索文件名与域名，并按最新/名称/大小排序", () => {
  const tasks: DownloadTask[] = [
    makeTask({
      id: "v-old-large",
      file_name: "Episode 10.mp4",
      url: "https://www.bilibili.com/video/BV1xx",
      total_bytes: 500_000_000,
      completed_at: 1_700_001_000_000,
    }),
    makeTask({
      id: "i-mid",
      file_name: "Episode 2.png",
      url: "https://images.unsplash.com/photo-123",
      total_bytes: 8_000_000,
      completed_at: 1_700_002_000_000,
    }),
    makeTask({
      id: "a-new-small",
      file_name: "Ambient Mix.opus",
      url: "https://audio.bandcamp.com/track/ambient",
      total_bytes: 12_000_000,
      completed_at: 1_700_003_000_000,
    }),
    makeTask({
      id: "ignored-zip",
      file_name: "backup.zip",
      total_bytes: 999_000_000,
      completed_at: 1_700_004_000_000,
    }),
    makeTask({
      id: "ignored-active",
      file_name: "active.mp4",
      status: "downloading",
      completed_at: 1_700_005_000_000,
    }),
  ];

  // newest sort
  const newest = filterAndSortGalleryItems(tasks, { kind: "all", sort: "newest", query: "" });
  assert.deepEqual(
    newest.map((item) => item.task.id),
    ["a-new-small", "i-mid", "v-old-large"],
    "newest sort orders by completed_at desc"
  );

  // name sort (natural numeric order: Ambient Mix < Episode 2 < Episode 10)
  const byName = filterAndSortGalleryItems(tasks, { kind: "all", sort: "name", query: "" });
  assert.deepEqual(
    byName.map((item) => item.task.id),
    ["a-new-small", "i-mid", "v-old-large"],
    "name sort uses natural numeric comparison"
  );

  // size sort desc
  const bySize = filterAndSortGalleryItems(tasks, { kind: "all", sort: "size", query: "" });
  assert.deepEqual(
    bySize.map((item) => item.task.id),
    ["v-old-large", "a-new-small", "i-mid"],
    "size sort orders by sizeBytes desc"
  );

  // kind filter
  const onlyImages = filterAndSortGalleryItems(tasks, { kind: "image", sort: "newest", query: "" });
  assert.deepEqual(onlyImages.map((item) => item.task.id), ["i-mid"], "image filter");

  const onlyAudio = filterAndSortGalleryItems(tasks, { kind: "audio", sort: "newest", query: "" });
  assert.deepEqual(onlyAudio.map((item) => item.task.id), ["a-new-small"], "audio filter");

  // search by host (www stripped)
  const byHost = filterAndSortGalleryItems(tasks, { kind: "all", sort: "newest", query: "bilibili.com" });
  assert.deepEqual(byHost.map((item) => item.task.id), ["v-old-large"], "search matches host");

  // search by filename + extension tokens
  const byTokens = filterAndSortGalleryItems(tasks, { kind: "all", sort: "newest", query: "episode png" });
  assert.deepEqual(byTokens.map((item) => item.task.id), ["i-mid"], "multi-token query matches name + ext");
});

test("summarizeGalleryItems 准确汇总数量、总体积与各类型计数", () => {
  const tasks: DownloadTask[] = [
    makeTask({ id: "v1", file_name: "a.mp4", total_bytes: 1000, downloaded_bytes: 1000 }),
    makeTask({ id: "v2", file_name: "b.webm", total_bytes: 0, downloaded_bytes: 2500 }),
    makeTask({ id: "i1", file_name: "c.webp", total_bytes: 500, downloaded_bytes: 500 }),
    makeTask({ id: "a1", file_name: "d.flac", total_bytes: 4000, downloaded_bytes: 4000 }),
  ];

  const items = filterAndSortGalleryItems(tasks, { kind: "all", sort: "newest", query: "" });
  const summary = summarizeGalleryItems(items);
  assert.equal(summary.count, 4, "total count");
  assert.equal(summary.totalBytes, 8000, "total bytes uses downloaded_bytes fallback when total_bytes is 0");
  assert.deepEqual(summary.countsByKind, { video: 2, image: 1, audio: 1 }, "counts by kind");

  const emptySummary = summarizeGalleryItems([]);
  assert.deepEqual(
    emptySummary,
    { count: 0, totalBytes: 0, countsByKind: { video: 0, image: 0, audio: 0 } },
    "empty summary"
  );
});

test("extractGalleryExtension、extractGalleryHost 与 computeTopDomains 边界处理正确", () => {
  assert.equal(extractGalleryExtension("folder/video.MOV"), "MOV", "uppercase ext");
  assert.equal(extractGalleryExtension("README"), "", "no ext");
  assert.equal(extractGalleryHost("https://www.YouTube.com/watch?v=1"), "youtube.com", "strip www");
  assert.equal(extractGalleryHost("magnet:?xt=urn:btih:1234"), "", "magnet has no http host");

  const top = computeTopDomains(
    [
      makeTask({ id: "1", url: "https://cdn.alpha.dev/a.mp4" }),
      makeTask({ id: "2", url: "https://www.beta.io/b.mp4" }),
      makeTask({ id: "3", url: "https://cdn.alpha.dev/c.png" }),
      makeTask({ id: "4", url: "magnet:?xt=urn:btih:abc" }),
    ],
    2
  );
  assert.deepEqual(top, ["cdn.alpha.dev", "beta.io"], "top domains sorted by frequency");
});

function runAllTests(): void {
  let passed = 0;
  let failed = 0;
  for (const tc of tests) {
    try {
      tc.fn();
      passed += 1;
    } catch (error) {
      failed += 1;
      console.error(`FAIL ${tc.name}:`, error);
    }
  }
  if (failed > 0) {
    console.error(`Failed ${failed} / ${tests.length} media-gallery tests.`);
    process.exitCode = 1;
  } else {
    console.log(`Passed ${passed} / ${tests.length} media-gallery tests.`);
  }
}

if (
  typeof process !== "undefined" &&
  process.argv[1] &&
  decodeURI(import.meta.url).endsWith(process.argv[1].replace(/\\/g, "/"))
) {
  runAllTests();
}

export { runAllTests };
