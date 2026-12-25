import { clampPercentage } from "./player-chrome-visibility";

interface PlayerPeekProgressBarProps {
  visible: boolean;
  currentTime: number;
  bufferedEnd: number;
  duration: number;
  introEnabled: boolean;
  introStartSeconds: number;
  introSeconds: number;
  outroSeconds: number;
}

/**
 * Ultra-thin bottom-edge progress line shown in Scheme B ("peek" mode)
 * when the pointer moves across the middle/top of the frame without blocking subtitles.
 */
export function PlayerPeekProgressBar({
  visible,
  currentTime,
  bufferedEnd,
  duration,
  introEnabled,
  introStartSeconds,
  introSeconds,
  outroSeconds,
}: PlayerPeekProgressBarProps) {
  const safeDuration = duration > 0 ? duration : 0;
  const bufferedPct = safeDuration > 0 ? clampPercentage((bufferedEnd / safeDuration) * 100) : 0;
  const playedPct = safeDuration > 0 ? clampPercentage((currentTime / safeDuration) * 100) : 0;

  return (
    <div
      className={`maobu-player-peek-bar ${visible ? "is-visible" : ""}`}
      aria-hidden="true"
    >
      {introEnabled && safeDuration > 0 && introSeconds > 0 && (
        <div
          className="maobu-player-peek-intro-marker"
          style={{
            left: `${Math.min(95, (introStartSeconds / safeDuration) * 100)}%`,
            width: `${Math.min(50, (introSeconds / safeDuration) * 100)}%`,
          }}
        />
      )}
      {introEnabled && safeDuration > 0 && outroSeconds > 0 && (
        <div
          className="maobu-player-peek-outro-marker"
          style={{
            width: `${Math.min(50, (outroSeconds / safeDuration) * 100)}%`,
          }}
        />
      )}
      <div className="maobu-player-peek-buffered" style={{ width: `${bufferedPct}%` }} />
      <div className="maobu-player-peek-played" style={{ width: `${playedPct}%` }} />
    </div>
  );
}
