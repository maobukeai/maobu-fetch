import { useMediaText } from "../media-text";
import {
  ArrowLeft, Captions, Ellipsis, FastForward, ListVideo, Maximize, Maximize2,
  Minimize2, Pause, PictureInPicture2, Play, RotateCcw, RotateCw, SkipBack, SkipForward,
  Volume2, VolumeX,
} from "lucide-react";
import type { PlayerItem } from "./local-videos";
import { bytes } from "../model";
import { formatPlayerTime } from "../../../src/components/player/player-ui-model";
import { clampVolumeBoost } from "./player-storage";
import type { NativeFitMode } from "./native-player";
import type { PlayerDrawer } from "./PlayerDrawers";
import { mediaFileFolder } from "../task-media-file";

function compactRateText(rate: number): string {
  const rounded = Number(rate.toFixed(2));
  return Number.isInteger(rounded) ? `${rounded}.0×` : `${rounded}×`;
}

export function PlayerTopBar({
  current,
  currentIndex,
  queueLength,
  canOpenQueue,
  hasActiveSub,
  skipEnabled,
  isNativeHw,
  isLandscape,
  fit,
  onToggleFit,
  onEnterPip,
  onBack,
  onOpenDrawer,
}: {
  current: PlayerItem;
  currentIndex: number;
  queueLength: number;
  canOpenQueue: boolean;
  hasActiveSub: boolean;
  skipEnabled: boolean;
  isNativeHw?: boolean;
  isLandscape?: boolean;
  fit?: NativeFitMode;
  onToggleFit?: () => void;
  onEnterPip?: () => void;
  onBack: () => void;
  onOpenDrawer: (drawer: PlayerDrawer) => void;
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
        {!isLandscape && isNativeHw && onEnterPip && (
          <button type="button" className="mpBtn" aria-label={viewText("player.pip")} onClick={onEnterPip}>
            <PictureInPicture2 size={16} />
          </button>
        )}
        {!isLandscape && onToggleFit && (
          <button
            type="button"
            className="mpBtn"
            aria-label={fit === "cover" ? viewText("player.fitToScreen") : viewText("player.fillScreen")}
            aria-pressed={fit === "cover"}
            onClick={onToggleFit}
          >
            <Maximize size={16} />
          </button>
        )}
        {!isLandscape && (
          <button type="button" className="mpBtn" aria-label={viewText("player.subs")} aria-pressed={hasActiveSub} onClick={() => onOpenDrawer("subtitle")}>
            <Captions size={17} />
          </button>
        )}
        {!isLandscape && (
          <button type="button" className="mpBtn" aria-label={viewText("player.skip")} aria-pressed={skipEnabled} onClick={() => onOpenDrawer("skip")}>
            <FastForward size={17} />
          </button>
        )}
        {!isLandscape && canOpenQueue && (
          <button type="button" className="mpBtn" aria-label={viewText("player.playlist")} onClick={() => onOpenDrawer("playlist")}>
            <ListVideo size={17} />
          </button>
        )}
        <button type="button" className="mpBtn" aria-label={viewText("player.more")} onClick={() => onOpenDrawer("actions")}>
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
  isNativeHw,
  hasActiveSub,
  skipEnabled,
  fit,
  onToggleFit,
  onEnterPip,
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
  isNativeHw?: boolean;
  hasActiveSub: boolean;
  skipEnabled: boolean;
  fit: NativeFitMode;
  onToggleFit?: () => void;
  onEnterPip?: () => void;
  onOpenDrawer: (drawer: PlayerDrawer) => void;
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
  const seekBar = (
    <div className="mpRangeWrap">
      {draggingTime !== null && duration > 0 && (
        <span
          className="mpSeekTip"
          style={{ left: `${Math.max(10, Math.min(90, (draggingTime / duration) * 100))}%` }}
        >
          {formatPlayerTime(draggingTime)}
        </span>
      )}
      <input
        type="range"
        className="mpRange"
        aria-label={viewText("player.progress")}
        min={0}
        max={duration || 100}
        step={0.5}
        value={Math.min(shownTime, duration || 100)}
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
      {isLandscape ? (
        <div className="mpLandscapeRow">
          <div className="mpControlGroup">
            <button type="button" className="mpBtn mpPlayBtn" aria-label={playing ? viewText("player.pause") : viewText("player.play")} onClick={onTogglePlay}>
              {playing ? <Pause size={17} /> : <Play size={17} />}
            </button>
            {queueLength > 1 && (
              <button type="button" className="mpBtn" aria-label={viewText("player.prev")} onClick={() => onStep(-1)}>
                <SkipBack size={16} />
              </button>
            )}
            {queueLength > 1 && (
              <button type="button" className="mpBtn" aria-label={viewText("player.next")} onClick={() => onStep(1)}>
                <SkipForward size={16} />
              </button>
            )}
            <span className="mpTime">{formatPlayerTime(shownTime)} / {formatPlayerTime(duration)}</span>
            <span className="mpDivider" aria-hidden="true" />
          </div>

          <div className="mpLandscapeSeek">{seekBar}</div>

          <div className="mpControlGroup">
            <span className="mpDivider" aria-hidden="true" />
            <button type="button" className="mpBtn mpRateBtn" aria-label={viewText("player.speed")} onClick={onOpenSpeed}>
              {compactRateText(rate)}
            </button>
            <button
              type="button"
              className="mpBtn"
              aria-label={viewText("player.gain")}
              aria-pressed={volumeOpen || volumePct > 100}
              onClick={onToggleVolumeOpen}
            >
              {effectiveVol === 0 ? <VolumeX size={16} /> : <Volume2 size={16} />}
            </button>
            <button type="button" className="mpBtn" aria-label={viewText("player.subs")} aria-pressed={hasActiveSub} onClick={() => onOpenDrawer("subtitle")}>
              <Captions size={16} />
            </button>
            <button type="button" className="mpBtn" aria-label={viewText("player.skip")} aria-pressed={skipEnabled} onClick={() => onOpenDrawer("skip")}>
              <FastForward size={16} />
            </button>
            {onToggleFit && (
              <button type="button" className="mpBtn" aria-label={fit === "cover" ? viewText("player.fit") : viewText("player.fill")} aria-pressed={fit === "cover"} onClick={onToggleFit}>
                <Maximize size={15} />
              </button>
            )}
            {canOpenQueue && (
              <button type="button" className="mpBtn" aria-label={viewText("player.playlist")} onClick={() => onOpenDrawer("playlist")}>
                <ListVideo size={16} />
              </button>
            )}
            {isNativeHw && onEnterPip && (
              <button type="button" className="mpBtn" aria-label={viewText("player.pip")} onClick={onEnterPip}>
                <PictureInPicture2 size={16} />
              </button>
            )}
            <button type="button" className="mpBtn" aria-label={isFullscreen ? viewText("player.exitFullscreen") : viewText("player.fullscreen")} onClick={onToggleFullscreen}>
              {isFullscreen ? <Minimize2 size={16} /> : <Maximize2 size={16} />}
            </button>
          </div>
        </div>
      ) : (
        <>
          <div className="mpSeekWrap">
            <span className="mpTime">{formatPlayerTime(shownTime)}</span>
            {seekBar}
            <span className="mpTime mpTimeEnd">{formatPlayerTime(duration)}</span>
          </div>

          <div className="mpControlsRow">
            <button type="button" className="mpBtn mpRateBtn" aria-label={viewText("player.speed")} onClick={onOpenSpeed}>
              {compactRateText(rate)}
            </button>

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

            <div className="mpControlGroup">
              <button
                type="button"
                className="mpBtn"
                aria-label={viewText("player.gain")}
                aria-pressed={volumeOpen || volumePct > 100}
                onClick={onToggleVolumeOpen}
              >
                {effectiveVol === 0 ? <VolumeX size={17} /> : <Volume2 size={17} />}
              </button>
              <button type="button" className="mpBtn" aria-label={isFullscreen ? viewText("player.exitFullscreen") : viewText("player.fullscreen")} onClick={onToggleFullscreen}>
                {isFullscreen ? <Minimize2 size={17} /> : <Maximize2 size={17} />}
              </button>
            </div>
          </div>
        </>
      )}
    </footer>
  </>;
}
