import { useSettingsText } from "../settings-text";
import { useRef, useState } from "react";
import { Pencil, Plus, Tag as TagIcon, Trash2 } from "lucide-react";
import { call, type Tag } from "../bridge";
import { DEFAULT_TAG_COLOR, TagColorPicker } from "./TagColorPicker";
import { formatTagsSummary } from "../settings-workbench";

export function TagSettings({ tags, busy, runBusy, onReload, onNotify, defaultOpen = false }: {
  tags: Tag[];
  busy: boolean;
  runBusy: (action: () => Promise<void>) => Promise<void>;
  onReload: () => Promise<void>;
  onNotify: (message: string) => void;
  defaultOpen?: boolean;
}) {
  const text = useSettingsText();
  const [draft, setDraft] = useState({ name: "", color: DEFAULT_TAG_COLOR });
  const [edit, setEdit] = useState<Tag>();
  const input = useRef<HTMLInputElement>(null);
  const active = edit ?? draft;
  const update = (values: Partial<typeof draft>) => {
    if (edit) setEdit({ ...edit, ...values });
    else setDraft({ ...draft, ...values });
  };
  const save = () => void runBusy(async () => {
    const name = active.name.trim();
    if (!name) return;
    const color = active.color;
    if (edit) {
      await call("tag_update", { id: edit.id, name, color });
      setEdit(undefined);
    } else {
      await call("tag_create", { name, color });
      setDraft({ name: "", color });
    }
    await onReload();
    onNotify(text(edit ? "tagUpdated" : "tagCreated", { name }));
  });
  const remove = (tag: Tag) => void runBusy(async () => {
    await call("tag_delete", { id: tag.id });
    if (edit?.id === tag.id) setEdit(undefined);
    await onReload();
    onNotify(text("tagDeleted", { name: tag.name }));
  });

  const inputLabel = text(edit ? "editTagName" : "newTagName");
  const tagBadge = formatTagsSummary(tags.length, text);
  return <div className="settingsHubGroup">
    <div className="settingsCardHead settingsBtGroupHead">
      <h3 className="settingsHubGroupLabel">{text("tagsGroupLabel")}</h3>
      <span className={`settingsStateBadge tone-${tagBadge.tone}`}>{tagBadge.text}</span>
    </div>
    <details className="settingsFold settingsFlatHeaderFold" open={defaultOpen || undefined} data-focus-target="tags">
      <summary data-summary={tagBadge.text} data-summary-tone={tagBadge.tone}>
        <TagIcon size={14} aria-hidden="true" />
        <span>{text("tags", { count: tags.length })}</span>
      </summary>
      <div className="settingsCard settingsFlatCard settingsDataCard">
        <form className="tagCreateRow" onSubmit={event => { event.preventDefault(); save(); }}>
          <input ref={input} value={active.name} maxLength={48} disabled={busy} onChange={e => update({ name: e.target.value })}
            placeholder={inputLabel} aria-label={inputLabel} />
          <button type="submit" disabled={busy || !active.name.trim()}>{edit ? text("saveTag") : <><Plus />{text("add")}</>}</button>
          {edit && <button type="button" disabled={busy} onClick={() => setEdit(undefined)}>{text("cancelEdit")}</button>}
        </form>
        <TagColorPicker color={active.color} disabled={busy} onChange={color => update({ color })} />
        {tags.length > 0 ? <div className="tagManageList settingsCleanTagList">{tags.map(tag => <div key={tag.id} className="tagManageItem">
          <span><i className="tagDot" style={{ background: tag.color || "var(--blue)" }} />{tag.name}</span>
          <div className="iconGroup">
            <button type="button" className="icon" aria-label={text("editTag", { name: tag.name })} disabled={busy} onClick={() => {
              setEdit({ ...tag, color: /^#[0-9a-f]{6}$/i.test(tag.color) ? tag.color : DEFAULT_TAG_COLOR });
              input.current?.focus();
            }}><Pencil /></button>
            <button type="button" className="icon" aria-label={text("deleteTag", { name: tag.name })} disabled={busy} onClick={() => remove(tag)}><Trash2 /></button>
          </div>
        </div>)}</div> : <p className="muted settingsDataEmpty">{text("noTags")}</p>}
      </div>
    </details>
  </div>;
}
