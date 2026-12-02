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
  return <Sheet className="historyRedownloadSheet" title={text("title")}
    subtitle={text("count", { count })} close={close} dismissible={!working}
    footer={<div className="historyRedownloadActions">
      <button type="button" disabled={working} onClick={close}>{text("cancel")}</button>
      <button type="button" className="danger" disabled={working || count === 0}
        onClick={() => onConfirm(tasks.map(task => task.id))}>{text("confirm")}</button>
    </div>}>
    {working ? <p role="status">{text("working")}</p> : count === 0 ? <p role="status">{text("empty")}</p> : <>
      {skippedCount > 0 && <p role="status">{text("skipped", { count: skippedCount })}</p>}
      <p>{text("effect")}</p>
      <ul className="historyRedownloadTasks" aria-label={text("reviewedTasks")}>
        {tasks.map(task => <li key={task.id}>{taskName(task)}</li>)}
      </ul>
    </>}
  </Sheet>;
}
