import { useMediaText } from "../media-text";
import type { MediaText } from "../media-text";
import { Check } from "lucide-react";
import { SUBTITLE_COLOR_PRESETS } from "../../../src/components/player/player-ui-model";
import type { SubtitleStyleConfig } from "../../../src/types";
import { ToggleSwitch } from "../components/ToggleSwitch";
import { subtitleAppearanceStyle } from "./subtitle-appearance";

const COLOR_NAMES = {
  "#ffffff": "subtitle.white",
  "#fde047": "subtitle.yellow",
  "#60a5fa": "subtitle.blue",
  "#4ade80": "subtitle.green",
  "#f472b6": "subtitle.pink",
} as const;

export function SubtitleAppearance({ value, cue, onChange }: {
  value: SubtitleStyleConfig;
  cue: string;
  onChange: (value: SubtitleStyleConfig) => void;
}) {
  const patch = (delta: Partial<SubtitleStyleConfig>) => onChange({ ...value, ...delta });
  const viewText = useMediaText();
  return <section className="mpSubtitleAppearance" aria-label={viewText("subtitle.appearance")}>
    <div className="mpSubtitleSample" style={subtitleAppearanceStyle(value)}>
      <span className="mpCueText">{cue || viewText("subtitle.preview")}</span>
    </div>
    <div className="mpSubtitleStyleRow">
      <div className="mpSubtitleColors" role="group" aria-label={viewText("subtitle.color")}>
        {SUBTITLE_COLOR_PRESETS.map(({ color, label }) => <button key={color} type="button" aria-label={viewText("subtitle.colorNamed", { name: subtitleColorName(color, label, viewText) })}
          aria-pressed={value.color === color} style={{ background: color }} onClick={() => patch({ color })}>
          {value.color === color && <Check size={11} aria-hidden="true" />}
        </button>)}
      </div>
      <ToggleSwitch
        checked={value.bgOpacity > 0}
        label={viewText("subtitle.bgShort")}
        ariaLabel={viewText("subtitle.bg")}
        onChange={enabled => patch({ bgOpacity: enabled ? 0.5 : 0 })}
      />
    </div>
    <div className="mpSubtitleSliders">
      <label className="mpSubtitleRange">
        <span>{viewText("subtitle.sizeShort")} <output>{value.fontSize}px</output></span>
        <input className="mpSlider" aria-label={viewText("subtitle.size")} type="range" min={14} max={36} value={value.fontSize}
          onChange={e => patch({ fontSize: e.currentTarget.valueAsNumber })} />
      </label>
      <label className="mpSubtitleRange">
        <span>{viewText("subtitle.bottomShort")} <output>{value.bottomOffset}%</output></span>
        <input className="mpSlider" aria-label={viewText("subtitle.bottomMargin")} type="range" min={3} max={28} value={value.bottomOffset}
          onChange={e => patch({ bottomOffset: e.currentTarget.valueAsNumber })} />
      </label>
    </div>
  </section>;
}

function subtitleColorName(color: string, fallback: string, text: MediaText): string {
  return Object.prototype.hasOwnProperty.call(COLOR_NAMES, color)
    ? text(COLOR_NAMES[color as keyof typeof COLOR_NAMES]) : fallback;
}
