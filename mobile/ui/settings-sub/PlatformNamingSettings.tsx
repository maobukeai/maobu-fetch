import { useSettingsPageText } from "./settings-sub-text";
import { useEffect, useState } from "react";
import { Pencil, Plus, Trash2 } from "lucide-react";
import type { PlatformNamingTemplate } from "../../../src/types";
import { call, message } from "../bridge";
import { CustomSelect } from "../components/CustomSelect";
import { ToggleSwitch } from "../components/ToggleSwitch";
import { settingsSiteLabel } from "./settings-site-label";

const NAMING_TOKENS = ["{title}", "{author}", "{date}", "{platform}", "{id}", "{channel}", "{bvid}"];

interface NamingSettings {
  platforms: { id: string; label: string }[];
  items: PlatformNamingTemplate[];
}

export function PlatformNamingSettings({ onNotify }: { onNotify: (message: string) => void }) {
  const text = useSettingsPageText();
  const [open, setOpen] = useState(false);
  const [data, setData] = useState<NamingSettings>();
  const [draft, setDraft] = useState<PlatformNamingTemplate>();
  const [deleting, setDeleting] = useState<PlatformNamingTemplate>();
  const [preview, setPreview] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");

  async function reload() { setData(await call<NamingSettings>("platform_naming_list")); }

  useEffect(() => {
    if (!open) return;
    void reload().catch(e => setError(message(e)));
  }, [open]);

  async function run(action: () => Promise<void>) {
    if (busy) return;
    setBusy(true); setError("");
    try { await action(); } catch (e) { setError(message(e)); } finally { setBusy(false); }
  }

  function edit(value?: PlatformNamingTemplate) {
    setDraft(value);
    setPreview("");
    setError("");
  }

  const save = () => void run(async () => {
    if (!draft) return;
    await call("platform_naming_save", draft);
    edit(); await reload(); onNotify(text("namingSaved"));
  });
  const test = () => void run(async () => {
    if (draft) setPreview(await call<string>("platform_naming_preview", { platform: draft.platform, template: draft.template }));
  });
  const remove = () => void run(async () => {
    if (!deleting) return;
    await call("platform_naming_delete", { id: deleting.id });
    setDeleting(undefined); await reload(); onNotify(text("namingDeleted"));
  });
  const valid = !!draft?.template.trim() && Array.from(draft.template.trim()).length <= 100;

  return <details className="subSectionCard settingsFold sessNamingFold" onToggle={event => setOpen(event.currentTarget.open)}>
    <summary>{text("namingTitle")}</summary>
    <p className="mutedSmall">{text("namingHint")}</p>
    {!data ? (error ? <button type="button" disabled={busy} onClick={() => void run(reload)}>{text("retryTemplates")}</button>
      : <p className="mutedSmall">{text("namingLoading")}</p>) : <>
      <div className="tools">
        <button type="button" className="catMiniAdd" disabled={busy || data.platforms.length === 0} onClick={() => edit({
          id: "", platform: data.platforms[0].id, template: "{title}", enabled: true, is_builtin: false,
        })}><Plus />{text("addNaming")}</button>
      </div>
      {draft && <div className="ruleForm sessNamingForm" aria-label={text("editNaming")}>
        <label className="field">{text("platform")}<CustomSelect
          ariaLabel={text("platform")}
          disabled={busy || draft.is_builtin}
          value={draft.platform}
          onChange={next => edit({ ...draft, platform: String(next) })}
          options={data.platforms.map(platform => ({ value: platform.id, label: settingsSiteLabel(platform.id, platform.label) }))}
        /></label>
        <label className="field">{text("namingTemplate")}<input aria-label={text("namingTemplate")} placeholder="{author}_{title}_{date}" value={draft.template}
          disabled={busy} spellCheck={false} autoCapitalize="none" onChange={e => edit({ ...draft, template: e.target.value })} />
          <div className="sessVarChips">
            {NAMING_TOKENS.map(token => (
              <button
                key={token}
                type="button"
                className="sessVarChip"
                disabled={busy}
                onClick={() => edit({ ...draft, template: draft.template ? `${draft.template}_${token}` : token })}
              >
                {token}
              </button>
            ))}
          </div>
          <small>{text("namingVariables", { variables: "{title} {author} {date} {platform} {id} {channel} {bvid}" })}</small>
        </label>
        <ToggleSwitch checked={draft.enabled} disabled={busy} label={text("enableNaming")} onChange={enabled => setDraft({ ...draft, enabled })} />
        <div className="tools">
          <button type="button" disabled={busy || !valid} onClick={test}>{text("previewFilename")}</button>
          <button type="button" disabled={busy} onClick={() => edit()}>{text("cancel")}</button>
          <button type="button" className="primary" disabled={busy || !valid} onClick={save}>{text("saveNaming")}</button>
        </div>
        {preview && <output className="hash sessPreviewOut" aria-label={text("filenamePreview")}>{preview}</output>}
      </div>}
      {!data.items.length && <p className="mutedSmall">{text("namingEmpty")}</p>}
      <div className="ruleList sessNamingList">{data.items.map(item => {
        const label = settingsSiteLabel(item.platform, data.platforms.find(platform => platform.id === item.platform)?.label ?? item.platform);
        return <div className="ruleRow" key={item.id}>
          <div className="ruleMeta">
            <div className="ruleTitle">
              <strong>{label}</strong>
              <span className={`sessionStatus ${item.enabled ? "loggedIn" : "guest"}`}>
                {item.enabled ? text("enabled") : text("disabled")}{item.is_builtin && text("builtinSuffix")}
              </span>
            </div>
            <span className="hash">{item.template}</span>
          </div>
          <div className="ruleControls">
            <button type="button" className="icon sessTrashBtn" aria-label={text("editNamingPlatform", { name: label })} disabled={busy} onClick={() => edit(item)}><Pencil /></button>
            {!item.is_builtin && <button type="button" className="icon sessTrashBtn" aria-label={text("deleteNamingPlatform", { name: label })} disabled={busy}
              onClick={() => setDeleting(item)}><Trash2 /></button>}
          </div>
        </div>;
      })}</div>
      {deleting && <div className="confirmStrip" role="group" aria-label={text("confirmDeleteNaming")}>
        <span className="hash">{deleting.template}</span>
        <div className="tools"><button type="button" disabled={busy} onClick={() => setDeleting(undefined)}>{text("cancel")}</button>
          <button type="button" className="dangerCompact" disabled={busy} onClick={remove}>{text("deleteTemplateConfirm")}</button></div>
      </div>}
    </>}
    {error && <p className="error" role="alert">{error}</p>}
  </details>;
}
