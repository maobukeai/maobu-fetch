import { AlertTriangle, LoaderCircle, RotateCcw } from "lucide-react";
import type { DownloadTask } from "./bridge";
import { useHistoryRedownloadText } from "./history-redownload-text";
import { taskName } from "./model";
import { Sheet } from "./Sheet";
import "./history-redownload.css";

export function canBatchRedownloadHistoryTask(task: DownloadTask): boolean {
  return (task.task_kind == null || task.task_kind === "http") && task.source !== "telegram-authorized"
    && (task.status === "cancelled" || task.status === "completed");
}

interface Props {
  tasks: DownloadTask[];
  skippedCount?: number;
  working: boolean;
  close: () => void;
  onConfirm: (ids: string[]) => void;
}

export function HistoryRedownloadSheet({ tasks, skippedCount = 0, working, close, onConfirm }: Props) {
  const text = useHistoryRedownloadText();
  const count = tasks.length;
  return <Sheet variant="dialog" className="historyRedownloadSheet wsConfirmDialog" title={text("title")}
    subtitle={text("count", { count })} close={close} dismissible={!working}
    footer={<div className="historyRedownloadActions">
      <button type="button" disabled={working} onClick={close}>{text("cancel")}</button>
      <button type="button" className="danger" disabled={working || count === 0}
        onClick={() => onConfirm(tasks.map(task => task.id))}>
        {working && <LoaderCircle className="spin" aria-hidden="true" />}
        {text("confirm")}
      </button>
    </div>}>
    {working ? (
      <div className="wsConfirmHero isInfo">
        <span className="wsConfirmHeroIcon" aria-hidden="true"><LoaderCircle className="spin" /></span>
        <p className="wsConfirmDesc" role="status">{text("working")}</p>
      </div>
    ) : count === 0 ? (
      <div className="wsConfirmHero isMuted">
        <span className="wsConfirmHeroIcon" aria-hidden="true"><AlertTriangle /></span>
        <p className="wsConfirmDesc" role="status">{text("empty")}</p>
      </div>
    ) : <>
      {skippedCount > 0 && <p className="wsHistorySkipped" role="status">{text("skipped", { count: skippedCount })}</p>}
      <div className="wsConfirmHero isWarn">
        <span className="wsConfirmHeroIcon" aria-hidden="true"><RotateCcw /></span>
        <p className="wsConfirmDesc">{text("effect")}</p>
      </div>
      <ul className="historyRedownloadTasks" aria-label={text("reviewedTasks")}>
        {tasks.map(task => <li key={task.id}>{taskName(task)}</li>)}
      </ul>
    </>}
  </Sheet>;
}
