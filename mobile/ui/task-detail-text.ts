import { createMobileMessages } from "./locale";
import en from "./locales/task-detail.en.json";
import zhCN from "./locales/task-detail.zh-CN.json";

export const { translate: translateTaskDetail, useText: useTaskDetailText } = createMobileMessages(zhCN, en);
export type TaskDetailMessage = keyof typeof zhCN;
export type TaskDetailText = ReturnType<typeof useTaskDetailText>;

export function formatTaskDetailEta(seconds: number | undefined, text: TaskDetailText): string {
  if (seconds == null || !Number.isFinite(seconds) || seconds <= 0) return "";
  if (seconds < 60) return text("detail.etaSeconds", { seconds: Math.ceil(seconds) });
  const minutes = Math.floor(seconds / 60);
  if (minutes < 60) {
    const rest = Math.floor(seconds % 60);
    return rest > 0 ? text("detail.etaMinutesSeconds", { minutes, seconds: rest }) : text("detail.etaMinutes", { minutes });
  }
  const hours = Math.floor(seconds / 3600);
  const rest = minutes % 60;
  return rest > 0 ? text("detail.etaHoursMinutes", { hours, minutes: rest }) : text("detail.etaHours", { hours });
}
