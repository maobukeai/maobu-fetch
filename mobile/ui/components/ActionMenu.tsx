import type { ReactNode } from "react";
import {
  Archive, ArrowDown, ArrowUp, ArrowUpToLine, ChevronRight, CircleStop, Copy, ExternalLink, Eye, FolderOutput, Info,
  Laptop, ListOrdered, Pause, Play, RotateCw, Share2, Trash2,
} from "lucide-react";
import type { DownloadTask } from "../bridge";
import { active, canRedownloadCompletedTask, previewKind, taskControl, type QueueDirection, type TaskControlAction } from "../model";
import { taskControlLabel, taskStatusLabel, taskTitle, useTaskText } from "../task-list-text";
import { useWorkspaceText } from "../workspace-text";
import { singleTaskMediaFile, type TaskMediaFile } from "../task-media-file";
import { Sheet } from "../Sheet";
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
  items: ActionMenuItem[];
}

export interface ActionMenuProps {
  title: string;
  subtitle?: string;
  groups: ActionMenuGroup[];
  close: () => void;
}

export function ActionMenu({ title, subtitle, groups, close }: ActionMenuProps) {
  const text = useWorkspaceText();
  const nonEmpty = groups.filter(g => g.items.length > 0);
  return (
    <Sheet variant="dialog" title={title} subtitle={subtitle} close={close} className="mbActionSheet">
      <div className="mbActionGroups">
        {nonEmpty.map((group, gi) => {
          const isQuickStrip = gi === 0 && group.items.length >= 2;
          return (
            <section key={group.title || gi} className="mbActionGroup" aria-label={group.title || text("quickActions")}>
              {isQuickStrip ? (
                <div className="mbActionQuickGrid">
                  {group.items.map((item, idx) => {
                    const isWide = group.items.length >= 3 && group.items.length % 2 === 1 && idx === group.items.length - 1;
                    return (
                      <button
                        key={item.id}
                        type="button"
                        disabled={item.disabled}
                        title={item.hint}
                        className={"mbActionItem mbActionTile" + (isWide ? " isWide" : "") + (item.danger ? " isDanger" : "")}
                        onClick={() => {
                          close();
                          item.onSelect();
                        }}
                      >
                        {item.icon && <span className="mbActionItemIcon" aria-hidden="true">{item.icon}</span>}
                        <strong>{item.label}</strong>
                      </button>
                    );
                  })}
                </div>
              ) : (
                <>
                  {group.title && <h3 className="mbActionGroupTitle">{group.title}</h3>}
                  <div className="mbActionCard">
                    {group.items.map(item => (
                      <button
                        key={item.id}
                        type="button"
                        disabled={item.disabled}
                        title={item.hint}
                        className={"mbActionItem" + (item.danger ? " isDanger" : "")}
                        onClick={() => {
                          close();
                          item.onSelect();
                        }}
                      >
                        <span className="mbActionItemMain">
                          {item.icon && <span className="mbActionItemIcon" aria-hidden="true">{item.icon}</span>}
                          <span className="mbActionItemText">
                            <strong>{item.label}</strong>
                          </span>
                        </span>
                        <ChevronRight className="mbActionChevron" aria-hidden="true" />
                      </button>
                    ))}
                  </div>
                </>
              )}
            </section>
          );
        })}
      </div>
    </Sheet>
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
  if (control) {
    primary.push({
      id: "toggle",
      label: taskControlLabel(t, control.action, taskText),
      icon: control.action === "pause" ? <Pause /> : control.action === "resume" ? <Play /> : <RotateCw />,
      onSelect: () => onAction(control.action),
    });
  } else if (canRedownloadCompletedTask(t)) {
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
      subtitle={taskStatusLabel(t.status, taskText)}
      close={close}
      groups={[
        { title: text("taskControls"), items: primary },
        { title: queue ? text("queueGroup", { position: queue.position, count: queue.count }) : undefined, items: movement },
        { title: text("sharing"), items: shareGroup },
        { items: removeGroup },
      ]}
    />
  );
}
