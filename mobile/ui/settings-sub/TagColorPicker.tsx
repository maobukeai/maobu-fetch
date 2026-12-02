import { useSettingsText } from "../settings-text";
import "./tag-settings.css";

const TAG_COLORS = ["#0866be", "#177a48", "#9a5b04", "#a63028", "#6f42c1", "#0e7490"];
export const DEFAULT_TAG_COLOR = TAG_COLORS[0];

export function TagColorPicker({ color, disabled, onChange }: {
  color: string;
  disabled: boolean;
  onChange: (next: string) => void;
}) {
  const text = useSettingsText();
  return <div className="colorRow tagColorOptions" role="group" aria-label={text("tagColors")}>
    {TAG_COLORS.map(value => {
      const selected = color.toLowerCase() === value;
      return <button key={value} type="button" className={"colorSwatch" + (selected ? " active" : "")}
        aria-label={text("color", { color: value })} aria-pressed={selected} style={{ backgroundColor: value }}
        disabled={disabled} onClick={() => onChange(value)} />;
    })}
    <input type="color" aria-label={text("customTagColor")} title={text("customTagColor")} value={color} disabled={disabled}
      onChange={e => onChange(e.currentTarget.value)} />
  </div>;
}
