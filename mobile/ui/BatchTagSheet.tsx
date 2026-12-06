import { useEffect, useMemo, useRef, useState } from "react";
import { Check, LoaderCircle, Minus, Plus, Tag as TagIcon } from "lucide-react";
import { call, message, type Tag, type TaskTagsMap } from "./bridge";
import { Sheet } from "./Sheet";
import { DEFAULT_TAG_COLOR, TagColorPicker } from "./settings-sub/TagColorPicker";
import { useWorkspaceText, workspaceText } from "./workspace-text";

type TagTriState = "all" | "some" | "none";

export interface BatchTagSheetProps {
  taskIds: string[];
  allTags: Tag[];
  taskTags: TaskTagsMap;
  working: boolean;
  close: () => void;
  onTagCreated: (tag: Tag) => void;
  onTagsApplied: (updates: TaskTagsMap) => void;
  onNotify: (msg: string) => void;
  backRef?: { current: (() => boolean) | null };
}

export function BatchTagSheet({
  taskIds,
  allTags,
  taskTags,
  working,
  close,
  onTagCreated,
  onTagsApplied,
  onNotify,
  backRef,
}: BatchTagSheetProps) {
  const t = useWorkspaceText();
  const [overrides, setOverrides] = useState<Partial<Record<string, "all" | "none">>>({});
  const [creatingOpen, setCreatingOpen] = useState(() => allTags.length === 0);
  const [newName, setNewName] = useState("");
  const [newColor, setNewColor] = useState(DEFAULT_TAG_COLOR);
  const [saving, setSaving] = useState(false);
  const [creating, setCreating] = useState(false);
  const [error, setError] = useState("");
  const aliveRef = useRef(true);
  const busyRef = useRef(false);

  useEffect(() => {
    aliveRef.current = true;
    return () => { aliveRef.current = false; };
  }, []);

  const busy = working || saving || creating;

  useEffect(() => {
    if (!backRef) return;
    backRef.current = () => {
      if (!busy) close();
      return true;
    };
    return () => { backRef.current = null; };
  }, [backRef, busy, close]);

  const initialCounts = useMemo(() => {
    const counts = new Map<string, number>();
    for (const taskId of taskIds) {
      const seen = new Set<string>();
      for (const tag of taskTags[taskId] || []) {
        if (!seen.has(tag.id)) {
          seen.add(tag.id);
          counts.set(tag.id, (counts.get(tag.id) || 0) + 1);
        }
      }
    }
    return counts;
  }, [taskIds, taskTags]);

  const initialStateFor = (tagId: string): TagTriState => {
    const count = initialCounts.get(tagId) || 0;
    if (count === 0) return "none";
    if (count >= taskIds.length) return "all";
    return "some";
  };

  const hasChanges = Object.keys(overrides).length > 0;

  function toggleTag(tagId: string) {
    if (busy) return;
    setError("");
    const initial = initialStateFor(tagId);
    const current: TagTriState = overrides[tagId] ?? initial;
    const next: "all" | "none" = current === "all" ? "none" : "all";
    setOverrides(prev => {
      if (next === initial) {
        const copy = { ...prev };
        delete copy[tagId];
        return copy;
      }
      return { ...prev, [tagId]: next };
    });
  }

  async function createQuickTag() {
    const trimmed = newName.trim();
    if (!trimmed || busy || busyRef.current) return;
    busyRef.current = true;
    setCreating(true);
    setError("");
    try {
      const created = await call<Tag>("tag_create", { name: trimmed, color: newColor });
      onTagCreated(created);
      setOverrides(prev => ({ ...prev, [created.id]: "all" }));
      setNewName("");
      setCreatingOpen(false);
    } catch (e) {
      setError(message(e));
    } finally {
      busyRef.current = false;
      setCreating(false);
    }
  }

  async function applyChanges() {
    if (!taskIds.length || busy || busyRef.current) return;
    if (!hasChanges) {
      onNotify(workspaceText("batchTagsUnchanged"));
      close();
      return;
    }
    busyRef.current = true;
    setSaving(true);
    setError("");
    const tagById = new Map(allTags.map(tag => [tag.id, tag]));
    const overrideEntries = Object.entries(overrides);
    const updates: TaskTagsMap = {};
    let succeeded = 0;
    let firstError = "";
    try {
      for (const taskId of taskIds) {
        const nextIds = new Set((taskTags[taskId] || []).map(tag => tag.id));
        for (const [tagId, state] of overrideEntries) {
          if (state === "all") nextIds.add(tagId);
          else nextIds.delete(tagId);
        }
        const tagIds = Array.from(nextIds);
        try {
          const res = await call<{ task_id: string; tags: Tag[] }>("task_set_tags", {
            id: taskId,
            task_id: taskId,
            tag_ids: tagIds,
          });
          updates[taskId] = Array.isArray(res?.tags)
            ? res.tags
            : tagIds.map(id => tagById.get(id)).filter((item): item is Tag => Boolean(item));
          succeeded += 1;
        } catch (e) {
          firstError ||= message(e);
        }
      }
      if (succeeded > 0) onTagsApplied(updates);
      if (firstError) {
        if (succeeded > 0) {
          onNotify(workspaceText("partialBatch", {
            done: succeeded,
            failed: taskIds.length - succeeded,
            error: firstError,
          }));
          close();
        } else if (aliveRef.current) {
          setError(firstError);
        }
      } else {
        onNotify(workspaceText("batchTagsApplied", { count: succeeded }));
        close();
      }
    } finally {
      busyRef.current = false;
      if (aliveRef.current) setSaving(false);
    }
  }

  const footer = (
    <div className="wsDialogFooterSplit">
      <button type="button" className="wsConfirmCancel" disabled={busy} onClick={close}>
        {t("cancel")}
      </button>
      <button
        type="button"
        className="primary"
        disabled={busy || !hasChanges}
        onClick={() => void applyChanges()}
      >
        {saving ? t("batchTagSaving") : t("batchTagConfirm")}
      </button>
    </div>
  );

  return (
    <Sheet
      variant="sheet"
      title={t("batchTagTitle")}
      subtitle={t("selectedCount", { count: taskIds.length })}
      close={close}
      dismissible={!busy}
      className="wsBatchTagSheet"
      footer={footer}
    >
      <p className="wsSheetHint">{t("batchTagHint")}</p>

      <section className="wsBatchTagSection" aria-label={t("taskTags")}>
        <div className="between">
          <span className="tagAssignLabel"><TagIcon aria-hidden="true" />{t("tagLabel")}</span>
          {!creatingOpen && (
            <button
              type="button"
              className="textBtn compactBtn"
              disabled={busy}
              onClick={() => { setError(""); setCreatingOpen(true); }}
            >
              <Plus aria-hidden="true" />{t("newTag")}
            </button>
          )}
        </div>

        {allTags.length > 0 ? (
          <div className="chipWrap wsBatchTagChips">
            {allTags.map(tag => {
              const present = initialCounts.get(tag.id) || 0;
              const state: TagTriState = overrides[tag.id] ?? initialStateFor(tag.id);
              const ariaPressed: boolean | "mixed" = state === "all" ? true : state === "some" ? "mixed" : false;
              return (
                <button
                  key={tag.id}
                  type="button"
                  className={
                    "chipBtn wsBatchTagChip"
                    + (state === "all" ? " active" : state === "some" ? " isPartial" : "")
                  }
                  aria-pressed={ariaPressed}
                  disabled={busy}
                  onClick={() => toggleTag(tag.id)}
                >
                  <i className="tagDot" style={{ background: tag.color || "var(--blue)" }} />
                  <span className="taskTagName">{tag.name}</span>
                  {state === "all" && <Check className="wsTagStateIcon" aria-hidden="true" />}
                  {state === "some" && (
                    <span className="wsTagPartialBadge num">
                      <Minus className="wsTagStateIcon" aria-hidden="true" />
                      {t("batchTagPartial", { present, total: taskIds.length })}
                    </span>
                  )}
                </button>
              );
            })}
          </div>
        ) : (
          <p className="wsSheetHint">{t("batchTagEmpty")}</p>
        )}
      </section>

      {creatingOpen && (
        <form
          className="wsBatchTagCreator"
          onSubmit={e => { e.preventDefault(); void createQuickTag(); }}
        >
          <label className="field">
            <span>{t("tagName")}</span>
            <input
              autoFocus
              maxLength={48}
              value={newName}
              disabled={busy}
              placeholder={t("tagName")}
              onChange={e => {
                setNewName(e.currentTarget.value);
                if (error) setError("");
              }}
            />
          </label>
          <TagColorPicker color={newColor} disabled={busy} onChange={setNewColor} />
          <div className="wsBatchTagCreatorActions">
            {allTags.length > 0 && (
              <button
                type="button"
                className="wsConfirmCancel"
                disabled={busy}
                onClick={() => { setCreatingOpen(false); setNewName(""); setError(""); }}
              >
                {t("cancel")}
              </button>
            )}
            <button
              type="submit"
              className="primary compactPrimary"
              disabled={busy || !newName.trim()}
            >
              {creating ? <LoaderCircle className="spin" aria-hidden="true" /> : <Plus aria-hidden="true" />}
              <span>{t("batchTagCreate")}</span>
            </button>
          </div>
        </form>
      )}

      {saving && (
        <div className="wsConfirmStatus" role="status">
          <LoaderCircle className="spin" aria-hidden="true" />
          <span>{t("batchTagSaving")}</span>
        </div>
      )}

      {error && <p className="error" role="alert">{error}</p>}
    </Sheet>
  );
}
