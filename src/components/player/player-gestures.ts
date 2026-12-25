export type WheelGestureAction =
  | { kind: "volume"; delta: number }
  | { kind: "seek"; seconds: number }
  | null;

export type DoubleClickZone = "rewind" | "fullscreen" | "forward";

export const HOLD_SPEED_DELAY_MS = 400;
export const HOLD_SPEED_MOVE_CANCEL_PX = 10;
export const DOUBLE_CLICK_SEEK_SECONDS = 10;

export function classifyWheelGesture(input: {
  deltaX: number;
  deltaY: number;
  shiftKey: boolean;
}): WheelGestureAction {
  const dx = Number.isFinite(input.deltaX) ? input.deltaX : 0;
  const dy = Number.isFinite(input.deltaY) ? input.deltaY : 0;

  if (input.shiftKey && Math.abs(dy) >= 1) {
    return { kind: "seek", seconds: dy > 0 ? 5 : -5 };
  }

  if (Math.abs(dx) > Math.abs(dy) * 1.2 && Math.abs(dx) >= 4) {
    return { kind: "seek", seconds: dx > 0 ? 5 : -5 };
  }

  if (Math.abs(dy) >= 1) {
    return { kind: "volume", delta: dy < 0 ? 0.05 : -0.05 };
  }

  return null;
}

export function snapVolumeDetent(prev: number, delta: number): number {
  const safePrev = Number.isFinite(prev) ? prev : 1;
  const raw = Math.max(0, Math.min(2.0, Math.round((safePrev + delta) * 100) / 100));
  if ((safePrev < 1 && raw > 1) || (safePrev > 1 && raw < 1)) {
    return 1.0;
  }
  return raw;
}

export function classifyDoubleClickZone(
  clientX: number,
  rectLeft: number,
  rectWidth: number,
): DoubleClickZone {
  if (!Number.isFinite(rectWidth) || rectWidth <= 0) return "fullscreen";
  const ratio = (clientX - rectLeft) / rectWidth;
  if (ratio < 0.25) return "rewind";
  if (ratio > 0.75) return "forward";
  return "fullscreen";
}

export function computeHoldSpeedTarget(baseRate: number): number {
  const safeRate = Number.isFinite(baseRate) && baseRate > 0 ? baseRate : 1;
  return safeRate >= 2.0 ? 3.0 : 2.0;
}

export function formatSeekDelta(deltaSeconds: number): string {
  if (!Number.isFinite(deltaSeconds)) return "+00:00";
  const rounded = Math.round(deltaSeconds);
  const sign = rounded >= 0 ? "+" : "-";
  const abs = Math.abs(rounded);
  const hours = Math.floor(abs / 3600);
  const mins = Math.floor((abs % 3600) / 60);
  const secs = abs % 60;
  const pad = (n: number) => String(n).padStart(2, "0");
  return hours > 0
    ? `${sign}${hours}:${pad(mins)}:${pad(secs)}`
    : `${sign}${pad(mins)}:${pad(secs)}`;
}
