import { useState } from "react";
import { LoaderCircle } from "lucide-react";
import { message, type DownloadTask } from "./bridge";
import { samePriorityWaitingQueue } from "./model";
import { Sheet } from "./Sheet";
import { taskTitle, useTaskText } from "./task-list-text";
import { useWorkspaceText } from "./workspace-text";

export type QueuePlacement = "before" | "after";
export type QueuePlacementStatus = "moved" | "unchanged" | "stale";

export function QueuePositionSheet({ tasks, id, priority, working, close, onMove }: {
  tasks: readonly DownloadTask[];
  id: string;
  priority: number;
  working: boolean;
  close: () => void;
  onMove: (anchor: string, placement: QueuePlacement) => Promise<QueuePlacementStatus | undefined>;
}) {
  const text = useWorkspaceText();
  const taskText = useTaskText();
  const [anchorId, setAnchorId] = useState("");
  const [placement, setPlacement] = useState<QueuePlacement>("before");
  const [error, setError] = useState<"stale" | { detail: string }>();
  const bucket = samePriorityWaitingQueue(tasks, priority);
  const current = bucket.find(task => task.id === id);
  const original = current ?? tasks.find(task => task.id === id);
  const available = Boolean(current && bucket.length > 1);
  const anchor = available ? bucket.find(task => task.id === anchorId && task.id !== id) : undefined;
  const notice = !current ? text("queueMoveUnavailable")
    : !available ? text("queueMoveNoTargets")
    : error === "stale" || (anchorId && !anchor) ? text("queueMoveStale")
    : error?.detail;

  async function submit() {
    if (!anchor || working) return;
    setError(undefined);
    try {
      if (await onMove(anchor.id, placement) === "stale") {
        setAnchorId("");
        setError("stale");
      }
    } catch (cause) {
      setError({ detail: message(cause) });
    }
  }

  return <Sheet variant="dialog" title={text("queueMoveTitle")} subtitle={original && taskTitle(original, taskText)}
    className="queuePositionSheet" close={close} dismissible={!working}
    footer={<button type="button" className="primary full" disabled={working || !anchor} onClick={() => void submit()}>
      {working && <LoaderCircle className="spin" aria-hidden="true" />}
      {text("queueMoveConfirm")}
    </button>}>
    <div className="queuePosFields" aria-busy={working}>
      <label className="field">{text("queueMoveAnchor")}
        <select value={anchor?.id ?? ""} disabled={working || !available} onChange={event => {
          setAnchorId(event.target.value);
          setError(undefined);
        }}>
          <option value="">{text("queueMoveChoose")}</option>
          {bucket.map((task, index) => task.id === id ? null : <option key={task.id} value={task.id}>
            {text("queueMoveChoice", { position: index + 1, name: taskTitle(task, taskText) })}
          </option>)}
        </select>
      </label>
      <label className="field">{text("queueMovePlacement")}
        <select value={placement} disabled={working || !available}
          onChange={event => setPlacement(event.target.value === "after" ? "after" : "before")}>
          <option value="before">{text("queueMoveBefore")}</option>
          <option value="after">{text("queueMoveAfter")}</option>
        </select>
      </label>
    </div>
    {notice && <p className="notice" role="status">{notice}</p>}
  </Sheet>;
}
