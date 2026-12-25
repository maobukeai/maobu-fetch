import {
  FOLDER_LAST_PLAYED_STORAGE_KEY,
  LEGACY_RESUME_PREFIX,
  VIDEO_PROGRESS_STORAGE_KEY,
  buildVideoProgressRecord,
  computeProgressPercent,
  extractFolderKey,
  formatProgressSummary,
  loadAllVideoProgress,
  loadFolderLastPlayed,
  loadVideoProgress,
  normalizeMediaPathKey,
  resolveResumeSeconds,
  saveFolderLastPlayed,
  saveVideoProgress,
} from "./playback-progress";

function assert(condition: unknown, message: string): asserts condition {
  if (!condition) {
    throw new Error(`断言失败: ${message}`);
  }
}

function assertEqual<T>(actual: T, expected: T, message: string): void {
  if (actual !== expected) {
    throw new Error(`断言失败: ${message} (actual=${String(actual)}, expected=${String(expected)})`);
  }
}

function createMemoryStorage() {
  const map = new Map<string, string>();
  return {
    getItem: (key: string) => map.get(key) ?? null,
    setItem: (key: string, value: string) => {
      map.set(key, value);
    },
    removeItem: (key: string) => {
      map.delete(key);
    },
    raw: map,
  };
}

function runTests() {
  // 1. Path & folder key normalization
  assertEqual(
    normalizeMediaPathKey("D:/Videos/Series/18.mp4"),
    normalizeMediaPathKey("d:\\videos\\series\\18.MP4"),
    "Windows paths should normalize case and slash direction",
  );
  assertEqual(
    extractFolderKey("D:\\Videos\\Series\\18.mp4"),
    "d:\\videos\\series",
    "Windows parent directory should normalize cleanly",
  );
  assertEqual(
    extractFolderKey("D:\\movie.mp4"),
    "d:\\",
    "Drive root should stay valid",
  );
  assertEqual(extractFolderKey("blob:http://localhost/abc"), "", "Blob URLs should have no folder key");

  // 2. Progress build & completion boundary
  assertEqual(buildVideoProgressRecord(2, 1200), null, "Sub-3s playback should not record partial progress");
  const mid = buildVideoProgressRecord(754, 1200, { now: 1000 });
  assert(mid !== null, "Mid playback record should exist");
  assertEqual(mid.percent, 63, "Mid progress percent");
  assertEqual(mid.completed, false, "Mid progress not completed");
  assertEqual(formatProgressSummary(mid), "63% · 12:34", "Mid summary formatting");
  assertEqual(resolveResumeSeconds(mid, 1200), 754, "Mid resume seconds");

  const nearEnd = buildVideoProgressRecord(1196, 1200, { now: 2000 });
  assert(nearEnd !== null, "Near-end record should exist");
  assertEqual(nearEnd.completed, true, "Near-end marked completed");
  assertEqual(nearEnd.percent, 100, "Completed percent should be 100");
  assertEqual(formatProgressSummary(nearEnd), "已看完", "Completed label");
  assertEqual(resolveResumeSeconds(nearEnd, 1200), 0, "Completed video should restart from 0");

  // 3. Persistence & legacy fallback compatibility
  const store = createMemoryStorage();
  store.setItem(`${LEGACY_RESUME_PREFIX}D:\\Series\\15.mp4`, "325.8");
  const legacyRec = loadVideoProgress("D:\\Series\\15.mp4", store);
  assert(legacyRec !== null, "Legacy resume key should be readable");
  assertEqual(legacyRec.time, 325, "Legacy resume seconds");
  assertEqual(legacyRec.completed, false, "Legacy resume not completed");
  assertEqual(formatProgressSummary(legacyRec), "看到 05:25", "Legacy summary formatting");
  assertEqual(resolveResumeSeconds(legacyRec, 1200), 325, "Legacy resume target");

  const saved = saveVideoProgress("D:\\Series\\18.mp4", 452.6, 1200, { now: 5000, storage: store });
  assert(saved !== null, "Saved progress should return record");
  assertEqual(saved.percent, 38, "Saved percent");
  assertEqual(store.getItem(`${LEGACY_RESUME_PREFIX}D:\\Series\\18.mp4`), "452", "Legacy key mirrors active progress");

  const loaded = loadVideoProgress("d:/series/18.mp4", store);
  assert(loaded !== null, "Normalized path lookup should hit saved record");
  assertEqual(loaded.time, 452, "Loaded time");
  assertEqual(loaded.duration, 1200, "Loaded duration");
  assertEqual(loaded.percent, 38, "Loaded percent");

  // Completing a video keeps completed record in structured store & removes legacy resume key
  saveVideoProgress("D:\\Series\\18.mp4", 1200, 1200, { completed: true, now: 6000, storage: store });
  assertEqual(store.getItem(`${LEGACY_RESUME_PREFIX}D:\\Series\\18.mp4`), null, "Completed removes legacy resume key");
  const doneLoaded = loadVideoProgress("D:\\Series\\18.mp4", store);
  assert(doneLoaded !== null, "Completed record stays in structured progress store");
  assertEqual(doneLoaded.completed, true, "Completed flag persists");
  assertEqual(doneLoaded.percent, 100, "Completed percent persists");
  assertEqual(resolveResumeSeconds(doneLoaded, 1200), 0, "Completed video does not auto-seek to tail");

  // 4. Folder last-played persistence across sessions
  saveFolderLastPlayed("D:\\Series\\18.mp4", "18.mp4", 452, 1200, { now: 7000, storage: store });
  const fromAnotherEp = loadFolderLastPlayed("D:\\Series\\01.mp4", store);
  assert(fromAnotherEp !== null, "Folder last-played should resolve from sibling file");
  assertEqual(fromAnotherEp.path, "D:\\Series\\18.mp4", "Folder last-played path");
  assertEqual(fromAnotherEp.name, "18.mp4", "Folder last-played name");
  assertEqual(fromAnotherEp.time, 452, "Folder last-played time");
  assertEqual(fromAnotherEp.percent, 38, "Folder last-played percent");
  assertEqual(fromAnotherEp.completed, false, "Folder last-played completed");
  assert(store.getItem(VIDEO_PROGRESS_STORAGE_KEY) !== null, "Progress map stored");
  assert(store.getItem(FOLDER_LAST_PLAYED_STORAGE_KEY) !== null, "Folder map stored");

  // 5. Corrupt JSON resilience
  assertEqual(computeProgressPercent(0, 0), 0, "Zero duration percent");
  store.setItem(VIDEO_PROGRESS_STORAGE_KEY, "{broken json");
  assertEqual(Object.keys(loadAllVideoProgress(store)).length, 0, "Corrupt JSON falls back safely");

  console.log("playback-progress.test.ts: all assertions passed");
}

runTests();
