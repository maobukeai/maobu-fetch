import { useEffect, useMemo, useRef, useState } from "react";
import { Plus, Tag as TagIcon, X } from "lucide-react";
import { api, isDesktop } from "../../api";
import { t, useLocale } from "../../i18n";
import { newTagId } from "../../formatters";
import type { Tag, TaskTagsMap } from "../../types";
import { modalEscapeStack } from "../common/Modal";
import {
  applyTriStateTagChanges,
  computeTriStateTags,
  type TagTriState,
} from "./workspace-hub-model";

const TAG_SWATCH_COLORS = [
  "#1d5bd6",
  "#0f7b0f",
  "#c55300",
  "#744da9",
  "#007c91",
  "#c239b3",
] as const;

function TriStateCheckbox({
  state,
  onChange,
  ariaLabel,
}: {
  state: TagTriState;
  onChange: () => void;
  ariaLabel: string;
}) {
  const ref = useRef<HTMLInputElement | null>(null);
  useEffect(() => {
    if (ref.current) {
      ref.current.indeterminate = state === "some";
    }
  }, [state]);

  return (
    <input
      ref={ref}
      type="checkbox"
      checked={state === "all"}
      onChange={onChange}
      aria-label={ariaLabel}
    />
  );
}

export function BatchTagPopover({
  open,
  selectedTaskIds,
  tags,
  taskTagsMap,
  onClose,
  onTagsChanged,
  notify,
}: {
  open: boolean;
  selectedTaskIds: string[];
  tags: Tag[];
  taskTagsMap: TaskTagsMap;
  onClose: () => void;
  onTagsChanged: () => Promise<void>;
  notify: (text: string, kind?: "ok" | "error") => void;
}) {
  useLocale();
  const popoverRef = useRef<HTMLDivElement | null>(null);
  const onCloseRef = useRef(onClose);
  onCloseRef.current = onClose;

  const initialStates = useMemo(
    () => computeTriStateTags(selectedTaskIds, taskTagsMap, tags),
    [selectedTaskIds, taskTagsMap, tags]
  );

  const [draftStates, setDraftStates] =
    useState<Record<string, TagTriState>>(initialStates);
  const [localTags, setLocalTags] = useState<Tag[]>(tags);
  const [newTagName, setNewTagName] = useState("");
  const [newTagColor, setNewTagColor] = useState<string>(TAG_SWATCH_COLORS[0]);
  const [creating, setCreating] = useState(false);
  const [applying, setApplying] = useState(false);
  const [rendered, setRendered] = useState(open);
  const [closing, setClosing] = useState(false);

  useEffect(() => {
    if (open) {
      setRendered(true);
      setClosing(false);
      return;
    }
    if (!rendered) return;
    setClosing(true);
    const timer = window.setTimeout(() => {
      setRendered(false);
      setClosing(false);
    }, 150);
    return () => window.clearTimeout(timer);
  }, [open, rendered]);

  useEffect(() => {
    if (!open) return;
    setLocalTags(tags);
    setDraftStates(computeTriStateTags(selectedTaskIds, taskTagsMap, tags));
    setNewTagName("");
  }, [open, tags, selectedTaskIds, taskTagsMap]);

  useEffect(() => {
    if (!open) return;
    const entry = () => onCloseRef.current();
    modalEscapeStack.push(entry);

    const handleKeyDown = (event: KeyboardEvent) => {
      if (modalEscapeStack[modalEscapeStack.length - 1] !== entry) return;
      if (event.key === "Escape") {
        event.preventDefault();
        entry();
      }
    };

    const handlePointerDown = (event: MouseEvent) => {
      const target = event.target as HTMLElement | null;
      if (!target) return;
      if (popoverRef.current?.contains(target)) return;
      if (target.closest("[data-bulk-tag-trigger]")) return;
      onCloseRef.current();
    };

    window.addEventListener("keydown", handleKeyDown, true);
    document.addEventListener("mousedown", handlePointerDown);
    return () => {
      const idx = modalEscapeStack.indexOf(entry);
      if (idx >= 0) modalEscapeStack.splice(idx, 1);
      window.removeEventListener("keydown", handleKeyDown, true);
      document.removeEventListener("mousedown", handlePointerDown);
    };
  }, [open]);

  if (!open && !rendered) return null;
  const isClosing = !open && closing;

  const toggleTagState = (tagId: string) => {
    setDraftStates((prev) => {
      const current = prev[tagId] ?? "none";
      const next: TagTriState = current === "all" ? "none" : "all";
      return { ...prev, [tagId]: next };
    });
  };

  const handleQuickCreate = async () => {
    const trimmed = newTagName.trim();
    if (!trimmed) {
      notify(t("toasts.tagNameEmpty"), "error");
      return;
    }
    if (!/^#[0-9A-Fa-f]{6}$/.test(newTagColor)) {
      notify(t("toasts.tagColorInvalid"), "error");
      return;
    }
    setCreating(true);
    try {
      const tag: Tag = { id: newTagId(), name: trimmed, color: newTagColor };
      if (isDesktop()) {
        const created = await api.tagAdd(tag);
        setLocalTags((prev) => [...prev, created]);
        setDraftStates((prev) => ({ ...prev, [created.id]: "all" }));
        await onTagsChanged();
      } else {
        setLocalTags((prev) => [...prev, tag]);
        setDraftStates((prev) => ({ ...prev, [tag.id]: "all" }));
      }
      setNewTagName("");
      notify(t("toasts.tagCreatedAttached"));
    } catch (error) {
      notify(String(error), "error");
    } finally {
      setCreating(false);
    }
  };

  const handleApply = async () => {
    if (applying || selectedTaskIds.length === 0) return;
    setApplying(true);
    try {
      for (const taskId of selectedTaskIds) {
        const currentIds = (taskTagsMap[taskId] ?? []).map((tag) => tag.id);
        const nextIds = applyTriStateTagChanges(currentIds, draftStates);
        if (isDesktop()) {
          await api.taskTagsSet(taskId, nextIds);
        }
      }
      await onTagsChanged();
      notify(t("toasts.bulkTagsUpdated", { count: selectedTaskIds.length }));
      onClose();
    } catch (error) {
      notify(String(error), "error");
    } finally {
      setApplying(false);
    }
  };

  return (
    <div
      ref={popoverRef}
      className={
        isClosing ? "ws-batch-tag-popover is-closing" : "ws-batch-tag-popover"
      }
      role="dialog"
      aria-label={t("batchTags.title")}
      aria-hidden={isClosing ? true : undefined}
    >
      <div className="ws-popover-header">
        <div className="ws-popover-title-row">
          <TagIcon size={13} />
          <span>{t("batchTags.title")}</span>
        </div>
        <button
          type="button"
          className="ws-popover-close"
          onClick={onClose}
          aria-label={t("common.close")}
        >
          <X size={12} />
        </button>
      </div>

      <div className="ws-batch-tag-sub">
        {t("batchTags.subtitle", { count: selectedTaskIds.length })}
      </div>

      <div className="ws-batch-tag-list">
        {localTags.length === 0 ? (
          <div className="ws-empty-note">{t("batchTags.empty")}</div>
        ) : (
          localTags.map((tag) => {
            const state = draftStates[tag.id] ?? "none";
            return (
              <label key={tag.id} className="ws-batch-tag-row">
                <TriStateCheckbox
                  state={state}
                  onChange={() => toggleTagState(tag.id)}
                  ariaLabel={tag.name}
                />
                <span
                  className="ws-batch-tag-swatch"
                  style={{ background: tag.color }}
                />
                <span className="ws-batch-tag-name">{tag.name}</span>
                <span className={`ws-batch-tag-state state-${state}`}>
                  {state === "all"
                    ? t("batchTags.stateAll")
                    : state === "some"
                    ? t("batchTags.stateSome")
                    : t("batchTags.stateNone")}
                </span>
              </label>
            );
          })
        )}
      </div>

      <div className="ws-batch-tag-create">
        <div className="ws-swatch-row">
          {TAG_SWATCH_COLORS.map((color) => (
            <button
              key={color}
              type="button"
              className={
                newTagColor === color
                  ? "ws-swatch-btn active"
                  : "ws-swatch-btn"
              }
              style={{ background: color }}
              onClick={() => setNewTagColor(color)}
              aria-label={color}
            />
          ))}
        </div>
        <div className="ws-batch-tag-input-row">
          <input
            type="text"
            value={newTagName}
            disabled={creating}
            onChange={(event) => setNewTagName(event.target.value)}
            onKeyDown={(event) => {
              if (event.key === "Enter") {
                event.preventDefault();
                void handleQuickCreate();
              }
            }}
            placeholder={t("batchTags.newPlaceholder")}
            aria-label={t("batchTags.newPlaceholder")}
          />
          <button
            type="button"
            className="ws-apply-inline-btn"
            disabled={creating || !newTagName.trim()}
            onClick={() => void handleQuickCreate()}
          >
            <Plus size={12} />
            <span>{t("batchTags.createBtn")}</span>
          </button>
        </div>
      </div>

      <div className="ws-batch-tag-footer">
        <button type="button" className="ws-btn-secondary" onClick={onClose}>
          {t("common.cancel")}
        </button>
        <button
          type="button"
          className="ws-btn-primary"
          disabled={applying || localTags.length === 0}
          onClick={() => void handleApply()}
        >
          {applying ? t("batchTags.applying") : t("batchTags.applyBtn")}
        </button>
      </div>
    </div>
  );
}
