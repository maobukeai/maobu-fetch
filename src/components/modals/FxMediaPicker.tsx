import { Select } from "../Select";
import type { FxMediaGroup, FxSelection } from "../../fxembed";

export function FxMediaPicker({ groups, selected, onChange }: {
  groups: FxMediaGroup[];
  selected: FxSelection;
  onChange: (value: FxSelection) => void;
}) {
  return <div className="fx-media-picker">{groups.map(group => {
    const value = selected[group.index] || "";
    const label = group.image ? `图片 ${group.index}` : `视频 ${group.index}`;
    const change = (id: string) => onChange({ ...selected, [group.index]: id });
    return <div className="fx-media-row" key={group.index}>
      {groups.length > 1 && <label><input type="checkbox" checked={!!value}
        onChange={e => change(e.target.checked ? group.formats[0].id : "")} />{label}</label>}
      {group.image ? (groups.length === 1 && <span>原图</span>) :
        <Select value={value || group.formats[0].id} disabled={!value} onChange={change}
          ariaLabel={groups.length === 1 ? "视频画质" : `${label}画质`}
          options={group.formats.map((f, i) => ({ value: f.id,
            label: i === 0 && group.formats.length > 1 && (f.height || f.bitrate_kbps) ? `最高 · ${f.label}` : f.label }))}
          style={{ flex: 1, minWidth: 0 }} />}
    </div>;
  })}</div>;
}
