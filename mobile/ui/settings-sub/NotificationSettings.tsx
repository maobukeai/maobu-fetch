import { useSettingsText } from "../settings-text";
import { useEffect, useState } from "react";
import { Bell } from "lucide-react";
import { call, message, type MobileAppSettings } from "../bridge";
import { ToggleSwitch } from "../components/ToggleSwitch";
import { formatNotificationSummary } from "../settings-workbench";

type Channel = "completed" | "failed";
type ChannelAccess = "enabled" | "blocked" | "not_created";
interface NotificationAccess {
  appEnabled: boolean;
  completed: ChannelAccess;
  failed: ChannelAccess;
}

const channels = [
  { id: "completed", label: "completedChannel", settingsLabel: "completedChannelSettings" },
  { id: "failed", label: "failedChannel", settingsLabel: "failedChannelSettings" },
] as const;
const channelLabels = { enabled: "channelEnabled", blocked: "channelBlocked", not_created: "channelMissing" } as const;

export function NotificationSettings({ value, patch }: {
  value: MobileAppSettings;
  patch: <K extends keyof MobileAppSettings>(key: K, next: MobileAppSettings[K]) => void;
}) {
  const text = useSettingsText();
  const enabled = value.notifications !== false;
  const complete = value.notify_on_complete !== false;
  const failure = value.notify_on_failure !== false;
  const [access, setAccess] = useState<NotificationAccess | null>(null);
  const [readFailed, setReadFailed] = useState(false);
  const [opening, setOpening] = useState(false);
  const [openError, setOpenError] = useState("");
  const blockedChannels = access?.appEnabled ? channels.filter(({ id }) => access[id] === "blocked") : [];

  useEffect(() => {
    let active = true;
    let sequence = 0;
    function refresh() {
      const current = ++sequence;
      void call<NotificationAccess>("notification_access").then(result => {
        if (!active || current !== sequence) return;
        const available = typeof result?.appEnabled === "boolean";
        setAccess(available ? result : null);
        setReadFailed(!available);
      }).catch(() => {
        if (!active || current !== sequence) return;
        setAccess(null);
        setReadFailed(true);
      });
    }
    refresh();
    window.addEventListener("maobu-notification-resumed", refresh);
    return () => {
      active = false;
      window.removeEventListener("maobu-notification-resumed", refresh);
    };
  }, []);

  async function openSettings(channel?: Channel) {
    setOpening(true);
    setOpenError("");
    try { await call("notification_settings_open", channel ? { channel } : {}); }
    catch (error) { setOpenError(message(error)); }
    finally { setOpening(false); }
  }

  const notifyBadge = formatNotificationSummary(value, text);
  return <details className="settingsFold"><summary data-summary={notifyBadge.text} data-summary-tone={notifyBadge.tone}><Bell size={14} aria-hidden="true" /><span>{text("notifications")}</span></summary>
    <div className="settingsInsetGroup settingsToggleList">
      <ToggleSwitch checked={enabled} label={text("showNotification")} onChange={next => patch("notifications", next)} />
      <ToggleSwitch checked={complete} disabled={!enabled} label={text("completedNotification")} onChange={next => patch("notify_on_complete", next)} />
      <ToggleSwitch checked={value.notify_sound_enabled ?? value.completion_sound_enabled ?? true} disabled={!enabled || !complete}
        label={text("completedSound")} onChange={next => patch("notify_sound_enabled", next)} />
      <ToggleSwitch checked={failure} disabled={!enabled} label={text("failedNotification")} onChange={next => patch("notify_on_failure", next)} />
      <ToggleSwitch checked={value.notify_failure_sound_enabled === true} disabled={!enabled || !failure}
        label={text("failedSound")} onChange={next => patch("notify_failure_sound_enabled", next)} />
    </div>
    <div className="field settingsStatusPanel" role="group" aria-label={text("systemNotificationStatus")}>
      <p className="mutedSmall" role="status">
        {text(readFailed ? "notificationUnavailable" : !access ? "notificationLoading"
          : access.appEnabled ? "notificationAllowed" : "notificationBlocked")}
      </p>
      {access?.appEnabled && channels.map(({ id, label }) => <p className="mutedSmall" key={id}>
        {text("channelState", { channel: text(label), status: text(channelLabels[access[id]]) })}
      </p>)}
      <button type="button" disabled={opening} onClick={() => void openSettings()}>{text("openNotificationSettings")}</button>
      {blockedChannels.length > 0 && <div className="pair">
        {blockedChannels.map(({ id, settingsLabel }) =>
          <button type="button" key={id} disabled={opening} onClick={() => void openSettings(id)}>{text(settingsLabel)}</button>,
        )}
      </div>}
      {openError && <p className="mutedSmall" role="status">{openError}</p>}
    </div>
  </details>;
}
