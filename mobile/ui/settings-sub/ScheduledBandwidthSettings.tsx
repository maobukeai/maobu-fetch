import { useSettingsText } from "../settings-text";
import type { ScheduledSpeedLimit } from "../../../src/types";
import { ToggleSwitch } from "../components/ToggleSwitch";

const DEFAULT_SCHEDULE: ScheduledSpeedLimit = {
  enabled: false,
  start_minutes: 9 * 60,
  end_minutes: 18 * 60,
  limit_kbps: 2048,
};

function timeValue(minutes: number): string {
  const hours = Math.floor(minutes / 60).toString().padStart(2, "0");
  return `${hours}:${(minutes % 60).toString().padStart(2, "0")}`;
}

export function ScheduledBandwidthSettings({ value, onChange }: {
  value?: ScheduledSpeedLimit | null;
  onChange: (next: ScheduledSpeedLimit) => void;
}) {
  const text = useSettingsText();
  const schedule = value ?? DEFAULT_SCHEDULE;
  const updateTime = (field: "start_minutes" | "end_minutes", clock: string) => {
    if (!clock) return;
    const [hours, minutes] = clock.split(":").map(Number);
    onChange({ ...schedule, [field]: hours * 60 + minutes });
  };
  return <div className="settingsScheduleWrap">
    <ToggleSwitch checked={schedule.enabled} label={text("scheduleSpeed")} onChange={enabled => onChange({ ...schedule, enabled })} />
    {schedule.enabled && <>
      <div className="pair">
        <label className="field">{text("scheduleStart")}<input type="time" aria-label={text("scheduleStart")} value={timeValue(schedule.start_minutes)}
          onChange={e => updateTime("start_minutes", e.currentTarget.value)} /></label>
        <label className="field">{text("scheduleEnd")}<input type="time" aria-label={text("scheduleEnd")} value={timeValue(schedule.end_minutes)}
          onChange={e => updateTime("end_minutes", e.currentTarget.value)} /></label>
      </div>
      <label className="field">{text("scheduleLimitUnit")}<input type="number" min={0} step={1} inputMode="numeric" aria-label={text("scheduleLimit")}
        value={schedule.limit_kbps} onChange={e => {
          const limit = Number(e.currentTarget.value);
          if (Number.isSafeInteger(limit) && limit >= 0) onChange({ ...schedule, limit_kbps: limit });
        }} />
        <small>{text("scheduleSpeedHint")}</small>
      </label>
    </>}
  </div>;
}
