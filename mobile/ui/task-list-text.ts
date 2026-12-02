import type { DownloadTask } from "./bridge";
import { createMobileMessages, type MobileText } from "./locale";
import type { TaskControlAction } from "./model";
import en from "./locales/task-list.en.json";
import zhCN from "./locales/task-list.zh-CN.json";

type TaskText = MobileText<keyof typeof zhCN>;
export const { text: taskText, useText: useTaskText } = createMobileMessages(zhCN, en);

export function taskStatusLabel(status: DownloadTask["status"], t: TaskText = taskText): string {
  const key = `status.${status}` as keyof typeof zhCN;
  return Object.prototype.hasOwnProperty.call(zhCN, key) ? t(key) : status;
}

export function taskTitle(task: DownloadTask, t: TaskText = taskText): string {
  return task.task_kind === "bt" && !task.bt_meta?.metadata_ready ? t("task.metadataPending") : task.file_name;
}

export function taskControlLabel(task: DownloadTask, action: TaskControlAction, t: TaskText = taskText): string {
  if (action === "redownload" && task.status === "remote-changed") return t("task.startOver");
  if (action === "pause" && task.status === "scheduled") return t("task.pauseSchedule");
  return t(`task.${action}`);
}

export function taskPeerCount(count: number, t: TaskText = taskText): string {
  return t(count === 1 ? "task.onePeer" : "task.peers", { count });
}

export function taskSeedCount(count: number, t: TaskText = taskText): string {
  return t(count === 1 ? "task.oneSeed" : "task.seeds", { count });
}
