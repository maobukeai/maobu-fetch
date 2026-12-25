import { mediaText as viewText } from "../media-text";
import { useEffect, useRef, useState } from "react";
import { formatPlayerTime } from "../../../src/components/player/player-ui-model";
import { formatSeekDelta } from "../../../src/components/player/player-gestures";
import { clampVolumeBoost } from "./player-storage";

export type StageGestureMode = "seek" | "brightness" | "volume" | "speed" | null;

export interface StageGestureHud {
  mode: Exclude<StageGestureMode, null>;
  label: string;
  deltaLabel?: string;
  hintLabel?: string;
  direction?: "forward" | "backward";
  progress?: number;
  boost?: boolean;
  canceled?: boolean;
}

const EDGE_SIDE_EXCLUSION_PX = 24;
const EDGE_TOP_BOTTOM_EXCLUSION_PX = 32;
const HOLD_SPEED_DELAY_MS = 400;
const HOLD_SPEED_MOVE_CANCEL_PX = 12;
const SEEK_CANCEL_DY_PX = 64;

export function isEdgeExcluded(
  localX: number,
  localY: number,
  width: number,
  height: number,
  sidePx = EDGE_SIDE_EXCLUSION_PX,
  topBottomPx = EDGE_TOP_BOTTOM_EXCLUSION_PX,
): boolean {
  if (width <= sidePx * 2 || height <= topBottomPx * 2) return false;
  return (
    localX < sidePx
    || localX > width - sidePx
    || localY < topBottomPx
    || localY > height - topBottomPx
  );
}

export function shouldCancelSeek(dy: number, threshold = SEEK_CANCEL_DY_PX): boolean {
  return dy < -threshold;
}

export function pickHoldSpeedRate(baseRate: number, dx: number): number {
  const safeBase = Number.isFinite(baseRate) && baseRate > 0 ? baseRate : 1;
  if (dx <= -36) return 1.5;
  if (dx >= 36) return 3;
  return safeBase >= 2 ? 3 : 2;
}

function snapVolumePctDetent(prev: number, next: number): number {
  if ((prev < 100 && next > 100) || (prev > 100 && next < 100)) return 100;
  return next;
}

function vibratePulse(ms: number): void {
  try {
    navigator.vibrate?.(ms);
  } catch { /* Vibration API is optional on WebView/desktop. */ }
}

export { formatSeekDelta };

export function classifyStageGesture(
  dx: number,
  dy: number,
  startX: number,
  stageWidth: number,
  threshold = 14,
): StageGestureMode {
  if (Math.hypot(dx, dy) < threshold) return null;
  if (Math.abs(dx) >= Math.abs(dy) * 1.15) return "seek";
  return startX < Math.max(1, stageWidth) / 2 ? "brightness" : "volume";
}

export function computeGestureSeekTarget(
  baseSec: number,
  dx: number,
  stageWidth: number,
  duration: number,
): number {
  if (!Number.isFinite(duration) || duration <= 0) return 0;
  const span = Math.min(120, Math.max(30, duration * 0.35));
  const delta = (dx / Math.max(160, stageWidth)) * span;
  return Math.max(0, Math.min(duration, baseSec + delta));
}

export function computeGestureLevel(
  baseValue: number,
  dy: number,
  stageHeight: number,
  min: number,
  max: number,
): number {
  const ratio = -dy / Math.max(180, stageHeight * 0.65);
  return Math.max(min, Math.min(max, Math.round(baseValue + ratio * (max - min))));
}

export function clampBrightness(percent: number, minPercent = 25): number {
  if (!Number.isFinite(percent)) return 100;
  return Math.max(minPercent, Math.min(100, Math.round(percent)));
}

export interface PlayerStageGestureParams {
  stageRef: React.RefObject<HTMLDivElement | null>;
  disabled: boolean;
  currentTime: number;
  duration: number;
  brightness: number;
  minBrightness?: number;
  volumePct: number;
  muted: boolean;
  playbackRate?: number;
  playing?: boolean;
  onDraggingTime: (value: number | null) => void;
  onCommitSeek: (targetSec: number) => void;
  onBrightnessChange: (next: number) => void;
  onVolumeChange: (next: number) => void;
  onHoldSpeedChange?: (rate: number | null) => void;
  onTogglePlay: () => void;
  onToggleControls: () => void;
}

export function usePlayerStageGestures(params: PlayerStageGestureParams) {
  const [gestureHud, setGestureHud] = useState<StageGestureHud | null>(null);
  const paramsRef = useRef(params);
  paramsRef.current = params;

  const tapTimer = useRef<number | undefined>(undefined);
  const holdTimer = useRef<number | undefined>(undefined);
  const lastTouchEndAt = useRef(0);
  const stateRef = useRef({
    startX: 0, startY: 0, mode: null as StageGestureMode,
    baseTime: 0, baseBright: 100, baseVol: 100,
    seekTarget: null as number | null, seekCanceled: false,
    holdBaseRate: 1, holdRate: 2,
    edgeBlocked: false,
    lastTapAt: 0, moved: false,
  });

  useEffect(() => {
    const stage = paramsRef.current.stageRef.current;
    if (!stage) return;

    const clearHold = () => {
      window.clearTimeout(holdTimer.current);
      holdTimer.current = undefined;
    };

    const releaseHoldSpeed = () => {
      clearHold();
      const g = stateRef.current;
      if (g.mode === "speed") {
        paramsRef.current.onHoldSpeedChange?.(null);
      }
    };

    const resetGestureState = (clearSeekDrag: boolean) => {
      const g = stateRef.current;
      if (clearSeekDrag && g.mode === "seek") paramsRef.current.onDraggingTime(null);
      releaseHoldSpeed();
      g.mode = null;
      g.seekTarget = null;
      g.seekCanceled = false;
      g.moved = false;
      g.edgeBlocked = false;
      setGestureHud(null);
    };

    const handleTouchStart = (event: TouchEvent) => {
      const p = paramsRef.current;
      window.clearTimeout(tapTimer.current);
      clearHold();
      const g = stateRef.current;
      if (p.disabled || event.touches.length !== 1) {
        resetGestureState(true);
        return;
      }
      const t = event.touches[0];
      const rect = stage.getBoundingClientRect();
      const localX = t.clientX - rect.left;
      const localY = t.clientY - rect.top;
      g.edgeBlocked = isEdgeExcluded(localX, localY, rect.width, rect.height);
      g.startX = t.clientX;
      g.startY = t.clientY;
      g.mode = null;
      g.moved = false;
      g.baseTime = p.currentTime;
      g.baseBright = p.brightness;
      g.baseVol = p.muted ? 0 : p.volumePct;
      g.seekTarget = null;
      g.seekCanceled = false;

      if (!g.edgeBlocked && p.playing && p.onHoldSpeedChange) {
        g.holdBaseRate = p.playbackRate ?? 1;
        holdTimer.current = window.setTimeout(() => {
          holdTimer.current = undefined;
          const live = paramsRef.current;
          if (live.disabled || !live.playing) return;
          const nextRate = pickHoldSpeedRate(g.holdBaseRate, 0);
          g.mode = "speed";
          g.moved = true;
          g.holdRate = nextRate;
          vibratePulse(15);
          live.onHoldSpeedChange?.(nextRate);
          setGestureHud({
            mode: "speed",
            label: viewText("player.holdSpeedHud", { rate: nextRate }),
          });
        }, HOLD_SPEED_DELAY_MS);
      }
    };

    const handleTouchMove = (event: TouchEvent) => {
      const p = paramsRef.current;
      const g = stateRef.current;
      if (p.disabled || g.edgeBlocked) return;
      if (event.touches.length !== 1) {
        resetGestureState(true);
        return;
      }
      const t = event.touches[0];
      const dx = t.clientX - g.startX;
      const dy = t.clientY - g.startY;
      const rect = stage.getBoundingClientRect();
      const w = rect.width || 360;
      const h = rect.height || 640;

      if (g.mode === "speed") {
        event.preventDefault();
        const nextRate = pickHoldSpeedRate(g.holdBaseRate, dx);
        if (nextRate !== g.holdRate) {
          g.holdRate = nextRate;
          vibratePulse(8);
          p.onHoldSpeedChange?.(nextRate);
          setGestureHud({
            mode: "speed",
            label: viewText("player.holdSpeedHud", { rate: nextRate }),
          });
        }
        return;
      }

      if (!g.mode) {
        if (Math.hypot(dx, dy) > HOLD_SPEED_MOVE_CANCEL_PX) clearHold();
        g.mode = classifyStageGesture(dx, dy, g.startX - rect.left, w);
        if (!g.mode) return;
      }
      clearHold();
      g.moved = true;
      event.preventDefault();

      if (g.mode === "seek" && p.duration > 0) {
        const canceled = shouldCancelSeek(dy);
        const target = computeGestureSeekTarget(g.baseTime, dx, w, p.duration);
        g.seekCanceled = canceled;
        g.seekTarget = target;
        p.onDraggingTime(canceled ? null : target);
        setGestureHud({
          mode: "seek",
          label: `${formatPlayerTime(target)} / ${formatPlayerTime(p.duration)}`,
          deltaLabel: canceled ? viewText("player.seekCanceled") : formatSeekDelta(target - g.baseTime),
          hintLabel: canceled ? undefined : viewText("player.seekCancelHint"),
          direction: target < g.baseTime ? "backward" : "forward",
          canceled,
        });
      } else if (g.mode === "brightness") {
        const minBright = p.minBrightness ?? 25;
        const next = clampBrightness(computeGestureLevel(g.baseBright, dy, h, minBright, 100), minBright);
        p.onBrightnessChange(next);
        setGestureHud({
          mode: "brightness",
          label: viewText("player.brightnessHud", { value: next }),
          progress: next,
        });
      } else if (g.mode === "volume") {
        const rawNext = clampVolumeBoost(computeGestureLevel(g.baseVol, dy, h, 0, 200));
        const next = snapVolumePctDetent(g.baseVol, rawNext);
        const boost = next > 100;
        p.onVolumeChange(next);
        setGestureHud({
          mode: "volume",
          label: viewText(boost ? "player.volumeBoostHud" : "player.volumeHud", { value: next }),
          progress: Math.min(100, next),
          boost,
        });
      }
    };

    const handleTouchEnd = () => {
      const p = paramsRef.current;
      clearHold();
      if (p.disabled) return;
      lastTouchEndAt.current = Date.now();
      const g = stateRef.current;
      if (g.mode === "speed") {
        p.onHoldSpeedChange?.(null);
        g.mode = null; g.moved = false; g.edgeBlocked = false;
        setGestureHud(null);
        return;
      }
      if (g.moved) {
        if (g.mode === "seek" && g.seekTarget !== null && !g.seekCanceled) {
          p.onCommitSeek(g.seekTarget);
        }
        p.onDraggingTime(null);
        setGestureHud(null);
        g.mode = null; g.seekTarget = null; g.seekCanceled = false; g.moved = false; g.edgeBlocked = false;
        return;
      }
      if (g.edgeBlocked) {
        g.edgeBlocked = false;
        return;
      }
      const now = Date.now();
      if (now - g.lastTapAt < 260) {
        window.clearTimeout(tapTimer.current);
        g.lastTapAt = 0;
        p.onTogglePlay();
      } else {
        g.lastTapAt = now;
        window.clearTimeout(tapTimer.current);
        tapTimer.current = window.setTimeout(() => paramsRef.current.onToggleControls(), 240);
      }
    };

    const handleTouchCancel = () => {
      lastTouchEndAt.current = Date.now();
      window.clearTimeout(tapTimer.current);
      stateRef.current.lastTapAt = 0;
      resetGestureState(true);
    };

    const handleVisibilityOrBlur = () => {
      if (document.hidden || !document.hasFocus()) resetGestureState(true);
    };

    stage.addEventListener("touchstart", handleTouchStart, { passive: true });
    stage.addEventListener("touchmove", handleTouchMove, { passive: false });
    stage.addEventListener("touchend", handleTouchEnd, { passive: true });
    stage.addEventListener("touchcancel", handleTouchCancel, { passive: true });
    window.addEventListener("blur", handleVisibilityOrBlur);
    document.addEventListener("visibilitychange", handleVisibilityOrBlur);

    return () => {
      window.clearTimeout(tapTimer.current);
      resetGestureState(false);
      stage.removeEventListener("touchstart", handleTouchStart);
      stage.removeEventListener("touchmove", handleTouchMove);
      stage.removeEventListener("touchend", handleTouchEnd);
      stage.removeEventListener("touchcancel", handleTouchCancel);
      window.removeEventListener("blur", handleVisibilityOrBlur);
      document.removeEventListener("visibilitychange", handleVisibilityOrBlur);
    };
  }, [params.stageRef]);

  const onClick = () => {
    const p = paramsRef.current;
    if (p.disabled) {
      p.onToggleControls();
      return;
    }
    if (Date.now() - lastTouchEndAt.current < 500) return;
    if (!stateRef.current.moved) p.onToggleControls();
  };

  return { gestureHud, onClick };
}
