export type PointerZone = "top" | "middle" | "bottom" | "outside";

export type DockMode = "hidden" | "peek" | "full";

export const CHROME_TIMINGS = {
  /** Brief grace period after leaving the bottom hot zone to prevent edge flicker. */
  dockLeaveDelayMs: 400,
  /** Brief grace period when playback starts or resumes without pointer on dock. */
  playStartGraceMs: 1200,
  /** Idle duration before the slim peek progress bar and top titlebar fade out. */
  peekIdleMs: 2200,
} as const;

export interface PlayerChromeInput {
  isPlaying: boolean;
  pointerZone: PointerZone;
  pointerActive: boolean;
  pointerInsideWindow: boolean;
  isOverDock: boolean;
  isOverTitlebar: boolean;
  isFocusInsideControls: boolean;
  isScrubbing: boolean;
  isPlaylistOpen: boolean;
  isAnyMenuOpen: boolean;
  holdOpen: boolean;
}

export interface PlayerChromeVisibility {
  dockMode: DockMode;
  showTitlebar: boolean;
  hideCursor: boolean;
}

export function clampPercentage(value: number): number {
  if (!Number.isFinite(value) || value <= 0) return 0;
  if (value >= 100) return 100;
  return value;
}

/**
 * Classifies pointer Y position into top / middle / bottom / outside hot zones.
 * Hot zones hug the actual dock & titlebar edges so hovering the central subtitle area
 * never triggers the full control panel.
 */
export function classifyPointerZone(
  clientY: number,
  rectTop: number,
  rectHeight: number,
  isMiniMode = false
): PointerZone {
  if (
    !Number.isFinite(clientY) ||
    !Number.isFinite(rectTop) ||
    !Number.isFinite(rectHeight) ||
    rectHeight <= 0
  ) {
    return "outside";
  }

  const y = clientY - rectTop;
  if (y < 0 || y > rectHeight) {
    return "outside";
  }

  const rawBottom = isMiniMode
    ? Math.min(96, Math.max(68, Math.round(rectHeight * 0.34)))
    : Math.min(116, Math.max(96, Math.round(rectHeight * 0.16)));
  const bottomHeight =
    rectHeight <= 180
      ? Math.min(rawBottom, Math.max(48, Math.round(rectHeight * 0.42)))
      : Math.min(rawBottom, Math.round(rectHeight * 0.45));

  const rawTop = isMiniMode
    ? Math.min(44, Math.max(32, Math.round(rectHeight * 0.22)))
    : Math.min(64, Math.max(44, Math.round(rectHeight * 0.12)));
  const topHeight =
    rectHeight <= 180
      ? Math.min(rawTop, Math.max(28, Math.round(rectHeight * 0.3)))
      : Math.min(rawTop, Math.round(rectHeight * 0.32));

  if (y >= rectHeight - bottomHeight) {
    return "bottom";
  }
  if (y <= topHeight) {
    return "top";
  }
  return "middle";
}

/**
 * Scheme B visibility resolver:
 * - Full dock expands only when hovered/focused/locked/paused-with-pointer-inside (or brief grace).
 * - Moving in the middle/top shows only the ultra-thin bottom peek progress line.
 * - Moving outside the player window hides both dock and titlebar (even when paused),
 *   unless a menu, playlist, scrubbing drag, or keyboard focus locks them open.
 */
export function resolvePlayerChromeVisibility(
  input: PlayerChromeInput
): PlayerChromeVisibility {
  const lockedOpen =
    input.isPlaylistOpen ||
    input.isAnyMenuOpen ||
    input.isScrubbing ||
    input.isFocusInsideControls;

  const hoverDock = input.isOverDock || input.pointerZone === "bottom";
  const hoverTop = input.isOverTitlebar || input.pointerZone === "top";
  const pausedWithPointer = !input.isPlaying && input.pointerInsideWindow;

  const showFullDock =
    lockedOpen || hoverDock || pausedWithPointer || input.holdOpen;

  const showTitlebar =
    lockedOpen ||
    pausedWithPointer ||
    input.holdOpen ||
    hoverDock ||
    input.isOverTitlebar ||
    (hoverTop && input.pointerActive);

  let dockMode: DockMode;
  if (showFullDock) {
    dockMode = "full";
  } else if (input.pointerActive && input.pointerInsideWindow) {
    dockMode = "peek";
  } else {
    dockMode = "hidden";
  }

  const hideCursor =
    input.isPlaying &&
    dockMode === "hidden" &&
    !showTitlebar &&
    input.pointerInsideWindow;

  return { dockMode, showTitlebar, hideCursor };
}
