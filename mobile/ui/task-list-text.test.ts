import type { DownloadTask } from "./bridge";
import { getMobileLocale, setMobileLocale } from "./locale";
import { labels, taskControl, taskName } from "./model";
import { taskControlLabel, taskPeerCount, taskSeedCount, taskStatusLabel, taskText, taskTitle } from "./task-list-text";
import en from "./locales/task-list.en.json";
import zhCN from "./locales/task-list.zh-CN.json";

function equal(actual: unknown, expected: unknown, reason: string) {
  if (actual !== expected) throw new Error(`${reason}: expected ${expected}, received ${actual}`);
}

const keys = Object.keys(zhCN).sort() as Array<keyof typeof zhCN>;
equal(Object.keys(en).sort().join(), keys.join(), "Task-list catalogs have the same keys");
for (const key of keys) {
  equal(Boolean(en[key].trim()), true, `English catalog contains ${key}`);
  equal(/\p{Script=Han}/u.test(en[key]), false, `English value contains no Han characters for ${key}`);
  const placeholders = (value: string) => (value.match(/\{\w+\}/g) || []).sort().join();
  equal(placeholders(en[key]), placeholders(zhCN[key]), `Placeholders match for ${key}`);
}

function taskWith(overrides: Partial<DownloadTask> = {}): DownloadTask {
  return { file_name: "示例视频.mp4", status: "downloading", task_kind: "http", ...overrides } as DownloadTask;
}

equal(getMobileLocale(), "zh-CN", "Android starts in Simplified Chinese");
for (const [status, label] of Object.entries(labels)) {
  const task = taskWith({ status: status as DownloadTask["status"] });
  equal(taskStatusLabel(task.status), label, `Chinese status for ${status}`);
  const control = taskControl(task);
  if (control) equal(taskControlLabel(task, control.action), control.label, `Chinese action for ${status}`);
}
const magnet = taskWith({ task_kind: "bt" });
equal(taskTitle(magnet), taskName(magnet), "Chinese magnet placeholder follows model");
equal(taskText("selection.count", { count: 2, visible: 5 }), "已选 2 / 5 项", "Chinese selection summary");

try {
  setMobileLocale("en");
  equal(taskTitle(magnet), "Awaiting metadata", "Unknown magnet filename renders an English placeholder");
  equal(taskTitle(taskWith()), "示例视频.mp4", "Real filenames retain their original characters");
  equal(taskStatusLabel("waiting-network"), "Waiting for network", "English task status");
  equal(taskStatusLabel("__proto__" as DownloadTask["status"]), "__proto__", "Unrecognized status stays as received");
  equal(taskControlLabel(taskWith({ status: "remote-changed" }), "redownload"), "Download from the beginning", "Resource change action");
  equal(taskControlLabel(taskWith({ status: "cancelled" }), "redownload"), "Download again", "Canceled task action");
  equal(taskControlLabel(taskWith({ status: "scheduled" }), "pause"), "Pause scheduled download", "Scheduled task action");
  equal(taskPeerCount(1), "1 peer", "Singular peer count");
  equal(taskSeedCount(2), "2 seeds", "Plural seed count");
  equal(taskText("selection.count", { count: 2, visible: 5 }), "2 of 5 selected", "English selection summary");
} finally {
  setMobileLocale("zh-CN");
}

console.log("Mobile task-list localization tests passed.");
