import { useCallback, useEffect, useLayoutEffect, useRef, useState, type ReactNode, type RefObject } from "react";
import {
  Archive, Bell, CalendarClock, ChevronRight, FolderCog, FolderOpen, Globe, Info,
  KeyRound, Layers, QrCode, RotateCcw, Save, Search, SlidersHorizontal, Wifi, X,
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
import { cloneSettingsSnapshot, countSettingsChanges, type SettingsDraftSnapshot } from "./settings-dirty";
import { settingsText, useSettingsText } from "./settings-text";
import {
  SETTINGS_CATEGORIES,
  formatExtractorSummary,
  formatProxySummary,
  getVisibleBlockIds,
  isBlockVisible,
  normalizeSearchTokens,
  shouldShowGroupHeader,
  type SettingsBlockId,
  type SettingsCategoryId,
  type SettingsGroupId,
  type SettingsTextKey,
  type SettingsTranslator,
} from "./settings-workbench";
import "./settings-workbench.css";

export type SettingsSubPage = "about" | "categories" | "sessions" | "rules" | "schedule";

const THEME_OPTIONS = [
  { value: "system", label: "themeSystem" },
  { value: "light", label: "themeLight" },
  { value: "dark", label: "themeDark" },
] as const;

const DIR_MODE_LABELS = {
  default_downloads: "dirPlatform",
  saf_tree: "dirCustom",
  app_internal: "dirPrivate",
} as const;

const GROUP_META: Record<SettingsGroupId, { labelKey: SettingsTextKey; icon: ReactNode }> = {
  storageTools: { labelKey: "groupStorageTools", icon: <FolderCog aria-hidden="true" /> },
  appearanceDownloads: { labelKey: "groupAppearanceDownloads", icon: <SlidersHorizontal aria-hidden="true" /> },
  networkBt: { labelKey: "groupNetworkBt", icon: <Globe aria-hidden="true" /> },
  alertsArchive: { labelKey: "groupAlertsArchive", icon: <Bell aria-hidden="true" /> },
  tagsBackup: { labelKey: "groupTagsBackup", icon: <Archive aria-hidden="true" /> },
};

function SectionHeading({
  groupId, visible, text,
}: {
  groupId: SettingsGroupId;
  visible: boolean;
  text: SettingsTranslator;
}) {
  if (!visible) return null;
  const meta = GROUP_META[groupId];
  return <div className="settingsSectionHeader" role="heading" aria-level={2}>
    {meta.icon}
    <span>{text(meta.labelKey)}</span>
  </div>;
}

function SettingsWorkbenchBar({
  searchQuery, onSearchChange, activeCategory, onCategoryChange, matchCount, hasSearch, text,
}: {
  searchQuery: string;
  onSearchChange: (next: string) => void;
  activeCategory: SettingsCategoryId;
  onCategoryChange: (next: SettingsCategoryId) => void;
  matchCount: number;
  hasSearch: boolean;
  text: SettingsTranslator;
}) {
  const stripRef = useRef<HTMLDivElement>(null);
  const trackRef = useRef<HTMLDivElement>(null);
  const pillRefs = useRef<Map<SettingsCategoryId, HTMLButtonElement>>(new Map());
  const [slider, setSlider] = useState({ left: 0, width: 0, ready: false });
  const [isAnimated, setIsAnimated] = useState(false);

  const measure = useCallback(() => {
    const activeBtn = pillRefs.current.get(activeCategory);
    if (!activeBtn) return;
    const left = activeBtn.offsetLeft;
    const width = activeBtn.offsetWidth;
    if (width <= 0) return;
    setSlider(prev => (
      prev.ready && Math.abs(prev.left - left) < 0.5 && Math.abs(prev.width - width) < 0.5
        ? prev
        : { left, width, ready: true }
    ));
  }, [activeCategory]);

  useLayoutEffect(() => {
    measure();
  }, [measure, text, hasSearch]);

  useEffect(() => {
    if (!slider.ready || isAnimated) return;
    const raf = requestAnimationFrame(() => setIsAnimated(true));
    return () => cancelAnimationFrame(raf);
  }, [slider.ready, isAnimated]);

  useEffect(() => {
    const strip = stripRef.current;
    const track = trackRef.current;
    if (!strip || !track || typeof ResizeObserver === "undefined") return;
    const observer = new ResizeObserver(() => measure());
    observer.observe(strip);
    observer.observe(track);
    for (const node of pillRefs.current.values()) observer.observe(node);
    return () => observer.disconnect();
  }, [measure, text]);

  return <div className="settingsWorkbench">
    <div className="settingsSearchBox">
      <Search className="settingsSearchIcon" aria-hidden="true" />
      <input
        type="search"
        value={searchQuery}
        onChange={e => onSearchChange(e.target.value)}
        placeholder={text("searchPlaceholder")}
        aria-label={text("searchSettingsLabel")}
      />
      {hasSearch && <span className="settingsSearchCount">{text("searchMatchCount", { count: matchCount })}</span>}
      {hasSearch && <button type="button" className="settingsSearchClear" aria-label={text("clearSearch")} onClick={() => onSearchChange("")}>
        <X aria-hidden="true" />
      </button>}
    </div>
    <div
      ref={stripRef}
      className={"settingsCatStrip" + (isAnimated ? " isAnimated" : "")}
      role="group"
      aria-label={text("categoryFilterLabel")}
    >
      <div ref={trackRef} className="settingsCatTrack">
        {slider.ready && (
          <span
            className={"settingsCatSlider" + (hasSearch ? " isHidden" : "")}
            aria-hidden="true"
            style={{
              width: `${slider.width}px`,
              transform: `translate3d(${slider.left}px, 0, 0)`,
            }}
          />
        )}
        {SETTINGS_CATEGORIES.map(cat => {
          const active = !hasSearch && activeCategory === cat.id;
          return <button
            key={cat.id}
            ref={el => {
              if (el) pillRefs.current.set(cat.id, el);
              else pillRefs.current.delete(cat.id);
            }}
            type="button"
            className={"settingsCatPill" + (active ? " active" : "")}
            aria-pressed={active}
            onClick={event => {
              event.currentTarget.scrollIntoView({ inline: "center", block: "nearest", behavior: "smooth" });
              onCategoryChange(cat.id);
            }}
          >
            {text(cat.labelKey)}
          </button>;
        })}
      </div>
    </div>
  </div>;
}

function DownloadsSettingsCard({
  value, patch, online, metered, clipboard, onClipboardChange, quality, onQualityChange,
  defaultCompletion, onDefaultCompletionChange, busy, text,
}: {
  value: MobileAppSettings;
  patch: <K extends keyof MobileAppSettings>(k: K, v: MobileAppSettings[K]) => void;
  online: boolean;
  metered: boolean;
  clipboard: boolean;
  onClipboardChange: (v: boolean) => void;
  quality: number;
  onQualityChange: (q: number) => void;
  defaultCompletion: MobileCompletionAction | undefined;
  onDefaultCompletionChange: (v: MobileCompletionAction) => void;
  busy: boolean;
  text: SettingsTranslator;
}) {
  return <div className="settingsCard">
    <h3>{text("downloads")}</h3>
    <div className="settingsSubGroup isFirst">
      <span className="settingsSubTitle">{text("subSectionSwitches")}</span>
      <div className="settingsToggleList">
        <ToggleSwitch checked={value.metered_auto_pause !== false} label={text("meteredPause")}
          hint={text(online ? (metered ? "currentMetered" : "currentUnmetered") : "offline")}
          onChange={v => patch("metered_auto_pause", v)} />
        <ToggleSwitch checked={clipboard} label={text("clipboard")} onChange={onClipboardChange} />
        <ToggleSwitch checked={value.low_memory_mode === true} label={text("lowMemory")} hint={text("lowMemoryHint")}
          onChange={v => patch("low_memory_mode", v)} />
        <ToggleSwitch checked={value.verify_after_download === true} label={text("verify")} hint={text("verifyHint")}
          onChange={v => patch("verify_after_download", v)} />
        <ToggleSwitch checked={value.live_remux_mp4 !== false} label={text("remux")}
          hint={text("remuxHint")} onChange={v => patch("live_remux_mp4", v)} />
      </div>
    </div>

    <div className="settingsSubGroup">
      <span className="settingsSubTitle">{text("subSectionPreferences")}</span>
      <div className="settingsInlineList">
        <label className="field fieldInline">{text("quality")}<select value={quality} onChange={e => onQualityChange(+e.target.value)}>
          <option value="0">{text("bestQuality")}</option>
          {[2160, 1440, 1080, 720, 480, 360].map(q => <option key={q} value={q}>{text("preferQuality", { size: q })}</option>)}
        </select></label>
        <label className="field fieldInline">{text("mediaOpen")}<select aria-label={text("mediaOpen")}
          value={value.open_file_action === "system" ? "system" : "builtin"} disabled={busy}
          onChange={e => patch("open_file_action", e.target.value === "system" ? "system" : "builtin")}>
          <option value="builtin">{text("mediaBuiltIn")}</option>
          <option value="system">{text("mediaSystem")}</option>
        </select></label>
        <label className="field fieldInline">{text("collision")}<select value={value.default_collision_policy}
          onChange={e => patch("default_collision_policy", e.target.value as MobileAppSettings["default_collision_policy"])}>
          <option value="rename">{text("rename")}</option>
          <option value="skip">{text("skip")}</option>
          <option value="overwrite">{text("overwrite")}</option>
        </select></label>
        <DefaultCompletionSettings value={defaultCompletion ?? "none"} disabled={busy || defaultCompletion === undefined}
          onChange={onDefaultCompletionChange} />
      </div>
      <div className="pair">
        <label className="field">{text("concurrency")}<select value={value.concurrent_downloads}
          onChange={e => patch("concurrent_downloads", +e.target.value)}>
          {Array.from({ length: 16 }, (_, index) => index + 1).map(n => <option value={n} key={n}>{text("taskCount", { count: n })}</option>)}
        </select></label>
        <label className="field">{text("perTaskConnections")}<select value={value.connections_per_download}
          onChange={e => patch("connections_per_download", +e.target.value)}>
          {[1, 2, 4, 8, 16, 32].map(n => <option value={n} key={n}>{text("connectionCount", { count: n })}</option>)}
        </select></label>
      </div>
    </div>

    <div className="settingsSubGroup">
      <span className="settingsSubTitle">{text("subSectionBandwidth")}</span>
      <div className="settingsSpeedBlock">
        <label className="field">{text("globalSpeedUnit")}<input aria-label={text("globalSpeed")} type="number" min="0" value={value.speed_limit_kbps}
          onChange={e => patch("speed_limit_kbps", Math.max(0, +e.target.value))} /><small>{text("unlimitedHint")}</small></label>
        <div className="presetRow" role="group" aria-label={text("speedPresets")}>
          {SPEED_PRESETS.map(p => <button key={p.kbps} type="button"
            className={"speedPresetBtn" + ((value.speed_limit_kbps ?? 0) === p.kbps ? " active" : "")}
            aria-pressed={(value.speed_limit_kbps ?? 0) === p.kbps}
            onClick={() => patch("speed_limit_kbps", p.kbps)}>{p.kbps === 0 ? text("unlimited") : p.label}</button>)}
        </div>
      </div>
      <ScheduledBandwidthSettings value={value.scheduled_limit} onChange={schedule => patch("scheduled_limit", schedule)} />
    </div>
  </div>;
}

function ProxySettingsFold({
  value, patch, proxyPasswordInput, onProxyPasswordChange, clearProxyPwd, onClearProxyPwd,
  testingProxy, onTestProxy, proxyResult, text,
}: {
  value: MobileAppSettings;
  patch: <K extends keyof MobileAppSettings>(k: K, v: MobileAppSettings[K]) => void;
  proxyPasswordInput: string;
  onProxyPasswordChange: (next: string) => void;
  clearProxyPwd: boolean;
  onClearProxyPwd: () => void;
  testingProxy: boolean;
  onTestProxy: () => void;
  proxyResult: ProxyTestResult | null;
  text: SettingsTranslator;
}) {
  const proxyBadge = formatProxySummary(value.proxy_mode, text);
  return <details className="settingsFold">
    <summary data-summary={proxyBadge.text} data-summary-tone={proxyBadge.tone}>{text("proxy")}</summary>
    <label className="field fieldInline">{text("downloadProxy")}<select value={value.proxy_mode || "system"}
      onChange={e => patch("proxy_mode", e.target.value as MobileAppSettings["proxy_mode"])}>
      <option value="system">{text("themeSystem")}</option>
      <option value="none">{text("direct")}</option>
      <option value="manual">{text("manualProxy")}</option>
    </select></label>
    {value.proxy_mode === "manual" && <>
      <label className="field">{text("proxyAddress")}<input autoCapitalize="none" placeholder={text("proxyUrl")}
        value={value.proxy_url || ""} onChange={e => patch("proxy_url", e.target.value.trim())} /></label>
      <div className="pair">
        <label className="field">{text("proxyUser")}<input autoCapitalize="none" placeholder={text("optional")}
          value={value.proxy_username || ""} onChange={e => patch("proxy_username", e.target.value)} /></label>
        <label className="field">{text("proxyPassword")}<input type="password" autoComplete="new-password"
          placeholder={text(value.proxy_has_password && !clearProxyPwd ? "passwordStored" : "passwordOptional")}
          value={proxyPasswordInput} onChange={e => onProxyPasswordChange(e.target.value)} /></label>
      </div>
      {value.proxy_has_password && !clearProxyPwd && (
        <button type="button" className="textBtn compactBtn" onClick={onClearProxyPwd}>{text("clearPassword")}</button>
      )}
      <div className="tools">
        <button type="button" disabled={testingProxy || !value.proxy_url?.trim()} onClick={onTestProxy}>
          <Wifi />{text(testingProxy ? "testingProxy" : "testProxy")}
        </button>
      </div>
    </>}
    {proxyResult && <p className={proxyResult.success ? "notice" : "error"}>
      {proxyResult.success
        ? <>{text("proxyConnected", { ms: proxyResult.latency_ms })}{proxyResult.exit_ip && text("proxyExit", { ip: proxyResult.exit_ip })}</>
        : text("proxyFailed", { error: proxyResult.error || text("timeout") })}</p>}
  </details>;
}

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
  const [activeCategory, setActiveCategory] = useState<SettingsCategoryId>("all");
  const [catRevealTick, setCatRevealTick] = useState(0);
  const [searchQuery, setSearchQuery] = useState("");
  const bodyRef = useRef<HTMLDivElement>(null);
  const autoOpenedFoldsRef = useRef<WeakSet<HTMLDetailsElement>>(new WeakSet());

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

  const hasSearch = normalizeSearchTokens(searchQuery).length > 0;
  const visibleBlockIds = getVisibleBlockIds(activeCategory, searchQuery, Boolean(value));
  const showBlock = (id: SettingsBlockId) => isBlockVisible(id, activeCategory, searchQuery);
  const showGroup = (id: SettingsGroupId) => shouldShowGroupHeader(id, activeCategory, searchQuery, Boolean(value));

  useEffect(() => {
    const container = bodyRef.current;
    if (!container) return;
    const autoOpened = autoOpenedFoldsRef.current;
    const blocks = container.querySelectorAll<HTMLElement>(".settingsBlock");
    if (hasSearch) {
      blocks.forEach(block => {
        const folds = block.querySelectorAll<HTMLDetailsElement>("details.settingsFold");
        folds.forEach(fold => {
          if (!block.hidden) {
            if (!fold.open) {
              fold.open = true;
              autoOpened.add(fold);
            }
          } else if (autoOpened.has(fold)) {
            fold.open = false;
            autoOpened.delete(fold);
          }
        });
      });
    } else {
      container.querySelectorAll<HTMLDetailsElement>("details.settingsFold").forEach(fold => {
        if (autoOpened.has(fold)) {
          fold.open = false;
          autoOpened.delete(fold);
        }
      });
    }
  }, [hasSearch, searchQuery, value]);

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
  function handleCategoryChange(next: SettingsCategoryId) {
    if (next !== activeCategory || searchQuery) setCatRevealTick(tick => tick + 1);
    setActiveCategory(next);
    if (searchQuery) setSearchQuery("");
    bodyRef.current?.closest(".mainPane")?.scrollTo({ top: 0, behavior: "auto" });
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
  const extractorBadge = formatExtractorSummary(extractor, text);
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
    <SettingsWorkbenchBar
      searchQuery={searchQuery}
      onSearchChange={setSearchQuery}
      activeCategory={activeCategory}
      onCategoryChange={handleCategoryChange}
      matchCount={visibleBlockIds.length}
      hasSearch={hasSearch}
      text={text}
    />
    <div
      className="settingsBody"
      ref={bodyRef}
      data-cat-reveal={catRevealTick === 0 ? undefined : (catRevealTick % 2 === 1 ? "a" : "b")}
    >
      {hasUpdate && updateResult && !hasSearch && (activeCategory === "all" || activeCategory === "storage") && (
        <div className="aboutUpdateBanner" role="status">
          <div className="aboutUpdateBannerText"><strong>{text("versionReady", { version: updateResult.latest!.version })}</strong><small>{text("reviewUpdate")}</small></div>
          <button type="button" onClick={() => onOpenUpdateModal(updateResult)}>{text("viewUpdate")}</button>
        </div>
      )}

      {hasSearch && visibleBlockIds.length === 0 && <div className="settingsSearchEmpty" role="status">
        <span className="settingsSearchEmptyIcon" aria-hidden="true"><Search /></span>
        <strong>{text("searchEmptyTitle")}</strong>
        <p>{text("searchEmptyHint")}</p>
        <button type="button" onClick={() => setSearchQuery("")}>{text("clearSearch")}</button>
      </div>}

      <SectionHeading groupId="storageTools" visible={showGroup("storageTools")} text={text} />

      <div className="settingsBlock" hidden={!showBlock("folder")}>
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
          <div className="settingsToggleList">
            <ToggleSwitch checked={dir.autoSaveOnComplete} disabled={busy} label={text("autoSave")}
              hint={text("autoSaveHint")} onChange={v => void updateDirAutoSave({ autoSaveOnComplete: v })} />
            <ToggleSwitch checked={dir.autoCategorySubfolder} disabled={busy || !dir.autoSaveOnComplete} label={text("autoCategory")}
              hint={text("autoCategoryHint")} onChange={v => void updateDirAutoSave({ autoCategorySubfolder: v })} />
          </div>
        </div>
      </div>

      <div className="settingsBlock" hidden={!showBlock("tools")}>
        <div className="settingsNavList settingsTileGrid" aria-label={text("tools")}>
          {navRows.map(row => <button key={row.key} type="button" className="settingsNavRow settingsToolTile" onClick={row.onClick}>
            <span className={`settingsNavIcon ${row.tone}`}>{row.icon}</span>
            <span className="settingsNavText">
              <strong>{row.title}</strong>
              <small className="subHint">{row.meta ?? row.hint}</small>
            </span>
            <ChevronRight className="settingsTileChevron" aria-hidden="true" />
          </button>)}
        </div>
      </div>

      {value ? <>
        <SectionHeading groupId="appearanceDownloads" visible={showGroup("appearanceDownloads")} text={text} />

        <div className="settingsBlock" hidden={!showBlock("appearance")}>
          <div className="settingsCard">
            <h3>{text("appearance")}</h3>
            <SegmentedSlider options={THEME_OPTIONS.map(option => ({ ...option, label: text(option.label) }))}
              value={themeMode} onChange={m => void selectTheme(m)} variant="pill" role="radiogroup" ariaLabel={text("theme")} />
            <label className="field fieldInline">{text("language")}<select aria-label={text("language")} value={language} disabled={busy}
              onChange={e => selectLanguage(e.target.value === "en" ? "en" : "zh-CN")}>
              <option value="zh-CN">{text("languageChinese")}</option>
              <option value="en">{text("languageEnglish")}</option>
            </select></label>
          </div>
        </div>

        <div className="settingsBlock" hidden={!showBlock("downloads")}>
          <DownloadsSettingsCard
            value={value} patch={patch} online={online} metered={metered}
            clipboard={clipboard} onClipboardChange={setClipboard}
            quality={quality} onQualityChange={setQuality}
            defaultCompletion={defaultCompletion} onDefaultCompletionChange={setDefaultCompletion}
            busy={busy} text={text}
          />
        </div>

        <SectionHeading groupId="alertsArchive" visible={showGroup("alertsArchive")} text={text} />

        <div className="settingsBlock" hidden={!showBlock("notifications")}>
          <NotificationSettings value={value} patch={patch} />
        </div>

        <div className="settingsBlock" hidden={!showBlock("archive")}>
          <CompletedHistorySettings policy={historyDraft} onChange={setHistoryDraft} />
        </div>

        <SectionHeading groupId="networkBt" visible={showGroup("networkBt")} text={text} />

        <div className="settingsBlock" hidden={!showBlock("bt")}>
          <BtSettings value={value} patch={patch} updating={updatingTrackers} onUpdate={() => void updateTrackers()} />
        </div>

        <div className="settingsBlock" hidden={!showBlock("proxy")}>
          <ProxySettingsFold
            value={value} patch={patch}
            proxyPasswordInput={proxyPasswordInput}
            onProxyPasswordChange={next => { setProxyPasswordInput(next); setClearProxyPwd(false); }}
            clearProxyPwd={clearProxyPwd}
            onClearProxyPwd={() => { setClearProxyPwd(true); setProxyPasswordInput(""); }}
            testingProxy={testingProxy}
            onTestProxy={() => void testProxy()}
            proxyResult={proxyResult}
            text={text}
          />
        </div>

        <div className="settingsBlock" hidden={!showBlock("retry")}>
          <DefaultRetrySettings value={value} patch={patch} />
        </div>

        <div className="settingsBlock" hidden={!showBlock("extractor")}>
          <details className="settingsFold">
            <summary data-summary={extractorBadge.text} data-summary-tone={extractorBadge.tone}>{text("extractor")}</summary>
            <div className="extractorRow">
              <div><strong>{text("extractor")}</strong>
                <small className="subHint">{extractor?.installed
                  ? text("extractorInstalled", { version: extractor.version, size: bytes(extractor.total_bytes || extractor.size_bytes) })
                  : text("extractorMissing")}</small></div>
              {extractor?.installed && (!confirmClear
                ? <button type="button" disabled={busy} onClick={() => setConfirmClear(true)}>{text("clearCache")}</button>
                : <div className="tools"><button type="button" disabled={busy} onClick={() => setConfirmClear(false)}>{text("cancel")}</button>
                    <button type="button" className="dangerCompact" disabled={busy} onClick={clearExtractor}>{text("confirmClear")}</button></div>)}
            </div>
            <button type="button" className="textBtn compactBtn" onClick={() => onOpenSubPage("about")}>{text("supportMatrix")}</button>
          </details>
        </div>

        <SectionHeading groupId="tagsBackup" visible={showGroup("tagsBackup")} text={text} />

        <div className="settingsBlock" hidden={!showBlock("tags")}>
          <TagSettings tags={tags} busy={busy} runBusy={runBusy} onReload={onTagsReload} onNotify={onNotify} />
        </div>

        <div className="settingsBlock" hidden={!showBlock("taskList")}>
          <TaskListSettings onNotify={onNotify} onReview={onReview} backRef={backupBackRef} />
        </div>

        <div className="settingsBlock" hidden={!showBlock("backup")}>
          <BackupSettings onChanged={refreshAfterRestore} onNotify={onNotify} onReview={onReview} backRef={backupBackRef} />
        </div>

        <div className="settingsBlock" hidden={!showBlock("storageCache")}>
          <div className="settingsCard">
            <h3>{text("storage")}</h3>
            {storage && <p className="storageMeta">{text("storageSummary", { used: bytes(storage.used_bytes), files: storage.file_count, available: bytes(storage.available_bytes) })}</p>}
            <DownloadCacheSettings disabled={busy} onNotify={onNotify} onReview={onReview}
              onCleared={() => { void call<StorageInfo>("storage_info").then(setStorage).catch(e => setError(message(e))); }} />
          </div>
        </div>
      </> : !error && <p className="empty">{text("loading")}</p>}
      {error && <p className="error" role="alert">{error}</p>}
    </div>
    {value && <div className={"settingsSaveBar " + (unsavedCount > 0 ? "isDirty" : "isIdle")} role="region" aria-label={text("save")}>
      <span className={"settingsSaveStatus" + (unsavedCount > 0 ? " isDirty" : "")}>
        {unsavedCount > 0 && <i className="settingsDirtyDot" aria-hidden="true" />}
        {unsavedCount > 0 && <span className="settingsDirtyBadge" aria-hidden="true">{unsavedCount}</span>}
        <span className="settingsSaveStatusText">
          {unsavedCount > 0 ? text("unsavedCount", { count: unsavedCount }) : text("settingsSynced")}
        </span>
      </span>
      <div className="settingsSaveActions">
        {unsavedCount > 0 && <button type="button" disabled={busy} className="settingsResetBtn" onClick={resetDraft}>
          <RotateCcw aria-hidden="true" /><span>{text("resetChanges")}</span>
        </button>}
        <button type="button" disabled={busy} className={"settingsSaveBtn" + (unsavedCount > 0 ? " primary isDirty" : "")} onClick={save}>
          <Save aria-hidden="true" /><span>{text("save")}</span>
        </button>
      </div>
    </div>}
  </section>;
}
