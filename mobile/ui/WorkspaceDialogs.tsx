import { useEffect, useRef } from "react";
import {
  AlertTriangle, Archive, CheckCheck, Eraser, FileJson, FileText, Gauge, Laptop, Link2, LoaderCircle, Pause, Play, Trash2,
} from "lucide-react";
import type { DownloadTask } from "./bridge";
import { Sheet } from "./Sheet";
import { taskTitle, useTaskText } from "./task-list-text";
import { useWorkspaceText } from "./workspace-text";
import "./workspace-dialogs.css";

function TaskPreviewList({ names, label }: { names: string[]; label: string }) {
  const t = useWorkspaceText();
  if (!names.length) return null;
  const visible = names.length <= 3 ? names : names.slice(0, 2);
  const extra = names.length > 3 ? names.length - 2 : 0;

  return (
    <ul className="wsPreviewList" aria-label={label}>
      {visible.map((name, index) => (
        <li key={`${name}-${index}`} className="wsPreviewItem">
          <FileText className="wsPreviewIcon" aria-hidden="true" />
          <span className="wsPreviewName">{name}</span>
        </li>
      ))}
      {extra > 0 && (
        <li className="wsPreviewItem wsPreviewMore">
          <span>{t("previewMore", { count: extra, total: names.length })}</span>
        </li>
      )}
    </ul>
  );
}

export interface BatchActionsDialogProps {
  totalCount: number;
  selectedCount: number;
  pauseableCount: number;
  resumableCount: number;
  completedCount: number;
  working: boolean;
  close: () => void;
  onQuickSpeed: () => void;
  onLanDrop: () => void;
  onExportAll: () => void;
  onExportSelected: () => void;
  onPauseAll: () => void;
  onResumeAll: () => void;
  onClearCompleted: () => void;
}

export function BatchActionsDialog({
  totalCount,
  selectedCount,
  pauseableCount,
  resumableCount,
  completedCount,
  working,
  close,
  onQuickSpeed,
  onLanDrop,
  onExportAll,
  onExportSelected,
  onPauseAll,
  onResumeAll,
  onClearCompleted,
}: BatchActionsDialogProps) {
  const t = useWorkspaceText();
  const popoverRef = useRef<HTMLDivElement>(null);
  const quickSpeedLabel = t("quickSpeedTile");
  const lanLabel = t("lanDrop");
  const exportAllLabel = t("exportAll", { count: totalCount });
  const exportSelectedLabel = t("exportSelected", { count: selectedCount });
  const pauseAllLabel = t("pauseAll", { count: pauseableCount });
  const resumeAllLabel = t("resumeAll", { count: resumableCount });
  const clearCompletedLabel = t("clearCompletedMenu", { count: completedCount });

  useEffect(() => {
    const onPointerDown = (event: PointerEvent) => {
      if (working) return;
      const target = event.target;
      if (!(target instanceof Element)) return;
      if (popoverRef.current?.contains(target) || target.closest("[data-batch-menu-toggle]")) return;
      close();
    };
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === "Escape" && !working) {
        event.preventDefault();
        event.stopPropagation();
        close();
        return;
      }
      if (!popoverRef.current?.contains(document.activeElement)) return;
      const items = Array.from(popoverRef.current.querySelectorAll<HTMLButtonElement>("button:not(:disabled)"));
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
    const focusTimer = window.setTimeout(() => {
      popoverRef.current?.querySelector<HTMLButtonElement>("button:not(:disabled)")?.focus();
    }, 0);
    document.addEventListener("pointerdown", onPointerDown);
    window.addEventListener("keydown", onKeyDown, true);
    return () => {
      window.clearTimeout(focusTimer);
      document.removeEventListener("pointerdown", onPointerDown);
      window.removeEventListener("keydown", onKeyDown, true);
    };
  }, [close, working]);

  return (
    <div
      ref={popoverRef}
      role="menu"
      aria-label={t("batch")}
      data-state="open"
      className="wsBatchDialog"
    >
      <button
        type="button"
        role="menuitem"
        className="sortItem wsBatchMenuItem"
        aria-label={pauseAllLabel}
        disabled={!pauseableCount || working}
        onClick={onPauseAll}
      >
        <span className="wsBatchMenuLeft">
          <Pause aria-hidden="true" />
          <span>{t("pauseAllShort")}</span>
        </span>
        <span className={"wsCountPill num" + (pauseableCount > 0 ? " isAmber" : "")} aria-hidden="true">{pauseableCount}</span>
      </button>

      <button
        type="button"
        role="menuitem"
        className="sortItem wsBatchMenuItem"
        aria-label={resumeAllLabel}
        disabled={!resumableCount || working}
        onClick={onResumeAll}
      >
        <span className="wsBatchMenuLeft">
          <Play aria-hidden="true" />
          <span>{t("resumeAllShort")}</span>
        </span>
        <span className={"wsCountPill num" + (resumableCount > 0 ? " isBlue" : "")} aria-hidden="true">{resumableCount}</span>
      </button>

      <div className="wsBatchMenuSep" role="separator" />

      <button
        type="button"
        role="menuitem"
        className="sortItem wsBatchMenuItem"
        aria-label={lanLabel}
        onClick={() => { close(); onLanDrop(); }}
      >
        <span className="wsBatchMenuLeft">
          <Laptop aria-hidden="true" />
          <span>{lanLabel}</span>
        </span>
      </button>

      <button
        type="button"
        role="menuitem"
        className="sortItem wsBatchMenuItem"
        aria-label={quickSpeedLabel}
        disabled={working}
        onClick={() => { close(); onQuickSpeed(); }}
      >
        <span className="wsBatchMenuLeft">
          <Gauge aria-hidden="true" />
          <span>{quickSpeedLabel}</span>
        </span>
      </button>

      <button
        type="button"
        role="menuitem"
        className="sortItem wsBatchMenuItem"
        aria-label={exportAllLabel}
        disabled={!totalCount || working}
        onClick={onExportAll}
      >
        <span className="wsBatchMenuLeft">
          <Link2 aria-hidden="true" />
          <span>{t("exportAllShort")}</span>
        </span>
        <span className="wsCountPill num" aria-hidden="true">{totalCount}</span>
      </button>

      {selectedCount > 0 && (
        <button
          type="button"
          className="sortItem wsBatchMenuItem"
          aria-label={exportSelectedLabel}
          disabled={working}
          onClick={onExportSelected}
        >
          <span className="wsBatchMenuLeft">
            <FileJson aria-hidden="true" />
            <span>{t("exportSelectedShort")}</span>
          </span>
          <span className="wsCountPill num isBlue" aria-hidden="true">{selectedCount}</span>
        </button>
      )}

      <div className="wsBatchMenuSep" role="separator" />

      <button
        type="button"
        className="sortItem wsBatchMenuItem isDanger"
        aria-label={clearCompletedLabel}
        disabled={!completedCount || working}
        onClick={() => { close(); onClearCompleted(); }}
      >
        <span className="wsBatchMenuLeft">
          <Eraser aria-hidden="true" />
          <span>{t("clearCompleted")}</span>
        </span>
        <span className={"wsCountPill num" + (completedCount > 0 ? " isBad" : "")} aria-hidden="true">{completedCount}</span>
      </button>
    </div>
  );
}

export interface DeleteConfirmDialogProps {
  tasks: DownloadTask[];
  count: number;
  archiveOnly: boolean;
  canArchive: boolean;
  working: boolean;
  close: () => void;
  onArchive: () => void;
  onRemoveRecords: () => void;
  onDeleteFiles: () => void;
}

export function DeleteConfirmDialog({
  tasks,
  count,
  archiveOnly,
  canArchive,
  working,
  close,
  onArchive,
  onRemoveRecords,
  onDeleteFiles,
}: DeleteConfirmDialogProps) {
  const t = useWorkspaceText();
  const taskText = useTaskText();
  const names = tasks.map(task => taskTitle(task, taskText));
  const archiveLabel = t("archiveKeep");
  const removeRecordsLabel = t("removeRecords");
  const deleteFilesLabel = t("deleteFiles");

  return (
    <Sheet
      variant="dialog"
      title={t(archiveOnly ? "archiveTasks" : "removeTasks", { count })}
      close={() => { if (!working) close(); }}
      dismissible={!working}
      className="wsConfirmDialog"
      footer={
        <button type="button" className="full wsConfirmCancel" disabled={working} onClick={close}>
          {t("cancel")}
        </button>
      }
    >
      <div className={"wsConfirmHero" + (archiveOnly ? " isInfo" : " isDanger")}>
        <span className="wsConfirmHeroIcon" aria-hidden="true">
          {archiveOnly ? <Archive /> : <AlertTriangle />}
        </span>
        <p className="wsConfirmDesc">{t(archiveOnly ? "archiveHint" : "removeHint")}</p>
      </div>

      <TaskPreviewList names={names} label={t("previewListLabel")} />

      {working && (
        <div className="wsConfirmStatus" role="status">
          <LoaderCircle className="spin" aria-hidden="true" />
          <span>{t(archiveOnly ? "archiving" : "processing")}</span>
        </div>
      )}

      <div className="wsConfirmActions">
        {canArchive && (
          <button
            type="button"
            className={archiveOnly ? "primary full wsConfirmBtn" : "wsConfirmBtn wsConfirmSecondary full"}
            aria-label={archiveLabel}
            disabled={working}
            onClick={onArchive}
          >
            {working && archiveOnly ? <LoaderCircle className="spin" aria-hidden="true" /> : <Archive aria-hidden="true" />}
            <span>{archiveLabel}</span>
          </button>
        )}
        {!archiveOnly && (
          <>
            <button
              type="button"
              className="wsConfirmBtn wsConfirmSecondary full"
              aria-label={removeRecordsLabel}
              disabled={working}
              onClick={onRemoveRecords}
            >
              <Eraser aria-hidden="true" />
              <span>{removeRecordsLabel}</span>
            </button>
            <button
              type="button"
              className="danger full wsConfirmBtn"
              aria-label={deleteFilesLabel}
              disabled={working}
              onClick={onDeleteFiles}
            >
              {working ? <LoaderCircle className="spin" aria-hidden="true" /> : <Trash2 aria-hidden="true" />}
              <span>{deleteFilesLabel}</span>
            </button>
          </>
        )}
      </div>
    </Sheet>
  );
}

export interface ClearCompletedDialogProps {
  tasks: DownloadTask[];
  working: boolean;
  close: () => void;
  onConfirm: () => void;
}

export function ClearCompletedDialog({
  tasks,
  working,
  close,
  onConfirm,
}: ClearCompletedDialogProps) {
  const t = useWorkspaceText();
  const taskText = useTaskText();
  const count = tasks.length;
  const confirmLabel = t("confirmClear");
  const names = tasks.map(task => taskTitle(task, taskText));

  return (
    <Sheet
      variant="dialog"
      title={t("clearCompleted")}
      subtitle={count > 0 ? t("clearCompletedSubtitle", { count }) : undefined}
      close={close}
      dismissible={!working}
      className="wsConfirmDialog"
      footer={
        <div className="wsDialogFooterSplit">
          <button type="button" disabled={working} onClick={close}>{t("cancel")}</button>
          <button
            type="button"
            className="danger"
            aria-label={confirmLabel}
            disabled={working || count === 0}
            onClick={onConfirm}
          >
            {working && <LoaderCircle className="spin" aria-hidden="true" />}
            <span>{confirmLabel}</span>
          </button>
        </div>
      }
    >
      <div className={"wsConfirmHero" + (count > 0 ? " isWarn" : " isMuted")}>
        <span className="wsConfirmHeroIcon" aria-hidden="true">
          {working ? <LoaderCircle className="spin" /> : count > 0 ? <CheckCheck /> : <AlertTriangle />}
        </span>
        {working ? (
          <p className="wsConfirmDesc" role="status">{t("clearingCompleted")}</p>
        ) : count > 0 ? (
          <p className="wsConfirmDesc">{t("clearCompletedHint", { count })}</p>
        ) : (
          <p className="wsConfirmDesc">{t("clearCompletedChanged")}</p>
        )}
      </div>

      {!working && count > 0 && <TaskPreviewList names={names} label={t("previewListLabel")} />}
    </Sheet>
  );
}
