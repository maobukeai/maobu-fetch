import { useEffect, useState, type RefObject } from "react";
import {
  CalendarClock, FolderCog, FolderOpen, Info, KeyRound, Layers,
  QrCode, RotateCcw, Save, SlidersHorizontal, Wifi,
} from "lucide-react";
import {
  applyThemeMode, call, message,
  type DownloadDirConfig, type ExtractorStatus, type MobileAppSettings,
  type ProxyTestResult, type StorageInfo, type Tag, type ThemeMode,
} from "./bridge";
import type { AppInfo, AppUpdateCheckResult } from "./about/update-model";
import { buildSettingsSavePayload, bytes, SPEED_PRESETS } from "./model";
import { loadQualityPreference, qualityLimit, saveQualityPreference } from "./media";
import { ToggleSwitch } from "./components/ToggleSwitch";
import { SegmentedSlider } from "./components/SegmentedSlider";
import type { CompletedHistoryPolicy } from "./completed-history";
import { normalizeMobileCompletionAction, type MobileCompletionAction } from "./completion-action";
import { BtSettings, DefaultRetrySettings } from "./settings-sub/TransferSettings";
import { BackupSettings } from "./settings-sub/BackupSettings";
import { TaskListSettings } from "./settings-sub/TaskListSettings";
import { CompletedHistorySettings } from "./settings-sub/CompletedHistorySettings";
import { DefaultCompletionSettings } from "./settings-sub/DefaultCompletionSettings";
import type { PortableMobilePrefs } from "./settings-sub/backupClientWorkspace";
import { ScheduledBandwidthSettings } from "./settings-sub/ScheduledBandwidthSettings";
import { NotificationSettings } from "./settings-sub/NotificationSettings";
import { TagSettings } from "./settings-sub/TagSettings";
import { DownloadCacheSettings } from "./settings-sub/DownloadCacheSettings";
import { setMobileLocale, useMobileLocale, type MobileLocale } from "./locale";
import { countSettingsChanges, type SettingsDraftSnapshot } from "./settings-dirty";
import { settingsText, useSettingsText } from "./settings-text";

export type SettingsSubPage = "about" | "categories" | "sessions" | "rules" | "schedule";
const THEME_OPTIONS = [
  { value: "system", label: "themeSystem" },
  { value: "light", label: "themeLight" },
  { value: "dark", label: "themeDark" },
] as const;
const DIR_MODE_LABELS = { default_downloads: "dirPlatform", saf_tree: "dirCustom", app_internal: "dirPrivate" } as const;

export function Settings({
  version, themeMode, onThemeChange, tags, onTagsReload, onSavedViewsReload, discardClipboard,
  appInfo, updateResult, onOpenSubPage, onOpenUpdateModal, onOpenLanDrop, onNotify, onReview, backupBackRef, online, metered,
  completedHistory, onCompletedHistorySave,
}: {
  version: string; themeMode: ThemeMode; onThemeChange: (mode: ThemeMode) => void;
  tags: Tag[]; onTagsReload: () => Promise<void>; onSavedViewsReload?: () => Promise<void>; discardClipboard: () => void;
  appInfo?: AppInfo | null; updateResult?: AppUpdateCheckResult | null;
  onOpenSubPage: (sub: SettingsSubPage) => void; onOpenUpdateModal: (res: AppUpdateCheckResult) => void;
  onOpenLanDrop?: () => void; onNotify: (msg: string) => void;
  onReview?: () => void; backupBackRef?: RefObject<(() => boolean) | null>;
  online: boolean; metered: boolean;
  completedHistory: CompletedHistoryPolicy; onCompletedHistorySave: (policy: CompletedHistoryPolicy) => void;
}) {
  const text = useSettingsText();
  const language = useMobileLocale();
  const [value, setValue] = useState<MobileAppSettings>();
  const [historyDraft, setHistoryDraft] = useState(completedHistory);
  const [defaultCompletion, setDefaultCompletion] = useState<MobileCompletionAction>();
  const [dir, setDir] = useState<DownloadDirConfig>({
    mode: "default_downloads", label: "Download/MaobuFetch", treeUri: "",
    autoSaveOnComplete: true, autoCategorySubfolder: false,
  });
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);
  const [clipboard, setClipboard] = useState(true);
  const [quality, setQuality] = useState(qualityLimit);
  const [extractor, setExtractor] = useState<ExtractorStatus | null>(null);
  const [storage, setStorage] = useState<StorageInfo | null>(null);
  const [confirmClear, setConfirmClear] = useState(false);
  const [proxyResult, setProxyResult] = useState<ProxyTestResult | null>(null);
  const [proxyPasswordInput, setProxyPasswordInput] = useState("");
  const [clearProxyPwd, setClearProxyPwd] = useState(false);
  const [testingProxy, setTestingProxy] = useState(false);
  const [updatingTrackers, setUpdatingTrackers] = useState(false);
  const [baseline, setBaseline] = useState<SettingsDraftSnapshot | null>(null);

  useEffect(() => {
    Promise.all([
      call<MobileAppSettings>("settings_get"),
      call<boolean>("clipboard_enabled"),
      loadQualityPreference(),
      call<PortableMobilePrefs>("mobile_prefs_get").catch(() => null),
      call<DownloadDirConfig>("dir_get").catch(() => null),
      call<ExtractorStatus>("extractor_status").catch(() => null),
      call<StorageInfo>("storage_info").catch(() => null),
    ]).then(([settings, enabled, q, prefs, dirCfg, ext, store]) => {
      const nextCompletion = prefs ? normalizeMobileCompletionAction(prefs.default_completion_action) : undefined;
      setValue(settings); setClipboard(enabled); setQuality(q);
      if (prefs) setDefaultCompletion(nextCompletion);
      if (dirCfg && typeof dirCfg.label === "string") setDir(dirCfg);
      if (ext && typeof ext.installed === "boolean") setExtractor(ext);
      if (store && typeof store.available_bytes === "number") setStorage(store);
      setBaseline({
        settings,
        clipboard: enabled,
        quality: q,
        defaultCompletion: nextCompletion,
        completedHistory,
        proxyPasswordInput: "",
        clearProxyPwd: false,
      });
    }).catch(e => setError(message(e)));
  }, []);

  function patch<K extends keyof MobileAppSettings>(k: K, v: MobileAppSettings[K]) { setValue(s => ({ ...s, [k]: v })); }
  async function selectTheme(mode: ThemeMode) {
    applyThemeMode(mode); onThemeChange(mode);
    await call("mobile_prefs_set", { theme_mode: mode }).catch(() => {});
  }
  async function runBusy(fn: () => Promise<void>) {
    if (busy) return;
    setBusy(true); setError("");
    try { await fn(); } catch (e) { setError(message(e)); } finally { setBusy(false); }
  }
  function selectLanguage(next: MobileLocale) {
    if (next === language) return;
    void runBusy(async () => {
      await call("settings_save", { language: next });
      setMobileLocale(next);
      onNotify(settingsText("languageSaved"));
    });
  }
  async function updateDirAutoSave(patchDir: Partial<Pick<DownloadDirConfig, "autoSaveOnComplete" | "autoCategorySubfolder">>) {
    const prev = dir;
    setDir({ ...dir, ...patchDir });
    try { const res = await call<DownloadDirConfig>("dir_set_auto_save", patchDir); if (res?.label) setDir(res); }
    catch (e) { setDir(prev); setError(message(e)); }
  }
  async function testProxy() {
    if (testingProxy || value?.proxy_mode !== "manual") return;
    setTestingProxy(true); setProxyResult(null); setError("");
    try {
      setProxyResult(await call<ProxyTestResult>("proxy_test", {
        proxy_url: value.proxy_url || "",
        username: value.proxy_username || "",
        password: proxyPasswordInput,
        use_saved_password: !clearProxyPwd && !proxyPasswordInput,
      }));
    }
    catch (e) { setError(message(e)); } finally { setTestingProxy(false); }
  }
  async function updateTrackers() {
    if (updatingTrackers || !value) return;
    setUpdatingTrackers(true); setError("");
    try {
      const oldTrackers = new Set((value.bt_extra_trackers || "").split("\n").map(line => line.trim()));
      const res = await call<{ count: number; trackers: string }>("bt_update_trackers", { subscribe_url: value.bt_tracker_subscribe_url?.trim() || undefined });
      if (typeof res.trackers === "string") {
        setValue(current => {
          if (!current) return current;
          const added = res.trackers.split("\n").filter(line => line && !oldTrackers.has(line));
          return { ...current, bt_extra_trackers: [...new Set([...(current.bt_extra_trackers || "").split("\n"), ...added])].filter(Boolean).join("\n") };
        });
      }
      onNotify(text("trackersUpdated", { count: res.count }));
    }
    catch (e) { setError(message(e)); } finally { setUpdatingTrackers(false); }
  }

  const pickDownloadDir = () => void runBusy(async () => {
    const res = await call<DownloadDirConfig>("dir_pick");
    if (res && !res.cancelled && res.label) { setDir(res); onNotify(text("folderChanged", { folder: res.label })); }
  });
  const resetDownloadDir = () => void runBusy(async () => {
    const res = await call<DownloadDirConfig>("dir_reset");
    if (res?.label) setDir(res);
    onNotify(text("folderRestored"));
  });
  async function refreshAfterRestore(settingsApplied: boolean, tagsImported: boolean, workspaceApplied: boolean, prefs?: PortableMobilePrefs) {
    let nextQuality = quality;
    let nextCompletion = defaultCompletion;
    let nextClipboard = clipboard;
    let nextSettings = value;
    if (prefs?.theme_mode !== undefined) { applyThemeMode(prefs.theme_mode); onThemeChange(prefs.theme_mode); }
    if (prefs?.media_quality_max !== undefined) { nextQuality = await loadQualityPreference(); setQuality(nextQuality); }
    if (prefs?.default_completion_action !== undefined) { nextCompletion = prefs.default_completion_action; setDefaultCompletion(nextCompletion); }
    if (prefs?.clipboard_enabled !== undefined) {
      nextClipboard = prefs.clipboard_enabled;
      setClipboard(nextClipboard);
      if (!nextClipboard) discardClipboard();
    }
    if (settingsApplied) { nextSettings = await call<MobileAppSettings>("settings_get"); setValue(nextSettings); }
    if (tagsImported) await onTagsReload();
    if (workspaceApplied) await onSavedViewsReload?.();
    if (nextSettings) {
      setBaseline(prev => ({
        settings: nextSettings!,
        clipboard: nextClipboard,
        quality: nextQuality,
        defaultCompletion: nextCompletion,
        completedHistory: prev?.completedHistory ?? historyDraft,
        proxyPasswordInput: "",
        clearProxyPwd: false,
      }));
    }
  }
  const clearExtractor = () => void runBusy(async () => {
    const res = await call<{ cleared_bytes?: number }>("extractor_clear");
    setExtractor({ installed: false, version: "", size_bytes: 0, total_bytes: 0 }); setConfirmClear(false);
    onNotify(res?.cleared_bytes ? text("cacheClearedSize", { size: bytes(res.cleared_bytes) }) : text("cacheCleared"));
  });
  const save = () => {
    if (!value) return;
    void runBusy(async () => {
      await call("settings_save", buildSettingsSavePayload(value, proxyPasswordInput, clearProxyPwd));
      const savedSettings: MobileAppSettings = proxyPasswordInput
        ? { ...value, proxy_has_password: true }
        : clearProxyPwd
          ? { ...value, proxy_has_password: false }
          : value;
      if (proxyPasswordInput) { patch("proxy_has_password", true); setProxyPasswordInput(""); setClearProxyPwd(false); }
      else if (clearProxyPwd) { patch("proxy_has_password", false); setClearProxyPwd(false); }
      await call("clipboard_enabled", { value: clipboard });
      if (!clipboard) discardClipboard();
      await saveQualityPreference(quality);
      if (defaultCompletion !== undefined) {
        await call("mobile_prefs_set", { default_completion_action: defaultCompletion });
      }
      onCompletedHistorySave(historyDraft);
      setBaseline({
        settings: savedSettings,
        clipboard,
        quality,
        defaultCompletion,
        completedHistory: historyDraft,
        proxyPasswordInput: "",
        clearProxyPwd: false,
      });
      onNotify(text("saved"));
    });
  };

  const completedTotal = appInfo?.completed_tasks ?? 0;
  const downloadedTotal = appInfo?.total_downloaded_bytes ?? 0;
  const availBytes = storage?.available_bytes ?? appInfo?.available_bytes ?? 0;
  const totalStorageBytes = storage ? storage.used_bytes + storage.available_bytes : 0;
  const usedStoragePct = totalStorageBytes > 0
    ? Math.min(100, Math.max(0, Math.round((storage!.used_bytes / totalStorageBytes) * 100)))
    : 0;
  const hasUpdate = Boolean(updateResult?.has_update && updateResult.latest);
  const unsavedCount = value ? countSettingsChanges(baseline, {
    settings: value,
    clipboard,
    quality,
    defaultCompletion,
    completedHistory: historyDraft,
    proxyPasswordInput,
    clearProxyPwd,
  }) : 0;
  const navRows = [
    { key: "about", tone: "tileTone-blue", icon: <Info />, title: text("about"), hint: text("aboutHint"),
      meta: hasUpdate ? <span className="updateTag">v{updateResult!.latest!.version}</span> : version ? `v${version}` : null,
      onClick: () => onOpenSubPage("about") },
    { key: "categories", tone: "tileTone-indigo", icon: <Layers />, title: text("categories"), hint: text("categoriesHint"),
      meta: null, onClick: () => onOpenSubPage("categories") },
    { key: "sessions", tone: "tileTone-amber", icon: <KeyRound />, title: text("sessions"), hint: text("sessionsHint"),
      meta: null, onClick: () => onOpenSubPage("sessions") },
    { key: "rules", tone: "tileTone-ok", icon: <SlidersHorizontal />, title: text("rules"), hint: text("rulesHint"),
      meta: null, onClick: () => onOpenSubPage("rules") },
    { key: "schedule", tone: "tileTone-soft", icon: <CalendarClock />, title: text("schedule"), hint: text("scheduleHint"),
      meta: null, onClick: () => onOpenSubPage("schedule") },
    ...(onOpenLanDrop ? [{ key: "lan", tone: "tileTone-blue", icon: <QrCode />, title: text("lan"), hint: text("lanHint"),
      meta: null, onClick: onOpenLanDrop }] : []),
  ];

  return <section className="settingsPage" aria-label={text("settings")}>
    <div className="settingsBody">
      {hasUpdate && updateResult && <div className="aboutUpdateBanner" role="status">
        <div className="aboutUpdateBannerText"><strong>{text("versionReady", { version: updateResult.latest!.version })}</strong><small>{text("reviewUpdate")}</small></div>
        <button type="button" onClick={() => onOpenUpdateModal(updateResult)}>{text("viewUpdate")}</button>
      </div>}

      <div className="settingsCard settingsDashCard" aria-label={text("saveFolder")}>
        <div className="between">
          <div className="dirCardHead"><span className="settingsNavIcon tileTone-blue"><FolderCog /></span>
            <div><h3>{text("saveFolder")}</h3><small className="subHint">{text(DIR_MODE_LABELS[dir.mode] ?? "dirPlatform")}</small></div></div>
          <span className="aboutPill aboutPillAccent">{text(dir.mode === "saf_tree" ? "custom" : "default")}</span>
        </div>
        <div className="dirPathBox"><span className="dirPathText">{dir.label || "Download/MaobuFetch"}</span></div>
        {storage && totalStorageBytes > 0 && <div className="settingsStorageBar" aria-hidden="true">
          <i style={{ width: `${usedStoragePct}%` }} />
        </div>}
        {(appInfo || storage) && <div className="statsSummary" aria-label={text("stats")}>
          <div className="statCard"><small>{text("completedTotal")}</small><strong className="num">{text("completedCount", { count: completedTotal })}</strong></div>
          <div className="statCard"><small>{text("downloadedTotal")}</small><strong className="num">{bytes(downloadedTotal)}</strong></div>
          <div className="statCard"><small>{text("available")}</small><strong className="num">{availBytes > 0 ? bytes(availBytes) : "—"}</strong></div>
        </div>}
        <div className="tools">
          <button type="button" className="primary compactPrimary" disabled={busy} onClick={pickDownloadDir}><FolderOpen />{text("changeFolder")}</button>
          <button type="button" disabled={busy} onClick={() => void call("dir_open").catch(e => setError(message(e)))}>{text("openFolder")}</button>
          {dir.mode !== "default_downloads" && <button type="button" disabled={busy} onClick={resetDownloadDir}><RotateCcw />{text("resetFolder")}</button>}
        </div>
        <ToggleSwitch checked={dir.autoSaveOnComplete} disabled={busy} label={text("autoSave")}
          hint={text("autoSaveHint")} onChange={v => void updateDirAutoSave({ autoSaveOnComplete: v })} />
        <ToggleSwitch checked={dir.autoCategorySubfolder} disabled={busy || !dir.autoSaveOnComplete} label={text("autoCategory")}
          hint={text("autoCategoryHint")} onChange={v => void updateDirAutoSave({ autoCategorySubfolder: v })} />
      </div>

      <div className="settingsNavList settingsTileGrid" aria-label={text("tools")}>
        {navRows.map(row => <button key={row.key} type="button" className="settingsNavRow settingsToolTile" onClick={row.onClick}>
          <span className={`settingsNavIcon ${row.tone}`}>{row.icon}</span>
          <span className="settingsNavText">
            <strong>{row.title}</strong>
            <small className="subHint">{row.meta ?? row.hint}</small>
          </span>
        </button>)}
      </div>

    {value ? <>
      <div className="settingsCard">
        <h3>{text("appearance")}</h3>
        <SegmentedSlider options={THEME_OPTIONS.map(option => ({ ...option, label: text(option.label) }))}
          value={themeMode} onChange={m => void selectTheme(m)} variant="pill" role="radiogroup" ariaLabel={text("theme")} />
        <label className="field">{text("language")}
          <select aria-label={text("language")} value={language} disabled={busy} onChange={e => selectLanguage(e.target.value === "en" ? "en" : "zh-CN")}>
            <option value="zh-CN">{text("languageChinese")}</option>
            <option value="en">{text("languageEnglish")}</option>
          </select>
        </label>
      </div>

      <div className="settingsCard">
        <h3>{text("downloads")}</h3>
        <ToggleSwitch checked={value.metered_auto_pause !== false} label={text("meteredPause")}
          hint={text(online ? (metered ? "currentMetered" : "currentUnmetered") : "offline")} onChange={v => patch("metered_auto_pause", v)} />
        <ToggleSwitch checked={clipboard} label={text("clipboard")} onChange={setClipboard} />
        <ToggleSwitch checked={value.low_memory_mode === true} label={text("lowMemory")} hint={text("lowMemoryHint")} onChange={v => patch("low_memory_mode", v)} />
        <ToggleSwitch checked={value.verify_after_download === true} label={text("verify")} hint={text("verifyHint")} onChange={v => patch("verify_after_download", v)} />
        <ToggleSwitch checked={value.live_remux_mp4 !== false} label={text("remux")}
          hint={text("remuxHint")} onChange={v => patch("live_remux_mp4", v)} />
        <label className="field">{text("quality")}<select value={quality} onChange={e => setQuality(+e.target.value)}>
          <option value="0">{text("bestQuality")}</option>{[2160, 1440, 1080, 720, 480, 360].map(q => <option key={q} value={q}>{text("preferQuality", { size: q })}</option>)}</select></label>
        <label className="field">{text("mediaOpen")}
          <select aria-label={text("mediaOpen")} value={value.open_file_action === "system" ? "system" : "builtin"} disabled={busy}
            onChange={e => patch("open_file_action", e.target.value === "system" ? "system" : "builtin")}>
            <option value="builtin">{text("mediaBuiltIn")}</option><option value="system">{text("mediaSystem")}</option>
          </select>
        </label>
        <div className="pair">
          <label className="field">{text("concurrency")}<select value={value.concurrent_downloads} onChange={e => patch("concurrent_downloads", +e.target.value)}>
            {Array.from({ length: 16 }, (_, index) => index + 1).map(n => <option value={n} key={n}>{text("taskCount", { count: n })}</option>)}</select></label>
          <label className="field">{text("perTaskConnections")}<select value={value.connections_per_download} onChange={e => patch("connections_per_download", +e.target.value)}>
            {[1, 2, 4, 8, 16, 32].map(n => <option value={n} key={n}>{text("connectionCount", { count: n })}</option>)}</select></label>
        </div>
        <label className="field">{text("globalSpeedUnit")}<input aria-label={text("globalSpeed")} type="number" min="0" value={value.speed_limit_kbps}
          onChange={e => patch("speed_limit_kbps", Math.max(0, +e.target.value))} /><small>{text("unlimitedHint")}</small></label>
        <div className="presetRow" role="group" aria-label={text("speedPresets")}>
          {SPEED_PRESETS.map(p => <button key={p.kbps} type="button"
            className={"speedPresetBtn" + ((value.speed_limit_kbps ?? 0) === p.kbps ? " active" : "")}
            aria-pressed={(value.speed_limit_kbps ?? 0) === p.kbps}
            onClick={() => patch("speed_limit_kbps", p.kbps)}>{p.kbps === 0 ? text("unlimited") : p.label}</button>)}
        </div>
        <ScheduledBandwidthSettings value={value.scheduled_limit} onChange={schedule => patch("scheduled_limit", schedule)} />
        <label className="field">{text("collision")}<select value={value.default_collision_policy}
          onChange={e => patch("default_collision_policy", e.target.value as MobileAppSettings["default_collision_policy"])}>
          <option value="rename">{text("rename")}</option><option value="skip">{text("skip")}</option><option value="overwrite">{text("overwrite")}</option></select></label>
        <DefaultCompletionSettings value={defaultCompletion ?? "none"} disabled={busy || defaultCompletion === undefined}
          onChange={setDefaultCompletion} />
      </div>

      <NotificationSettings value={value} patch={patch} />
      <CompletedHistorySettings policy={historyDraft} onChange={setHistoryDraft} />
      <BtSettings value={value} patch={patch} updating={updatingTrackers} onUpdate={() => void updateTrackers()} />
      <DefaultRetrySettings value={value} patch={patch} />

      <details className="settingsFold"><summary>{text("proxy")}</summary>
        <label className="field">{text("downloadProxy")}<select value={value.proxy_mode || "system"} onChange={e => patch("proxy_mode", e.target.value as MobileAppSettings["proxy_mode"])}>
          <option value="system">{text("themeSystem")}</option><option value="none">{text("direct")}</option><option value="manual">{text("manualProxy")}</option></select></label>
        {value.proxy_mode === "manual" && <>
          <label className="field">{text("proxyAddress")}<input autoCapitalize="none" placeholder={text("proxyUrl")}
            value={value.proxy_url || ""} onChange={e => patch("proxy_url", e.target.value.trim())} /></label>
          <div className="pair">
            <label className="field">{text("proxyUser")}<input autoCapitalize="none" placeholder={text("optional")}
              value={value.proxy_username || ""} onChange={e => patch("proxy_username", e.target.value)} /></label>
            <label className="field">{text("proxyPassword")}<input type="password" autoComplete="new-password"
              placeholder={text(value.proxy_has_password && !clearProxyPwd ? "passwordStored" : "passwordOptional")}
              value={proxyPasswordInput} onChange={e => { setProxyPasswordInput(e.target.value); setClearProxyPwd(false); }} /></label>
          </div>
          {value.proxy_has_password && !clearProxyPwd && (
            <button type="button" className="textBtn compactBtn" onClick={() => { setClearProxyPwd(true); setProxyPasswordInput(""); }}>{text("clearPassword")}</button>
          )}
        </>}
        {value.proxy_mode === "manual" && <div className="tools"><button type="button" disabled={testingProxy || !value.proxy_url?.trim()} onClick={() => void testProxy()}><Wifi />{text(testingProxy ? "testingProxy" : "testProxy")}</button></div>}
        {proxyResult && <p className={proxyResult.success ? "notice" : "error"}>
          {proxyResult.success ? <>{text("proxyConnected", { ms: proxyResult.latency_ms })}{proxyResult.exit_ip && text("proxyExit", { ip: proxyResult.exit_ip })}</>
            : text("proxyFailed", { error: proxyResult.error || text("timeout") })}</p>}
      </details>

      <details className="settingsFold"><summary>{text("extractor")}</summary>
        <div className="extractorRow">
          <div><strong>{text("extractor")}</strong>
            <small className="subHint">{extractor?.installed ? text("extractorInstalled", { version: extractor.version, size: bytes(extractor.total_bytes || extractor.size_bytes) })
              : text("extractorMissing")}</small></div>
          {extractor?.installed && (!confirmClear
            ? <button type="button" disabled={busy} onClick={() => setConfirmClear(true)}>{text("clearCache")}</button>
            : <div className="tools"><button type="button" disabled={busy} onClick={() => setConfirmClear(false)}>{text("cancel")}</button>
                <button type="button" className="dangerCompact" disabled={busy} onClick={clearExtractor}>{text("confirmClear")}</button></div>)}
        </div>
        <button type="button" className="textBtn compactBtn" onClick={() => onOpenSubPage("about")}>{text("supportMatrix")}</button>
      </details>

      <TagSettings tags={tags} busy={busy} runBusy={runBusy} onReload={onTagsReload} onNotify={onNotify} />

      <TaskListSettings onNotify={onNotify} onReview={onReview} backRef={backupBackRef} />
      <BackupSettings onChanged={refreshAfterRestore} onNotify={onNotify} onReview={onReview} backRef={backupBackRef} />

      <div className="settingsCard">
        <h3>{text("storage")}</h3>
        {storage && <p className="storageMeta">{text("storageSummary", { used: bytes(storage.used_bytes), files: storage.file_count, available: bytes(storage.available_bytes) })}</p>}
        <DownloadCacheSettings disabled={busy} onNotify={onNotify} onReview={onReview}
          onCleared={() => { void call<StorageInfo>("storage_info").then(setStorage).catch(e => setError(message(e))); }} />
      </div>
    </> : !error && <p className="empty">{text("loading")}</p>}
    {error && <p className="error" role="alert">{error}</p>}
    </div>
    {value && <div className="settingsSaveBar" role="region" aria-label={text("save")}>
      <span className={"settingsSaveStatus" + (unsavedCount > 0 ? " isDirty" : "")}>
        {unsavedCount > 0 && <i className="settingsDirtyDot" aria-hidden="true" />}
        <span>{unsavedCount > 0 ? text("unsavedCount", { count: unsavedCount }) : text("settingsSynced")}</span>
      </span>
      <button type="button" disabled={busy} className={"settingsSaveBtn" + (unsavedCount > 0 ? " primary isDirty" : "")} onClick={save}>
        <Save /><span>{text("save")}</span>
      </button>
    </div>}
  </section>;
}
