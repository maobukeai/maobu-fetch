import { useSettingsText } from "../settings-text";
import { Magnet, Radio, RefreshCw, ShieldAlert } from "lucide-react";
import type { MobileAppSettings } from "../bridge";
import { CustomSelect } from "../components/CustomSelect";
import { ToggleSwitch } from "../components/ToggleSwitch";
import { retryPolicyFromSettings } from "../model";
import { formatBtSummary, formatRetrySummary, formatTrackersSummary } from "../settings-workbench";

type SettingsProps = {
  value: MobileAppSettings;
  patch: <K extends keyof MobileAppSettings>(key: K, value: MobileAppSettings[K]) => void;
};

export function BtSettings({ value, patch, updating, onUpdate }: SettingsProps & {
  updating: boolean;
  onUpdate: () => void;
}) {
  const text = useSettingsText();
  const btBadge = formatBtSummary(value, text);
  const trackersBadge = formatTrackersSummary(value, text);
  return <div className="settingsCard">
    <div className="settingsCardHead">
      <h3 className="settingsCardTitle"><Magnet size={14} aria-hidden="true" /><span>{text("bt")}</span></h3>
      <span className={`settingsStateBadge tone-${btBadge.tone}`}>{btBadge.text}</span>
    </div>
    <div className="settingsInsetGroup settingsToggleList">
      <ToggleSwitch checked={!!value.bt_seed_enabled} label={text("seed")} onChange={v => patch("bt_seed_enabled", v)} />
      {value.bt_seed_enabled && <label className="field">{text("shareRatio")}
        <input type="number" inputMode="decimal" min="0" step="0.1" value={value.bt_seed_ratio ?? 1}
          onChange={e => patch("bt_seed_ratio", e.target.valueAsNumber || 0)} />
      </label>}
      <ToggleSwitch checked={value.bt_dht_enabled !== false} label={text("dht")} onChange={v => patch("bt_dht_enabled", v)} />
    </div>
    <div className="pair">
      <label className="field">{text("btUpload")}<input type="number" inputMode="numeric" min="0" value={value.bt_upload_limit_kbps ?? 2048}
        onChange={e => patch("bt_upload_limit_kbps", e.target.valueAsNumber || 0)} /></label>
      <label className="field">{text("btPort")}<input aria-label={text("btPort")} type="number" inputMode="numeric" min="0" max="65535"
        value={value.bt_listen_port ?? 0} onChange={e => patch("bt_listen_port", e.target.valueAsNumber || 0)} /></label>
    </div>
    <details className="settingsFold"><summary data-summary={trackersBadge.text} data-summary-tone={trackersBadge.tone}><Radio size={14} aria-hidden="true" /><span>{text("trackers")}</span></summary>
      <label className="field">{text("trackerFeed")}<input autoCapitalize="none" inputMode="url" placeholder={text("trackerFeedHint")}
        value={value.bt_tracker_subscribe_url || ""} onChange={e => patch("bt_tracker_subscribe_url", e.target.value)} /></label>
      <label className="field">{text("trackerExtra")}<textarea rows={4} spellCheck={false} autoCapitalize="none" placeholder={text("trackerExtraHint")}
        value={value.bt_extra_trackers || ""} onChange={e => patch("bt_extra_trackers", e.target.value)} /></label>
      <div className="tools"><button type="button" disabled={updating} onClick={onUpdate}>
        <RefreshCw className={updating ? "spin" : ""} />{text(updating ? "trackerUpdating" : "trackerUpdate")}</button></div>
    </details>
    <p className="settingsPrivacyNote"><ShieldAlert size={13} aria-hidden="true" /><span>{text("btPrivacy")}</span></p>
  </div>;
}

export function DefaultRetrySettings({ value, patch }: SettingsProps) {
  const text = useSettingsText();
  const policy = retryPolicyFromSettings(value);
  const retryBadge = formatRetrySummary(value, text);
  function update<K extends keyof typeof policy>(key: K, next: (typeof policy)[K]) {
    patch("default_retry_policy", { ...policy, [key]: next });
  }
  return <details className="settingsFold"><summary data-summary={retryBadge.text} data-summary-tone={retryBadge.tone}><RefreshCw size={14} aria-hidden="true" /><span>{text("retry")}</span></summary>
    <div className="pair">
      <label className="field">{text("connectionTimeout")}<input type="number" inputMode="numeric" min="1" max="600" value={policy.connection_timeout_secs}
        onChange={e => update("connection_timeout_secs", e.target.valueAsNumber || 0)} /></label>
      <label className="field">{text("taskTimeout")}<input type="number" inputMode="numeric" min="0" max="31622400" value={policy.task_timeout_secs ?? 0}
        onChange={e => update("task_timeout_secs", e.target.valueAsNumber || null)} /></label>
    </div>
    <div className="pair">
      <label className="field">{text("maxRetries")}<input aria-label={text("globalMaxRetries")} type="number" inputMode="numeric" min="0" max="32" value={policy.max_retries}
        onChange={e => update("max_retries", e.target.valueAsNumber || 0)} /></label>
      <label className="field">{text("retryInterval")}<CustomSelect
        value={policy.backoff}
        onChange={next => update("backoff", next === "fixed" ? "fixed" : "exponential")}
        options={[
          { value: "exponential", label: text("exponentialBackoff") },
          { value: "fixed", label: text("fixedBackoff") },
        ]}
      /></label>
    </div>
    <div className="pair">
      <label className="field">{text("initialBackoff")}<input type="number" inputMode="numeric" min="1" max="3600000" value={policy.initial_backoff_ms}
        onChange={e => update("initial_backoff_ms", e.target.valueAsNumber || 0)} /></label>
      <label className="field">{text("maxBackoff")}<input type="number" inputMode="numeric" min={policy.initial_backoff_ms} max="3600000" value={policy.max_backoff_ms}
        onChange={e => update("max_backoff_ms", e.target.valueAsNumber || 0)} /></label>
    </div>
  </details>;
}
