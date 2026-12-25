import React, { useRef } from "react";
import { FastForward, RotateCcw, SkipForward } from "lucide-react";
import { formatDuration } from "../../../formatters";

interface SkipNoticeToastProps {
  type: "intro" | "outro" | null;
  seconds?: number;
  countdown?: number;
  countdownTotal?: number;
  onUndoIntro?: () => void;
  onSkipOutroNow?: () => void;
  onCancelOutroSkip?: () => void;
}

export const SkipNoticeToast: React.FC<SkipNoticeToastProps> = ({
  type,
  seconds = 0,
  countdown = 5,
  countdownTotal = 5,
  onUndoIntro,
  onSkipOutroNow,
  onCancelOutroSkip,
}) => {
  const outroInitialElapsedRef = useRef<number | null>(null);
  const safeTotal = Math.max(1, countdownTotal);
  const safeRemaining = Math.min(safeTotal, Math.max(0, countdown));
  if (type === "outro") {
    if (outroInitialElapsedRef.current === null) {
      outroInitialElapsedRef.current = Math.max(0, safeTotal - safeRemaining);
    }
  } else {
    outroInitialElapsedRef.current = null;
  }

  if (!type) return null;

  if (type === "intro") {
    return (
      <div className="maobu-player-skip-toast intro" role="status" aria-live="polite">
        <div className="maobu-player-skip-toast-content">
          <FastForward size={14} className="maobu-player-skip-icon" aria-hidden="true" />
          <span className="maobu-player-skip-text">
            已跳过片头 <strong>{formatDuration(seconds)}</strong>
          </span>
          {onUndoIntro && (
            <button
              type="button"
              onClick={onUndoIntro}
              className="maobu-player-skip-toast-btn undo"
              title="撤销跳过片头，返回开头 (Z)"
            >
              <RotateCcw size={12} aria-hidden="true" />
              <span>撤销 (Z)</span>
            </button>
          )}
        </div>
      </div>
    );
  }

  if (type === "outro") {
    const progress = Math.min(1, Math.max(0, (safeTotal - safeRemaining) / safeTotal));
    const initialElapsed = outroInitialElapsedRef.current ?? 0;
    const fillStyle = {
      "--maobu-next-duration": `${safeTotal}s`,
      "--maobu-next-delay": `-${initialElapsed}s`,
      "--maobu-next-progress": `${progress}`,
    } as React.CSSProperties;
    const label = `下一集 · ${safeRemaining}s`;

    return (
      <div className="maobu-player-skip-toast outro" role="status" aria-live="polite">
        <div className="maobu-player-next-group">
          {onSkipOutroNow ? (
            <button
              type="button"
              onClick={onSkipOutroNow}
              className="maobu-player-next-main"
              title="立即播放下一集"
            >
              <span className="maobu-player-next-content">
                <SkipForward size={14} fill="currentColor" aria-hidden="true" />
                <span>{label}</span>
              </span>
              <span className="maobu-player-next-fill" aria-hidden="true" style={fillStyle}>
                <span className="maobu-player-next-content">
                  <SkipForward size={14} fill="currentColor" />
                  <span>{label}</span>
                </span>
              </span>
            </button>
          ) : (
            <div className="maobu-player-next-main is-static">
              <span className="maobu-player-next-content">
                <SkipForward size={14} fill="currentColor" aria-hidden="true" />
                <span>{label}</span>
              </span>
              <span className="maobu-player-next-fill" aria-hidden="true" style={fillStyle}>
                <span className="maobu-player-next-content">
                  <SkipForward size={14} fill="currentColor" />
                  <span>{label}</span>
                </span>
              </span>
            </div>
          )}
          {onCancelOutroSkip && (
            <button
              type="button"
              onClick={onCancelOutroSkip}
              className="maobu-player-next-cancel"
              title="取消自动切集 (Esc)"
              aria-label="取消自动切集 (Esc)"
            >
              <span>取消</span>
            </button>
          )}
        </div>
      </div>
    );
  }

  return null;
};
