import { useSettingsText } from "../settings-text";
import { Archive } from "lucide-react";
import { MAX_HISTORY_DAYS, MAX_VISIBLE_COMPLETED, type CompletedHistoryPolicy } from "../completed-history";
import { ToggleSwitch } from "../components/ToggleSwitch";
import { formatArchiveSummary } from "../settings-workbench";

export function CompletedHistorySettings({ policy, onChange }: {
  policy: CompletedHistoryPolicy;
  onChange: (next: CompletedHistoryPolicy) => void;
}) {
  const text = useSettingsText();
  const archiveBadge = formatArchiveSummary(policy, text);
  return <details className="settingsFold"><summary data-summary={archiveBadge.text} data-summary-tone={archiveBadge.tone}><Archive size={14} aria-hidden="true" /><span>{text("archive")}</span></summary>
    <ToggleSwitch checked={policy.enabled} label={text("autoArchive")}
      onChange={enabled => onChange({ ...policy, enabled })} />
    {policy.enabled && <div className="pair">
      <label className="field">{text("archiveAge")}<input type="number" inputMode="numeric" min="0" max={MAX_HISTORY_DAYS} step="1"
        aria-label={text("archiveAgeLabel")} value={policy.days}
        onChange={e => onChange({ ...policy, days: archiveInput(e.target.valueAsNumber, MAX_HISTORY_DAYS) })} /></label>
      <label className="field">{text("keepCount")}<input type="number" inputMode="numeric" min="0" max={MAX_VISIBLE_COMPLETED} step="1"
        aria-label={text("keepCountLabel")} value={policy.keepCompleted}
        onChange={e => onChange({ ...policy, keepCompleted: archiveInput(e.target.valueAsNumber, MAX_VISIBLE_COMPLETED) })} /></label>
    </div>}
  </details>;
}

function archiveInput(value: number, max: number): number {
  return Number.isFinite(value) ? Math.max(0, Math.min(max, Math.trunc(value))) : 0;
}
