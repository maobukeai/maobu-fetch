import { Link2, Pause, Play, RotateCcw, Trash2, X } from "lucide-react";
import { useHistoryRedownloadText } from "./history-redownload-text";
import { useTaskText } from "./task-list-text";

interface TaskSelectionBarProps {
  count: number;
  visibleCount: number;
  allSelected: boolean;
  working: boolean;
  canPause: boolean;
  canResume: boolean;
  canPrioritize: boolean;
  resumeMode?: "continue" | "redownload";
  onToggleAll: () => void;
  onClose: () => void;
  onPause: () => void;
  onResume: () => void;
  onExport: () => void;
  onRemove: () => void;
  onPriority: () => void;
}

export function TaskSelectionBar({ count, visibleCount, allSelected, working, canPause, canResume, canPrioritize,
  resumeMode = "continue", onToggleAll, onClose, onPause, onResume, onExport, onRemove, onPriority }: TaskSelectionBarProps) {
  const text = useTaskText();
  const historyText = useHistoryRedownloadText();
  const redownload = resumeMode === "redownload";
  return <footer className={redownload ? "selectBar historySelectionBar" : "selectBar"}
    aria-label={text("selection.actions")} aria-busy={working}>
    <div className="between">
      <strong aria-live="polite">{text("selection.count", { count, visible: visibleCount })}</strong>
      <button type="button" className="textBtn compactBtn" aria-label={text("selection.priorityAria")}
        disabled={working || !canPrioritize} onClick={onPriority}>{text("selection.priority")}</button>
      <button type="button" className="textBtn compactBtn" disabled={working || !visibleCount} onClick={onToggleAll}>
        {text(allSelected ? "selection.deselectAll" : "selection.selectVisible")}
      </button>
      <button type="button" className="icon" aria-label={text("selection.close")} disabled={working} onClick={onClose}><X /></button>
    </div>
    <div className="selectActions">
      <button type="button" disabled={!canPause || working} onClick={onPause}><Pause />{text("selection.pause")}</button>
      <button type="button" className={redownload ? "historySelectionAction" : undefined} disabled={!canResume || working}
        onClick={onResume}>{redownload ? <><RotateCcw aria-hidden="true" />{historyText("action")}</> : <><Play />{text("selection.resume")}</>}</button>
      <button type="button" aria-label={text("selection.exportLinksAria")} disabled={!count || working} onClick={onExport}>
        <Link2 />{text("selection.exportLinks")}
      </button>
      <button type="button" disabled={!count || working} onClick={onRemove}><Trash2 />{text("selection.remove")}</button>
    </div>
  </footer>;
}
