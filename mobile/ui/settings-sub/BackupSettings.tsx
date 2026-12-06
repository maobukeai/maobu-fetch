import { useSettingsText } from "../settings-text";
import { useCallback, useEffect, useState, type RefObject } from "react";
import { Download, ShieldCheck, Upload } from "lucide-react";
import { call, message } from "../bridge";
import { ToggleSwitch } from "../components/ToggleSwitch";
import { Sheet } from "../Sheet";
import { mergeClientWorkspace, snapshotClientWorkspace, type ClientWorkspace, type PortableMobilePrefs } from "./backupClientWorkspace";
import { formatBackupSummary } from "../settings-workbench";

type Preview = {
  has_settings: boolean; tag_count: number; task_count: number;
  skipped_tasks?: number; media_task_count?: number; magnet_task_count?: number;
  workspace_count?: number; recent_url_count?: number; has_mobile_prefs?: boolean;
};
type BackupFile = { name: string; content: string };
type PickedBackup = BackupFile & { preview?: Preview; password?: string };

export function BackupSettings({ onChanged, onNotify, onReview, backRef }: {
  onChanged: (settingsApplied: boolean, tagsImported: boolean, workspaceApplied: boolean, prefs?: PortableMobilePrefs) => Promise<void>;
  onNotify: (message: string) => void;
  onReview?: () => void;
  backRef?: RefObject<(() => boolean) | null>;
}) {
  const text = useSettingsText();
  const [picked, setPicked] = useState<PickedBackup>();
  const [includeSettings, setIncludeSettings] = useState(false);
  const [includeTags, setIncludeTags] = useState(false);
  const [includeTasks, setIncludeTasks] = useState(false);
  const [includeWorkspace, setIncludeWorkspace] = useState(false);
  const [includeMobilePrefs, setIncludeMobilePrefs] = useState(false);
  const [includeRecentUrls, setIncludeRecentUrls] = useState(false);
  const [protect, setProtect] = useState(false);
  const [exportRecentUrls, setExportRecentUrls] = useState(false);
  const [exportPassword, setExportPassword] = useState("");
  const [confirmPassword, setConfirmPassword] = useState("");
  const [importPassword, setImportPassword] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const exportPasswordConfirmed = [...exportPassword].length >= 8 && exportPassword === confirmPassword;

  async function run(action: () => Promise<void>) {
    if (busy) return;
    setBusy(true); setError("");
    try { await action(); } catch (e) { setError(message(e)); } finally { setBusy(false); }
  }

  const exportBackup = () => void run(async () => {
    if (protect && !exportPasswordConfirmed) return;
    const options = protect ? { password: exportPassword, include_recent_urls: exportRecentUrls,
      client_workspace: await snapshotClientWorkspace() } : {};
    const res = await call<{ json: string; task_count: number; skipped_tasks?: number; encrypted?: boolean }>("settings_export", options);
    if (protect && res.encrypted !== true) throw new Error(text("backupEncryptionFailed"));
    const saved = await call<{ saved?: boolean; name?: string } | null>("export_json_file", {
      filename: `maobu-backup-${new Date().toISOString().slice(0, 10)}${protect ? "-encrypted" : ""}.json`, content: res.json,
    });
    setExportPassword(""); setConfirmPassword("");
    if (saved?.saved) {
      const skipped = res.skipped_tasks ? text("skippedInline", { count: res.skipped_tasks }) : "";
      onNotify(text("backupExported", { name: saved.name || text("backupName"), count: res.task_count, skipped }));
    }
  });

  async function previewFile(file: BackupFile, password?: string) {
    const preview = await call<Preview & { requires_password?: boolean }>("settings_import_preview", {
      json: file.content, ...(password ? { password } : {}),
    });
    if (preview.requires_password) { setPicked({ ...file }); return; }
    setPicked({ ...file, preview, password });
    setIncludeSettings(preview.has_settings);
    setIncludeTags(preview.tag_count > 0);
    setIncludeTasks(preview.task_count > 0 && !preview.has_settings);
    setIncludeWorkspace(false); setIncludeMobilePrefs(false); setIncludeRecentUrls(false);
    setImportPassword("");
  }

  const selectBackup = () => void run(async () => {
    const file = await call<BackupFile | null>("pick_json_file");
    if (!file) return;
    onReview?.();
    setPicked(undefined); setImportPassword("");
    await previewFile(file);
  });

  const unlockBackup = () => void run(async () => {
    if (!picked || !importPassword) return;
    await previewFile(picked, importPassword);
  });

  const cancelImport = useCallback(() => { setPicked(undefined); setImportPassword(""); setError(""); }, []);
  const reviewOpen = Boolean(picked);
  useEffect(() => {
    if (!backRef || !reviewOpen) return;
    backRef.current = () => {
      if (!busy) cancelImport();
      return true;
    };
    return () => { backRef.current = null; };
  }, [backRef, reviewOpen, busy, cancelImport]);

  const restoreBackup = () => void run(async () => {
    if (!picked?.preview) return;
    const res = await call<{ settings_applied: boolean; tasks_imported: number; tags_imported: number; tasks_skipped: number;
      workspace_imported?: number; workspace_skipped?: number; recent_urls_imported?: number; recent_urls_skipped?: number;
      client_workspace?: ClientWorkspace }>(
      "settings_import", { json: picked.content, include_settings: includeSettings, include_tags: includeTags, include_tasks: includeTasks,
        ...(includeWorkspace ? { include_workspace: true } : {}), ...(includeMobilePrefs ? { include_mobile_prefs: true } : {}),
        ...(includeRecentUrls ? { include_recent_urls: true } : {}),
        ...(picked.password ? { password: picked.password } : {}) },
    );
    setPicked(undefined);
    const local = await mergeClientWorkspace(res.client_workspace);
    const skipped = res.tasks_skipped + (res.workspace_skipped ?? 0) + (res.recent_urls_skipped ?? 0) + local.skipped;
    const workspace = (res.workspace_imported ?? 0) + local.imported;
    const counts = [text("backupTaskCount", { count: res.tasks_imported }), text("backupTagCount", { count: res.tags_imported })];
    if (includeWorkspace) counts.push(text("backupWorkspaceCount", { count: workspace }));
    if (includeRecentUrls) counts.push(text("backupRecentCount", { count: res.recent_urls_imported ?? 0 }));
    onNotify(text("backupImported", {
      counts: counts.join(text("separator")), skipped: skipped ? text("skippedInline", { count: skipped }) : "",
    }));
    await onChanged(res.settings_applied, res.tags_imported > 0, Boolean(res.workspace_imported), local.prefs);
  });

  const preview = picked?.preview;
  const canRestore = includeSettings || includeTags || includeTasks || includeWorkspace || includeMobilePrefs || includeRecentUrls;
  const importFooter = <div className="tools">
    <button type="button" disabled={busy} onClick={cancelImport}>{text("cancel")}</button>
    {preview
      ? <button type="button" className="primary" disabled={busy || !canRestore} onClick={restoreBackup}>{text("confirmImport")}</button>
      : <button type="button" className="primary" disabled={busy || !importPassword} onClick={unlockBackup}>{text("unlockPreview")}</button>}
  </div>;

  const backupBadge = formatBackupSummary(protect, text);
  return <details className="settingsFold"><summary data-summary={backupBadge.text} data-summary-tone={backupBadge.tone}><ShieldCheck size={14} aria-hidden="true" /><span>{text("backup")}</span></summary>
    <p className="muted">{text("backupHint")}</p>
    <ToggleSwitch checked={protect} disabled={busy} label={text("backupProtect")}
      onChange={value => { setProtect(value); setExportPassword(""); setConfirmPassword(""); setExportRecentUrls(false); }} />
    {protect && <div className="pair">
      <label className="field">{text("backupPassword")}<input type="password" aria-label={text("backupPassword")} autoComplete="new-password" maxLength={1024} value={exportPassword}
        disabled={busy} onChange={e => setExportPassword(e.target.value)} /><small>{text("backupPasswordMin")}</small></label>
      <label className="field">{text("backupConfirmPassword")}<input type="password" aria-label={text("backupConfirmPassword")} autoComplete="new-password" maxLength={1024} value={confirmPassword}
        disabled={busy} onChange={e => setConfirmPassword(e.target.value)} />
        {!!confirmPassword && exportPassword !== confirmPassword && <small>{text("backupPasswordMismatch")}</small>}</label>
    </div>}
    {protect && <ToggleSwitch checked={exportRecentUrls} disabled={busy} label={text("backupRecent")}
      onChange={setExportRecentUrls} />}
    <div className="tools">
      <button type="button" disabled={busy || (protect && !exportPasswordConfirmed)} onClick={exportBackup}>
        <Download />{text(protect ? "exportEncrypted" : "exportPlain")}</button>
      <button type="button" disabled={busy} onClick={selectBackup}><Upload />{text("chooseBackup")}</button>
    </div>
    {error && !picked && <p className="error" role="alert">{error}</p>}
    {picked && <Sheet title={text(preview ? "importBackup" : "unlockBackup")} subtitle={picked.name}
      close={cancelImport} closeLabel={text("close")} dismissible={!busy} className="backupRestoreSheet" footer={importFooter}>
    {preview ? <div role="group" aria-label={text("selectImportItems")}>
      {preview.has_settings && <ToggleSwitch checked={includeSettings} disabled={busy} label={text("applyBackup")} onChange={setIncludeSettings} />}
      {preview.tag_count > 0 && <ToggleSwitch checked={includeTags} disabled={busy} label={text("importTags", { count: preview.tag_count })} onChange={setIncludeTags} />}
      {preview.task_count > 0 && <ToggleSwitch checked={includeTasks} disabled={busy} label={text("importTasks", { count: preview.task_count })}
        hint={text("importTasksHint")} onChange={setIncludeTasks} />}
      {!!preview.workspace_count && <ToggleSwitch checked={includeWorkspace} disabled={busy}
        label={text("mergeWorkspace", { count: preview.workspace_count })} hint={text("mergeWorkspaceHint")}
        onChange={setIncludeWorkspace} />}
      {preview.has_mobile_prefs && <ToggleSwitch checked={includeMobilePrefs} disabled={busy}
        label={text("restoreMobile")} hint={text("restoreMobileHint")} onChange={setIncludeMobilePrefs} />}
      {!!preview.recent_url_count && <ToggleSwitch checked={includeRecentUrls} disabled={busy}
        label={text("importRecent", { count: preview.recent_url_count })} hint={text("recentHistoryOnly")} onChange={setIncludeRecentUrls} />}
      {(!!preview.media_task_count || !!preview.magnet_task_count) && <div className="mutedSmall">
        {[
          preview.media_task_count ? text("mediaTaskCount", { count: preview.media_task_count }) : "",
          preview.magnet_task_count ? text("magnetTaskCount", { count: preview.magnet_task_count }) : "",
        ].filter(Boolean).join(text("separator"))}{text("fullStop")}
      </div>}
      {!!preview.skipped_tasks && <div className="mutedSmall">{text("backupSkipped", { count: preview.skipped_tasks })}</div>}
    </div> : <div role="group" aria-label={text("unlockBackup")}>
      <label className="field">{text("decryptPassword")}<input type="password" autoComplete="off" maxLength={1024}
        value={importPassword} disabled={busy} onChange={e => setImportPassword(e.target.value)} /></label>
    </div>}
    {error && <p className="error" role="alert">{error}</p>}
    </Sheet>}
  </details>;
}
