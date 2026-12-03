import type { CSSProperties } from "react";
import { useMediaText } from "../media-text";
import {
  ArrowLeft, Captions, Ellipsis, FastForward, ListVideo, Lock, Maximize2,
  Minimize2, Pause, PictureInPicture2, Play, Repeat, RotateCcw, RotateCw, SkipBack, SkipForward,
  Unlock, Volume2, VolumeX, X,
} from "lucide-react";
import type { PlayerItem } from "./local-videos";
import { bytes } from "../model";
import { formatPlayerTime } from "../../../src/components/player/player-ui-model";
import { clampVolumeBoost } from "./player-storage";
import type { NativeFitMode } from "./native-player";
import type { PlayerDrawer } from "./PlayerDrawers";
import { mediaFileFolder } from "../task-media-file";

export type PopoverOrigin = "dock" | "rail" | "top";

function compactRateText(rate: number): string {
  const rounded = Number(rate.toFixed(2));
  return Number.isInteger(rounded) ? `${rounded}.0×` : `${rounded}×`;
}

export function PlayerTopBar({
  current,
  currentIndex,
  queueLength,
  isNativeHw,
  activeDrawer,
  onEnterPip,
  onBack,
  onOpenDrawer,
}: {
  current: PlayerItem;
  currentIndex: number;
  queueLength: number;
  isNativeHw?: boolean;
  activeDrawer?: PlayerDrawer;
  onEnterPip?: () => void;
  onBack: () => void;
  onOpenDrawer: (drawer: PlayerDrawer, origin?: PopoverOrigin) => void;
}) {
  const viewText = useMediaText();
  const size = current.total_bytes || current.downloaded_bytes;
  const folder = mediaFileFolder(current.fileRelative);
  return (
    <header className="mpTopBar">
      <button type="button" className="mpBtn" aria-label={viewText("player.back")} onClick={onBack}>
        <ArrowLeft size={19} />
      </button>
      <div className="mpTitle">
        <strong title={current.fileRelative || current.file_name}>{current.file_name}</strong>
        <small>
          {folder && <span className="mpTitleFolder" title={folder}>{folder}</span>}
          {size > 0 && <span>{bytes(size)}</span>}
          {queueLength > 1 && <span>{currentIndex + 1}/{queueLength}</span>}
          {isNativeHw && <span className="mpHwBadge">{viewText("player.native")}</span>}
        </small>
      </div>
      <div className="mpTopActions">
        {isNativeHw && onEnterPip && (
          <button type="button" className="mpBtn" aria-label={viewText("player.pip")} onClick={onEnterPip}>
            <PictureInPicture2 size={16} />
          </button>
        )}
        <button
          type="button"
          className={`mpBtn${activeDrawer === "actions" ? " isPopOpen" : ""}`}
          data-mp-trigger="actions"
          aria-label={viewText("player.more")}
          onClick={() => onOpenDrawer("actions", "top")}
        >
          <Ellipsis size={19} />
        </button>
      </div>
    </header>
  );
}

const VOLUME_PRESETS = [100, 150, 200] as const;

export function PlayerBottomBar({
  shownTime,
  draggingTime,
  duration,
  playing,
  rate,
  queueLength,
  canOpenQueue,
  muted,
  volumePct,
  volumeOpen,
  isFullscreen,
  isLandscape,
  hasActiveSub,
  skipEnabled,
  fit,
  loopA = null,
  loopB = null,
  activeDrawer,
  drawerOrigin = "dock",
  onToggleFit,
  onToggleAbLoop,
  onClearAbLoop,
  onOpenDrawer,
  onStartDrag,
  onDragTime,
  onCommitTime,
  onCancelDrag,
  onOpenSpeed,
  onStep,
  onSeekBy,
  onTogglePlay,
  onToggleMute,
  onToggleVolumeOpen,
  onToggleFullscreen,
  onVolumeChange,
}: {
  shownTime: number;
  draggingTime: number | null;
  duration: number;
  playing: boolean;
  rate: number;
  queueLength: number;
  canOpenQueue: boolean;
  muted: boolean;
  volumePct: number;
  volumeOpen: boolean;
  isFullscreen: boolean;
  isLandscape: boolean;
  hasActiveSub: boolean;
  skipEnabled: boolean;
  fit: NativeFitMode;
  loopA?: number | null;
  loopB?: number | null;
  activeDrawer?: PlayerDrawer;
  drawerOrigin?: PopoverOrigin;
  onToggleFit?: () => void;
  onToggleAbLoop?: () => void;
  onClearAbLoop?: () => void;
  onOpenDrawer: (drawer: PlayerDrawer, origin?: PopoverOrigin) => void;
  onStartDrag: () => void;
  onDragTime: (time: number) => void;
  onCommitTime: (time: number) => void;
  onCancelDrag: () => void;
  onOpenSpeed: () => void;
  onStep: (dir: -1 | 1) => void;
  onSeekBy: (delta: number) => void;
  onTogglePlay: () => void;
  onToggleMute: () => void;
  onToggleVolumeOpen: () => void;
  onToggleFullscreen: () => void;
  onVolumeChange: (pct: number) => void;
}) {
  const viewText = useMediaText();
  const effectiveVol = muted ? 0 : volumePct;
  const seekPct = duration > 0 ? Math.max(0, Math.min(100, (Math.min(shownTime, duration) / duration) * 100)) : 0;
  const loopAPct = loopA !== null && duration > 0 ? Math.max(0, Math.min(100, (loopA / duration) * 100)) : null;
  const loopBPct = loopB !== null && duration > 0 ? Math.max(0, Math.min(100, (loopB / duration) * 100)) : null;
  const abState: "idle" | "pending" | "active" = loopA === null ? "idle" : loopB === null ? "pending" : "active";
  const pillCls = (key: Exclude<PlayerDrawer, null>, active = false) =>
    `mpPill${active ? " isActive" : ""}${activeDrawer === key && drawerOrigin === "dock" ? " isPopOpen" : ""}`;

  const seekBar = (
    <div className={`mpRangeWrap${draggingTime !== null ? " isDragging" : ""}`}>
      {draggingTime !== null && duration > 0 && (
        <span
          className="mpSeekTip"
          style={{ left: `${Math.max(10, Math.min(90, (draggingTime / duration) * 100))}%` }}
        >
          {formatPlayerTime(draggingTime)}
        </span>
      )}
      {loopAPct !== null && loopBPct !== null && (
        <span
          className="mpLoopRange"
          aria-hidden="true"
          style={{ left: `${loopAPct}%`, width: `${Math.max(1, loopBPct - loopAPct)}%` }}
        />
      )}
      {loopAPct !== null && (
        <span className="mpLoopMarker isA" aria-hidden="true" style={{ left: `${loopAPct}%` }} />
      )}
      {loopBPct !== null && (
        <span className="mpLoopMarker isB" aria-hidden="true" style={{ left: `${loopBPct}%` }} />
      )}
      <input
        type="range"
        className="mpRange"
        aria-label={viewText("player.progress")}
        min={0}
        max={duration || 100}
        step={0.5}
        value={Math.min(shownTime, duration || 100)}
        style={{ "--mp-pct": `${seekPct}%` } as CSSProperties}
        onChange={event => onDragTime(Number(event.target.value))}
        onPointerDown={event => {
          if (event.button !== 0) return;
          event.currentTarget.setPointerCapture(event.pointerId);
          onStartDrag();
        }}
        onPointerUp={event => { if (event.button === 0) onCommitTime(Number(event.currentTarget.value)); }}
        onPointerCancel={onCancelDrag}
        onBlur={onCancelDrag}
        onKeyUp={event => { if (draggingTime !== null) onCommitTime(Number(event.currentTarget.value)); }}
      />
    </div>
  );

  const optionPills = (
    <>
      <button
        type="button"
        className={`${pillCls("speed")} mpRateBtn`}
        data-mp-trigger="speed"
        aria-label={viewText("player.speed")}
        onClick={onOpenSpeed}
      >
        {compactRateText(rate)}
      </button>
      <button
        type="button"
        className={pillCls("subtitle", hasActiveSub)}
        data-mp-trigger="subtitle"
        aria-label={viewText("player.subs")}
        aria-pressed={hasActiveSub}
        onClick={() => onOpenDrawer("subtitle", "dock")}
      >
        <Captions size={14} />
        <span>{viewText("player.subs")}</span>
      </button>
      <button
        type="button"
        className={pillCls("skip", skipEnabled)}
        data-mp-trigger="skip"
        aria-label={viewText("player.skip")}
        aria-pressed={skipEnabled}
        onClick={() => onOpenDrawer("skip", "dock")}
      >
        <FastForward size={14} />
        <span>{viewText("player.skipShort")}</span>
      </button>
      {onToggleAbLoop && (
        <button
          type="button"
          className={`mpPill mpAbPill${abState === "active" ? " isActive isAbActive" : abState === "pending" ? " isAbPending" : ""}`}
          aria-label={viewText(
            abState === "idle" ? "player.abSetALabel" : abState === "pending" ? "player.abSetBLabel" : "player.abClearLabel"
          )}
          aria-pressed={abState === "active" ? true : abState === "pending" ? "mixed" : false}
          disabled={duration <= 0}
          onClick={onToggleAbLoop}
        >
          <Repeat size={13} />
          <span>{viewText(abState === "pending" ? "player.abPending" : "player.abShort")}</span>
        </button>
      )}
      <button
        type="button"
        className={`mpPill${volumePct > 100 && !muted ? " isActive" : ""}${volumeOpen ? " isPopOpen" : ""}`}
        data-mp-trigger="volume"
        aria-label={viewText("player.gain")}
        aria-pressed={volumeOpen || volumePct > 100}
        onClick={onToggleVolumeOpen}
      >
        {effectiveVol === 0 ? <VolumeX size={14} /> : <Volume2 size={14} />}
        <span>{effectiveVol}%</span>
      </button>
      {canOpenQueue && (
        <button
          type="button"
          className={pillCls("playlist")}
          data-mp-trigger="playlist"
          aria-label={viewText("player.playlist")}
          onClick={() => onOpenDrawer("playlist", "dock")}
        >
          <ListVideo size={14} />
          <span>{viewText("drawer.playlistTab")}</span>
        </button>
      )}
    </>
  );

  return <>
    {volumeOpen && (
      <div className="mpVolPopover" role="region" aria-label={viewText("player.volume")} onClick={event => event.stopPropagation()}>
        <div className="mpVolHead">
          <span>{viewText("player.hwVolume")}</span>
          <span className="mpVolBadge">{effectiveVol}%</span>
        </div>
        <div className="mpVolSliderRow">
          <button type="button" className="mpBtn" aria-label={muted ? viewText("player.unmute") : viewText("player.mute")} onClick={onToggleMute}>
            {effectiveVol === 0 ? <VolumeX size={17} /> : <Volume2 size={17} />}
          </button>
          <input
            type="range"
            aria-label={viewText("player.volume")}
            min={0}
            max={200}
            step={5}
            value={effectiveVol}
            onChange={event => onVolumeChange(clampVolumeBoost(Number(event.target.value)))}
          />
        </div>
        <div className="mpVolPresets">
          {VOLUME_PRESETS.map(preset => (
            <button
              key={preset}
              type="button"
              aria-pressed={!muted && volumePct === preset}
              onClick={() => onVolumeChange(preset)}
            >
              {preset}%
            </button>
          ))}
        </div>
      </div>
    )}

    <footer className="mpDock" onClick={event => event.stopPropagation()}>
      {loopA !== null && draggingTime === null && (
        <div className={`mpAbBadge${loopB !== null ? " isActive" : " isPending"}`} role="status">
          <Repeat size={12} aria-hidden="true" />
          <span className="mpAbBadgeText">
            {loopB !== null
              ? viewText("player.abBadgeActive", { a: formatPlayerTime(loopA), b: formatPlayerTime(loopB) })
              : viewText("player.abBadgePending", { a: formatPlayerTime(loopA) })}
          </span>
          {onClearAbLoop && (
            <button
              type="button"
              className="mpAbBadgeClear"
              aria-label={viewText("player.abClearLabel")}
              onClick={onClearAbLoop}
            >
              <X size={12} />
            </button>
          )}
        </div>
      )}
      <div className="mpSeekWrap">
        <span className="mpTime">{formatPlayerTime(shownTime)}</span>
        {seekBar}
        <span className="mpTime mpTimeEnd">{formatPlayerTime(duration)}</span>
      </div>

      {isLandscape ? (
        <div className="mpLandscapeRow">
          <div className="mpControlGroup">
            {queueLength > 1 && (
              <button type="button" className="mpBtn" aria-label={viewText("player.prev")} onClick={() => onStep(-1)}>
                <SkipBack size={16} />
              </button>
            )}
            <button type="button" className="mpBtn" aria-label={viewText("player.rewind10")} onClick={() => onSeekBy(-10)}>
              <RotateCcw size={16} />
            </button>
            <button type="button" className="mpBtn mpPlayBtn" aria-label={playing ? viewText("player.pause") : viewText("player.play")} onClick={onTogglePlay}>
              {playing ? <Pause size={17} /> : <Play size={17} />}
            </button>
            <button type="button" className="mpBtn" aria-label={viewText("player.forward10")} onClick={() => onSeekBy(10)}>
              <RotateCw size={16} />
            </button>
            {queueLength > 1 && (
              <button type="button" className="mpBtn" aria-label={viewText("player.next")} onClick={() => onStep(1)}>
                <SkipForward size={16} />
              </button>
            )}
          </div>

          <div className="mpControlGroup mpPillGroup">
            {optionPills}
            <span className="mpDivider" aria-hidden="true" />
            {onToggleFit && (
              <button
                type="button"
                className={`mpPill${fit === "cover" ? " isActive" : ""}`}
                aria-label={fit === "cover" ? viewText("player.fit") : viewText("player.fill")}
                aria-pressed={fit === "cover"}
                onClick={onToggleFit}
              >
                <span>{fit === "cover" ? viewText("player.fitShort") : viewText("player.fillShort")}</span>
              </button>
            )}
            <button
              type="button"
              className="mpPill mpIconPill"
              aria-label={isFullscreen ? viewText("player.exitFullscreen") : viewText("player.fullscreen")}
              onClick={onToggleFullscreen}
            >
              {isFullscreen ? <Minimize2 size={14} /> : <Maximize2 size={14} />}
            </button>
          </div>
        </div>
      ) : (
        <>
          <div className="mpControlsRow">
            {onToggleFit ? (
              <button
                type="button"
                className={`mpPill${fit === "cover" ? " isActive" : ""}`}
                aria-label={fit === "cover" ? viewText("player.fitToScreen") : viewText("player.fillScreen")}
                aria-pressed={fit === "cover"}
                onClick={onToggleFit}
              >
                <span>{fit === "cover" ? viewText("player.fitShort") : viewText("player.fillShort")}</span>
              </button>
            ) : (
              <span className="mpRowSpacer" aria-hidden="true" />
            )}

            <div className="mpControlGroup">
              <button type="button" className="mpBtn" aria-label={viewText("player.rewind10")} onClick={() => onSeekBy(-10)}>
                <RotateCcw size={17} />
              </button>
              <button type="button" className="mpBtn mpPlayBtn" aria-label={playing ? viewText("player.pause") : viewText("player.play")} onClick={onTogglePlay}>
                {playing ? <Pause size={18} /> : <Play size={18} />}
              </button>
              <button type="button" className="mpBtn" aria-label={viewText("player.forward10")} onClick={() => onSeekBy(10)}>
                <RotateCw size={17} />
              </button>
            </div>

            <button
              type="button"
              className="mpPill"
              aria-label={isFullscreen ? viewText("player.exitFullscreen") : viewText("player.fullscreen")}
              onClick={onToggleFullscreen}
            >
              {isFullscreen ? <Minimize2 size={14} /> : <Maximize2 size={14} />}
              <span>{isFullscreen ? viewText("player.exitShort") : viewText("player.landscapeShort")}</span>
            </button>
          </div>

          <div className="mpToolPills">{optionPills}</div>
        </>
      )}
    </footer>
  </>;
}

export function PlayerRightRail({
  hasActiveSub,
  canOpenQueue,
  activeDrawer,
  drawerOrigin = "dock",
  screenLocked,
  onOpenDrawer,
  onToggleLock,
}: {
  hasActiveSub: boolean;
  canOpenQueue: boolean;
  activeDrawer?: PlayerDrawer;
  drawerOrigin?: PopoverOrigin;
  screenLocked: boolean;
  onOpenDrawer: (drawer: PlayerDrawer, origin?: PopoverOrigin) => void;
  onToggleLock: () => void;
}) {
  const viewText = useMediaText();
  if (screenLocked) {
    return (
      <aside className="mpRightRail isLocked" onClick={event => event.stopPropagation()}>
        <button
          type="button"
          className="mpBtn isPopOpen"
          aria-label={viewText("player.unlockScreen")}
          aria-pressed={true}
          onClick={onToggleLock}
        >
          <Unlock size={16} />
        </button>
      </aside>
    );
  }
  const railOpen = (key: Exclude<PlayerDrawer, null>) => activeDrawer === key && drawerOrigin === "rail";
  return (
    <aside className="mpRightRail" onClick={event => event.stopPropagation()}>
      <button
        type="button"
        className={`mpBtn${railOpen("subtitle") ? " isPopOpen" : ""}`}
        aria-label={viewText("player.subs")}
        aria-pressed={hasActiveSub}
        onClick={() => onOpenDrawer("subtitle", "rail")}
      >
        <Captions size={16} />
      </button>
      {canOpenQueue && (
        <button
          type="button"
          className={`mpBtn${railOpen("playlist") ? " isPopOpen" : ""}`}
          aria-label={viewText("player.playlist")}
          onClick={() => onOpenDrawer("playlist", "rail")}
        >
          <ListVideo size={16} />
        </button>
      )}
      <button
        type="button"
        className="mpBtn"
        aria-label={viewText("player.lockScreen")}
        onClick={onToggleLock}
      >
        <Lock size={16} />
      </button>
    </aside>
  );
}
