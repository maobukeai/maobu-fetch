import type { CSSProperties } from "react";
import type { SubtitleStyleConfig } from "../../../src/types";
import { SUBTITLE_COLOR_PRESETS } from "../../../src/components/player/player-ui-model";

const STORAGE_KEY = "maobu_mobile_subtitle_appearance_v1";
const DEFAULT_APPEARANCE: SubtitleStyleConfig = { fontSize: 15, color: "#ffffff", bgOpacity: 0.8, bottomOffset: 3 };

function bounded(value: unknown, min: number, max: number, fallback: number): number {
  return typeof value === "number" && Number.isFinite(value) ? Math.max(min, Math.min(max, value)) : fallback;
}

export function loadSubtitleAppearance(): SubtitleStyleConfig {
  try {
    const stored = JSON.parse(localStorage.getItem(STORAGE_KEY) ?? "null") as Partial<SubtitleStyleConfig> | null;
    if (!stored) return DEFAULT_APPEARANCE;
    return {
      fontSize: bounded(stored.fontSize, 14, 36, DEFAULT_APPEARANCE.fontSize),
      color: SUBTITLE_COLOR_PRESETS.find(item => item.color === stored.color)?.color ?? DEFAULT_APPEARANCE.color,
      bgOpacity: bounded(stored.bgOpacity, 0, 0.8, DEFAULT_APPEARANCE.bgOpacity),
      bottomOffset: bounded(stored.bottomOffset, 3, 28, DEFAULT_APPEARANCE.bottomOffset),
    };
  } catch {
    return DEFAULT_APPEARANCE;
  }
}

export function saveSubtitleAppearance(value: SubtitleStyleConfig): void {
  try { localStorage.setItem(STORAGE_KEY, JSON.stringify(value)); }
  catch { /* Playback still uses the current appearance. */ }
}

export function subtitleAppearanceStyle(value: SubtitleStyleConfig): CSSProperties {
  return {
    "--mp-cue-size": `${value.fontSize}px`,
    "--mp-cue-color": value.color,
    "--mp-cue-background": `rgba(8, 10, 14, ${value.bgOpacity})`,
    "--mp-cue-offset": `${value.bottomOffset}%`,
  } as CSSProperties;
}
