import { mediaText as viewText } from "../media-text";
import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import { call, type PreviewInfo } from "../bridge";
import { previewKind } from "../model";
import { taskMediaKey } from "../task-media-file";
import {
  getActiveCueText, parseAnySubtitles, type SubtitleCue,
} from "../../../src/components/player/SubtitleParser";
import {
  clampVolumeBoost, loadSavedPosition, normalizeSubtitleTracks, type MobileSubtitleTrack,
} from "./player-storage";
import {
  isFlvFileName, isNativePlayerBridgeAvailable, nativePlayerLoad, nativePlayerLoadLocal, nativePlayerRelease,
  nativePlayerSelectTrack, nativePlayerSetAudio, nativePlayerSetFit, nativePlayerSetRate,
  nativePlayerTracks, requestScreenOrientation, setNativePlayerCanvasActive,
  subscribeNativePlayerState, type DownloadPreview, type NativeFitMode, type NativeMediaTrack,
  type NativePlayerStateEvent,
} from "./native-player";

export type PlayerBackend = "loading" | "native" | "html5";

export interface NativePlayerCallbacks {
  onNativeReady: (durationSec: number, width: number, height: number, restoredSec: number) => void;
  onNativeState: (state: NativePlayerStateEvent) => void;
  onRateFeedback: (requested: number, actual: number, accepted: boolean) => void;
}

function validPlaybackRate(rate: unknown): rate is number {
  return typeof rate === "number" && Number.isFinite(rate) && rate >= 0.5 && rate <= 3;
}

function samePlaybackRate(left: number, right: number) {
  return Math.abs(left - right) < 0.01;
}

function setHtmlPlaybackRate(media: HTMLMediaElement, requested: number): number {
  try { media.playbackRate = requested; }
  catch { /* Chromium preserves its previous playback rate if it rejects the requested value. */ }
  return media.playbackRate;
}

export function useMobilePlayerMedia(
  taskId: string,
  fileName: string,
  mediaRef: React.RefObject<HTMLVideoElement | HTMLAudioElement | null>,
  volumePct: number,
  muted: boolean,
  fit: NativeFitMode,
  callbacks: NativePlayerCallbacks,
  downloadPreview?: DownloadPreview,
  localVideoToken?: string,
  relative?: string,
) {
  const [backend, setBackend] = useState<PlayerBackend>("loading");
  const [mediaInfo, setMediaInfo] = useState<PreviewInfo | null>(null);
  const [loadError, setLoadError] = useState("");
  const [subtitles, setSubtitles] = useState<MobileSubtitleTrack[]>([]);
  const [nativeTracks, setNativeTracks] = useState<NativeMediaTrack[]>([]);
  const [videoDims, setVideoDims] = useState<{ width: number; height: number }>({ width: 0, height: 0 });
  const [rate, setRate] = useState(1);

  const audioCtxRef = useRef<AudioContext | null>(null);
  const gainRef = useRef<GainNode | null>(null);
  const sourceNodeAttached = useRef<HTMLMediaElement | null>(null);
  const callbacksRef = useRef(callbacks);
  callbacksRef.current = callbacks;

  const rateRef = useRef(1);
  const rateSequence = useRef(0);
  const pendingRate = useRef<number | null>(null);
  const tempHoldRateRef = useRef<number | null>(null);
  const holdPrevRateRef = useRef<number | null>(null);
  const volumeRef = useRef(volumePct);
  const mutedRef = useRef(muted);
  const fitRef = useRef(fit);
  volumeRef.current = volumePct;
  mutedRef.current = muted;
  fitRef.current = fit;

  const acceptRate = useCallback((requested: number, actual: number, feedback: boolean, accepted: boolean) => {
    rateRef.current = actual;
    setRate(actual);
    if (feedback || !accepted) callbacksRef.current.onRateFeedback(requested, actual, accepted);
  }, []);

  useEffect(() => {
    let active = true;
    let acquiredToken = "";
    let subtitleTokens: string[] = [];
    let startedNative = false;
    setBackend("loading");
    setLoadError("");
    setMediaInfo(null);
    setSubtitles([]);
    setNativeTracks([]);
    setVideoDims({ width: 0, height: 0 });
    setNativePlayerCanvasActive(false);

    const loadHtmlFallback = async () => {
      if (downloadPreview || localVideoToken) return;
      try {
        const info = await call<PreviewInfo>("preview_prepare", { id: taskId, relative });
        if (!active) {
          if (info?.token) void call("preview_release", { token: info.token }).catch(() => {});
          return;
        }
        acquiredToken = info.token;
        setBackend("html5");
        setMediaInfo(info);
      } catch (err) {
        if (active) {
          setBackend("html5");
          setLoadError(err instanceof Error ? err.message : viewText("player.resourceUnavailable"));
        }
      }
    };

    void (async () => {
      const kind = previewKind(fileName);
      const previewName = downloadPreview?.kind === "bt" ? viewText("player.btPreview") : viewText("player.httpPreview");
      if ((downloadPreview || localVideoToken || kind === "video" || isFlvFileName(fileName)) && isNativePlayerBridgeAvailable()) {
        startedNative = true;
        const savedSec = downloadPreview || localVideoToken ? 0 : loadSavedPosition(taskMediaKey(taskId, relative));
        try {
          const playbackOptions = {
            startMs: savedSec > 5 ? Math.floor(savedSec * 1000) : 0,
            rate: rateRef.current,
            volumePct: clampVolumeBoost(volumeRef.current),
            muted: mutedRef.current,
            fit: fitRef.current,
          };
          const loaded = localVideoToken ? await nativePlayerLoadLocal(localVideoToken, playbackOptions)
            : await nativePlayerLoad({ id: taskId, relative, ...playbackOptions }, downloadPreview);
          if (!active) return;
          if (loaded && loaded.ok) {
            setNativePlayerCanvasActive(true);
            setBackend("native");
            const durSec = loaded.durationMs > 0 ? loaded.durationMs / 1000 : 0;
            setVideoDims({ width: loaded.width || 0, height: loaded.height || 0 });
            const actual = validPlaybackRate(loaded.rate) ? loaded.rate : 1;
            callbacksRef.current.onNativeReady(
              durSec,
              loaded.width || 0,
              loaded.height || 0,
              savedSec > 5 && durSec > 10 && savedSec < durSec - 5 ? savedSec : 0,
            );
            acceptRate(playbackOptions.rate, actual, false, samePlaybackRate(playbackOptions.rate, actual));
            void nativePlayerTracks().then(tracks => {
              if (active) setNativeTracks(tracks);
            });
          } else if (downloadPreview) {
            setLoadError(viewText("player.previewWait", { media: previewName }));
          } else if (localVideoToken) {
            setLoadError(viewText("player.localVideoPermission"));
          } else {
            await loadHtmlFallback();
          }
        } catch (error) {
          if (active) {
            if (localVideoToken) setLoadError(error instanceof Error ? error.message : viewText("player.localVideoFailed"));
            else if (downloadPreview) setLoadError(error instanceof Error ? error.message : viewText("player.previewUnavailable", { media: previewName }));
            else await loadHtmlFallback();
          }
        }
      } else if (downloadPreview) {
        setLoadError(viewText("player.previewIncomplete", { media: previewName }));
      } else if (localVideoToken) {
        setLoadError(viewText("player.localVideoUnavailable"));
      } else {
        await loadHtmlFallback();
      }

      if (!active || downloadPreview || localVideoToken) return;
      try {
        const raw = await call<unknown>("media_subtitles", { id: taskId, relative });
        const found = normalizeSubtitleTracks(raw);
        subtitleTokens = found.map(t => t.token).filter((t): t is string => !!t);
        if (!active) {
          for (const token of subtitleTokens) void call("preview_release", { token }).catch(() => {});
          return;
        }
        setSubtitles(previous => [...found, ...previous.filter(track => track.imported)]);
      } catch {
        /* Subtitle sidecars are optional. */
      }
    })();

    return () => {
      active = false;
      pendingRate.current = null;
      setNativePlayerCanvasActive(false);
      if (startedNative) void nativePlayerRelease();
      if (acquiredToken) void call("preview_release", { token: acquiredToken }).catch(() => {});
      for (const token of subtitleTokens) {
        void call("preview_release", { token }).catch(() => {});
      }
    };
  }, [taskId, fileName, downloadPreview, localVideoToken, relative, acceptRate]);

  // Subscribe to native hardware player state events when active.
  useEffect(() => {
    if (backend !== "native") return;
    return subscribeNativePlayerState(state => {
      if (state.width && state.height) {
        setVideoDims({ width: state.width, height: state.height });
      }
      if (state.error) {
        setLoadError(state.error);
      }
      if (pendingRate.current === null && tempHoldRateRef.current === null && validPlaybackRate(state.rate) && !samePlaybackRate(rateRef.current, state.rate)) {
        acceptRate(rateRef.current, state.rate, false, false);
      }
      callbacksRef.current.onNativeState(state);
    });
  }, [backend, acceptRate]);

  useEffect(() => {
    return () => {
      setNativePlayerCanvasActive(false);
      void nativePlayerRelease();
      void requestScreenOrientation("unspecified", false);
      if (audioCtxRef.current) {
        void audioCtxRef.current.close().catch(() => {});
        audioCtxRef.current = null;
        gainRef.current = null;
        sourceNodeAttached.current = null;
      }
    };
  }, []);

  useEffect(() => {
    if (backend !== "html5" || !mediaRef.current) return;
    const requested = rateRef.current;
    const actual = setHtmlPlaybackRate(mediaRef.current, requested);
    acceptRate(requested, actual, false, samePlaybackRate(requested, actual));
  }, [backend, mediaRef, mediaInfo?.url, acceptRate]);

  const changeRate = useCallback(async (requested: number) => {
    if (backend === "html5" && mediaRef.current) {
      const actual = setHtmlPlaybackRate(mediaRef.current, requested);
      acceptRate(requested, actual, true, samePlaybackRate(requested, actual));
      return;
    }
    if (backend !== "native") {
      callbacksRef.current.onRateFeedback(requested, rateRef.current, false);
      return;
    }
    const request = ++rateSequence.current;
    pendingRate.current = request;
    try {
      const result = await nativePlayerSetRate(requested);
      if (pendingRate.current !== request) return;
      const actual = validPlaybackRate(result?.rate) ? result.rate : rateRef.current;
      acceptRate(requested, actual, true, result?.ok === true && samePlaybackRate(requested, actual));
    } catch {
      if (pendingRate.current === request) callbacksRef.current.onRateFeedback(requested, rateRef.current, false);
    } finally {
      if (pendingRate.current === request) pendingRate.current = null;
    }
  }, [backend, mediaRef, acceptRate]);

  // Sync gain and fit after the media backend is ready.
  useEffect(() => {
    if (backend === "native") {
      void nativePlayerSetAudio(clampVolumeBoost(volumePct), muted).catch(() => {});
      return;
    }
    const el = mediaRef.current;
    if (!el) return;
    el.muted = muted;
    const clamped = clampVolumeBoost(volumePct);
    if (clamped <= 100) {
      el.volume = clamped / 100;
      if (gainRef.current) gainRef.current.gain.value = 1;
      return;
    }
    el.volume = 1;
    try {
      const Ctx = window.AudioContext
        || (window as unknown as { webkitAudioContext?: typeof AudioContext }).webkitAudioContext;
      if (Ctx && sourceNodeAttached.current !== el) {
        const ctx = audioCtxRef.current || new Ctx();
        const source = ctx.createMediaElementSource(el);
        const gain = ctx.createGain();
        source.connect(gain);
        gain.connect(ctx.destination);
        audioCtxRef.current = ctx;
        gainRef.current = gain;
        sourceNodeAttached.current = el;
      }
      if (audioCtxRef.current?.state === "suspended") void audioCtxRef.current.resume().catch(() => {});
      if (gainRef.current) gainRef.current.gain.value = clamped / 100;
    } catch {
      /* Fallback gracefully to standard 100% element volume. */
    }
  }, [backend, mediaRef, volumePct, muted, mediaInfo?.url]);

  useEffect(() => {
    if (backend === "native") {
      void nativePlayerSetFit(fit).catch(() => {});
    }
  }, [backend, fit]);

  const selectNativeTrack = useCallback(async (index: number): Promise<NativeMediaTrack[] | null> => {
    try {
      const updated = await nativePlayerSelectTrack(index);
      if (updated.length > 0) setNativeTracks(updated);
      else setNativeTracks(prev => {
        const picked = prev.find(t => t.index === index);
        if (!picked) return prev;
        return prev.map(t => (t.kind === picked.kind ? { ...t, selected: t.index === index } : t));
      });
      return updated;
    } catch {
      return null;
    }
  }, []);

  const setTemporaryRate = useCallback((nextRate: number | null) => {
    if (nextRate !== null) {
      if (holdPrevRateRef.current === null) holdPrevRateRef.current = rateRef.current;
      tempHoldRateRef.current = nextRate;
      if (backend === "html5" && mediaRef.current) {
        setHtmlPlaybackRate(mediaRef.current, nextRate);
      } else if (backend === "native") {
        void nativePlayerSetRate(nextRate).catch(() => {});
      }
      return;
    }
    if (holdPrevRateRef.current === null) {
      tempHoldRateRef.current = null;
      return;
    }
    const restore = holdPrevRateRef.current;
    holdPrevRateRef.current = null;
    tempHoldRateRef.current = null;
    if (backend === "html5" && mediaRef.current) {
      setHtmlPlaybackRate(mediaRef.current, restore);
    } else if (backend === "native") {
      void nativePlayerSetRate(restore).catch(() => {});
    }
  }, [backend, mediaRef]);

  return {
    backend, mediaInfo, videoDims, loadError, setLoadError, rate, changeRate, setTemporaryRate,
    subtitles, setSubtitles, nativeTracks, selectNativeTrack,
  };
}

export function useMobileSubtitles(
  taskId: string,
  shownTime: number,
  setSubtitles: React.Dispatch<React.SetStateAction<MobileSubtitleTrack[]>>,
  showToast: (text: string) => void,
) {
  const [activeSubId, setActiveSubId] = useState("");
  const [cues, setCues] = useState<SubtitleCue[]>([]);
  const [subOffset, setSubOffset] = useState(0);
  const [pickingLocalSubtitle, setPickingLocalSubtitle] = useState(false);
  const selection = useRef(0);
  const pickerOpen = useRef(false);
  const importedCount = useRef(0);

  useLayoutEffect(() => {
    setActiveSubId("");
    setCues([]);
    setSubOffset(0);
    return () => { selection.current++; };
  }, [taskId]);

  const activateSubtitle = useCallback((track: MobileSubtitleTrack, parsed: SubtitleCue[]) => {
    setActiveSubId(track.id);
    setCues(parsed);
    showToast(parsed.length ? viewText("player.subsLoaded", { track: track.name }) : viewText("player.subsInvalid"));
  }, [showToast]);

  const selectSubtitle = useCallback(async (track: MobileSubtitleTrack | null) => {
    const request = ++selection.current;
    if (!track) { setActiveSubId(""); setCues([]); showToast(viewText("player.subsDisabled")); return; }
    try {
      let text = track.content ?? "";
      if (!text && track.token) {
        const read = call<string>("subtitle_read", { token: track.token });
        text = await (track.url ? read.catch(() => "") : read);
      }
      if (!text && track.url) text = await fetch(track.url).then(r => r.text());
      if (selection.current !== request) return;
      activateSubtitle(track, parseAnySubtitles(text, track.ext));
    } catch { if (selection.current === request) showToast(viewText("player.subsReadFailed")); }
  }, [activateSubtitle, showToast]);

  const pickLocalSubtitle = useCallback(async () => {
    if (pickerOpen.current) return;
    pickerOpen.current = true;
    setPickingLocalSubtitle(true);
    const request = selection.current;
    try {
      const picked = await call<Pick<MobileSubtitleTrack, "name" | "ext"> & { content: string } | null>("pick_local_subtitle");
      if (!picked || selection.current !== request) return;
      const parsed = parseAnySubtitles(picked.content, picked.ext);
      if (!parsed.length) { showToast(viewText("player.subsInvalid")); return; }
      selection.current++;
      const track: MobileSubtitleTrack = { ...picked, id: `imported-${++importedCount.current}`, imported: true };
      setSubtitles(prev => [...prev, track]);
      activateSubtitle(track, parsed);
    } catch (error) {
      if (selection.current === request) showToast(error instanceof Error ? error.message : viewText("player.localSubsReadFailed"));
    } finally {
      pickerOpen.current = false;
      setPickingLocalSubtitle(false);
    }
  }, [activateSubtitle, setSubtitles, showToast]);

  const activeCue = useMemo(
    () => (cues.length ? getActiveCueText(cues, shownTime, subOffset) : ""),
    [cues, shownTime, subOffset],
  );

  return { activeSubId, subOffset, setSubOffset, activeCue, selectSubtitle, pickLocalSubtitle, pickingLocalSubtitle };
}
