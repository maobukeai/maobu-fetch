import { useEffect, useState } from "react";
import { Globe, Wifi } from "lucide-react";
import type { MobileAppSettings, ProxyTestResult } from "../bridge";
import type { MobileCompletionAction } from "../completion-action";
import { CustomSelect } from "../components/CustomSelect";
import { ToggleSwitch } from "../components/ToggleSwitch";
import { SPEED_PRESETS } from "../model";
import { formatProxySummary, type SettingsTranslator } from "../settings-workbench";
import { DefaultCompletionSettings } from "./DefaultCompletionSettings";
import { ScheduledBandwidthSettings } from "./ScheduledBandwidthSettings";

export function DownloadsSettingsCard({
  value, patch, online, metered, clipboard, onClipboardChange, quality, onQualityChange,
  defaultCompletion, onDefaultCompletionChange, busy, text,
}: {
  value: MobileAppSettings;
  patch: <K extends keyof MobileAppSettings>(k: K, v: MobileAppSettings[K]) => void;
  online: boolean;
  metered: boolean;
  clipboard: boolean;
  onClipboardChange: (v: boolean) => void;
  quality: number;
  onQualityChange: (q: number) => void;
  defaultCompletion: MobileCompletionAction | undefined;
  onDefaultCompletionChange: (v: MobileCompletionAction) => void;
  busy: boolean;
  text: SettingsTranslator;
}) {
  const speedValue = value.speed_limit_kbps ?? 0;
  const isPresetSpeed = SPEED_PRESETS.some(p => p.kbps === speedValue);
  const [customSpeedOpen, setCustomSpeedOpen] = useState(!isPresetSpeed);

  useEffect(() => {
    if (!isPresetSpeed) setCustomSpeedOpen(true);
  }, [isPresetSpeed]);

  const showCustomInput = customSpeedOpen || !isPresetSpeed;

  return <div className="settingsFlatStack" data-focus-target="downloads">
    <div className="settingsHubGroup">
      <h3 className="settingsHubGroupLabel">{text("hubGroupCommonDownloads")}</h3>
      <div className="settingsCard settingsFlatCard">
        <div className="settingsToggleList">
          <ToggleSwitch checked={value.metered_auto_pause !== false} label={text("meteredPause")}
            hint={text(online ? (metered ? "currentMetered" : "currentUnmetered") : "offline")}
            onChange={v => patch("metered_auto_pause", v)} />
          <ToggleSwitch checked={clipboard} label={text("clipboard")} onChange={onClipboardChange} />
        </div>
        <div className="settingsInlineList settingsCardSectionDivider">
          <label className="field fieldInline">{text("collision")}<CustomSelect
            value={value.default_collision_policy ?? "rename"}
            onChange={next => patch("default_collision_policy", next as MobileAppSettings["default_collision_policy"])}
            options={[
              { value: "rename", label: text("rename") },
              { value: "skip", label: text("skip") },
              { value: "overwrite", label: text("overwrite") },
            ]}
          /></label>
          <DefaultCompletionSettings value={defaultCompletion ?? "none"} disabled={busy || defaultCompletion === undefined}
            onChange={onDefaultCompletionChange} />
        </div>
      </div>
    </div>

    <div className="settingsHubGroup">
      <h3 className="settingsHubGroupLabel">{text("hubGroupConcurrencySpeed")}</h3>
      <div className="settingsCard settingsSpeedCard">
        <div className="settingsInlineList">
          <label className="field fieldInline">{text("concurrency")}<CustomSelect
            value={value.concurrent_downloads ?? 3}
            onChange={next => patch("concurrent_downloads", Number(next))}
            options={Array.from({ length: 16 }, (_, index) => index + 1).map(n => ({ value: n, label: text("taskCount", { count: n }) }))}
          /></label>
          <label className="field fieldInline">{text("perTaskConnections")}<CustomSelect
            value={value.connections_per_download ?? 8}
            onChange={next => patch("connections_per_download", Number(next))}
            options={[1, 2, 4, 8, 16, 32].map(n => ({ value: n, label: text("connectionCount", { count: n }) }))}
          /></label>
        </div>
        <div className="settingsSpeedBlock settingsCardSectionDivider">
          <div className="settingsSpeedHead">
            <span className="settingsSpeedTitle">{text("globalSpeed")}</span>
            {!showCustomInput && speedValue > 0 && (
              <span className="settingsSpeedReadout">{SPEED_PRESETS.find(p => p.kbps === speedValue)?.label}</span>
            )}
          </div>
          <div className="presetRow settingsSpeedPresets" role="group" aria-label={text("speedPresets")}>
            {SPEED_PRESETS.map(p => <button key={p.kbps} type="button"
              className={"speedPresetBtn" + (!showCustomInput && speedValue === p.kbps ? " active" : "")}
              aria-pressed={!showCustomInput && speedValue === p.kbps}
              onClick={() => { setCustomSpeedOpen(false); patch("speed_limit_kbps", p.kbps); }}>{p.kbps === 0 ? text("unlimited") : p.label}</button>)}
            <button type="button"
              className={"speedPresetBtn" + (showCustomInput ? " active" : "")}
              aria-pressed={showCustomInput}
              onClick={() => setCustomSpeedOpen(true)}>{text("speedCustom")}</button>
          </div>
          {showCustomInput && (
            <label className="field">{text("globalSpeedUnit")}<input aria-label={text("globalSpeed")} type="number" min="0" value={value.speed_limit_kbps}
              onChange={e => patch("speed_limit_kbps", Math.max(0, +e.target.value))} /></label>
          )}
        </div>
        <ScheduledBandwidthSettings value={value.scheduled_limit} onChange={schedule => patch("scheduled_limit", schedule)} />
      </div>
    </div>

    <div className="settingsHubGroup">
      <h3 className="settingsHubGroupLabel">{text("hubGroupMediaAdvanced")}</h3>
      <div className="settingsCard settingsFlatCard">
        <div className="settingsInlineList">
          <label className="field fieldInline">{text("quality")}<CustomSelect
            value={quality}
            onChange={next => onQualityChange(Number(next))}
            options={[
              { value: 0, label: text("bestQuality") },
              ...[2160, 1440, 1080, 720, 480, 360].map(q => ({ value: q, label: text("preferQuality", { size: q }) })),
            ]}
          /></label>
          <label className="field fieldInline">{text("mediaOpen")}<CustomSelect
            ariaLabel={text("mediaOpen")}
            value={value.open_file_action === "system" ? "system" : "builtin"}
            disabled={busy}
            onChange={next => patch("open_file_action", next === "system" ? "system" : "builtin")}
            options={[
              { value: "builtin", label: text("mediaBuiltIn") },
              { value: "system", label: text("mediaSystem") },
            ]}
          /></label>
        </div>
        <div className="settingsToggleList settingsCardSectionDivider">
          <ToggleSwitch checked={value.live_remux_mp4 !== false} label={text("remux")}
            onChange={v => patch("live_remux_mp4", v)} />
          <ToggleSwitch checked={value.verify_after_download === true} label={text("verify")}
            onChange={v => patch("verify_after_download", v)} />
          <ToggleSwitch checked={value.low_memory_mode === true} label={text("lowMemory")}
            onChange={v => patch("low_memory_mode", v)} />
        </div>
      </div>
    </div>
  </div>;
}

export function ProxySettingsFold({
  value, patch, proxyPasswordInput, onProxyPasswordChange, clearProxyPwd, onClearProxyPwd,
  testingProxy, onTestProxy, proxyResult, text, defaultOpen = true,
}: {
  value: MobileAppSettings;
  patch: <K extends keyof MobileAppSettings>(k: K, v: MobileAppSettings[K]) => void;
  proxyPasswordInput: string;
  onProxyPasswordChange: (next: string) => void;
  clearProxyPwd: boolean;
  onClearProxyPwd: () => void;
  testingProxy: boolean;
  onTestProxy: () => void;
  proxyResult: ProxyTestResult | null;
  text: SettingsTranslator;
  defaultOpen?: boolean;
}) {
  const proxyBadge = formatProxySummary(value.proxy_mode, text);
  return <details className="settingsFold settingsProxyFlatFold" open={defaultOpen || undefined} data-focus-target="proxy">
    <summary data-summary={proxyBadge.text} data-summary-tone={proxyBadge.tone}><Globe size={14} aria-hidden="true" /><span>{text("proxy")}</span></summary>
    <div className="settingsInlineList">
      <label className="field fieldInline">{text("downloadProxy")}<CustomSelect
        value={value.proxy_mode || "system"}
        onChange={next => patch("proxy_mode", next as MobileAppSettings["proxy_mode"])}
        options={[
          { value: "system", label: text("themeSystem") },
          { value: "none", label: text("direct") },
          { value: "manual", label: text("manualProxy") },
        ]}
      /></label>
    </div>
    {value.proxy_mode === "manual" && <div className="settingsProxyManualFields settingsCardSectionDivider">
      <label className="field">{text("proxyAddress")}<input autoCapitalize="none" placeholder={text("proxyUrl")}
        value={value.proxy_url || ""} onChange={e => patch("proxy_url", e.target.value.trim())} /></label>
      <div className="pair">
        <label className="field">{text("proxyUser")}<input autoCapitalize="none" placeholder={text("optional")}
          value={value.proxy_username || ""} onChange={e => patch("proxy_username", e.target.value)} /></label>
        <label className="field">{text("proxyPassword")}<input type="password" autoComplete="new-password"
          placeholder={text(value.proxy_has_password && !clearProxyPwd ? "passwordStored" : "passwordOptional")}
          value={proxyPasswordInput} onChange={e => onProxyPasswordChange(e.target.value)} /></label>
      </div>
      {value.proxy_has_password && !clearProxyPwd && (
        <button type="button" className="textBtn compactBtn" onClick={onClearProxyPwd}>{text("clearPassword")}</button>
      )}
      <div className="tools">
        <button type="button" disabled={testingProxy || !value.proxy_url?.trim()} onClick={onTestProxy}>
          <Wifi />{text(testingProxy ? "testingProxy" : "testProxy")}
        </button>
      </div>
    </div>}
    {proxyResult && <p className={proxyResult.success ? "notice" : "error"}>
      {proxyResult.success
        ? <>{text("proxyConnected", { ms: proxyResult.latency_ms })}{proxyResult.exit_ip && text("proxyExit", { ip: proxyResult.exit_ip })}</>
        : text("proxyFailed", { error: proxyResult.error || text("timeout") })}</p>}
  </details>;
}
