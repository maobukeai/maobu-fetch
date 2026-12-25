import { useEffect, useRef, useState } from "react";
import {
  ArrowUpDown,
  CheckSquare,
  Pause,
  Play,
  Smartphone,
  Tag as TagIcon,
  Trash2,
  X,
} from "lucide-react";
import { t, useLocale } from "../../i18n";
import { TASK_PRIORITY_PRESETS } from "../../priority";
import type { Tag, TaskTagsMap } from "../../types";
import { BatchTagPopover } from "../workspace/BatchTagPopover";
import { modalEscapeStack } from "./Modal";

export function BulkActionBar({
  selectedCount,
  selectedTaskIds = [],
  tags = [],
  taskTagsMap = {},
  onStartAll,
  onPauseAll,
  onSetPriority,
  onTagsChanged,
  notify,
  onSendToPhone,
  onDeleteRecords,
  onDeleteFiles,
  onDeselectAll,
}: {
  selectedCount: number;
  selectedTaskIds?: string[];
  tags?: Tag[];
  taskTagsMap?: TaskTagsMap;
  onStartAll: () => void;
  onPauseAll: () => void;
  onSetPriority?: (priority: number) => void;
  onTagsChanged?: () => Promise<void>;
  notify?: (text: string, kind?: "ok" | "error") => void;
  onSendToPhone?: () => void;
  onDeleteRecords: () => void;
  onDeleteFiles: () => void;
  onDeselectAll: () => void;
}) {
  const locale = useLocale();
  const isEn = locale === "en";
  const [tagPopoverOpen, setTagPopoverOpen] = useState(false);
  const [priorityMenuOpen, setPriorityMenuOpen] = useState(false);
  const priorityMenuRef = useRef<HTMLDivElement | null>(null);
  const priorityTriggerRef = useRef<HTMLButtonElement | null>(null);

  useEffect(() => {
    if (selectedCount <= 1) {
      setTagPopoverOpen(false);
      setPriorityMenuOpen(false);
    }
  }, [selectedCount]);

  useEffect(() => {
    if (!priorityMenuOpen) return;
    const closeMenu = () => {
      setPriorityMenuOpen(false);
      priorityTriggerRef.current?.focus({ preventScroll: true });
    };
    modalEscapeStack.push(closeMenu);
    const focusTimer = window.setTimeout(() => {
      priorityMenuRef.current?.querySelector<HTMLButtonElement>("button")?.focus();
    }, 0);
    const handlePointerDown = (event: MouseEvent) => {
      const target = event.target as HTMLElement | null;
      if (!target) return;
      if (priorityMenuRef.current?.contains(target)) return;
      if (target.closest("[data-bulk-priority-trigger]")) return;
      setPriorityMenuOpen(false);
    };
    const handleKeyDown = (event: KeyboardEvent) => {
      if (event.key === "Escape" && modalEscapeStack[modalEscapeStack.length - 1] === closeMenu) {
        event.preventDefault();
        event.stopPropagation();
        closeMenu();
        return;
      }
      if (!priorityMenuRef.current?.contains(document.activeElement)) return;
      const items = Array.from(priorityMenuRef.current.querySelectorAll<HTMLButtonElement>("button"));
      if (items.length === 0) return;
      const idx = items.indexOf(document.activeElement as HTMLButtonElement);
      if (event.key === "ArrowDown" || event.key === "ArrowUp") {
        event.preventDefault();
        const delta = event.key === "ArrowDown" ? 1 : -1;
        items[(idx + delta + items.length) % items.length]?.focus();
      } else if (event.key === "Home" || event.key === "End") {
        event.preventDefault();
        items[event.key === "Home" ? 0 : items.length - 1]?.focus();
      }
    };
    document.addEventListener("mousedown", handlePointerDown);
    window.addEventListener("keydown", handleKeyDown, true);
    return () => {
      window.clearTimeout(focusTimer);
      const stackIdx = modalEscapeStack.indexOf(closeMenu);
      if (stackIdx >= 0) modalEscapeStack.splice(stackIdx, 1);
      document.removeEventListener("mousedown", handlePointerDown);
      window.removeEventListener("keydown", handleKeyDown, true);
    };
  }, [priorityMenuOpen]);

  if (selectedCount <= 1) return null;

  return (
    <div className="bulk-action-dock">
      {onTagsChanged && notify && (
        <BatchTagPopover
          open={tagPopoverOpen}
          selectedTaskIds={selectedTaskIds}
          tags={tags}
          taskTagsMap={taskTagsMap}
          onClose={() => setTagPopoverOpen(false)}
          onTagsChanged={onTagsChanged}
          notify={notify}
        />
      )}

      {onSetPriority && priorityMenuOpen && (
        <div
          ref={priorityMenuRef}
          className="ws-bulk-priority-popover"
          role="menu"
          aria-label={t("toolbar.bulkPriorityTitle")}
        >
          <button
            type="button"
            role="menuitem"
            className="ws-priority-pill priority-high"
            onClick={() => {
              setPriorityMenuOpen(false);
              onSetPriority(TASK_PRIORITY_PRESETS.high);
            }}
          >
            {t("batchTags.priorityHigh")}
          </button>
          <button
            type="button"
            role="menuitem"
            className="ws-priority-pill priority-normal"
            onClick={() => {
              setPriorityMenuOpen(false);
              onSetPriority(TASK_PRIORITY_PRESETS.normal);
            }}
          >
            {t("batchTags.priorityNormal")}
          </button>
          <button
            type="button"
            role="menuitem"
            className="ws-priority-pill priority-low"
            onClick={() => {
              setPriorityMenuOpen(false);
              onSetPriority(TASK_PRIORITY_PRESETS.low);
            }}
          >
            {t("batchTags.priorityLow")}
          </button>
        </div>
      )}

      <div
        className="bulk-action-bar"
        role="toolbar"
        aria-label={t("toolbar.bulkActionTitle") || "批量操作"}
      >

      <div
        className="bulk-badge"
        title={
          t("dialogs.selectedItemsCount", { count: selectedCount }) ||
          `已选择 ${selectedCount} 项`
        }
      >
        <CheckSquare size={12} />
        <span>{isEn ? `${selectedCount} sel.` : `已选 ${selectedCount} 项`}</span>
      </div>

      <div className="bulk-separator" />

      <div className="bulk-buttons">
        <button
          type="button"
          className="bulk-btn"
          onClick={onStartAll}
          title={t("toolbar.bulkStart") || "全部开始"}
        >
          <Play size={11} />
          <span>{isEn ? "Start" : "开始"}</span>
        </button>

        <button
          type="button"
          className="bulk-btn"
          onClick={onPauseAll}
          title={t("toolbar.bulkPause") || "全部暂停"}
        >
          <Pause size={11} />
          <span>{isEn ? "Pause" : "暂停"}</span>
        </button>

        {onTagsChanged && notify && (
          <button
            type="button"
            data-bulk-tag-trigger="true"
            className={tagPopoverOpen ? "bulk-btn active" : "bulk-btn"}
            onClick={() => {
              setPriorityMenuOpen(false);
              setTagPopoverOpen((v) => !v);
            }}
            aria-expanded={tagPopoverOpen}
            title={t("toolbar.bulkTagsTitle")}
          >
            <TagIcon size={11} />
            <span>{t("toolbar.bulkTags")}</span>
          </button>
        )}

        {onSetPriority && (
          <button
            ref={priorityTriggerRef}
            type="button"
            data-bulk-priority-trigger="true"
            className={priorityMenuOpen ? "bulk-btn active" : "bulk-btn"}
            onClick={() => {
              setTagPopoverOpen(false);
              setPriorityMenuOpen((v) => !v);
            }}
            aria-expanded={priorityMenuOpen}
            title={t("toolbar.bulkPriorityTitle")}
          >
            <ArrowUpDown size={11} />
            <span>{t("toolbar.bulkPriority")}</span>
          </button>
        )}

        {onSendToPhone && (
          <button
            type="button"
            className="bulk-btn"
            onClick={onSendToPhone}
            title={t("toolbar.sendToPhoneTitle")}
          >
            <Smartphone size={11} />
            <span>{isEn ? "Phone" : "发手机"}</span>
          </button>
        )}

        <button
          type="button"
          className="bulk-btn danger"
          onClick={onDeleteRecords}
          title={t("dialogs.deleteRecordOnly") || "删除记录"}
        >
          <Trash2 size={11} />
          <span>{isEn ? "Records" : "删记录"}</span>
        </button>

        <button
          type="button"
          className="bulk-btn danger"
          onClick={onDeleteFiles}
          title={t("dialogs.deleteRecordAndFile") || "删除记录与文件"}
        >
          <span>{isEn ? "Files" : "删文件"}</span>
        </button>
      </div>

      <button
        type="button"
        className="bulk-close-btn"
        onClick={onDeselectAll}
        title={t("common.close") || "取消选择"}
        aria-label={t("common.close") || "取消选择"}
      >
        <X size={12} />
      </button>
      </div>
    </div>
  );
}
