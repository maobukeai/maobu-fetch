import { useSettingsPageText } from "./settings-sub-text";
import { useEffect, useState } from "react";
import { Globe2, Pencil, Plus, Trash2 } from "lucide-react";
import { call, message, type TaskDirPick } from "../bridge";
import { CustomSelect } from "../components/CustomSelect";
import { ToggleSwitch } from "../components/ToggleSwitch";
import { settingsText } from "../settings-text";
import { MOBILE_COMPLETION_OPTIONS, type MobileCompletionAction } from "../completion-action";
import { ALLOWED_CONNECTIONS } from "./category-templates-model";

interface DomainTemplate {
  id: string;
  name: string;
  domain_pattern: string;
  connections: number | null;
  speed_limit: number | null;
  headers?: Record<string, string>;
  save_dir_uri?: string;
  save_dir_label?: string;
  directory_authorized?: boolean;
  mobile_completion_action?: MobileCompletionAction | "";
  priority: number;
  enabled: boolean;
}

const COMPLETION_LABELS = { none: "noAction", open: "previewAction", export: "exportAction" } as const;

const blank: DomainTemplate = { id: "", name: "", domain_pattern: "", connections: null, speed_limit: null, priority: 0, enabled: true };

export function DomainTemplates({ onNotify }: { onNotify: (message: string) => void }) {
  const text = useSettingsPageText();
  const [items, setItems] = useState<DomainTemplate[]>();
  const [draft, setDraft] = useState<DomainTemplate>();
  const [deleting, setDeleting] = useState<DomainTemplate>();
  const [testUrl, setTestUrl] = useState("");
  const [result, setResult] = useState("");
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);

  async function reload() { setItems(await call<DomainTemplate[]>("domain_templates_list")); }
  useEffect(() => { void reload().catch(e => setError(message(e))); }, []);

  async function run(action: () => Promise<void>) {
    if (busy) return;
    setBusy(true); setError("");
    try { await action(); } catch (e) { setError(message(e)); } finally { setBusy(false); }
  }

  function patch<K extends keyof DomainTemplate>(key: K, value: DomainTemplate[K]) {
    setDraft(current => current ? { ...current, [key]: value } : current);
  }

  function patchHeader(name: string, value: string) {
    if (!draft) return;
    const headers = { ...draft.headers };
    if (value.trim()) headers[name] = value;
    else delete headers[name];
    patch("headers", headers);
  }

  const save = () => void run(async () => {
    if (!draft) return;
    await call("domain_template_save", draft);
    setDraft(undefined); setResult("");
    await reload();
    onNotify(text("domainSaved"));
  });

  const remove = () => void run(async () => {
    if (!deleting) return;
    await call("domain_template_delete", { id: deleting.id });
    setDeleting(undefined); setResult("");
    await reload();
    onNotify(text("domainDeleted"));
  });

  const test = () => void run(async () => {
    const checked = await call<{ matched: boolean; matched_template_name?: string }>("domain_template_test", { url: testUrl.trim() });
    setResult(checked.matched ? text("domainMatch", { name: checked.matched_template_name || text("unnamed") }) : text("domainMiss"));
  });

  const pickDirectory = () => void run(async () => {
    const picked = await call<TaskDirPick | null>("dir_pick_for_task");
    if (picked?.treeUri) setDraft(current => current && ({ ...current, save_dir_uri: picked.treeUri,
      save_dir_label: picked.label, directory_authorized: true }));
  });

  return <div className="subSectionCard domainTemplates catSection">
    <div className="catSecHead">
      <div><h3><Globe2 /> {text("domainTitle")}</h3><small className="subHint">{text("domainHint")}</small></div>
      <button type="button" className="miniBtn catMiniAdd" disabled={busy} onClick={() => setDraft(draft ? undefined : blank)}>{draft ? text("collapse") : <><Plus />{text("add")}</>}</button>
    </div>
    {draft && <div className="ruleForm catFormCard" aria-label={text("editDomain")}>
      <label className="field">{text("templateName")}<input maxLength={64} value={draft.name} onChange={e => patch("name", e.target.value)} /></label>
      <label className="field">{text("matchDomain")}<input autoCapitalize="none" spellCheck={false} placeholder={text("matchDomainExample")}
        value={draft.domain_pattern} onChange={e => patch("domain_pattern", e.target.value)} /></label>
      <div className="pair">
        <label className="field">{text("connectionLabel")}<CustomSelect
          value={draft.connections ?? ""}
          onChange={next => patch("connections", Number(next) || null)}
          options={[
            { value: "", label: text("useTaskSetting") },
            ...ALLOWED_CONNECTIONS.map(n => ({ value: n, label: text("connectionCount", { count: n }) })),
          ]}
        /></label>
        <label className="field">{text("speedLimit")}<input type="number" inputMode="numeric" min="0" value={draft.speed_limit === null ? "" : draft.speed_limit / 1024}
          placeholder={text("useTaskSetting")} onChange={e => patch("speed_limit", e.target.value ? Math.round(Number(e.target.value) * 1024) : null)} /></label>
      </div>
      <div className="pair">
        <label className="field">{text("matchOrder")}<input type="number" inputMode="numeric" min="-1000" max="1000" value={draft.priority}
          onChange={e => patch("priority", Number(e.target.value))} /><small>{text("matchOrderHint")}</small></label>
        <ToggleSwitch checked={draft.enabled} label={text("enableTemplate")} onChange={value => patch("enabled", value)} />
      </div>
      <div className="field" role="group" aria-label={text("domainDefaultFolder")}>
        <span>{text("defaultFolder")}</span>
        <small>{draft.save_dir_label || text("useGlobalFolder")}</small>
        {draft.save_dir_uri && draft.directory_authorized === false && <small className="badText">{text("folderPermissionLost")}</small>}
        <div className="tools">
          <button type="button" disabled={busy} onClick={pickDirectory}>{text("chooseTemplateFolder")}</button>
          {draft.save_dir_uri && <button type="button" disabled={busy} onClick={() => setDraft({ ...draft, save_dir_uri: "", save_dir_label: "" })}>{text("clearFolder")}</button>}
        </div>
      </div>
      <label className="field">{text("templateCompletion")}
        <CustomSelect
          ariaLabel={text("templateCompletion")}
          value={draft.mobile_completion_action ?? ""}
          onChange={next => patch("mobile_completion_action", next as MobileCompletionAction | "")}
          options={[
            { value: "", label: text("followGlobal") },
            ...MOBILE_COMPLETION_OPTIONS.map(action => ({ value: action.value, label: settingsText(COMPLETION_LABELS[action.value]) })),
          ]}
        />
        <small>{text("completionSingleFileHint")}</small>
      </label>
      <details className="settingsFold"><summary>{text("browserHeaders")}</summary>
        <label className="field">User-Agent<input autoCapitalize="none" value={draft.headers?.["User-Agent"] || ""} onChange={e => patchHeader("User-Agent", e.target.value)} /></label>
        <label className="field">Referer<input autoCapitalize="none" inputMode="url" value={draft.headers?.Referer || ""} onChange={e => patchHeader("Referer", e.target.value)} /></label>
      </details>
      <div className="pair"><button type="button" onClick={() => setDraft(undefined)}>{text("cancel")}</button>
        <button className="primary" type="button" disabled={busy || !draft.name.trim() || !draft.domain_pattern.trim()} onClick={save}>{text("saveDomain")}</button></div>
    </div>}
    {items === undefined ? (error ? <button type="button" onClick={() => void run(reload)}>{text("retryTemplates")}</button> : <p className="mutedSmall">{text("domainsLoading")}</p>)
      : items.length === 0 ? (
        <div className="subEmptyCard">
          <span className="subEmptyIcon"><Globe2 /></span>
          <p className="mutedSmall">{text("domainsEmpty")}</p>
        </div>
      ) : <div className="ruleList catCardList">{items.map(item => <div className={`ruleRow catRuleCard${item.enabled ? "" : " isDisabled"}`} key={item.id}>
        <span className={"catRuleIcon " + (item.directory_authorized === false ? "tileTone-bad" : "tileTone-blue")}><Globe2 /></span>
        <div className="ruleMeta"><div className="ruleTitle"><strong>{item.name}</strong><span className={"ruleBuiltin" + (item.enabled ? " catDirPill" : "")}>{item.enabled ? text("enabled") : text("disabled")}</span>{item.directory_authorized === false && <span className="ruleBuiltin catWarnPill">{text("folderReauthorize").replace(/^\s*·\s*/, "")}</span>}</div>
          <span className="rulePattern">{item.domain_pattern}{item.save_dir_label ? ` · ${item.save_dir_label}` : ""}</span>
        </div>
        <div className="ruleControls"><button type="button" className="icon catActBtn" aria-label={text("editDomainName", { name: item.name })} disabled={busy} onClick={() => setDraft(item)}><Pencil /></button>
          <button type="button" className="icon catActBtn catDelBtn" aria-label={text("deleteDomainName", { name: item.name })} disabled={busy} onClick={() => setDeleting(item)}><Trash2 /></button></div>
      </div>)}</div>}
    {deleting && <div className="confirmStrip" role="group" aria-label={text("confirmDeleteDomain")}>
      <span>{text("deleteDomainPrompt", { name: deleting.name })}</span><div className="tools"><button type="button" disabled={busy} onClick={() => setDeleting(undefined)}>{text("cancel")}</button>
        <button type="button" className="dangerCompact" disabled={busy} onClick={remove}>{text("confirmDelete")}</button></div>
    </div>}
    {!!items?.length && <div className="catTestCard">
      <label className="field">{text("testLink")}
        <div className="catTestRow">
          <input type="url" inputMode="url" autoCapitalize="none" value={testUrl} onChange={e => { setTestUrl(e.target.value); setResult(""); }} />
          <button type="button" className="primary catTestBtn" disabled={busy || !testUrl.trim()} onClick={test}>{text("testDomain")}</button>
        </div>
      </label>
      {result && <p className="catTestResult" role="status">{result}</p>}
    </div>}
    {error && <p className="error" role="alert">{error}</p>}
  </div>;
}
