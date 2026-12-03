import { useEffect, useState } from "react";
import { Clock } from "lucide-react";
import type { WaitReason } from "../../src/types";
import { call, type DownloadTask } from "./bridge";
import { useMobileLocale, type MobileLocale } from "./locale";
import { useTaskDetailText, type TaskDetailText } from "./task-detail-text";

const WAITING_STATUSES = new Set<DownloadTask["status"]>([
  "queued", "scheduled", "paused", "paused-by-low-disk", "paused-by-metered", "interrupted", "remote-changed",
]);

function reasonText(reason: WaitReason | null, detailText: TaskDetailText, locale: MobileLocale): string {
  switch (reason?.kind) {
    case "queued-behind": return reason.ahead_count > 0 ? detailText("wait.queued", { count: reason.ahead_count }) : "";
    case "waiting-concurrency-limit": return reason.active_count > 0
      ? detailText("wait.limit", { count: reason.active_count })
      : detailText("wait.available");
    case "waiting-scheduled-time": {
      const time = Number(reason.scheduled_at);
      const date = new Date(time);
      return time > 0 && Number.isFinite(date.getTime()) ? detailText("wait.starts", { time: date.toLocaleString(locale) }) : detailText("wait.scheduled");
    }
    case "waiting-user-confirmation": return detailText("wait.confirmation");
    case "paused": return detailText("wait.paused");
    case "paused-by-low-disk": return detailText("wait.disk");
    case "paused-by-metered": return detailText("wait.metered");
    case "interrupted": return detailText("wait.interrupted");
    case "remote-changed": return detailText("wait.changed");
    default: return "";
  }
}

export function TaskWaitReason({ task, queueKey }: { task: DownloadTask; queueKey: string }) {
  const detailText = useTaskDetailText();
  const locale = useMobileLocale();
  const { id, status, scheduled_at } = task;
  const waiting = WAITING_STATUSES.has(status);
  const [result, setResult] = useState<{ id: string; status: DownloadTask["status"]; reason: WaitReason }>();

  useEffect(() => {
    if (!waiting) return;
    let closed = false;
    let request = 0;
    function refresh() {
      if (document.hidden) return;
      const current = ++request;
      call<WaitReason>("task_wait_reason", { id })
        .then(reason => { if (!closed && current === request) setResult({ id, status, reason }); })
        .catch(() => { if (!closed && current === request) setResult(undefined); });
    }
    refresh();
    document.addEventListener("visibilitychange", refresh);
    return () => {
      closed = true;
      document.removeEventListener("visibilitychange", refresh);
    };
  }, [id, status, scheduled_at, waiting, queueKey]);

  const text = waiting && result?.id === id && result.status === status ? reasonText(result.reason, detailText, locale) : "";
  return text && <p className="taskWaitBanner" role="status" aria-label={detailText("wait.aria")}><Clock size={14} aria-hidden="true" /><span>{text}</span></p>;
}
