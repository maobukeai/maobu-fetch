import { useSettingsText } from "../settings-text";
import { Archive } from "lucide-react";
import { MAX_HISTORY_DAYS, MAX_VISIBLE_COMPLETED, type CompletedHistoryPolicy } from "../completed-history";
import { ToggleSwitch } from "../components/ToggleSwitch";
import { formatArchiveSummary } from "../settings-workbench";

export function CompletedHistorySettings({ policy, onChange, defaultOpen = true }: {
  policy: CompletedHistoryPolicy;
  onChange: (next: CompletedHistoryPolicy) => void;
  defaultOpen?: boolean;
}) {
  const text = useSettingsText();
  const archiveBadge = formatArchiveSummary(policy, text);
  return <div className="settingsHubGroup">
    <div className="settingsCardHead settingsBtGroupHead">
      <h3 className="settingsHubGroupLabel">{text("archive")}</h3>
      <span className={`settingsStateBadge tone-${archiveBadge.tone}`}>{archiveBadge.text}</span>
    </div>
    <details className="settingsFold settingsFlatHeaderFold" open={defaultOpen || undefined} data-focus-target="archive">
      <summary data-summary={archiveBadge.text} data-summary-tone={archiveBadge.tone}>
        <Archive size={14} aria-hidden="true" />
        <span>{text("archive")}</span>
      </summary>
      <div className="settingsCard settingsFlatCard">
        <div className="settingsToggleList">
          <ToggleSwitch
            checked={policy.enabled}
            label={text("autoArchive")}
            hint={text(policy.enabled ? "autoArchiveHint" : "archiveManualHint")}
            onChange={enabled => onChange({ ...policy, enabled })}
          />
        </div>
        {policy.enabled && (
          <div className="pair settingsArchiveFields settingsCardSectionDivider">
            <label className="field">{text("archiveAge")}<input type="number" inputMode="numeric" min="0" max={MAX_HISTORY_DAYS} step="1"
              aria-label={text("archiveAgeLabel")} value={policy.days}
              onChange={e => onChange({ ...policy, days: archiveInput(e.target.valueAsNumber, MAX_HISTORY_DAYS) })} /></label>
            <label className="field">{text("keepCount")}<input type="number" inputMode="numeric" min="0" max={MAX_VISIBLE_COMPLETED} step="1"
              aria-label={text("keepCountLabel")} value={policy.keepCompleted}
              onChange={e => onChange({ ...policy, keepCompleted: archiveInput(e.target.valueAsNumber, MAX_VISIBLE_COMPLETED) })} /></label>
          </div>
        )}
      </div>
    </details>
  </div>;
}

function archiveInput(value: number, max: number): number {
  return Number.isFinite(value) ? Math.max(0, Math.min(max, Math.trunc(value))) : 0;
}
