import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { Check, Gauge, Layers, LoaderCircle, Zap } from "lucide-react";
import { call, message, type MobileAppSettings } from "./bridge";
import { buildSettingsSavePayload } from "./model";
import { Sheet } from "./Sheet";
import { loadCustomSpeedPresets } from "./settings-sub/speed-presets-storage";
import { useWorkspaceText, workspaceText } from "./workspace-text";

const BUILTIN_QUICK_SPEEDS = [0, 512, 1024, 2048, 5120, 10240] as const;
const CONCURRENT_OPTIONS = [1, 2, 3, 4, 5] as const;
const MAX_SPEED_KBPS = 1048576;

export function formatQuickSpeedLabel(kbps: number, unlimitedLabel: string): string {
  if (!Number.isFinite(kbps) || kbps <= 0) return unlimitedLabel;
  if (kbps >= 1024 && kbps % 1024 === 0) return `${kbps / 1024} MB/s`;
  if (kbps >= 1024) return `${(kbps / 1024).toFixed(1)} MB/s`;
  return `${Math.round(kbps)} KB/s`;
}

export interface QuickSpeedSheetProps {
  close: () => void;
  onNotify: (msg: string) => void;
}

export function QuickSpeedSheet({ close, onNotify }: QuickSpeedSheetProps) {
  const t = useWorkspaceText();
  const [settings, setSettings] = useState<MobileAppSettings | null>(null);
  const [loading, setLoading] = useState(true);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState("");
  const [speedKbps, setSpeedKbps] = useState(0);
  const [concurrent, setConcurrent] = useState(3);
  const [customInput, setCustomInput] = useState("");
  const [customPresets] = useState<number[]>(() => loadCustomSpeedPresets());
  const aliveRef = useRef(true);
  const savingRef = useRef(false);

  const loadSettings = useCallback(async () => {
    setLoading(true);
    setError("");
    try {
      const current = await call<MobileAppSettings>("settings_get");
      if (!aliveRef.current) return;
      const limit = Math.max(0, Math.round(Number(current?.speed_limit_kbps) || 0));
      const conc = Math.min(5, Math.max(1, Math.round(Number(current?.concurrent_downloads) || 3)));
      setSettings(current || {});
      setSpeedKbps(limit);
      setConcurrent(conc);
      setCustomInput(limit > 0 ? String(limit) : "");
    } catch (e) {
      if (aliveRef.current) setError(message(e));
    } finally {
      if (aliveRef.current) setLoading(false);
    }
  }, []);

  useEffect(() => {
    aliveRef.current = true;
    void loadSettings();
    return () => { aliveRef.current = false; };
  }, [loadSettings]);

  const presetValues = useMemo(() => {
    const seen = new Set<number>(BUILTIN_QUICK_SPEEDS);
    const extras = customPresets.filter(value => !seen.has(value));
    return [...BUILTIN_QUICK_SPEEDS, ...extras];
  }, [customPresets]);

  const unlimitedLabel = t("quickSpeedUnlimited");

  const applyUpdate = useCallback(async (nextSpeed: number, nextConcurrent: number) => {
    if (savingRef.current || !settings) return;
    savingRef.current = true;
    setSaving(true);
    setError("");
    try {
      const nextSettings: MobileAppSettings = {
        ...settings,
        speed_limit_kbps: nextSpeed,
        concurrent_downloads: nextConcurrent,
      };
      const payload = buildSettingsSavePayload(nextSettings, "", false);
      await call("settings_save", payload);
      if (!aliveRef.current) return;
      setSettings(nextSettings);
      setSpeedKbps(nextSpeed);
      setConcurrent(nextConcurrent);
      const limitLabel = formatQuickSpeedLabel(nextSpeed, workspaceText("quickSpeedUnlimited"));
      onNotify(workspaceText("quickSpeedApplied", { limit: limitLabel, count: nextConcurrent }));
      close();
    } catch (e) {
      if (aliveRef.current) setError(message(e));
    } finally {
      savingRef.current = false;
      if (aliveRef.current) setSaving(false);
    }
  }, [settings, onNotify, close]);

  function submitCustomSpeed() {
    const raw = customInput.trim();
    const parsed = raw === "" ? 0 : Number(raw);
    if (!Number.isInteger(parsed) || parsed < 0 || parsed > MAX_SPEED_KBPS) {
      setError(t("quickSpeedInvalid"));
      return;
    }
    void applyUpdate(parsed, concurrent);
  }

  const subtitle = loading
    ? t("quickSpeedLoading")
    : settings
      ? t("quickSpeedCurrent", { limit: formatQuickSpeedLabel(speedKbps, unlimitedLabel), count: concurrent })
      : undefined;

  const controlsDisabled = loading || saving || !settings;

  return (
    <Sheet
      variant="sheet"
      title={t("quickSpeedTitle")}
      subtitle={subtitle}
      close={close}
      dismissible={!saving}
      className="wsQuickSpeedSheet"
    >
      {loading && (
        <div className="wsConfirmStatus" role="status">
          <LoaderCircle className="spin" aria-hidden="true" />
          <span>{t("quickSpeedLoading")}</span>
        </div>
      )}

      {!loading && !settings && error && (
        <div className="wsQuickSpeedErrorBox">
          <p className="error" role="alert">{error}</p>
          <button type="button" className="primary compactPrimary" onClick={() => void loadSettings()}>
            {t("retry")}
          </button>
        </div>
      )}

      {settings && (
        <div className="wsQuickSpeedBody">
          <section className="wsQuickSection" aria-label={t("quickSpeedPresets")}>
            <div className="wsQuickSectionHead">
              <span className="wsQuickSectionIcon isBlue" aria-hidden="true"><Gauge /></span>
              <h3>{t("quickSpeedPresets")}</h3>
            </div>
            <div className="wsSpeedPresetGrid" role="group" aria-label={t("quickSpeedPresets")}>
              {presetValues.map(kbps => {
                const active = speedKbps === kbps;
                const label = formatQuickSpeedLabel(kbps, unlimitedLabel);
                return (
                  <button
                    key={kbps}
                    type="button"
                    className={"wsSpeedChip num" + (active ? " isActive" : "")}
                    aria-pressed={active}
                    disabled={controlsDisabled}
                    onClick={() => void applyUpdate(kbps, concurrent)}
                  >
                    <span>{label}</span>
                    {active && <Check className="wsSpeedChipCheck" aria-hidden="true" />}
                  </button>
                );
              })}
            </div>
          </section>

          <form
            className="wsQuickSection"
            onSubmit={e => { e.preventDefault(); submitCustomSpeed(); }}
          >
            <label className="field wsQuickCustomField">
              <span className="wsQuickSectionHead">
                <span className="wsQuickSectionIcon isAmber" aria-hidden="true"><Zap /></span>
                <span>{t("quickSpeedCustomLabel")}</span>
              </span>
              <div className="wsQuickCustomRow">
                <input
                  type="number"
                  inputMode="numeric"
                  min={0}
                  max={MAX_SPEED_KBPS}
                  step={128}
                  value={customInput}
                  placeholder={t("quickSpeedCustomPlaceholder")}
                  disabled={controlsDisabled}
                  onChange={e => {
                    setCustomInput(e.currentTarget.value);
                    if (error) setError("");
                  }}
                />
                <button
                  type="submit"
                  className="primary compactPrimary wsQuickApplyBtn"
                  disabled={controlsDisabled}
                >
                  {t("quickSpeedApply")}
                </button>
              </div>
            </label>
          </form>

          <section className="wsQuickSection" aria-label={t("quickSpeedConcurrent")}>
            <div className="wsQuickSectionHead">
              <span className="wsQuickSectionIcon isIndigo" aria-hidden="true"><Layers /></span>
              <h3>{t("quickSpeedConcurrent")}</h3>
            </div>
            <div className="wsConcurrentRow" role="group" aria-label={t("quickSpeedConcurrent")}>
              {CONCURRENT_OPTIONS.map(count => {
                const active = concurrent === count;
                return (
                  <button
                    key={count}
                    type="button"
                    className={"wsConcurrentPill num" + (active ? " isActive" : "")}
                    aria-pressed={active}
                    disabled={controlsDisabled}
                    onClick={() => void applyUpdate(speedKbps, count)}
                  >
                    {t("quickSpeedConcurrentOption", { count })}
                  </button>
                );
              })}
            </div>
          </section>

          {error && <p className="error" role="alert">{error}</p>}
        </div>
      )}
    </Sheet>
  );
}
