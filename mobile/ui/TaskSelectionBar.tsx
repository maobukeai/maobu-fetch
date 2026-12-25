import { useEffect, useRef, useState } from "react";
import { ArrowUpDown, CheckCircle2, Circle, Laptop, Link2, MoreHorizontal, Pause, Play, RotateCcw, Tag, Trash2, X } from "lucide-react";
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
  onSendToDesktop: () => void;
  onExport: () => void;
  onRemove: () => void;
  onPriority: () => void;
  onTag: () => void;
}

export function TaskSelectionBar({
  count, visibleCount, allSelected, working, canPause, canResume, canPrioritize,
  resumeMode = "continue", onToggleAll, onClose, onPause, onResume, onSendToDesktop, onExport, onRemove, onPriority, onTag,
}: TaskSelectionBarProps) {
  const text = useTaskText();
  const historyText = useHistoryRedownloadText();
  const redownload = resumeMode === "redownload";
  const [moreOpen, setMoreOpen] = useState(false);
  const moreRef = useRef<HTMLDivElement>(null);
  const moreBtnRef = useRef<HTMLButtonElement>(null);

  useEffect(() => {
    if (working) setMoreOpen(false);
  }, [working]);

  useEffect(() => {
    if (!moreOpen) return;
    const focusTimer = window.setTimeout(() => {
      moreRef.current?.querySelector<HTMLButtonElement>("button:not(:disabled)")?.focus();
    }, 0);
    const onPointerDown = (event: PointerEvent) => {
      const target = event.target;
      if (!(target instanceof Element)) return;
      if (moreRef.current?.contains(target) || moreBtnRef.current?.contains(target)) return;
      setMoreOpen(false);
    };
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === "Escape") {
        event.preventDefault();
        event.stopPropagation();
        setMoreOpen(false);
        moreBtnRef.current?.focus();
        return;
      }
      if (!moreRef.current?.contains(document.activeElement)) return;
      const items = Array.from(moreRef.current.querySelectorAll<HTMLButtonElement>("button:not(:disabled)"));
      if (!items.length) return;
      const idx = items.indexOf(document.activeElement as HTMLButtonElement);
      if (event.key === "ArrowDown" || event.key === "ArrowUp") {
        event.preventDefault();
        items[(idx + (event.key === "ArrowDown" ? 1 : -1) + items.length) % items.length]?.focus();
      } else if (event.key === "Home" || event.key === "End") {
        event.preventDefault();
        items[event.key === "Home" ? 0 : items.length - 1]?.focus();
      }
    };
    document.addEventListener("pointerdown", onPointerDown);
    window.addEventListener("keydown", onKeyDown, true);
    return () => {
      window.clearTimeout(focusTimer);
      document.removeEventListener("pointerdown", onPointerDown);
      window.removeEventListener("keydown", onKeyDown, true);
    };
  }, [moreOpen]);

  const isAll = allSelected && visibleCount > 0;

  return (
    <footer
      className={redownload ? "selectBar historySelectionBar" : "selectBar"}
      aria-label={text("selection.actions")}
      aria-busy={working}
    >
      <strong className="selectCountSr" aria-live="polite">{text("selection.count", { count, visible: visibleCount })}</strong>

      <button
        type="button"
        className={"selectAllPill num" + (isAll ? " isAll" : "")}
        data-select-toggle="true"
        aria-label={text(allSelected ? "selection.deselectAll" : "selection.selectVisible")}
        aria-pressed={isAll}
        disabled={working || !visibleCount}
        onClick={() => { setMoreOpen(false); onToggleAll(); }}
      >
        {isAll ? <CheckCircle2 aria-hidden="true" /> : <Circle aria-hidden="true" />}
        <span>{count}/{visibleCount}</span>
      </button>

      <div className="selectActions">
        <button
          type="button"
          className="selectCapsuleBtn"
          disabled={!canPause || working}
          onClick={() => { setMoreOpen(false); onPause(); }}
        >
          <Pause aria-hidden="true" />
          <span>{text("selection.pause")}</span>
        </button>
        <button
          type="button"
          className={"selectCapsuleBtn" + (redownload ? " historySelectionAction" : "")}
          disabled={!canResume || working}
          onClick={() => { setMoreOpen(false); onResume(); }}
        >
          {redownload
            ? <><RotateCcw aria-hidden="true" /><span>{historyText("action")}</span></>
            : <><Play aria-hidden="true" /><span>{text("selection.resume")}</span></>}
        </button>
        <button
          type="button"
          className="selectCapsuleBtn selectActionDanger"
          disabled={!count || working}
          onClick={() => { setMoreOpen(false); onRemove(); }}
        >
          <Trash2 aria-hidden="true" />
          <span>{text("selection.remove")}</span>
        </button>
      </div>

      <div className="selectRightIcons">
        <button
          ref={moreBtnRef}
          type="button"
          className={"selectIconBtn" + (moreOpen ? " active" : "")}
          aria-label={text("selection.more")}
          aria-expanded={moreOpen}
          disabled={working}
          onClick={() => setMoreOpen(open => !open)}
        >
          <MoreHorizontal aria-hidden="true" />
        </button>
        <button
          type="button"
          className="selectIconBtn"
          aria-label={text("selection.close")}
          disabled={working}
          onClick={() => { setMoreOpen(false); onClose(); }}
        >
          <X aria-hidden="true" />
        </button>
      </div>

      {moreOpen && (
        <div
          ref={moreRef}
          className="selectMorePopover"
          role="menu"
          aria-label={text("selection.more")}
        >
          <button
            type="button"
            role="menuitem"
            className="selectMoreItem"
            aria-label={text("selection.sendToDesktopAria")}
            disabled={!count || working}
            onClick={() => { setMoreOpen(false); onSendToDesktop(); }}
          >
            <Laptop aria-hidden="true" />
            <span>{text("selection.sendToDesktop")}</span>
          </button>
          <button
            type="button"
            role="menuitem"
            className="selectMoreItem"
            aria-label={text("selection.exportLinksAria")}
            disabled={!count || working}
            onClick={() => { setMoreOpen(false); onExport(); }}
          >
            <Link2 aria-hidden="true" />
            <span>{text("selection.exportLinks")}</span>
          </button>
          <button
            type="button"
            role="menuitem"
            className="selectMoreItem"
            aria-label={text("selection.priorityAria")}
            disabled={working || !canPrioritize}
            onClick={() => { setMoreOpen(false); onPriority(); }}
          >
            <ArrowUpDown aria-hidden="true" />
            <span>{text("selection.priorityAria")}</span>
          </button>
          <button
            type="button"
            role="menuitem"
            className="selectMoreItem"
            aria-label={text("selection.tagAria")}
            disabled={working || !count}
            onClick={() => { setMoreOpen(false); onTag(); }}
          >
            <Tag aria-hidden="true" />
            <span>{text("selection.tagAria")}</span>
          </button>
        </div>
      )}
    </footer>
  );
}
