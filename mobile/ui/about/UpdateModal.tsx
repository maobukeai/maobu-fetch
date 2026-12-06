import { useEffect, useState } from "react";
import { AlertCircle, Check, CheckCircle2, Copy, Download, ExternalLink, LoaderCircle, Package, PackageCheck, ShieldCheck } from "lucide-react";
import icon from "../../../src-tauri/icons/app-icon.svg";
import { call, copyToClipboard, message } from "../bridge";
import { getMobileLocale, mobileText, useMobileText, type MobileMessage } from "../locale";
import { bytes } from "../model";
import { Sheet } from "../Sheet";
import {
  computeUpdatePercent, formatReleaseDate, formatReleaseNotesLines, formatShortSha256,
  isValidSha256, resolveReleasePageUrl,
  type AppUpdateCheckResult, type UpdateProgressEvent,
} from "./update-model";
import "./about.css";

export interface UpdateModalProps {
  result: AppUpdateCheckResult;
  progress?: UpdateProgressEvent | null;
  onClose: () => void;
  onNotify: (msg: string) => void;
  backRef?: { current: (() => boolean) | null };
}

type UpdateStage = "idle" | "downloading" | "verified" | "installing" | "error";
type UpdateError = { key: MobileMessage } | { detail: string };
type InstallHint = { key: "update.needInstallPermission" | "update.installerOpened"; detail?: string };

interface DownloadReply {
  path: string;
  version?: string;
  size?: number;
  sha256?: string;
}

interface InstallReply {
  started?: boolean;
  launched?: boolean;
  needs_permission?: boolean;
  message?: string;
}

export function UpdateModal({ result, progress, onClose, onNotify, backRef }: UpdateModalProps) {
  const t = useMobileText();
  const [stage, setStage] = useState<UpdateStage>("idle");
  const [apkPath, setApkPath] = useState("");
  const [verifiedSha, setVerifiedSha] = useState("");
  const [error, setError] = useState<UpdateError | null>(null);
  const [installHint, setInstallHint] = useState<InstallHint | null>(null);
  const [copiedSha, setCopiedSha] = useState(false);

  const latest = result.latest;
  const apk = result.selected_apk;
  const targetVersion = latest?.version || "";
  const releaseDate = formatReleaseDate(latest?.release_date);
  const noteLines = formatReleaseNotesLines(latest?.release_notes);
  const sha256 = (apk?.sha256 || latest?.sha256 || "").trim();
  const hasValidSha = isValidSha256(sha256);
  const canDownload = Boolean(apk?.download_url && hasValidSha);
  const releaseUrl = resolveReleasePageUrl(result);
  const percent = computeUpdatePercent(progress);
  const locked = stage === "downloading" || stage === "installing";

  useEffect(() => {
    if (!backRef) return;
    backRef.current = () => {
      if (!locked) onClose();
      return true;
    };
    return () => { backRef.current = null; };
  }, [backRef, locked, onClose]);

  useEffect(() => {
    setStage("idle");
    setApkPath("");
    setVerifiedSha("");
    setError(null);
    setInstallHint(null);
  }, [targetVersion, apk?.download_url]);

  async function openReleasePage() {
    try {
      await call("open_external_url", { url: releaseUrl });
    } catch (e) {
      onNotify(message(e));
    }
  }

  async function startDownload() {
    if (locked) return;
    if (!apk?.download_url) {
      setStage("error");
      setError({ key: "update.noCompatibleApk" });
      return;
    }
    if (!hasValidSha) {
      setStage("error");
      setError({ key: "update.noDownloadChecksum" });
      return;
    }
    setStage("downloading");
    setError(null);
    setInstallHint(null);
    try {
      const reply = await call<DownloadReply>("app_update_download", {
        url: apk.download_url,
        sha256,
        name: apk.name,
        size: apk.size_bytes ?? apk.size,
      });
      if (!reply?.path) {
        setStage("error");
        setError({ key: "update.noVerifiedPath" });
        return;
      }
      setApkPath(reply.path);
      setVerifiedSha(reply.sha256 || sha256);
      setStage("verified");
      onNotify(mobileText("update.ready"));
    } catch (e) {
      setStage("error");
      setError({ detail: message(e) });
    }
  }

  async function launchInstaller() {
    if (!apkPath || stage === "installing") return;
    setStage("installing");
    setError(null);
    setInstallHint(null);
    try {
      const reply = await call<InstallReply>("app_install_apk", { path: apkPath });
      if (reply?.needs_permission) {
        setStage("verified");
        setInstallHint({ key: "update.needInstallPermission", detail: reply.message });
        onNotify(mobileText("update.permissionToast"));
        return;
      }
      setStage("verified");
      setInstallHint({ key: "update.installerOpened", detail: reply?.message });
    } catch (e) {
      setStage("error");
      setError({ detail: message(e) });
    }
  }

  async function copySha() {
    if (!sha256) return;
    try {
      await copyToClipboard(mobileText("update.clipboardLabel"), sha256);
      setCopiedSha(true);
      window.setTimeout(() => setCopiedSha(false), 1800);
      onNotify(mobileText("update.copied"));
    } catch (e) {
      onNotify(message(e));
    }
  }

  const isEn = getMobileLocale() === "en";
  const subtitleNode = (
    <div className="updateMetaChips">
      <span className="updateVerJump">v{result.current_version} → {isEn ? "New" : "新版"}</span>
      {releaseDate && <span>{releaseDate}</span>}
      {result.abi && <span className="updateAbiTag">{result.abi}</span>}
    </div>
  );
  const errorText = error && ("detail" in error ? error.detail : t(error.key));
  const hintText = installHint && ((getMobileLocale() === "zh-CN" && installHint.detail) || t(installHint.key));
  const footerActions = <div className="updateActions">
    {stage === "verified" || stage === "installing" ? (
      <button type="button" className="primary full updatePrimaryBtn isSuccess" disabled={stage === "installing"} onClick={() => void launchInstaller()}>
        {stage === "installing" ? <LoaderCircle className="spin" /> : <PackageCheck />}
        <span>{t(stage === "installing" ? "update.openingInstaller" : "update.install")}</span>
      </button>
    ) : (
      <button type="button" className="primary full updatePrimaryBtn" disabled={locked || !canDownload} onClick={() => void startDownload()}>
        {stage === "downloading" ? <LoaderCircle className="spin" /> : <Download />}
        <span>{t(stage === "downloading" ? "update.downloading" : stage === "error" ? "update.retry" : "update.download")}</span>
      </button>
    )}
    <div className="updateSubLinks">
      <button type="button" className="updateTextLink" disabled={locked} onClick={() => void openReleasePage()}>
        <ExternalLink size={12.5} aria-hidden="true" />
        <span>{t("update.openReleasePage")}</span>
      </button>
      <span className="updateSubSep" aria-hidden="true" />
      <button type="button" className="updateTextLink" disabled={locked} onClick={onClose}>
        <span>{t(stage === "verified" ? "update.installLater" : "update.later")}</span>
      </button>
    </div>
  </div>;

  return <Sheet
    title={targetVersion ? t("update.newVersion", { version: targetVersion }) : t("update.title")}
    titleIcon={<img src={icon} alt="" className="updateHeroIcon" />}
    subtitle={subtitleNode}
    closeLabel={t("common.close")}
    dismissible={!locked}
    variant="dialog"
    className="updateDialog"
    footer={footerActions}
    close={() => { if (!locked) onClose(); }}
  >
    {noteLines.length > 0 && <div className="filterSection">
      <h3>{t("update.releaseNotes")}</h3>
      <div className="updateNotesBox" role="region" aria-label={t("update.releaseNotes")}>
        {noteLines.map((line, index) => (
          <div key={index} className="updateNoteItem">
            <span className="updateNoteDot" aria-hidden="true" />
            <span>{line.replace(/^[-•*]\s+/, "")}</span>
          </div>
        ))}
      </div>
    </div>}

    <div className="updateAssetBox">
      <div className="updateAssetTop">
        <span className="updateFileName">
          <Package size={14} aria-hidden="true" />
          <strong>{apk?.name || t("update.missingAsset")}</strong>
        </span>
        {(apk?.size_bytes ?? apk?.size) ? <span className="updateSizePill num">{bytes((apk?.size_bytes ?? apk?.size)!)}</span> : null}
      </div>
      {hasValidSha ? <div className="updateHashRow">
        <span className="hash updateHashText" title={sha256}>SHA-256 · {formatShortSha256(sha256)}</span>
        <button
          type="button"
          className={`updateCopyBtn${copiedSha ? " isCopied" : ""}`}
          aria-label={t("update.copyChecksum")}
          onClick={() => void copySha()}
        >
          {copiedSha ? <Check size={12} aria-hidden="true" /> : <Copy size={12} aria-hidden="true" />}
          <span>{copiedSha ? (isEn ? "Copied" : "已复制") : t("common.copy")}</span>
        </button>
      </div> : <p className="warnText updateMissingSha">{t("update.missingChecksum")}</p>}
    </div>

    {stage === "downloading" && <div className="updateProgressBox" role="status" aria-live="polite">
      <div className="between">
        <span className="pair"><LoaderCircle className="spin" />
          {t(progress?.stage === "verifying" ? "update.verifying" : "update.downloadingProgress")}</span>
        <strong className="num">{percent}%</strong>
      </div>
      <div className={`updateBar isActive${progress?.stage === "verifying" ? " isVerifying" : ""}`}>
        <i style={{ width: `${Math.max(4, percent)}%` }} />
      </div>
      <div className="between mutedSmall num">
        <span>
          {progress ? bytes(progress.downloaded) : "0 B"}
          {progress && progress.total > 0 ? ` / ${bytes(progress.total)}` : ""}
        </span>
        <span>{t("update.verifiesAfterDownload")}</span>
      </div>
    </div>}

    {(stage === "verified" || stage === "installing") && <div className="updateVerified" role="status">
      <CheckCircle2 />
      <div>
        <strong>{t("update.verified")}</strong>
        {verifiedSha && <div className="hash updateShaPill">SHA-256 · {formatShortSha256(verifiedSha)}</div>}
        {hintText && <div className="mutedSmall">{hintText}</div>}
      </div>
    </div>}

    {stage === "error" && errorText && <div className="error" role="alert">
      <div className="diagHead"><AlertCircle /><strong>{t("update.failed")}</strong></div>
      <p>{errorText}</p>
    </div>}

    <p className="updateSecurityHint"><ShieldCheck size={12.5} aria-hidden="true" /><span>{t("update.securityHint")}</span></p>
  </Sheet>;
}
