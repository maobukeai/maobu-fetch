import { useRef, useState } from "react";
import { Check, Plus, Tag as TagIcon } from "lucide-react";
import { call, message, type Tag } from "./bridge";
import { DEFAULT_TAG_COLOR, TagColorPicker } from "./settings-sub/TagColorPicker";
import { useWorkspaceText, workspaceText } from "./workspace-text";

export function TaskTagEditor({ taskId, allTags, taskTags, busy, onBusyChange, onTagsChanged, onTagCreated }: {
  taskId: string;
  allTags: Tag[];
  taskTags: Tag[];
  busy: boolean;
  onBusyChange: (value: boolean) => void;
  onTagsChanged: (taskId: string, tags: Tag[]) => void;
  onTagCreated: (tag: Tag) => void;
}) {
  const t = useWorkspaceText();
  const [editing, setEditing] = useState(false);
  const [name, setName] = useState("");
  const [color, setColor] = useState(DEFAULT_TAG_COLOR);
  const [created, setCreated] = useState<Tag | null>(null);
  const [error, setError] = useState("");
  const [notice, setNotice] = useState("");
  const pending = useRef(false);

  async function run(save: () => Promise<string>) {
    if (busy || pending.current) return;
    pending.current = true;
    onBusyChange(true);
    setError("");
    setNotice("");
    try { setNotice(await save()); }
    catch (e) { setError(message(e)); }
    finally { pending.current = false; onBusyChange(false); }
  }

  function resetEditor() {
    setEditing(false);
    setName("");
    setCreated(null);
  }

  async function saveTags(tags: Tag[]) {
    const result = await call<{ task_id: string; tags: Tag[] }>("task_set_tags", {
      id: taskId, task_id: taskId, tag_ids: tags.map(tag => tag.id),
    });
    onTagsChanged(taskId, Array.isArray(result?.tags) ? result.tags : tags);
  }

  function createAndAttach() {
    const trimmedName = name.trim();
    if (!trimmedName && !created) return;
    return run(async () => {
      const tag = created ?? await call<Tag>("tag_create", { name: trimmedName, color });
      if (!created) {
        setCreated(tag);
        onTagCreated(tag);
      }
      try { await saveTags([...taskTags.filter(current => current.id !== tag.id), tag]); }
      catch (e) { throw new Error(workspaceText("tagAssignFailed", { name: tag.name, error: message(e) })); }
      resetEditor();
      return workspaceText("tagAssigned", { name: tag.name });
    });
  }

  return <section className="tagAssign" aria-label={t("taskTags")}>
    <div className="between">
      <span className="tagAssignLabel"><TagIcon />{t("tagLabel")}</span>
      {!editing && <button type="button" className="textBtn" disabled={busy} onClick={() => {
        setError(""); setNotice(""); setEditing(true);
      }}><Plus />{t("newTag")}</button>}
    </div>
    {allTags.length > 0 && <div className="chipWrap">
      {allTags.map(tag => {
        const selected = taskTags.some(current => current.id === tag.id);
        return <button key={tag.id} type="button" className={"chipBtn" + (selected ? " active" : "")}
          disabled={busy || created?.id === tag.id} aria-pressed={selected} onClick={() => void run(async () => {
            const next = selected ? taskTags.filter(current => current.id !== tag.id) : [...taskTags, tag];
            await saveTags(next);
            return workspaceText("tagsUpdated");
          })}>
          <i className="tagDot" style={{ background: tag.color || "var(--blue)" }} />
          <span className="taskTagName">{tag.name}</span>{selected && <Check />}</button>;
      })}
    </div>}
    {editing && <form className="tagAssignForm" onSubmit={e => { e.preventDefault(); void createAndAttach(); }}>
      {!created && <>
        <label className="field">{t("tagName")}
          <input autoFocus maxLength={48} value={name} disabled={busy} onChange={e => {
            setName(e.currentTarget.value);
            setError("");
          }} />
        </label>
        <TagColorPicker color={color} disabled={busy} onChange={setColor} />
      </>}
      {error && <p className="error" role="alert">{error}</p>}
      <div className="tools">
        <button type="button" disabled={busy} onClick={() => { resetEditor(); setError(""); }}>{t("cancel")}</button>
        <button type="submit" className="primary" disabled={busy || (!created && !name.trim())}>
          {t(created ? "retryTag" : "createAttachTag")}
        </button>
      </div>
    </form>}
    {!editing && error && <p className="error" role="alert">{error}</p>}
    {notice && <p className="notice" role="status">{notice}</p>}
  </section>;
}
