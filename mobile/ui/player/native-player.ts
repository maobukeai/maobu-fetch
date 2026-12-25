import { call } from "../bridge";
import { normalizeNativeTracks, type NativeMediaTrack } from "./player-storage";

export type { NativeMediaTrack };
export type NativeFitMode = "contain" | "cover";
export type ScreenOrientationMode = "landscape" | "portrait" | "unspecified" | "auto";
export type DownloadPreview = { kind: "bt"; fileIndex: number } | { kind: "http" };

export interface NativePlayerLoadArgs {
  id: string;
  relative?: string;
  startMs?: number;
  rate?: number;
  volumePct?: number;
  muted?: boolean;
  fit?: NativeFitMode;
}

export interface NativePlayerLoadResult {
  ok: boolean;
  durationMs: number;
  width: number;
  height: number;
  backend?: string;
  remuxed?: boolean;
  rate?: number;
}

export interface NativePlayerStateEvent {
  playing?: boolean;
  currentMs?: number;
  durationMs?: number;
  width?: number;
  height?: number;
  seeking?: boolean;
  resuming?: boolean;
  buffering?: boolean;
  rate?: number;
  ended?: boolean;
  error?: string | null;
}

export interface OrientationChangedEvent {
  landscape: boolean;
}

export interface PipChangedEvent {
  active: boolean;
}

export const NATIVE_PLAYER_STATE_EVENT = "maobu-native-player-state";
export const ORIENTATION_CHANGED_EVENT = "maobu-orientation-changed";
export const PIP_CHANGED_EVENT = "maobu-pip-changed";

export function isNativePlayerBridgeAvailable(): boolean {
  return typeof window !== "undefined" && typeof window.Maobu?.request === "function";
}

export function isFlvFileName(fileName: string): boolean {
  return /\.flv$/i.test(fileName.trim());
}

export function setNativePlayerCanvasActive(active: boolean): void {
  if (typeof document === "undefined") return;
  document.documentElement.classList.toggle("native-player-active", active);
  document.body?.classList.toggle("native-player-active", active);
}

export function subscribeNativePlayerState(
  handler: (state: NativePlayerStateEvent) => void,
): () => void {
  if (typeof window === "undefined") return () => {};
  const listener = (event: Event) => {
    const detail = (event as CustomEvent<NativePlayerStateEvent>).detail;
    if (detail && typeof detail === "object") handler(detail);
  };
  window.addEventListener(NATIVE_PLAYER_STATE_EVENT, listener);
  return () => window.removeEventListener(NATIVE_PLAYER_STATE_EVENT, listener);
}

export function subscribeOrientationChanged(
  handler: (state: OrientationChangedEvent) => void,
): () => void {
  if (typeof window === "undefined") return () => {};
  const listener = (event: Event) => {
    const detail = (event as CustomEvent<OrientationChangedEvent>).detail;
    if (detail && typeof detail.landscape === "boolean") handler(detail);
  };
  window.addEventListener(ORIENTATION_CHANGED_EVENT, listener);
  return () => window.removeEventListener(ORIENTATION_CHANGED_EVENT, listener);
}

export function subscribePipChanged(
  handler: (state: PipChangedEvent) => void,
): () => void {
  if (typeof window === "undefined") return () => {};
  const listener = (event: Event) => {
    const detail = (event as CustomEvent<PipChangedEvent>).detail;
    if (detail && typeof detail.active === "boolean") handler(detail);
  };
  window.addEventListener(PIP_CHANGED_EVENT, listener);
  return () => window.removeEventListener(PIP_CHANGED_EVENT, listener);
}

export function nativePlayerEnterPip(): Promise<{ ok?: boolean; active?: boolean }> {
  return call<{ ok?: boolean; active?: boolean }>("native_player_enter_pip");
}

export async function nativePlayerTracks(): Promise<NativeMediaTrack[]> {
  try {
    const raw = await call<unknown>("native_player_tracks");
    return normalizeNativeTracks(raw);
  } catch {
    return [];
  }
}

export async function nativePlayerSelectTrack(index: number): Promise<NativeMediaTrack[]> {
  const raw = await call<unknown>("native_player_select_track", { index });
  return normalizeNativeTracks(raw);
}

export function requestScreenOrientation(mode: ScreenOrientationMode, fullscreen: boolean): Promise<unknown> {
  return call("screen_orientation", { mode, fullscreen, immersive: fullscreen }).catch(() => null);
}

export function nativePlayerLoad(args: NativePlayerLoadArgs, preview?: DownloadPreview): Promise<NativePlayerLoadResult> {
  if (preview?.kind === "bt") return call("native_player_load_bt", { ...args, fileIndex: preview.fileIndex });
  if (preview?.kind === "http") return call("native_player_load_http", args);
  return call("native_player_load", args);
}

export function nativePlayerLoadLocal(token: string, args: Omit<NativePlayerLoadArgs, "id">): Promise<NativePlayerLoadResult> {
  return call("native_player_load_local", { ...args, token });
}

export function nativePlayerPlay(): Promise<unknown> {
  return call("native_player_play");
}

export function nativePlayerPause(): Promise<unknown> {
  return call("native_player_pause");
}

export function nativePlayerSeek(ms: number): Promise<{ currentMs?: number }> {
  return call("native_player_seek", { ms: Math.max(0, Math.round(ms)) });
}

export function nativePlayerSetRate(rate: number): Promise<{ ok: boolean; rate: number }> {
  return call("native_player_set_rate", { rate });
}

export function nativePlayerSetAudio(volumePct: number, muted: boolean): Promise<unknown> {
  return call("native_player_set_audio", {
    volumePct: Math.max(0, Math.min(200, Math.round(volumePct))),
    muted,
  });
}

export function nativePlayerSetFit(fit: NativeFitMode): Promise<unknown> {
  return call("native_player_set_fit", { fit });
}

export function nativePlayerRelease(): Promise<unknown> {
  return call("native_player_release").catch(() => null);
}

export interface NativeAudioState {
  ok?: boolean;
  volumePct?: number;
  systemVolumePct?: number;
  maxSteps?: number;
  currentStep?: number;
  brightness?: number;
}

export function nativePlayerSetBrightness(value: number | null): Promise<{ ok?: boolean; brightness?: number } | null> {
  const numeric = value === null ? -1 : Math.max(0.02, Math.min(1, value));
  return call<{ ok?: boolean; brightness?: number }>("native_player_set_brightness", { value: numeric }).catch(() => null);
}

export function nativePlayerGetAudioState(): Promise<NativeAudioState | null> {
  return call<NativeAudioState>("native_player_get_audio_state").catch(() => null);
}

export function nativePlayerSetSystemVolume(volumePct: number): Promise<{ ok?: boolean; volumePct?: number; systemVolumePct?: number } | null> {
  return call<{ ok?: boolean; volumePct?: number; systemVolumePct?: number }>(
    "native_player_set_system_volume",
    { volumePct: Math.max(0, Math.min(200, Math.round(volumePct))) },
  ).catch(() => null);
}

export function nativePlayerSetPipAllowed(allowed: boolean): Promise<unknown> {
  return call("native_player_set_pip_allowed", { allowed }).catch(() => null);
}
