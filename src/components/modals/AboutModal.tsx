import { useEffect, useId, useState } from "react";
import { open as openUrl } from "@tauri-apps/plugin-shell";
import { ExternalLink, LoaderCircle, X } from "lucide-react";
import { api, isDesktop } from "../../api";
import { t, useLocale } from "../../i18n";
import type { AppSettings, UpdateInfo } from "../../types";
import { CatDownloadMark } from "../common/EmptyState";
import { Modal } from "../common/Modal";

const REPO_URL = "https://github.com/maobukeai/maobu-fetch";
const RELEASES_URL = "https://github.com/maobukeai/maobu-fetch/releases";
const FALLBACK_VERSION = "0.10.36";

export interface AboutModalProps {
  settings: AppSettings;
  detectedUpdate: UpdateInfo | null;
  onUpdateDetected: (info: UpdateInfo) => void;
  onOpenUpdateModal: () => void;
  onToggleAutoCheck: (enabled: boolean) => Promise<void>;
  onNotify: (text: string, kind?: "ok" | "error") => void;
  onClose: () => void;
}

/** 方案 A 经典居中升级版「关于」弹窗：展示真实版本号、更新检查、自动检查开关与作者信息。 */
export function AboutModal({
  settings,
  detectedUpdate,
  onUpdateDetected,
  onOpenUpdateModal,
  onToggleAutoCheck,
  onNotify,
  onClose,
}: AboutModalProps) {
  useLocale();
  const autoCheckLabelId = useId();
  const [version, setVersion] = useState(FALLBACK_VERSION);
  const [checking, setChecking] = useState(false);
  const [checkedLatest, setCheckedLatest] = useState(false);
  const [errorMessage, setErrorMessage] = useState<string | null>(null);
  const [savingAutoCheck, setSavingAutoCheck] = useState(false);

  useEffect(() => {
    let cancelled = false;
    void api
      .appGetInfo()
      .then((info) => {
        if (!cancelled && info.version && info.version !== "0.0.0") {
          setVersion(info.version);
        }
      })
      .catch(() => {});
    return () => {
      cancelled = true;
    };
  }, []);

  const autoCheck = settings.auto_check_app_update !== false;
  const hasUpdate = Boolean(detectedUpdate);

  const handleCheckUpdate = async () => {
    if (checking) return;
    setChecking(true);
    setErrorMessage(null);
    setCheckedLatest(false);
    try {
      const res = await api.appCheckUpdate();
      if (res.error) {
        setErrorMessage(res.error);
        onNotify(res.error, "error");
      } else if (res.has_update && res.latest) {
        onUpdateDetected(res.latest);
      } else {
        setCheckedLatest(true);
      }
    } catch (error) {
      const message = String(error);
      setErrorMessage(message);
      onNotify(message, "error");
    } finally {
      setChecking(false);
    }
  };

  const handleToggleAutoCheck = async () => {
    if (savingAutoCheck) return;
    setSavingAutoCheck(true);
    try {
      await onToggleAutoCheck(!autoCheck);
    } finally {
      setSavingAutoCheck(false);
    }
  };

  const openExternal = (url: string) => {
    if (isDesktop()) {
      void openUrl(url).catch((error) => onNotify(String(error), "error"));
    } else {
      window.open(url, "_blank", "noopener,noreferrer");
    }
  };

  const statusText = checking
    ? t("about.checkingUpdate")
    : errorMessage
    ? errorMessage
    : detectedUpdate
    ? t("about.newVersionFound", { version: detectedUpdate.version })
    : checkedLatest
    ? t("about.upToDate")
    : t("about.currentVersion", { version });

  return (
    <Modal
      title={t("app.about")}
      onClose={onClose}
      style={{ width: "336px" }}
      headerAction={
        <button
          type="button"
          className="lm-ghost-btn"
          style={{ width: "24px", height: "24px", padding: 0, justifyContent: "center" }}
          onClick={onClose}
          title={t("common.close")}
          aria-label={t("common.close")}
        >
          <X size={13} aria-hidden="true" />
        </button>
      }
    >
      <div className="about-dialog-content">
        <div className="about-logo">
          <CatDownloadMark />
        </div>
        <h3>{t("app.nameFull")}</h3>
        <div className="about-version">
          <span className="about-version-pill">
            {t("app.versionLabel", { version })}
          </span>
        </div>
        <p className="about-desc">
          {t("app.aboutDescLine1")}
          <br />
          {t("app.aboutDescLine2")}
        </p>

        <div className="about-update-card">
          <div className="about-update-top">
            <div className="about-update-meta">
              <strong className="about-update-title">
                {t("about.softwareUpdate")}
              </strong>
              <span
                role={errorMessage ? "alert" : "status"}
                aria-live="polite"
                className={`about-update-status${
                  errorMessage
                    ? " is-error"
                    : hasUpdate
                    ? " is-new"
                    : checkedLatest
                    ? " is-latest"
                    : ""
                }`}
                title={statusText}
              >
                {statusText}
              </span>
            </div>
            {hasUpdate ? (
              <button
                type="button"
                className="about-update-btn is-primary"
                onClick={onOpenUpdateModal}
              >
                {t("about.updateNow")}
              </button>
            ) : (
              <button
                type="button"
                className="about-update-btn"
                disabled={checking}
                onClick={() => void handleCheckUpdate()}
              >
                {checking && <LoaderCircle size={12} className="spin" aria-hidden="true" />}
                <span>
                  {checking ? t("about.checkingUpdate") : t("about.checkUpdate")}
                </span>
              </button>
            )}
          </div>
          <div className="about-update-toggle-row">
            <span id={autoCheckLabelId}>{t("about.autoCheckUpdate")}</span>
            <button
              type="button"
              role="switch"
              aria-checked={autoCheck}
              aria-labelledby={autoCheckLabelId}
              title={autoCheck ? "已开启自动检查更新" : "已关闭自动检查更新"}
              disabled={savingAutoCheck}
              className={`about-switch${autoCheck ? " is-on" : ""}`}
              onClick={() => void handleToggleAutoCheck()}
            />
          </div>
        </div>

        <div className="about-author-row">
          <span className="about-author-label">{t("about.authorLabel")}</span>
          <strong className="about-author-name">{t("about.authorName")}</strong>
        </div>

        <div className="about-links">
          <button
            type="button"
            className="about-link-btn"
            title={REPO_URL}
            onClick={() => openExternal(REPO_URL)}
          >
            <ExternalLink size={11} aria-hidden="true" />
            <span>{t("app.projectHome")}</span>
          </button>
          <button
            type="button"
            className="about-link-btn"
            title={RELEASES_URL}
            onClick={() => openExternal(RELEASES_URL)}
          >
            <ExternalLink size={11} aria-hidden="true" />
            <span>{t("about.releaseNotes")}</span>
          </button>
        </div>

        <p className="about-copyright">{t("about.copyrightLine")}</p>
      </div>
    </Modal>
  );
}
