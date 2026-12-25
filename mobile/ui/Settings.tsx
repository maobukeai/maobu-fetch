import { useEffect, useRef, useState, type RefObject } from "react";
import { RotateCcw, Save } from "lucide-react";
import {
  applyThemeMode, call, message,
  type DownloadDirConfig, type DownloadTask, type ExtractorStatus, type MobileAppSettings,
  type ProxyTestResult, type StorageInfo, type Tag, type ThemeMode,
} from "./bridge";
import type { AppInfo, AppUpdateCheckResult } from "./about/update-model";
import { buildSettingsSavePayload, bytes } from "./model";
import { loadQualityPreference, qualityLimit, saveQualityPreference } from "./media";
import type { CompletedHistoryPolicy } from "./completed-history";
import { normalizeMobileCompletionAction, type MobileCompletionAction } from "./completion-action";
import type { PortableMobilePrefs } from "./settings-sub/backupClientWorkspace";
import { SettingsIndexView } from "./settings-sub/SettingsIndexView";
import { SettingsHubSubPageView } from "./settings-sub/SettingsHubSubPages";
import { setMobileLocale, useMobileLocale, type MobileLocale } from "./locale";
import { cloneSettingsSnapshot, countSettingsChanges, type SettingsDraftSnapshot } from "./settings-dirty";
import { settingsText, useSettingsText } from "./settings-text";
import {
  formatHubAlertsSummary,
  formatHubDataSummary,
  formatHubDownloadsSummary,
  formatHubFolderSummary,
  formatHubNetworkSummary,
  getDirtySubPages,
  isHubSubPage,
  type SettingsFocusTarget,
  type SettingsHubSubPage,
  type SettingsSubPage,
} from "./settings-hub-model";
import "./settings-workbench.css";
import "./settings-hub.css";

export type { SettingsSubPage } from "./settings-hub-model";

export function Settings({
  version, themeMode, onThemeChange, tags, tasks = [], sessionsRevision = 0, onTagsReload, onSavedViewsReload, discardClipboard,
  appInfo, updateResult, subPage, onOpenSubPage, onOpenUpdateModal, onOpenLanDrop, onNotify, onReview,
  backupBackRef, online, metered, completedHistory, onCompletedHistorySave,
  searchOpen = false, onSearchOpenChange,
}: {
  version: string;
  themeMode: ThemeMode;
  onThemeChange: (mode: ThemeMode) => void;
  tags: Tag[];
  tasks?: DownloadTask[];
  sessionsRevision?: number;
  onTagsReload: () => Promise<void>;
  onSavedViewsReload?: () => Promise<void>;
  discardClipboard: () => void;
  appInfo?: AppInfo | null;
  updateResult?: AppUpdateCheckResult | null;
  subPage: SettingsSubPage | null;
  onOpenSubPage: (sub: SettingsSubPage | null, returnSub?: SettingsHubSubPage | null) => void;
  onOpenUpdateModal: (res: AppUpdateCheckResult) => void;
  onOpenLanDrop?: () => void;
  onNotify: (msg: string) => void;
  onReview?: () => void;
  backupBackRef?: RefObject<(() => boolean) | null>;
  online: boolean;
  metered: boolean;
  completedHistory: CompletedHistoryPolicy;
  onCompletedHistorySave: (policy: CompletedHistoryPolicy) => void;
  searchOpen?: boolean;
  onSearchOpenChange?: (open: boolean) => void;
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
  const [searchQuery, setSearchQuery] = useState("");
  const [focusTarget, setFocusTarget] = useState<SettingsFocusTarget | null>(null);
  const [storageExpanded, setStorageExpanded] = useState(false);
  const subScrollRef = useRef<HTMLDivElement>(null);
  const hubPageRef = useRef<HTMLElement>(null);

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
      setBaseline(cloneSettingsSnapshot({
        settings,
        clipboard: enabled,
        quality: q,
        defaultCompletion: nextCompletion,
        completedHistory,
        proxyPasswordInput: "",
        clearProxyPwd: false,
      }));
    }).catch(e => setError(message(e)));
  }, []);

  useEffect(() => {
    if (!searchOpen) setSearchQuery("");
  }, [searchOpen]);

  useEffect(() => {
    if (!focusTarget) return;
    const raf = requestAnimationFrame(() => {
      if (isHubSubPage(subPage)) {
        const root = subScrollRef.current;
        const el = root?.querySelector<HTMLElement>(`[data-focus-target="${focusTarget}"]`);
        if (el instanceof HTMLDetailsElement) el.open = true;
        el?.scrollIntoView?.({ block: "center", behavior: "auto" });
        return;
      }
      if (subPage === null && (focusTarget === "appearance" || focusTarget === "folder" || focusTarget === "storageCache")) {
        if (focusTarget === "folder" || focusTarget === "storageCache") {
          setStorageExpanded(true);
        }
        requestAnimationFrame(() => {
          const el = hubPageRef.current?.querySelector<HTMLElement>(`[data-focus-target="${focusTarget}"]`);
          el?.scrollIntoView?.({ block: "center", behavior: "auto" });
        });
        setFocusTarget(null);
      }
    });
    return () => cancelAnimationFrame(raf);
  }, [focusTarget, subPage, value]);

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
    } catch (e) { setError(message(e)); } finally { setTestingProxy(false); }
  }
  async function updateTrackers() {
    if (updatingTrackers || !value) return;
    setUpdatingTrackers(true); setError("");
    try {
      const oldTrackers = new Set((value.bt_extra_trackers || "").split("\n").map(line => line.trim()));
      const res = await call<{ count: number; trackers: string }>("bt_update_trackers", {
        subscribe_url: value.bt_tracker_subscribe_url?.trim() || undefined,
      });
      if (typeof res.trackers === "string") {
        setValue(current => {
          if (!current) return current;
          const added = res.trackers.split("\n").filter(line => line && !oldTrackers.has(line));
          return { ...current, bt_extra_trackers: [...new Set([...(current.bt_extra_trackers || "").split("\n"), ...added])].filter(Boolean).join("\n") };
        });
      }
      onNotify(text("trackersUpdated", { count: res.count }));
    } catch (e) { setError(message(e)); } finally { setUpdatingTrackers(false); }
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
  const reloadStorage = () => {
    void call<StorageInfo>("storage_info").then(setStorage).catch(e => setError(message(e)));
  };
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
      setBaseline(prev => cloneSettingsSnapshot({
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
  const resetDraft = () => {
    if (!baseline || busy) return;
    const restored = cloneSettingsSnapshot(baseline);
    setValue(restored.settings);
    setClipboard(restored.clipboard);
    setQuality(restored.quality);
    setDefaultCompletion(restored.defaultCompletion);
    setHistoryDraft(restored.completedHistory);
    setProxyPasswordInput("");
    setClearProxyPwd(false);
    setProxyResult(null);
    setError("");
    onNotify(text("changesReset"));
  };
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
      setBaseline(cloneSettingsSnapshot({
        settings: savedSettings,
        clipboard,
        quality,
        defaultCompletion,
        completedHistory: historyDraft,
        proxyPasswordInput: "",
        clearProxyPwd: false,
      }));
      onNotify(text("saved"));
    });
  };

  const availBytes = storage?.available_bytes ?? appInfo?.available_bytes ?? 0;
  const totalStorageBytes = storage ? storage.used_bytes + storage.available_bytes : 0;
  const usedStoragePct = totalStorageBytes > 0
    ? Math.min(100, Math.max(0, Math.round((storage!.used_bytes / totalStorageBytes) * 100)))
    : 0;
  const hasUpdate = Boolean(updateResult?.has_update && updateResult.latest);
  const currentDraft: SettingsDraftSnapshot | null = value ? {
    settings: value,
    clipboard,
    quality,
    defaultCompletion,
    completedHistory: historyDraft,
    proxyPasswordInput,
    clearProxyPwd,
  } : null;
  const unsavedCount = currentDraft ? countSettingsChanges(baseline, currentDraft) : 0;
  const dirtyPages = currentDraft ? getDirtySubPages(baseline, currentDraft) : {};

  // Dirty-only floating frosted Save Pill (hidden when clean so Settings stays quiet and uncluttered)
  const saveBar = value && unsavedCount > 0 ? (
    <div className="settingsSaveBar isDirty" role="region" aria-label={text("save")}>
      <span className="settingsSaveStatus isDirty">
        <i className="settingsDirtyDot" aria-hidden="true" />
        <span className="settingsDirtyBadge" aria-hidden="true">{unsavedCount}</span>
        <span className="settingsSaveStatusText">{text("unsavedCount", { count: unsavedCount })}</span>
      </span>
      <div className="settingsSaveActions">
        <button type="button" disabled={busy} className="settingsResetBtn" onClick={resetDraft}>
          <RotateCcw aria-hidden="true" /><span>{text("resetChanges")}</span>
        </button>
        <button type="button" disabled={busy} className="settingsSaveBtn primary isDirty" onClick={save}>
          <Save aria-hidden="true" /><span>{text("save")}</span>
        </button>
      </div>
    </div>
  ) : null;

  const openFromIndex = (target: SettingsSubPage | null, nextFocus?: SettingsFocusTarget | null, returnSub?: SettingsHubSubPage | null) => {
    setFocusTarget(nextFocus ?? null);
    setError("");
    if (target !== null) onOpenSubPage(target, returnSub ?? null);
  };

  if (isHubSubPage(subPage)) {
    return <SettingsHubSubPageView
      subPage={subPage}
      focusTarget={focusTarget}
      text={text}
      scrollRef={subScrollRef}
      onBack={() => { setFocusTarget(null); setError(""); onOpenSubPage(null, null); }}
      onOpenExternalSub={(target, returnSub) => { setFocusTarget(null); setError(""); onOpenSubPage(target, returnSub); }}
      onOpenLanDrop={onOpenLanDrop}
      tasks={tasks}
      sessionsRevision={sessionsRevision}
      value={value}
      patch={patch}
      busy={busy}
      runBusy={runBusy}
      error={error}
      setError={setError}
      language={language}
      online={online}
      metered={metered}
      clipboard={clipboard}
      onClipboardChange={setClipboard}
      quality={quality}
      onQualityChange={setQuality}
      defaultCompletion={defaultCompletion}
      onDefaultCompletionChange={setDefaultCompletion}
      updatingTrackers={updatingTrackers}
      onUpdateTrackers={() => void updateTrackers()}
      proxyPasswordInput={proxyPasswordInput}
      onProxyPasswordChange={next => { setProxyPasswordInput(next); setClearProxyPwd(false); }}
      clearProxyPwd={clearProxyPwd}
      onClearProxyPwd={() => { setClearProxyPwd(true); setProxyPasswordInput(""); }}
      testingProxy={testingProxy}
      onTestProxy={() => void testProxy()}
      proxyResult={proxyResult}
      extractor={extractor}
      confirmClear={confirmClear}
      onSetConfirmClear={setConfirmClear}
      onClearExtractor={clearExtractor}
      historyDraft={historyDraft}
      onHistoryChange={setHistoryDraft}
      tags={tags}
      onTagsReload={onTagsReload}
      onRefreshAfterRestore={refreshAfterRestore}
      onNotify={onNotify}
      onReview={onReview}
      backupBackRef={backupBackRef}
      saveBar={saveBar}
    />;
  }

  return <section ref={hubPageRef} className="settingsPage settingsHubPage" aria-label={text("settings")}>
    <SettingsIndexView
      text={text}
      version={version}
      hasUpdate={hasUpdate}
      updateResult={updateResult}
      onOpenUpdateModal={onOpenUpdateModal}
      onOpenSubPage={openFromIndex}
      onOpenLanDrop={onOpenLanDrop}
      themeMode={themeMode}
      onSelectTheme={m => void selectTheme(m)}
      language={language}
      onSelectLanguage={selectLanguage}
      busy={busy}
      storageExpanded={storageExpanded}
      onToggleStorage={() => setStorageExpanded(v => !v)}
      dir={dir}
      storage={storage}
      totalStorageBytes={totalStorageBytes}
      usedStoragePct={usedStoragePct}
      onPickDir={pickDownloadDir}
      onOpenDir={() => void call("dir_open").catch(e => setError(message(e)))}
      onResetDir={resetDownloadDir}
      onUpdateDirAutoSave={p => void updateDirAutoSave(p)}
      onStorageReload={reloadStorage}
      onNotify={onNotify}
      onReview={onReview}
      searchOpen={searchOpen}
      searchQuery={searchQuery}
      onSearchChange={setSearchQuery}
      onCloseSearch={() => { setSearchQuery(""); onSearchOpenChange?.(false); }}
      summaries={{
        storage: formatHubFolderSummary(dir, availBytes, text),
        downloads: formatHubDownloadsSummary(value, text),
        network: formatHubNetworkSummary(value, text),
        alerts: formatHubAlertsSummary(value, historyDraft, text),
        tools: text("hubToolsSummary"),
        data: formatHubDataSummary(tags.length, text),
      }}
      dirtyPages={dirtyPages}
      tagCount={tags.length}
    />
    {error && <p className="error" role="alert" style={{ margin: "0 12px 10px" }}>{error}</p>}
    {saveBar}
  </section>;
}
