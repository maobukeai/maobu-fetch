import { ChevronDown, ExternalLink, FolderOpen, RotateCcw } from "lucide-react";
import type { DownloadDirConfig, StorageInfo } from "../bridge";
import { ToggleSwitch } from "../components/ToggleSwitch";
import { bytes } from "../model";
import type { SettingsTranslator } from "../settings-workbench";
import { DownloadCacheSettings } from "./DownloadCacheSettings";

export function InlineStorageRow({
  text,
  expanded,
  onToggle,
  dir,
  storage,
  summary,
  totalStorageBytes,
  usedStoragePct,
  busy,
  onPickDir,
  onOpenDir,
  onResetDir,
  onUpdateDirAutoSave,
  onStorageReload,
  onNotify,
  onReview,
}: {
  text: SettingsTranslator;
  expanded: boolean;
  onToggle: () => void;
  dir: DownloadDirConfig;
  storage: StorageInfo | null;
  summary: string;
  totalStorageBytes: number;
  usedStoragePct: number;
  busy: boolean;
  onPickDir: () => void;
  onOpenDir: () => void;
  onResetDir: () => void;
  onUpdateDirAutoSave: (p: Partial<Pick<DownloadDirConfig, "autoSaveOnComplete" | "autoCategorySubfolder">>) => void;
  onStorageReload: () => void;
  onNotify: (msg: string) => void;
  onReview?: () => void;
}) {
  const pathLabel = dir.label || "Download/MaobuFetch";
  const summaryParts = storage
    ? text("storageSummary", {
      used: bytes(storage.used_bytes),
      files: storage.file_count,
      available: bytes(storage.available_bytes),
    }).split(" · ")
    : [];

  return <div className={"settingsHubStorageWrap" + (expanded ? " isExpanded" : "")} data-focus-target="folder">
    <button
      type="button"
      className="settingsHubRow settingsHubStorageToggle"
      data-hub-row="storage"
      aria-expanded={expanded}
      aria-controls="settings-inline-storage-drawer"
      onClick={onToggle}
    >
      <span className="settingsHubIcon tileTone-blue" aria-hidden="true"><FolderOpen /></span>
      <span className="settingsHubRowText">
        <span className="settingsHubStorageTitleLine">
          <span className="settingsHubRowTitle">{text("saveFolder")}</span>
          {expanded && (
            <span className="aboutPill aboutPillAccent settingsHubDirBadge">
              {text(dir.mode === "saf_tree" ? "custom" : "default")}
            </span>
          )}
        </span>
        <small className="settingsHubRowSub">{pathLabel}</small>
      </span>
      <span className="settingsHubRowRight">
        {summary && <span className="settingsHubRowValue">{summary}</span>}
        <ChevronDown className="settingsHubChevron settingsHubAccordionChevron" aria-hidden="true" />
      </span>
    </button>

    {expanded && (
      <div
        id="settings-inline-storage-drawer"
        className="settingsHubStorageDrawer"
        aria-label={text("saveFolder")}
      >
        <div className="settingsHubStorageActions">
          <button type="button" className="primary compactPrimary settingsHubDirBtn" disabled={busy} onClick={onPickDir}>
            <FolderOpen size={14} aria-hidden="true" /><span>{text("changeFolder")}</span>
          </button>
          <button type="button" className="settingsHubDirBtn" disabled={busy} onClick={onOpenDir}>
            <ExternalLink size={14} aria-hidden="true" /><span>{text("openFolder")}</span>
          </button>
          {dir.mode !== "default_downloads" && (
            <button
              type="button"
              className="settingsHubDirResetBtn"
              disabled={busy}
              aria-label={text("resetFolder")}
              title={text("resetFolder")}
              onClick={onResetDir}
            >
              <RotateCcw size={14} aria-hidden="true" />
            </button>
          )}
        </div>

        <div className="settingsHubStorageToggles">
          <ToggleSwitch
            checked={dir.autoSaveOnComplete}
            disabled={busy}
            label={text("autoSave")}
            onChange={v => onUpdateDirAutoSave({ autoSaveOnComplete: v })}
          />
          <ToggleSwitch
            checked={dir.autoCategorySubfolder}
            disabled={busy || !dir.autoSaveOnComplete}
            label={text("autoCategory")}
            onChange={v => onUpdateDirAutoSave({ autoCategorySubfolder: v })}
          />
        </div>

        <div className="settingsHubStorageCache" aria-label={text("storage")} data-focus-target="storageCache">
          {storage && (
            <div className="settingsHubStorageCacheHead">
              <span className="settingsHubStorageCacheMeta">{summaryParts[0]}</span>
              {summaryParts[1] && <span className="settingsHubStorageCacheMeta">{summaryParts[1]}</span>}
            </div>
          )}
          {storage && totalStorageBytes > 0 && (
            <div className="settingsStorageBar" aria-hidden="true"><i style={{ width: `${usedStoragePct}%` }} /></div>
          )}
          <DownloadCacheSettings disabled={busy} onNotify={onNotify} onReview={onReview} onCleared={onStorageReload} />
        </div>
      </div>
    )}
  </div>;
}
