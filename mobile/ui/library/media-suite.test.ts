import { singleTaskMediaFile, type TaskMediaFile } from "../task-media-file";
import {
  classifyMediaTask,
  collectMediaItems,
  countByMediaKind,
  filterMediaItems,
  formatShortDuration,
  sortMediaItems,
} from "./library-model";
import mediaEn from "../locales/media.en.json";
import mediaZh from "../locales/media.zh-CN.json";
import {
  clampVolumeBoost,
  computeNextIndex,
  filterPlayerQueue,
  groupNativeTracks,
  hasSwitchableNativeTracks,
  nextPlayMode,
  normalizeNativeTracks,
  normalizeSubtitleTracks,
  playModeLabel,
} from "../player/player-storage";
import {
  clampBrightness,
  classifyStageGesture,
  computeGestureLevel,
  computeGestureSeekTarget,
} from "../player/player-gestures";
import {
  anchoredImagePan,
  clampMobileScale,
  clampPanPosition,
  detectHorizontalSwipe,
  formatSourceHost,
  imageFitScale,
  normalizeRotation,
  pinchDistance,
} from "../viewer/viewer-gestures";
import { parseAnySubtitles, getActiveCueText } from "../../../src/components/player/SubtitleParser";
import {
  canSkipIntro,
  canSkipOutro,
  DEFAULT_SKIP_CONFIG,
  resolveSkipSettings,
} from "../../../src/components/player/skip/SkipIntroOutroManager";
import { formatAspectRatio } from "../../../src/components/viewer/image-viewer-model";

function equal(actual: unknown, expected: unknown, label: string) {
  if (JSON.stringify(actual) !== JSON.stringify(expected)) {
    throw new Error(`${label}: expected ${JSON.stringify(expected)}, got ${JSON.stringify(actual)}`);
  }
}

function mockTask(overrides: Partial<TaskMediaFile>): TaskMediaFile {
  return {
    id: "t1",
    url: "https://example.org/file.mp4",
    file_name: "demo.mp4",
    destination: "/storage/emulated/0/Download",
    total_bytes: 1024,
    downloaded_bytes: 1024,
    speed: 0,
    status: "completed",
    created_at: 1000,
    completed_at: 2000,
    category: "video",
    queue_position: 1,
    priority: 0,
    retry_count: 0,
    max_retries: 3,
    source: "mobile",
    headers: {},
    per_task_speed_limit: 0,
    collision_policy: "rename",
    completion_action: "none",
    connection_count: 4,
    active_connections: 0,
    segments: [],
    task_kind: "http",
    ...overrides,
  };
}

// 1. Media Library classification, sorting, filtering & counting
const tasks: DownloadTask[] = [
  mockTask({
    id: "v1",
    file_name: "番剧第一集 S01E01.mp4",
    completed_at: 3000,
    total_bytes: 5000,
    downloaded_bytes: 5000,
    media: { extractor: "Bilibili", format_label: "1080p", subtitles: [] },
  }),
  mockTask({ id: "i1", file_name: "cover.webp", completed_at: 4000, total_bytes: 800, downloaded_bytes: 800 }),
  mockTask({ id: "a1", file_name: "ost.flac", completed_at: 2500, total_bytes: 2000, downloaded_bytes: 2000 }),
  mockTask({ id: "z1", file_name: "archive.zip", completed_at: 5000 }),
  mockTask({ id: "v2", file_name: "downloading.mp4", status: "downloading", completed_at: undefined }),
];

equal(classifyMediaTask(tasks[0]), "video", "classify video");
equal(classifyMediaTask(tasks[1]), "image", "classify image");
equal(classifyMediaTask(tasks[2]), "audio", "classify audio");
equal(classifyMediaTask(tasks[3]), null, "classify zip ignored");
equal(classifyMediaTask(tasks[4]), null, "classify downloading ignored");

const collected = collectMediaItems(tasks);
equal(collected.map(i => i.task.id), ["i1", "v1", "a1"], "sorted by completed_at desc");
equal(sortMediaItems(collected, "newest").map(i => i.task.id), ["i1", "v1", "a1"], "sortMediaItems newest");
equal(sortMediaItems(collected, "size").map(i => i.task.id), ["v1", "a1", "i1"], "sortMediaItems size desc");
const naturalItems = collectMediaItems([
  mockTask({ id: "ep10", file_name: "Episode 10.mp4", completed_at: 1000, total_bytes: 900 }),
  mockTask({ id: "ep2", file_name: "episode 2.mp4", completed_at: 2000, total_bytes: 300 }),
  mockTask({ id: "ep1", file_name: "Episode 1.mp4", completed_at: 1500, total_bytes: 500 }),
]);
equal(sortMediaItems(naturalItems, "name").map(i => i.task.id), ["ep1", "ep2", "ep10"], "sortMediaItems natural name asc");
equal(naturalItems.map(i => i.task.id), ["ep2", "ep1", "ep10"], "sortMediaItems does not mutate source array");
equal(Object.keys(mediaEn).sort(), Object.keys(mediaZh).sort(), "media locale catalogs have matching keys");
if (Object.values(mediaEn).some(value => /\p{Script=Han}/u.test(value))) {
  throw new Error("media.en.json must not contain Han characters");
}
equal(collected[1].qualityLabel, "1080p", "quality label");
equal(formatShortDuration(1450), "24:10", "duration label");
equal(formatShortDuration(3661), "1:01:01", "duration with hours");
equal(countByMediaKind(collected), { all: 3, video: 1, image: 1, audio: 1 }, "counts by kind");
equal(filterMediaItems(collected, "video", "").map(i => i.task.id), ["v1"], "filter video");
equal(filterMediaItems(collected, "all", "番剧").map(i => i.task.id), ["v1"], "search title");
equal(filterMediaItems(collected, "all", "bilibili").map(i => i.task.id), ["v1"], "search extractor");
equal(filterMediaItems(collected, "all", "flac").map(i => i.task.id), ["a1"], "search ext");

const hostItems = collectMediaItems([
  mockTask({
    id: "h-video",
    file_name: "Demo_Cut.MP4",
    url: "https://CDN.BiliVideo.com/media/demo.mp4",
    final_url: "https://edge-01.akamaized.net/stream/demo.mp4",
    completed_at: 3000,
  }),
  mockTask({
    id: "h-img",
    file_name: "Snapshot.PNG",
    url: "https://images.unsplash.com/photo-123.png",
    completed_at: 2000,
  }),
  mockTask({
    id: "h-invalid",
    file_name: "local-track.mp3",
    url: "not a valid url",
    completed_at: 1000,
  }),
]);
equal(filterMediaItems(hostItems, "").map(i => i.task.id), ["h-video", "h-img", "h-invalid"], "2-arg empty query returns all");
equal(filterMediaItems(hostItems, "  demo_cut ").map(i => i.task.id), ["h-video"], "2-arg case-insensitive filename search");
equal(filterMediaItems(hostItems, "bilivideo.COM").map(i => i.task.id), ["h-video"], "2-arg case-insensitive url host search");
equal(filterMediaItems(hostItems, "AKAMAIZED.net").map(i => i.task.id), ["h-video"], "2-arg case-insensitive final_url host search");
equal(filterMediaItems(hostItems, "unsplash").map(i => i.task.id), ["h-img"], "2-arg host filter matches image item");
equal(filterMediaItems(hostItems, "audio", "local-track").map(i => i.task.id), ["h-invalid"], "3-arg handles invalid URL without throwing");
equal(filterMediaItems(hostItems, "image", "bilivideo").map(i => i.task.id), [], "3-arg respects media kind filter alongside host query");

const torrent = mockTask({
  id: "bt-library", task_kind: "bt", file_name: "合辑.mp4",
  bt_meta: { metadata_ready: true, info_hash: "a".repeat(40), selected_files: [1, 3, 4] },
  completed_bt_files: ["甲/同名.mp4", "乙/同名.mp4", "图集/封面.png"],
});
equal(singleTaskMediaFile(torrent), undefined, "multi-file actions require a selected member");
equal(singleTaskMediaFile({ ...torrent, completed_bt_files: ["乙/同名.mp4"] })?.fileRelative,
  "乙/同名.mp4", "single-file actions use the exact completed member");
const members = collectMediaItems([torrent, { ...torrent, id: "incomplete-bt", status: "downloading" }]);
equal(members.map(item => item.task.fileRelative), ["甲/同名.mp4", "乙/同名.mp4", "图集/封面.png"], "library uses only selected completed BT members");
equal(members.map(item => item.task.total_bytes), [0, 0, 0], "library does not assign torrent-wide size to each file");
equal(filterMediaItems(members, "video", "乙").map(item => item.task.fileRelative), ["乙/同名.mp4"], "library can search member folders");
equal(filterPlayerQueue(members.map(item => item.task), "甲", "default").map(item => item.fileRelative), ["甲/同名.mp4"], "playlist can search member folders");

// 2. Player storage, playlist navigation, boost & subtitle normalization
equal(clampVolumeBoost(-10), 0, "boost min");
equal(clampVolumeBoost(175), 175, "boost mid");
equal(clampVolumeBoost(260), 200, "boost max");
equal(nextPlayMode("sequence"), "loop", "mode seq->loop");
equal(nextPlayMode("loop"), "single", "mode loop->single");
equal(nextPlayMode("single"), "shuffle", "mode single->shuffle");
equal(nextPlayMode("shuffle"), "sequence", "mode shuffle->seq");
equal(playModeLabel("loop"), "列表循环", "mode label");
equal(computeNextIndex(2, 3, "sequence", 1), -1, "seq end stops");
equal(computeNextIndex(2, 3, "loop", 1), 0, "loop wraps forward");
equal(computeNextIndex(0, 3, "loop", -1), 2, "loop wraps back");
equal(computeNextIndex(1, 3, "single", 1), 1, "single repeats");
equal(computeNextIndex(1, 3, "single", 1, false), 2, "manual next still advances in single mode");
equal(computeNextIndex(1, 3, "shuffle", 1, true, () => 0), 0, "shuffle can pick before the active item");
equal(computeNextIndex(1, 3, "shuffle", 1, false, () => 0.9), 2, "shuffle excludes the active item");
equal(computeNextIndex(2, 3, "shuffle", -1), 1, "previous in shuffle follows the queue");
equal(computeNextIndex(0, 1, "shuffle", 1), -1, "shuffle does not repeat a sole file");
const queueSamples = [
  { file_name: "Episode 10.mp4", total_bytes: 9, downloaded_bytes: 9 },
  { file_name: "Bonus.mkv", total_bytes: 3, downloaded_bytes: 3 },
  { file_name: "episode 2.mp4", total_bytes: 5, downloaded_bytes: 5 },
];
equal(filterPlayerQueue(queueSamples, " EPISODE ", "name-asc").map(item => item.file_name),
  ["episode 2.mp4", "Episode 10.mp4"], "case-insensitive natural queue search and file order");
equal(filterPlayerQueue(queueSamples, "", "size-asc").map(item => item.total_bytes), [3, 5, 9], "sort queue by total file size");
equal(queueSamples.map(item => item.total_bytes), [9, 3, 5], "presentation sort leaves playback order intact");

const normalizedSubs = normalizeSubtitleTracks({
  items: [
    { name: "zh.srt", ext: "srt", url: "https://appassets.androidplatform.net/preview/abc", token: "abc" },
    { file_name: "en.ass", content: "[Events]\nDialogue: 0,0:00:01.00,0:00:03.00,Default,,0,0,0,,Hello" },
    { name: "选集.zh.vtt", token: "checked-read-only" },
    { name: "invalid-no-source" },
  ],
});
equal(normalizedSubs.length, 3, "subtitle count, including a token-only verified attachment");
equal(normalizedSubs[0].ext, "srt", "subtitle srt ext");
equal(normalizedSubs[1].ext, "ass", "subtitle ass ext");
equal(normalizedSubs[2].token, "checked-read-only", "verified attachment requires only its native read token");

// 3. Reused desktop SubtitleParser & SkipIntroOutroManager
const cues = parseAnySubtitles("1\n00:00:01,000 --> 00:00:04,500\n猫步播放器字幕", "srt");
equal(getActiveCueText(cues, 2.0), "猫步播放器字幕", "active cue");
equal(getActiveCueText(cues, 5.0), "", "inactive cue");

const resolved = resolveSkipSettings("/Download/Anime/S01E01.mp4", "S01E01.mp4", DEFAULT_SKIP_CONFIG, 3);
equal(resolved.enabled, true, "skip enabled");
equal(resolved.isEpisode, true, "episode detected");
equal(canSkipIntro(1.2, 90, 1400, false), true, "can skip intro");
equal(canSkipOutro(1330, 90, 1400, false), true, "can skip outro");

// 4. Image viewer gestures & aspect ratio
equal(pinchDistance({ x: 0, y: 0 }, { x: 30, y: 40 }), 50, "pinch distance");
equal(clampMobileScale(0.1), 0.5, "scale min");
equal(clampMobileScale(8), 6, "scale max");
equal(normalizeRotation(450), 90, "rotate normalize positive");
equal(normalizeRotation(-90), 270, "rotate normalize negative");
const stage = { w: 400, h: 600 }, image = { w: 1600, h: 1200 };
equal(imageFitScale(image, stage, 0), 0.25, "landscape image fits by width");
equal(imageFitScale(image, stage, 90), 1 / 3, "quarter turn swaps bounds");
equal(imageFitScale({ w: 60, h: 30 }, stage, 0), 1, "fit does not upscale small images");
equal(clampPanPosition({ x: 50, y: 50 }, image, stage, 0.25, 0), { x: 0, y: 0 }, "fitted image does not pan");
equal(clampPanPosition({ x: 999, y: -999 }, image, stage, 1, 0), { x: 600, y: -300 }, "original image can pan to its edges");
equal(clampPanPosition({ x: 999, y: -999 }, image, stage, 1, 90), { x: 400, y: -500 }, "pan bounds reflect rotation");
equal(anchoredImagePan({ x: 20, y: 30 }, { x: 80, y: 60 }, { x: 90, y: 70 }, 2), { x: -30, y: 10 }, "pinch stays under the moving midpoint");
equal(detectHorizontalSwipe(-80, 10, 1), 1, "swipe left -> next");
equal(detectHorizontalSwipe(80, 10, 1), -1, "swipe right -> prev");
equal(detectHorizontalSwipe(-80, 10, 2), 0, "no swipe when zoomed");
equal(formatSourceHost("https://cdn4.telesco.pe/file/a.jpg"), "cdn4.telesco.pe", "source host");
equal(formatSourceHost(""), "本地导入", "empty source host");
equal(formatAspectRatio(1920, 1080), "16:9", "aspect ratio");

// 5. Native cinema player stage gestures
equal(classifyStageGesture(5, 4, 100, 360), null, "small jitter ignored");
equal(classifyStageGesture(40, 8, 100, 360), "seek", "horizontal drag -> seek");
equal(classifyStageGesture(6, -32, 80, 360), "brightness", "left vertical drag -> brightness");
equal(classifyStageGesture(6, -32, 280, 360), "volume", "right vertical drag -> volume");
equal(Math.round(computeGestureSeekTarget(30, 180, 360, 100)), 48, "gesture seek target");
equal(computeGestureLevel(100, -100, 600, 0, 200), 151, "gesture volume up");
equal(clampBrightness(10), 25, "brightness floor clamped");
equal(clampBrightness(150), 100, "brightness ceiling clamped");

// 6. Native multi-audio & embedded subtitle tracks grouping
const tracks = normalizeNativeTracks({
  tracks: [
    { index: 1, kind: "audio", language: "zh", label: "中文原声", selected: true },
    { index: 2, kind: "audio", language: "ja", label: "日本語", selected: false },
    { index: 3, kind: "subtitle", language: "zh", label: "", selected: false },
    { index: -1, kind: "audio", language: "bad", label: "ignored", selected: false },
    { index: 4, kind: "video", language: "und", label: "ignored", selected: false },
  ],
});
equal(tracks.length, 3, "valid audio/subtitle tracks normalized");
equal(tracks[2].label, "zh", "subtitle falls back to language label");
const groupedTracks = groupNativeTracks(tracks);
equal(groupedTracks.audio.length, 2, "2 audio tracks grouped");
equal(groupedTracks.subtitle.length, 1, "1 embedded subtitle grouped");
equal(hasSwitchableNativeTracks(tracks), true, "multi-audio + subtitle switchable");
equal(hasSwitchableNativeTracks([tracks[0]]), false, "single audio track without subtitles hides switcher");

console.log("Mobile media suite (library + player + viewer) checks passed!");
