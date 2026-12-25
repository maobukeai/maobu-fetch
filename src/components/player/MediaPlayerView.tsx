import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import {
  Camera,
  Check,
  ExternalLink,
  FastForward,
  Film,
  ListVideo,
  Maximize2,
  Minimize2,
  Minus,
  Pause,
  PictureInPicture,
  Pin,
  PinOff,
  Play,
  Ratio,
  Repeat,
  Repeat1,
  Rewind,
  Shuffle,
  SkipBack,
  SkipForward,
  Sliders,
  Subtitles,
  Volume1,
  Volume2,
  VolumeX,
  X,
} from "lucide-react";
import { convertFileSrc } from "@tauri-apps/api/core";
import { getCurrentWindow } from "@tauri-apps/api/window";
import { useFileWindow } from "../useFileWindow";
import { usePlayerSubtitles } from "./usePlayerSubtitles";
import { isHttpDownloadPreviewSource } from "./http-download-preview";
import { api, isDesktop } from "../../api";
import { formatDuration } from "../../formatters";
import type { PlaylistItem, SubtitleStyleConfig } from "../../types";
import { getActiveCueText } from "./SubtitleParser";
import type {
  ChapterMatch,
  MediaChapterItem,
  SkipIntroOutroConfig,
} from "./skip/SkipTypes";
import {
  canSkipIntro,
  canSkipOutro,
  detectChaptersFromVideo,
  loadSkipConfig,
  matchChaptersFromList,
  resolveSkipSettings,
  saveSkipConfig,
} from "./skip/SkipIntroOutroManager";
import { SkipIntroOutroPanel } from "./skip/SkipIntroOutroPanel";
import { SkipNoticeToast } from "./skip/SkipNoticeToast";
import { PlayerPeekProgressBar } from "./PlayerPeekProgressBar";
import { PlayerPlaylistDrawer } from "./PlayerPlaylistDrawer";
import { PlayerSubtitlePopover } from "./PlayerSubtitlePopover";
import { usePlayerChromeVisibility } from "./usePlayerChromeVisibility";
import { usePopoverAutoClose } from "./usePopoverAutoClose";
import { useTransientPresence } from "./useTransientPresence";
import type { PlayerPopoverKey } from "./popover-auto-close";
import {
  DOUBLE_CLICK_SEEK_SECONDS,
  classifyDoubleClickZone,
  snapVolumeDetent,
} from "./player-gestures";
import { useDesktopPlayerGestures } from "./useDesktopPlayerGestures";
import {
  PLAYBACK_RATES,
  computeSeekHover,
  formatPlaybackRateLabel,
  formatPlayerTime,
  splitMediaFilename,
  type PlayMode,
  type PlaylistSortType,
} from "./player-ui-model";
import {
  extractFolderKey,
  formatProgressSummary,
  loadAllVideoProgress,
  loadFolderLastPlayed,
  loadVideoProgress,
  normalizeMediaPathKey,
  resolveResumeSeconds,
  saveFolderLastPlayed,
  saveVideoProgress,
  type FolderLastPlayedRecord,
  type VideoProgressMap,
} from "./playback-progress";
import "./MediaPlayer.css";
import "./player-cinema-dock.css";

interface MediaPlayerProps {
  initialFile?: string;
  initialTitle?: string;
}

type AspectRatioMode = "auto" | "16:9" | "4:3" | "cover";

const ASPECT_RATIO_OPTIONS: ReadonlyArray<{
  value: AspectRatioMode;
  label: string;
  shortLabel: string;
}> = [
  { value: "auto", label: "自适应", shortLabel: "比例" },
  { value: "16:9", label: "16:9", shortLabel: "16:9" },
  { value: "4:3", label: "4:3", shortLabel: "4:3" },
  { value: "cover", label: "铺满", shortLabel: "铺满" },
];

export function MediaPlayerView({ initialFile, initialTitle }: MediaPlayerProps) {
  const [filePath, setFilePath] = useState<string>(initialFile || "");
  const previewSourceRef = useRef("");
  const isDownloadPreview = isHttpDownloadPreviewSource(filePath);
  const [videoTitle, setVideoTitle] = useState<string>(initialTitle || "");
  const [isPlaying, setIsPlaying] = useState<boolean>(false);
  const [currentTime, setCurrentTime] = useState<number>(0);
  const [duration, setDuration] = useState<number>(0);
  const [bufferedEnd, setBufferedEnd] = useState<number>(0);
  const [volume, setVolume] = useState<number>(1.0); // 0.0 ~ 2.0 (支持 200% 软音量增益)
  const [isMuted, setIsMuted] = useState<boolean>(false);
  const [playbackRate, setPlaybackRate] = useState<number>(1.0);
  const [isFullscreen, setIsFullscreen] = useState<boolean>(false);
  const [isMaximized, setIsMaximized] = useState<boolean>(false);
  const [isAlwaysOnTop, setIsAlwaysOnTop] = useState<boolean>(false);
  const prevAlwaysOnTopRef = useRef<boolean>(false);
  const lastSavedResumeRef = useRef<{ path: string; at: number }>({ path: "", at: 0 });
  const scrubRafRef = useRef<number | null>(null);
  const pendingScrubTimeRef = useRef<number | null>(null);
  const [undoPlaylist, setUndoPlaylist] = useState<PlaylistItem[] | null>(null);
  const undoPlaylistTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const blobUrlsRef = useRef<string[]>([]);
  const [isMiniMode, setIsMiniMode] = useState<boolean>(false);
  const [toastMessage, setToastMessage] = useState<string>("");
  const [overlayFeedback, setOverlayFeedback] = useState<{
    icon: string;
    text: string;
    progress?: number;
    boost?: boolean;
    pulseKey: number;
  } | null>(null);
  const overlayPulseRef = useRef(0);
  const lastOverlayIconRef = useRef<string>("");
  const volumeRef = useRef<number>(volume);
  volumeRef.current = volume;

  // 播放列表与模式
  const [playlist, setPlaylist] = useState<PlaylistItem[]>([]);
  const [showPlaylist, setShowPlaylist] = useState<boolean>(false);
  const [playMode, setPlayMode] = useState<PlayMode>("loop");
  const [searchKeyword, setSearchKeyword] = useState<string>("");
  const [sortType, setSortType] = useState<PlaylistSortType>("default");
  const [showSortMenu, setShowSortMenu] = useState<boolean>(false);
  const [locateNonce, setLocateNonce] = useState<number>(0);
  const [progressMap, setProgressMap] = useState<VideoProgressMap>(() => loadAllVideoProgress());
  const [folderResumeHint, setFolderResumeHint] = useState<FolderLastPlayedRecord | null>(null);
  const [folderResumeDismissed, setFolderResumeDismissed] = useState<boolean>(false);
  const [folderResumeToast, setFolderResumeToast] = useState<FolderLastPlayedRecord | null>(null);
  const folderResumeToastTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const folderResumePendingKeyRef = useRef<string>("");
  const activeItemRef = useRef<HTMLDivElement | null>(null);

  // 字幕状态与样式偏好 (持久化到 localStorage)
  const [subtitleOffset, setSubtitleOffset] = useState<number>(0);
  const [showSpeedMenu, setShowSpeedMenu] = useState<boolean>(false);
  const [showSubtitleMenu, setShowSubtitleMenu] = useState<boolean>(false);
  const [showVolumeMenu, setShowVolumeMenu] = useState<boolean>(false);
  const [showAspectMenu, setShowAspectMenu] = useState<boolean>(false);
  const [aspectRatio, setAspectRatio] = useState<AspectRatioMode>("auto");

  const [subStyle, setSubStyle] = useState<SubtitleStyleConfig>(() => {
    try {
      const saved = localStorage.getItem("maobu_player_sub_style");
      if (saved) {
        return JSON.parse(saved);
      }
    } catch {}
    return {
      fontSize: 20,
      color: "#ffffff",
      bgOpacity: 0.45,
      bottomOffset: 7,
    };
  });

  const updateSubStyle = useCallback((updater: (prev: SubtitleStyleConfig) => SubtitleStyleConfig) => {
    setSubStyle((prev) => {
      const next = updater(prev);
      try {
        localStorage.setItem("maobu_player_sub_style", JSON.stringify(next));
      } catch {}
      return next;
    });
  }, []);

  // 进度条 Hover 预览与指针拖拽
  const [hoverProgress, setHoverProgress] = useState<{ x: number; time: number } | null>(null);
  const [isScrubbing, setIsScrubbing] = useState<boolean>(false);

  const videoRef = useRef<HTMLVideoElement | null>(null);
  const containerRef = useRef<HTMLDivElement | null>(null);
  const stageRef = useRef<HTMLDivElement | null>(null);
  const fileInputRef = useRef<HTMLInputElement | null>(null);
  const subtitleInputRef = useRef<HTMLInputElement | null>(null);
  const toastTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const overlayTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);

  const triggerToast = useCallback((msg: string) => {
    setToastMessage(msg);
    if (toastTimerRef.current) clearTimeout(toastTimerRef.current);
    toastTimerRef.current = setTimeout(() => setToastMessage(""), 2500);
  }, []);

  // 跳过片头片尾与剧集识别状态
  const [showSkipMenu, setShowSkipMenu] = useState<boolean>(false);
  const isAnyMenuOpen =
    showSpeedMenu ||
    showSubtitleMenu ||
    showVolumeMenu ||
    showSkipMenu ||
    showAspectMenu;
  const activePopover: PlayerPopoverKey | null = showVolumeMenu
    ? "volume"
    : showAspectMenu
      ? "aspect"
      : showSpeedMenu
        ? "speed"
        : showSkipMenu
          ? "skip"
          : showSubtitleMenu
            ? "subtitle"
            : null;
  const closePopoverByKey = useCallback((key: PlayerPopoverKey) => {
    switch (key) {
      case "volume":
        setShowVolumeMenu(false);
        break;
      case "aspect":
        setShowAspectMenu(false);
        break;
      case "speed":
        setShowSpeedMenu(false);
        break;
      case "skip":
        setShowSkipMenu(false);
        break;
      case "subtitle":
        setShowSubtitleMenu(false);
        break;
    }
  }, []);
  const { getWrapperProps: getPopoverWrapperProps } = usePopoverAutoClose({
    activePopover,
    onClosePopover: closePopoverByKey,
  });
  const {
    dockMode,
    showTitlebar,
    hideCursor,
    notifyActivity,
    handleRootMouseMove,
    handleRootMouseLeave,
    handleDockMouseEnter,
    handleDockMouseLeave,
    handleTitlebarMouseEnter,
    handleTitlebarMouseLeave,
    handleDockFocusCapture,
    handleDockBlurCapture,
  } = usePlayerChromeVisibility({
    containerRef,
    isPlaying,
    isMiniMode,
    isScrubbing,
    isPlaylistOpen: showPlaylist,
    isAnyMenuOpen,
  });
  const [skipConfig, setSkipConfig] = useState<SkipIntroOutroConfig>(loadSkipConfig);
  const [containerChapters, setContainerChapters] = useState<MediaChapterItem[]>([]);
  const [chapterMarks, setChapterMarks] = useState<ChapterMatch | null>(null);
  const containerChaptersRef = useRef<MediaChapterItem[]>([]);
  containerChaptersRef.current = containerChapters;
  const skipConfigRef = useRef<SkipIntroOutroConfig>(skipConfig);
  skipConfigRef.current = skipConfig;
  const [skipToast, setSkipToast] = useState<{
    type: "intro" | "outro" | null;
    seconds?: number;
    countdown?: number;
    countdownTotal?: number;
  }>({ type: null });

  const hasSkippedIntroRef = useRef<boolean>(false);
  const hasSkippedOutroRef = useRef<boolean>(false);
  const outroTimerRef = useRef<ReturnType<typeof setInterval> | null>(null);
  const introToastTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);

  const updateSkipConfig = useCallback(
    (updater: (prev: SkipIntroOutroConfig) => SkipIntroOutroConfig) => {
      setSkipConfig((prev) => {
        const next = updater(prev);
        saveSkipConfig(next);
        return next;
      });
    },
    []
  );

  const effectiveChapterMarks = useMemo(() => {
    const fromContainer = matchChaptersFromList(containerChapters, duration);
    return fromContainer ?? chapterMarks;
  }, [containerChapters, duration, chapterMarks]);

  const resolvedSkip = useMemo(
    () =>
      resolveSkipSettings(
        filePath,
        videoTitle,
        skipConfig,
        playlist.length,
        effectiveChapterMarks
      ),
    [filePath, videoTitle, skipConfig, playlist.length, effectiveChapterMarks]
  );
  const resolvedSkipRef = useRef(resolvedSkip);
  resolvedSkipRef.current = resolvedSkip;

  const applySeriesSetting = useCallback(
    (introSeconds: number, outroSeconds: number) => {
      if (!resolvedSkip.seriesKey) return;
      updateSkipConfig((prev) => ({
        ...prev,
        enabled: true,
        autoDetect: resolvedSkipRef.current.source === "chapter" ? false : prev.autoDetect,
        seriesSettings: {
          ...prev.seriesSettings,
          [resolvedSkip.seriesKey]: {
            introSeconds,
            outroSeconds,
            updatedAt: Date.now(),
          },
        },
      }));
    },
    [resolvedSkip.seriesKey, updateSkipConfig]
  );

  const clearSeriesSetting = useCallback(() => {
    if (!resolvedSkip.seriesKey) return;
    updateSkipConfig((prev) => {
      const copy = { ...prev.seriesSettings };
      delete copy[resolvedSkip.seriesKey];
      return { ...prev, seriesSettings: copy };
    });
    triggerToast("已重置当前剧集专属记忆，恢复全局预设");
  }, [resolvedSkip.seriesKey, triggerToast, updateSkipConfig]);

  const { subtitles, subtitleName, activeSubtitlePath, matchedSubtitles,
    loadSubtitleFile, importSubtitle, scanSubtitles, clearSubtitle, resetSubtitles } = usePlayerSubtitles(triggerToast);
  const fileRevision = useRef(0);

  const handleSelectSubtitleFile = (event: React.ChangeEvent<HTMLInputElement>) => {
    const file = event.target.files?.[0];
    if (file) importSubtitle(file);
    event.target.value = "";
  };

  // 音频增益节点 (支持 200% 软音量)
  const audioCtxRef = useRef<AudioContext | null>(null);
  const gainNodeRef = useRef<GainNode | null>(null);

  // 自然数排序辅助
  const compareNatural = useCallback((a: string, b: string) => {
    return a.localeCompare(b, "zh-CN", { numeric: true, sensitivity: "base" });
  }, []);

  // 经过搜索与排序过滤后的展示列表
  const displayPlaylist = useMemo(() => {
    let list = [...playlist];
    if (searchKeyword.trim()) {
      const q = searchKeyword.toLowerCase().trim();
      list = list.filter((item) => item.name.toLowerCase().includes(q));
    }

    switch (sortType) {
      case "name-asc":
        list.sort((a, b) => compareNatural(a.name, b.name));
        break;
      case "name-desc":
        list.sort((a, b) => compareNatural(b.name, a.name));
        break;
      case "size-desc":
        list.sort((a, b) => (b.size_bytes || 0) - (a.size_bytes || 0));
        break;
      case "size-asc":
        list.sort((a, b) => (a.size_bytes || 0) - (b.size_bytes || 0));
        break;
      default:
        break;
    }
    return list;
  }, [playlist, searchKeyword, sortType, compareNatural]);

  // 定位到当前播放项（若被搜索词过滤隐藏则自动清除筛选再居中）
  const scrollToActiveItem = useCallback(() => {
    const activeKey = normalizeMediaPathKey(filePath);
    if (!activeKey || !playlist.some((it) => normalizeMediaPathKey(it.path) === activeKey)) {
      triggerToast("当前视频不在列表中");
      return;
    }
    const visibleMatch = displayPlaylist.some((it) => normalizeMediaPathKey(it.path) === activeKey);
    if (!visibleMatch && searchKeyword.trim()) {
      setSearchKeyword("");
      setLocateNonce((n) => n + 1);
      triggerToast("已清除筛选并定位到当前视频");
      return;
    }
    setLocateNonce((n) => n + 1);
    triggerToast("已定位到当前播放视频");
  }, [displayPlaylist, filePath, playlist, searchKeyword, triggerToast]);

  // 复制路径
  const copyItemPath = useCallback((e: React.MouseEvent, path: string) => {
    e.stopPropagation();
    navigator.clipboard.writeText(path).then(() => {
      triggerToast("已复制视频完整路径");
    }).catch(() => {
      triggerToast("复制失败");
    });
  }, [triggerToast]);

  const triggerOverlay = useCallback(
    (icon: string, text: string, options?: { progress?: number; boost?: boolean }) => {
      if (icon !== "volume" || lastOverlayIconRef.current !== icon) {
        overlayPulseRef.current += 1;
      }
      lastOverlayIconRef.current = icon;
      setOverlayFeedback({ icon, text, ...options, pulseKey: overlayPulseRef.current });
      if (overlayTimerRef.current) clearTimeout(overlayTimerRef.current);
      overlayTimerRef.current = setTimeout(() => {
        overlayTimerRef.current = null;
        lastOverlayIconRef.current = "";
        setOverlayFeedback(null);
      }, 720);
    },
    []
  );

  useEffect(() => () => {
    if (overlayTimerRef.current) clearTimeout(overlayTimerRef.current);
  }, []);

  // 记录单视频播放进度与所在目录的“上次播放视频”
  const persistPlaybackProgress = useCallback(
    (
      targetPath: string,
      targetName: string,
      time: number,
      dur: number,
      options?: { completed?: boolean; forceFolderUpdate?: boolean },
    ) => {
      if (!targetPath || isHttpDownloadPreviewSource(targetPath) || targetPath.startsWith("blob:")) {
        return;
      }
      const saved = saveVideoProgress(targetPath, time, dur, {
        completed: options?.completed,
      });
      if (saved) {
        const key = normalizeMediaPathKey(targetPath);
        if (key) {
          setProgressMap((prev) => ({ ...prev, [key]: saved }));
        }
      }

      const folderKey = extractFolderKey(targetPath);
      const pendingFolder = folderResumePendingKeyRef.current;
      const shouldRecordFolder =
        options?.forceFolderUpdate === true ||
        options?.completed === true ||
        time > 5 ||
        !pendingFolder ||
        pendingFolder !== folderKey;

      if (shouldRecordFolder) {
        if (pendingFolder && pendingFolder === folderKey) {
          folderResumePendingKeyRef.current = "";
        }
        saveFolderLastPlayed(targetPath, targetName, time, dur, {
          completed: options?.completed,
        });
      }
    },
    [],
  );

  const flushResumePositionRef = useRef<() => void>(() => {});

  // 自动载入视频所在目录的所有视频构建播放列表
  const refreshFolderPlaylist = useCallback(async (targetPath: string, revision: number) => {
    if (!targetPath) return;
    if (isDesktop()) {
      try {
        const items = await api.playerGetFolderVideos(targetPath);
        if (revision === fileRevision.current && items.length > 0) {
          setPlaylist(items);
        }
      } catch (e) {
        if (revision === fileRevision.current) triggerToast("无法读取同目录视频，仍可播放当前文件");
      }
    } else {
      setPlaylist((prev) => {
        if (!prev.some((it) => it.path === targetPath)) {
          return [...prev, { path: targetPath, name: targetPath.split(/[\\/]/).pop() || "视频", size_bytes: 0 }];
        }
        return prev;
      });
    }
  }, [triggerToast]);

  // 加载指定视频并播放
  const loadAndPlayVideo = useCallback((path: string, title?: string, keepPlaylist = false) => {
    flushResumePositionRef.current();
    const revision = ++fileRevision.current;
    const preview = isHttpDownloadPreviewSource(path);
    if (previewSourceRef.current && previewSourceRef.current !== path) {
      void api.releaseHttpDownloadPreview(previewSourceRef.current).catch(() => {});
    }
    previewSourceRef.current = preview ? path : "";
    const resolvedTitle = title || path.split(/[\\/]/).pop() || "视频播放";

    if (folderResumeToastTimerRef.current) {
      clearTimeout(folderResumeToastTimerRef.current);
      folderResumeToastTimerRef.current = null;
    }

    if (!preview && !path.startsWith("blob:")) {
      const folderKey = extractFolderKey(path);
      const savedLast = loadFolderLastPlayed(path);
      const isDifferentLast =
        Boolean(savedLast) &&
        normalizeMediaPathKey(savedLast!.path) !== normalizeMediaPathKey(path);

      if (!keepPlaylist && isDifferentLast && savedLast) {
        folderResumePendingKeyRef.current = folderKey;
        setFolderResumeHint(savedLast);
        setFolderResumeDismissed(false);
        setFolderResumeToast(savedLast);
        folderResumeToastTimerRef.current = setTimeout(() => {
          folderResumeToastTimerRef.current = null;
          setFolderResumeToast(null);
        }, 8000);
      } else {
        folderResumePendingKeyRef.current = "";
        setFolderResumeToast(null);
        if (!keepPlaylist) {
          setFolderResumeHint(null);
          setFolderResumeDismissed(false);
        } else if (savedLast && normalizeMediaPathKey(savedLast.path) === normalizeMediaPathKey(path)) {
          setFolderResumeHint(null);
        }
        const existingProgress = loadVideoProgress(path);
        saveFolderLastPlayed(
          path,
          resolvedTitle,
          existingProgress?.time ?? 0,
          existingProgress?.duration ?? 0,
          { completed: existingProgress?.completed },
        );
      }
    } else {
      folderResumePendingKeyRef.current = "";
      setFolderResumeHint(null);
      setFolderResumeToast(null);
    }

    setFilePath(path);
    setVideoTitle(resolvedTitle);
    resetSubtitles();
    setDuration(0);
    setIsPlaying(false);
    setCurrentTime(0);
    setBufferedEnd(0);
    hasSkippedIntroRef.current = false;
    hasSkippedOutroRef.current = false;
    setContainerChapters([]);
    setChapterMarks(null);
    setSkipToast({ type: null });
    if (outroTimerRef.current) clearInterval(outroTimerRef.current);
    if (introToastTimerRef.current) clearTimeout(introToastTimerRef.current);
    if (preview) { setPlaylist([]); return; }
    if (isDesktop()) {
      if (!keepPlaylist) setPlaylist([{ path, name: resolvedTitle, size_bytes: 0 }]);
      void scanSubtitles(path);
      // 异步零外依读取 MKV / MP4 容器内嵌章节（受 revision 守卫防切集串台）
      void api
        .playerGetChapters(path)
        .then((chapters) => {
          if (revision === fileRevision.current) {
            setContainerChapters(Array.isArray(chapters) ? chapters : []);
          }
        })
        .catch(() => {});
    }
    if (!keepPlaylist) void refreshFolderPlaylist(path, revision);
  }, [refreshFolderPlaylist, resetSubtitles, scanSubtitles]);

  useFileWindow("player-load-file", api.playerGetCurrentFile, loadAndPlayVideo, triggerToast,
    fileRevision, initialFile, initialTitle);

  // 初始化 Web Audio API 增益节点
  const initAudioGain = useCallback(() => {
    if (audioCtxRef.current || !videoRef.current) return;
    try {
      const AudioCtx = window.AudioContext || (window as unknown as { webkitAudioContext: typeof AudioContext }).webkitAudioContext;
      const ctx = new AudioCtx();
      const source = ctx.createMediaElementSource(videoRef.current);
      const gainNode = ctx.createGain();
      gainNode.gain.value = volume;
      source.connect(gainNode);
      gainNode.connect(ctx.destination);
      audioCtxRef.current = ctx;
      gainNodeRef.current = gainNode;
    } catch {
      // 忽略部分策略报错
    }
  }, [volume]);

  // 更新音量与增益
  useEffect(() => {
    if (gainNodeRef.current) {
      gainNodeRef.current.gain.value = isMuted ? 0 : volume;
    } else if (videoRef.current) {
      videoRef.current.volume = isMuted ? 0 : Math.min(1.0, volume);
    }
  }, [volume, isMuted]);

  // 记忆播放与自动续播
  const handleLoadedMetadata = useCallback(() => {
    const video = videoRef.current;
    if (!video) return;
    const dur = video.duration;
    setDuration(dur);

    // 探测浏览器内嵌章节并优先结合 Rust 原生解析的 MKV/MP4 容器章节实时决策（避免使用旧 ref）
    const videoMarks = detectChaptersFromVideo(video);
    setChapterMarks(videoMarks);
    const freshChapterMarks =
      matchChaptersFromList(containerChaptersRef.current, dur) ?? videoMarks;
    const curResolved = resolveSkipSettings(
      filePath,
      videoTitle,
      skipConfigRef.current,
      playlist.length,
      freshChapterMarks
    );

    let willResume = false;
    if (filePath && !isDownloadPreview) {
      const savedRecord = loadVideoProgress(filePath);
      const savedTime = resolveResumeSeconds(savedRecord, dur);
      if (savedTime > 0) {
        video.currentTime = savedTime;
        setCurrentTime(savedTime);
        persistPlaybackProgress(filePath, videoTitle, savedTime, dur);
        triggerToast(`已从上次记忆位置 ${formatDuration(Math.floor(savedTime))} 继续`);
        willResume = true;
      } else if (dur > 0) {
        const folderKey = extractFolderKey(filePath);
        if (!folderResumePendingKeyRef.current || folderResumePendingKeyRef.current !== folderKey) {
          saveFolderLastPlayed(filePath, videoTitle, 0, dur, {
            completed: savedRecord?.completed,
          });
        }
      }
    }

    // 若无需从历史位置继续，且满足 0s 起点片头跳过（冷开场片头由 timeupdate 播到起点时触发）
    if (
      !isDownloadPreview && !willResume &&
      curResolved.enabled &&
      canSkipIntro(
        0,
        curResolved.introSeconds,
        dur,
        hasSkippedIntroRef.current,
        curResolved.introStartSeconds
      )
    ) {
      video.currentTime = curResolved.introEndSeconds;
      hasSkippedIntroRef.current = true;
      setSkipToast({ type: "intro", seconds: curResolved.introSeconds });
      if (introToastTimerRef.current) clearTimeout(introToastTimerRef.current);
      introToastTimerRef.current = setTimeout(() => {
        setSkipToast((prev) => (prev.type === "intro" ? { type: null } : prev));
      }, 5000);
    }

    video.play().then(() => setIsPlaying(true)).catch(() => setIsPlaying(false));
  }, [filePath, isDownloadPreview, persistPlaybackProgress, playlist.length, triggerToast, videoTitle]);

  // 定时记录播放进度与自动跳过片头片尾
  const handleTimeUpdate = useCallback(() => {
    const video = videoRef.current;
    if (!video) return;
    const ct = video.currentTime;
    const dur = video.duration || duration;

    setCurrentTime(ct);

    if (video.buffered.length > 0) {
      setBufferedEnd(video.buffered.end(video.buffered.length - 1));
    }

    if (isDownloadPreview) return;

    if (filePath && ct > 3) {
      const now = Date.now();
      if (
        lastSavedResumeRef.current.path !== filePath ||
        now - lastSavedResumeRef.current.at >= 4000
      ) {
        lastSavedResumeRef.current = { path: filePath, at: now };
        persistPlaybackProgress(filePath, videoTitle, ct, dur);
      }
    }

    const curResolved = resolvedSkipRef.current;
    // 片头自动跳过触发（支持 0s 片头与冷开场非零起点 OP 区间）
    if (
      curResolved.enabled &&
      canSkipIntro(
        ct,
        curResolved.introSeconds,
        dur,
        hasSkippedIntroRef.current,
        curResolved.introStartSeconds
      )
    ) {
      video.currentTime = curResolved.introEndSeconds;
      hasSkippedIntroRef.current = true;
      setSkipToast({ type: "intro", seconds: curResolved.introSeconds });
      if (introToastTimerRef.current) clearTimeout(introToastTimerRef.current);
      introToastTimerRef.current = setTimeout(() => {
        setSkipToast((prev) => (prev.type === "intro" ? { type: null } : prev));
      }, 5000);
    }

    // 片尾自动跳过触发（优先精确章节起点，否则按剩余时长）
    if (
      curResolved.enabled &&
      canSkipOutro(
        ct,
        curResolved.outroSeconds,
        dur,
        hasSkippedOutroRef.current,
        curResolved.outroStartSeconds
      )
    ) {
      hasSkippedOutroRef.current = true;
      if (curResolved.autoPlayNextOnOutro && playlist.length > 1) {
        if (outroTimerRef.current) clearInterval(outroTimerRef.current);
        const totalSeconds = 5;
        let count = totalSeconds;
        setSkipToast({ type: "outro", countdown: count, countdownTotal: totalSeconds });
        outroTimerRef.current = setInterval(() => {
          count -= 1;
          if (count <= 0) {
            if (outroTimerRef.current) clearInterval(outroTimerRef.current);
            setSkipToast({ type: null });
            playNextVideoRef.current(true);
          } else {
            setSkipToast({ type: "outro", countdown: count, countdownTotal: totalSeconds });
          }
        }, 1000);
      }
    }
  }, [duration, filePath, isDownloadPreview, playlist.length]);

  const changeAspectRatio = useCallback(
    (nextMode: AspectRatioMode) => {
      setAspectRatio(nextMode);
      setShowAspectMenu(false);
      const option = ASPECT_RATIO_OPTIONS.find((item) => item.value === nextMode);
      const label = option?.label ?? "自适应";
      triggerOverlay("speed", `画面 ${label}`);
      triggerToast(`画面比例：${label}`);
      notifyActivity();
    },
    [notifyActivity, triggerOverlay, triggerToast]
  );

  // 播放/暂停切换
  const togglePlay = useCallback(() => {
    initAudioGain();
    const video = videoRef.current;
    if (!video) return;
    if (video.paused) {
      video.play().then(() => {
        setIsPlaying(true);
        triggerOverlay("play", "播放");
      }).catch((e) => {
        triggerToast(`无法播放: ${e.message || '格式不支持'}`);
      });
    } else {
      video.pause();
      setIsPlaying(false);
      triggerOverlay("pause", "暂停");
    }
  }, [initAudioGain, triggerOverlay, triggerToast]);

  // 快进/快退 (方向键保留 5s)
  const seekRelative = useCallback((seconds: number) => {
    const video = videoRef.current;
    if (!video) return;
    const target = Math.max(0, Math.min(video.duration || 0, video.currentTime + seconds));
    video.currentTime = target;
    triggerOverlay(seconds > 0 ? "forward" : "rewind", `${seconds > 0 ? "+" : ""}${seconds}s`);
    notifyActivity();
  }, [notifyActivity, triggerOverlay]);

  // 切换上一视频
  const playPlaylistItem = useCallback((path: string, title: string) => {
    const video = videoRef.current;
    if (path === filePath && video) {
      video.currentTime = 0;
      void video.play().catch(() => triggerToast("无法继续播放，请检查视频文件"));
    } else {
      loadAndPlayVideo(path, title, true);
    }
  }, [filePath, loadAndPlayVideo, triggerToast]);

  const playPrevVideo = useCallback(() => {
    if (playlist.length === 0) {
      if (videoRef.current) {
        videoRef.current.currentTime = 0;
        void videoRef.current.play().catch(() => triggerToast("无法继续播放，请检查视频文件"));
      }
      return;
    }

    const currentIndex = playlist.findIndex((it) => it.path === filePath);
    let targetIndex = currentIndex - 1;

    if (targetIndex < 0) {
      if (playMode === "loop") {
        targetIndex = playlist.length - 1;
      } else {
        triggerToast("已是播放列表第一个视频");
        return;
      }
    }

    const targetItem = playlist[targetIndex];
    if (targetItem) {
      playPlaylistItem(targetItem.path, targetItem.name);
      triggerToast(`上一视频: ${targetItem.name}`);
      triggerOverlay("prev", "上一视频");
    }
  }, [filePath, playPlaylistItem, playMode, playlist, triggerOverlay, triggerToast]);

  // 切换下一视频
  const playNextVideo = useCallback((autoTrigger = false) => {
    if (playlist.length === 0) {
      if (videoRef.current) {
        videoRef.current.currentTime = 0;
        void videoRef.current.play().catch(() => triggerToast("无法继续播放，请检查视频文件"));
      }
      return;
    }

    if (autoTrigger && playMode === "single") {
      if (videoRef.current) {
        videoRef.current.currentTime = 0;
        void videoRef.current.play().catch(() => triggerToast("无法继续播放，请检查视频文件"));
      }
      return;
    }

    const currentIndex = playlist.findIndex((it) => it.path === filePath);
    let targetIndex = 0;

    if (playMode === "shuffle") {
      if (playlist.length > 1) {
        do {
          targetIndex = Math.floor(Math.random() * playlist.length);
        } while (targetIndex === currentIndex);
      }
    } else {
      targetIndex = currentIndex + 1;
      if (targetIndex >= playlist.length) {
        if (playMode === "loop") {
          targetIndex = 0;
        } else {
          if (autoTrigger) {
            setIsPlaying(false);
            triggerToast("已播放完列表全部视频");
          } else {
            triggerToast("已是播放列表最后一个视频");
          }
          return;
        }
      }
    }

    const targetItem = playlist[targetIndex];
    if (targetItem) {
      playPlaylistItem(targetItem.path, targetItem.name);
      triggerToast(`下一视频: ${targetItem.name}`);
      triggerOverlay("next", "下一视频");
    }
  }, [filePath, playPlaylistItem, playMode, playlist, triggerOverlay, triggerToast]);

  const playNextVideoRef = useRef(playNextVideo);
  playNextVideoRef.current = playNextVideo;

  // 撤销跳过片头（冷开场 OP 返回至 OP 起点，常规片头返回 0s）
  const handleUndoIntro = useCallback(() => {
    const startPos = Math.max(0, resolvedSkipRef.current.introStartSeconds);
    if (videoRef.current) {
      videoRef.current.currentTime = startPos;
      videoRef.current.play().catch(() => {});
    }
    hasSkippedIntroRef.current = true;
    if (introToastTimerRef.current) clearTimeout(introToastTimerRef.current);
    setSkipToast({ type: null });
    triggerToast(
      startPos > 0
        ? `已撤销跳过片头，返回 ${formatPlayerTime(startPos)} 播放`
        : "已撤销跳过片头，返回开头播放"
    );
  }, [triggerToast]);

  // 立即跳过片尾
  const handleSkipOutroNow = useCallback(() => {
    if (outroTimerRef.current) clearInterval(outroTimerRef.current);
    setSkipToast({ type: null });
    playNextVideoRef.current(true);
  }, []);

  // 取消跳过片尾
  const handleCancelOutroSkip = useCallback(() => {
    if (outroTimerRef.current) clearInterval(outroTimerRef.current);
    setSkipToast({ type: null });
    triggerToast("已取消跳过片尾，继续播放当前视频");
  }, [triggerToast]);

  // 循环切换播放模式
  const cyclePlayMode = useCallback(() => {
    const modes: PlayMode[] = ["loop", "sequence", "single", "shuffle"];
    const currentIdx = modes.indexOf(playMode);
    const nextMode = modes[(currentIdx + 1) % modes.length];
    setPlayMode(nextMode);

    const labels: Record<PlayMode, string> = {
      loop: "列表循环",
      sequence: "顺序播放",
      single: "单曲循环",
      shuffle: "随机播放",
    };
    triggerOverlay(nextMode, labels[nextMode]);
    triggerToast(`播放模式: ${labels[nextMode]}`);
  }, [playMode, triggerOverlay, triggerToast]);

  // 调整音量（100% 处磁吸停顿，HUD 附带迷你进度条）
  const adjustVolume = useCallback((delta: number) => {
    initAudioGain();
    const next = snapVolumeDetent(volumeRef.current, delta);
    volumeRef.current = next;
    setVolume(next);
    setIsMuted(false);
    triggerOverlay("volume", `音量 ${Math.round(next * 100)}%`, {
      progress: Math.round(Math.min(1, next) * 100),
      boost: next > 1,
    });
    notifyActivity();
  }, [initAudioGain, notifyActivity, triggerOverlay]);

  // 调整倍速
  const changePlaybackRate = useCallback((rate: number) => {
    const video = videoRef.current;
    if (!video) return;
    video.playbackRate = rate;
    setPlaybackRate(rate);
    setShowSpeedMenu(false);
    triggerOverlay("speed", `${rate}x`);
    notifyActivity();
  }, [notifyActivity, triggerOverlay]);

  // 切换全屏
  const toggleFullscreen = useCallback(async () => {
    if (isDesktop()) {
      try {
        const next = await api.playerWindowToggleFullscreen();
        setIsFullscreen(next);
      } catch (err) {
        console.error("Fullscreen error:", err);
      }
    } else if (containerRef.current) {
      if (!document.fullscreenElement) {
        await containerRef.current.requestFullscreen();
        setIsFullscreen(true);
      } else {
        await document.exitFullscreen();
        setIsFullscreen(false);
      }
    }
    notifyActivity();
  }, [notifyActivity]);

  const clickTimeoutRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const drawerRef = useRef<HTMLDivElement | null>(null);
  const playlistBtnRef = useRef<HTMLButtonElement | null>(null);
  const justClosedDrawerRef = useRef<number>(0);

  // 点击外部自动关闭播放列表抽屉与排序菜单
  useEffect(() => {
    if (!showPlaylist) return;

    const handlePointerDownOutside = (e: MouseEvent | TouchEvent) => {
      const target = e.target as Node | null;
      if (!target) return;

      // 如果点击在抽屉内部或打开播放列表的按钮上，不关闭
      if (drawerRef.current && drawerRef.current.contains(target)) {
        return;
      }
      if (playlistBtnRef.current && playlistBtnRef.current.contains(target)) {
        return;
      }

      justClosedDrawerRef.current = Date.now();
      setShowPlaylist(false);
      setShowSortMenu(false);
    };

    document.addEventListener("mousedown", handlePointerDownOutside, true);
    return () => {
      document.removeEventListener("mousedown", handlePointerDownOutside, true);
    };
  }, [showPlaylist]);

  // 监听窗口最大化/全屏真实状态，并在组件卸载时释放临时对象 URL 与定时器
  useEffect(() => {
    const syncWebFullscreen = () => {
      if (!isDesktop()) setIsFullscreen(Boolean(document.fullscreenElement));
    };
    document.addEventListener("fullscreenchange", syncWebFullscreen);
    let unlisten: (() => void) | undefined;
    if (isDesktop()) {
      const win = getCurrentWindow();
      const syncDesktopWindowState = () => {
        win.isMaximized().then(setIsMaximized).catch(() => {});
        win.isFullscreen().then(setIsFullscreen).catch(() => {});
      };
      syncDesktopWindowState();
      win.onResized(syncDesktopWindowState).then((fn) => {
        unlisten = fn;
      }).catch(() => {});
    }
    return () => {
      document.removeEventListener("fullscreenchange", syncWebFullscreen);
      unlisten?.();
      if (scrubRafRef.current !== null) cancelAnimationFrame(scrubRafRef.current);
      if (undoPlaylistTimerRef.current) clearTimeout(undoPlaylistTimerRef.current);
      if (folderResumeToastTimerRef.current) clearTimeout(folderResumeToastTimerRef.current);
      for (const url of blobUrlsRef.current) {
        URL.revokeObjectURL(url);
      }
      blobUrlsRef.current = [];
    };
  }, []);

  // 暂停、切集或关闭窗口前立即保存播放进度与目录“上次播放”记录
  const flushResumePosition = useCallback(() => {
    if (isDownloadPreview || !filePath) return;
    const video = videoRef.current;
    if (!video) return;
    const ct = video.currentTime;
    const dur = video.duration || duration;
    if (ct > 3 || (dur > 0 && ct >= dur - 5)) {
      persistPlaybackProgress(filePath, videoTitle, ct, dur);
      lastSavedResumeRef.current = { path: filePath, at: Date.now() };
    }
  }, [duration, filePath, isDownloadPreview, persistPlaybackProgress, videoTitle]);
  flushResumePositionRef.current = flushResumePosition;

  useEffect(() => {
    const onBeforeUnload = () => flushResumePosition();
    window.addEventListener("beforeunload", onBeforeUnload);
    return () => window.removeEventListener("beforeunload", onBeforeUnload);
  }, [flushResumePosition]);

  // 监听点击外部自动关闭所有弹出菜单（包含片头尾面板）
  useEffect(() => {
    if (!isAnyMenuOpen) return;

    const handlePointerDownOutsideMenu = (e: MouseEvent | TouchEvent) => {
      const target = e.target as HTMLElement | null;
      if (!target) return;
      if (
        target.closest(".maobu-player-popup-menu") ||
        target.closest("[data-player-menu-trigger]")
      ) {
        return;
      }
      setShowSubtitleMenu(false);
      setShowSpeedMenu(false);
      setShowVolumeMenu(false);
      setShowAspectMenu(false);
      setShowSkipMenu(false);
    };

    document.addEventListener("mousedown", handlePointerDownOutsideMenu, true);
    return () => {
      document.removeEventListener("mousedown", handlePointerDownOutsideMenu, true);
    };
  }, [isAnyMenuOpen]);

  const {
    holdSpeedRate,
    stopHoldSpeed,
    consumeSuppressedClick,
    handleStagePointerDown,
    handleStagePointerMove,
    handleArrowRightKeyDown,
  } = useDesktopPlayerGestures({
    stageRef,
    videoRef,
    playbackRate,
    isPlaying,
    isOverlayBlocking: isAnyMenuOpen || showPlaylist,
    onAdjustVolume: adjustVolume,
    onSeekRelative: seekRelative,
    onActivity: notifyActivity,
  });

  // 单击画面播放/暂停 (防抖区分单击与双击，若菜单或列表正打开则仅收起，不暂停视频)
  const handleStageClick = useCallback(() => {
    if (consumeSuppressedClick()) return;
    if (isAnyMenuOpen) {
      setShowSubtitleMenu(false);
      setShowSpeedMenu(false);
      setShowVolumeMenu(false);
      setShowAspectMenu(false);
      setShowSkipMenu(false);
      return;
    }
    const isJustClosed = Date.now() - justClosedDrawerRef.current < 400;
    if (showPlaylist || isJustClosed) {
      setShowPlaylist(false);
      setShowSortMenu(false);
      return;
    }
    if (clickTimeoutRef.current) {
      clearTimeout(clickTimeoutRef.current);
      clickTimeoutRef.current = null;
    }
    clickTimeoutRef.current = setTimeout(() => {
      togglePlay();
      clickTimeoutRef.current = null;
    }, 220);
  }, [consumeSuppressedClick, isAnyMenuOpen, showPlaylist, togglePlay]);

  // 双击分区手势：左侧 25% 快退 10s，右侧 25% 快进 10s，中间 50% 切换全屏
  const handleStageDoubleClick = useCallback((e: React.MouseEvent<HTMLDivElement>) => {
    if (clickTimeoutRef.current) {
      clearTimeout(clickTimeoutRef.current);
      clickTimeoutRef.current = null;
    }
    if (isAnyMenuOpen || showPlaylist) return;
    const rect = e.currentTarget.getBoundingClientRect();
    const zone = classifyDoubleClickZone(e.clientX, rect.left, rect.width);
    if (zone === "rewind") {
      seekRelative(-DOUBLE_CLICK_SEEK_SECONDS);
    } else if (zone === "forward") {
      seekRelative(DOUBLE_CLICK_SEEK_SECONDS);
    } else {
      toggleFullscreen();
    }
  }, [isAnyMenuOpen, seekRelative, showPlaylist, toggleFullscreen]);

  const handleStageMouseDown = useCallback((e: React.MouseEvent<HTMLDivElement>) => {
    if (e.button === 1) {
      e.preventDefault();
      e.stopPropagation();
      setIsMuted((prev) => {
        const next = !prev;
        triggerOverlay(next ? "mute" : "volume", next ? "已静音" : "已恢复音量");
        return next;
      });
      notifyActivity();
    }
  }, [notifyActivity, triggerOverlay]);

  const handleRootMouseSideButton = useCallback((e: React.MouseEvent<HTMLDivElement>) => {
    if (e.button !== 3 && e.button !== 4) return;
    e.preventDefault();
    e.stopPropagation();
    if (e.type === "mouseup") {
      if (e.button === 3) playPrevVideo();
      else playNextVideo();
    }
  }, [playNextVideo, playPrevVideo]);

  // 切换窗口置顶
  const toggleAlwaysOnTop = useCallback(async () => {
    const next = !isAlwaysOnTop;
    try {
      await api.playerWindowSetAlwaysOnTop(next);
      setIsAlwaysOnTop(next);
      triggerToast(next ? "窗口已置顶" : "已取消置顶");
    } catch (err) {
      triggerToast(`置顶设置失败: ${err}`);
    }
  }, [isAlwaysOnTop, triggerToast]);

  // 最小化窗口
  const handleMinimize = useCallback(() => {
    api.playerWindowMinimize().catch(console.error);
  }, []);

  // 最大化/还原窗口（与真全屏状态分离）
  const handleToggleMaximize = useCallback(() => {
    api.playerWindowToggleMaximize().then(setIsMaximized).catch(console.error);
  }, []);

  const handleTitlebarDoubleClick = useCallback((e: React.MouseEvent<HTMLDivElement>) => {
    if (!isDesktop()) return;
    const target = e.target as HTMLElement | null;
    if (target?.closest("button, a, [data-tauri-drag-region='false']")) return;
    handleToggleMaximize();
  }, [handleToggleMaximize]);

  // 关闭窗口
  const handleClose = useCallback(() => {
    flushResumePosition();
    api.playerWindowClose().catch(console.error);
  }, [flushResumePosition]);

  // 画中画 (桌面端切换原生无边框迷你置顶浮窗，Web端回退标准PiP)
  const togglePiP = useCallback(async () => {
    if (isDesktop()) {
      try {
        const next = !isMiniMode;
        setShowSpeedMenu(false);
        setShowSubtitleMenu(false);
        setShowVolumeMenu(false);
        setShowSkipMenu(false);
        setShowAspectMenu(false);
        setShowPlaylist(false);
        setShowSortMenu(false);
        if (next) {
          prevAlwaysOnTopRef.current = isAlwaysOnTop;
        }
        await api.playerWindowToggleMiniMode(next);
        setIsMiniMode(next);
        if (next) {
          setIsAlwaysOnTop(true);
        } else {
          const restorePin = prevAlwaysOnTopRef.current;
          await api.playerWindowSetAlwaysOnTop(restorePin).catch(() => {});
          setIsAlwaysOnTop(restorePin);
        }
        triggerToast(next ? "已切换为桌面画中画迷你置顶窗口 (按 P 或右上角还原)" : "已还原正常播放窗口");
      } catch (err) {
        console.error("Mini mode error:", err);
      }
    } else {
      const video = videoRef.current;
      if (!video) return;
      try {
        if (document.pictureInPictureElement) {
          await document.exitPictureInPicture();
        } else if (document.pictureInPictureEnabled) {
          await video.requestPictureInPicture();
        }
      } catch {
        triggerToast("画中画不可用");
      }
    }
  }, [isAlwaysOnTop, isMiniMode, triggerToast]);

  // 视频截屏 (默认保存至下载目录并按真实结果提示剪贴板状态)
  const captureScreenshot = useCallback(async () => {
    const video = videoRef.current;
    if (!video) return;
    try {
      const canvas = document.createElement("canvas");
      canvas.width = video.videoWidth || 1920;
      canvas.height = video.videoHeight || 1080;
      const ctx = canvas.getContext("2d");
      if (!ctx) return;
      ctx.drawImage(video, 0, 0, canvas.width, canvas.height);

      const dataUrl = canvas.toDataURL("image/png");
      let savedName: string | null = null;
      let saveError: string | null = null;

      if (isDesktop()) {
        try {
          const savedPath = await api.playerSaveScreenshot(dataUrl, videoTitle, currentTime, isDownloadPreview ? undefined : filePath);
          savedName = savedPath.split(/[\\/]/).pop() || "截图.png";
        } catch (err) {
          saveError = String(err);
        }
      } else {
        const a = document.createElement("a");
        a.download = `screenshot_${Date.now()}.png`;
        a.href = dataUrl;
        a.click();
        savedName = a.download;
      }

      const copiedToClipboard = await new Promise<boolean>((resolve) => {
        canvas.toBlob(async (blob) => {
          if (!blob || !navigator.clipboard?.write || typeof ClipboardItem === "undefined") {
            resolve(false);
            return;
          }
          try {
            await navigator.clipboard.write([new ClipboardItem({ "image/png": blob })]);
            resolve(true);
          } catch {
            resolve(false);
          }
        }, "image/png");
      });

      if (saveError) {
        triggerToast(
          copiedToClipboard
            ? `文件写入失败，但已复制到剪贴板: ${saveError}`
            : `截图文件写入失败: ${saveError}`
        );
      } else if (isDesktop()) {
        triggerToast(
          copiedToClipboard
            ? `截图已保存并复制: ${savedName}`
            : `截图已保存（剪贴板复制失败）: ${savedName}`
        );
      } else {
        triggerToast(copiedToClipboard ? "已保存并复制截图" : "已保存截图");
      }
    } catch (err) {
      console.error("Screenshot error:", err);
      triggerToast(`截图失败: ${err instanceof Error ? err.message : String(err)}`);
    }
  }, [currentTime, filePath, isDownloadPreview, triggerToast, videoTitle]);

  // 外部播放器打开
  const openWithExternalPlayer = useCallback(() => {
    if (filePath && !isDownloadPreview) {
      api.openPathDirect(filePath).catch((err) => triggerToast(`调用外部播放器失败: ${err}`));
    }
  }, [filePath, isDownloadPreview, triggerToast]);

  // 手动添加视频到播放列表（无原生路径时回退为可播放的 Object URL）
  const resolveBrowserFilePath = useCallback((f: File) => {
    const nativePath = (f as unknown as { path?: string }).path;
    if (nativePath) return nativePath;
    const url = URL.createObjectURL(f);
    blobUrlsRef.current.push(url);
    return url;
  }, []);

  const handleAddFiles = useCallback((e: React.ChangeEvent<HTMLInputElement>) => {
    const files = e.target.files;
    if (!files || files.length === 0) return;
    const newItems: PlaylistItem[] = [];
    for (let i = 0; i < files.length; i++) {
      const f = files[i];
      newItems.push({
        path: resolveBrowserFilePath(f),
        name: f.name,
        size_bytes: f.size,
      });
    }
    e.target.value = "";
    setPlaylist((prev) => {
      const map = new Map<string, PlaylistItem>();
      prev.forEach((it) => map.set(it.path, it));
      newItems.forEach((it) => map.set(it.path, it));
      return Array.from(map.values());
    });
    triggerToast(`已添加 ${newItems.length} 个视频到播放列表`);
  }, [resolveBrowserFilePath, triggerToast]);

  // 移除列表单项
  const handleRemovePlaylistItem = useCallback((e: React.MouseEvent, itemPath: string) => {
    e.stopPropagation();
    setPlaylist((prev) => prev.filter((it) => it.path !== itemPath));
    triggerToast("已从列表移除");
  }, [triggerToast]);

  // 键盘快捷键响应
  useEffect(() => {
    const isInteractiveControl = (target: EventTarget | null) =>
      target instanceof HTMLElement &&
      Boolean(target.closest("button, a, select, [role='button'], [role='menuitem'], [contenteditable='true']"));

    const handleKeyDown = (e: KeyboardEvent) => {
      if (
        e.target instanceof HTMLInputElement ||
        e.target instanceof HTMLTextAreaElement ||
        (e.target instanceof HTMLElement && e.target.isContentEditable)
      ) {
        if (e.key === "Escape" && showPlaylist) {
          e.preventDefault();
          setShowPlaylist(false);
          setShowSortMenu(false);
        }
        return;
      }

      switch (e.key) {
        case " ":
          if (isInteractiveControl(e.target)) return;
          e.preventDefault();
          togglePlay();
          break;
        case "k":
        case "K":
          e.preventDefault();
          togglePlay();
          break;
        case "ArrowLeft":
          e.preventDefault();
          if (e.shiftKey) {
            playPrevVideo();
          } else {
            seekRelative(e.ctrlKey ? -1 : -5);
          }
          break;
        case "ArrowRight":
          e.preventDefault();
          if (e.shiftKey) {
            playNextVideo();
          } else if (e.ctrlKey) {
            seekRelative(1);
          } else {
            handleArrowRightKeyDown(e);
          }
          break;
        case "PageUp":
          e.preventDefault();
          playPrevVideo();
          break;
        case "PageDown":
          e.preventDefault();
          playNextVideo();
          break;
        case "ArrowUp":
          e.preventDefault();
          adjustVolume(0.05);
          break;
        case "ArrowDown":
          e.preventDefault();
          adjustVolume(-0.05);
          break;
        case "m":
        case "M":
          e.preventDefault();
          setIsMuted((prev) => !prev);
          triggerOverlay(!isMuted ? "mute" : "volume", !isMuted ? "已静音" : "已恢复音量");
          break;
        case "f":
        case "F":
          e.preventDefault();
          toggleFullscreen();
          break;
        case "Enter":
          if (isInteractiveControl(e.target)) return;
          e.preventDefault();
          toggleFullscreen();
          break;
        case "p":
        case "P":
          e.preventDefault();
          togglePiP();
          break;
        case "s":
        case "S":
          e.preventDefault();
          captureScreenshot();
          break;
        case "l":
        case "L":
          e.preventDefault();
          setShowPlaylist((prev) => {
            if (!prev) {
              setShowSpeedMenu(false);
              setShowSubtitleMenu(false);
              setShowVolumeMenu(false);
              setShowSkipMenu(false);
              setShowAspectMenu(false);
            }
            return !prev;
          });
          break;
        case "z":
        case "Z":
          if (skipToast.type === "intro") {
            e.preventDefault();
            handleUndoIntro();
          }
          break;
        case "<":
          e.preventDefault();
          changePlaybackRate(Math.max(0.5, parseFloat((playbackRate - 0.25).toFixed(2))));
          break;
        case ">":
          e.preventDefault();
          changePlaybackRate(Math.min(3.0, parseFloat((playbackRate + 0.25).toFixed(2))));
          break;
        case "Escape":
          if (showPlaylist) {
            e.preventDefault();
            setShowPlaylist(false);
            setShowSortMenu(false);
          } else if (isAnyMenuOpen) {
            e.preventDefault();
            setShowSpeedMenu(false);
            setShowSubtitleMenu(false);
            setShowVolumeMenu(false);
            setShowSkipMenu(false);
            setShowAspectMenu(false);
          } else if (skipToast.type === "outro") {
            e.preventDefault();
            handleCancelOutroSkip();
          } else if (isFullscreen) {
            e.preventDefault();
            toggleFullscreen();
          } else if (
            document.activeElement instanceof HTMLElement &&
            document.activeElement.closest(".maobu-player-controls-panel")
          ) {
            document.activeElement.blur();
          }
          break;
        default:
          if (e.key >= "0" && e.key <= "9") {
            const pct = parseInt(e.key, 10) / 10;
            if (videoRef.current && duration > 0) {
              videoRef.current.currentTime = duration * pct;
              triggerOverlay("seek", `${pct * 100}%`);
            }
          }
          break;
      }
    };

    window.addEventListener("keydown", handleKeyDown);
    return () => window.removeEventListener("keydown", handleKeyDown);
  }, [
    adjustVolume,
    captureScreenshot,
    changePlaybackRate,
    duration,
    handleArrowRightKeyDown,
    handleCancelOutroSkip,
    handleUndoIntro,
    isAnyMenuOpen,
    isFullscreen,
    isMuted,
    playNextVideo,
    playPrevVideo,
    playbackRate,
    seekRelative,
    showPlaylist,
    skipToast.type,
    toggleFullscreen,
    togglePiP,
    togglePlay,
    triggerOverlay,
  ]);

  // 拖拽视频文件或字幕载入
  const handleDrop = useCallback(
    (e: React.DragEvent) => {
      e.preventDefault();
      const files = Array.from(e.dataTransfer.files);
      if (files.length === 0) return;

      const videoExts = [".mp4", ".mkv", ".webm", ".avi", ".mov", ".flv", ".wmv", ".ts", ".m4v", ".rmvb"];
      const droppedVideos: PlaylistItem[] = [];
      let droppedSubtitle: File | undefined;

      for (const file of files) {
        const name = file.name.toLowerCase();
        if (name.endsWith(".srt") || name.endsWith(".vtt") || name.endsWith(".ass") || name.endsWith(".ssa") || name.endsWith(".txt")) {
          droppedSubtitle = file;
        } else if (videoExts.some((ext) => name.endsWith(ext))) {
          droppedVideos.push({
            path: resolveBrowserFilePath(file),
            name: file.name,
            size_bytes: file.size,
          });
        }
      }

      if (droppedVideos.length > 0) {
        setPlaylist((prev) => {
          const map = new Map<string, PlaylistItem>();
          prev.forEach((it) => map.set(it.path, it));
          droppedVideos.forEach((it) => map.set(it.path, it));
          return Array.from(map.values());
        });
        loadAndPlayVideo(droppedVideos[0].path, droppedVideos[0].name, true);
        triggerToast(`已添加并播放：${droppedVideos[0].name}`);
      }
      if (droppedSubtitle) importSubtitle(droppedSubtitle);
    },
    [loadAndPlayVideo, resolveBrowserFilePath, triggerToast, importSubtitle]
  );

  // 计算当前字幕文本
  const currentSubtitleText = getActiveCueText(subtitles, currentTime, subtitleOffset);

  // 构造流播放 URL（兼容 blob: / http: 本地拖放回退）
  const videoSrc = filePath
    ? (isDesktop() && !filePath.startsWith("blob:") && !filePath.startsWith("http")
        ? convertFileSrc(filePath, isDownloadPreview ? "stream" : "asset")
        : filePath)
    : "";

  const renderModeIcon = () => {
    switch (playMode) {
      case "loop":
        return <Repeat size={12} />;
      case "single":
        return <Repeat1 size={12} />;
      case "shuffle":
        return <Shuffle size={12} />;
      case "sequence":
      default:
        return <Play size={12} />;
    }
  };

  const modeLabel: Record<PlayMode, string> = {
    loop: "列表循环",
    sequence: "顺序播放",
    single: "单曲循环",
    shuffle: "随机播放",
  };

  const validatedFolderResumeHint = useMemo(() => {
    if (!folderResumeHint) return null;
    const targetKey = normalizeMediaPathKey(folderResumeHint.path);
    if (!targetKey || targetKey === normalizeMediaPathKey(filePath)) return null;
    const matched = playlist.find((it) => normalizeMediaPathKey(it.path) === targetKey);
    if (!matched) return null;
    return { ...folderResumeHint, path: matched.path, name: matched.name };
  }, [folderResumeHint, filePath, playlist]);

  const activeFolderResumeToast = useMemo(() => {
    if (!folderResumeToast || !validatedFolderResumeHint) return null;
    return normalizeMediaPathKey(folderResumeToast.path) ===
      normalizeMediaPathKey(validatedFolderResumeHint.path)
      ? validatedFolderResumeHint
      : null;
  }, [folderResumeToast, validatedFolderResumeHint]);

  const handleResumeFolderLast = useCallback(() => {
    if (!validatedFolderResumeHint) return;
    const target = validatedFolderResumeHint;
    folderResumePendingKeyRef.current = "";
    if (folderResumeToastTimerRef.current) {
      clearTimeout(folderResumeToastTimerRef.current);
      folderResumeToastTimerRef.current = null;
    }
    setFolderResumeToast(null);
    setFolderResumeHint(null);
    setFolderResumeDismissed(false);
    playPlaylistItem(target.path, target.name);
  }, [playPlaylistItem, validatedFolderResumeHint]);

  const holdSpeedPresence = useTransientPresence(holdSpeedRate, 160);
  const overlayPresence = useTransientPresence(overlayFeedback, 180);
  const activeHoldSpeed = holdSpeedPresence.shown;
  const activeOverlay = overlayPresence.shown;

  return (
    <div
      ref={containerRef}
      className={`maobu-player-root ${isMiniMode ? "mini-mode" : ""} ${dockMode === "full" ? "dock-full" : ""} ${hideCursor ? "hide-cursor" : ""}`}
      onMouseMove={handleRootMouseMove}
      onMouseLeave={handleRootMouseLeave}
      onMouseDown={handleRootMouseSideButton}
      onMouseUp={handleRootMouseSideButton}
      onAuxClick={handleRootMouseSideButton}
      onDragOver={(e) => e.preventDefault()}
      onDrop={handleDrop}
    >
      {/* 隐藏的本地视频导入 input */}
      <input
        ref={fileInputRef}
        type="file"
        multiple
        accept="video/*"
        style={{ display: "none" }}
        onChange={handleAddFiles}
      />

      {/* 隐藏的本地字幕导入 input */}
      <input
        ref={subtitleInputRef}
        type="file"
        accept=".srt,.vtt,.ass,.ssa,.txt"
        style={{ display: "none" }}
        onChange={handleSelectSubtitleFile}
      />

      {/* 顶部自定义精简微晶标题栏 */}
      <div
        data-tauri-drag-region
        className={`maobu-player-titlebar ${!showTitlebar ? "hidden" : ""}`}
        onMouseEnter={handleTitlebarMouseEnter}
        onMouseLeave={handleTitlebarMouseLeave}
        onDoubleClick={handleTitlebarDoubleClick}
      >
        <div className="maobu-player-title-info" data-tauri-drag-region>
          <Film className="maobu-player-title-icon" />
          <span className="maobu-player-title-text" data-tauri-drag-region>
            {videoTitle || "猫步播放器 · Maobu Player"}
          </span>
        </div>

        <div className="maobu-player-window-controls" data-tauri-drag-region="false">
          <button
            type="button"
            data-tauri-drag-region="false"
            onClick={toggleAlwaysOnTop}
            title={isAlwaysOnTop ? "取消置顶" : "置顶窗口"}
            className={`maobu-player-icon-btn ${isAlwaysOnTop ? "active" : ""}`}
          >
            {isAlwaysOnTop ? <Pin size={14} /> : <PinOff size={14} />}
          </button>
          {isDesktop() && (
            <>
              <button
                type="button"
                data-tauri-drag-region="false"
                onClick={handleMinimize}
                title="最小化"
                className="maobu-player-icon-btn"
              >
                <Minus size={14} />
              </button>
              <button
                type="button"
                data-tauri-drag-region="false"
                onClick={handleToggleMaximize}
                title={isMaximized ? "还原" : "最大化"}
                className="maobu-player-icon-btn"
              >
                {isMaximized ? <Minimize2 size={14} /> : <Maximize2 size={14} />}
              </button>
              <button
                type="button"
                data-tauri-drag-region="false"
                onClick={handleClose}
                title="关闭"
                className="maobu-player-icon-btn close-btn"
              >
                <X size={14} />
              </button>
            </>
          )}
        </div>
      </div>

      {/* 核心视频播放区域 */}
      <div
        ref={stageRef}
        className="maobu-player-stage"
        onClick={handleStageClick}
        onDoubleClick={handleStageDoubleClick}
        onPointerDown={handleStagePointerDown}
        onPointerMove={handleStagePointerMove}
        onMouseDown={handleStageMouseDown}
        onAuxClick={(e) => {
          if (e.button === 1) e.preventDefault();
        }}
      >
        {videoSrc ? (
          <video
            ref={videoRef}
            src={videoSrc}
            crossOrigin="anonymous"
            className={`maobu-player-video aspect-${aspectRatio === "16:9" ? "16-9" : aspectRatio === "4:3" ? "4-3" : aspectRatio}`}
            onLoadedMetadata={handleLoadedMetadata}
            onTimeUpdate={handleTimeUpdate}
            onEnded={() => {
              stopHoldSpeed();
              const dur = videoRef.current?.duration || duration;
              if (filePath && !isDownloadPreview && !filePath.startsWith("blob:")) {
                persistPlaybackProgress(filePath, videoTitle, dur, dur, {
                  completed: true,
                  forceFolderUpdate: true,
                });
              }
              playNextVideo(true);
            }}
            onPlay={() => setIsPlaying(true)}
            onPause={() => {
              stopHoldSpeed();
              setIsPlaying(false);
              flushResumePosition();
            }}
            onError={(e) => {
              const err = (e.currentTarget as HTMLVideoElement).error;
              triggerToast(isDownloadPreview
                ? "当前播放位置暂时不可用，请等待更多数据下载后重新打开预览。"
                : err ? `视频加载异常 (代码 ${err.code}): 格式或编解码器限制` : "视频加载失败");
            }}
            preload="auto"
            playsInline
          />
        ) : (
          <div className="maobu-player-empty-state">
            <Film className="maobu-player-empty-icon" />
            <p style={{ fontSize: "14px", margin: 0 }}>暂无可播放的视频源</p>
          </div>
        )}

        {/* 动态字幕渲染层 (应用字号、色彩、底衬与垂直位置，底栏展开时自动抬升避让) */}
        {currentSubtitleText && (
          <div
            className={`maobu-player-subtitles ${subStyle.bgOpacity > 0 ? "has-backdrop" : ""}`}
            style={{
              fontSize: `${subStyle.fontSize}px`,
              color: subStyle.color,
              ["--player-sub-bottom" as string]: `${subStyle.bottomOffset}%`,
              backgroundColor: subStyle.bgOpacity > 0 ? `rgba(0, 0, 0, ${subStyle.bgOpacity})` : "transparent",
            }}
          >
            {currentSubtitleText}
          </div>
        )}

        {/* 长按倍速顶部无框悬浮提示 */}
        {activeHoldSpeed !== null && (
          <div
            className={`maobu-player-hold-speed-pill${holdSpeedPresence.leaving ? " is-leaving" : ""}`}
            role="status"
          >
            <FastForward className="maobu-player-hold-speed-icon" />
            <span>{activeHoldSpeed}x 倍速播放中 · 松手恢复</span>
          </div>
        )}

        {/* 快捷键/手势操作中央无框悬浮 HUD 反馈 */}
        {activeOverlay && (
          <div
            className={`maobu-player-hud${activeOverlay.boost ? " is-boost" : ""}${activeOverlay.icon === "mute" || (activeOverlay.icon === "volume" && activeOverlay.progress === 0) ? " is-muted" : ""}${overlayPresence.leaving ? " is-leaving" : ""}`}
            role="status"
          >
            <div className="maobu-player-hud-row">
              <span key={activeOverlay.pulseKey} className="maobu-player-hud-icon-wrap">
                {activeOverlay.icon === "play" && <Play className="maobu-player-hud-icon is-solid" />}
                {activeOverlay.icon === "pause" && <Pause className="maobu-player-hud-icon is-solid" />}
                {activeOverlay.icon === "prev" && <SkipBack className="maobu-player-hud-icon" />}
                {activeOverlay.icon === "next" && <SkipForward className="maobu-player-hud-icon" />}
                {(activeOverlay.icon === "forward" || activeOverlay.icon === "seek") && <FastForward className="maobu-player-hud-icon" />}
                {activeOverlay.icon === "rewind" && <Rewind className="maobu-player-hud-icon" />}
                {activeOverlay.icon === "volume" && (
                  activeOverlay.progress === 0
                    ? <VolumeX className="maobu-player-hud-icon" />
                    : (activeOverlay.progress ?? 100) <= 50
                      ? <Volume1 className="maobu-player-hud-icon" />
                      : <Volume2 className="maobu-player-hud-icon" />
                )}
                {activeOverlay.icon === "mute" && <VolumeX className="maobu-player-hud-icon" />}
                {activeOverlay.icon === "speed" && <Sliders className="maobu-player-hud-icon" />}
                {activeOverlay.icon === "loop" && <Repeat className="maobu-player-hud-icon" />}
                {activeOverlay.icon === "single" && <Repeat1 className="maobu-player-hud-icon" />}
                {activeOverlay.icon === "shuffle" && <Shuffle className="maobu-player-hud-icon" />}
              </span>
              <span>{activeOverlay.text}</span>
            </div>
            {typeof activeOverlay.progress === "number" && (
              <div className="maobu-player-hud-meter">
                <div
                  className={`maobu-player-hud-meter-fill ${activeOverlay.boost ? "is-boost" : ""}`}
                  style={{ width: `${Math.max(0, Math.min(100, activeOverlay.progress))}%` }}
                />
              </div>
            )}
          </div>
        )}

        {/* 跳过片头/片尾浮动提示胶囊 */}
        <SkipNoticeToast
          type={skipToast.type}
          seconds={skipToast.seconds}
          countdown={skipToast.countdown}
          countdownTotal={skipToast.countdownTotal}
          onUndoIntro={handleUndoIntro}
          onSkipOutroNow={handleSkipOutroNow}
          onCancelOutroSkip={handleCancelOutroSkip}
        />
      </div>

      {/* 方案 B：晃动鼠标时最底边极细进度线 */}
      <PlayerPeekProgressBar
        visible={dockMode === "peek"}
        currentTime={currentTime}
        bufferedEnd={bufferedEnd}
        duration={duration}
        introEnabled={resolvedSkip.enabled}
        introStartSeconds={resolvedSkip.introStartSeconds}
        introSeconds={resolvedSkip.introSeconds}
        outroSeconds={resolvedSkip.outroSeconds}
      />

      {/* 底部浮动控制栏面板 */}
      <div
        className={`maobu-player-controls-panel ${dockMode !== "full" ? "hidden" : ""}`}
        onClick={(e) => e.stopPropagation()}
        onMouseEnter={handleDockMouseEnter}
        onMouseLeave={handleDockMouseLeave}
        onFocusCapture={handleDockFocusCapture}
        onBlurCapture={handleDockBlurCapture}
      >
        {/* 进度条与 Hover 预览 / 拖拽 Scrubbing */}
        <div
          className={`maobu-player-progress-wrap ${isScrubbing ? "is-scrubbing" : ""}`}
          onPointerDown={(e) => {
            if (e.button !== 0) return;
            e.currentTarget.setPointerCapture(e.pointerId);
            const rect = e.currentTarget.getBoundingClientRect();
            const seek = computeSeekHover(e.clientX, rect.left, rect.width, duration);
            setIsScrubbing(true);
            setHoverProgress({ x: seek.clampedX, time: seek.time });
            if (duration > 0) {
              setCurrentTime(seek.time);
              if (videoRef.current) videoRef.current.currentTime = seek.time;
            }
          }}
          onPointerMove={(e) => {
            const rect = e.currentTarget.getBoundingClientRect();
            const seek = computeSeekHover(e.clientX, rect.left, rect.width, duration);
            setHoverProgress({ x: seek.clampedX, time: seek.time });
            if (isScrubbing && duration > 0) {
              setCurrentTime(seek.time);
              pendingScrubTimeRef.current = seek.time;
              if (scrubRafRef.current === null) {
                scrubRafRef.current = requestAnimationFrame(() => {
                  scrubRafRef.current = null;
                  if (videoRef.current && pendingScrubTimeRef.current !== null) {
                    videoRef.current.currentTime = pendingScrubTimeRef.current;
                  }
                });
              }
            }
          }}
          onPointerUp={(e) => {
            if (e.currentTarget.hasPointerCapture(e.pointerId)) {
              e.currentTarget.releasePointerCapture(e.pointerId);
            }
            if (scrubRafRef.current !== null) {
              cancelAnimationFrame(scrubRafRef.current);
              scrubRafRef.current = null;
            }
            if (videoRef.current && pendingScrubTimeRef.current !== null) {
              videoRef.current.currentTime = pendingScrubTimeRef.current;
              pendingScrubTimeRef.current = null;
            }
            setIsScrubbing(false);
          }}
          onPointerCancel={() => {
            if (scrubRafRef.current !== null) {
              cancelAnimationFrame(scrubRafRef.current);
              scrubRafRef.current = null;
            }
            pendingScrubTimeRef.current = null;
            setIsScrubbing(false);
            setHoverProgress(null);
          }}
          onPointerLeave={() => {
            if (!isScrubbing) setHoverProgress(null);
          }}
        >
          <div className="maobu-player-progress-rail">
            {resolvedSkip.enabled && duration > 0 && resolvedSkip.introSeconds > 0 && (
              <div
                className="maobu-player-progress-intro-marker"
                style={{
                  left: `${Math.min(95, (resolvedSkip.introStartSeconds / duration) * 100)}%`,
                  width: `${Math.min(50, (resolvedSkip.introSeconds / duration) * 100)}%`,
                }}
                title={`片头跳过区间: ${formatPlayerTime(resolvedSkip.introStartSeconds)} - ${formatPlayerTime(resolvedSkip.introEndSeconds)}`}
              />
            )}
            {resolvedSkip.enabled && duration > 0 && resolvedSkip.outroSeconds > 0 && (
              <div
                className="maobu-player-progress-outro-marker"
                style={{
                  width: `${Math.min(50, (resolvedSkip.outroSeconds / duration) * 100)}%`,
                }}
                title={
                  resolvedSkip.outroStartSeconds !== null
                    ? `片尾跳过区间: ${formatPlayerTime(resolvedSkip.outroStartSeconds)} - ${formatPlayerTime(duration)}`
                    : `片尾跳过区间: 倒数 ${formatPlayerTime(resolvedSkip.outroSeconds)}`
                }
              />
            )}
            <div
              className="maobu-player-progress-buffered"
              style={{ width: `${(bufferedEnd / (duration || 1)) * 100}%` }}
            />
            <div
              className="maobu-player-progress-played"
              style={{ width: `${(currentTime / (duration || 1)) * 100}%` }}
            />
          </div>

          <div
            className="maobu-player-progress-thumb"
            style={{ left: `calc(${(currentTime / (duration || 1)) * 100}% - 6px)` }}
          />

          {hoverProgress && (
            <div
              className="maobu-player-progress-tooltip"
              style={{ left: `${hoverProgress.x}px` }}
            >
              {formatPlayerTime(hoverProgress.time, duration >= 3600)}
            </div>
          )}
        </div>

        {/* 底部按钮栏三栏居中布局 */}
        <div className="maobu-player-buttons-row">
          {/* 左侧控制：时间码、音量 */}
          <div className="maobu-player-left-group">
            <div className="maobu-player-time-display">
              <span className="maobu-player-time-current">
                {formatPlayerTime(currentTime, duration >= 3600)}
              </span>
              <span className="maobu-player-time-divider">/</span>
              <span className="maobu-player-time-total">
                {formatPlayerTime(duration, duration >= 3600)}
              </span>
            </div>

            {/* 音量控制组 */}
            <div
              className="maobu-player-volume-group"
              style={{ position: "relative" }}
              {...getPopoverWrapperProps("volume")}
            >
              <button
                type="button"
                data-player-menu-trigger="volume"
                onClick={() => {
                  setShowVolumeMenu((prev) => !prev);
                  setShowSpeedMenu(false);
                  setShowSubtitleMenu(false);
                  setShowPlaylist(false);
                  setShowAspectMenu(false);
                  setShowSkipMenu(false);
                }}
                onContextMenu={(e) => {
                  e.preventDefault();
                  e.stopPropagation();
                  setIsMuted((prev) => !prev);
                  triggerOverlay(!isMuted ? "mute" : "volume", !isMuted ? "已静音" : "已恢复音量");
                }}
                onWheel={(e) => {
                  e.stopPropagation();
                  adjustVolume(e.deltaY < 0 ? 0.05 : -0.05);
                }}
                title={
                  isMuted
                    ? "音量调节 (当前已静音，点击展开滑块，右键静音)"
                    : `音量调节: ${Math.round(volume * 100)}% (点击展开滑块，右键静音，滚轮微调)`
                }
                className={`maobu-player-icon-btn ${showVolumeMenu ? "active" : ""}`}
              >
                {isMuted || volume === 0 ? (
                  <VolumeX size={16} style={{ color: "#ef4444" }} />
                ) : (
                  <Volume2 size={16} />
                )}
              </button>

              {showVolumeMenu && (
                <div
                  className="maobu-player-popup-menu maobu-player-volume-popover"
                  onClick={(e) => e.stopPropagation()}
                  onMouseDown={(e) => e.stopPropagation()}
                  onWheel={(e) => {
                    e.stopPropagation();
                    adjustVolume(e.deltaY < 0 ? 0.05 : -0.05);
                  }}
                >
                  {/* 顶部静音与百分比状态 */}
                  <div className="maobu-player-volume-popover-header">
                    <button
                      type="button"
                      className="maobu-player-volume-popover-mute-btn"
                      onClick={() => {
                        setIsMuted((prev) => !prev);
                        triggerOverlay(!isMuted ? "mute" : "volume", !isMuted ? "已静音" : "已恢复音量");
                      }}
                      title={isMuted ? "恢复音量 (M)" : "静音 (M)"}
                    >
                      {isMuted || volume === 0 ? (
                        <VolumeX size={15} style={{ color: "#ef4444" }} />
                      ) : (
                        <Volume2 size={15} />
                      )}
                      <span>{isMuted ? "已静音" : "音量"}</span>
                    </button>
                    <span
                      className={`maobu-player-volume-popover-badge ${volume > 1.0 && !isMuted ? "boosted" : ""}`}
                    >
                      {Math.round((isMuted ? 0 : volume) * 100)}%
                      {volume > 1.0 && !isMuted && <span className="boost-tag">增益</span>}
                    </span>
                  </div>

                  {/* 高精度音量滑动条（100% 刻度与轻吸附） */}
                  <div className="maobu-player-volume-slider-row">
                    <span className="maobu-player-volume-tick" title="100% 原声基准" />
                    <input
                      type="range"
                      min="0"
                      max="2"
                      step="0.02"
                      value={isMuted ? 0 : volume}
                      onChange={(e) => {
                        initAudioGain();
                        const raw = parseFloat(e.target.value);
                        const val = Math.abs(raw - 1.0) <= 0.04 ? 1.0 : raw;
                        setVolume(val);
                        if (isMuted && val > 0) {
                          setIsMuted(false);
                        }
                        notifyActivity();
                      }}
                      className="maobu-player-volume-slider-bar"
                      style={{
                        background: `linear-gradient(to right, ${volume > 1.0 && !isMuted ? "#f59e0b" : "#3b82f6"} 0%, ${volume > 1.0 && !isMuted ? "#f59e0b" : "#3b82f6"} ${((isMuted ? 0 : volume) / 2) * 100}%, rgba(255, 255, 255, 0.18) ${((isMuted ? 0 : volume) / 2) * 100}%, rgba(255, 255, 255, 0.18) 100%)`,
                      }}
                      title={`音量: ${Math.round((isMuted ? 0 : volume) * 100)}%`}
                    />
                  </div>

                  {/* 常用快捷档位 */}
                  <div className="maobu-player-volume-presets">
                    <button
                      type="button"
                      className={`maobu-player-volume-preset-btn ${isMuted || volume === 0 ? "active" : ""}`}
                      onClick={() => {
                        setIsMuted(true);
                        triggerOverlay("mute", "已静音");
                      }}
                    >
                      静音
                    </button>
                    <button
                      type="button"
                      className={`maobu-player-volume-preset-btn ${!isMuted && Math.abs(volume - 0.5) < 0.03 ? "active" : ""}`}
                      onClick={() => {
                        initAudioGain();
                        setIsMuted(false);
                        setVolume(0.5);
                        triggerOverlay("volume", "音量 50%", { progress: 50 });
                      }}
                    >
                      50%
                    </button>
                    <button
                      type="button"
                      className={`maobu-player-volume-preset-btn ${!isMuted && Math.abs(volume - 1.0) < 0.03 ? "active" : ""}`}
                      onClick={() => {
                        initAudioGain();
                        setIsMuted(false);
                        setVolume(1.0);
                        triggerOverlay("volume", "音量 100%", { progress: 100 });
                      }}
                    >
                      100%
                    </button>
                    <button
                      type="button"
                      className={`maobu-player-volume-preset-btn ${!isMuted && Math.abs(volume - 2.0) < 0.03 ? "active" : ""}`}
                      onClick={() => {
                        initAudioGain();
                        setIsMuted(false);
                        setVolume(2.0);
                        triggerOverlay("volume", "音量 200% 增益", { progress: 100, boost: true });
                      }}
                    >
                      200%
                    </button>
                  </div>
                </div>
              )}
            </div>
          </div>

          {/* 中央核心播控：上一视频、播放/暂停、下一视频 */}
          <div className="maobu-player-center-group">
            <button
              type="button"
              onClick={playPrevVideo}
              title="上一个视频 (PageUp / Shift+←)"
              className="maobu-player-icon-btn"
            >
              <SkipBack size={16} />
            </button>

            <button
              type="button"
              onClick={togglePlay}
              title={isPlaying ? "暂停 (Space)" : "播放 (Space)"}
              className="maobu-player-main-play-btn"
            >
              {isPlaying ? (
                <Pause size={16} style={{ fill: "#ffffff" }} />
              ) : (
                <Play size={16} style={{ fill: "#ffffff", marginLeft: "2px" }} />
              )}
            </button>

            <button
              type="button"
              onClick={() => playNextVideo(false)}
              title="下一个视频 (PageDown / Shift+→)"
              className="maobu-player-icon-btn"
            >
              <SkipForward size={16} />
            </button>
          </div>

          {/* 右侧控制：画面比例、倍速、片头尾跳过、字幕、截图、画中画、播放列表、外部打开、全屏 */}
          <div className="maobu-player-right-group" style={{ position: "relative" }}>

            {/* 画面比例选择器 */}
            <div style={{ position: "relative" }} {...getPopoverWrapperProps("aspect")}>
              <button
                type="button"
                data-player-menu-trigger="aspect"
                onClick={() => {
                  setShowAspectMenu((prev) => !prev);
                  setShowSpeedMenu(false);
                  setShowSubtitleMenu(false);
                  setShowPlaylist(false);
                  setShowVolumeMenu(false);
                  setShowSkipMenu(false);
                }}
                className={`maobu-player-icon-btn maobu-player-aspect-btn ${aspectRatio !== "auto" ? "active" : ""}`}
                title="画面比例（自适应 / 16:9 / 4:3 / 铺满）"
              >
                <Ratio size={13} />
                <span>
                  {ASPECT_RATIO_OPTIONS.find((item) => item.value === aspectRatio)?.shortLabel ?? "比例"}
                </span>
              </button>
              {showAspectMenu && (
                <div className="maobu-player-popup-menu maobu-player-aspect-menu">
                  {ASPECT_RATIO_OPTIONS.map((opt) => (
                    <button
                      key={opt.value}
                      type="button"
                      onClick={() => changeAspectRatio(opt.value)}
                      className={`maobu-player-menu-item ${aspectRatio === opt.value ? "active" : ""}`}
                    >
                      <span>{opt.label}</span>
                      {aspectRatio === opt.value && <Check size={12} />}
                    </button>
                  ))}
                </div>
              )}
            </div>

            {/* 倍速选择器 */}
            <div style={{ position: "relative" }} {...getPopoverWrapperProps("speed")}>
              <button
                type="button"
                data-player-menu-trigger="speed"
                onClick={() => {
                  setShowSpeedMenu((prev) => !prev);
                  setShowSubtitleMenu(false);
                  setShowPlaylist(false);
                  setShowVolumeMenu(false);
                  setShowSkipMenu(false);
                  setShowAspectMenu(false);
                }}
                className={`maobu-player-icon-btn maobu-player-rate-btn ${playbackRate !== 1.0 ? "active" : ""}`}
                title="播放速度 (< / >)"
              >
                {formatPlaybackRateLabel(playbackRate)}
              </button>
              {showSpeedMenu && (
                <div className="maobu-player-popup-menu">
                  {PLAYBACK_RATES.map((rate) => (
                    <button
                      key={rate}
                      type="button"
                      onClick={() => changePlaybackRate(rate)}
                      className={`maobu-player-menu-item ${playbackRate === rate ? "active" : ""}`}
                    >
                      <span>{rate}x</span>
                      {playbackRate === rate && <Check size={12} />}
                    </button>
                  ))}
                </div>
              )}
            </div>

            {/* 跳过片头片尾设置菜单 */}
            <div style={{ position: "relative" }} {...getPopoverWrapperProps("skip")}>
              <button
                type="button"
                data-player-menu-trigger="skip"
                onClick={() => {
                  setShowSkipMenu((prev) => !prev);
                  setShowSubtitleMenu(false);
                  setShowSpeedMenu(false);
                  setShowPlaylist(false);
                  setShowVolumeMenu(false);
                  setShowAspectMenu(false);
                }}
                aria-label="跳过片头片尾"
                aria-expanded={showSkipMenu}
                title={
                  resolvedSkip.enabled
                    ? `跳过片头片尾 (${resolvedSkip.sourceLabel} - 片头 ${resolvedSkip.introSeconds}s / 片尾 ${resolvedSkip.outroSeconds}s)`
                    : "跳过片头片尾设置 (已关闭)"
                }
                className={`maobu-player-icon-btn maobu-player-skip-btn ${resolvedSkip.enabled ? "active" : ""}`}
              >
                <FastForward size={13} />
                <span>片头尾</span>
              </button>
              {showSkipMenu && (
                <SkipIntroOutroPanel
                  config={skipConfig}
                  resolved={resolvedSkip}
                  currentTime={currentTime}
                  duration={duration}
                  onUpdateConfig={updateSkipConfig}
                  onApplyToSeries={applySeriesSetting}
                  onClearSeriesSetting={clearSeriesSetting}
                  onToast={triggerToast}
                />
              )}
            </div>

            {/* 字幕菜单 */}
            <div style={{ position: "relative" }} {...getPopoverWrapperProps("subtitle")}>
              <button
                type="button"
                data-player-menu-trigger="subtitle"
                onClick={() => {
                  setShowSubtitleMenu((prev) => !prev);
                  setShowSpeedMenu(false);
                  setShowPlaylist(false);
                  setShowVolumeMenu(false);
                  setShowSkipMenu(false);
                  setShowAspectMenu(false);
                }}
                title="字幕设置"
                className={`maobu-player-icon-btn ${subtitles.length > 0 ? "active" : ""}`}
              >
                <Subtitles size={16} />
              </button>
              {showSubtitleMenu && (
                <PlayerSubtitlePopover
                  subtitles={subtitles}
                  subtitleName={subtitleName}
                  subtitleOffset={subtitleOffset}
                  matchedSubtitles={matchedSubtitles}
                  activeSubtitlePath={activeSubtitlePath}
                  subStyle={subStyle}
                  onImportClick={() => subtitleInputRef.current?.click()}
                  onClearSubtitle={() => {
                    clearSubtitle();
                    triggerToast("已关闭外挂字幕");
                  }}
                  onLoadSubtitle={loadSubtitleFile}
                  onUpdateSubStyle={updateSubStyle}
                  onChangeOffset={setSubtitleOffset}
                />
              )}
            </div>

            <span className="maobu-player-control-divider" aria-hidden="true" />

            {/* 单帧截图 */}
            <button
              type="button"
              onClick={captureScreenshot}
              title="截图当前帧 (S)"
              className="maobu-player-icon-btn maobu-player-btn-screenshot"
            >
              <Camera size={16} />
            </button>

            {/* 画中画 */}
            <button
              type="button"
              onClick={togglePiP}
              title={isMiniMode ? "还原窗口 (P)" : "画中画迷你置顶窗口 (P)"}
              className={`maobu-player-icon-btn maobu-player-btn-pip ${isMiniMode ? "active" : ""}`}
            >
              <PictureInPicture size={16} />
            </button>

            {/* 播放列表抽屉开关 */}
            <button
              ref={playlistBtnRef}
              type="button"
              onClick={() => {
                setShowPlaylist((prev) => !prev);
                setShowSubtitleMenu(false);
                setShowSpeedMenu(false);
                setShowVolumeMenu(false);
                setShowSkipMenu(false);
                setShowAspectMenu(false);
              }}
              title="播放列表 (L)"
              className={`maobu-player-icon-btn ${showPlaylist ? "active" : ""}`}
              style={{ position: "relative" }}
            >
              <ListVideo size={16} />
              {playlist.length > 0 && (
                <span className="maobu-player-btn-badge">{playlist.length}</span>
              )}
            </button>

            {/* 系统默认播放器打开 */}
            {!isDownloadPreview && <button
              type="button"
              onClick={openWithExternalPlayer}
              title="使用系统默认播放器打开"
              className="maobu-player-icon-btn maobu-player-btn-external"
            >
              <ExternalLink size={16} />
            </button>}

            {/* 全屏 */}
            <button
              type="button"
              onClick={toggleFullscreen}
              title={isFullscreen ? "退出全屏 (F)" : "全屏 (F)"}
              className="maobu-player-icon-btn"
            >
              {isFullscreen ? <Minimize2 size={16} /> : <Maximize2 size={16} />}
            </button>
          </div>
        </div>
      </div>

      <PlayerPlaylistDrawer
        drawerRef={drawerRef}
        activeItemRef={activeItemRef}
        open={showPlaylist}
        isPlaying={isPlaying}
        playlist={playlist}
        displayPlaylist={displayPlaylist}
        filePath={filePath}
        liveCurrentTime={Math.floor(currentTime)}
        liveDuration={Math.floor(duration)}
        progressMap={progressMap}
        folderResumeHint={folderResumeDismissed ? null : validatedFolderResumeHint}
        lastPlayedPath={validatedFolderResumeHint?.path || ""}
        locateNonce={locateNonce}
        searchKeyword={searchKeyword}
        playMode={playMode}
        sortType={sortType}
        showSortMenu={showSortMenu}
        modeLabel={modeLabel}
        renderModeIcon={renderModeIcon}
        onClose={() => setShowPlaylist(false)}
        onLocateActive={scrollToActiveItem}
        onAddClick={() => fileInputRef.current?.click()}
        onClearPlaylist={() => {
          if (playlist.length === 0) return;
          setUndoPlaylist(playlist);
          setPlaylist([]);
          if (undoPlaylistTimerRef.current) clearTimeout(undoPlaylistTimerRef.current);
          undoPlaylistTimerRef.current = setTimeout(() => setUndoPlaylist(null), 6000);
          triggerToast("已清空播放列表");
        }}
        onSearchChange={setSearchKeyword}
        onCyclePlayMode={cyclePlayMode}
        onToggleSortMenu={() => setShowSortMenu((prev) => !prev)}
        onSelectSort={(nextSort) => {
          setSortType(nextSort);
          setShowSortMenu(false);
        }}
        onPlayItem={playPlaylistItem}
        onResumeFolderLast={handleResumeFolderLast}
        onDismissFolderResume={() => {
          setFolderResumeDismissed(true);
          setFolderResumeToast(null);
        }}
        onCopyItemPath={copyItemPath}
        onOpenItemFolder={(e, path) => {
          e.stopPropagation();
          if (path.startsWith("blob:")) {
            triggerToast("临时拖入视频无本地目录");
            return;
          }
          api.revealPathInFolder(path).catch((err) => triggerToast(`定位文件失败: ${err}`));
        }}
        onRemoveItem={handleRemovePlaylistItem}
      />

      {/* 轻量浮动 Toast 提示（支持撤销清空与一键续看上次播放视频） */}
      {(toastMessage || undoPlaylist || activeFolderResumeToast) && (
        <div className="maobu-player-toast">
          {undoPlaylist ? (
            <>
              <span>{toastMessage || `已清空 ${undoPlaylist.length} 个视频`}</span>
              <button
                type="button"
                className="maobu-player-toast-undo"
                onClick={() => {
                  setPlaylist(undoPlaylist);
                  setUndoPlaylist(null);
                  if (undoPlaylistTimerRef.current) clearTimeout(undoPlaylistTimerRef.current);
                  triggerToast("已恢复播放列表");
                }}
              >
                撤销
              </button>
            </>
          ) : toastMessage ? (
            <span>{toastMessage}</span>
          ) : activeFolderResumeToast ? (
            <>
              <span>
                上次看到 {splitMediaFilename(activeFolderResumeToast.name).stem || activeFolderResumeToast.name}
                {formatProgressSummary(activeFolderResumeToast)
                  ? ` · ${formatProgressSummary(activeFolderResumeToast)}`
                  : ""}
              </span>
              <button
                type="button"
                className="maobu-player-toast-undo"
                onClick={handleResumeFolderLast}
              >
                继续播放
              </button>
              <button
                type="button"
                className="maobu-player-toast-close"
                aria-label="关闭上次播放提醒"
                onClick={() => setFolderResumeToast(null)}
              >
                <X size={12} />
              </button>
            </>
          ) : null}
        </div>
      )}
    </div>
  );
}
