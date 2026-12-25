import { useMediaText, mediaText } from "../media-text";
import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import { message } from "../bridge";
import { taskMediaKey, type TaskMediaFile } from "../task-media-file";
import { formatPlayerTime, type PlayMode } from "../../../src/components/player/player-ui-model";
import {
  detectChaptersFromVideo, loadSkipConfig, resolveSkipSettings, saveSkipConfig,
} from "../../../src/components/player/skip/SkipIntroOutroManager";
import type { ChapterMatch, SkipIntroOutroConfig } from "../../../src/components/player/skip/SkipTypes";
import {
  computeNextIndex, computeQueueGroupKey, loadAllSavedPositions, loadQueueLastPlayed,
  loadSavedPosition, nextPlayMode, playModeLabel, savePlaybackPosition, saveQueueLastPlayed,
  type MobilePlaybackProgress, type MobileQueueLastPlayed,
} from "./player-storage";
import { computeProgressPercent, isProgressCompleted } from "../../../src/components/player/playback-progress";
import {
  isNativePlayerBridgeAvailable, nativePlayerEnterPip, nativePlayerGetAudioState, nativePlayerPause,
  nativePlayerPlay, nativePlayerRelease, nativePlayerSeek, nativePlayerSetBrightness,
  nativePlayerSetPipAllowed, nativePlayerSetSystemVolume, requestScreenOrientation,
  setNativePlayerCanvasActive, subscribeOrientationChanged, subscribePipChanged,
  type DownloadPreview, type NativeFitMode, type NativePlayerStateEvent,
} from "./native-player";
import { usePlayerStageGestures } from "./player-gestures";
import { PlayerBottomBar, PlayerRightRail, PlayerTopBar, type PopoverOrigin } from "./PlayerControls";
import { PlayerDrawers, type PlayerDrawer } from "./PlayerDrawers";
import { PlayerStage } from "./PlayerStage";
import { PlayerSkipToast } from "./PlayerSkipToast";
import { usePlayerSkipControls } from "./player-skip-controls";
import { useMobilePlayerMedia, useMobileSubtitles } from "./useMobilePlayerMedia";
import { loadSubtitleAppearance, saveSubtitleAppearance } from "./subtitle-appearance";
import { copyPlayerFrame, savePlayerFrame } from "./video-frame";
import { isLocalVideo, pickLocalVideos, releaseLocalVideos, type LocalVideo, type PlayerItem } from "./local-videos";
import "./mobile-player.css";

export interface MobilePlayerViewProps {
  task: PlayerItem;
  playlist?: PlayerItem[];
  downloadPreview?: DownloadPreview;
  onSelectTask?: (task: TaskMediaFile) => void;
  onClose: () => void;
  onOpenExternal?: (task: TaskMediaFile) => void;
  onExport?: (task: TaskMediaFile) => void;
}

function readViewportLandscape(): boolean {
  if (typeof window === "undefined") return false;
  return window.innerWidth > window.innerHeight && window.innerWidth >= 520;
}

export function MobilePlayerView({
  task, playlist, downloadPreview, onSelectTask, onClose, onOpenExternal, onExport,
}: MobilePlayerViewProps) {
  const viewText = useMediaText();
  const [extraVideos, setExtraVideos] = useState<LocalVideo[]>([]);
  const originalQueue = useMemo(() => [...(playlist && playlist.length ? playlist : [task]), ...extraVideos], [playlist, task, extraVideos]);
  const [current, setCurrent] = useState<PlayerItem>(task);
  const currentKey = taskMediaKey(current.id, current.fileRelative);
  const [excludedQueueKeys, setExcludedQueueKeys] = useState<Set<string>>(() => new Set());
  const [pickingLocalVideos, setPickingLocalVideos] = useState(false);
  const localTokens = useRef(new Set((playlist?.length ? playlist : [task]).filter(isLocalVideo).map(item => item.localVideoToken)));
  const sessionOpen = useRef(true);
  const queue = useMemo(() => originalQueue.filter(item => {
    const key = taskMediaKey(item.id, item.fileRelative);
    return key === currentKey || !excludedQueueKeys.has(key);
  }), [originalQueue, currentKey, excludedQueueKeys]);
  const canEditQueue = !downloadPreview && originalQueue.length > 1;
  const canPickLocalVideos = !downloadPreview && isNativePlayerBridgeAvailable();
  const canOpenQueue = queue.length > 1 || canEditQueue || canPickLocalVideos;
  const [controlsVisible, setControlsVisible] = useState(true);
  const [playing, setPlaying] = useState(false);
  const [currentTime, setCurrentTime] = useState(0);
  const [duration, setDuration] = useState(0);
  const [nativeSeeking, setNativeSeeking] = useState(false);
  const [nativeResuming, setNativeResuming] = useState(false);
  const [draggingTime, setDraggingTime] = useState<number | null>(null);
  const [playMode, setPlayMode] = useState<PlayMode>("sequence");
  const [volumePct, setVolumePct] = useState(100);
  const [muted, setMuted] = useState(false);
  const [volumeOpen, setVolumeOpen] = useState(false);
  const [brightness, setBrightness] = useState(100);
  const [hasNativeBrightness, setHasNativeBrightness] = useState(false);
  const userAdjustedBrightnessRef = useRef(false);
  const [fit, setFit] = useState<NativeFitMode>("contain");
  const [isFullscreen, setIsFullscreen] = useState(false);
  const [isLandscape, setIsLandscape] = useState<boolean>(readViewportLandscape);
  const [isPip, setIsPip] = useState(false);
  const [drawer, setDrawer] = useState<PlayerDrawer>(null);
  const [drawerOrigin, setDrawerOrigin] = useState<PopoverOrigin>("dock");
  const [screenLocked, setScreenLocked] = useState(false);
  const [subtitleAppearance, setSubtitleAppearance] = useState(loadSubtitleAppearance);
  const [skipConfig, setSkipConfig] = useState<SkipIntroOutroConfig>(() => loadSkipConfig());
  const [chapterMatch, setChapterMatch] = useState<ChapterMatch | null>(null);
  const [toast, setToast] = useState<{ text: string; priority: boolean } | null>(null);
  const [progressMap, setProgressMap] = useState<Record<string, MobilePlaybackProgress>>(() => loadAllSavedPositions());
  const queueGroupKey = useMemo(() => {
    if (downloadPreview) return "";
    const keys = originalQueue.filter(item => !isLocalVideo(item)).map(item => taskMediaKey(item.id, item.fileRelative));
    return computeQueueGroupKey(keys);
  }, [downloadPreview, originalQueue]);
  const [queueResumeHint, setQueueResumeHint] = useState<MobileQueueLastPlayed | null>(() => {
    if (downloadPreview) return null;
    const initQueue = playlist && playlist.length ? playlist : [task];
    const keys = initQueue.filter(item => !isLocalVideo(item)).map(item => taskMediaKey(item.id, item.fileRelative));
    const groupKey = computeQueueGroupKey(keys);
    const saved = loadQueueLastPlayed(groupKey);
    const initKey = taskMediaKey(task.id, task.fileRelative);
    return saved && saved.key !== initKey && keys.includes(saved.key) ? saved : null;
  });
  const [queueResumeDismissed, setQueueResumeDismissed] = useState(false);
  const queueResumePendingRef = useRef(Boolean(queueResumeHint));

  const rootRef = useRef<HTMLDivElement>(null);
  const stageRef = useRef<HTMLDivElement>(null);
  const mediaRef = useRef<HTMLVideoElement | HTMLAudioElement | null>(null);
  const pipActive = useRef(false);
  const deferredRateFeedback = useRef("");
  const hideTimer = useRef<number | undefined>(undefined);
  const toastTimer = useRef<number | undefined>(undefined);
  const lastSavedSecRef = useRef<{ key: string; sec: number }>({ key: "", sec: -1 });
  const [interactionTick, setInteractionTick] = useState(0);
  const playback = useRef({ ready: false, running: false, pauseRequested: false, dragging: false });
  const restoredPosRef = useRef(false);
  const nativeRestoreTarget = useRef(0);
  const nativeSeekSequence = useRef(0);
  const nativePlaySequence = useRef(0);
  const endedHandledRef = useRef(false);
  const backendRef = useRef<"loading" | "native" | "html5">("loading");
  const capturingFrame = useRef(false);
  const { notice, clearNotice, stopOutro, undoIntro, finishOutro, observePlayback } =
    usePlayerSkipControls(currentKey, Boolean(downloadPreview));

  const showToast = useCallback((text: string, priority = false) => {
    setToast({ text, priority });
    window.clearTimeout(toastTimer.current);
    toastTimer.current = window.setTimeout(() => setToast(null), 2400);
  }, []);

  useEffect(() => () => {
    sessionOpen.current = false;
    if (userAdjustedBrightnessRef.current) {
      userAdjustedBrightnessRef.current = false;
      void nativePlayerSetBrightness(null);
    }
    void releaseLocalVideos(localTokens.current).catch(() => {});
  }, []);

  async function addLocalVideos() {
    if (pickingLocalVideos) return;
    setPickingLocalVideos(true);
    try {
      const { videos, skipped } = await pickLocalVideos();
      if (!sessionOpen.current) {
        await releaseLocalVideos(videos.map(video => video.localVideoToken));
        return;
      }
      for (const video of videos) localTokens.current.add(video.localVideoToken);
      if (videos.length) setExtraVideos(currentVideos => [...currentVideos, ...videos]);
      if (skipped) showToast(mediaText("player.skipQueue", { count: skipped }));
    } catch (error) { if (sessionOpen.current) showToast(message(error)); }
    finally { if (sessionOpen.current) setPickingLocalVideos(false); }
  }

  const currentIndex = queue.findIndex(item => taskMediaKey(item.id, item.fileRelative) === currentKey);
  const recordPosition = useCallback((position: number, total: number, completedOverride = false, forceQueueSave = false) => {
    if (downloadPreview || isLocalVideo(current)) return;
    const saved = savePlaybackPosition(currentKey, position, total, completedOverride);
    if (saved) {
      setProgressMap(prev => ({ ...prev, [currentKey]: saved }));
    }
    const completed = completedOverride || isProgressCompleted(position, total);
    if (queueGroupKey && (forceQueueSave || completed || position > 5 || !queueResumePendingRef.current)) {
      queueResumePendingRef.current = false;
      saveQueueLastPlayed(queueGroupKey, {
        key: currentKey,
        name: current.file_name,
        time: completed && total > 0 ? Math.floor(total) : Math.floor(Math.max(0, position)),
        duration: total > 0 ? Math.floor(total) : 0,
        percent: computeProgressPercent(position, total, completed),
        completed,
      });
    }
  }, [downloadPreview, current, currentKey, queueGroupKey]);

  useEffect(() => {
    const onResize = () => setIsLandscape(readViewportLandscape());
    window.addEventListener("resize", onResize);
    const unsubOri = subscribeOrientationChanged(({ landscape }) => setIsLandscape(landscape));
    const unsubPip = subscribePipChanged(({ active }) => {
      pipActive.current = active;
      setIsPip(active);
      if (active) { clearNotice(); setDrawer(null); setVolumeOpen(false); setScreenLocked(false); }
      else if (deferredRateFeedback.current) {
        showToast(deferredRateFeedback.current, true);
        deferredRateFeedback.current = "";
      }
    });
    const onVisibility = () => {
      if (document.hidden) {
        clearNotice();
        recordPosition(currentTime, duration);
      }
    };
    const onPageHide = () => recordPosition(currentTime, duration);
    document.addEventListener("visibilitychange", onVisibility);
    window.addEventListener("pagehide", onPageHide);
    return () => {
      window.removeEventListener("resize", onResize);
      document.removeEventListener("visibilitychange", onVisibility);
      window.removeEventListener("pagehide", onPageHide);
      unsubOri();
      unsubPip();
    };
  }, [clearNotice, showToast, currentTime, duration, recordPosition]);

  const resolvedSkip = useMemo(
    () => resolveSkipSettings(
      `${current.destination || ""}/${current.fileRelative || current.file_name}`,
      current.file_name, skipConfig, queue.length, chapterMatch,
    ),
    [current.destination, current.fileRelative, current.file_name, skipConfig, queue.length, chapterMatch],
  );

  const switchTask = useCallback((next: PlayerItem) => {
    clearNotice();
    const nextKey = taskMediaKey(next.id, next.fileRelative);
    if (nextKey === currentKey) return;
    playback.current.ready = false;
    nativeSeekSequence.current++;
    nativePlaySequence.current++;
    recordPosition(currentTime, duration);
    queueResumePendingRef.current = false;
    if (queueResumeHint && queueResumeHint.key === nextKey) {
      setQueueResumeHint(null);
      setQueueResumeDismissed(false);
    }
    if (!downloadPreview && !isLocalVideo(next) && queueGroupKey) {
      const existing = loadAllSavedPositions()[nextKey];
      saveQueueLastPlayed(queueGroupKey, {
        key: nextKey,
        name: next.file_name,
        time: existing?.time ?? 0,
        duration: existing?.duration ?? 0,
        percent: existing?.percent ?? 0,
        completed: existing?.completed ?? false,
      });
    }
    setCurrent(next);
    if (!isLocalVideo(next)) onSelectTask?.(next);
  }, [clearNotice, currentKey, recordPosition, currentTime, duration, onSelectTask, queueResumeHint, downloadPreview, queueGroupKey]);

  const seekToSeconds = useCallback((target: number) => {
    const safe = Math.max(0, duration > 0 ? Math.min(duration, target) : target);
    if (backendRef.current === "native") {
      nativeRestoreTarget.current = 0;
      const sequence = ++nativeSeekSequence.current;
      playback.current.running = false;
      setNativeSeeking(true);
      void nativePlayerSeek(safe * 1000).then(result => {
        if (!sessionOpen.current || sequence !== nativeSeekSequence.current) return;
        if (typeof result?.currentMs === "number") setCurrentTime(result.currentMs / 1000);
        setNativeSeeking(false);
      }).catch(error => {
        if (!sessionOpen.current || sequence !== nativeSeekSequence.current) return;
        setNativeSeeking(false);
        showToast(message(error), true);
      });
    } else if (mediaRef.current) {
      mediaRef.current.currentTime = safe;
      setCurrentTime(safe);
    }
  }, [duration, showToast]);

  const seekManually = useCallback((target: number) => {
    clearNotice();
    seekToSeconds(target);
  }, [clearNotice, seekToSeconds]);

  const startScrubbing = useCallback(() => {
    playback.current.dragging = true;
    clearNotice();
  }, [clearNotice]);

  const updateScrubbing = useCallback((value: number | null) => {
    if (value !== null) startScrubbing();
    else playback.current.dragging = false;
    setDraggingTime(value);
  }, [startScrubbing]);

  const handleEndedCommon = useCallback(() => {
    const state = playback.current;
    if (!state.ready || state.pauseRequested || state.dragging || endedHandledRef.current) return;
    endedHandledRef.current = true;
    state.running = false;
    clearNotice();
    recordPosition(duration, duration, true, true);
    const nextIdx = computeNextIndex(currentIndex, queue.length, playMode, 1);
    if (nextIdx === currentIndex) {
      endedHandledRef.current = false;
      seekToSeconds(0);
      if (backendRef.current === "native") void nativePlayerPlay().catch(() => {});
      else void mediaRef.current?.play().catch(() => {});
    } else if (nextIdx >= 0 && queue[nextIdx]) {
      switchTask(queue[nextIdx]);
    } else {
      setPlaying(false);
      setControlsVisible(true);
    }
  }, [clearNotice, recordPosition, currentIndex, duration, playMode, queue, seekToSeconds, switchTask]);

  function canAutoSkip() {
    const state = playback.current;
    const el = mediaRef.current;
    return !downloadPreview && !isPip && !drawer && !document.hidden &&
      state.ready && state.running && !state.pauseRequested && !state.dragging &&
      (backendRef.current === "native" || Boolean(el && !el.paused && !el.seeking && !el.ended));
  }

  const advanceRef = useRef<(id: string) => void>(() => {});
  advanceRef.current = nextId => {
    if (!canAutoSkip() || !resolvedSkip.enabled || !resolvedSkip.autoPlayNextOnOutro) return;
    const next = queue.find(item => taskMediaKey(item.id, item.fileRelative) === nextId);
    if (next) switchTask(next);
  };

  function updateProgress(nowSec: number, durSec: number) {
    const wholeSec = Math.floor(nowSec);
    if (
      durSec > 0 &&
      wholeSec % 5 === 0 &&
      (lastSavedSecRef.current.key !== currentKey || lastSavedSecRef.current.sec !== wholeSec)
    ) {
      lastSavedSecRef.current = { key: currentKey, sec: wholeSec };
      recordPosition(nowSec, durSec);
    }
    if (!canAutoSkip()) return;
    observePlayback(nowSec, durSec, resolvedSkip, seekToSeconds, () => {
      const nextIdx = computeNextIndex(currentIndex, queue.length, playMode, 1);
      const next = nextIdx !== currentIndex ? queue[nextIdx] : undefined;
      return next ? taskMediaKey(next.id, next.fileRelative) : undefined;
    }, nextId => advanceRef.current(nextId));
  }

  const handleNativeReady = useCallback((durSec: number, _w: number, _h: number, restoredSec: number) => {
    playback.current.ready = true;
    endedHandledRef.current = false;
    setDuration(durSec);
    setPlaying(true);
    nativeRestoreTarget.current = restoredSec;
  }, []);

  function handleNativeState(state: NativePlayerStateEvent) {
    if (!playback.current.ready) return;
    if (typeof state.seeking === "boolean") setNativeSeeking(state.seeking);
    if (typeof state.resuming === "boolean") setNativeResuming(state.resuming);
    if (state.error) {
      playback.current.running = false;
      clearNotice();
    } else if (state.seeking || state.buffering || state.playing === false) {
      playback.current.running = false;
      stopOutro(Boolean((state.seeking || state.buffering) && state.playing));
    } else if (state.playing) {
      playback.current.running = true;
    }
    if (typeof state.playing === "boolean" && !playback.current.pauseRequested) setPlaying(state.playing);
    const durSec = typeof state.durationMs === "number" && state.durationMs > 0
      ? state.durationMs / 1000 : duration;
    if (typeof state.durationMs === "number" && state.durationMs > 0) setDuration(durSec);
    if (state.seeking) return;
    if (typeof state.currentMs === "number" && state.currentMs >= 0) {
      const nowSec = state.currentMs / 1000;
      setCurrentTime(nowSec);
      if (nativeRestoreTarget.current > 0) {
        if (Math.abs(nowSec - nativeRestoreTarget.current) < 1) {
          showToast(mediaText("player.restoreProgress", { time: formatPlayerTime(nowSec) }));
        }
        nativeRestoreTarget.current = 0;
      }
      if (state.playing) updateProgress(nowSec, durSec);
    }
    if (state.ended) handleEndedCommon();
  }

  const {
    backend, mediaInfo, videoDims, loadError, setLoadError, subtitles, setSubtitles, nativeTracks, selectNativeTrack, rate, changeRate, setTemporaryRate,
  } = useMobilePlayerMedia(
    current.id, current.file_name, mediaRef, volumePct, muted, fit,
    {
      onNativeReady: handleNativeReady,
      onNativeState: handleNativeState,
      onRateFeedback: (requested, actual, accepted) => {
        const feedback = accepted ? mediaText("player.rate", { rate: actual }) : mediaText("player.rateRejected", { requested, actual: Number(actual.toFixed(2)) });
        if (!accepted && pipActive.current) deferredRateFeedback.current = feedback;
        else showToast(feedback, !accepted);
      },
    }, downloadPreview,
    isLocalVideo(current) ? current.localVideoToken : undefined,
    current.fileRelative,
  );
  backendRef.current = backend;

  useLayoutEffect(() => { setCurrent(task); }, [task]);
  useLayoutEffect(() => {
    playback.current = { ready: false, running: false, pauseRequested: false, dragging: false };
    nativeSeekSequence.current++;
    nativePlaySequence.current++;
    nativeRestoreTarget.current = 0;
    clearNotice();
    setPlaying(false); setCurrentTime(0); setDuration(0); setNativeSeeking(false);
    setNativeResuming(false);
    setChapterMatch(null); setVolumeOpen(false); setScreenLocked(false); setDraggingTime(null);
    restoredPosRef.current = false; endedHandledRef.current = false;
  }, [clearNotice, currentKey, current.file_name, downloadPreview]);
  useLayoutEffect(() => { if (drawer) stopOutro(true); }, [drawer, stopOutro]);
  useLayoutEffect(() => {
    if (notice?.type === "outro" && !queue.some(item => taskMediaKey(item.id, item.fileRelative) === notice.nextId)) stopOutro(true);
  }, [notice, queue, stopOutro]);

  const handleExit = useCallback(() => {
    playback.current.ready = false;
    nativeSeekSequence.current++;
    nativePlaySequence.current++;
    clearNotice();
    recordPosition(currentTime, duration);
    if (userAdjustedBrightnessRef.current) {
      userAdjustedBrightnessRef.current = false;
      void nativePlayerSetBrightness(null);
    }
    setNativePlayerCanvasActive(false);
    void nativePlayerRelease();
    void requestScreenOrientation("unspecified", false);
    onClose();
  }, [clearNotice, recordPosition, currentTime, duration, onClose]);

  const togglePlay = useCallback(() => {
    if (backendRef.current === "native") {
      if (nativeResuming) return;
      playback.current.pauseRequested = playing;
      const sequence = ++nativePlaySequence.current;
      if (playing) {
        playback.current.running = false;
        stopOutro();
        void nativePlayerPause().catch(() => {});
        setPlaying(false);
      } else {
        endedHandledRef.current = false;
        void nativePlayerPlay().catch(error => {
          if (sessionOpen.current && sequence === nativePlaySequence.current) showToast(message(error), true);
        });
      }
      setControlsVisible(true);
      return;
    }
    const el = mediaRef.current;
    if (!el) return;
    playback.current.pauseRequested = !el.paused;
    if (el.paused) { endedHandledRef.current = false; void el.play().catch(() => {}); }
    else { playback.current.running = false; stopOutro(); el.pause(); }
    setControlsVisible(true);
  }, [nativeResuming, playing, showToast, stopOutro]);

  const toggleDrawer = useCallback((next: PlayerDrawer, origin: PopoverOrigin = "dock") => {
    setVolumeOpen(false);
    setControlsVisible(true);
    setDrawer(cur => {
      if (next && cur === next && drawerOrigin === origin) return null;
      setDrawerOrigin(origin);
      return next;
    });
  }, [drawerOrigin]);

  const toggleScreenLock = useCallback(() => {
    setScreenLocked(locked => {
      const next = !locked;
      if (next) {
        setDrawer(null);
        setVolumeOpen(false);
        showToast(mediaText("player.screenLocked"));
      } else {
        showToast(mediaText("player.screenUnlocked"));
      }
      setControlsVisible(true);
      return next;
    });
  }, [showToast]);

  const handleBrightnessChange = useCallback((next: number) => {
    setBrightness(next);
    if (backendRef.current === "native") {
      userAdjustedBrightnessRef.current = true;
      void nativePlayerSetBrightness(next / 100);
    }
  }, []);

  const handleVolumeGestureChange = useCallback((next: number) => {
    setVolumePct(next);
    setMuted(next === 0);
    if (backendRef.current === "native") {
      void nativePlayerSetSystemVolume(next);
    }
  }, []);

  const gestures = usePlayerStageGestures({
    stageRef, disabled: mediaInfo?.kind === "audio" || Boolean(loadError) || screenLocked,
    currentTime, duration, brightness, minBrightness: hasNativeBrightness ? 2 : 25,
    volumePct, muted, playbackRate: rate, playing,
    onDraggingTime: updateScrubbing, onCommitSeek: seekManually,
    onBrightnessChange: handleBrightnessChange,
    onVolumeChange: handleVolumeGestureChange,
    onHoldSpeedChange: setTemporaryRate,
    onTogglePlay: togglePlay,
    onToggleControls: () => {
      if (screenLocked) {
        setControlsVisible(v => {
          const next = !v;
          if (next) showToast(mediaText("player.screenLocked"));
          return next;
        });
        return;
      }
      if (volumeOpen) setVolumeOpen(false);
      else setControlsVisible(v => !v);
    },
  });

  useEffect(() => {
    const previous = window.maobuBack;
    window.maobuBack = () => {
      if (screenLocked) { toggleScreenLock(); return true; }
      if (volumeOpen) { setVolumeOpen(false); return true; }
      if (drawer) { setDrawer(null); return true; }
      if (isFullscreen) {
        setIsFullscreen(false);
        void requestScreenOrientation("unspecified", false);
        return true;
      }
      handleExit();
      return true;
    };
    return () => { window.maobuBack = previous; };
  }, [screenLocked, toggleScreenLock, drawer, volumeOpen, isFullscreen, handleExit]);

  useEffect(() => {
    window.clearTimeout(hideTimer.current);
    if (
      controlsVisible &&
      playing &&
      !drawer &&
      !volumeOpen &&
      draggingTime === null &&
      mediaInfo?.kind !== "audio" &&
      !gestures.gestureHud
    ) {
      hideTimer.current = window.setTimeout(() => setControlsVisible(false), 3500);
    }
    return () => window.clearTimeout(hideTimer.current);
  }, [controlsVisible, playing, drawer, volumeOpen, draggingTime, mediaInfo?.kind, gestures.gestureHud, interactionTick]);

  function stepPlaylist(direction: 1 | -1) {
    const nextIdx = computeNextIndex(currentIndex, queue.length, playMode, direction, false);
    if (nextIdx >= 0 && queue[nextIdx]) switchTask(queue[nextIdx]);
  }

  function seekBy(delta: number) {
    if (!duration) return;
    seekManually(currentTime + delta);
    showToast(delta > 0 ? mediaText("player.seekForward", { seconds: delta }) : mediaText("player.seekBack", { seconds: Math.abs(delta) }));
  }

  async function toggleFullscreen() {
    const next = !isFullscreen;
    setIsFullscreen(next);
    setVolumeOpen(false);
    void requestScreenOrientation(next ? "landscape" : "unspecified", next);
    try {
      if (next && !document.fullscreenElement && rootRef.current?.requestFullscreen) {
        await rootRef.current.requestFullscreen();
      } else if (!next && document.fullscreenElement) {
        await document.exitFullscreen();
      }
    } catch { /* Native orientation bridge handles Android WebView fullscreen. */ }
  }

  function handleLoadedMetadata() {
    const el = mediaRef.current;
    if (!el) return;
    playback.current.ready = true;
    const dur = Number.isFinite(el.duration) ? el.duration : 0;
    setDuration(dur);
    if (el instanceof HTMLVideoElement) setChapterMatch(detectChaptersFromVideo(el));
    if (!restoredPosRef.current && dur > 10) {
      restoredPosRef.current = true;
      const saved = loadSavedPosition(currentKey);
      if (saved > 5 && saved < dur - 5) {
        el.currentTime = saved; setCurrentTime(saved);
        showToast(mediaText("player.restoreProgress", { time: formatPlayerTime(saved) }));
      }
    }
    void el.play().catch(() => {});
  }

  const shownTime = draggingTime ?? currentTime;
  const { activeSubId, subOffset, setSubOffset, activeCue, selectSubtitle, pickLocalSubtitle, pickingLocalSubtitle } =
    useMobileSubtitles(currentKey, shownTime, setSubtitles, showToast);
  const isNative = backend === "native" && !loadError;
  const isAudioItem = mediaInfo?.kind === "audio";

  useEffect(() => {
    if (backend !== "native") {
      setHasNativeBrightness(false);
      return;
    }
    let alive = true;
    void nativePlayerGetAudioState().then(state => {
      if (!alive || !state) return;
      if (typeof state.volumePct === "number" && Number.isFinite(state.volumePct)) {
        const clamped = Math.max(0, Math.min(200, Math.round(state.volumePct)));
        setVolumePct(clamped);
        setMuted(clamped === 0);
      }
      if (typeof state.brightness === "number" && Number.isFinite(state.brightness)) {
        setHasNativeBrightness(true);
        if (state.brightness >= 0.02) {
          setBrightness(Math.max(2, Math.min(100, Math.round(state.brightness * 100))));
        }
      }
    });
    return () => { alive = false; };
  }, [backend, currentKey]);

  useEffect(() => {
    if (backend !== "native") return;
    void nativePlayerSetPipAllowed(
      !loadError && !isAudioItem && !pickingLocalVideos && !pickingLocalSubtitle,
    );
  }, [backend, loadError, isAudioItem, pickingLocalVideos, pickingLocalSubtitle]);
  const landscapeLayout = isLandscape || isFullscreen;
  const toggleFit = mediaInfo?.kind !== "audio" ? () => {
    const next: NativeFitMode = fit === "contain" ? "cover" : "contain";
    setFit(next);
    showToast(next === "cover" ? mediaText("player.fitFill") : mediaText("player.fitContain"));
  } : undefined;

  const enterPip = useCallback(() => {
    clearNotice();
    setDrawer(null); setVolumeOpen(false); setScreenLocked(false);
    void nativePlayerEnterPip().catch(err => showToast(err instanceof Error ? err.message : mediaText("player.pipUnavailable")));
  }, [clearNotice, showToast]);

  async function captureFrame(action: "save" | "copy") {
    if (capturingFrame.current) return;
    capturingFrame.current = true;
    setDrawer(null);
    try {
      if (action === "copy") {
        const copied = await copyPlayerFrame(mediaRef.current, isNative);
        if (!copied) throw new Error(mediaText("player.copyFrameFailed"));
        showToast(mediaText("player.frameCopied"));
      } else {
        const result = await savePlayerFrame(mediaRef.current, isNative);
        if (result?.saved) showToast(result.name ? mediaText("player.imageSavedNamed", { name: result.name }) : mediaText("player.imageSaved"));
      }
    } catch (cause) {
      showToast(cause instanceof Error ? cause.message : mediaText("player.frameActionFailed"), true);
    } finally {
      capturingFrame.current = false;
    }
  }

  const canCaptureFrame = !loadError && (isNative ? videoDims.width > 0 && !nativeSeeking : mediaInfo?.kind === "video");

  return (
    <div
      ref={rootRef}
      className={`mpOverlay${isNative ? " native-player-active" : ""}${landscapeLayout ? " isLandscape" : ""}${isPip ? " isPip" : ""}${screenLocked ? " screenLocked" : ""}${controlsVisible ? "" : " controlsHidden"}`}
      role="dialog"
      aria-label={viewText("player.dialog")}
      onPointerDownCapture={() => { if (controlsVisible) setInteractionTick(t => t + 1); }}
    >
      <PlayerTopBar
        current={current} currentIndex={currentIndex} queueLength={queue.length}
        isNativeHw={isNative} activeDrawer={drawer}
        onEnterPip={isNative ? enterPip : undefined}
        onBack={handleExit} onOpenDrawer={toggleDrawer}
      />

      <PlayerStage
        stageRef={stageRef} mediaRef={mediaRef} current={current} isNative={isNative}
        mediaInfo={mediaInfo} fit={fit} brightness={brightness}
        usingNativeBrightness={hasNativeBrightness && isNative}
        toast={nativeSeeking ? viewText("player.seeking") : nativeResuming ? viewText("player.resuming") : notice && !toast?.priority ? "" : toast?.text ?? ""}
        toastAboveDock={Boolean(notice && toast?.priority)}
        gestureHud={gestures.gestureHud} loadError={loadError}
        activeCue={activeCue} subtitleAppearance={subtitleAppearance}
        onClick={gestures.onClick} onDoubleClick={() => { if (!screenLocked) togglePlay(); }}
        onLoadedMetadata={handleLoadedMetadata}
        onTimeUpdate={now => { setCurrentTime(now); updateProgress(now, duration); }}
        onPlay={() => { playback.current.running = true; setPlaying(true); }}
        onPause={() => { playback.current.running = false; stopOutro(); setPlaying(false); }}
        onWaiting={() => { playback.current.running = false; stopOutro(true); }}
        onEnded={handleEndedCommon} onError={error => { clearNotice(); setLoadError(error); }}
        onOpenExternal={onOpenExternal && !isLocalVideo(current) ? () => onOpenExternal(current) : undefined}
      />

      {!isPip && !drawer && !screenLocked && <PlayerSkipToast
        notice={notice}
        onUndo={() => undoIntro(seekToSeconds)}
        onSkipNow={() => finishOutro(nextId => advanceRef.current(nextId))}
        onKeepPlaying={() => stopOutro()}
      />}

      <PlayerBottomBar
        shownTime={shownTime} draggingTime={draggingTime} duration={duration}
        playing={playing} rate={rate} queueLength={queue.length} canOpenQueue={canOpenQueue}
        muted={muted} volumePct={volumePct} volumeOpen={volumeOpen}
        isFullscreen={isFullscreen} isLandscape={landscapeLayout}
        hasActiveSub={!!activeSubId} skipEnabled={skipConfig.enabled} fit={fit}
        activeDrawer={drawer} drawerOrigin={drawerOrigin}
        onToggleFit={toggleFit}
        onOpenDrawer={toggleDrawer}
        onStartDrag={startScrubbing} onDragTime={updateScrubbing}
        onCommitTime={value => { seekManually(value); updateScrubbing(null); }}
        onCancelDrag={() => updateScrubbing(null)}
        onOpenSpeed={() => toggleDrawer("speed", "dock")}
        onStep={stepPlaylist} onSeekBy={seekBy} onTogglePlay={togglePlay}
        onToggleMute={() => setMuted(m => !m)}
        onToggleVolumeOpen={() => { setDrawer(null); setVolumeOpen(open => !open); }}
        onCloseVolume={() => setVolumeOpen(false)}
        onToggleFullscreen={() => void toggleFullscreen()}
        onVolumeChange={handleVolumeGestureChange}
      />

      {!isPip && !loadError && mediaInfo?.kind !== "audio" && (
        <PlayerRightRail
          hasActiveSub={!!activeSubId}
          canOpenQueue={canOpenQueue}
          activeDrawer={drawer}
          drawerOrigin={drawerOrigin}
          screenLocked={screenLocked}
          onOpenDrawer={toggleDrawer}
          onToggleLock={toggleScreenLock}
        />
      )}

      <PlayerDrawers
        drawer={drawer} origin={drawerOrigin} isLandscape={landscapeLayout} overlayRef={rootRef}
        close={() => setDrawer(null)}
        playlist={queue} currentKey={currentKey} playMode={playMode}
        progressMap={progressMap}
        queueResumeHint={queueResumeDismissed ? null : (queueResumeHint && queueResumeHint.key !== currentKey && queue.some(item => taskMediaKey(item.id, item.fileRelative) === queueResumeHint.key) ? queueResumeHint : null)}
        lastPlayedKey={queueResumeHint && queueResumeHint.key !== currentKey ? queueResumeHint.key : ""}
        onDismissResume={() => setQueueResumeDismissed(true)}
        onPickLocalVideos={canPickLocalVideos ? () => void addLocalVideos() : undefined} pickingLocalVideos={pickingLocalVideos}
        queueActions={canEditQueue ? {
          remove: key => setExcludedQueueKeys(previous => new Set([...previous, key])),
          keepCurrent: () => setExcludedQueueKeys(new Set(originalQueue.map(item => taskMediaKey(item.id, item.fileRelative))
            .filter(key => key !== currentKey))),
          restore: excludedQueueKeys.size > 0 ? () => setExcludedQueueKeys(new Set()) : undefined,
        } : undefined}
        onCyclePlayMode={() => { stopOutro(true); const next = nextPlayMode(playMode); setPlayMode(next); showToast(viewText("player.currentMode", { name: playModeLabel(next, viewText) })); }}
        onPickTask={switchTask} playbackRate={rate}
        onRateChange={next => void changeRate(next)}
        subtitles={subtitles} nativeTracks={nativeTracks}
        onSelectNativeTrack={track => {
          void selectNativeTrack(track.index).then(ok => {
            showToast(ok ? viewText("player.trackChanged", { track: track.label }) : viewText("player.trackChangeFailed"));
          });
        }}
        activeSubtitleId={activeSubId} subtitleOffset={subOffset}
        onSelectSubtitle={track => void selectSubtitle(track)}
        onPickLocalSubtitle={() => void pickLocalSubtitle()} pickingLocalSubtitle={pickingLocalSubtitle} onOffsetChange={setSubOffset}
        subtitleAppearance={subtitleAppearance} activeCue={activeCue}
        onSubtitleAppearanceChange={next => { setSubtitleAppearance(next); saveSubtitleAppearance(next); }}
        skipConfig={skipConfig} resolvedSkip={resolvedSkip}
        currentTime={shownTime} duration={duration} onToast={showToast}
        onUpdateSkip={next => { clearNotice(); setSkipConfig(next); saveSkipConfig(next); }}
        onCapture={canCaptureFrame ? () => void captureFrame("save") : undefined}
        onCopyFrame={canCaptureFrame ? () => void captureFrame("copy") : undefined}
        onExport={onExport && !isLocalVideo(current) ? () => { setDrawer(null); onExport(current); } : undefined}
        onOpenExternal={onOpenExternal && !isLocalVideo(current) ? () => { setDrawer(null); onOpenExternal(current); } : undefined}
      />
    </div>
  );
}
