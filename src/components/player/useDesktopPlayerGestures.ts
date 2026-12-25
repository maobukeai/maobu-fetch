import { useCallback, useEffect, useRef, useState } from "react";
import {
  HOLD_SPEED_DELAY_MS,
  HOLD_SPEED_MOVE_CANCEL_PX,
  classifyWheelGesture,
  computeHoldSpeedTarget,
} from "./player-gestures";

type HoldSource = "pointer" | "key";

interface UseDesktopPlayerGesturesOptions {
  stageRef: React.RefObject<HTMLDivElement | null>;
  videoRef: React.RefObject<HTMLVideoElement | null>;
  playbackRate: number;
  isPlaying: boolean;
  isOverlayBlocking: boolean;
  onAdjustVolume: (delta: number) => void;
  onSeekRelative: (seconds: number) => void;
  onActivity: () => void;
}

const INTERACTIVE_SELECTOR =
  ".maobu-player-popup-menu, .maobu-player-playlist-drawer, [data-player-menu-trigger], .maobu-player-skip-toast, button, a, input, select, textarea";

export function useDesktopPlayerGestures({
  stageRef,
  videoRef,
  playbackRate,
  isPlaying,
  isOverlayBlocking,
  onAdjustVolume,
  onSeekRelative,
  onActivity,
}: UseDesktopPlayerGesturesOptions) {
  const [holdSpeedRate, setHoldSpeedRate] = useState<number | null>(null);
  const timerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const activeRef = useRef(false);
  const sourceRef = useRef<HoldSource | null>(null);
  const prevRateRef = useRef(1.0);
  const pointerOriginRef = useRef<{ x: number; y: number } | null>(null);
  const suppressClickRef = useRef(false);
  const suppressClickTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const arrowPendingTapRef = useRef(false);
  const lastHorizSeekAtRef = useRef(0);

  const callbacksRef = useRef({
    playbackRate,
    isPlaying,
    isOverlayBlocking,
    onAdjustVolume,
    onSeekRelative,
    onActivity,
  });
  callbacksRef.current = {
    playbackRate,
    isPlaying,
    isOverlayBlocking,
    onAdjustVolume,
    onSeekRelative,
    onActivity,
  };

  const clearHoldTimer = useCallback(() => {
    if (timerRef.current) {
      clearTimeout(timerRef.current);
      timerRef.current = null;
    }
  }, []);

  const markSuppressNextClick = useCallback(() => {
    suppressClickRef.current = true;
    if (suppressClickTimerRef.current) clearTimeout(suppressClickTimerRef.current);
    suppressClickTimerRef.current = setTimeout(() => {
      suppressClickRef.current = false;
      suppressClickTimerRef.current = null;
    }, 350);
  }, []);

  const consumeSuppressedClick = useCallback(() => {
    if (!suppressClickRef.current) return false;
    suppressClickRef.current = false;
    if (suppressClickTimerRef.current) {
      clearTimeout(suppressClickTimerRef.current);
      suppressClickTimerRef.current = null;
    }
    return true;
  }, []);

  const stopHoldSpeed = useCallback(
    (source?: HoldSource) => {
      if (source && sourceRef.current && sourceRef.current !== source) return;
      clearHoldTimer();
      pointerOriginRef.current = null;
      if (source === "key") {
        arrowPendingTapRef.current = false;
      }
      if (!activeRef.current) {
        if (!source || sourceRef.current === source) sourceRef.current = null;
        return;
      }
      const restoreRate = prevRateRef.current;
      activeRef.current = false;
      sourceRef.current = null;
      setHoldSpeedRate(null);
      if (videoRef.current) {
        videoRef.current.playbackRate = restoreRate;
      }
    },
    [clearHoldTimer, videoRef],
  );

  const startHoldSpeed = useCallback(
    (source: HoldSource) => {
      const video = videoRef.current;
      if (!video || video.paused || !callbacksRef.current.isPlaying) return;
      clearHoldTimer();
      sourceRef.current = source;
      timerRef.current = setTimeout(() => {
        timerRef.current = null;
        const currentVideo = videoRef.current;
        if (!currentVideo || currentVideo.paused) {
          sourceRef.current = null;
          arrowPendingTapRef.current = false;
          return;
        }
        const baseRate = callbacksRef.current.playbackRate;
        const targetRate = computeHoldSpeedTarget(baseRate);
        prevRateRef.current = baseRate;
        activeRef.current = true;
        arrowPendingTapRef.current = false;
        currentVideo.playbackRate = targetRate;
        setHoldSpeedRate(targetRate);
        if (source === "pointer") {
          markSuppressNextClick();
        }
        callbacksRef.current.onActivity();
      }, HOLD_SPEED_DELAY_MS);
    },
    [clearHoldTimer, markSuppressNextClick, videoRef],
  );

  const handleStagePointerDown = useCallback(
    (event: React.PointerEvent<HTMLDivElement>) => {
      if (event.button !== 0 || callbacksRef.current.isOverlayBlocking) return;
      const target = event.target as HTMLElement | null;
      if (target?.closest(INTERACTIVE_SELECTOR)) return;
      pointerOriginRef.current = { x: event.clientX, y: event.clientY };
      startHoldSpeed("pointer");
    },
    [startHoldSpeed],
  );

  const handleStagePointerMove = useCallback(
    (event: React.PointerEvent<HTMLDivElement>) => {
      if (!pointerOriginRef.current || activeRef.current) return;
      const dx = event.clientX - pointerOriginRef.current.x;
      const dy = event.clientY - pointerOriginRef.current.y;
      if (Math.hypot(dx, dy) > HOLD_SPEED_MOVE_CANCEL_PX) {
        pointerOriginRef.current = null;
        if (sourceRef.current === "pointer") {
          clearHoldTimer();
          sourceRef.current = null;
        }
      }
    },
    [clearHoldTimer],
  );

  const handleArrowRightKeyDown = useCallback(
    (event: KeyboardEvent) => {
      if (event.repeat) return;
      const video = videoRef.current;
      if (!video || video.paused || !callbacksRef.current.isPlaying) {
        callbacksRef.current.onSeekRelative(5);
        return;
      }
      arrowPendingTapRef.current = true;
      startHoldSpeed("key");
    },
    [startHoldSpeed, videoRef],
  );

  useEffect(() => {
    const stage = stageRef.current;
    if (!stage) return;

    const handleWheel = (event: WheelEvent) => {
      const target = event.target as HTMLElement | null;
      if (target?.closest(INTERACTIVE_SELECTOR)) return;
      const gesture = classifyWheelGesture({
        deltaX: event.deltaX,
        deltaY: event.deltaY,
        shiftKey: event.shiftKey,
      });
      if (!gesture) return;
      event.preventDefault();
      if (gesture.kind === "volume") {
        callbacksRef.current.onAdjustVolume(gesture.delta);
        return;
      }
      const isHorizontalSwipe = !event.shiftKey && Math.abs(event.deltaX) > Math.abs(event.deltaY) * 1.2;
      if (isHorizontalSwipe) {
        const now = Date.now();
        if (now - lastHorizSeekAtRef.current < 90) return;
        lastHorizSeekAtRef.current = now;
      }
      callbacksRef.current.onSeekRelative(gesture.seconds);
    };

    stage.addEventListener("wheel", handleWheel, { passive: false });
    return () => stage.removeEventListener("wheel", handleWheel);
  }, [stageRef]);

  useEffect(() => {
    const onPointerRelease = () => stopHoldSpeed("pointer");
    const onKeyUp = (event: KeyboardEvent) => {
      if (event.key !== "ArrowRight") return;
      if (activeRef.current && sourceRef.current === "key") {
        stopHoldSpeed("key");
      } else if (arrowPendingTapRef.current) {
        clearHoldTimer();
        arrowPendingTapRef.current = false;
        sourceRef.current = null;
        callbacksRef.current.onSeekRelative(5);
      }
    };
    const onBlur = () => stopHoldSpeed();
    const onVisibility = () => {
      if (document.hidden) stopHoldSpeed();
    };

    window.addEventListener("pointerup", onPointerRelease);
    window.addEventListener("pointercancel", onPointerRelease);
    window.addEventListener("keyup", onKeyUp);
    window.addEventListener("blur", onBlur);
    document.addEventListener("visibilitychange", onVisibility);
    return () => {
      window.removeEventListener("pointerup", onPointerRelease);
      window.removeEventListener("pointercancel", onPointerRelease);
      window.removeEventListener("keyup", onKeyUp);
      window.removeEventListener("blur", onBlur);
      document.removeEventListener("visibilitychange", onVisibility);
      if (suppressClickTimerRef.current) clearTimeout(suppressClickTimerRef.current);
      stopHoldSpeed();
    };
  }, [clearHoldTimer, stopHoldSpeed]);

  return {
    holdSpeedRate,
    stopHoldSpeed,
    consumeSuppressedClick,
    handleStagePointerDown,
    handleStagePointerMove,
    handleArrowRightKeyDown,
  };
}
