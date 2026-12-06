import { Fragment, useCallback, useEffect, useLayoutEffect, useRef, useState, type ReactNode } from "react";
import {
  Archive, ArrowDown, ArrowUp, ArrowUpToLine, CircleStop, Copy, ExternalLink, Eye, FolderOutput, Info,
  Laptop, ListOrdered, Play, RotateCw, Share2, Trash2,
} from "lucide-react";
import type { DownloadTask } from "../bridge";
import { active, canRedownloadCompletedTask, previewKind, taskControl, type QueueDirection, type TaskControlAction } from "../model";
import { taskControlLabel, taskTitle, useTaskText } from "../task-list-text";
import { useWorkspaceText } from "../workspace-text";
import { singleTaskMediaFile, type TaskMediaFile } from "../task-media-file";
import "./ui-primitives.css";

export interface ActionMenuItem {
  id: string;
  label: string;
  hint?: string;
  icon?: ReactNode;
  danger?: boolean;
  disabled?: boolean;
  onSelect: () => void;
}

export interface ActionMenuGroup {
  title?: string;
  showTitle?: boolean;
  items: ActionMenuItem[];
}

export interface ActionMenuProps {
  title: string;
  subtitle?: string;
  anchorTaskId?: string;
  groups: ActionMenuGroup[];
  close: () => void;
}

function escapeAttrValue(value: string): string {
  if (typeof CSS !== "undefined" && typeof CSS.escape === "function") return CSS.escape(value);
  return value.replace(/["\\]/g, "\\$&");
}

export function ActionMenu({ title, anchorTaskId, groups, close }: ActionMenuProps) {
  const popoverRef = useRef<HTMLDivElement>(null);
  const [pos, setPos] = useState<{ top: number; right: number; flipUp: boolean }>({
    top: 56,
    right: 10,
    flipUp: false,
  });

  const updatePos = useCallback(() => {
    const menuEl = popoverRef.current;
    if (!menuEl) return;
    const host = (menuEl.offsetParent as HTMLElement | null) ?? menuEl.parentElement;
    if (!host) return;
    const hostRect = host.getBoundingClientRect();
    const menuHeight = Math.min(menuEl.offsetHeight || 220, Math.max(120, hostRect.height - 20));
    if (!anchorTaskId) {
      setPos({ top: 56, right: 10, flipUp: false });
      return;
    }
    const anchor = document.querySelector(`[data-task-menu-id="${escapeAttrValue(anchorTaskId)}"]`);
    if (!(anchor instanceof HTMLElement)) {
      setPos({ top: 56, right: 10, flipUp: false });
      return;
    }
    const btnRect = anchor.getBoundingClientRect();
    const right = Math.max(8, Math.round(hostRect.right - btnRect.right));
    const spaceBelow = hostRect.bottom - btnRect.bottom - 14;
    const spaceAbove = btnRect.top - hostRect.top - 10;
    const flipUp = spaceBelow < menuHeight && spaceAbove > spaceBelow;
    const rawTop = flipUp
      ? Math.round(btnRect.top - hostRect.top - menuHeight - 4)
      : Math.round(btnRect.bottom - hostRect.top + 4);
    const maxTop = Math.max(8, Math.round(hostRect.height - menuHeight - 10));
    const top = Math.max(8, Math.min(rawTop, maxTop));
    setPos(prev => (prev.top === top && prev.right === right && prev.flipUp === flipUp ? prev : { top, right, flipUp }));
  }, [anchorTaskId]);

  useLayoutEffect(() => {
    updatePos();
  }, [updatePos, groups.length]);

  useEffect(() => {
    const onPointerDown = (event: PointerEvent) => {
      const target = event.target;
      if (!(target instanceof Element)) return;
      if (popoverRef.current?.contains(target)) return;
      if (anchorTaskId && target.closest(`[data-task-menu-id="${escapeAttrValue(anchorTaskId)}"]`)) return;
      close();
    };
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === "Escape") close();
    };
    const onRelayout = () => updatePos();
    document.addEventListener("pointerdown", onPointerDown);
    window.addEventListener("keydown", onKeyDown);
    window.addEventListener("resize", onRelayout);
    window.addEventListener("scroll", onRelayout, true);
    return () => {
      document.removeEventListener("pointerdown", onPointerDown);
      window.removeEventListener("keydown", onKeyDown);
      window.removeEventListener("resize", onRelayout);
      window.removeEventListener("scroll", onRelayout, true);
    };
  }, [anchorTaskId, close, updatePos]);

  const nonEmpty = groups.filter(g => g.items.length > 0);
  return (
    <div
      ref={popoverRef}
      role="menu"
      aria-label={title}
      data-state="open"
      className={"mbActionSheet" + (pos.flipUp ? " isFlipUp" : "")}
      style={{ top: `${pos.top}px`, right: `${pos.right}px` }}
    >
      {nonEmpty.map((group, gi) => (
        <Fragment key={group.title || gi}>
          {gi > 0 && <div className="mbActionSep" role="separator" />}
          {group.showTitle && group.title && <div className="mbActionGroupTitle">{group.title}</div>}
          {group.items.map(item => (
            <button
              key={item.id}
              type="button"
              role="menuitem"
              disabled={item.disabled}
              title={item.hint}
              className={"mbActionItem" + (item.danger ? " isDanger" : "")}
              onClick={() => {
                close();
                item.onSelect();
              }}
            >
              {item.icon && <span className="mbActionItemIcon" aria-hidden="true">{item.icon}</span>}
              <strong className="mbActionItemLabel">{item.label}</strong>
            </button>
          ))}
        </Fragment>
      ))}
    </div>
  );
}

export function TaskQuickMenu({
  task: t,
  onDetail,
  onAction,
  onPlay,
  onViewImage,
  systemMediaOpen,
  onOpenSystem,
  onPinTop,
  queue,
  onShare,
  onExport,
  onSendToDesktop,
  onCopyUrl,
  onArchive,
  onRemove,
  close,
}: {
  task: DownloadTask;
  onDetail: () => void;
  onAction: (action: TaskControlAction | "finish") => void;
  onPlay: () => void;
  onViewImage: () => void;
  systemMediaOpen: boolean;
  onOpenSystem: (file: TaskMediaFile) => void;
  onPinTop: () => void;
  queue: {
    up: boolean; down: boolean; position: number; count: number;
    onMove: (direction: QueueDirection) => void;
    onPickPlacement: () => void;
  } | null;
  onShare: () => void;
  onExport: () => void;
  onSendToDesktop: () => void;
  onCopyUrl: () => void;
  onArchive: () => void;
  onRemove: () => void;
  close: () => void;
}) {
  const text = useWorkspaceText();
  const taskText = useTaskText();
  const done = t.status === "completed";
  const historical = t.status === "cancelled";
  const working = active(t);
  const control = taskControl(t);
  const live = !!t.media?.is_live;
  const title = taskTitle(t, taskText);
  const readyFile = done ? singleTaskMediaFile(t) : undefined;
  const kind = readyFile ? previewKind(readyFile.file_name) : null;

  const primary: ActionMenuItem[] = [];
  const systemOpen = kind && readyFile ? {
    id: "system-open", label: text("openSystem"), icon: <ExternalLink />, onSelect: () => onOpenSystem(readyFile),
  } : null;
  if (systemOpen && systemMediaOpen) primary.push(systemOpen);
  if (done && (kind === "video" || kind === "audio")) {
    primary.push({ id: "play", label: text("playBuiltIn"), hint: text("playHint"), icon: <Play />, onSelect: onPlay });
  } else if (done && kind === "image") {
    primary.push({ id: "view", label: text("viewImage"), icon: <Eye />, onSelect: onViewImage });
  }
  if (systemOpen && !systemMediaOpen) primary.push(systemOpen);
  if (control && control.action !== "pause" && control.action !== "resume") {
    primary.push({
      id: "toggle",
      label: taskControlLabel(t, control.action, taskText),
      icon: <RotateCw />,
      onSelect: () => onAction(control.action),
    });
  } else if (!control && canRedownloadCompletedTask(t)) {
    primary.push({ id: "redownload", label: text("redownload"), icon: <RotateCw />, onSelect: () => onAction("redownload") });
  }
  if (!done) {
    if (live && (working || t.downloaded_bytes > 0)) {
      primary.push({ id: "finish", label: text("finishRecording"), icon: <CircleStop />, onSelect: () => onAction("finish") });
    }
    if (!historical) primary.push({ id: "pin", label: text("pinQueue"), icon: <ArrowUpToLine />, onSelect: onPinTop });
  }
  primary.push(done && !readyFile
    ? { id: "detail", label: text("chooseFile"), hint: text("chooseFileHint"), icon: <FolderOutput />, onSelect: onDetail }
    : { id: "detail", label: text("details"), hint: text("detailsHint"), icon: <Info />, onSelect: onDetail });

  const shareGroup: ActionMenuItem[] = [];
  if (readyFile) {
    shareGroup.push({ id: "share", label: text("shareFile"), hint: text("shareHint"), icon: <Share2 />, onSelect: onShare });
    shareGroup.push({ id: "export", label: text("saveToPhone"), icon: <FolderOutput />, onSelect: onExport });
  }
  if (t.url) {
    shareGroup.push({ id: "copy", label: text("copyLink"), icon: <Copy />, onSelect: onCopyUrl });
    shareGroup.push({ id: "lan", label: text("sendToPc"), icon: <Laptop />, onSelect: onSendToDesktop });
  }
  const movement: ActionMenuItem[] = queue ? [
    { id: "up", label: text("moveUp"), icon: <ArrowUp />, disabled: !queue.up, onSelect: () => queue.onMove("up") },
    { id: "down", label: text("moveDown"), icon: <ArrowDown />, disabled: !queue.down, onSelect: () => queue.onMove("down") },
    { id: "placement", label: text("queueMoveTitle"), icon: <ListOrdered />, disabled: !queue.up && !queue.down, onSelect: queue.onPickPlacement },
  ] : [];

  const removeGroup: ActionMenuItem[] = [];
  if (!historical) removeGroup.push({ id: "archive", label: text("archive"), hint: text("archiveFilesHint"), icon: <Archive />, onSelect: onArchive });
  removeGroup.push({ id: "remove", label: text("remove"), danger: true, icon: <Trash2 />, onSelect: onRemove });

  return (
    <ActionMenu
      title={title}
      anchorTaskId={t.id}
      close={close}
      groups={[
        { title: text("taskControls"), items: primary },
        { title: queue ? text("queueGroup", { position: queue.position, count: queue.count }) : undefined, showTitle: Boolean(queue), items: movement },
        { title: text("sharing"), items: shareGroup },
        { items: removeGroup },
      ]}
    />
  );
}
