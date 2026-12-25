import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { createRoot } from "react-dom/client";
import {
  AlertCircle, ArrowUpCircle, ArrowUpDown, CheckCircle2, ChevronDown, ClipboardPaste, CopyCheck, Filter, FolderOpen, History, Image as ImageIcon, Inbox, Info, Laptop, LayoutGrid, List,
  MoreVertical, Plus, RotateCcw, Search, SearchX, X,
} from "lucide-react";
import icon from "../../src-tauri/icons/app-icon.svg";
import {
  applyThemeMode, call, copyToClipboard, message, type BtFileEntry, type DownloadTask, type ExportResult, type Incoming,
  type LanDropSyncedSessions, type MobileAppSettings, type SavedFilterView, type Snapshot, type StartupRecoveryReport, type Tag, type TaskTagsMap, type ThemeMode,
} from "./bridge";
import {
  active, applyEvents, bytes, canPauseTask, canResumeTask, computeStatusCounts, FILE_TYPE_TABS, isTaskEvent, matchesFileType,
  matchesStatusTab, parseUpdateProgress, previewKind, queueMoveAvailability, recoverTaskAction, sortTasksByKey, STATUS_TABS,
  taskDomain, taskName, taskSearchTerm, type FileTypeTab, type QueueDirection, type StatusTab, type TaskControlAction,
} from "./model";
import { loadQualityPreference } from "./media";
import { BottomNav, panelId, tabId, type MainTab } from "./BottomNav";
import { SegmentedSlider } from "./components/SegmentedSlider";
import { TaskQuickMenu } from "./components/ActionMenu";
import { TaskSelectionBar } from "./TaskSelectionBar";
import { QueuePrioritySheet, type QueuePriorityAction } from "./QueuePrioritySheet";
import { QueuePositionSheet, type QueuePlacement, type QueuePlacementStatus } from "./QueuePositionSheet";
import { HistoryRedownloadSheet, canBatchRedownloadHistoryTask } from "./HistoryRedownloadSheet";
import { saveTaskListJson } from "./task-list-files";
import { loadTaskLinks } from "./task-links";
import { ActiveFilterBar, InlineFilterDrawer, SavedViewsStrip } from "./FilterSheet";
import { countActiveFilters, EMPTY_FILTER, matchesMobileMetadataFilter, normalizeSavedFilter, sameFilter, SORTS, taskDateField, taskDateMatcher, type MobileFilter } from "./task-filter-model";
import { completedHistoryIds, loadCompletedHistoryPolicy, saveCompletedHistoryPolicy, type CompletedHistoryPolicy } from "./completed-history";
import { Composer } from "./Composer";
import { useComposerQueue } from "./useComposerQueue";
import { Settings, type SettingsSubPage } from "./Settings";
import { TaskRow } from "./TaskRow";
import { TaskDetail } from "./TaskDetail";
import { singleTaskMediaFile, taskFileArgs, taskMediaFiles, taskMediaKey, type TaskMediaFile } from "./task-media-file";
import { LanDropSheet } from "./LanDropSheet";
import { QuickSpeedSheet } from "./QuickSpeedSheet";
import { BatchTagSheet } from "./BatchTagSheet";
import { BatchActionsDialog, ClearCompletedDialog, DeleteConfirmDialog } from "./WorkspaceDialogs";
import { MediaLibraryView } from "./library/MediaLibraryView";
import type { MediaLayout } from "./library/library-model";
import { useMediaText } from "./media-text";
import { MobilePlayerView } from "./player/MobilePlayerView";
import { isNativePlayerBridgeAvailable, type DownloadPreview } from "./player/native-player";
import { pickLocalVideos, type PlayerItem } from "./player/local-videos";
import { MobileImageViewer } from "./viewer/MobileImageViewer";
import { pickLocalImages, type ViewerItem } from "./viewer/local-images";
import { AboutPage } from "./about/AboutPage";
import { UpdateModal } from "./about/UpdateModal";
import type { AppInfo, AppUpdateCheckResult, UpdatePrefs, UpdateProgressEvent } from "./about/update-model";
import { MediaSessionsPage } from "./settings-sub/MediaSessionsPage";
import { RulesAndPresetsPage } from "./settings-sub/RulesAndPresetsPage";
import { CategoryAndTemplatesPage } from "./settings-sub/CategoryAndTemplatesPage";
import { ScheduleAndStatsPage } from "./settings-sub/ScheduleAndStatsPage";
import { setMobileLocale, useMobileLocale } from "./locale";
import { isHubSubPage, type SettingsHubSubPage } from "./settings-hub-model";
import { settingsText } from "./settings-text";
import { FILE_TYPE_LABELS, PAGE_LABELS, SHORT_SORT_LABELS, SORT_LABELS, STATUS_LABELS, useWorkspaceText, workspaceText } from "./workspace-text";
import "./style.css";
import "./tablet.css";

const TAB_ORDER: Record<MainTab, number> = { tasks: 0, media: 1, settings: 2 };

type CompletedRecord = { id: string; completed_at: number | null };
type HistoryRedownloadRecord = Pick<DownloadTask, "id" | "status" | "completed_at">;

function App() {
  const locale = useMobileLocale();
  const t = useWorkspaceText();
  const mediaText = useMediaText();
  useEffect(() => { document.documentElement.lang = locale; }, [locale]);
  const [mainTab, setMainTab] = useState<MainTab>("tasks");
  const [tabDir, setTabDir] = useState<"left" | "right" | "none">("none");
  const [listRevealTick, setListRevealTick] = useState(0);
  const selectMainTab = useCallback((next: MainTab) => {
    setMainTab(prev => {
      if (next === prev) return prev;
      setTabDir(TAB_ORDER[next] > TAB_ORDER[prev] ? "right" : "left");
      return next;
    });
  }, []);
  const [mediaLayout, setMediaLayout] = useState<MediaLayout>("grid");
  const [mediaSearchOpen, setMediaSearchOpen] = useState(false);
  const [mediaQuery, setMediaQuery] = useState("");
  const [sessionsRevision, setSessionsRevision] = useState(0);
  const [settingsSub, setSettingsSub] = useState<SettingsSubPage | null>(null);
  const [settingsReturnSub, setSettingsReturnSub] = useState<SettingsHubSubPage | null>(null);
  const [settingsSearchOpen, setSettingsSearchOpen] = useState(false);
  const [completedHistory, setCompletedHistory] = useState(loadCompletedHistoryPolicy);
  const [tasks, setTasks] = useState<DownloadTask[]>([]);
  const [queueSettingsRevision, setQueueSettingsRevision] = useState(0);
  const [statusTab, setStatusTab] = useState<StatusTab>("全部");
  const [typeTab, setTypeTab] = useState<FileTypeTab>("全部");
  const [filter, setFilter] = useState<MobileFilter>(EMPTY_FILTER);
  const [tags, setTags] = useState<Tag[]>([]);
  const [taskTags, setTaskTags] = useState<TaskTagsMap>({});
  const [savedViews, setSavedViews] = useState<SavedFilterView[]>([]);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [ready, setReady] = useState(false);
  const [startupRecovery, setStartupRecovery] = useState<StartupRecoveryReport>();
  const [online, setOnline] = useState(true);
  const [metered, setMetered] = useState(false);
  const [themeMode, setThemeMode] = useState<ThemeMode>("system");
  const [systemMediaOpen, setSystemMediaOpen] = useState(false);
  const [version, setVersion] = useState("");
  const [appInfo, setAppInfo] = useState<AppInfo | null>(null);
  const [autoCheckUpdate, setAutoCheckUpdate] = useState(true);
  const [lastCheckedAt, setLastCheckedAt] = useState<string | number>("");
  const [checkingUpdate, setCheckingUpdate] = useState(false);
  const [updateResult, setUpdateResult] = useState<AppUpdateCheckResult | null>(null);
  const [updateBannerDismissed, setUpdateBannerDismissed] = useState(false);
  const [updateModal, setUpdateModal] = useState<AppUpdateCheckResult | null>(null);
  const [updateProgress, setUpdateProgress] = useState<UpdateProgressEvent | null>(null);
  const { draft, waiting, rejected, present: presentComposer, close: closeComposer } = useComposerQueue();
  const [copied, setCopied] = useState<Incoming>();
  const [detailView, setDetailView] = useState<{ id: string; confirmRestart?: boolean } | null>(null);
  const details = detailView?.id ?? "";
  const setDetails = useCallback((id: string) => {
    if (id) setToast("");
    setDetailView(id ? { id } : null);
  }, []);
  const [menuTaskId, setMenuTaskId] = useState("");
  const [search, setSearch] = useState(false); const [query, setQuery] = useState("");
  const [filterOpen, setFilterOpen] = useState(false); const [batchMenu, setBatchMenu] = useState(false);
  const [selecting, setSelecting] = useState(false); const [selected, setSelected] = useState<string[]>([]);
  const [queuePriorityIds, setQueuePriorityIds] = useState<string[]>([]);
  const [batchTagIds, setBatchTagIds] = useState<string[]>([]);
  const [quickSpeedOpen, setQuickSpeedOpen] = useState(false);
  const [queuePlacement, setQueuePlacement] = useState<{ id: string; priority: number } | null>(null);
  const [deleting, setDeleting] = useState<string[]>([]);
  const [completedClear, setCompletedClear] = useState<CompletedRecord[]>([]);
  const [historyRedownload, setHistoryRedownload] = useState<HistoryRedownloadRecord[]>([]);
  const [archiveOnly, setArchiveOnly] = useState(false);
  const [working, setWorking] = useState(false); const [toast, setToast] = useState("");
  const workInProgress = useRef(false);
  const backupBackRef = useRef<(() => boolean) | null>(null);
  const composerBackRef = useRef<(() => boolean) | null>(null);
  const detailBackRef = useRef<(() => boolean) | null>(null);
  const lanDropBackRef = useRef<(() => boolean) | null>(null);
  const batchTagBackRef = useRef<(() => boolean) | null>(null);
  const updateModalBackRef = useRef<(() => boolean) | null>(null);
  const [playerState, setPlayerState] = useState<{ task: PlayerItem; playlist: PlayerItem[]; downloadPreview?: DownloadPreview } | null>(null);
  const [pickingLibraryVideos, setPickingLibraryVideos] = useState(false);
  const [viewerState, setViewerState] = useState<{ image: ViewerItem; images: ViewerItem[] } | null>(null);
  const [pickingLibraryImages, setPickingLibraryImages] = useState(false);
  const [completionPreviewId, setCompletionPreviewId] = useState("");
  const [lanDrop, setLanDrop] = useState<{ uri?: string; sendText?: string } | null>(null);
  const timer = useRef(0);

  const notify = useCallback((s: string) => { window.clearTimeout(timer.current); setToast(s); timer.current = window.setTimeout(() => setToast(""), 5000); }, []);

  useEffect(() => {
    if (rejected) notify(workspaceText("shareInboxFull"));
  }, [rejected, notify]);

  const loadTags = useCallback(async () => {
    const [list, map] = await Promise.all([call<Tag[]>("tags_list").catch((): Tag[] => []), call<TaskTagsMap>("task_tags_map").catch((): TaskTagsMap => ({}))]);
    if (Array.isArray(list)) setTags(list);
    if (map && typeof map === "object" && !Array.isArray(map)) setTaskTags(map);
  }, []);
  const loadSavedViews = useCallback(async () => {
    const list = await call<SavedFilterView[]>("saved_views_list").catch((): SavedFilterView[] => []);
    if (Array.isArray(list)) setSavedViews(list);
  }, []);
  const checkAppUpdate = useCallback(async (silent = false): Promise<AppUpdateCheckResult | null> => {
    setCheckingUpdate(true);
    try {
      const res = await call<AppUpdateCheckResult>("app_check_update");
      if (!res || typeof res !== "object") return null;
      setUpdateResult(res); setLastCheckedAt(res.checked_at || Date.now());
      if (res.has_update && res.selected_apk) setUpdateBannerDismissed(false);
      else if (!silent && !res.error) notify(workspaceText("latest", { version: res.current_version || version }));
      return res;
    } catch (e) { if (!silent) throw e; return null; } finally { setCheckingUpdate(false); }
  }, [notify, version]);
  const toggleAutoCheck = useCallback(async (enabled: boolean) => {
    setAutoCheckUpdate(enabled);
    try { await call("update_prefs_set", { auto_check_update: enabled }); notify(workspaceText(enabled ? "autoCheckOn" : "autoCheckOff")); }
    catch (e) { setAutoCheckUpdate(!enabled); notify(message(e)); }
  }, [notify]);

  const shared = useCallback((input: Incoming) => {
    if (input.error) { notify(input.error); return; }
    if (input.clipboard) { setCopied(input); return; }
    setCompletedClear([]);
    setHistoryRedownload([]);
    setCopied(undefined); setPlayerState(null); setViewerState(null); setBatchMenu(false); setQuickSpeedOpen(false); setFilterOpen(false); setSettingsSub(null); setMenuTaskId("");
    setSelecting(false); setSelected([]); setBatchTagIds([]);
    if (input.lanDrop) { setMainTab("tasks"); setDetails(""); setDeleting([]); setLanDrop({ uri: input.lanDrop }); return; }
    if (input.taskId || input.telegramShared) {
      setMainTab("tasks"); setLanDrop(null); setDeleting([]); setDetails(input.taskId || "");
      if (input.telegramShared) { setSearch(false); setQuery(""); setStatusTab("已完成"); }
      return;
    }
    setMainTab("tasks"); setDetails(""); setLanDrop(null); setDeleting([]);
    presentComposer(input, input.torrent ? "replace" : "share");
  }, [notify, presentComposer]);

  useEffect(() => {
    if (details && ready && !tasks.some(t => t.id === details)) {
      setDetailView(null);
    }
  }, [details, ready, tasks]);

  useEffect(() => {
    if (!ready || !copied) return;
    const blocked = !!(details || menuTaskId || queuePlacement || lanDrop || quickSpeedOpen
      || batchTagIds.length || deleting.length || completedClear.length || historyRedownload.length
      || filterOpen || batchMenu || selecting || search || playerState || viewerState || updateModal);
    if (blocked) {
      setCopied(undefined);
      return;
    }
    if (draft) {
      if (draft.input.clipboard && waiting === 0) {
        setMainTab("tasks");
        presentComposer(copied, "replace");
      }
      setCopied(undefined);
      return;
    }
    setMainTab("tasks");
    presentComposer(copied, "open");
    setCopied(undefined);
  }, [ready, copied, draft, waiting, details, menuTaskId, queuePlacement, lanDrop, quickSpeedOpen, batchTagIds.length, deleting.length, completedClear.length, historyRedownload.length, filterOpen, batchMenu, selecting, search, playerState, viewerState, updateModal, presentComposer]);

  async function load() {
    setLoadError(null);
    try {
      const value = await call<Snapshot>("bootstrap");
      if (value.language !== undefined) setMobileLocale(value.language);
      setSystemMediaOpen(value.openFileAction === "system");
      setTasks(value.tasks); setVersion(value.version); setReady(true);
      const recovery = value.startup_recovery;
      setStartupRecovery(recovery && (recovery.interrupted_count > 0 || recovery.dropped_shards > 0) ? recovery : undefined);
      setOnline(value.online !== false); setMetered(value.metered === true);
      if (value.theme_mode) { setThemeMode(value.theme_mode); applyThemeMode(value.theme_mode); }
      void loadQualityPreference(); void loadTags(); void loadSavedViews();
      void call<AppInfo>("app_info").then(info => { if (info && typeof info === "object") setAppInfo(info); }).catch(() => {});
      void call<UpdatePrefs>("update_prefs_get").then(prefs => {
        const auto = prefs?.auto_check_update !== false;
        setAutoCheckUpdate(auto);
        const checked = prefs?.last_check_at ?? prefs?.last_checked_at;
        if (checked) setLastCheckedAt(checked);
        if (auto && value.online !== false) void checkAppUpdate(true);
      }).catch(() => {});
      if (value.incoming) shared(value.incoming);
      if (Array.isArray(value.incomingQueue)) value.incomingQueue.forEach(shared);
      if (value.warning) notify(value.warning);
    } catch (e) { setLoadError(message(e)); setReady(false); }
  }

  useEffect(() => {
    if (ready || loadError !== null) dismissBootSplash();
  }, [ready, loadError]);

  useEffect(() => {
    let settingsRevision = 0;
    window.maobuIncoming = shared;
    window.maobuEvents = events => {
      const relevant = events.filter(isTaskEvent);
      if (relevant.length) setTasks(ts => applyEvents(ts, relevant));
      for (const e of events) {
        if (e.name === "fault") notify(String(e.payload));
        if (e.name === "network") setOnline(e.payload === true);
        if (e.name === "metered") setMetered(e.payload === true);
        if (e.name === "settings-updated") {
          setQueueSettingsRevision(revision => revision + 1);
          if (e.payload && typeof e.payload === "object") {
            settingsRevision += 1;
            if ("open_file_action" in e.payload) setSystemMediaOpen(e.payload.open_file_action === "system");
            if ("language" in e.payload && typeof e.payload.language === "string") setMobileLocale(e.payload.language);
          }
        }
        if (e.name === "snapshot") {
          const revision = ++settingsRevision;
          void call<MobileAppSettings>("settings_get").then(settings => {
            if (revision !== settingsRevision) return;
            setSystemMediaOpen(settings.open_file_action === "system");
            if (settings.language !== undefined) setMobileLocale(settings.language);
          }).catch(() => {});
        }
        if (e.name === "update-progress") { const p = parseUpdateProgress(e.payload); if (p) setUpdateProgress(p); }
        if (e.name === "preview-completed" && e.payload && typeof e.payload === "object" && "id" in e.payload
          && typeof e.payload.id === "string") setCompletionPreviewId(e.payload.id);
        if (e.name === "http-preview-availability") {
          window.dispatchEvent(new CustomEvent("maobu-http-preview-availability", { detail: e.payload }));
        }
        if (e.name === "task-connections") {
          window.dispatchEvent(new CustomEvent("maobu-task-connections", { detail: e.payload }));
        }
        if (["native-player-state", "orientation-changed", "platform-compatibility-updated", "pip-changed"].includes(e.name)) {
          window.dispatchEvent(new CustomEvent("maobu-" + e.name, { detail: e.payload }));
        }
        if (e.name === "metered-paused" && e.payload && typeof e.payload === "object") {
          const n = Number((e.payload as { paused_count?: number }).paused_count) || 0;
          if (n > 0) notify(workspaceText("autoPausedMetered", { count: n }));
        }
      }
    };
    void load();
    return () => clearTimeout(timer.current);
  }, []);

  const closeSelection = () => { setSelecting(false); setSelected([]); setQueuePriorityIds([]); setBatchTagIds([]); };

  useEffect(() => {
    if (playerState || viewerState) return;
    window.maobuBack = () => {
      if (working) return true;
      if (updateModal) {
        if (updateModalBackRef.current) return updateModalBackRef.current();
        setUpdateModal(null); setUpdateProgress(null); return true;
      }
      if (completedClear.length) { setCompletedClear([]); return true; }
      if (historyRedownload.length) { setHistoryRedownload([]); return true; }
      if (deleting.length) { setDeleting([]); return true; }
      if (menuTaskId) { setMenuTaskId(""); return true; }
      if (queuePlacement) { setQueuePlacement(null); return true; }
      if (lanDrop) {
        if (lanDropBackRef.current) return lanDropBackRef.current();
        setLanDrop(null); return true;
      }
      if (quickSpeedOpen) { setQuickSpeedOpen(false); return true; }
      if (batchMenu) { setBatchMenu(false); return true; }
      if (batchTagIds.length) {
        if (batchTagBackRef.current) return batchTagBackRef.current();
        setBatchTagIds([]); return true;
      }
      if (queuePriorityIds.length) { setQueuePriorityIds([]); return true; }
      if (filterOpen) { setFilterOpen(false); return true; }
      if (details) {
        if (detailBackRef.current) return detailBackRef.current();
        setDetails(""); return true;
      }
      if (draft && mainTab === "tasks") {
        if (composerBackRef.current) return composerBackRef.current();
        closeComposer(draft.key); return true;
      }
      if (selecting) { closeSelection(); return true; }
      if (search) { setSearch(false); setQuery(""); return true; }
      if (mainTab === "media" && (mediaSearchOpen || mediaQuery)) { setMediaSearchOpen(false); setMediaQuery(""); return true; }
      if (mainTab === "settings" && backupBackRef.current?.()) return true;
      if (mainTab === "settings" && settingsSub) {
        setSettingsSub(settingsReturnSub);
        setSettingsReturnSub(null);
        return true;
      }
      if (mainTab === "settings" && settingsSearchOpen) { setSettingsSearchOpen(false); return true; }
      if (mainTab !== "tasks") { setMainTab("tasks"); return true; }
      return false;
    };
  }, [working, updateModal, deleting.length, completedClear.length, historyRedownload.length, menuTaskId, queuePlacement, lanDrop, quickSpeedOpen, batchMenu, batchTagIds.length, queuePriorityIds.length, filterOpen, draft, details, selecting, search, mediaSearchOpen, mediaQuery, mainTab, settingsSub, settingsReturnSub, settingsSearchOpen, playerState, viewerState, closeComposer]);

  const archived = useMemo(() => completedHistoryIds(tasks, completedHistory), [tasks, completedHistory, mainTab]);
  const counts = useMemo(() => computeStatusCounts(tasks, archived), [tasks, archived]);
  const confirmedCompleted = useMemo(() => {
    if (!completedClear.length) return [];
    const current = new Map(tasks.filter(task => matchesStatusTab(task, "已完成", archived))
      .map(task => [task.id, task.completed_at ?? null] as const));
    return completedClear.filter(record => current.get(record.id) === record.completed_at);
  }, [completedClear, tasks, archived]);
  const statusOptions = useMemo(() => STATUS_TABS.map(item => ({ value: item, label: t(STATUS_LABELS[item]), badge: counts[item] > 99 ? "99+" : counts[item],
    ariaLabel: item === "历史" ? t("tab.historyAria") : undefined })), [counts, t]);
  const completedMedia = useMemo(() => {
    const completed: TaskMediaFile[] = [];
    for (const task of tasks) {
      if (task.status !== "completed") continue;
      for (const file of taskMediaFiles(task)) {
        if (previewKind(file.file_name) !== null) completed.push(file);
      }
    }
    return completed;
  }, [tasks]);
  const mediaTotalBytes = useMemo(
    () => completedMedia.reduce((sum, item) => sum + (item.total_bytes || item.downloaded_bytes || 0), 0),
    [completedMedia]
  );
  const playableQueue = useMemo(() => completedMedia.filter(t => { const k = previewKind(t.file_name); return k === "video" || k === "audio"; }), [completedMedia]);
  const imageGallery = useMemo(() => completedMedia.filter(t => previewKind(t.file_name) === "image"), [completedMedia]);
  const dateField = taskDateField(statusTab);
  const visible = useMemo(() => {
    const needle = taskSearchTerm(query);
    const matchesDate = taskDateMatcher(filter, dateField);
    return sortTasksByKey(tasks.filter(task => matchesStatusTab(task, statusTab, archived) && matchesFileType(task, typeTab)
      && matchesMobileMetadataFilter(task, filter, taskTags) && matchesDate(task)
      && (!needle || [taskName(task), taskDomain(task), task.url, task.final_url, ...(taskTags[task.id] ?? []).map(tag => tag.name)]
        .some(value => value?.toLowerCase().includes(needle)))), filter.sort, filter.sortDirection);
  }, [tasks, statusTab, typeTab, filter, dateField, taskTags, query, archived]);

  function saveHistoryPolicy(next: CompletedHistoryPolicy) {
    if (next.enabled === completedHistory.enabled && next.days === completedHistory.days
      && next.keepCompleted === completedHistory.keepCompleted) return;
    saveCompletedHistoryPolicy(next);
    setCompletedHistory(next);
  }

  function dismissStartupRecovery() {
    setStartupRecovery(undefined);
    void call("startup_recovery_dismiss").catch(e => notify(message(e)));
  }

  function openStartupRecovery() {
    const recoveredIds = new Set(startupRecovery?.recovered_tasks);
    const task = tasks.find(item => item.status === "interrupted" && recoveredIds.has(item.id));
    setStatusTab("未完成");
    setTypeTab("全部");
    setSearch(false);
    setQuery("");
    setFilter(EMPTY_FILTER);
    if (task) setDetails(task.id);
    dismissStartupRecovery();
  }

  function locateComposerTask(id: string) {
    const task = tasks.find(item => item.id === id);
    if (!task) { notify(workspaceText("missingTask")); return; }
    setMainTab("tasks");
    setStatusTab(matchesStatusTab(task, "历史", archived) ? "历史" : "全部");
    setTypeTab("全部");
    setSearch(false);
    setQuery("");
    setFilter(EMPTY_FILTER);
    setFilterOpen(false);
    setBatchMenu(false);
    setMenuTaskId("");
    closeSelection();
    setDetails(id);
  }

  const chosen = tasks.find(t => t.id === details);
  const queueKey = chosen?.status === "queued"
    ? JSON.stringify([queueSettingsRevision, tasks.filter(active).map(task => [task.id, task.status, task.priority, task.queue_position])]) : "";
  const menuTask = tasks.find(t => t.id === menuTaskId);
  const initialRestart = detailView?.confirmRestart === true;
  useEffect(() => {
    if (initialRestart && chosen && !deleting.length) {
      setDetailView(current => current?.id === chosen.id ? { id: current.id } : current);
    }
  }, [chosen, initialRestart, deleting.length]);
  const menuQueue = menuTask ? queueMoveAvailability(tasks, menuTask) : null;
  const activeTasks = useMemo(() => tasks.filter(active), [tasks]);
  const pauseableCount = useMemo(() => tasks.filter(canPauseTask).length, [tasks]);
  const resumableCount = useMemo(() => tasks.filter(canResumeTask).length, [tasks]);
  const speed = activeTasks.reduce((sum, t) => sum + t.speed, 0);
  const meteredPaused = tasks.filter(t => t.status === "paused-by-metered").map(t => t.id);
  const activeFilterCount = countActiveFilters(filter);
  const isCustomSort = filter.sort !== EMPTY_FILTER.sort || filter.sortDirection !== "default";
  const quickSortDirMark = filter.sortDirection === "asc" ? " ↑" : filter.sortDirection === "desc" ? " ↓" : "";
  const cycleTaskSort = () => {
    const idx = SORTS.indexOf(filter.sort);
    const nextSort = SORTS[(idx + 1) % SORTS.length];
    setListRevealTick(tick => tick + 1);
    setFilter(current => ({ ...current, sort: nextSort, sortDirection: "default" }));
  };
  const hasUpdate = Boolean(updateResult?.has_update && updateResult.latest && updateResult.selected_apk);
  const selectedSet = useMemo(() => new Set(selected), [selected]);
  const selectedTasks = selecting ? visible.filter(task => selectedSet.has(task.id)) : [];
  const selectedIds = selectedTasks.map(task => task.id);
  const toPause = selectedTasks.filter(canPauseTask).map(task => task.id);
  const toResume = selectedTasks.filter(canResumeTask).map(task => task.id);
  const historySelected = statusTab === "历史";
  const toRedownload = historySelected ? selectedTasks.filter(canBatchRedownloadHistoryTask) : [];
  const confirmedRedownload = useMemo(() => {
    if (!historySelected || !historyRedownload.length) return [];
    const snapshot = new Map(historyRedownload.map(task => [task.id, task]));
    return visible.filter(task => {
      const record = snapshot.get(task.id);
      return record && record.status === task.status && record.completed_at === task.completed_at && canBatchRedownloadHistoryTask(task);
    });
  }, [historySelected, historyRedownload, visible]);
  const canPrioritize = selectedTasks.some(task => task.status !== "completed" && task.status !== "cancelled");
  const allVisibleSelected = visible.length > 0 && selectedIds.length === visible.length;
  const canArchive = useMemo(() => {
    if (!deleting.length) return false;
    const ids = new Set(deleting);
    return tasks.filter(task => ids.has(task.id) && task.status !== "cancelled").length === ids.size;
  }, [deleting, tasks]);
  const deletingTasks = useMemo(() => {
    if (!deleting.length) return [];
    const ids = new Set(deleting);
    return tasks.filter(task => ids.has(task.id));
  }, [deleting, tasks]);
  const confirmedCompletedTasks = useMemo(() => {
    if (!confirmedCompleted.length) return [];
    const ids = new Set(confirmedCompleted.map(record => record.id));
    return tasks.filter(task => ids.has(task.id));
  }, [confirmedCompleted, tasks]);
  const hasActiveQuery = Boolean(query || activeFilterCount > 0 || typeTab !== "全部");
  const emptyMode = hasActiveQuery ? "filter" : statusTab === "历史" ? "history" : tasks.length ? "category" : "default";
  const toggle = (id: string) => setSelected(old => old.includes(id) ? old.filter(key => key !== id) : [...old, id]);
  const selectVisible = () => {
    const ids = new Set(visible.map(task => task.id));
    setSelected(previous => allVisibleSelected ? previous.filter(id => !ids.has(id)) : [...new Set([...previous, ...ids])]);
  };

  function beginWork() {
    if (workInProgress.current) return false;
    workInProgress.current = true;
    setWorking(true);
    return true;
  }

  function finishWork() {
    workInProgress.current = false;
    setWorking(false);
  }

  async function batch(ids: string[], action: string, deleteFiles = false) {
    if (!ids.length || !beginWork()) return;
    const succeeded = new Set<string>();
    const retries = action === "resume"
      ? new Set(tasks.filter(task => recoverTaskAction(task) === "retry").map(task => task.id)) : undefined;
    let firstError = "";
    try {
      for (const id of ids) {
        try {
          if (action === "remove") await call("task_remove", { id, deleteFiles });
          else if (action === "archive") await call("task_archive", { id });
          else await call("task_action", { id, action: retries?.has(id) ? "retry" : action });
          succeeded.add(id);
        } catch (error) {
          firstError ||= message(error);
        }
      }
      setSelected(previous => previous.filter(id => !succeeded.has(id)));
      if (action === "remove" || action === "archive") {
        setDeleting(previous => previous.filter(id => !succeeded.has(id)));
        setDetailView(previous => previous && succeeded.has(previous.id) ? null : previous);
      }
      if (firstError) {
        notify(ids.length === 1 ? firstError : workspaceText("partialBatch", { done: succeeded.size, failed: ids.length - succeeded.size, error: firstError }));
      } else if (action === "remove") {
        notify(workspaceText(deleteFiles ? "removedWithFiles" : "removedRecords"));
      } else if (action === "archive") {
        notify(workspaceText("archived", { count: succeeded.size }));
      } else if (action === "finish") {
        notify(workspaceText("finishing"));
      } else if (action === "redownload") {
        notify(workspaceText("redownloadQueued", { count: succeeded.size }));
      } else if (ids.length > 1) {
        notify(workspaceText(action === "pause" ? "paused" : "resumed", { count: succeeded.size }));
      }
    } finally { finishWork(); }
  }

  function runTaskControl(id: string, action: TaskControlAction | "finish") {
    if (action === "redownload") {
      setToast("");
      setDetailView({ id, confirmRestart: true });
    } else void batch([id], action);
  }

  async function runGlobalBatch(action: "pause_all" | "resume_all") {
    if (!beginWork()) return;
    setBatchMenu(false);
    try {
      const res = await call<{ affected?: number; schedule_failures?: number }>("batch_action", { action, delete_files: false });
      const summary = workspaceText(action === "pause_all" ? "paused" : "resumed", { count: res?.affected ?? 0 });
      notify(res?.schedule_failures ? workspaceText("systemWakeFailed", { summary, count: res.schedule_failures }) : summary);
    } catch (e) { notify(message(e)); } finally { finishWork(); }
  }

  function reviewCompletedClear() {
    const records = tasks.filter(task => matchesStatusTab(task, "已完成", archived))
      .map(task => ({ id: task.id, completed_at: task.completed_at ?? null }));
    if (records.length === 0) return;
    setToast("");
    setBatchMenu(false);
    setCompletedClear(records);
  }

  async function clearCompletedRecords() {
    if (!confirmedCompleted.length || !beginWork()) return;
    try {
      const { affected, skipped, failed } = await call<{ affected: number; skipped: number; failed: number }>("batch_action", {
        action: "clear_completed_records", records: confirmedCompleted,
      });
      setCompletedClear([]);
      const results = [workspaceText("clearedRecords", { count: affected })];
      if (skipped) results.push(workspaceText("changedRecords", { count: skipped }));
      if (failed) results.push(workspaceText("failedRecords", { count: failed }));
      notify(results.join(workspaceText("separator")));
    } catch (e) { notify(message(e)); } finally { finishWork(); }
  }

  async function moveQueue(id: string, direction: QueueDirection) {
    if (!beginWork()) return;
    try {
      const ids = await call<string[]>("queue_reorder", { id, direction });
      setTasks(current => applyEvents(current, [{ name: "queue-updated", payload: ids }]));
      setFilter(current => ({ ...current, sort: "队列顺序", sortDirection: "default" }));
      notify(workspaceText("queueOrderUpdated"));
    } catch (e) { notify(message(e)); } finally { finishWork(); }
  }

  async function placeQueueTask(anchor: string, placement: QueuePlacement): Promise<QueuePlacementStatus | undefined> {
    if (!queuePlacement || !beginWork()) return;
    try {
      const { status } = await call<{ status: QueuePlacementStatus }>("queue_reorder", {
        id: queuePlacement.id,
        expected_priority: queuePlacement.priority,
        anchor_id: anchor,
        placement,
      });
      if (status === "stale") return status;
      setQueuePlacement(null);
      if (status === "moved") setFilter(current => ({ ...current, sort: "队列顺序", sortDirection: "default" }));
      notify(workspaceText(status === "moved" ? "queueOrderUpdated" : "queueMoveUnchanged"));
      return status;
    } finally {
      finishWork();
    }
  }

  async function changeSelectedPriority(change: QueuePriorityAction) {
    if (!queuePriorityIds.length || !beginWork()) return;
    try {
      const { affected, skipped } = await call<{ affected: number; skipped: number }>("queue_priority_batch", { ids: queuePriorityIds, ...change });
      setQueuePriorityIds([]);
      if (affected) setFilter(current => ({ ...current, sort: "队列顺序", sortDirection: "default" }));
      notify(workspaceText("priorityUpdated", { count: affected, skipped: skipped ? workspaceText("prioritySkipped", { count: skipped }) : "" }));
    } catch (e) { notify(message(e)); } finally { finishWork(); }
  }

  async function exportLinks(ids?: string[]) {
    if (ids?.length === 0 || !beginWork()) return;
    setBatchMenu(false);
    try {
      const { text, count } = await loadTaskLinks(ids);
      if (!text) { notify(workspaceText("noLinks")); return; }
      await copyToClipboard(workspaceText("exportClipboard"), text);
      notify(workspaceText("exportCopied", { count }));
      closeSelection();
    } catch (e) { notify(message(e)); } finally { finishWork(); }
  }

  async function sendSelectedToDesktop(ids: string[]) {
    if (!ids.length || !beginWork()) return;
    try {
      const { text } = await loadTaskLinks(ids);
      if (!text) { notify(workspaceText("noLinks")); return; }
      closeSelection();
      setLanDrop({ sendText: text });
    } catch (e) { notify(message(e)); } finally { finishWork(); }
  }

  async function handleTaskDownloadLink(id: string, destination: "clipboard" | "computer") {
    if (!beginWork()) return;
    try {
      const { text } = await loadTaskLinks([id]);
      if (!text) { notify(workspaceText("noLinks")); return; }
      if (destination === "computer") {
        setDetails("");
        setLanDrop({ sendText: text });
      } else {
        await copyToClipboard(workspaceText("downloadLink"), text);
        notify(workspaceText("copiedLink"));
      }
    } catch (e) { notify(message(e)); } finally { finishWork(); }
  }

  async function exportSelectedTasks(ids: string[]) {
    if (!ids.length || !beginWork()) return;
    setBatchMenu(false);
    try {
      const notice = await saveTaskListJson(ids);
      if (notice) notify(notice);
    } catch (e) { notify(message(e)); } finally { finishWork(); }
  }

  async function exportTask(task: TaskMediaFile) {
    const file = singleTaskMediaFile(task);
    if (!file) { setDetails(task.id); return; }
    try {
      const res = await call<ExportResult | boolean | null>("export", taskFileArgs(file));
      if (res !== null) notify(typeof res === "object" && res?.name ? workspaceText("savedFileAs", { name: res.name }) : workspaceText("savedFile"));
    } catch (e) { notify(message(e)); }
  }
  const shareTask = (task: TaskMediaFile) => {
    const file = singleTaskMediaFile(task);
    if (file) void call("share_file", taskFileArgs(file)).then(() => notify(workspaceText("systemShare"))).catch(e => notify(message(e)));
  };
  const openExternalTask = (task: TaskMediaFile) => void call("open", taskFileArgs(task)).catch(e => notify(message(e)));
  const paste = () => void call<string>("clipboard").then(text => { presentComposer({ text }, "open"); if (!text) notify(workspaceText("emptyClipboard")); }).catch(e => notify(message(e)));
  const confirmRemove = (ids: string[], archive = false) => {
    if (ids.length) { setArchiveOnly(archive); setDeleting(ids); }
  };
  function openPlayerFor(task: TaskMediaFile, queue?: TaskMediaFile[]) {
    const file = singleTaskMediaFile(task);
    if (!file) { setDetails(task.id); return; }
    setPlayerState({ task: file, playlist: mediaQueueFor(file, queue, playableQueue) });
  }
  async function openLocalPlayer() {
    if (pickingLibraryVideos || pickingLibraryImages) return;
    setPickingLibraryVideos(true);
    try {
      const { videos, skipped } = await pickLocalVideos();
      if (videos.length > 0) setPlayerState({ task: videos[0], playlist: videos });
      if (skipped) notify(workspaceText("localVideosSkipped", { count: skipped }));
    } catch (error) { notify(message(error)); }
    finally { setPickingLibraryVideos(false); }
  }
  async function openLocalImages() {
    if (pickingLibraryImages || pickingLibraryVideos) return;
    setPickingLibraryImages(true);
    try {
      const { images, skipped } = await pickLocalImages();
      if (images.length > 0) setViewerState({ image: images[0], images });
      if (skipped) notify(workspaceText("localImagesSkipped", { count: skipped }));
    } catch (error) { notify(message(error)); }
    finally { setPickingLibraryImages(false); }
  }
  const openBtPreview = (task: DownloadTask, file: BtFileEntry) => {
    setDetails("");
    const preview = { ...task, file_name: file.path, total_bytes: file.length_bytes, downloaded_bytes: file.downloaded_bytes ?? 0 };
    setPlayerState({ task: preview, playlist: [preview], downloadPreview: { kind: "bt", fileIndex: file.index } });
  };
  const openHttpPreview = (task: DownloadTask) => {
    setDetails("");
    setPlayerState({ task, playlist: [task], downloadPreview: { kind: "http" } });
  };
  function openViewerFor(task: TaskMediaFile, images?: TaskMediaFile[]) {
    const file = singleTaskMediaFile(task);
    if (!file) { setDetails(task.id); return; }
    setViewerState({ image: file, images: mediaQueueFor(file, images, imageGallery) });
  }
  function openMediaFromRow(file: TaskMediaFile, kind: "audio" | "image" | "video") {
    if (systemMediaOpen) openExternalTask(file);
    else if (kind === "image") openViewerFor(file);
    else openPlayerFor(file);
  }
  const handleLanSessionsSynced = useCallback((summary: LanDropSyncedSessions) => {
    if (!summary || summary.count <= 0) return;
    setSessionsRevision(rev => rev + 1);
    const names = (summary.site_names?.length ? summary.site_names : summary.site_ids ?? [])
      .map(item => item.trim())
      .filter(Boolean);
    const sep = workspaceText("lan.siteListSep");
    const preview = names.length
      ? (names.length > 3
        ? `${names.slice(0, 3).join(sep)}${workspaceText("lan.siteListMore")}`
        : names.join(sep))
      : "";
    notify(preview
      ? workspaceText("lan.sessionsSyncedWithNames", { count: summary.count, sites: preview })
      : workspaceText("lan.sessionsSynced", { count: summary.count }));
  }, [notify]);

  const openUpdateModal = (res: AppUpdateCheckResult) => { setUpdateProgress(null); setUpdateModal(res); };
  const inSubPage = mainTab === "settings" && settingsSub !== null;
  const openSettingsSub = useCallback((next: SettingsSubPage | null, returnSub: SettingsHubSubPage | null = null) => {
    setSettingsSub(next);
    setSettingsReturnSub(next ? returnSub : null);
  }, []);
  const backFromExternalSub = useCallback(() => {
    setSettingsSub(settingsReturnSub);
    setSettingsReturnSub(null);
  }, [settingsReturnSub]);
  const settingsShowingHub = settingsSub === null || isHubSubPage(settingsSub);

  useEffect(() => {
    if (!completionPreviewId || draft) return;
    const completed = tasks.find(item => item.id === completionPreviewId && item.status === "completed");
    const task = completed ? singleTaskMediaFile(completed) : undefined;
    setCompletionPreviewId("");
    if (!task || document.hidden || mainTab !== "tasks" || playerState || viewerState || details || menuTaskId || queuePlacement
      || lanDrop || quickSpeedOpen || batchTagIds.length || filterOpen || batchMenu || deleting.length || completedClear.length || historyRedownload.length || selecting || search || working || updateModal) return;
    const kind = previewKind(task.file_name);
    if (kind === "image") setViewerState({ image: task, images: imageGallery });
    else if (kind === "video" || kind === "audio") setPlayerState({ task, playlist: playableQueue });
  }, [completionPreviewId, draft, tasks, mainTab, playerState, viewerState, details, menuTaskId, queuePlacement,
    lanDrop, quickSpeedOpen, batchTagIds.length, filterOpen, batchMenu, deleting.length, completedClear.length, historyRedownload.length, selecting, search, working, updateModal, imageGallery, playableQueue]);

  return <main className={"app" + (inSubPage ? " isSubPage" : "") + (selecting && mainTab === "tasks" ? " isSelectingMode" : "")} data-has-update={hasUpdate ? "true" : undefined}>
    {!inSubPage && <header className="topBar">
      <div className={"topBrand" + (mainTab === "tasks" && activeTasks.length > 0 ? " topBrandWithSpeed" : "")}>
        <img src={icon} width="26" height="26" alt="" />
        <h1 key={`${mainTab}:${locale}`}>{t(PAGE_LABELS[mainTab])}</h1>
        {mainTab === "tasks" && activeTasks.length > 0 && <button
          type="button"
          className={"speedPill num" + (quickSpeedOpen ? " isOpen" : "")}
          aria-expanded={quickSpeedOpen}
          aria-label={t("quickSpeedOpen", { speed: bytes(speed) })}
          onClick={() => { setToast(""); setMenuTaskId(""); setBatchMenu(false); setQuickSpeedOpen(open => !open); }}
        >
          <span className={"speedPulseDot" + (speed > 0 ? " isLive" : "")} aria-hidden="true" />
          <span>{bytes(speed)}/s</span>
          <ChevronDown className="speedPillCaret" aria-hidden="true" />
        </button>}
        {mainTab === "media" && completedMedia.length > 0 && <span className="mediaStatPill num">
          {mediaTotalBytes > 0
            ? mediaText("library.summary", { count: completedMedia.length, size: bytes(mediaTotalBytes) })
            : mediaText("library.summaryCount", { count: completedMedia.length })}
        </span>}
      </div>
      {mainTab === "tasks" && <div className="iconGroup">
        <button className="icon" aria-label={t("searchButton")} aria-pressed={search} onClick={() => {
          const next = !search;
          setMenuTaskId("");
          setSearch(next);
          setQuery("");
          if (next) setFilterOpen(false);
        }}><Search /></button>
        <button className="icon badgeHost" aria-label={t("filterButton")} aria-pressed={filterOpen} onClick={() => {
          setMenuTaskId("");
          setFilterOpen(open => {
            const next = !open;
            if (next && search && !query.trim()) setSearch(false);
            return next;
          });
        }}>
          <Filter />{activeFilterCount > 0 && <em className="dotBadge">{activeFilterCount}</em>}
        </button>
        <button className="icon" aria-label={t("multiSelect")} aria-pressed={selecting} disabled={working || (!selecting && !visible.length)}
          onClick={() => {
            setMenuTaskId("");
            if (selecting) closeSelection();
            else {
              setFilterOpen(false);
              if (search && !query.trim()) setSearch(false);
              setSelecting(true);
            }
          }}><CopyCheck /></button>
        <button className="icon" data-batch-menu-toggle="true" aria-label={t("batch")} aria-expanded={batchMenu} aria-pressed={batchMenu} disabled={!ready}
          onClick={() => { setMenuTaskId(""); setQuickSpeedOpen(false); setBatchMenu(open => !open); }}><MoreVertical /></button>
      </div>}
      {mainTab === "media" && <div className="iconGroup">
        <button
          type="button"
          className="icon"
          data-media-search-toggle="true"
          aria-label={mediaText("library.search")}
          aria-pressed={mediaSearchOpen || Boolean(mediaQuery.trim())}
          onClick={() => {
            if (mediaSearchOpen || mediaQuery) {
              setMediaSearchOpen(false);
              setMediaQuery("");
            } else {
              setMediaSearchOpen(true);
            }
          }}
        >
          <Search />
        </button>
        {isNativePlayerBridgeAvailable() && <>
          <button
            type="button"
            className="icon"
            data-media-import-video="true"
            aria-label={mediaText("library.pickVideo")}
            disabled={pickingLibraryVideos || pickingLibraryImages}
            onClick={() => void openLocalPlayer()}
          >
            <FolderOpen />
          </button>
          <button
            type="button"
            className="icon"
            data-media-import-image="true"
            aria-label={mediaText("library.pickImage")}
            disabled={pickingLibraryVideos || pickingLibraryImages}
            onClick={() => void openLocalImages()}
          >
            <ImageIcon />
          </button>
        </>}
        <button
          type="button"
          className="icon"
          data-media-layout-toggle="true"
          aria-label={mediaLayout === "grid" ? mediaText("library.listView") : mediaText("library.gridView")}
          aria-pressed={mediaLayout === "list"}
          onClick={() => setMediaLayout(current => (current === "grid" ? "list" : "grid"))}
        >
          {mediaLayout === "grid" ? <List /> : <LayoutGrid />}
        </button>
      </div>}
      {mainTab === "settings" && <div className="iconGroup">
        <button
          type="button"
          className="icon"
          data-settings-search-toggle="true"
          aria-label={settingsText("searchSettingsLabel")}
          aria-pressed={settingsSearchOpen}
          onClick={() => setSettingsSearchOpen(open => !open)}
        >
          <Search />
        </button>
      </div>}
    </header>}

    {mainTab === "tasks" && <div className="mainTabPanel" id={panelId("tasks")} role="tabpanel"
      data-tab-dir={tabDir !== "none" ? tabDir : undefined}
      aria-labelledby={selecting ? undefined : tabId("tasks")} aria-label={selecting ? t("page.tasks") : undefined}>
      {hasUpdate && !updateBannerDismissed && updateResult && <div className="updateBanner" role="status">
        <div className="updateBannerInfo">
          <span className="updateBadgeIcon" aria-hidden="true"><ArrowUpCircle size={14} /></span>
          <span className="updateBannerText">{t("newVersion", { version: updateResult.latest!.version })}</span>
        </div>
        <div className="updateBannerActions">
          <button type="button" className="updateActionBtn" onClick={() => openUpdateModal(updateResult)}>{t("viewUpdate")}</button>
          <button type="button" className="updateDismissBtn" aria-label={t("dismissUpdate")} onClick={() => setUpdateBannerDismissed(true)}><X size={14} aria-hidden="true" /></button>
        </div>
      </div>}
      <div className="wsToolbarRow">
        {search && <div className="search wsSearch"><Search /><input autoFocus value={query} onChange={e => setQuery(e.target.value)} placeholder={t("searchInput")} aria-label={t("searchInput")} />
          {query && <span className="searchCount">{t("searchCount", { count: visible.length })}</span>}
          {query && <button type="button" className="icon searchClear" aria-label={t("clearSearch")} onClick={() => setQuery("")}><X /></button>}</div>}
        <SegmentedSlider className="tabs" options={statusOptions} value={statusTab} variant="pill" size="sm" ariaLabel={t("taskCategories")}
          onChange={item => { if (item !== statusTab) setListRevealTick(tick => tick + 1); setStatusTab(item); closeSelection(); }} />
      </div>
      {(tasks.length > 0 || savedViews.length > 0) && <div className="quickStrip">
        <div className="quickStripScroll">
          {tasks.length > 0 && <div className="typeStrip" role="group" aria-label={t("fileTypeFilters")}>
            {FILE_TYPE_TABS.map(item => <button key={item} type="button" className={"typePill" + (typeTab === item ? " active" : "")}
              aria-pressed={typeTab === item} onClick={() => { if (item !== typeTab) setListRevealTick(tick => tick + 1); setTypeTab(item); }}>{t(FILE_TYPE_LABELS[item])}</button>)}
          </div>}
          <SavedViewsStrip views={savedViews} filter={filter} onApply={v => {
            const next = normalizeSavedFilter(v.filter);
            setFilter(sameFilter(filter, next) ? EMPTY_FILTER : next);
          }} />
        </div>
        {tasks.length > 0 && <>
          <span className="quickStripDivider" aria-hidden="true" />
          <button
            type="button"
            className={"quickSortBtn" + (isCustomSort ? " active" : "")}
            data-task-sort={filter.sort}
            aria-label={`${t("taskSort")} · ${t(SORT_LABELS[filter.sort])}`}
            title={`${t("taskSort")} · ${t(SORT_LABELS[filter.sort])}`}
            onClick={cycleTaskSort}
          >
            <span>{t(SHORT_SORT_LABELS[filter.sort])}{quickSortDirMark}</span>
            <ArrowUpDown aria-hidden="true" />
          </button>
        </>}
      </div>}
      {filterOpen && <InlineFilterDrawer filter={filter} onChange={setFilter} onClear={() => setFilter(EMPTY_FILTER)} />}
      {!filterOpen && <ActiveFilterBar filter={filter} dateField={dateField} tags={tags} onChange={setFilter} onClear={() => setFilter(EMPTY_FILTER)} />}
      {startupRecovery && !selecting && <section className="startupRecovery" aria-label={t("startupCheck")}>
        <p role="status">
          {startupRecovery.interrupted_count > 0 && t("interrupted", { count: startupRecovery.interrupted_count })}
          {startupRecovery.interrupted_count > 0 && startupRecovery.dropped_shards > 0 && t("separator")}
          {startupRecovery.dropped_shards > 0 && t("droppedParts", { count: startupRecovery.dropped_shards })}
        </p>
        <button type="button" className="textBtn compactBtn" onClick={openStartupRecovery}>{t("viewRecovery")}</button>
        <button type="button" className="icon" aria-label={t("dismissRecovery")} onClick={dismissStartupRecovery}><X /></button>
      </section>}
      {!online && <p className="offline" role="status">{t("offline")}</p>}
      {online && metered && meteredPaused.length > 0 && <div className="meteredBar" role="status">
        <span>{t("meteredPaused", { count: meteredPaused.length })}</span>
        <button type="button" className="textBtn compactBtn" disabled={working} onClick={() => void batch(meteredPaused, "resume")}>{t("continueAnyway")}</button>
      </div>}
      <section className="list" aria-label={t("downloadList")}>
        {!ready ? <div className="empty"><p>{loadError ?? t("loading")}</p>{loadError !== null && <button onClick={load}>{t("retry")}</button>}</div> :
          visible.length ? <div className="taskListGroup" data-reveal={listRevealTick === 0 ? undefined : (listRevealTick % 2 === 1 ? "a" : "b")}>{visible.map(t => <TaskRow key={t.id} task={t} selecting={selecting} selected={selecting && selectedSet.has(t.id)}
            open={() => selecting ? !working && toggle(t.id) : setDetails(t.id)} action={action => runTaskControl(t.id, action)}
            onLongSelect={() => { if (!working) { setSelecting(true); setSelected([t.id]); } }}
            onOpenMedia={openMediaFromRow}
            systemMediaOpen={systemMediaOpen} menuOpen={menuTaskId === t.id}
            onMenu={() => { setQuickSpeedOpen(false); setBatchMenu(false); setMenuTaskId(prev => prev === t.id ? "" : t.id); }} />)}</div> :
            <div className="empty wsEmpty" data-reveal={listRevealTick === 0 ? undefined : (listRevealTick % 2 === 1 ? "a" : "b")}>
              <span className={"wsEmptyIconWrap is" + (emptyMode === "filter" ? "Filter" : emptyMode === "history" ? "History" : emptyMode === "default" ? "Default" : "Category")} aria-hidden="true">
                <span className="wsEmptyIconInner">
                  {emptyMode === "filter" ? <SearchX strokeWidth={1.5} /> : emptyMode === "history" ? <History strokeWidth={1.5} /> : <Inbox strokeWidth={1.5} />}
                </span>
              </span>
              <h2>{t(emptyMode === "filter" ? "noMatches" : emptyMode === "history" ? "noHistory" : emptyMode === "category" ? "nothingInCategory" : "noDownloads")}</h2>
              <p>{t(emptyMode === "filter" ? "changeFilters" : emptyMode === "history" ? "emptyHistoryHint" : emptyMode === "category" ? "checkOtherCategories" : "createHint")}</p>
              <div className="wsEmptyActions">
                {emptyMode === "filter" && (
                  <button type="button" className="wsEmptyBtnPrimary" onClick={() => { setQuery(""); setTypeTab("全部"); setFilter(EMPTY_FILTER); }}>
                    <RotateCcw />{t("clearFilters")}
                  </button>
                )}
                {(emptyMode === "category" || (emptyMode === "history" && tasks.length > 0)) && (
                  <button type="button" className="wsEmptyBtnSecondary" onClick={() => setStatusTab("全部")}>
                    {t("emptyViewAllTasks")}
                  </button>
                )}
                {!tasks.length && emptyMode !== "filter" && (
                  <>
                    <button type="button" className="paste wsEmptyBtnPrimary" onClick={paste}><ClipboardPaste />{t("pasteLink")}</button>
                    <button type="button" className="wsEmptyBtnSecondary" onClick={() => setLanDrop({})}><Laptop />{t("emptyLanReceive")}</button>
                  </>
                )}
              </div>
            </div>}
      </section>
    </div>}

    {mainTab === "media" && <section className="mainPane" id={panelId("media")} role="tabpanel"
      data-tab-dir={tabDir !== "none" ? tabDir : undefined} aria-labelledby={tabId("media")}>
      <MediaLibraryView tasks={tasks}
        layout={mediaLayout} onLayoutChange={setMediaLayout}
        searchOpen={mediaSearchOpen} onSearchOpenChange={setMediaSearchOpen}
        query={mediaQuery} onQueryChange={setMediaQuery}
        onOpenPlayer={systemMediaOpen ? openExternalTask : openPlayerFor}
        onOpenViewer={systemMediaOpen ? openExternalTask : openViewerFor}
        onOpenLocalVideos={isNativePlayerBridgeAvailable() ? () => void openLocalPlayer() : undefined} pickingLocalVideos={pickingLibraryVideos}
        onOpenLocalImages={isNativePlayerBridgeAvailable() ? () => void openLocalImages() : undefined} pickingLocalImages={pickingLibraryImages}
        onExport={t => void exportTask(t)} onInspectTask={t => { selectMainTab("tasks"); setDetails(t.id); }} onGoTasks={() => selectMainTab("tasks")} />
    </section>}

    {mainTab === "settings" && <section className={"mainPane" + (inSubPage ? " subHost" : "")} id={panelId("settings")} role="tabpanel"
      data-tab-dir={tabDir !== "none" ? tabDir : undefined} aria-labelledby={tabId("settings")}>
      <div className={"settingsKeepAlive" + (inSubPage ? " isSubHost" : "")} hidden={!settingsShowingHub}>
        <Settings version={version} themeMode={themeMode} onThemeChange={setThemeMode} tags={tags} tasks={tasks} sessionsRevision={sessionsRevision} online={online} metered={metered}
          onTagsReload={loadTags} onSavedViewsReload={loadSavedViews} discardClipboard={() => setCopied(undefined)} appInfo={appInfo}
          subPage={settingsShowingHub ? settingsSub : null}
          onReview={() => setToast("")} backupBackRef={backupBackRef}
          completedHistory={completedHistory} onCompletedHistorySave={saveHistoryPolicy}
          updateResult={updateResult} onOpenSubPage={openSettingsSub} onOpenUpdateModal={openUpdateModal}
          onOpenLanDrop={() => setLanDrop({})} onNotify={notify}
          searchOpen={settingsSearchOpen} onSearchOpenChange={setSettingsSearchOpen} />
      </div>
      {settingsSub === "about" && <AboutPage version={version} appInfo={appInfo} updateResult={updateResult}
        autoCheckUpdate={autoCheckUpdate} checkingUpdate={checkingUpdate} lastCheckedAt={lastCheckedAt}
        onBack={backFromExternalSub} onCheckUpdate={() => checkAppUpdate(false)}
        onToggleAutoCheck={toggleAutoCheck} onOpenUpdateModal={openUpdateModal} onNotify={notify} />}
      {settingsSub === "categories" && <CategoryAndTemplatesPage onBack={backFromExternalSub} onNotify={notify} />}
      {settingsSub === "sessions" && <MediaSessionsPage onBack={backFromExternalSub} onNotify={notify}
        onOpenLanDrop={() => setLanDrop({})} refreshKey={sessionsRevision} />}
      {settingsSub === "rules" && <RulesAndPresetsPage onBack={backFromExternalSub} onNotify={notify} />}
      {settingsSub === "schedule" && <ScheduleAndStatsPage tasks={tasks} onBack={backFromExternalSub} onNotify={notify} />}
    </section>}

    {mainTab === "tasks" && ready && !selecting && (
      <button className="fab" aria-label={t("newDownload")} onClick={() => presentComposer({}, "open")}>
        <span className="fabEmblem" aria-hidden="true"><FabCatMark /></span>
        <span className="fabLabel">{t("newDownloadShort")}</span>
        <span className="fabPlus" aria-hidden="true"><Plus size={14} strokeWidth={2.6} /></span>
      </button>
    )}

    {selecting && mainTab === "tasks" ? <TaskSelectionBar count={selectedIds.length} visibleCount={visible.length}
      allSelected={allVisibleSelected} working={working} canPause={toPause.length > 0}
      resumeMode={historySelected ? "redownload" : "continue"} canResume={historySelected ? toRedownload.length > 0 : toResume.length > 0}
      canPrioritize={canPrioritize} onPriority={() => { setToast(""); setQueuePriorityIds(selectedIds); }}
      onTag={() => { setToast(""); setBatchTagIds(selectedIds); }}
      onToggleAll={selectVisible} onClose={closeSelection} onPause={() => void batch(toPause, "pause")}
      onResume={() => {
        if (!historySelected) { void batch(toResume, "resume"); return; }
        setToast("");
        setHistoryRedownload(toRedownload.map(({ id, status, completed_at }) => ({ id, status, completed_at })));
      }} onSendToDesktop={() => void sendSelectedToDesktop(selectedIds)}
      onExport={() => void exportLinks(selectedIds)} onRemove={() => confirmRemove(selectedIds)} />
      : !inSubPage && <BottomNav current={mainTab} onSelect={t => { closeSelection(); setSettingsSub(null); setSettingsReturnSub(null); setSettingsSearchOpen(false); selectMainTab(t); }}
      activeCount={activeTasks.length} mediaCount={completedMedia.length} />}

    {toast && (() => {
      const tone = toastTone(toast);
      const ToastIcon = tone === "success" ? CheckCircle2 : tone === "warn" ? AlertCircle : Info;
      return <div className={`toast wsToast is-${tone}`} role="status" onClick={() => setToast("")}><ToastIcon className="wsToastIcon" aria-hidden="true" /><span>{toast}</span></div>;
    })()}
    {draft && <Composer key={draft.key} input={draft.input} close={() => closeComposer(draft.key)} waitingShares={waiting}
      backRef={composerBackRef}
      suspended={!!(chosen || playerState || viewerState || lanDrop || queuePlacement || updateModal || quickSpeedOpen || batchMenu || deleting.length) || mainTab !== "tasks"} onLocateTask={locateComposerTask}
      onConfirmation={() => setToast("")}
      added={n => { closeComposer(draft.key); setMainTab("tasks"); setStatusTab("全部"); notify(workspaceText("added", { count: n })); }} />}
    {chosen && !deleting.length && <TaskDetail key={chosen.id} task={chosen} initialRestart={initialRestart}
      backRef={detailBackRef}
      queueKey={queueKey} allTags={tags} taskTags={taskTags[chosen.id] || []}
      onTagsChanged={(id, next) => setTaskTags(prev => ({ ...prev, [id]: next }))}
      onTagCreated={tag => setTags(prev => [...prev.filter(item => item.id !== tag.id), tag].sort((a, b) => a.name.localeCompare(b.name)))}
      onOpenPlayer={openPlayerFor} onOpenViewer={openViewerFor} systemMediaOpen={systemMediaOpen}
      onOpenBtPreview={openBtPreview} onOpenHttpPreview={openHttpPreview}
      onOpenSettings={() => { setSettingsSub(null); setMainTab("settings"); }}
      onCopyLink={() => void handleTaskDownloadLink(chosen.id, "clipboard")} onSendToDesktop={() => void handleTaskDownloadLink(chosen.id, "computer")}
      onNotify={notify}
      close={() => setDetails("")} remove={() => confirmRemove([chosen.id])} />}
    {menuTask && <TaskQuickMenu task={menuTask} close={() => setMenuTaskId("")} onDetail={() => setDetails(menuTask.id)}
      onAction={a => runTaskControl(menuTask.id, a)} onPlay={() => openPlayerFor(menuTask)} onViewImage={() => openViewerFor(menuTask)}
      systemMediaOpen={systemMediaOpen} onOpenSystem={openExternalTask}
      onPinTop={() => void call("task_update_advanced", { id: menuTask.id, move_to_top: true }).then(() => notify(workspaceText("pinned"))).catch(e => notify(message(e)))}
      queue={menuQueue ? { ...menuQueue, up: menuQueue.up && !working, down: menuQueue.down && !working,
        onMove: direction => void moveQueue(menuTask.id, direction),
        onPickPlacement: () => { setToast(""); setQueuePlacement({ id: menuTask.id, priority: menuTask.priority }); } } : null}
      onShare={() => shareTask(menuTask)} onExport={() => void exportTask(menuTask)}
      onSendToDesktop={() => void handleTaskDownloadLink(menuTask.id, "computer")} onCopyUrl={() => void handleTaskDownloadLink(menuTask.id, "clipboard")}
      onArchive={() => confirmRemove([menuTask.id], true)} onRemove={() => confirmRemove([menuTask.id])} />}
    {lanDrop && <LanDropSheet initialUri={lanDrop.uri} initialSendText={lanDrop.sendText} close={() => setLanDrop(null)}
      backRef={lanDropBackRef}
      onSessionsSynced={handleLanSessionsSynced}
      onPullLinks={(pulledLinks, device) => { setLanDrop(null); setMainTab("tasks"); presentComposer({ text: pulledLinks.join("\n") }, "share"); notify(workspaceText("pulledLinks", { device, count: pulledLinks.length })); }} />}
    {queuePriorityIds.length > 0 && <QueuePrioritySheet count={queuePriorityIds.length} working={working}
      close={() => setQueuePriorityIds([])} onSelect={change => void changeSelectedPriority(change)} />}
    {batchTagIds.length > 0 && <BatchTagSheet taskIds={batchTagIds} allTags={tags} taskTags={taskTags} working={working}
      backRef={batchTagBackRef}
      close={() => setBatchTagIds([])}
      onTagCreated={tag => setTags(prev => [...prev.filter(item => item.id !== tag.id), tag].sort((a, b) => a.name.localeCompare(b.name)))}
      onTagsApplied={updates => setTaskTags(prev => ({ ...prev, ...updates }))}
      onNotify={notify} />}
    {quickSpeedOpen && <QuickSpeedSheet
      close={() => setQuickSpeedOpen(false)}
      onNotify={notify}
      onOpenSettings={() => { setQuickSpeedOpen(false); setSettingsSub(null); setMainTab("settings"); }}
    />}
    {queuePlacement && <QueuePositionSheet tasks={tasks} id={queuePlacement.id} priority={queuePlacement.priority}
      working={working} close={() => setQueuePlacement(null)} onMove={placeQueueTask} />}
    {historyRedownload.length > 0 && <HistoryRedownloadSheet tasks={confirmedRedownload}
      skippedCount={historyRedownload.length - confirmedRedownload.length} working={working}
      close={() => setHistoryRedownload([])} onConfirm={ids => { setHistoryRedownload([]); void batch(ids, "redownload"); }} />}
    {batchMenu && <BatchActionsDialog
      totalCount={tasks.length}
      selectedCount={selectedIds.length}
      pauseableCount={pauseableCount}
      resumableCount={resumableCount}
      completedCount={counts["已完成"]}
      working={working}
      close={() => setBatchMenu(false)}
      onQuickSpeed={() => { setToast(""); setQuickSpeedOpen(true); }}
      onLanDrop={() => setLanDrop({})}
      onExportAll={() => void exportLinks()}
      onExportSelected={() => void exportSelectedTasks(selectedIds)}
      onPauseAll={() => void runGlobalBatch("pause_all")}
      onResumeAll={() => void runGlobalBatch("resume_all")}
      onClearCompleted={reviewCompletedClear}
    />}
    {completedClear.length > 0 && <ClearCompletedDialog
      tasks={confirmedCompletedTasks}
      working={working}
      close={() => setCompletedClear([])}
      onConfirm={() => void clearCompletedRecords()}
    />}
    {deleting.length > 0 && <DeleteConfirmDialog
      tasks={deletingTasks}
      count={deleting.length}
      archiveOnly={archiveOnly}
      canArchive={canArchive}
      working={working}
      close={() => { if (!working) setDeleting([]); }}
      onArchive={() => void batch(deleting, "archive")}
      onRemoveRecords={() => void batch(deleting, "remove")}
      onDeleteFiles={() => void batch(deleting, "remove", true)}
    />}
    {updateModal && <UpdateModal result={updateModal} progress={updateProgress} backRef={updateModalBackRef} onClose={() => { setUpdateModal(null); setUpdateProgress(null); }} onNotify={notify} />}
    {playerState && <MobilePlayerView task={playerState.task} playlist={playerState.playlist} downloadPreview={playerState.downloadPreview} onClose={() => setPlayerState(null)}
      onSelectTask={next => setPlayerState(prev => prev ? { ...prev, task: next } : null)}
      onOpenExternal={playerState.downloadPreview ? undefined : openExternalTask}
      onExport={playerState.downloadPreview ? undefined : t => void exportTask(t)} />}
    {viewerState && <MobileImageViewer image={viewerState.image} images={viewerState.images} onClose={() => setViewerState(null)}
      onSelectImage={next => setViewerState(prev => prev ? { ...prev, image: next } : null)} onOpenExternal={openExternalTask}
      onExport={t => void exportTask(t)} onInspectTask={t => { setViewerState(null); setMainTab("tasks"); setDetails(t.id); }} />}
  </main>;
}

function toastTone(text: string): "success" | "warn" | "info" {
  if (/失败|无法|错误|已满|无效|上限|为空|没有|请检查|未识别|failed|couldn’t|error|full|empty|invalid|cannot/i.test(text)) return "warn";
  if (/已|完成|保存|复制|清理|归档|暂停|恢复|更新|添加|带入|发送|置顶|同步|updated|copied|saved|cleared|archived|paused|resumed|added|received|sent|queued|removed|synced/i.test(text)) return "success";
  return "info";
}

function mediaQueueFor(file: TaskMediaFile, explicit: TaskMediaFile[] | undefined, all: TaskMediaFile[]): TaskMediaFile[] {
  const queue = explicit?.length ? explicit : file.fileRelative ? all.filter(item => item.id === file.id) : all;
  const active = taskMediaKey(file.id, file.fileRelative);
  if (!queue.some(item => taskMediaKey(item.id, item.fileRelative) === active)) return [file, ...queue];
  return queue.map(item => taskMediaKey(item.id, item.fileRelative) === active ? file : item);
}

function FabCatMark() {
  return (
    <svg viewBox="210 190 604 660" width="28" height="28" aria-hidden="true">
      <path className="fabCatBody" d="M512 822C356 822 244 714 244 554V444C244 366 258 292 284 242C298 216 328 216 354 238C384 264 408 294 434 292C460 290 486 284 512 284C538 284 564 290 590 292C616 294 640 264 670 238C696 216 726 216 740 242C766 292 780 366 780 444V554C780 714 668 822 512 822Z" />
      <path className="fabCatInner" d="M512 384v220m-86-84 86 86 86-86" fill="none" strokeWidth="64" strokeLinecap="round" strokeLinejoin="round" />
      <path className="fabCatBar" d="M398 692h228" fill="none" strokeWidth="64" strokeLinecap="round" />
      <circle className="fabCatEye" cx="374" cy="426" r="26" />
      <circle className="fabCatEye" cx="650" cy="426" r="26" />
    </svg>
  );
}

let bootSplashDismissed = false;
function dismissBootSplash() {
  if (bootSplashDismissed) return;
  bootSplashDismissed = true;
  const el = document.getElementById("bootSplash");
  if (!el) return;
  if (window.matchMedia?.("(prefers-reduced-motion: reduce)").matches) {
    el.remove();
    return;
  }
  const minHoldMs = 760;
  const elapsed = typeof performance !== "undefined" ? performance.now() : minHoldMs;
  const waitMs = Math.max(0, Math.round(minHoldMs - elapsed));
  window.setTimeout(() => {
    el.classList.add("isLeaving");
    window.setTimeout(() => el.remove(), 280);
  }, waitMs);
}

createRoot(document.getElementById("root")!).render(<App />);
