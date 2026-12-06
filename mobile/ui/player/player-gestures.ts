import { mediaText as viewText } from "../media-text";
import { useCallback, useEffect, useRef, useState } from "react";
import { formatPlayerTime } from "../../../src/components/player/player-ui-model";
import { clampVolumeBoost } from "./player-storage";

export type StageGestureMode = "seek" | "brightness" | "volume" | null;

export interface StageGestureHud {
  mode: Exclude<StageGestureMode, null>;
  label: string;
}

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

export function clampBrightness(percent: number): number {
  if (!Number.isFinite(percent)) return 100;
  return Math.max(25, Math.min(100, Math.round(percent)));
}

export function usePlayerStageGestures(params: {
  stageRef: React.RefObject<HTMLDivElement | null>;
  disabled: boolean;
  currentTime: number;
  duration: number;
  brightness: number;
  volumePct: number;
  muted: boolean;
  onDraggingTime: (value: number | null) => void;
  onCommitSeek: (targetSec: number) => void;
  onBrightnessChange: (next: number) => void;
  onVolumeChange: (next: number) => void;
  onTogglePlay: () => void;
  onToggleControls: () => void;
}) {
  const [gestureHud, setGestureHud] = useState<StageGestureHud | null>(null);
  const tapTimer = useRef<number | undefined>(undefined);
  const lastTouchEndAt = useRef(0);
  const stateRef = useRef({
    startX: 0, startY: 0, mode: null as StageGestureMode,
    baseTime: 0, baseBright: 100, baseVol: 100, seekTarget: null as number | null,
    lastTapAt: 0, moved: false,
  });

  useEffect(() => () => window.clearTimeout(tapTimer.current), []);

  const onTouchStart = useCallback((event: React.TouchEvent<HTMLDivElement>) => {
    if (params.disabled || event.touches.length !== 1) return;
    const t = event.touches[0];
    const g = stateRef.current;
    g.startX = t.clientX; g.startY = t.clientY; g.mode = null; g.moved = false;
    g.baseTime = params.currentTime; g.baseBright = params.brightness;
    g.baseVol = params.muted ? 0 : params.volumePct; g.seekTarget = null;
  }, [params.disabled, params.currentTime, params.brightness, params.muted, params.volumePct]);

  const onTouchMove = useCallback((event: React.TouchEvent<HTMLDivElement>) => {
    if (params.disabled || event.touches.length !== 1) return;
    const t = event.touches[0];
    const g = stateRef.current;
    const dx = t.clientX - g.startX;
    const dy = t.clientY - g.startY;
    const rect = params.stageRef.current?.getBoundingClientRect();
    const w = rect?.width || 360;
    const h = rect?.height || 640;
    if (!g.mode) {
      g.mode = classifyStageGesture(dx, dy, g.startX - (rect?.left || 0), w);
      if (!g.mode) return;
    }
    g.moved = true;
    if (g.mode === "seek" && params.duration > 0) {
      const target = computeGestureSeekTarget(g.baseTime, dx, w, params.duration);
      g.seekTarget = target;
      params.onDraggingTime(target);
      setGestureHud({ mode: "seek", label: `${formatPlayerTime(target)} / ${formatPlayerTime(params.duration)}` });
    } else if (g.mode === "brightness") {
      const next = clampBrightness(computeGestureLevel(g.baseBright, dy, h, 25, 100));
      params.onBrightnessChange(next);
      setGestureHud({ mode: "brightness", label: viewText("player.brightnessHud", { value: next }) });
    } else if (g.mode === "volume") {
      const next = clampVolumeBoost(computeGestureLevel(g.baseVol, dy, h, 0, 200));
      params.onVolumeChange(next);
      setGestureHud({ mode: "volume", label: viewText("player.volumeHud", { value: next }) });
    }
  }, [params]);

  const onTouchEnd = useCallback(() => {
    if (params.disabled) return;
    lastTouchEndAt.current = Date.now();
    const g = stateRef.current;
    if (g.moved) {
      if (g.mode === "seek" && g.seekTarget !== null) params.onCommitSeek(g.seekTarget);
      params.onDraggingTime(null);
      setGestureHud(null);
      g.mode = null; g.seekTarget = null; g.moved = false;
      return;
    }
    const now = Date.now();
    if (now - g.lastTapAt < 260) {
      window.clearTimeout(tapTimer.current);
      g.lastTapAt = 0;
      params.onTogglePlay();
    } else {
      g.lastTapAt = now;
      window.clearTimeout(tapTimer.current);
      tapTimer.current = window.setTimeout(() => params.onToggleControls(), 240);
    }
  }, [params]);

  const onTouchCancel = useCallback(() => {
    lastTouchEndAt.current = Date.now();
    const g = stateRef.current;
    const wasSeeking = g.mode === "seek";
    g.mode = null;
    g.seekTarget = null;
    g.moved = false;
    g.lastTapAt = 0;
    window.clearTimeout(tapTimer.current);
    if (wasSeeking) params.onDraggingTime(null);
    setGestureHud(null);
  }, [params]);

  const onClick = useCallback(() => {
    if (params.disabled) {
      params.onToggleControls();
      return;
    }
    if (Date.now() - lastTouchEndAt.current < 500) return;
    if (!stateRef.current.moved) params.onToggleControls();
  }, [params]);

  return { gestureHud, onTouchStart, onTouchMove, onTouchEnd, onTouchCancel, onClick };
}
