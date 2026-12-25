import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { LoaderCircle } from "lucide-react";
import { call, message, type MobileAppSettings } from "./bridge";
import { buildSettingsSavePayload } from "./model";
import { loadCustomSpeedPresets } from "./settings-sub/speed-presets-storage";
import { useWorkspaceText, workspaceText } from "./workspace-text";

const BUILTIN_QUICK_SPEEDS = [0, 1024, 2048, 5120, 10240] as const;
const CONCURRENT_OPTIONS = [1, 2, 3, 4, 5] as const;

export function formatQuickSpeedLabel(kbps: number, unlimitedLabel: string): string {
  if (!Number.isFinite(kbps) || kbps <= 0) return unlimitedLabel;
  if (kbps >= 1024 && kbps % 1024 === 0) return `${kbps / 1024} MB/s`;
  if (kbps >= 1024) return `${(kbps / 1024).toFixed(1)} MB/s`;
  return `${Math.round(kbps)} KB/s`;
}

function formatShortSpeedLabel(kbps: number, shortUnlimited: string): string {
  if (!Number.isFinite(kbps) || kbps <= 0) return shortUnlimited;
  if (kbps >= 1024 && kbps % 1024 === 0) return `${kbps / 1024}M`;
  if (kbps >= 1024) return `${(kbps / 1024).toFixed(1)}M`;
  return `${Math.round(kbps)}K`;
}

export interface QuickSpeedSheetProps {
  close: () => void;
  onNotify: (msg: string) => void;
  onOpenSettings?: () => void;
}

export function QuickSpeedSheet({ close, onNotify, onOpenSettings }: QuickSpeedSheetProps) {
  const t = useWorkspaceText();
  const [settings, setSettings] = useState<MobileAppSettings | null>(null);
  const [loading, setLoading] = useState(true);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState("");
  const [speedKbps, setSpeedKbps] = useState(0);
  const [concurrent, setConcurrent] = useState(3);
  const [customPresets] = useState<number[]>(() => loadCustomSpeedPresets());
  const aliveRef = useRef(true);
  const savingRef = useRef(false);
  const popoverRef = useRef<HTMLDivElement>(null);
  const previousFocusRef = useRef<HTMLElement | null>(null);

  useEffect(() => {
    previousFocusRef.current = document.activeElement instanceof HTMLElement ? document.activeElement : null;
    return () => {
      const prev = previousFocusRef.current;
      if (prev && prev.isConnected) {
        try { prev.focus({ preventScroll: true }); } catch { /* ignore */ }
      }
    };
  }, []);

  const loadSettings = useCallback(async () => {
    setLoading(true);
    setError("");
    try {
      const current = await call<MobileAppSettings>("settings_get");
      if (!aliveRef.current) return;
      const limit = Math.max(0, Math.round(Number(current?.speed_limit_kbps) || 0));
      const conc = Math.min(16, Math.max(1, Math.round(Number(current?.concurrent_downloads) || 3)));
      setSettings(current || {});
      setSpeedKbps(limit);
      setConcurrent(conc);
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

  useEffect(() => {
    const onPointerDown = (event: PointerEvent) => {
      if (savingRef.current) return;
      const target = event.target;
      if (!(target instanceof Element)) return;
      if (popoverRef.current?.contains(target) || target.closest(".speedPill")) return;
      close();
    };
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === "Escape" && !savingRef.current) {
        event.preventDefault();
        event.stopPropagation();
        close();
      }
    };
    document.addEventListener("pointerdown", onPointerDown);
    window.addEventListener("keydown", onKeyDown, true);
    return () => {
      document.removeEventListener("pointerdown", onPointerDown);
      window.removeEventListener("keydown", onKeyDown, true);
    };
  }, [close]);

  const presetValues = useMemo(() => {
    const seen = new Set<number>(BUILTIN_QUICK_SPEEDS);
    const extras = customPresets.filter(value => !seen.has(value));
    return [...BUILTIN_QUICK_SPEEDS, ...extras];
  }, [customPresets]);

  const unlimitedLabel = t("quickSpeedUnlimited");
  const shortUnlimited = t("quickSpeedShortUnlimited");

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

  const controlsDisabled = loading || saving || !settings;

  return (
    <div
      ref={popoverRef}
      role="dialog"
      aria-modal="false"
      aria-label={t("quickSpeedTitle")}
      data-state="open"
      className="wsQuickSpeedPopover"
    >
      {loading && (
        <div className="wsQuickPopLoading" role="status">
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
        <>
          <div className="wsQuickPopRow">
            <span className="wsQuickPopLabel">{t("quickSpeedRowLimit")}</span>
            <div className="wsQuickPopPills wsSpeedPresetGrid" role="group" aria-label={t("quickSpeedPresets")}>
              {presetValues.map(kbps => {
                const active = speedKbps === kbps;
                const fullLabel = formatQuickSpeedLabel(kbps, unlimitedLabel);
                const shortLabel = formatShortSpeedLabel(kbps, shortUnlimited);
                return (
                  <button
                    key={kbps}
                    type="button"
                    className={"wsQuickPopPill wsSpeedChip num" + (active ? " isActive" : "")}
                    aria-pressed={active}
                    aria-label={fullLabel}
                    disabled={controlsDisabled}
                    onClick={() => void applyUpdate(kbps, concurrent)}
                  >
                    {shortLabel}
                  </button>
                );
              })}
            </div>
          </div>

          <div className="wsQuickPopRow">
            <span className="wsQuickPopLabel">{t("quickSpeedRowConc")}</span>
            <div className="wsQuickPopPills wsConcurrentRow" role="group" aria-label={t("quickSpeedConcurrent")}>
              {CONCURRENT_OPTIONS.map(count => {
                const active = concurrent === count;
                return (
                  <button
                    key={count}
                    type="button"
                    className={"wsQuickPopPill wsConcurrentPill isNum num" + (active ? " isActive" : "")}
                    aria-pressed={active}
                    aria-label={t("quickSpeedConcurrentOption", { count })}
                    disabled={controlsDisabled}
                    onClick={() => void applyUpdate(speedKbps, count)}
                  >
                    {count}
                  </button>
                );
              })}
            </div>
          </div>

          {error && <p className="error wsQuickPopErr" role="alert">{error}</p>}

          <div className="wsQuickPopFoot">
            <span className="wsQuickPopCurrent num">
              {t("quickSpeedCurrent", { limit: formatQuickSpeedLabel(speedKbps, unlimitedLabel), count: concurrent })}
            </span>
            {onOpenSettings && (
              <button
                type="button"
                className="wsQuickPopMore"
                disabled={saving}
                onClick={() => { close(); onOpenSettings(); }}
              >
                {t("quickSpeedMoreSettings")} ›
              </button>
            )}
          </div>
        </>
      )}
    </div>
  );
}
