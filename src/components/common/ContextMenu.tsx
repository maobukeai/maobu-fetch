import {
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  type CSSProperties,
  type KeyboardEvent,
  type ReactNode,
} from "react";
import {
  AlertCircle,
  ChevronDown,
  ChevronUp,
  ChevronsDown,
  ChevronsUp,
  CirclePause,
  Copy,
  ExternalLink,
  Film,
  FolderOpen,
  Gauge,
  Image as ImageIcon,
  Info,
  Pause,
  Play,
  RefreshCw,
  ShieldCheck,
  Smartphone,
  Terminal,
  Trash2,
} from "lucide-react";
import { api } from "../../api";
import { t, useLocale } from "../../i18n";
import type { CompletionAction, DownloadTask } from "../../types";
import {
  clampPriority,
  MIN_PRIORITY,
  MAX_PRIORITY,
  PRIORITY_STEP,
} from "../../formatters";
import { FILTER_STATUS_TONES } from "../modals/advanced-filter-model";
import {
  canRefreshTaskUrl,
  clampMenuPosition,
  formatSpeedLimitBadge,
  type ClampedMenuPosition,
} from "../modals/light-modals-model";
import { isImageFile, isMediaTask, isVideoFile } from "./TaskRow";
import { useHttpDownloadPreview } from "../player/http-download-preview";
import { collectSendableTaskLinks } from "../modals/lan-drop-links";
import { buildSafeCurlCommand, canCopyAsCurl } from "../details/task-checksum-model";

export function ContextMenu({
  x,
  y,
  task,
  selectedTaskIds,
  allTasks = [],
  close,
  notify,
  onSetSpeedLimit,
  onDelete,
  onViewDetails,
  onRefreshUrl,
  onSendToPhone,
}: {
  x: number;
  y: number;
  task: DownloadTask;
  selectedTaskIds?: Set<string>;
  allTasks?: DownloadTask[];
  close: () => void;
  notify: (text: string, kind?: "ok" | "error") => void;
  onSetSpeedLimit: (task: DownloadTask) => void;
  onDelete: (taskIds: Set<string>, deleteFile: boolean) => void;
  onViewDetails?: () => void;
  onRefreshUrl?: (task: DownloadTask) => void;
  onSendToPhone?: (links: string[]) => void;
}) {
  useLocale();
  const menuRef = useRef<HTMLDivElement | null>(null);
  const listRef = useRef<HTMLDivElement | null>(null);

  useEffect(() => {
    menuRef.current?.focus({ preventScroll: true });
  }, []);

  const targetTaskIds = useMemo(() => {
    if (
      selectedTaskIds &&
      selectedTaskIds.has(task.id) &&
      selectedTaskIds.size > 1
    ) {
      return selectedTaskIds;
    }
    return new Set([task.id]);
  }, [selectedTaskIds, task.id]);
  const previewAvailable = useHttpDownloadPreview(targetTaskIds.size <= 1 ? task : undefined);

  const targetTasks = useMemo(() => {
    return allTasks.filter((t) => targetTaskIds.has(t.id));
  }, [allTasks, targetTaskIds]);

  const countTag =
    targetTaskIds.size > 1
      ? t("contextMenu.countSuffix", { count: targetTaskIds.size })
      : "";

  const action = async (value: string) => {
    try {
      for (const id of targetTaskIds) {
        await api.action(id, value);
      }
    } catch (error) {
      notify(String(error), "error");
    } finally {
      close();
    }
  };

  const update = async (options: {
    priority?: number;
    perTaskSpeedLimit?: number;
    completionAction?: CompletionAction;
  }) => {
    try {
      for (const id of targetTaskIds) {
        await api.updateTaskOptions(id, options);
      }
    } catch (error) {
      notify(String(error), "error");
    } finally {
      close();
    }
  };

  const changeSpeedLimit = () => {
    onSetSpeedLimit(task);
    close();
  };

  const copyText = async (label: string, text: string) => {
    try {
      await navigator.clipboard.writeText(text);
      notify(t("toasts.copiedLabel", { label }));
    } catch (error) {
      notify(
        `${t("toasts.copyLabelFailed", { label })}：${String(error)}`,
        "error"
      );
    } finally {
      close();
    }
  };

  const copyUrls = async () => {
    try {
      const list = targetTasks.length > 0 ? targetTasks : [task];
      const text = list.map((t) => t.url).join("\n");
      await navigator.clipboard.writeText(text);
      notify(
        list.length > 1
          ? t("toasts.linksCopied", { count: list.length })
          : t("toasts.linkCopied")
      );
    } catch (error) {
      notify(`${t("toasts.copyLinkFailed")}：${String(error)}`, "error");
    } finally {
      close();
    }
  };

  const copyCurl = async () => {
    const cmd = buildSafeCurlCommand(task.url, task.headers);
    if (!cmd) {
      close();
      return;
    }
    try {
      await navigator.clipboard.writeText(cmd);
      notify("已复制 cURL 命令（已剔除敏感凭据）");
    } catch (error) {
      notify(`复制 cURL 失败：${String(error)}`, "error");
    } finally {
      close();
    }
  };

  const buildFilePath = () => {
    const sep =
      task.destination.endsWith("\\") || task.destination.endsWith("/")
        ? ""
        : "\\";
    return `${task.destination}${sep}${task.file_name}`;
  };

  const showDiagnosis = () => {
    const detail = task.error || t("toasts.diagnosisNoDetail");
    notify(t("toasts.diagnosisPrefix", { detail }), "error");
    close();
  };

  const confirmDelete = (deleteFile: boolean) => {
    onDelete(targetTaskIds, deleteFile);
    close();
  };

  const sections: ReactNode[] = [];
  const pushSep = () =>
    sections.push(
      <div key={`sep-${sections.length}`} className="context-menu-separator" />
    );

  switch (task.status) {
    case "downloading":
    case "verifying":
    case "waiting-network":
      sections.push(
        <button key="pause" onClick={() => void action("pause")}>
          <Pause size={13} />
          {t("contextMenu.pause")}
        </button>
      );
      if (task.task_kind === "bt" || previewAvailable) {
        sections.push(
          <button
            key="stream-play"
            onClick={() => void (previewAvailable ? api.openHttpDownloadPreview(task.id) : api.openFile(task.id))
              .then(close).catch((error) => notify(String(error), "error"))}
          >
            <Film size={13} />
            {t("contextMenu.streamPlay")}
          </button>
        );
      }
      break;
    case "paused":
      sections.push(
        <button key="resume" onClick={() => void action("resume")}>
          <Play size={13} />
          {t("contextMenu.resume")}
        </button>
      );
      break;
    case "interrupted":
      sections.push(
        <button key="resume" onClick={() => void action("resume")}>
          <Play size={13} />
          {t("contextMenu.resume")}
        </button>
      );
      break;
    case "paused-by-low-disk":
      sections.push(
        <button key="resume" onClick={() => void action("resume")}>
          <Play size={13} />
          {t("contextMenu.resume")}
        </button>
      );
      sections.push(
        <button key="change-dir" disabled title={t("contextMenu.changeDirTitle")}>
          <FolderOpen size={13} />
          {t("contextMenu.changeDir")}
        </button>
      );
      break;
    case "paused-by-metered":
      sections.push(
        <button key="resume" onClick={() => void action("resume")}>
          <Play size={13} />
          {t("contextMenu.resumeDownload")}
        </button>
      );
      break;
    case "failed":
      sections.push(
        <button key="diagnose" onClick={() => showDiagnosis()}>
          <AlertCircle size={13} />
          {t("contextMenu.diagnose")}
        </button>
      );
      sections.push(
        <button key="retry" onClick={() => void action("retry")}>
          <RefreshCw size={13} />
          {t("contextMenu.retry")}
        </button>
      );
      break;
    case "remote-changed":
      sections.push(
        <button key="redownload" onClick={() => void action("redownload")}>
          <RefreshCw size={13} />
          {t("contextMenu.redownload")}
        </button>
      );
      sections.push(
        <button key="keep-cancel" onClick={() => void action("cancel")}>
          <CirclePause size={13} />
          {t("contextMenu.keepOldFile")}
        </button>
      );
      break;
    case "completed":
      if (targetTaskIds.size <= 1) {
        if (isVideoFile(task.file_name) || isMediaTask(task)) {
          sections.push(
            <button
              key="open-media-player"
              onClick={() => {
                const fullPath = buildFilePath();
                void api
                  .openMediaPlayer(fullPath, task.file_name)
                  .then(close)
                  .catch((e) => notify(String(e), "error"));
              }}
            >
              <Film size={13} className="text-sky-400" />
              {t("contextMenu.playWithBuiltin") || "内置播放器播放"}
            </button>
          );
        }
        if (isImageFile(task.file_name)) {
          sections.push(
            <button
              key="open-image-viewer"
              onClick={() => {
                const fullPath = buildFilePath();
                void api
                  .openImageViewer(fullPath, task.file_name)
                  .then(close)
                  .catch((e) => notify(String(e), "error"));
              }}
            >
              <ImageIcon size={13} className="text-sky-400" />
              {t("contextMenu.viewWithBuiltin")}
            </button>
          );
        }
        sections.push(
          <button
            key="open-file"
            onClick={() =>
              void api
                .openFile(task.id)
                .then(close)
                .catch((e) => notify(String(e), "error"))
            }
          >
            <ExternalLink size={13} />
            {t("contextMenu.openFile")}
          </button>
        );
        sections.push(
          <button
            key="open-folder"
            onClick={() =>
              void api
                .openFolder(task.id)
                .then(close)
                .catch((e) => notify(String(e), "error"))
            }
          >
            <FolderOpen size={13} />
            {t("contextMenu.openFolder")}
          </button>
        );
      }
      sections.push(
        <button
          key="copy-path"
          onClick={() => {
            if (targetTaskIds.size <= 1) {
              void copyText(t("contextMenu.filePathLabel"), buildFilePath());
            } else {
              const paths = targetTasks
                .map((t) => {
                  const sep =
                    t.destination.endsWith("\\") || t.destination.endsWith("/")
                      ? ""
                      : "\\";
                  return `${t.destination}${sep}${t.file_name}`;
                })
                .join("\n");
              void copyText(t("contextMenu.filePathLabel"), paths);
            }
          }}
        >
          <Copy size={13} />
          {t("contextMenu.copyFilePath")}
          {countTag}
        </button>
      );
      if (targetTaskIds.size <= 1 && task.task_kind !== "bt") {
        sections.push(
          <button
            key="verify"
            onClick={() =>
              void api
                .verify(task.id)
                .then((hash) => {
                  notify(
                    hash
                      ? t("toasts.verifyComplete", { hash: hash.slice(0, 12) })
                      : t("toasts.verifyDone")
                  );
                })
                .catch((e) => notify(String(e), "error"))
                .finally(close)
            }
          >
            <ShieldCheck size={13} />
            <span className="context-menu-item-label">校验文件 SHA-256</span>
          </button>
        );
      }
      sections.push(
        <button key="redownload" onClick={() => void action("redownload")}>
          <RefreshCw size={13} />
          {t("contextMenu.redownload")}
          {countTag}
        </button>
      );
      break;
    case "cancelled":
      sections.push(
        <button key="redownload" onClick={() => void action("redownload")}>
          <RefreshCw size={13} />
          {t("contextMenu.redownload")}
          {countTag}
        </button>
      );
      if (targetTaskIds.size <= 1) {
        sections.push(
          <button
            key="open-folder"
            onClick={() =>
              void api
                .openFolder(task.id)
                .then(close)
                .catch((e) => notify(String(e), "error"))
            }
          >
            <FolderOpen size={13} />
            {t("contextMenu.openFolder")}
          </button>
        );
      }
      sections.push(
        <button
          key="copy-path"
          onClick={() => {
            if (targetTaskIds.size <= 1) {
              void copyText(t("contextMenu.filePathLabel"), buildFilePath());
            } else {
              const paths = targetTasks
                .map((t) => {
                  const sep =
                    t.destination.endsWith("\\") || t.destination.endsWith("/")
                      ? ""
                      : "\\";
                  return `${t.destination}${sep}${t.file_name}`;
                })
                .join("\n");
              void copyText(t("contextMenu.filePathLabel"), paths);
            }
          }}
        >
          <Copy size={13} />
          {t("contextMenu.copyFilePath")}
          {countTag}
        </button>
      );
      break;
    case "queued":
    case "scheduled":
    default:
      break;
  }

  if (!["cancelled", "completed"].includes(task.status)) {
    sections.push(
      <div key="priority-row" className="context-menu-row-item">
        <span className="context-menu-row-label">
          {t("contextMenu.queueOrder")}
        </span>
        <div className="context-menu-row-buttons">
          <button
            onClick={() => void update({ priority: MIN_PRIORITY })}
            title={t("contextMenu.toTop")}
          >
            <ChevronsUp size={13} />
          </button>
          <button
            onClick={() =>
              void update({
                priority: clampPriority(task.priority - PRIORITY_STEP),
              })
            }
            title={t("contextMenu.moveUp")}
          >
            <ChevronUp size={13} />
          </button>
          <button
            onClick={() =>
              void update({
                priority: clampPriority(task.priority + PRIORITY_STEP),
              })
            }
            title={t("contextMenu.moveDown")}
          >
            <ChevronDown size={13} />
          </button>
          <button
            onClick={() => void update({ priority: MAX_PRIORITY })}
            title={t("contextMenu.toBottom")}
          >
            <ChevronsDown size={13} />
          </button>
        </div>
      </div>
    );
    const speedBadge = formatSpeedLimitBadge(
      task.per_task_speed_limit,
      t("details.noSpeedLimit")
    );
    sections.push(
      <button key="speed-limit" onClick={() => void changeSpeedLimit()}>
        <Gauge size={13} />
        <span className="context-menu-item-label">
          {t("contextMenu.speedLimitLabel")}
        </span>
        <span
          className="context-menu-badge"
          data-active={task.per_task_speed_limit > 0 ? "true" : "false"}
        >
          {speedBadge}
        </span>
      </button>
    );
    sections.push(
      <button
        key="completion"
        onClick={() =>
          void update({
            completionAction:
              task.completion_action === "open-folder"
                ? "none"
                : "open-folder",
          })
        }
      >
        <FolderOpen size={13} />
        {task.completion_action === "open-folder"
          ? t("contextMenu.completionOpenFolderOff")
          : t("contextMenu.completionOpenFolderOn")}
      </button>
    );
  }

  if (onRefreshUrl && targetTaskIds.size <= 1 && canRefreshTaskUrl(task)) {
    sections.push(
      <button
        key="refresh-url"
        onClick={() => {
          onRefreshUrl(task);
          close();
        }}
      >
        <RefreshCw size={13} />
        {t("contextMenu.refreshUrl") || "刷新下载链接"}
      </button>
    );
  }

  if (onViewDetails) {
    sections.push(
      <button
        key="view-details"
        onClick={() => {
          onViewDetails();
          close();
        }}
      >
        <Info size={13} />
        {t("toasts.viewDetails")}
      </button>
    );
  }

  const sendableLinks = collectSendableTaskLinks(
    targetTasks.length > 0 ? targetTasks : [task]
  );

  if (sections.length > 0) pushSep();
  sections.push(
    <button key="copy-url" onClick={() => void copyUrls()}>
      <Copy size={13} />
      <span className="context-menu-item-label">
        {t("contextMenu.copyLink")}
        {countTag}
      </span>
      <kbd className="context-menu-kbd">Ctrl+C</kbd>
    </button>
  );
  if (targetTaskIds.size <= 1 && canCopyAsCurl(task)) {
    sections.push(
      <button key="copy-curl" onClick={() => void copyCurl()}>
        <Terminal size={13} />
        <span className="context-menu-item-label">
          复制为 cURL（不含敏感凭据）
        </span>
      </button>
    );
  }
  if (onSendToPhone && sendableLinks.length > 0) {
    sections.push(
      <button
        key="send-to-phone"
        onClick={() => {
          onSendToPhone(sendableLinks);
          close();
        }}
      >
        <Smartphone size={13} />
        <span className="context-menu-item-label">
          {t("contextMenu.sendToPhone")}
          {countTag}
        </span>
      </button>
    );
  }

  const isHistoryOrCancelled = task.status === "cancelled";
  pushSep();
  sections.push(
    <button
      key="delete-record"
      className="danger"
      onClick={() => void confirmDelete(false)}
    >
      <Trash2 size={13} />
      <span className="context-menu-item-label">
        {isHistoryOrCancelled
          ? t("dialogs.deletePermanently") || "彻底删除记录"
          : t("dialogs.deleteRecordOnly")}
        {countTag}
      </span>
      <kbd className="context-menu-kbd">Del</kbd>
    </button>
  );
  sections.push(
    <button
      key="delete-file"
      className="danger"
      onClick={() => void confirmDelete(true)}
    >
      <Trash2 size={13} />
      <span className="context-menu-item-label">
        {isHistoryOrCancelled
          ? t("dialogs.deletePermanentlyAndFile") || "彻底删除记录与本地文件"
          : t("dialogs.deleteRecordAndFile")}
        {countTag}
      </span>
    </button>
  );

  let separatorCount = 0;
  for (const node of sections) {
    if ((node as { props?: { className?: string } })?.props?.className === "context-menu-separator")
      separatorCount++;
  }
  const buttonCount = sections.length - separatorCount;
  const menuWidth = 248;
  const headerHeight = 32;
  const itemHeight = 30;
  const separatorHeight = 7;
  const padding = 8;
  const topPadding = 40;
  const estimatedHeight = Math.min(
    headerHeight + buttonCount * itemHeight + separatorCount * separatorHeight + padding,
    Math.max(120, window.innerHeight - topPadding - padding)
  );
  const estimatedPos = clampMenuPosition(
    x,
    y,
    menuWidth,
    estimatedHeight,
    window.innerWidth,
    window.innerHeight,
    padding,
    topPadding
  );

  const [measuredPos, setMeasuredPos] = useState<ClampedMenuPosition | null>(null);

  useLayoutEffect(() => {
    const clampToMeasuredRect = () => {
      const el = menuRef.current;
      if (!el) return;
      const rect = el.getBoundingClientRect();
      const w = el.offsetWidth || rect.width;
      const h = el.offsetHeight || rect.height;
      const vw = window.innerWidth;
      const vh = window.innerHeight;
      const clamped = clampMenuPosition(
        x,
        y,
        w,
        h,
        vw,
        vh,
        padding,
        topPadding
      );
      const safeLeft = Math.round(
        Math.max(padding, Math.min(clamped.left, Math.max(padding, vw - w - padding)))
      );
      const safeTop = Math.round(
        Math.max(
          topPadding,
          Math.min(clamped.top, Math.max(topPadding, vh - h - padding))
        )
      );
      setMeasuredPos((prev) => {
        if (
          prev &&
          prev.left === safeLeft &&
          prev.top === safeTop &&
          prev.originX === clamped.originX &&
          prev.originY === clamped.originY
        ) {
          return prev;
        }
        return {
          left: safeLeft,
          top: safeTop,
          originX: clamped.originX,
          originY: clamped.originY,
        };
      });
    };

    clampToMeasuredRect();
    window.addEventListener("resize", clampToMeasuredRect);
    return () => window.removeEventListener("resize", clampToMeasuredRect);
  }, [x, y, sections.length]);

  const pos = measuredPos ?? estimatedPos;

  const isMultiSelected = targetTaskIds.size > 1;
  const headerLabel = isMultiSelected
    ? t("dialogs.selectedItemsCount", { count: targetTaskIds.size })
    : task.file_name;
  const headerMeta = isMultiSelected
    ? `${targetTaskIds.size}`
    : t(`status.${task.status}`);
  const headerTone = isMultiSelected
    ? "accent"
    : FILTER_STATUS_TONES[task.status];

  const handleKeyDown = (e: KeyboardEvent<HTMLDivElement>) => {
    if (e.key === "Escape") {
      e.preventDefault();
      e.stopPropagation();
      close();
      return;
    }
    const buttons = Array.from(
      listRef.current?.querySelectorAll<HTMLButtonElement>(
        "button:not(:disabled)"
      ) ?? []
    );
    if (buttons.length === 0) return;
    if (e.key === "Home" || e.key === "End") {
      e.preventDefault();
      buttons[e.key === "Home" ? 0 : buttons.length - 1]?.focus();
      return;
    }
    if (e.key !== "ArrowDown" && e.key !== "ArrowUp") return;
    e.preventDefault();
    const activeIndex = buttons.indexOf(
      document.activeElement as HTMLButtonElement
    );
    const delta = e.key === "ArrowDown" ? 1 : -1;
    const nextIndex =
      activeIndex === -1
        ? e.key === "ArrowDown"
          ? 0
          : buttons.length - 1
        : (activeIndex + delta + buttons.length) % buttons.length;
    buttons[nextIndex]?.focus();
  };

  const menuStyle: CSSProperties & { "--ctx-origin": string } = {
    left: pos.left,
    top: pos.top,
    "--ctx-origin": `${pos.originY} ${pos.originX}`,
  };

  return (
    <div
      ref={menuRef}
      tabIndex={-1}
      className="context-menu"
      style={menuStyle}
      onClick={(e) => e.stopPropagation()}
      onKeyDown={handleKeyDown}
    >
      <div className="context-menu-header">
        <span
          className="context-menu-status-dot"
          data-tone={headerTone}
          aria-hidden="true"
        />
        <span
          className="context-menu-header-name"
          title={isMultiSelected ? undefined : task.file_name}
        >
          {headerLabel}
        </span>
        <span className="context-menu-header-meta">{headerMeta}</span>
      </div>
      <div ref={listRef} className="context-menu-list" role="menu">
        {sections}
      </div>
    </div>
  );
}
