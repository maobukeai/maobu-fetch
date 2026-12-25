import { useMediaText } from "../media-text";
import { ExternalLink, FastForward, FileAudio, Sun, Volume2 } from "lucide-react";
import type { PreviewInfo } from "../bridge";
import { isLocalVideo, type PlayerItem } from "./local-videos";
import { bytes, previewKind } from "../model";
import { isFlvFileName, type NativeFitMode } from "./native-player";
import type { StageGestureHud } from "./player-gestures";
import type { SubtitleStyleConfig } from "../../../src/types";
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
      {gestureHud?.mode === "speed" && (
        <div className="mpHoldSpeedPill" role="status">
          <FastForward size={14} />
          <span>{gestureHud.label}</span>
        </div>
      )}
      {gestureHud && gestureHud.mode !== "speed" && (
        <div className={`mpGestureHud${gestureHud.canceled ? " isCanceled" : ""}`} role="status">
          <div className="mpGestureHudRow">
            {gestureHud.mode === "seek" ? <FastForward size={16} />
              : gestureHud.mode === "brightness" ? <Sun size={16} /> : <Volume2 size={16} />}
            <span>{gestureHud.label}</span>
            {gestureHud.deltaLabel && (
              <em className={`mpGestureDelta${gestureHud.canceled ? " isCanceled" : ""}`}>{gestureHud.deltaLabel}</em>
            )}
          </div>
          {typeof gestureHud.progress === "number" && (
            <div className="mpGestureMeter">
              <div
                className={`mpGestureMeterFill${gestureHud.boost ? " isBoost" : ""}`}
                style={{ width: `${Math.max(0, Math.min(100, gestureHud.progress))}%` }}
              />
            </div>
          )}
          {gestureHud.hintLabel && <small className="mpGestureHint">{gestureHud.hintLabel}</small>}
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
