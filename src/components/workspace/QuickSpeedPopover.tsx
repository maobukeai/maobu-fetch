import { useEffect, useRef, useState } from "react";
import { Gauge, Settings, SlidersHorizontal } from "lucide-react";
import { t, useLocale } from "../../i18n";
import type { AppSettings } from "../../types";
import { formatBytes } from "../../formatters";
import { modalEscapeStack } from "../common/Modal";
import {
  CONCURRENCY_PRESETS,
  formatSpeedLimitKbps,
  SETTINGS_TARGET_SECTION_KEY,
  SPEED_LIMIT_PRESETS,
} from "./workspace-hub-model";

export function QuickSpeedPopover({
  open,
  settings,
  totalSpeed,
  activeCount,
  onClose,
  onUpdateSettings,
  onOpenNetworkSettings,
  notify,
}: {
  open: boolean;
  settings: AppSettings;
  totalSpeed: number;
  activeCount: number;
  onClose: () => void;
  onUpdateSettings: (
    patch: Partial<AppSettings>,
    successMessage: string
  ) => Promise<void>;
  onOpenNetworkSettings: () => void;
  notify: (text: string, kind?: "ok" | "error") => void;
}) {
  useLocale();
  const popoverRef = useRef<HTMLDivElement | null>(null);
  const onCloseRef = useRef(onClose);
  onCloseRef.current = onClose;

  const [customKbps, setCustomKbps] = useState(
    settings.speed_limit_kbps > 0 ? String(settings.speed_limit_kbps) : ""
  );
  const [busy, setBusy] = useState(false);
  const [rendered, setRendered] = useState(open);
  const [closing, setClosing] = useState(false);

  useEffect(() => {
    if (open) {
      setRendered(true);
      setClosing(false);
      return;
    }
    if (!rendered) return;
    setClosing(true);
    const timer = window.setTimeout(() => {
      setRendered(false);
      setClosing(false);
    }, 160);
    return () => window.clearTimeout(timer);
  }, [open, rendered]);

  useEffect(() => {
    setCustomKbps(
      settings.speed_limit_kbps > 0 ? String(settings.speed_limit_kbps) : ""
    );
  }, [settings.speed_limit_kbps, open]);

  useEffect(() => {
    if (!open) return;
    const entry = () => onCloseRef.current();
    modalEscapeStack.push(entry);

    const handleKeyDown = (event: KeyboardEvent) => {
      if (modalEscapeStack[modalEscapeStack.length - 1] !== entry) return;
      if (event.key === "Escape") {
        event.preventDefault();
        entry();
      }
    };

    const handlePointerDown = (event: MouseEvent) => {
      const target = event.target as HTMLElement | null;
      if (!target) return;
      if (popoverRef.current?.contains(target)) return;
      if (target.closest(".nav-status")) return;
      onCloseRef.current();
    };

    window.addEventListener("keydown", handleKeyDown, true);
    document.addEventListener("mousedown", handlePointerDown);
    return () => {
      const idx = modalEscapeStack.indexOf(entry);
      if (idx >= 0) modalEscapeStack.splice(idx, 1);
      window.removeEventListener("keydown", handleKeyDown, true);
      document.removeEventListener("mousedown", handlePointerDown);
    };
  }, [open]);

  if (!open && !rendered) return null;
  const isClosing = !open && closing;

  const unlimitedLabel = t("quickSpeed.unlimited");
  const currentLimitLabel = formatSpeedLimitKbps(
    settings.speed_limit_kbps,
    unlimitedLabel
  );

  const applySpeedLimit = async (kbps: number) => {
    if (busy) return;
    setBusy(true);
    try {
      const formatted = formatSpeedLimitKbps(kbps, unlimitedLabel);
      await onUpdateSettings(
        { speed_limit_kbps: kbps },
        t("toasts.globalSpeedLimitSet", { value: formatted })
      );
    } finally {
      setBusy(false);
    }
  };

  const applyCustomLimit = async () => {
    const trimmed = customKbps.trim();
    if (!trimmed) {
      await applySpeedLimit(0);
      return;
    }
    const parsed = Number(trimmed);
    if (!Number.isInteger(parsed) || parsed < 0 || parsed > 10_000_000) {
      notify(t("quickSpeed.invalidCustomLimit"), "error");
      return;
    }
    await applySpeedLimit(parsed);
  };

  const applyConcurrency = async (count: number) => {
    if (busy) return;
    setBusy(true);
    try {
      await onUpdateSettings(
        { concurrent_downloads: count },
        t("toasts.concurrencySet", { count })
      );
    } finally {
      setBusy(false);
    }
  };

  return (
    <div
      ref={popoverRef}
      className={
        isClosing
          ? "ws-quick-speed-popover is-closing"
          : "ws-quick-speed-popover"
      }
      role="dialog"
      aria-label={t("quickSpeed.title")}
      aria-hidden={isClosing ? true : undefined}
    >
      <div className="ws-popover-header">
        <div className="ws-popover-title-row">
          <Gauge size={14} />
          <span>{t("quickSpeed.title")}</span>
        </div>
        <span
          className={
            settings.speed_limit_kbps > 0
              ? "ws-limit-pill active"
              : "ws-limit-pill"
          }
        >
          {settings.speed_limit_kbps > 0
            ? t("quickSpeed.limitedBadge", { limit: currentLimitLabel })
            : unlimitedLabel}
        </span>
      </div>

      <div className="ws-quick-speed-telemetry">
        <strong className="ws-quick-speed-rate">
          ↓ {formatBytes(totalSpeed)}/s
        </strong>
        <span className="ws-quick-speed-active">
          {t("quickSpeed.activeCount", { count: activeCount })}
        </span>
      </div>

      <div className="ws-popover-section">
        <div className="ws-popover-label">{t("quickSpeed.speedLimitLabel")}</div>
        <div
          className="ws-pill-grid ws-pill-grid-3"
          data-magnetic-group="pill"
        >
          {SPEED_LIMIT_PRESETS.map((kbps) => {
            const active = settings.speed_limit_kbps === kbps;
            return (
              <button
                key={kbps}
                type="button"
                disabled={busy}
                className={active ? "ws-pill-btn active" : "ws-pill-btn"}
                onClick={() => void applySpeedLimit(kbps)}
              >
                {formatSpeedLimitKbps(kbps, unlimitedLabel)}
              </button>
            );
          })}
        </div>
        <div className="ws-custom-speed-row">
          <input
            type="number"
            min={0}
            step={128}
            value={customKbps}
            disabled={busy}
            onChange={(event) => setCustomKbps(event.target.value)}
            onKeyDown={(event) => {
              if (event.key === "Enter") {
                event.preventDefault();
                void applyCustomLimit();
              }
            }}
            placeholder={t("quickSpeed.customPlaceholder")}
            aria-label={t("quickSpeed.customPlaceholder")}
          />
          <button
            type="button"
            className="ws-apply-inline-btn"
            disabled={busy}
            onClick={() => void applyCustomLimit()}
          >
            {t("common.apply")}
          </button>
        </div>
      </div>

      <div className="ws-popover-section">
        <div className="ws-popover-label">
          <SlidersHorizontal size={11} />
          <span>{t("quickSpeed.concurrencyLabel")}</span>
        </div>
        <div
          className="ws-pill-grid ws-pill-grid-4"
          data-magnetic-group="pill"
        >
          {CONCURRENCY_PRESETS.map((count) => {
            const active = settings.concurrent_downloads === count;
            return (
              <button
                key={count}
                type="button"
                disabled={busy}
                className={active ? "ws-pill-btn active" : "ws-pill-btn"}
                onClick={() => void applyConcurrency(count)}
              >
                {count}
              </button>
            );
          })}
        </div>
      </div>

      <div className="ws-popover-footer">
        <button
          type="button"
          className="ws-popover-link-btn"
          onClick={() => {
            try {
              sessionStorage.setItem(SETTINGS_TARGET_SECTION_KEY, "network");
            } catch {}
            onClose();
            onOpenNetworkSettings();
          }}
        >
          <Settings size={12} />
          <span>{t("quickSpeed.openNetworkSettings")}</span>
        </button>
      </div>
    </div>
  );
}
