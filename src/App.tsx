import {
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
  type CSSProperties,
  type MouseEvent,
} from "react";
import { getCurrentWindow } from "@tauri-apps/api/window";
import { LogicalSize } from "@tauri-apps/api/dpi";
import { invoke } from "@tauri-apps/api/core";
import { listen } from "@tauri-apps/api/event";
import { onAction } from "@tauri-apps/plugin-notification";
import { readText } from "@tauri-apps/plugin-clipboard-manager";
import {
  AlertCircle,
  AlertTriangle,
  Archive,
  BarChart3,
  Check,
  ChevronDown,
  Command,
  Download,
  ExternalLink,
  FolderOpen,
  Images,
  LayoutGrid,
  List,
  ListFilter,
  LoaderCircle,
  PanelRightClose,
  PanelRightOpen,
  Pause,
  Play,
  Plus,
  RefreshCw,
  Search,
  Settings,
  ShieldCheck,
  Smartphone,
  Trash2,
  Unplug,
  X,
} from "lucide-react";
import { api, isDesktop } from "./api";
import { setLocale, t, useLocale } from "./i18n";
import type {
  AdvancedFilter,
  AppSettings,
  ColorScheme,
  DeepLinkReceivedPayload,
  DownloadTask,
  FilterKey,
  MeteredNetworkDetectedPayload,
  PowerAction,
  PowerActionState,
  QuickView,
  SelfcheckReport,
  Tag,
  TaskNotificationPayload,
  TaskStatus,
  TaskTagsMap,
  UpdateInfo,
} from "./types";
import { EMPTY_ADVANCED_FILTER } from "./types";
import {
  DEFAULT_SHORTCUTS,
  formatBytes,
  getCategories,
  getNav,
  isAdvancedFilterEmpty,
  isDownloadableUrl,
  matchesAdvancedFilter,
  matchesShortcut,
  newQuickViewId,
} from "./formatters";
import {
  defaultHistoryDateRange,
  HistoryDateFilter,
  matchesHistoryDate,
} from "./components/HistoryDateFilter";
import {
  PowerActionBanner,
  PowerActionButton,
} from "./components/PowerActionControl";
import { Select } from "./components/Select";
import { YouTubeCredentialsModal } from "./components/YouTubeCredentialsModal";
import {
  CatDownloadMark,
  EmptyState,
  inferCategory,
} from "./components/common/EmptyState";
import { modalEscapeStack } from "./components/common/Modal";
import { TaskRow, isVideoFile, isImageFile } from "./components/common/TaskRow";
import { BulkActionBar } from "./components/common/BulkActionBar";
import { NavSpeedSpark } from "./components/common/NavSpeedSpark";
import {
  applyWindowAppearance,
  Titlebar,
  usesDarkTheme,
  WindowResizeHandles,
} from "./components/common/Titlebar";
import { ContextMenu } from "./components/common/ContextMenu";
import { Details } from "./components/details/Details";
import { useDetailsDrawer } from "./components/details/useDetailsDrawer";
import { AdvancedFilterPanel } from "./components/modals/AdvancedFilterPanel";
import { ActiveFilterSummaryBar } from "./components/modals/ActiveFilterSummaryBar";
import {
  removeFilterChip,
  summarizeHistoryTasks,
} from "./components/modals/advanced-filter-model";
import { CloseConfirmDialog } from "./components/modals/CloseConfirmDialog";
import {
  DeleteConfirmDialog,
  type DeleteConfirmRequest,
} from "./components/modals/DeleteConfirmDialog";
import { NewTaskDialog } from "./components/modals/NewTaskDialog";
import { LanDropModal } from "./components/modals/LanDropModal";
import { collectSendableTaskLinks } from "./components/modals/lan-drop-links";
import { RenameDialog } from "./components/modals/RenameDialog";
import { RefreshUrlDialog } from "./components/modals/RefreshUrlDialog";
import { SpeedLimitDialog } from "./components/modals/SpeedLimitDialog";
import { UpdateModal } from "./components/UpdateModal";
import { AboutModal } from "./components/modals/AboutModal";
import { SettingsPage } from "./components/settings/SettingsPage";
import {
  arrayBufferToBase64,
  classifyDroppedFiles,
  extractDroppedUrls,
  MAX_DROPPED_TORRENT_BYTES,
} from "./drag-drop";
import {
  reorderTaskIdsWithinPriority,
  TASK_PRIORITY_PRESETS,
} from "./priority";
import { CommandPalette } from "./components/workspace/CommandPalette";
import { MediaGalleryView } from "./components/workspace/MediaGalleryView";
import {
  buildTaskFilePath,
  classifyGalleryMediaKind,
  computeTopDomains,
  filterAndSortGalleryItems,
  type GalleryKindFilter,
} from "./components/workspace/media-gallery-model";
import { QuickSpeedPopover } from "./components/workspace/QuickSpeedPopover";
import { WorkspaceInsightsView } from "./components/workspace/WorkspaceInsightsModal";
import {
  formatSpeedLimitKbps,
  SETTINGS_TARGET_SECTION_KEY,
} from "./components/workspace/workspace-hub-model";
import "./styles/workspace-hub.css";
import "./styles/media-gallery.css";

const GALLERY_COMPATIBLE_FILTERS: readonly FilterKey[] = [
  "all",
  "completed",
  "video",
  "images",
  "audio",
];

const defaults: AppSettings = {
  download_dir: "",
  concurrent_downloads: 3,
  connections_per_download: 8,
  speed_limit_kbps: 0,
  start_minimized: false,
  minimize_to_tray: true,
  close_to_tray: false,
  notifications: true,
  auto_start: true,
  theme: "system",
  accent_color: "blue",
  frosted_glass: false,
  scheduled_limit: null,
  bt_extra_trackers: "",
  language: "zh-CN",
  intercept_browser_downloads: true,
  min_file_size_mb: 0,
  clipboard_monitor: false,
  proxy_mode: "system",
  proxy_url: "",
  proxy_username: "",
  proxy_password: "",
  user_agent: "MaobuFetch/0.5",
  default_collision_policy: "rename",
  default_completion_action: "none",
  max_retries: 3,
  retry_base_seconds: 2,
  verify_after_download: false,
  media_tool_auto_update: true,
  yt_dlp_path: "",
  ffmpeg_path: "",
  ffprobe_path: "",
  youtube_po_token: "",
  low_memory_mode: false,
  window_width: 1024,
  window_height: 720,
  auto_scale_ui: false,
  open_file_action: "builtin",
  default_retry_policy: {
    connection_timeout_secs: 60,
    task_timeout_secs: null,
    max_retries: 5,
    backoff: "exponential",
    initial_backoff_ms: 1000,
    max_backoff_ms: 60000,
  },
  row_compact: false,
  detail_default_collapsed: true,
  color_scheme: "system",
  archive_days: 30,
  archive_threshold: 100,
  notify_on_complete: true,
  completion_notice_mode: "desktop",
  completion_notice_seconds: 180,
  progress_window_enabled: true,
  progress_window_always_on_top: true,
  notify_on_failure: true,
  notify_sound_enabled: true,
  notify_failure_sound_enabled: false,
  pac_script_path: null,
  metered_auto_pause: true,
  user_resumed_after_metered: false,
  shortcut_keys: DEFAULT_SHORTCUTS,
  auto_check_app_update: true,
};

const defaultPowerActionState: PowerActionState = {
  action: "none",
  phase: "idle",
  remaining_seconds: 0,
  target_count: 0,
};

let sharedAudioContext: AudioContext | null = null;
const getAudioContext = (): AudioContext | null => {
  if (typeof window === "undefined") return null;
  const AudioContextCtor =
    window.AudioContext ??
    (window as unknown as { webkitAudioContext?: typeof AudioContext })
      .webkitAudioContext;
  if (!AudioContextCtor) return null;
  if (!sharedAudioContext) {
    try {
      sharedAudioContext = new AudioContextCtor();
    } catch {
      return null;
    }
  }
  return sharedAudioContext;
};

const playTone = (
  ctx: AudioContext,
  frequency: number,
  startAt: number,
  durationMs: number
) => {
  const osc = ctx.createOscillator();
  const gain = ctx.createGain();
  osc.type = "sine";
  osc.frequency.value = frequency;
  const durationSec = durationMs / 1000;
  gain.gain.setValueAtTime(0, startAt);
  gain.gain.linearRampToValueAtTime(0.18, startAt + 0.01);
  gain.gain.exponentialRampToValueAtTime(0.0001, startAt + durationSec);
  osc.connect(gain);
  gain.connect(ctx.destination);
  osc.start(startAt);
  osc.stop(startAt + durationSec + 0.02);
};

const playNotificationSound = async (
  kind: "completed" | "failed"
): Promise<void> => {
  const ctx = getAudioContext();
  if (!ctx) return;
  try {
    if (ctx.state === "suspended") {
      await ctx.resume();
    }
  } catch {
    return;
  }
  const tones =
    kind === "completed"
      ? [
          { freq: 523.25, dur: 120 },
          { freq: 659.25, dur: 120 },
          { freq: 783.99, dur: 160 },
        ]
      : [
          { freq: 783.99, dur: 160 },
          { freq: 659.25, dur: 160 },
          { freq: 523.25, dur: 220 },
        ];
  let t = ctx.currentTime;
  for (const tone of tones) {
    playTone(ctx, tone.freq, t, tone.dur);
    t += tone.dur / 1000;
  }
};

export default function App() {
  const appWindow = useMemo(() => (isDesktop() ? getCurrentWindow() : null), []);
  const [tasks, setTasks] = useState<DownloadTask[]>([]);
  const tasksRef = useRef<DownloadTask[]>([]);
  const historyTaskIdsRef = useRef(new Set<string>());
  const pendingNotificationTaskRef = useRef<string | undefined>(undefined);
  useEffect(() => {
    tasksRef.current = tasks;
  }, [tasks]);
  const [settings, setSettings] = useState(defaults);
  const [loading, setLoading] = useState(true);
  const [fatal, setFatal] = useState<string>();
  const [filter, setFilter] = useState<FilterKey>("all");
  const [search, setSearch] = useState("");
  useLocale();

  useEffect(() => {
    if (settings.language) setLocale(settings.language);
  }, [settings.language]);

  const [historyDate, setHistoryDate] = useState(defaultHistoryDateRange);
  const [view, setView] = useState<"main" | "history" | "gallery" | "insights">("main");
  const [galleryKind, setGalleryKind] = useState<GalleryKindFilter>("all");
  const [historyStatusFilter, setHistoryStatusFilter] = useState<
    TaskStatus | "all"
  >("all");
  const [powerAction, setPowerAction] = useState(defaultPowerActionState);
  const [sort, setSort] = useState<{ key: keyof DownloadTask; desc: boolean }>({
    key: "queue_position",
    desc: false,
  });
  const [selected, setSelected] = useState(new Set<string>());
  const [primaryTaskId, setPrimaryTaskId] = useState<string | undefined>(
    undefined
  );
  const [showDetails, setShowDetails] = useState(false);
  const detailsDrawer = useDetailsDrawer(showDetails);
  const [newOpen, setNewOpen] = useState(false);
  const [settingsOpen, setSettingsOpen] = useState(false);
  const [categoriesExpanded, setCategoriesExpanded] = useState(true);
  const [showCloseConfirm, setShowCloseConfirm] = useState(false);
  const [deleteConfirm, setDeleteConfirm] =
    useState<DeleteConfirmRequest | null>(null);
  const [splash, setSplash] = useState(true);
  const [initialUrlFromClipboard, setInitialUrlFromClipboard] = useState("");
  const [toast, setToast] = useState<{ kind: "ok" | "error"; text: string }>();
  const [toastPaused, setToastPaused] = useState(false);
  const [context, setContext] = useState<{
    x: number;
    y: number;
    id: string;
  }>();
  const [aboutOpen, setAboutOpen] = useState(false);
  const [columnWidths, setColumnWidths] = useState<Record<string, number>>({});
  const [selfcheckToast, setSelfcheckToast] = useState<
    | {
        interrupted: number;
        dropped: number;
        taskIds: string[];
      }
    | undefined
  >();
  const [selfcheckPaused, setSelfcheckPaused] = useState(false);
  const [failurePaused, setFailurePaused] = useState(false);
  const [detectedUpdate, setDetectedUpdate] = useState<UpdateInfo | null>(null);
  const [updateModalOpen, setUpdateModalOpen] = useState(false);
  const [lanDropOpen, setLanDropOpen] = useState(false);
  const [lanDropInitialLinks, setLanDropInitialLinks] = useState<string[] | undefined>(
    undefined
  );
  const [commandPaletteOpen, setCommandPaletteOpen] = useState(false);
  const [quickSpeedOpen, setQuickSpeedOpen] = useState(false);

  const openLanDropWithLinks = (links: string[]) => {
    const valid = collectSendableTaskLinks(links.map((url) => ({ url })));
    if (valid.length === 0) {
      notifyRef.current(t("lanDrop.noSendableLinks"), "error");
      return;
    }
    setLanDropInitialLinks(valid);
    setLanDropOpen(true);
  };

  const openLanDropForTasks = (targetTasks: DownloadTask[]) => {
    openLanDropWithLinks(targetTasks.map((task) => task.url));
  };

  const dragRef = useRef<{
    taskId: string;
    startY: number;
    active: boolean;
    hoverId: string | null;
    sourceEl: HTMLElement;
    dropEl: HTMLElement | null;
  } | null>(null);

  const notifyRef = useRef<(text: string, kind?: "ok" | "error") => void>(
    () => {}
  );
  const refreshRef = useRef<() => Promise<void>>(() => Promise.resolve());
  const searchInputRef = useRef<HTMLInputElement>(null);

  const [renameTarget, setRenameTarget] = useState<DownloadTask | null>(null);
  const [speedLimitTarget, setSpeedLimitTarget] = useState<DownloadTask | null>(
    null
  );
  const [refreshUrlTarget, setRefreshUrlTarget] = useState<DownloadTask | null>(
    null
  );
  const [failureToast, setFailureToast] = useState<
    | {
        taskId: string;
        title: string;
        body: string;
      }
    | undefined
  >();
  const [youtubeModalTaskId, setYoutubeModalTaskId] = useState<string | null>(
    null
  );

  const [tags, setTags] = useState<Tag[]>([]);
  const [taskTags, setTaskTags] = useState<TaskTagsMap>({});
  const [advancedFilter, setAdvancedFilter] = useState<AdvancedFilter>(
    EMPTY_ADVANCED_FILTER
  );
  const [advancedFilterOpen, setAdvancedFilterOpen] = useState(false);
  const [quickViews, setQuickViews] = useState<QuickView[]>([]);

  const isDraggingSelection = useRef(false);
  const targetCheckedState = useRef(true);

  useEffect(() => {
    const resetDrag = () => {
      isDraggingSelection.current = false;
    };
    window.addEventListener("mouseup", resetDrag);
    window.addEventListener("blur", resetDrag);
    document.addEventListener("mouseleave", resetDrag);
    return () => {
      window.removeEventListener("mouseup", resetDrag);
      window.removeEventListener("blur", resetDrag);
      document.removeEventListener("mouseleave", resetDrag);
    };
  }, []);

  const handleCheckboxMouseDown = (
    taskId: string,
    isChecked: boolean,
    event: React.MouseEvent
  ) => {
    if (event.button !== 0) return;
    isDraggingSelection.current = true;
    targetCheckedState.current = !isChecked;
    setPrimaryTaskId(taskId);
    setSelected((current) => {
      const next = new Set(current);
      if (targetCheckedState.current) {
        next.add(taskId);
      } else {
        next.delete(taskId);
      }
      return next;
    });
  };

  const handleCheckboxMouseEnter = (taskId: string) => {
    if (!isDraggingSelection.current) return;
    setSelected((current) => {
      const next = new Set(current);
      if (targetCheckedState.current) {
        next.add(taskId);
      } else {
        next.delete(taskId);
      }
      return next;
    });
  };

  const taskEventSeq = useRef(0);
  const refresh = async () => {
    try {
      const seqBefore = taskEventSeq.current;
      const list = await api.list();
      setTasks(taskEventSeq.current !== seqBefore ? await api.list() : list);
      if (isDesktop()) {
        const [nextSettings, nextPowerAction] = await Promise.all([
          api.settings(),
          api.powerActionState(),
        ]);
        setSettings(nextSettings);
        setPowerAction(nextPowerAction);
      }
      setFatal(undefined);
    } catch (error) {
      setFatal(String(error));
    } finally {
      setLoading(false);
    }
  };

  const refreshTags = async () => {
    if (!isDesktop()) return;
    try {
      const [nextTags, nextTaskTags] = await Promise.all([
        api.tagList(),
        api.taskTagsListAll(),
      ]);
      setTags(nextTags);
      setTaskTags(nextTaskTags);
    } catch (error) {}
  };

  const QUICK_VIEWS_STORAGE_KEY = "maobu.quickViews";
  useEffect(() => {
    if (!isDesktop()) {
      try {
        const raw = localStorage.getItem(QUICK_VIEWS_STORAGE_KEY);
        if (raw) {
          const parsed = JSON.parse(raw) as QuickView[];
          if (Array.isArray(parsed)) setQuickViews(parsed);
        }
      } catch (error) {
        notifyRef.current(
          t("toasts.quickViewLoadFailed", { error: String(error) }),
          "error"
        );
      }
      return;
    }
    let cancelled = false;
    void (async () => {
      try {
        let views = await api.savedViewList();
        if (views.length === 0) {
          try {
            const raw = localStorage.getItem(QUICK_VIEWS_STORAGE_KEY);
            if (raw) {
              const parsed = JSON.parse(raw) as QuickView[];
              const valid = Array.isArray(parsed)
                ? parsed.filter(
                    (v) =>
                      v &&
                      typeof v.id === "string" &&
                      v.name &&
                      typeof v.name === "string" &&
                      v.filter &&
                      typeof v.filter === "object"
                  )
                : [];
              if (valid.length > 0) {
                await api.savedViewReplaceAll(valid);
                views = valid;
              }
            }
            localStorage.removeItem(QUICK_VIEWS_STORAGE_KEY);
          } catch (error) {
            notifyRef.current(
              t("toasts.quickViewLoadFailed", { error: String(error) }),
              "error"
            );
          }
        }
        if (!cancelled) setQuickViews(views);
      } catch (error) {
        notifyRef.current(
          t("toasts.quickViewLoadFailed", { error: String(error) }),
          "error"
        );
      }
    })();
    return () => {
      cancelled = true;
    };
  }, []);

  useEffect(() => {
    const reload = () => {
      void api.savedViewList().then(setQuickViews).catch((error) => {
        notifyRef.current(
          t("toasts.quickViewLoadFailed", { error: String(error) }),
          "error"
        );
      });
    };
    window.addEventListener("maobu:backup-restored", reload);
    return () => window.removeEventListener("maobu:backup-restored", reload);
  }, []);

  useEffect(() => {
    const handleContextMenu = (e: globalThis.MouseEvent) => e.preventDefault();
    document.addEventListener("contextmenu", handleContextMenu);

    const startTime = Date.now();
    void refresh().then(async () => {
      void refreshTags();
      const isSilent = isDesktop() ? await api.isSilentStartup().catch(() => false) : false;
      const elapsed = Date.now() - startTime;
      const delay = Math.max(0, 800 - elapsed);
      setTimeout(() => {
        const element = document.getElementById("splash-screen");
        const showWindowIfAllowed = () => {
          setSplash(false);
          if (isDesktop() && appWindow && !isSilent) {
            void appWindow.show();
            void appWindow.unminimize();
            void appWindow.setFocus();
          }
        };
        if (element) {
          element.classList.add("fade-out");
          setTimeout(showWindowIfAllowed, 300);
        } else {
          showWindowIfAllowed();
        }
      }, delay);
    });

    let unlisten: Array<() => void> = [];
    let disposed = false;
    const keep = (item: (() => void) | null | undefined) => {
      if (!item) return;
      if (disposed) item();
      else unlisten.push(item);
    };
    void api
      .subscribe((event) => {
        taskEventSeq.current += 1;
        if ("removed" in event) {
          setTasks((items) =>
            items.filter((task) => task.id !== event.removed)
          );
          setSelected((current) => {
            if (current.has(event.removed)) {
              const next = new Set(current);
              next.delete(event.removed);
              return next;
            }
            return current;
          });
        } else {
          setTasks((items) =>
            items.some((task) => task.id === event.task.id)
              ? items.map((task) =>
                  task.id === event.task.id ? event.task : task
                )
              : [event.task, ...items]
          );
        }
      })
      .then((items) => {
        if (disposed) items.forEach((fn) => fn());
        else unlisten.push(...items);
      });
    void api.subscribeSettings(setSettings).then((item) => {
      keep(item);
    });
    void api.subscribeShutdownErrors((message) => setToast({ kind: "error", text: message })).then(keep);
    void api.subscribePowerAction(setPowerAction).then((item) => {
      keep(item);
    });
    void api
      .subscribeNotificationErrors((message) =>
        setToast({ kind: "error", text: message })
      )
      .then((item) => {
        keep(item);
      });
    void api
      .subscribeStartupSelfcheck((report: SelfcheckReport) => {
        if (report.interrupted_count > 0 || report.dropped_shards > 0) {
          setSelfcheckToast({
            interrupted: report.interrupted_count,
            dropped: report.dropped_shards,
            taskIds: report.recovered_tasks ?? [],
          });
        }
      })
      .then((item) => {
        keep(item);
      });
    void api
      .subscribeDeepLinkErrors((message) => {
        setToast({ kind: "error", text: message });
      })
      .then((item) => {
        keep(item);
      });
    void api
      .subscribeDeepLinkReceived((payload: DeepLinkReceivedPayload) => {
        if (payload.action === "add" && payload.url) {
          setSettingsOpen(false);
          setInitialUrlFromClipboard(payload.url);
          setNewOpen(true);
          if (appWindow) {
            void appWindow.show();
            void appWindow.unminimize();
            void appWindow.setFocus();
          }
        } else if (payload.action === "import") {
          const count = payload.count ?? 0;
          if (count > 0) {
            setToast({ kind: "ok", text: t("toasts.importedTasks", { count }) });
          }
        }
      })
      .then((item) => {
        keep(item);
      });
    void api
      .subscribeMeteredNetwork((payload: MeteredNetworkDetectedPayload) => {
        const count = payload.paused_count ?? 0;
        if (count > 0) {
          setToast({
            kind: "error",
            text: t("toasts.meteredNetworkPaused", { count }),
          });
        }
      })
      .then((item) => {
        keep(item);
      });
    if (isDesktop()) {
      void onAction((notification) => {
        if (appWindow) {
          void appWindow.show();
          void appWindow.unminimize();
          void appWindow.setFocus();
        }
        const taskId = (
          notification as { extra?: { task_id?: string } }
        )?.extra?.task_id;
        if (taskId) focusWorkspaceTask(taskId);
      }).then((item) => {
        if (item && !disposed)
          unlisten.push(() => {
            void item.unregister();
          });
        else if (item) void item.unregister();
      });
      void listen<string>("notification-focus-task", (event) => {
        focusWorkspaceTask(event.payload);
      }).then((item) => {
        keep(item);
      });
      void listen<string>("progress-window-error", (event) => {
        notifyRef.current(event.payload, "error");
      }).then(keep);
      void api
        .drainMainPending()
        .then((pending) => {
          if (disposed) return;
          if (pending.focus_task_id) {
            focusWorkspaceTask(pending.focus_task_id);
          }
          if (pending.deep_link_url) {
            setSettingsOpen(false);
            setInitialUrlFromClipboard(pending.deep_link_url);
            setNewOpen(true);
          }
        })
        .catch(() => {});
    }
    const syncVisibility = () => {
      document.documentElement.classList.toggle("window-hidden", document.hidden);
    };
    syncVisibility();
    document.addEventListener("visibilitychange", syncVisibility);
    return () => {
      disposed = true;
      document.removeEventListener("contextmenu", handleContextMenu);
      document.removeEventListener("visibilitychange", syncVisibility);
      unlisten.forEach((item) => item());
    };
  }, []);

  // 启动后延迟 3 秒自动检查应用新版本（AGENTS.md §6: 只检查并提醒，不自动下载）
  useEffect(() => {
    if (!isDesktop() || settings.auto_check_app_update === false) return;
    const timer = setTimeout(async () => {
      try {
        const res = await api.appCheckUpdate();
        if (res.has_update && res.latest) {
          setDetectedUpdate(res.latest);
          const dismissed = sessionStorage.getItem("maobu_dismissed_update");
          if (dismissed !== res.latest.version) {
            setUpdateModalOpen(true);
          }
        }
      } catch {}
    }, 3000);
    return () => clearTimeout(timer);
  }, [settings.auto_check_app_update]);

  useEffect(() => {
    let unlisten: (() => void) | undefined;
    let disposed = false;
    void api
      .subscribeTaskNotification((payload: TaskNotificationPayload) => {
        if (disposed) return;
        if (payload.kind === "completed") {
          if (settings.notify_sound_enabled) {
            void playNotificationSound("completed");
          }
        } else if (payload.kind === "failed") {
          if (settings.notify_failure_sound_enabled) {
            void playNotificationSound("failed");
          }
          setFailureToast({
            taskId: payload.task_id,
            title: payload.title,
            body: payload.body,
          });
        }
      })
      .then((item) => {
        if (disposed) item?.();
        else unlisten = item;
      });
    return () => {
      disposed = true;
      if (unlisten) unlisten();
    };
  }, [settings.notify_sound_enabled, settings.notify_failure_sound_enabled]);

  useEffect(() => {
    if (!failureToast || failurePaused) return;
    const timer = setTimeout(() => setFailureToast(undefined), 8000);
    return () => clearTimeout(timer);
  }, [failureToast, failurePaused]);

  useEffect(() => {
    const applyColorScheme = () => {
      const dark = usesDarkTheme(settings.color_scheme);
      document.documentElement.dataset.theme = dark ? "dark" : "light";
      document.documentElement.dataset.accent = settings.accent_color;
      document.body.classList.toggle("dark", dark);
      document.body.classList.toggle("light", !dark);
      void applyWindowAppearance(settings.frosted_glass, dark).catch(
        (error) => {
          document.documentElement.dataset.windowStyle = "solid";
          setToast({
            kind: "error",
            text: t("toasts.frostedGlassFailed", { error: String(error) }),
          });
        }
      );
    };
    applyColorScheme();
    let unlistenRestore: (() => void) | undefined;
    if (isDesktop()) {
      void listen("main-window-restored", () => {
        applyColorScheme();
      }).then((fn) => {
        unlistenRestore = fn;
      });
    }
    const media =
      settings.color_scheme === "system"
        ? matchMedia("(prefers-color-scheme: dark)")
        : null;
    media?.addEventListener("change", applyColorScheme);
    return () => {
      media?.removeEventListener("change", applyColorScheme);
      if (unlistenRestore) unlistenRestore();
    };
  }, [settings.color_scheme, settings.accent_color, settings.frosted_glass]);

  useEffect(() => {
    document.body.classList.toggle("row-compact", settings.row_compact);
  }, [settings.row_compact]);

  useEffect(() => {
    if (!appWindow || !settings.window_width || !settings.window_height) return;
    void appWindow.setSize(
      new LogicalSize(settings.window_width, settings.window_height)
    );
  }, [appWindow, settings.window_width, settings.window_height]);

  useEffect(() => {
    const applyScale = () => {
      if (settings.auto_scale_ui) {
        const baseWidth = 1024;
        const scale = window.outerWidth / baseWidth;
        const clampedScale = Math.min(Math.max(scale, 0.75), 2.0);
        document.documentElement.style.zoom = String(clampedScale);
      } else {
        document.documentElement.style.zoom = "";
      }
    };
    applyScale();
    window.addEventListener("resize", applyScale);
    return () => {
      window.removeEventListener("resize", applyScale);
    };
  }, [settings.auto_scale_ui]);

  useEffect(() => {
    const close = () => setContext(undefined);
    window.addEventListener("click", close);
    window.addEventListener("blur", close);
    window.addEventListener("resize", close);
    window.addEventListener("scroll", close, true);
    return () => {
      window.removeEventListener("click", close);
      window.removeEventListener("blur", close);
      window.removeEventListener("resize", close);
      window.removeEventListener("scroll", close, true);
    };
  }, []);

  useEffect(() => {
    if (!toast || toastPaused) return;
    const timer = setTimeout(() => setToast(undefined), 3500);
    return () => clearTimeout(timer);
  }, [toast, toastPaused]);

  useEffect(() => {
    if (!selfcheckToast || selfcheckPaused) return;
    const timer = setTimeout(() => setSelfcheckToast(undefined), 12000);
    return () => clearTimeout(timer);
  }, [selfcheckToast, selfcheckPaused]);

  const hasBlockingOverlay = Boolean(
    newOpen ||
      settingsOpen ||
      lanDropOpen ||
      refreshUrlTarget ||
      updateModalOpen ||
      youtubeModalTaskId ||
      renameTarget ||
      speedLimitTarget ||
      aboutOpen ||
      showCloseConfirm ||
      deleteConfirm ||
      context ||
      commandPaletteOpen
  );

  const allowClose = useRef(false);

  const closeToTrayRef = useRef(settings.close_to_tray);
  closeToTrayRef.current = settings.close_to_tray;
  const btInterceptMagnetRef = useRef(settings.bt_intercept_magnet);
  btInterceptMagnetRef.current = settings.bt_intercept_magnet;
  const canDestroyOnHideRef = useRef(true);
  canDestroyOnHideRef.current = !(
    newOpen ||
    settingsOpen ||
    lanDropOpen ||
    refreshUrlTarget ||
    updateModalOpen ||
    youtubeModalTaskId ||
    renameTarget ||
    speedLimitTarget ||
    aboutOpen ||
    deleteConfirm
  );

  const hideMainToTray = async () => {
    try {
      await api.hideToTray(canDestroyOnHideRef.current);
    } catch {
      await appWindow?.hide();
    }
  };

  useEffect(() => {
    if (!appWindow) return;
    const unlistenPromise = appWindow.onCloseRequested(async (event) => {
      if (allowClose.current) {
        return;
      }
      event.preventDefault();
      const rememberAction = localStorage.getItem("remember_close_action");
      if (rememberAction === "tray") {
        await hideMainToTray();
      } else if (rememberAction === "exit") {
        await invoke("app_exit");
      } else if (closeToTrayRef.current) {
        await hideMainToTray();
      } else {
        setShowCloseConfirm(true);
      }
    });
    return () => {
      void unlistenPromise.then((unlisten) => unlisten());
    };
  }, [appWindow]);

  const handleCloseConfirm = async (
    action: "tray" | "exit",
    remember: boolean
  ) => {
    setShowCloseConfirm(false);
    if (remember) {
      localStorage.setItem("remember_close_action", action);
    }
    if (action === "tray") {
      await hideMainToTray();
    } else {
      await invoke("app_exit");
    }
  };

  useEffect(() => {
    if (!settings.clipboard_monitor) return;
    let lastText = "";
    const initClipboard = async () => {
      try {
        const text = await readText();
        lastText = text;
      } catch (e) {}
    };
    void initClipboard();

    const interval = setInterval(async () => {
      try {
        const text = await readText();
        if (text && text !== lastText) {
          lastText = text;
          const firstLine = text.trim().split(/\r?\n/)[0] || "";
          const magnet =
            firstLine.toLowerCase().startsWith("magnet:") &&
            btInterceptMagnetRef.current !== false
              ? firstLine
              : null;
          const match = text.match(/https?:\/\/[^\s<>"']+/i);
          const picked =
            match && isDownloadableUrl(match[0]) ? match[0] : magnet;
          if (picked) {
            setSettingsOpen(false);
            setInitialUrlFromClipboard(picked);
            setNewOpen(true);
            if (appWindow) {
              await appWindow.show();
              await appWindow.unminimize();
              await appWindow.setFocus();
            }
          }
        }
      } catch (e) {}
    }, 1500);
    return () => clearInterval(interval);
  }, [settings.clipboard_monitor]);

  const [dragOverlay, setDragOverlay] = useState(false);
  const dragDepth = useRef(0);
  const [droppedTorrent, setDroppedTorrent] = useState<{
    name: string;
    base64: string;
  } | null>(null);

  useEffect(() => {
    if (!isDesktop()) return;
    const isRelevantDrag = (event: DragEvent) => {
      const types = Array.from(event.dataTransfer?.types ?? []);
      return (
        types.includes("Files") ||
        types.includes("text/uri-list") ||
        types.includes("text/plain")
      );
    };
    const onDragEnter = (event: DragEvent) => {
      if (!isRelevantDrag(event)) return;
      event.preventDefault();
      dragDepth.current += 1;
      setDragOverlay(true);
    };
    const onDragOver = (event: DragEvent) => {
      if (!isRelevantDrag(event)) return;
      event.preventDefault();
    };
    const onDragLeave = (event: DragEvent) => {
      if (!isRelevantDrag(event)) return;
      dragDepth.current = Math.max(0, dragDepth.current - 1);
      if (dragDepth.current === 0) setDragOverlay(false);
    };
    const onDrop = (event: DragEvent) => {
      event.preventDefault();
      dragDepth.current = 0;
      setDragOverlay(false);
      if (hasBlockingOverlay) return;
      const transfer = event.dataTransfer;
      if (!transfer) return;
      const files = Array.from(transfer.files ?? []);
      if (files.length > 0) {
        const { torrents, rejected } = classifyDroppedFiles(files);
        if (torrents.length === 0) {
          notifyRef.current(t("toasts.dropOnlyTorrent"), "error");
          return;
        }
        const first = torrents[0];
        if (first.size > MAX_DROPPED_TORRENT_BYTES) {
          notifyRef.current(
            t("toasts.dropTorrentTooLarge", {
              size: formatBytes(first.size),
            }),
            "error"
          );
          return;
        }
        void (async () => {
          try {
            const base64 = arrayBufferToBase64(await first.arrayBuffer());
            setDroppedTorrent({ name: first.name, base64 });
            setInitialUrlFromClipboard("");
            setNewOpen(true);
            if (torrents.length > 1) {
              notifyRef.current(
                t("toasts.dropTorrentMultiple", { count: torrents.length })
              );
            }
            if (rejected.length > 0) {
              notifyRef.current(
                t("toasts.dropIgnoredFiles", { count: rejected.length })
              );
            }
          } catch (error) {
            notifyRef.current(
              `${t("toasts.dropTorrentReadFailed")}：${String(error)}`,
              "error"
            );
          }
        })();
        return;
      }
      const text =
        transfer.getData("text/uri-list") || transfer.getData("text/plain");
      const urls = extractDroppedUrls(text);
      if (urls.length === 0) {
        notifyRef.current(t("toasts.dropNoUrl"), "error");
        return;
      }
      setDroppedTorrent(null);
      setInitialUrlFromClipboard(urls.join("\n"));
      setNewOpen(true);
    };
    window.addEventListener("dragenter", onDragEnter);
    window.addEventListener("dragover", onDragOver);
    window.addEventListener("dragleave", onDragLeave);
    window.addEventListener("drop", onDrop);
    return () => {
      window.removeEventListener("dragenter", onDragEnter);
      window.removeEventListener("dragover", onDragOver);
      window.removeEventListener("dragleave", onDragLeave);
      window.removeEventListener("drop", onDrop);
    };
  }, [hasBlockingOverlay]);

  const lastSelectedTaskId = useRef<string | undefined>(undefined);
  const skipAutoCollapseRef = useRef(false);
  const requestShowDetails = (value: boolean) => {
    skipAutoCollapseRef.current = true;
    setShowDetails(value);
  };

  const focusWorkspaceTask = (taskId: string) => {
    pendingNotificationTaskRef.current = taskId;
    setSelected(new Set([taskId]));
    setPrimaryTaskId(taskId);
    requestShowDetails(true);
    setView(historyTaskIdsRef.current.has(taskId) ? "history" : "main");
    setFilter("all");
    setHistoryStatusFilter("all");
    setHistoryDate(defaultHistoryDateRange);
    setSettingsOpen(false);
    setSearch("");
    setAdvancedFilter({ ...EMPTY_ADVANCED_FILTER });
  };

  const partitioned = useMemo(() => {
    const archiveMs = Math.max(0, settings.archive_days) * 86_400_000;
    const threshold = Math.max(0, settings.archive_threshold);
    const now = Date.now();
    const isOldCompleted = (task: DownloadTask) =>
      task.status === "completed" &&
      task.completed_at != null &&
      archiveMs > 0 &&
      now - task.completed_at > archiveMs;
    const mainCompletedSorted = tasks
      .filter((task) => task.status === "completed" && !isOldCompleted(task))
      .sort((a, b) => (a.completed_at ?? 0) - (b.completed_at ?? 0));
    const overflowCount = Math.max(0, mainCompletedSorted.length - threshold);
    const overflowIds = new Set(
      mainCompletedSorted.slice(0, overflowCount).map((task) => task.id)
    );
    const mainTasks: DownloadTask[] = [];
    const historyTasks: DownloadTask[] = [];
    for (const task of tasks) {
      if (
        task.status === "cancelled" ||
        isOldCompleted(task) ||
        overflowIds.has(task.id)
      ) {
        historyTasks.push(task);
      } else {
        mainTasks.push(task);
      }
    }
    return { mainTasks, historyTasks };
  }, [tasks, settings.archive_days, settings.archive_threshold]);
  useEffect(() => {
    historyTaskIdsRef.current = new Set(partitioned.historyTasks.map((task) => task.id));
  }, [partitioned]);

  const topDomains = useMemo(() => computeTopDomains(tasks), [tasks]);
  const completedMediaCount = useMemo(
    () =>
      tasks.filter((task) => classifyGalleryMediaKind(task) !== null).length,
    [tasks]
  );

  const visible = useMemo(() => {
    if (view === "insights") {
      return [];
    }
    if (view === "gallery") {
      return filterAndSortGalleryItems(tasks, {
        kind: galleryKind,
        sort: "newest",
        query: search,
      }).map((item) => item.task);
    }
    const source =
      view === "history" ? partitioned.historyTasks : partitioned.mainTasks;
    const query = search.toLowerCase();
    const categoryFilter = getCategories().some(([key]) => key === filter);
    const statusFilter = getNav().some(([key]) => key === filter && key !== "all");
    return source
      .filter((task) => {
        if (view === "history") {
          const statusOk =
            historyStatusFilter === "all" ||
            task.status === historyStatusFilter;
          const date = matchesHistoryDate(task.completed_at, historyDate);
          return (
            statusOk &&
            date &&
            `${task.file_name} ${task.url}`
              .toLowerCase()
              .includes(query)
          );
        }
        const category = categoryFilter
          ? filter === "bt"
            ? task.task_kind === "bt" || task.category === "bt"
            : inferCategory(task.file_name, task.category) === filter
          : true;
        const status = !statusFilter || task.status === filter;
        const date =
          filter !== "completed" ||
          matchesHistoryDate(task.completed_at, historyDate);
        const searchOk = `${task.file_name} ${task.url}`
          .toLowerCase()
          .includes(query);
        const advancedOk = matchesAdvancedFilter(
          task,
          advancedFilter,
          taskTags[task.id] ?? []
        );
        return category && status && date && searchOk && advancedOk;
      })
      .sort((a, b) => {
        const av = a[sort.key] ?? "";
        const bv = b[sort.key] ?? "";
        const result =
          typeof av === "number" && typeof bv === "number"
            ? av - bv
            : String(av).localeCompare(String(bv));
        return sort.desc ? -result : result;
      });
  }, [
    tasks,
    partitioned,
    view,
    galleryKind,
    filter,
    historyDate,
    search,
    sort,
    historyStatusFilter,
    advancedFilter,
    taskTags,
  ]);

  const listTelemetry = useMemo(
    () =>
      summarizeHistoryTasks(
        visible,
        view === "history"
          ? partitioned.historyTasks.length
          : filter === "completed"
          ? partitioned.mainTasks.filter((item) => item.status === "completed")
              .length
          : partitioned.mainTasks.length
      ),
    [visible, view, filter, partitioned]
  );
  useEffect(() => {
    const taskId = pendingNotificationTaskRef.current;
    if (!taskId || !visible.some((task) => task.id === taskId)) return;
    document.querySelector(`.task-row[data-task-id="${CSS.escape(taskId)}"]`)
      ?.scrollIntoView({ block: "nearest" });
    pendingNotificationTaskRef.current = undefined;
  }, [visible, selected]);

  // 批量操作只作用于"当前可见列表中被选中"的任务：选择集可以跨过滤保留，
  // 但暂停/恢复/删除/复制链接等操作范围必须收敛到可见项，避免误操作被隐藏的任务。
  const visibleSelection = useMemo(() => {
    const tasks = visible.filter((task) => selected.has(task.id));
    const ids = new Set(tasks.map((task) => task.id));
    return {
      ids,
      tasks,
      allSelected: visible.length > 0 && ids.size === visible.length,
    };
  }, [visible, selected]);

  // 表头全选框的"半选"状态：部分可见任务被选中时呈现 indeterminate。
  const selectAllRef = useRef<HTMLInputElement | null>(null);
  useEffect(() => {
    const el = selectAllRef.current;
    if (el) {
      el.indeterminate =
        visibleSelection.ids.size > 0 && !visibleSelection.allSelected;
    }
  }, [visibleSelection]);
  const selectedOne =
    visibleSelection.tasks.length === 1 ? visibleSelection.tasks[0] : undefined;
  const activeTask = visibleSelection.tasks.find((task) => task.id === primaryTaskId)
    ?? visibleSelection.tasks[visibleSelection.tasks.length - 1];

  useEffect(() => {
    const currentCount = visibleSelection.tasks.length;
    const currentTaskId = activeTask?.id;
    const taskIdChanged = currentTaskId !== lastSelectedTaskId.current;
    if (currentCount === 0) {
      setShowDetails(false);
      skipAutoCollapseRef.current = false;
      setPrimaryTaskId(undefined);
    } else if (taskIdChanged) {
      if (skipAutoCollapseRef.current) {
        skipAutoCollapseRef.current = false;
      } else {
        setShowDetails(!settings.detail_default_collapsed);
      }
    }
    lastSelectedTaskId.current = currentTaskId;
  }, [visibleSelection, activeTask, settings.detail_default_collapsed]);

  const active = tasks.filter((task) => task.status === "downloading");
  const scheduledCount = useMemo(
    () => partitioned.mainTasks.filter((task) => task.status === "scheduled").length,
    [partitioned.mainTasks]
  );
  const totalSpeed = active.reduce((sum, task) => sum + task.speed, 0);
  const notify = useCallback((text: string, kind: "ok" | "error" = "ok") =>
    setToast({ text, kind }), []);
  notifyRef.current = notify;
  refreshRef.current = refresh;

  const openTaskMediaOrFile = useCallback(
    (task: DownloadTask) => {
      if (
        task.status === "completed" ||
        (task.task_kind === "bt" && task.downloaded_bytes > 0)
      ) {
        const fullPath = buildTaskFilePath(task);
        const useBuiltin = settings.open_file_action !== "system";
        const mediaKind = classifyGalleryMediaKind(task);
        if (
          useBuiltin &&
          (isVideoFile(task.file_name) ||
            mediaKind === "video" ||
            mediaKind === "audio")
        ) {
          void api
            .openMediaPlayer(fullPath, task.file_name)
            .catch(() =>
              api
                .openFile(task.id)
                .catch((error) => notify(String(error), "error"))
            );
        } else if (
          useBuiltin &&
          (isImageFile(task.file_name) || mediaKind === "image")
        ) {
          void api
            .openImageViewer(fullPath, task.file_name)
            .catch(() =>
              api
                .openFile(task.id)
                .catch((error) => notify(String(error), "error"))
            );
        } else {
          void api
            .openFile(task.id)
            .catch((error) => notify(String(error), "error"));
        }
      }
    },
    [settings.open_file_action, notify]
  );

  const updateSettingsQuick = useCallback(
    async (patch: Partial<AppSettings>, successMessage: string) => {
      const next: AppSettings = { ...settings, ...patch };
      try {
        if (isDesktop()) {
          await api.saveSettings(next);
        }
        setSettings(next);
        notify(successMessage);
      } catch (error) {
        notify(String(error), "error");
      }
    },
    [settings, notify]
  );

  const openSettingsAtSection = useCallback((section?: string) => {
    setQuickSpeedOpen(false);
    if (section) {
      try {
        sessionStorage.setItem(SETTINGS_TARGET_SECTION_KEY, section);
      } catch {}
    }
    setSettingsOpen(true);
  }, []);

  const handlePasteNewTask = useCallback(async () => {
    try {
      const text = isDesktop()
        ? await readText()
        : await navigator.clipboard.readText();
      const urls = extractDroppedUrls(text || "");
      const trimmed = (text || "").trim();
      const candidate =
        urls.length > 0
          ? urls.join("\n")
          : trimmed.toLowerCase().startsWith("magnet:")
          ? trimmed.split(/\r?\n/)[0]
          : "";
      if (!candidate) {
        notify(t("toasts.clipboardEmpty"), "error");
        return;
      }
      setDroppedTorrent(null);
      setInitialUrlFromClipboard(candidate);
      setNewOpen(true);
    } catch (error) {
      notify(t("toasts.clipboardReadFailed", { error: String(error) }), "error");
    }
  }, [notify]);

  const handleStartAllTasks = useCallback(async () => {
    const ids = partitioned.mainTasks
      .filter((task) =>
        [
          "paused",
          "queued",
          "failed",
          "interrupted",
          "scheduled",
          "paused-by-low-disk",
          "paused-by-metered",
        ].includes(task.status)
      )
      .map((task) => task.id);
    if (ids.length === 0) {
      notify(t("toasts.noTasksToStart"));
      return;
    }
    try {
      await api.bulkAction(ids, "resume");
      notify(t("toasts.allTasksStarted", { count: ids.length }));
    } catch (error) {
      notify(String(error), "error");
    }
  }, [partitioned.mainTasks, notify]);

  const handlePauseAllTasks = useCallback(async () => {
    const ids = partitioned.mainTasks
      .filter((task) =>
        ["downloading", "queued", "waiting-network", "verifying"].includes(
          task.status
        )
      )
      .map((task) => task.id);
    if (ids.length === 0) {
      notify(t("toasts.noTasksToPause"));
      return;
    }
    try {
      await api.bulkAction(ids, "pause");
      notify(t("toasts.allTasksPaused", { count: ids.length }));
    } catch (error) {
      notify(String(error), "error");
    }
  }, [partitioned.mainTasks, notify]);

  const handleBulkPriority = useCallback(
    async (priority: number) => {
      const ids = [...visibleSelection.ids];
      if (ids.length === 0) return;
      try {
        for (const id of ids) {
          await api.updateTaskOptions(id, { priority });
        }
        const label =
          priority <= TASK_PRIORITY_PRESETS.high
            ? t("batchTags.priorityHigh")
            : priority >= TASK_PRIORITY_PRESETS.low
            ? t("batchTags.priorityLow")
            : t("batchTags.priorityNormal");
        notify(
          t("toasts.bulkPriorityUpdated", {
            count: ids.length,
            priority: label,
          })
        );
      } catch (error) {
        notify(String(error), "error");
      }
    },
    [visibleSelection.ids, notify]
  );

  const armPowerAction = async (action: Exclude<PowerAction, "none">) => {
    try {
      setPowerAction(await api.armPowerAction(action));
      notify(
        action === "shutdown"
          ? t("toasts.shutdownArmed")
          : t("toasts.hibernateArmed")
      );
    } catch (error) {
      notify(String(error), "error");
      throw error;
    }
  };

  const cancelPowerAction = async () => {
    try {
      setPowerAction(await api.cancelPowerAction());
      notify(t("toasts.powerActionCancelled"));
    } catch (error) {
      notify(String(error), "error");
    }
  };

  const bulk = async (action: string) => {
    try {
      const selectedIds = visibleSelection.ids;
      if (
        view === "history" &&
        (action === "resume" || action === "redownload")
      ) {
        for (const id of selectedIds) {
          await api.action(id, "redownload");
        }
        setSelected(new Set());
        notify(t("toasts.requeuedToDownload"));
        return;
      }
      const ids =
        action === "resume"
          ? [...selectedIds].filter((id) => {
              const t = tasks.find((task) => task.id === id);
              return t && !["completed", "cancelled"].includes(t.status);
            })
          : [...selectedIds];
      if (ids.length === 0) return;
      await api.bulkAction(ids, action);
      notify(
        action === "pause"
          ? t("toasts.pausedSelected")
          : t("toasts.queuedSelected")
      );
    } catch (error) {
      notify(String(error), "error");
    }
  };

  /** 打开删除确认对话框；实际删除在用户确认后交由 handleDeleteTasks 执行。 */
  const requestDeleteConfirmation = (
    taskIds: Set<string>,
    deleteFile: boolean
  ) => {
    if (taskIds.size === 0) return;
    setDeleteConfirm({ taskIds, deleteFile, historyView: view === "history" });
  };

  const handleTaskMouseDown = useCallback(
    (task: DownloadTask, event: React.MouseEvent) => {
      if (event.button !== 0) return;
      const target = event.target as HTMLElement;
      if (target.closest("input, button, label")) return;
      event.preventDefault();
      dragRef.current = {
        taskId: task.id,
        startY: event.clientY,
        active: false,
        hoverId: null,
        sourceEl: event.currentTarget as HTMLElement,
        dropEl: null,
      };
      const handleMouseMove = (mv: globalThis.MouseEvent) => {
        const ref = dragRef.current;
        if (!ref) return;
        if (!ref.active) {
          if (Math.abs(mv.clientY - ref.startY) < 6) return;
          ref.active = true;
          ref.sourceEl.classList.add("dragging");
          document.body.style.cursor = "grabbing";
        }
        const el = document.elementFromPoint(mv.clientX, mv.clientY);
        const rowEl = el?.closest<HTMLElement>(".task-row");
        const hoverId =
          rowEl && rowEl.dataset.taskId !== ref.taskId
            ? rowEl.dataset.taskId ?? null
            : null;
        if (ref.dropEl && ref.dropEl !== rowEl) {
          ref.dropEl.classList.remove("drop-target");
          ref.dropEl = null;
        }
        if (rowEl && hoverId) {
          rowEl.classList.add("drop-target");
          ref.dropEl = rowEl;
        }
        ref.hoverId = hoverId;
      };
      const handleMouseUp = async () => {
        window.removeEventListener("mousemove", handleMouseMove, true);
        window.removeEventListener("mouseup", handleMouseUp, true);
        document.body.style.cursor = "";
        const ref = dragRef.current;
        dragRef.current = null;
        ref?.sourceEl.classList.remove("dragging");
        if (ref?.dropEl) {
          ref.dropEl.classList.remove("drop-target");
        }
        if (!ref?.active) return;
        const targetId = ref.hoverId;
        if (!targetId || targetId === ref.taskId) return;
        const currentTasks = tasksRef.current;
        const dragged = currentTasks.find((t) => t.id === ref.taskId);
        const dropTarget = currentTasks.find((t) => t.id === targetId);
        if (!dragged || !dropTarget) return;
        if (dragged.priority !== dropTarget.priority) {
          notifyRef.current(t("toasts.dragPriorityHint"), "error");
          return;
        }
        const reorderedIds = reorderTaskIdsWithinPriority(
          currentTasks,
          dragged.id,
          dropTarget.id
        );
        if (!reorderedIds) return;
        try {
          await api.reorder(reorderedIds);
          const positions = new Map(
            reorderedIds.map((id, index) => [id, index])
          );
          setTasks((items) =>
            items.map((item) => {
              const position = positions.get(item.id);
              return position === undefined
                ? item
                : { ...item, queue_position: position };
            })
          );
          setSort({ key: "queue_position", desc: false });
          void refreshRef.current();
          notifyRef.current(t("toasts.queueOrderUpdated"));
        } catch (error) {
          notifyRef.current(String(error), "error");
        }
      };
      window.addEventListener("mousemove", handleMouseMove, true);
      window.addEventListener("mouseup", handleMouseUp, true);
    },
    []
  );

  const beginResize = (key: string, event: MouseEvent) => {
    event.preventDefault();
    event.stopPropagation();
    const start = event.clientX;
    const defaultWidths: Record<string, number> = {
      size: 78,
      status: 82,
      connection: 64,
      progress: 130,
      speed: 78,
      eta: 82,
      created: 100,
    };
    const isSmallScreen = window.innerWidth <= 1180;
    const fallbackWidth = isSmallScreen
      ? ({
          size: 70,
          status: 82,
          connection: 58,
          progress: 112,
          speed: 72,
          eta: 76,
          created: 92,
        }[key] ?? 70)
      : defaultWidths[key] ?? 80;
    const width = columnWidths[key] ?? fallbackWidth;
    const move = (next: globalThis.MouseEvent) =>
      setColumnWidths((value) => ({
        ...value,
        [key]: Math.max(58, width + next.clientX - start),
      }));
    const up = () => {
      window.removeEventListener("mousemove", move);
      window.removeEventListener("mouseup", up);
    };
    window.addEventListener("mousemove", move);
    window.addEventListener("mouseup", up);
  };

  const handleDeleteTasks = useCallback(
    async (taskIds: Set<string>, deleteFile: boolean) => {
      if (taskIds.size === 0) return;
      const isHistoryView = view === "history";
      const taskList = tasks.filter((t) => taskIds.has(t.id));
      const hasIncomplete = taskList.some((t) => t.status !== "completed");
      const succeeded: string[] = [];
      try {
        for (const id of taskIds) {
          if (isHistoryView) {
            await api.remove(id, deleteFile);
          } else {
            await api.archive(id, deleteFile);
          }
          succeeded.push(id);
        }
        const count = succeeded.length;
        notify(
          isHistoryView
            ? deleteFile
              ? count === 1
                ? t("toasts.historyDeletedOneWithFile")
                : t("toasts.historyDeletedManyWithFile", { count })
              : count === 1
              ? t("toasts.historyDeletedOneRecord")
              : t("toasts.historyDeletedManyRecord", { count })
            : deleteFile
            ? count === 1
              ? t("toasts.archivedOneWithFile")
              : t("toasts.archivedManyWithFile", { count })
            : hasIncomplete
            ? count === 1
              ? t("toasts.archivedOneIncomplete")
              : t("toasts.archivedManyIncomplete", { count })
            : count === 1
            ? t("toasts.archivedOneRecord")
            : t("toasts.archivedManyRecord", { count })
        );
      } catch (error) {
        notify(String(error), "error");
      } finally {
        if (succeeded.length > 0) {
          setSelected((prev) => {
            const next = new Set(prev);
            for (const id of succeeded) next.delete(id);
            return next;
          });
          setPrimaryTaskId((prev) =>
            prev && succeeded.includes(prev) ? undefined : prev
          );
        }
      }
    },
    [notify, tasks, view]
  );

  useEffect(() => {
    const isEditing = () => {
      const active = document.activeElement as HTMLElement | null;
      if (!active) return false;
      const tag = active.tagName;
      return tag === "INPUT" || tag === "TEXTAREA" || active.isContentEditable;
    };
    const handler = (event: KeyboardEvent) => {
      if (
        modalEscapeStack.length > 0 ||
        event.defaultPrevented ||
        hasBlockingOverlay
      )
        return;

      if (
        (event.ctrlKey || event.metaKey) &&
        !event.altKey &&
        !event.shiftKey &&
        event.key.toLowerCase() === "k"
      ) {
        if (
          isEditing() &&
          document.activeElement !== searchInputRef.current
        )
          return;
        event.preventDefault();
        setQuickSpeedOpen(false);
        setCommandPaletteOpen(true);
        return;
      }

      if (
        (event.ctrlKey || event.metaKey) &&
        !event.altKey &&
        !event.shiftKey &&
        event.key.toLowerCase() === "f"
      ) {
        event.preventDefault();
        searchInputRef.current?.focus();
        searchInputRef.current?.select();
        return;
      }

      if (event.key === "Escape") {
        if (isEditing()) {
          if (document.activeElement instanceof HTMLElement) {
            document.activeElement.blur();
          }
          return;
        }
        if (context) {
          event.preventDefault();
          setContext(undefined);
        } else if (selected.size > 0) {
          event.preventDefault();
          setSelected(new Set());
        } else if (showDetails) {
          event.preventDefault();
          setShowDetails(false);
        }
        return;
      }

      if (isEditing()) return;

      if (event.key === "Enter" && selectedOne && !event.ctrlKey && !event.metaKey && !event.altKey) {
        const active = document.activeElement;
        if (active && active instanceof HTMLElement && active.closest("button, a, select")) {
          return;
        }
        if (selectedOne.status === "completed") {
          event.preventDefault();
          openTaskMediaOrFile(selectedOne);
          return;
        }
      }

      const keys = settings.shortcut_keys || DEFAULT_SHORTCUTS;

      if (event.key === "ArrowDown" || event.key === "ArrowUp") {
        if (visible.length === 0) return;
        event.preventDefault();
        const delta = event.key === "ArrowDown" ? 1 : -1;
        const currentId = selected.size === 1 ? [...selected][0] : null;
        const currentIndex = currentId
          ? visible.findIndex((task) => task.id === currentId)
          : -1;
        const nextIndex =
          currentIndex === -1
            ? delta === 1
              ? 0
              : visible.length - 1
            : Math.min(visible.length - 1, Math.max(0, currentIndex + delta));
        const nextTask = visible[nextIndex];
        setSelected(new Set([nextTask.id]));
        setPrimaryTaskId(nextTask.id);
        requestAnimationFrame(() => {
          document
            .querySelector(`.task-row[data-task-id="${nextTask.id}"]`)
            ?.scrollIntoView({ block: "nearest" });
        });
        return;
      }

      if (matchesShortcut(event, keys.new_task)) {
        event.preventDefault();
        setNewOpen(true);
        return;
      }
      if (matchesShortcut(event, keys.select_all)) {
        if (visible.length === 0) return;
        event.preventDefault();
        if (visibleSelection.allSelected) {
          setSelected(new Set());
        } else {
          setSelected(new Set(visible.map((task) => task.id)));
        }
        return;
      }
      if (matchesShortcut(event, keys.copy_url)) {
        if (visibleSelection.tasks.length === 0) return;
        event.preventDefault();
        const text = visibleSelection.tasks
          .map((task) => task.url)
          .join("\n");
        void navigator.clipboard
          .writeText(text)
          .then(() =>
            notify(
              t("toasts.copiedUrls", { count: visibleSelection.tasks.length })
            )
          )
          .catch((error) =>
            notify(
              t("toasts.copyUrlsFailed", { error: String(error) }),
              "error"
            )
          );
        return;
      }
      if (matchesShortcut(event, keys.open_folder)) {
        if (!selectedOne || selectedOne.status !== "completed") return;
        event.preventDefault();
        void api
          .openFolder(selectedOne.id)
          .catch((error) => notify(String(error), "error"));
        return;
      }
      if (matchesShortcut(event, keys.delete_file)) {
        if (visibleSelection.ids.size === 0) return;
        event.preventDefault();
        requestDeleteConfirmation(visibleSelection.ids, true);
        return;
      }
      if (matchesShortcut(event, keys.delete_task)) {
        if (visibleSelection.ids.size === 0) return;
        event.preventDefault();
        requestDeleteConfirmation(visibleSelection.ids, false);
        return;
      }
      if (matchesShortcut(event, keys.rename_task)) {
        if (!selectedOne) return;
        event.preventDefault();
        if (selectedOne.status !== "queued") {
          notify(t("toasts.cannotRenameStarted"), "error");
          return;
        }
        setRenameTarget(selectedOne);
        return;
      }
      if (matchesShortcut(event, keys.toggle_pause) && !event.repeat) {
        if (visibleSelection.ids.size === 0) return;
        event.preventDefault();
        const anyActive = visibleSelection.tasks.some((task) =>
          [
            "downloading",
            "waiting-network",
            "connecting",
            "verifying",
            "extracting",
          ].includes(task.status)
        );
        void bulk(anyActive ? "pause" : "resume");
        return;
      }
    };
    window.addEventListener("keydown", handler);
    return () => window.removeEventListener("keydown", handler);
  }, [
    selected,
    visible,
    visibleSelection,
    selectedOne,
    hasBlockingOverlay,
    openTaskMediaOrFile,
    showDetails,
    view,
    requestDeleteConfirmation,
    settings.shortcut_keys,
    notify,
    bulk,
  ]);

  const titlebar = isDesktop() ? (
    <Titlebar
      minimizeToTray={Boolean(settings.minimize_to_tray)}
      onHideToTray={() => {
        void hideMainToTray();
      }}
    />
  ) : null;

  const globalToastLayer = (
    <div className="toast-stack">
      {toast && (
        <div
          className="toast"
          onMouseEnter={() => setToastPaused(true)}
          onMouseLeave={() => setToastPaused(false)}
          onFocus={() => setToastPaused(true)}
          onBlur={() => setToastPaused(false)}
        >
          <span>
            {toast.kind === "ok" ? (
              <Check size={14} />
            ) : (
              <AlertCircle size={14} />
            )}
          </span>
          {toast.text}
        </div>
      )}
      {selfcheckToast && (
        <div
          className="toast toast-with-action"
          role="status"
          onMouseEnter={() => setSelfcheckPaused(true)}
          onMouseLeave={() => setSelfcheckPaused(false)}
          onFocus={() => setSelfcheckPaused(true)}
          onBlur={() => setSelfcheckPaused(false)}
        >
          <span className="toast-icon">
            <AlertTriangle size={14} />
          </span>
          <div className="toast-body">
            <span>
              {t("toasts.recoveredInterrupted", {
                count: selfcheckToast.interrupted,
                dropped:
                  selfcheckToast.dropped > 0
                    ? t("toasts.recoveredDroppedShards", {
                        count: selfcheckToast.dropped,
                      })
                    : "",
              })}
            </span>
            <button
              className="toast-action-btn"
              onClick={() => {
                const ids = selfcheckToast.taskIds;
                setSelfcheckToast(undefined);
                setView("main");
                if (ids.length > 0) {
                  setSelected(new Set(ids));
                  requestShowDetails(true);
                  setFilter("all");
                } else {
                  setFilter("failed");
                }
              }}
            >
              <ListFilter size={11} />
              {t("toasts.viewDetails")}
            </button>
          </div>
          <button
            className="toast-close-btn"
            onClick={() => setSelfcheckToast(undefined)}
            aria-label={t("common.close")}
          >
            <X size={11} />
          </button>
        </div>
      )}
      {failureToast && (
        <div
          className="toast toast-with-action"
          role="alert"
          onMouseEnter={() => setFailurePaused(true)}
          onMouseLeave={() => setFailurePaused(false)}
          onFocus={() => setFailurePaused(true)}
          onBlur={() => setFailurePaused(false)}
        >
          <span className="toast-icon">
            <AlertCircle size={14} />
          </span>
          <div className="toast-body">
            <span>{failureToast.title}</span>
            <span className="toast-subtext">{failureToast.body}</span>
            <div className="toast-actions">
              <button
                className="toast-action-btn"
                onClick={async () => {
                  const taskId = failureToast.taskId;
                  setFailureToast(undefined);
                  try {
                    await api.action(taskId, "retry");
                    focusWorkspaceTask(taskId);
                  } catch (error) {
                    notify(String(error), "error");
                  }
                }}
              >
                <RefreshCw size={11} />
                {t("toasts.retryNow")}
              </button>
              <button
                className="toast-action-btn toast-action-btn-secondary"
                onClick={() => {
                  const taskId = failureToast.taskId;
                  setFailureToast(undefined);
                  focusWorkspaceTask(taskId);
                }}
              >
                {t("toasts.viewDetails")}
              </button>
              {failureToast.body.includes("YouTube") && (
                <button
                  className="toast-action-btn toast-action-btn-secondary"
                  onClick={() => {
                    const taskId = failureToast.taskId;
                    setFailureToast(undefined);
                    setYoutubeModalTaskId(taskId);
                  }}
                >
                  <ShieldCheck size={11} />
                  {t("toasts.syncYoutubeCredentials")}
                </button>
              )}
            </div>
          </div>
          <button
            className="toast-close-btn"
            onClick={() => setFailureToast(undefined)}
            aria-label={t("common.close")}
          >
            <X size={11} />
          </button>
        </div>
      )}
    </div>
  );

  if (settingsOpen)
    return (
      <div className="app-container">
        {titlebar}
        <SettingsPage
          value={settings}
          onChange={setSettings}
          onClose={() => setSettingsOpen(false)}
          notify={notify}
          totalSpeed={totalSpeed}
          activeCount={active.length}
        />
        <WindowResizeHandles />
        {globalToastLayer}
        {showCloseConfirm && (
          <CloseConfirmDialog
            onClose={() => setShowCloseConfirm(false)}
            onConfirm={handleCloseConfirm}
          />
        )}
      </div>
    );

  const sectionTitle =
    view === "insights"
      ? t("insights.title")
      : view === "gallery"
      ? t("nav.mediaGallery")
      : view === "history"
      ? t("nav.history")
      : ([...getNav(), ...getCategories()].find(
          ([key]) => key === filter
        )?.[1] ?? t("nav.allTasks"));
  const showCompletedAt =
    view === "history" || (view === "main" && filter === "completed");
  const canToggleGalleryView =
    view === "gallery" ||
    (view === "main" && GALLERY_COMPATIBLE_FILTERS.includes(filter));
  const toggleGalleryView = () => {
    if (view === "gallery") {
      setView("main");
      setSelected(new Set());
      setPrimaryTaskId(undefined);
      return;
    }
    const nextKind: GalleryKindFilter =
      filter === "video"
        ? "video"
        : filter === "images"
        ? "image"
        : filter === "audio"
        ? "audio"
        : "all";
    setGalleryKind(nextKind);
    setView("gallery");
    setSelected(new Set());
    setPrimaryTaskId(undefined);
  };
  const hasListFilters = !!search ||
    (view === "main" && !isAdvancedFilterEmpty(advancedFilter)) ||
    (view === "history" && historyStatusFilter !== "all") ||
    (showCompletedAt && historyDate.preset !== "all");
  const resetListFilters = () => {
    setSearch("");
    if (view === "main") setAdvancedFilter({ ...EMPTY_ADVANCED_FILTER });
    else setHistoryStatusFilter("all");
    if (showCompletedAt) setHistoryDate(defaultHistoryDateRange);
  };

  return (
    <div className="app-container">
      {titlebar}
      <div className="app-frame">
        <aside className="nav-pane">
          <div
            className="brand"
            onClick={() => setAboutOpen(true)}
            title={t("app.about")}
          >
            <div className="app-icon">
              <CatDownloadMark />
            </div>
            <span>
              <b>{t("app.name")}</b>
              <small>{t("app.nameEn")}</small>
            </span>
          </div>
          <button className="new-button" onClick={() => setNewOpen(true)}>
            <Plus size={15} />
            {t("nav.newTask")}
          </button>
          <div className="nav-scroll" data-magnetic-group="rail">
            <p className="nav-label">{t("nav.tasks")}</p>
            {getNav().map(([key, label, Icon]) => (
              <button
                key={key}
                className={
                  filter === key && view === "main"
                    ? "nav-item active"
                    : "nav-item"
                }
                onClick={() => {
                  setView("main");
                  setFilter(key);
                  setSelected(new Set());
                  setPrimaryTaskId(undefined);
                }}
              >
                <Icon size={14} />
                <span>{label}</span>
                <small>
                  {key === "all"
                    ? partitioned.mainTasks.length
                    : partitioned.mainTasks.filter(
                        (task) => task.status === key
                      ).length}
                </small>
              </button>
            ))}
            <p
              className="nav-label interactive"
              onClick={() => setCategoriesExpanded(!categoriesExpanded)}
            >
              <span>{t("nav.types")}</span>
              <span
                className={`nav-label-chevron ${
                  categoriesExpanded ? "" : "collapsed"
                }`}
              >
                <ChevronDown size={12} />
              </span>
            </p>
            {categoriesExpanded && (
              <div className="nav-grid">
                {getCategories().map(([key, label, Icon]) => (
                  <button
                    key={key}
                    className={
                      filter === key && view === "main"
                        ? "nav-item active"
                        : "nav-item"
                    }
                    onClick={() => {
                      setView("main");
                      setFilter(key);
                      setSelected(new Set());
                      setPrimaryTaskId(undefined);
                    }}
                  >
                    <Icon size={14} />
                    <span>{label}</span>
                    <small>
                      {partitioned.mainTasks.filter((task) =>
                        key === "bt"
                          ? task.task_kind === "bt" || task.category === "bt"
                          : inferCategory(task.file_name, task.category) === key
                      ).length || ""}
                    </small>
                  </button>
                ))}
              </div>
            )}
            <p className="nav-label">{t("nav.archive")}</p>
            <button
              className={view === "history" ? "nav-item active" : "nav-item"}
              onClick={() => {
                setView("history");
                setSelected(new Set());
                setPrimaryTaskId(undefined);
              }}
              title={t("nav.historyArchive")}
            >
              <Archive size={14} />
              <span>{t("nav.history")}</span>
              <small>{partitioned.historyTasks.length || ""}</small>
            </button>
            <button
              className={view === "gallery" ? "nav-item active" : "nav-item"}
              data-nav-view="gallery"
              onClick={() => {
                setGalleryKind("all");
                setView("gallery");
                setSelected(new Set());
                setPrimaryTaskId(undefined);
              }}
              title={t("nav.mediaGallery")}
            >
              <Images size={14} />
              <span>{t("nav.mediaGallery")}</span>
              <small>{completedMediaCount || ""}</small>
            </button>
            <button
              className={
                view === "insights"
                  ? "nav-item ws-nav-insights-btn active"
                  : "nav-item ws-nav-insights-btn"
              }
              data-nav-view="insights"
              onClick={() => {
                setView("insights");
                setSelected(new Set());
                setPrimaryTaskId(undefined);
              }}
              title={t("nav.insights")}
            >
              <BarChart3 size={14} />
              <span>{t("nav.insights")}</span>
              <small>{scheduledCount || ""}</small>
            </button>
          </div>
          <div className="nav-footer">
            <QuickSpeedPopover
              open={quickSpeedOpen}
              settings={settings}
              totalSpeed={totalSpeed}
              activeCount={active.length}
              onClose={() => setQuickSpeedOpen(false)}
              onUpdateSettings={updateSettingsQuick}
              onOpenNetworkSettings={() => openSettingsAtSection("network")}
              notify={notify}
            />
            <button
              className="nav-settings"
              onClick={() => openSettingsAtSection()}
            >
              <Settings size={15} />
              <span>{t("nav.settings")}</span>
            </button>
            <button
              type="button"
              className={quickSpeedOpen ? "nav-status active" : "nav-status"}
              onClick={() => setQuickSpeedOpen((value) => !value)}
              aria-expanded={quickSpeedOpen}
              aria-label={t("nav.quickSpeedAria")}
              title={t("nav.quickSpeedAria")}
            >
              <i
                className={
                  isDesktop() ? "status-dot online" : "status-dot offline"
                }
              />
              <span className="nav-status-text">
                {t("nav.speedFormat", {
                  speed: `${formatBytes(totalSpeed)}/s`,
                  count: active.length,
                })}
              </span>
              {settings.speed_limit_kbps > 0 && (
                <span
                  className="nav-status-limit"
                  title={t("nav.speedLimitBadge", {
                    limit: formatSpeedLimitKbps(
                      settings.speed_limit_kbps,
                      t("quickSpeed.unlimited")
                    ),
                  })}
                >
                  {formatSpeedLimitKbps(
                    settings.speed_limit_kbps,
                    t("quickSpeed.unlimited")
                  )}
                </span>
              )}
              <NavSpeedSpark
                totalSpeed={totalSpeed}
                activeCount={active.length}
              />
            </button>
          </div>
        </aside>
        <main className="workspace">
          <header className="titlebar" data-tauri-drag-region>
            <h1 data-tauri-drag-region>{sectionTitle}</h1>
            <label className="search-box">
              <Search size={14} />
              <input
                ref={searchInputRef}
                aria-label={t("toolbar.searchAria")}
                value={search}
                onChange={(e) => setSearch(e.target.value)}
                placeholder={t("toolbar.searchPlaceholder")}
              />
              {search ? (
                <button
                  type="button"
                  onClick={() => setSearch("")}
                  aria-label={t("common.clear")}
                >
                  <X size={13} />
                </button>
              ) : (
                <kbd className="search-kbd" aria-hidden="true">
                  Ctrl+F
                </kbd>
              )}
            </label>
            <button
              type="button"
              className="ws-cmd-trigger"
              onClick={() => {
                setQuickSpeedOpen(false);
                setCommandPaletteOpen(true);
              }}
              title={t("toolbar.commandPaletteAria")}
              aria-label={t("toolbar.commandPaletteAria")}
            >
              <Command size={12} />
              <kbd className="ws-kbd" aria-hidden="true">
                ⌘K
              </kbd>
            </button>
            <div className="toolbar-actions">
              <button
                className="action-btn-standalone action-btn-primary"
                onClick={() => setNewOpen(true)}
                title={t("toolbar.newTask")}
              >
                <Plus size={14} />
              </button>

              <button
                className={`action-btn-standalone${lanDropOpen ? " active" : ""}`}
                onClick={() => {
                  setLanDropInitialLinks(undefined);
                  setLanDropOpen(true);
                }}
                title={t("toolbar.lanDrop")}
                aria-label={t("toolbar.lanDropAria")}
                aria-pressed={lanDropOpen}
              >
                <Smartphone size={14} />
              </button>

              {view === "main" && (
                <button
                  className={`action-btn-standalone${
                    advancedFilterOpen ? " active" : ""
                  }`}
                  onClick={() => setAdvancedFilterOpen((v) => !v)}
                  title={t("toolbar.advancedFilter")}
                  aria-pressed={advancedFilterOpen}
                >
                  <ListFilter size={14} />
                  {!isAdvancedFilterEmpty(advancedFilter) && (
                    <span
                      className="filter-badge"
                      aria-label={t("toolbar.filterApplied")}
                    />
                  )}
                </button>
              )}

              {canToggleGalleryView && (
                <button
                  type="button"
                  className={`action-btn-standalone${
                    view === "gallery" ? " active" : ""
                  }`}
                  data-view-toggle="gallery"
                  onClick={toggleGalleryView}
                  title={
                    view === "gallery"
                      ? t("toolbar.switchToList")
                      : t("toolbar.switchToGallery")
                  }
                  aria-label={t("toolbar.viewModeToggleAria")}
                  aria-pressed={view === "gallery"}
                >
                  {view === "gallery" ? (
                    <List size={14} />
                  ) : (
                    <LayoutGrid size={14} />
                  )}
                </button>
              )}

              {view !== "insights" && (
                <>
                  <span className="toolbar-sep" aria-hidden="true" />

                  <div className="action-group">
                    <button
                      disabled={visibleSelection.ids.size === 0}
                      onClick={() => void bulk("resume")}
                      title={t("toolbar.startTask")}
                    >
                      <Play size={14} />
                    </button>
                    <button
                      disabled={visibleSelection.ids.size === 0}
                      onClick={() => void bulk("pause")}
                      title={t("toolbar.pauseTask")}
                    >
                      <Pause size={14} />
                    </button>
                    <button
                      className="danger-action"
                      disabled={visibleSelection.ids.size === 0}
                      onClick={() =>
                        requestDeleteConfirmation(visibleSelection.ids, false)
                      }
                      title={t("toolbar.deleteRecord")}
                    >
                      <Trash2 size={14} />
                    </button>
                  </div>
                </>
              )}

              {selectedOne && view !== "insights" && (
                <div className="action-group action-group-file-ops">
                  <button
                    disabled={selectedOne.status !== "completed"}
                    onClick={() =>
                      void api
                        .openFile(selectedOne.id)
                        .catch((error) => notify(String(error), "error"))
                    }
                    title={t("toolbar.openFile")}
                  >
                    <ExternalLink size={14} />
                  </button>
                  <button
                    onClick={() =>
                      void api
                        .openFolder(selectedOne.id)
                        .catch((error) => notify(String(error), "error"))
                    }
                    title={t("toolbar.openFolder")}
                  >
                    <FolderOpen size={14} />
                  </button>
                </div>
              )}

              {view === "history" && (
                <button
                  className="action-btn-standalone danger-action"
                  disabled={partitioned.historyTasks.length === 0}
                  onClick={() =>
                    requestDeleteConfirmation(
                      new Set(partitioned.historyTasks.map((task) => task.id)),
                      true
                    )
                  }
                  title={t("toolbar.clearHistory")}
                >
                  <Trash2 size={14} />
                </button>
              )}

              <button
                className="action-btn-standalone"
                onClick={(event) => {
                  if (
                    typeof window !== "undefined" &&
                    !window.matchMedia?.("(prefers-reduced-motion: reduce)")
                      .matches
                  ) {
                    const svg = event.currentTarget.querySelector("svg");
                    svg?.animate?.(
                      [
                        { transform: "rotate(0deg)" },
                        { transform: "rotate(360deg)" },
                      ],
                      {
                        duration: 420,
                        easing: "cubic-bezier(0.22, 1, 0.36, 1)",
                      }
                    );
                  }
                  void refresh();
                }}
                title={t("toolbar.refreshList")}
              >
                <RefreshCw size={14} />
              </button>
              <PowerActionButton
                state={powerAction}
                onArm={armPowerAction}
                onCancel={cancelPowerAction}
              />
            </div>
            <button
              className={
                showDetails ? "details-toggle active" : "details-toggle"
              }
              onClick={() => setShowDetails((value) => !value)}
              title={t("toolbar.detailsPanel")}
              aria-pressed={showDetails}
            >
              {showDetails ? (
                <PanelRightClose size={15} />
              ) : (
                <PanelRightOpen size={15} />
              )}
            </button>
          </header>
          {fatal && (
            <div className="error-banner">
              <Unplug size={16} />
              <span>{t("toasts.kernelConnectionFailed", { error: fatal })}</span>
              <button onClick={() => void refresh()}>{t("common.retry")}</button>
            </div>
          )}
          <PowerActionBanner state={powerAction} onCancel={cancelPowerAction} />
          {view === "history" ? (
            <div
              className="history-filter-bar"
              aria-label={t("historyFilter.status")}
            >
              <div className="history-filter-controls">
                <span>{t("historyFilter.status")}</span>
                <Select
                  value={historyStatusFilter}
                  onChange={(val: any) =>
                    setHistoryStatusFilter(val as TaskStatus | "all")
                  }
                  options={[
                    { value: "all", label: t("historyFilter.allStatuses") },
                    { value: "completed", label: t("status.completed") },
                    { value: "failed", label: t("status.failed") },
                    { value: "cancelled", label: t("status.cancelled") },
                    { value: "interrupted", label: t("status.interrupted") },
                  ]}
                  ariaLabel={t("historyFilter.status")}
                />
                <span className="history-filter-separator" aria-hidden="true">
                  ·
                </span>
                <span>{t("historyFilter.completionDate")}</span>
                <Select
                  value={historyDate.preset}
                  onChange={(val: any) =>
                    setHistoryDate({
                      ...historyDate,
                      preset: val as typeof historyDate.preset,
                    })
                  }
                  options={[
                    { value: "all", label: t("historyFilter.allTime") },
                    { value: "today", label: t("historyFilter.today") },
                    { value: "7-days", label: t("historyFilter.last7Days") },
                    { value: "30-days", label: t("historyFilter.last30Days") },
                    { value: "custom", label: t("historyFilter.customRange") },
                  ]}
                  ariaLabel={t("historyFilter.completionDate")}
                />
                {historyDate.preset === "custom" && (
                  <>
                    <input
                      type="date"
                      aria-label={t("historyFilter.startDate")}
                      value={historyDate.start}
                      onChange={(event) =>
                        setHistoryDate({
                          ...historyDate,
                          start: event.target.value,
                        })
                      }
                    />
                    <span>{t("historyFilter.to")}</span>
                    <input
                      type="date"
                      aria-label={t("historyFilter.endDate")}
                      value={historyDate.end}
                      min={historyDate.start || undefined}
                      onChange={(event) =>
                        setHistoryDate({
                          ...historyDate,
                          end: event.target.value,
                        })
                      }
                    />
                  </>
                )}
              </div>
              <div className="history-filter-telemetry">
                <span className="history-filter-stats">
                  {listTelemetry.matchedCount === listTelemetry.totalCount
                    ? t("historyFilter.summaryAll", {
                        count: listTelemetry.matchedCount,
                        size: formatBytes(listTelemetry.totalBytes),
                      })
                    : t("historyFilter.summary", {
                        matched: listTelemetry.matchedCount,
                        total: listTelemetry.totalCount,
                        size: formatBytes(listTelemetry.totalBytes),
                      })}
                </span>
                {(historyStatusFilter !== "all" ||
                  historyDate.preset !== "all") && (
                  <button
                    type="button"
                    className="history-filter-reset"
                    onClick={() => {
                      setHistoryStatusFilter("all");
                      setHistoryDate(defaultHistoryDateRange);
                    }}
                  >
                    {t("historyFilter.reset")}
                  </button>
                )}
              </div>
            </div>
          ) : view === "main" && filter === "completed" ? (
            <HistoryDateFilter
              value={historyDate}
              onChange={setHistoryDate}
              matchedCount={listTelemetry.matchedCount}
              totalCount={listTelemetry.totalCount}
              totalBytes={listTelemetry.totalBytes}
            />
          ) : null}
          {view === "main" && advancedFilterOpen && (
            <AdvancedFilterPanel
              value={advancedFilter}
              onChange={setAdvancedFilter}
              tags={tags}
              domains={topDomains}
              quickViews={quickViews}
              matchedCount={visible.length}
              totalCount={partitioned.mainTasks.length}
              onApplyQuickView={(qv) =>
                setAdvancedFilter({ ...qv.filter })
              }
              onSaveQuickView={(name) => {
                const quickView: QuickView = {
                  id: newQuickViewId(),
                  name,
                  filter: advancedFilter,
                };
                setQuickViews((current) => [...current, quickView]);
                void api.savedViewUpsert(quickView).catch((error) => {
                  // 函数式回滚：仅移除本条，避免并发保存/删除时抹掉其他已成功的更新
                  setQuickViews((current) =>
                    current.filter((qv) => qv.id !== quickView.id)
                  );
                  notify(
                    t("toasts.quickViewSaveFailed", { error: String(error) }),
                    "error"
                  );
                });
              }}
              onDeleteQuickView={(id) => {
                const deletedView = quickViews.find((qv) => qv.id === id);
                setQuickViews((current) =>
                  current.filter((qv) => qv.id !== id)
                );
                void api.savedViewDelete(id).catch((error) => {
                  // 函数式回滚：按 id 重新插回，避免并发操作时覆盖其他更新
                  setQuickViews((current) => {
                    if (current.some((qv) => qv.id === id) || !deletedView) {
                      return current;
                    }
                    return [...current, deletedView];
                  });
                  notify(
                    t("toasts.quickViewDeleteFailed", {
                      error: String(error),
                    }),
                    "error"
                  );
                });
              }}
              onClear={() => setAdvancedFilter({ ...EMPTY_ADVANCED_FILTER })}
            />
          )}
          {view === "main" &&
            !advancedFilterOpen &&
            !isAdvancedFilterEmpty(advancedFilter) && (
              <ActiveFilterSummaryBar
                value={advancedFilter}
                tags={tags}
                matchedCount={visible.length}
                totalCount={partitioned.mainTasks.length}
                onRemoveChip={(kind, chipValue) =>
                  setAdvancedFilter((current) =>
                    removeFilterChip(current, kind, chipValue)
                  )
                }
                onExpand={() => setAdvancedFilterOpen(true)}
                onClear={() => setAdvancedFilter({ ...EMPTY_ADVANCED_FILTER })}
              />
            )}
          <section className="content-grid">
            {view === "insights" ? (
              <WorkspaceInsightsView
                tasks={tasks}
                onFocusTask={focusWorkspaceTask}
                notify={notify}
              />
            ) : view === "gallery" ? (
              <MediaGalleryView
                tasks={tasks}
                query={search}
                kind={galleryKind}
                onKindChange={setGalleryKind}
                selectedIds={visibleSelection.ids}
                onSelectTask={(task) => {
                  setPrimaryTaskId(task.id);
                  setSelected(new Set([task.id]));
                }}
                onOpenTask={openTaskMediaOrFile}
                onOpenFolder={(task) =>
                  void api
                    .openFolder(task.id)
                    .catch((error) => notify(String(error), "error"))
                }
                onInspectDetails={(task) => {
                  setPrimaryTaskId(task.id);
                  setSelected(new Set([task.id]));
                  requestShowDetails(true);
                }}
                onSendToPhone={(task) => openLanDropForTasks([task])}
                onContextMenu={(task, event) => {
                  event.preventDefault();
                  setPrimaryTaskId(task.id);
                  setContext({
                    x: event.clientX,
                    y: event.clientY,
                    id: task.id,
                  });
                  if (!selected.has(task.id)) {
                    setSelected(new Set([task.id]));
                  }
                }}
                onClearSearch={() => setSearch("")}
                onBackToAllTasks={() => {
                  setView("main");
                  setFilter("all");
                  setSelected(new Set());
                  setPrimaryTaskId(undefined);
                }}
              />
            ) : (
              <div
                className="task-list-panel"
                style={
                  Object.fromEntries(
                    Object.entries(columnWidths)
                      .filter(([_, v]) => v !== undefined)
                      .map(([k, v]) => [`--col-${k}`, `${v}px`])
                  ) as CSSProperties
                }
              >
              <div className="task-grid">
                <div className="table-header">
                  <label>
                    <input
                      ref={selectAllRef}
                      type="checkbox"
                      aria-label={t("toolbar.selectAll")}
                      checked={visibleSelection.allSelected}
                      onChange={() =>
                        setSelected(
                          visibleSelection.allSelected
                            ? new Set()
                            : new Set(visible.map((task) => task.id))
                        )
                      }
                    />
                  </label>
                  {[
                    ["file_name", t("table.fileName"), ""],
                    ["total_bytes", t("table.size"), "size"],
                    ["status", t("table.status"), "status"],
                    ["connection_count", t("table.connection"), "connection"],
                    ["downloaded_bytes", t("table.progress"), "progress"],
                    ["speed", t("table.speed"), "speed"],
                    ["eta_seconds", t("table.eta"), "eta"],
                    [
                      showCompletedAt ? "completed_at" : "created_at",
                      showCompletedAt
                        ? t("table.completedAt")
                        : t("table.createdAt"),
                      "created",
                    ],
                  ].map(([key, label, widthKey]) => (
                    <span
                      key={key}
                      role="button"
                      tabIndex={0}
                      aria-label={sort.key === key ? t(sort.desc ? "table.sortedDesc" : "table.sortedAsc", { label }) : label}
                      onKeyDown={event => {
                        if (event.key === "Enter" || event.key === " ") {
                          event.preventDefault();
                          event.currentTarget.click();
                        }
                      }}
                      onClick={() =>
                        setSort((current) => ({
                          key: key as keyof DownloadTask,
                          desc:
                            current.key === key
                              ? !current.desc
                              : ["created_at", "completed_at"].includes(key),
                        }))
                      }
                      style={{ cursor: "pointer", userSelect: "none" }}
                    >
                      {label}
                      {sort.key === key && (
                        <span
                          className={
                            sort.desc
                              ? "table-sort-arrow desc"
                              : "table-sort-arrow asc"
                          }
                          aria-hidden="true"
                        >
                          ↓
                        </span>
                      )}
                      {widthKey && (
                        <i
                          className="column-resizer"
                          onClick={event => event.stopPropagation()}
                          onMouseDown={(event) =>
                            beginResize(widthKey, event)
                          }
                        />
                      )}
                    </span>
                  ))}
                  <span />
                </div>
                <div className="task-rows">
                  {loading ? (
                    <div className="center-state">
                      <LoaderCircle className="spin" />
                    </div>
                  ) : visible.length === 0 ? (
                    <EmptyState
                      filter={filter}
                      view={view === "history" ? "history" : "main"}
                      onAdd={() => setNewOpen(true)}
                      onResetFilters={hasListFilters ? resetListFilters : undefined}
                    />
                  ) : (
                    visible.map((task) => (
                      <TaskRow
                        key={task.id}
                        task={task}
                        showCompletedAt={showCompletedAt}
                        taskTagList={taskTags[task.id] ?? []}
                        selected={selected.has(task.id)}
                        notify={notify}
                        onSelect={(event) => {
                          const multiKey = Boolean(event?.ctrlKey || event?.metaKey);
                          const rangeKey = Boolean(event?.shiftKey);
                          if (rangeKey && lastSelectedTaskId.current) {
                            const ids = visible.map((item) => item.id);
                            const startIdx = ids.indexOf(lastSelectedTaskId.current);
                            const endIdx = ids.indexOf(task.id);
                            if (startIdx >= 0 && endIdx >= 0) {
                              const [lo, hi] = startIdx < endIdx ? [startIdx, endIdx] : [endIdx, startIdx];
                              const rangeIds = ids.slice(lo, hi + 1);
                              setSelected((current) => {
                                const next = multiKey ? new Set(current) : new Set<string>();
                                for (const id of rangeIds) next.add(id);
                                return next;
                              });
                              setPrimaryTaskId(task.id);
                              return;
                            }
                          }
                          lastSelectedTaskId.current = task.id;
                          setPrimaryTaskId(task.id);
                          if (multiKey || !event) {
                            setSelected((current) => {
                              const next = new Set(current);
                              next.has(task.id)
                                ? next.delete(task.id)
                                : next.add(task.id);
                              return next;
                            });
                          } else {
                            setSelected(new Set([task.id]));
                          }
                        }}
                        onOpen={() => openTaskMediaOrFile(task)}
                        onContext={(event) => {
                          event.preventDefault();
                          setPrimaryTaskId(task.id);
                          setContext({
                            x: event.clientX,
                            y: event.clientY,
                            id: task.id,
                          });
                          if (!selected.has(task.id))
                            setSelected(new Set([task.id]));
                        }}
                        onMouseDown={(taskItem, evt) => {
                          setPrimaryTaskId(taskItem.id);
                          handleTaskMouseDown(taskItem, evt);
                        }}
                        onCheckboxMouseDown={(evt) =>
                          handleCheckboxMouseDown(
                            task.id,
                            selected.has(task.id),
                            evt
                          )
                        }
                        onCheckboxMouseEnter={() =>
                          handleCheckboxMouseEnter(task.id)
                        }
                      />
                    ))
                  )}
                </div>
              </div>
            </div>
            )}
            <div
              className={
                detailsDrawer.expanded
                  ? "details-drawer-slot is-open"
                  : "details-drawer-slot"
              }
              aria-hidden={!showDetails}
            >
              {detailsDrawer.mounted && (
                <Details
                  task={activeTask}
                  onClose={() => setShowDetails(false)}
                  notify={notify}
                  selectedCount={visibleSelection.ids.size}
                  onOpenProxySettings={() => openSettingsAtSection("network")}
                  onOpenYouTubeModal={() =>
                    setYoutubeModalTaskId(activeTask?.id || "")
                  }
                  onOpenRefreshUrl={setRefreshUrlTarget}
                  onTagsChanged={refreshTags}
                  onSendToPhone={(task) => openLanDropForTasks([task])}
                />
              )}
            </div>
          </section>
          <BulkActionBar
            selectedCount={visibleSelection.ids.size}
            selectedTaskIds={[...visibleSelection.ids]}
            tags={tags}
            taskTagsMap={taskTags}
            onStartAll={() => void bulk("resume")}
            onPauseAll={() => void bulk("pause")}
            onSetPriority={(priority) => void handleBulkPriority(priority)}
            onTagsChanged={refreshTags}
            notify={notify}
            onSendToPhone={() =>
              openLanDropForTasks(
                tasks.filter((task) => visibleSelection.ids.has(task.id))
              )
            }
            onDeleteRecords={() =>
              requestDeleteConfirmation(visibleSelection.ids, false)
            }
            onDeleteFiles={() =>
              requestDeleteConfirmation(visibleSelection.ids, true)
            }
            onDeselectAll={() => setSelected(new Set())}
          />
        </main>
        {dragOverlay && !hasBlockingOverlay && (
            <div className="drop-overlay" aria-hidden="true">
              <div className="drop-overlay-card">
                <Download size={20} strokeWidth={2} />
                <span>{t("app.dropOverlay")}</span>
              </div>
            </div>
          )}
        {newOpen && (
          <NewTaskDialog
            settings={settings}
            allTasks={tasks}
            onClose={() => {
              setNewOpen(false);
              setInitialUrlFromClipboard("");
              setDroppedTorrent(null);
            }}
            onCreated={(created) => {
              setNewOpen(false);
              setInitialUrlFromClipboard("");
              setDroppedTorrent(null);
              const list = Array.isArray(created) ? created : [created];
              notify(t("toasts.addedTasks", { count: list.length }));
              if (list.length > 0) {
                setSelected(new Set(list.map((t) => t.id)));
              }
            }}
            defaultUrl={initialUrlFromClipboard}
            defaultTorrent={droppedTorrent}
            onLocateTask={(taskId) => {
              setNewOpen(false);
              setInitialUrlFromClipboard("");
              setDroppedTorrent(null);
              focusWorkspaceTask(taskId);
            }}
            notify={notify}
          />
        )}
        {lanDropOpen && (
          <LanDropModal
            initialLinks={lanDropInitialLinks}
            onClose={() => {
              setLanDropOpen(false);
              setLanDropInitialLinks(undefined);
            }}
            onOpenNewTask={(links) => {
              setLanDropOpen(false);
              setLanDropInitialLinks(undefined);
              setInitialUrlFromClipboard(links.join("\n"));
              setNewOpen(true);
            }}
            notify={notify}
          />
        )}
        {(() => {
          const contextTask = context
            ? tasks.find((t) => t.id === context.id)
            : undefined;
          return context && contextTask ? (
            <ContextMenu
              x={context.x}
              y={context.y}
              task={contextTask}
              selectedTaskIds={visibleSelection.ids}
              allTasks={tasks}
              close={() => setContext(undefined)}
              notify={notify}
              onSetSpeedLimit={setSpeedLimitTarget}
              onRefreshUrl={setRefreshUrlTarget}
              onSendToPhone={openLanDropWithLinks}
              onDelete={(taskIds, deleteFile) =>
                requestDeleteConfirmation(taskIds, deleteFile)
              }
              onViewDetails={() => {
                setPrimaryTaskId(contextTask.id);
                if (!selected.has(contextTask.id)) {
                  setSelected(new Set([contextTask.id]));
                }
                requestShowDetails(true);
                setContext(undefined);
              }}
            />
          ) : null;
        })()}
        {speedLimitTarget && (
          <SpeedLimitDialog
            task={speedLimitTarget}
            onClose={() => setSpeedLimitTarget(null)}
            onConfirm={async (limitKb) => {
              await api.updateTaskOptions(speedLimitTarget.id, {
                perTaskSpeedLimit: limitKb * 1024,
              });
              notify(t("toasts.speedLimitUpdated"));
            }}
          />
        )}
        <CommandPalette
          open={commandPaletteOpen}
          tasks={tasks}
          settings={settings}
          onClose={() => setCommandPaletteOpen(false)}
          onNewTask={() => setNewOpen(true)}
          onPasteNewTask={() => void handlePasteNewTask()}
          onOpenLanDrop={() => {
            setLanDropInitialLinks(undefined);
            setLanDropOpen(true);
          }}
          onOpenInsights={() => {
            setView("insights");
            setSelected(new Set());
            setPrimaryTaskId(undefined);
          }}
          onStartAll={() => void handleStartAllTasks()}
          onPauseAll={() => void handlePauseAllTasks()}
          onSetSpeedLimit={(kbps) => {
            const label = formatSpeedLimitKbps(kbps, t("quickSpeed.unlimited"));
            void updateSettingsQuick(
              { speed_limit_kbps: kbps },
              t("toasts.globalSpeedLimitSet", { value: label })
            );
          }}
          onSetColorScheme={(scheme: ColorScheme) => {
            const themeLabel =
              scheme === "light"
                ? t("commandPalette.themeLabelLight")
                : scheme === "dark"
                ? t("commandPalette.themeLabelDark")
                : t("commandPalette.themeLabelSystem");
            void updateSettingsQuick(
              { color_scheme: scheme },
              t("toasts.themeSwitched", { theme: themeLabel })
            );
          }}
          onOpenSettings={(section) => openSettingsAtSection(section)}
          onFocusTask={focusWorkspaceTask}
        />
        {globalToastLayer}
        {youtubeModalTaskId !== null && (
          <YouTubeCredentialsModal
            taskId={youtubeModalTaskId || undefined}
            onClose={() => setYoutubeModalTaskId(null)}
            notify={notify}
            onSuccessRetry={() => void refreshRef.current()}
          />
        )}
        {showCloseConfirm && (
          <CloseConfirmDialog
            onClose={() => setShowCloseConfirm(false)}
            onConfirm={handleCloseConfirm}
          />
        )}
        {deleteConfirm && (
          <DeleteConfirmDialog
            request={deleteConfirm}
            tasks={tasks}
            onCancel={() => setDeleteConfirm(null)}
            onConfirm={() => {
              const { taskIds, deleteFile } = deleteConfirm;
              setDeleteConfirm(null);
              void handleDeleteTasks(taskIds, deleteFile);
            }}
          />
        )}
        {aboutOpen && (
          <AboutModal
            settings={settings}
            detectedUpdate={detectedUpdate}
            onUpdateDetected={setDetectedUpdate}
            onOpenUpdateModal={() => {
              setAboutOpen(false);
              setUpdateModalOpen(true);
            }}
            onToggleAutoCheck={async (enabled) => {
              const next = { ...settings, auto_check_app_update: enabled };
              try {
                if (isDesktop()) {
                  await api.saveSettings(next);
                }
                setSettings(next);
              } catch (error) {
                notify(String(error), "error");
              }
            }}
            onNotify={notify}
            onClose={() => setAboutOpen(false)}
          />
        )}

        {renameTarget && (
          <RenameDialog
            task={renameTarget}
            onClose={() => setRenameTarget(null)}
            onRenamed={(newName) => {
              notify(t("toasts.renamedTo", { name: newName }));
              setRenameTarget(null);
            }}
          />
        )}

        {refreshUrlTarget && (
          <RefreshUrlDialog
            task={refreshUrlTarget}
            onClose={() => setRefreshUrlTarget(null)}
            notify={notify}
          />
        )}

        {updateModalOpen && detectedUpdate && (
          <UpdateModal
            open={updateModalOpen}
            updateInfo={detectedUpdate}
            onClose={() => setUpdateModalOpen(false)}
          />
        )}
      </div>
      <WindowResizeHandles />
      {splash && (
        <div id="splash-screen" className="splash-overlay">
          <div className="splash-content">
            <div className="splash-logo">
              <CatDownloadMark />
            </div>
            <div className="splash-brand">
              <strong className="splash-title">{t("app.name")}</strong>
              <span className="splash-subtitle">{t("app.nameEn")}</span>
            </div>
            <div className="splash-loader">
              <div className="splash-loader-bar" />
            </div>
          </div>
        </div>
      )}
    </div>
  );
}
