import { useMediaText } from "../media-text";
import { ExternalLink, FastForward, FileAudio, Rewind, Sun, Volume1, Volume2, VolumeX } from "lucide-react";
import type { PreviewInfo } from "../bridge";
import { isLocalVideo, type PlayerItem } from "./local-videos";
import { bytes, previewKind } from "../model";
import { isFlvFileName, type NativeFitMode } from "./native-player";
import type { StageGestureHud } from "./player-gestures";
import type { SubtitleStyleConfig } from "../../../src/types";
import { useTransientPresence } from "../../../src/components/player/useTransientPresence";
import { subtitleAppearanceStyle } from "./subtitle-appearance";

export interface PlayerStageProps {
  stageRef: React.RefObject<HTMLDivElement | null>;
  mediaRef: React.MutableRefObject<HTMLVideoElement | HTMLAudioElement | null>;
  current: PlayerItem;
  isNative: boolean;
  mediaInfo: PreviewInfo | null;
  fit: NativeFitMode;
  brightness: number;
  usingNativeBrightness?: boolean;
  toast: string;
  toastAboveDock: boolean;
  gestureHud: StageGestureHud | null;
  loadError: string;
  activeCue: string;
  subtitleAppearance: SubtitleStyleConfig;
  onClick: () => void;
  onDoubleClick: () => void;
  onLoadedMetadata: () => void;
  onTimeUpdate: (currentSec: number) => void;
  onPlay: () => void;
  onPause: () => void;
  onWaiting: () => void;
  onEnded: () => void;
  onError: (message: string) => void;
  onOpenExternal?: () => void;
}

export function PlayerStage({
  stageRef,
  mediaRef,
  current,
  isNative,
  mediaInfo,
  fit,
  brightness,
  usingNativeBrightness = false,
  toast,
  toastAboveDock,
  gestureHud,
  loadError,
  activeCue,
  subtitleAppearance,
  onClick,
  onDoubleClick,
  onLoadedMetadata,
  onTimeUpdate,
  onPlay,
  onPause,
  onWaiting,
  onEnded,
  onError,
  onOpenExternal,
}: PlayerStageProps) {
  const viewText = useMediaText();
  const nativeAudio = isNative && !isLocalVideo(current) && previewKind(current.file_name) === "audio";
  const speedPresence = useTransientPresence(gestureHud?.mode === "speed" ? gestureHud : null, 160);
  const hudPresence = useTransientPresence(gestureHud && gestureHud.mode !== "speed" ? gestureHud : null, 180);
  const activeSpeed = speedPresence.shown;
  const activeHud = hudPresence.shown;

  function renderHudIcon(hud: StageGestureHud) {
    if (hud.mode === "seek") {
      return hud.direction === "backward" ? <Rewind size={20} /> : <FastForward size={20} />;
    }
    if (hud.mode === "brightness") return <Sun size={20} />;
    if (hud.progress === 0) return <VolumeX size={20} />;
    return (hud.progress ?? 100) <= 50 ? <Volume1 size={20} /> : <Volume2 size={20} />;
  }

  return (
    <div
      ref={stageRef}
      className="mpStage"
      onClick={onClick}
      onDoubleClick={onDoubleClick}
    >
      {!usingNativeBrightness && brightness < 100 && (
        <div className="mpDimmer" style={{ opacity: ((100 - brightness) / 100) * 0.72 }} />
      )}
      {toast && <div className={toastAboveDock ? "mpToast aboveDock" : "mpToast"} role="status">{toast}</div>}
      {activeSpeed && (
        <div className={`mpHoldSpeedPill${speedPresence.leaving ? " isLeaving" : ""}`} role="status">
          <FastForward size={16} />
          <span>{activeSpeed.label}</span>
        </div>
      )}
      {activeHud && (
        <div
          className={`mpGestureHud${activeHud.canceled ? " isCanceled" : ""}${activeHud.boost ? " isBoost" : ""}${activeHud.mode === "volume" && activeHud.progress === 0 ? " isMuted" : ""}${hudPresence.leaving ? " isLeaving" : ""}`}
          role="status"
        >
          <div className="mpGestureHudRow">
            {renderHudIcon(activeHud)}
            <span>{activeHud.label}</span>
            {activeHud.deltaLabel && (
              <em className={`mpGestureDelta${activeHud.canceled ? " isCanceled" : ""}`}>{activeHud.deltaLabel}</em>
            )}
          </div>
          {typeof activeHud.progress === "number" && (
            <div className="mpGestureMeter">
              <div
                className={`mpGestureMeterFill${activeHud.boost ? " isBoost" : ""}`}
                style={{ width: `${Math.max(0, Math.min(100, activeHud.progress))}%` }}
              />
            </div>
          )}
          {activeHud.hintLabel && <small className="mpGestureHint">{activeHud.hintLabel}</small>}
        </div>
      )}
      {loadError ? (
        <div className="mpFallback" onClick={event => event.stopPropagation()}>
          <p>{loadError}</p>
          {onOpenExternal && (
            <button type="button" className="primary" onClick={onOpenExternal}>
              <ExternalLink size={16} />{viewText("player.systemOpen")}
            </button>
          )}
        </div>
      ) : nativeAudio || mediaInfo?.kind === "audio" ? (
        <div className="mpAudioStage" onClick={event => event.stopPropagation()}>
          <div className="mpAudioDisc"><FileAudio size={38} /></div>
          <strong>{current.file_name}</strong>
          {mediaInfo ? <small>{bytes(mediaInfo.size)} · {mediaInfo.mime}</small>
            : current.total_bytes > 0 && <small>{bytes(current.total_bytes)}</small>}
          {!nativeAudio && mediaInfo && <audio
            ref={el => { mediaRef.current = el; }}
            src={mediaInfo.url}
            preload="metadata"
            onLoadedMetadata={onLoadedMetadata}
            onTimeUpdate={() => { if (mediaRef.current) onTimeUpdate(mediaRef.current.currentTime); }}
            onPlaying={onPlay}
            onPause={onPause}
            onWaiting={onWaiting}
            onEnded={onEnded}
            onError={() => onError(viewText("player.audioDecodeFailed"))}
          />}
        </div>
      ) : isNative ? null : mediaInfo ? (
        <video
          ref={el => { mediaRef.current = el; }}
          className={`mpVideo${fit === "cover" ? " fitCover" : ""}`}
          src={mediaInfo.url}
          playsInline
          preload="metadata"
          onLoadedMetadata={onLoadedMetadata}
          onTimeUpdate={() => { if (mediaRef.current) onTimeUpdate(mediaRef.current.currentTime); }}
          onPlaying={onPlay}
          onPause={onPause}
          onWaiting={onWaiting}
          onEnded={onEnded}
          onError={event => {
            const code = event.currentTarget.error?.code;
            const ext = current.file_name.split(".").pop()?.toUpperCase() || viewText("player.videoFallback");
            onError(
              code === 3 || code === 4
                ? viewText("player.codecUnavailable", { format: ext })
                : viewText("player.videoDecodeFailed"),
            );
          }}
        />
      ) : (
        <div className="mpFallback">
          <p>{isFlvFileName(current.file_name) ? viewText("player.flvLoading") : viewText("player.loading")}</p>
        </div>
      )}
      {activeCue && <div className="mpSubtitle" style={subtitleAppearanceStyle(subtitleAppearance)}>
        <span className="mpCueText">{activeCue}</span>
      </div>}
    </div>
  );
}
