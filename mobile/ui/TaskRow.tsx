import { useEffect, useRef, type PointerEvent } from "react";
import {
  Check, CircleStop, ExternalLink, Eye, File, FileArchive, FileAudio, FileDown, FileImage,
  FileVideo, LoaderCircle, MoreVertical, Network, Pause, Play, RotateCw,
} from "lucide-react";
import type { DownloadTask, Tag } from "./bridge";
import { active, bytes, isBtMetadataFetching, previewKind, taskControl, type TaskControlAction } from "./model";
import { taskControlLabel, taskPeerCount, taskSeedCount, taskStatusLabel, taskTitle, useTaskText } from "./task-list-text";
import { singleTaskMediaFile, type TaskMediaFile } from "./task-media-file";

export function TaskRow({
  task: t,
  tags = [],
  open,
  action,
  onOpenMedia,
  systemMediaOpen,
  onMenu,
  onLongSelect,
  selecting,
  selected,
}: {
  task: DownloadTask;
  tags?: Tag[];
  open: () => void;
  action: (action: TaskControlAction | "finish") => void;
  onOpenMedia: (file: TaskMediaFile, kind: "audio" | "image" | "video") => void;
  systemMediaOpen: boolean;
  onMenu?: () => void;
  onLongSelect: () => void;
  selecting: boolean;
  selected: boolean;
}) {
  const text = useTaskText();
  const pressTimer = useRef(0);
  const pressOrigin = useRef<{ x: number; y: number } | null>(null);
  const longPressed = useRef(false);
  useEffect(() => () => window.clearTimeout(pressTimer.current), []);

  const done = t.status === "completed";
  const title = taskTitle(t, text);
  const bt = t.task_kind === "bt";
  const live = !!t.media?.is_live;
  const readyMedia = done ? singleTaskMediaFile(t) : undefined;
  const mediaKind = readyMedia ? previewKind(readyMedia.file_name) : null;
  const isArchive = /\.(zip|rar|7z|tar|gz|iso|apk)$/i.test(title);
  const Icon = bt ? Network
    : /\.(mp4|mkv|webm|ts|mov|flv|m4v)$/i.test(title) ? FileVideo
    : /\.(mp3|m4a|ogg|opus|wav|aac|flac)$/i.test(title) ? FileAudio
    : isArchive ? FileArchive
    : /\.(png|jpg|jpeg|webp|gif|bmp|avif)$/i.test(title) ? FileImage : File;
  const tileKindClass = !selecting && !done && t.status !== "failed"
    ? (bt ? " kind-bt" : isArchive ? " kind-archive" : "")
    : "";
  const percent = !live && t.total_bytes > 0
    ? Math.max(0, Math.min(100, Math.floor((t.downloaded_bytes * 100) / t.total_bytes)))
    : null;
  const working = active(t);
  const fetchingMeta = isBtMetadataFetching(t);
  const control = taskControl(t);
  const canFinishLive = !done && live && (working || t.downloaded_bytes > 0);
  const MediaActionIcon = systemMediaOpen ? ExternalLink : mediaKind === "image" ? Eye : Play;
  const mediaActionLabel = text(systemMediaOpen ? "task.openSystem" : mediaKind === "image" ? "task.openImage" : "task.playMedia");

  const leftMetaParts: string[] = [];
  let speedText = "";
  let rightSubText = "";
  if (fetchingMeta) {
    leftMetaParts.push(text("task.metadataFetching"));
    if (t.bt_runtime?.dht_nodes) leftMetaParts.push(`DHT ${t.bt_runtime.dht_nodes}`);
    if (t.bt_runtime && t.bt_runtime.num_peers > 0) {
      leftMetaParts.push(taskPeerCount(t.bt_runtime.num_peers, text));
    }
  } else {
    if (!(live && !done && working) && !done) {
      const statusLabel = t.bt_runtime?.seeding ? text("task.seeding") : taskStatusLabel(t.status, text);
      leftMetaParts.push(percent !== null ? `${statusLabel} ${percent}%` : statusLabel);
    }
    if (t.total_bytes > 0) {
      leftMetaParts.push(done ? bytes(t.total_bytes) : `${bytes(t.downloaded_bytes)}/${bytes(t.total_bytes)}`);
    } else if (t.downloaded_bytes > 0) {
      leftMetaParts.push(bytes(t.downloaded_bytes));
    }
    if (bt && t.bt_runtime && working && (t.bt_runtime.fetched_bytes ?? 0) > t.downloaded_bytes) {
      leftMetaParts.push(text("task.buffering", { size: bytes(t.bt_runtime.fetched_bytes!) }));
    }
    if (t.speed > 0 && working) speedText = `${bytes(t.speed)}/s`;
    if (!bt && !live && working && t.active_connections > 1) {
      rightSubText = text("task.connections", { count: t.active_connections });
    } else if (bt && t.bt_runtime && (working || t.bt_runtime.seeding)) {
      rightSubText = t.bt_runtime.seeds_known
        ? `${taskPeerCount(t.bt_runtime.num_peers, text)} · ${taskSeedCount(t.bt_runtime.num_seeds, text)}`
        : taskPeerCount(t.bt_runtime.num_peers, text);
    }
  }
  const hasRightMeta = Boolean(speedText || rightSubText);
  const maxVisibleTags = hasRightMeta ? 1 : 2;
  const visibleTags = tags.slice(0, maxVisibleTags);
  const hiddenTagCount = Math.max(0, tags.length - visibleTags.length);
  const isDownloading = t.status === "downloading";

  function clearPress() {
    window.clearTimeout(pressTimer.current);
    pressTimer.current = 0;
    pressOrigin.current = null;
  }
  function onMainPointerDown(e: PointerEvent<HTMLButtonElement>) {
    longPressed.current = false;
    if (selecting || e.pointerType === "mouse" || !e.isPrimary || e.button !== 0) return;
    pressOrigin.current = { x: e.clientX, y: e.clientY };
    pressTimer.current = window.setTimeout(() => {
      longPressed.current = true;
      clearPress();
      onLongSelect();
    }, 480);
  }
  function onMainPointerMove(e: PointerEvent<HTMLButtonElement>) {
    if (!pressOrigin.current) return;
    if (Math.hypot(e.clientX - pressOrigin.current.x, e.clientY - pressOrigin.current.y) > 10) clearPress();
  }

  return <article className={"taskRow" + (selected ? " selected" : "") + (done ? " isDone" : "") + (t.status === "failed" ? " isFailed" : "") + (selecting ? " isSelecting" : "") + (canFinishLive ? " hasLiveStop" : "")}>
    <button
      className="taskMain"
      aria-pressed={selecting ? selected : undefined}
      aria-haspopup={!selecting && onMenu ? "dialog" : undefined}
      onPointerDown={onMainPointerDown}
      onPointerMove={onMainPointerMove}
      onPointerUp={clearPress}
      onPointerCancel={clearPress}
      onPointerLeave={clearPress}
      onContextMenu={e => {
        e.preventDefault();
        if (!selecting && !pressOrigin.current && !longPressed.current) onMenu?.();
      }}
      onClick={e => {
        if (longPressed.current && e.detail > 0) { longPressed.current = false; return; }
        open();
      }}
    >
      <span className={"fileTile" + tileKindClass + (selecting ? " pick" : "") + (done ? " doneTile" : "") + (t.status === "failed" ? " badTile" : "")}>
        {selecting ? selected && <Check /> : <Icon />}
      </span>
      <span className="taskInfo">
        <span className="taskTitleRow">
          <strong className="taskTitle">{title}</strong>
        </span>
        <small className="taskMeta">
          <span className="metaLeft">
            {live && !done && <span className={"liveBadge" + (working ? " liveOn" : "")}>{text(working ? "task.recording" : "task.live")}</span>}
            {done && !fetchingMeta && (
              <span className="wsDoneStatus">
                <Check aria-hidden="true" />
                {t.bt_runtime?.seeding ? text("task.seeding") : taskStatusLabel(t.status, text)}
              </span>
            )}
            <span className="metaText num">
              {fetchingMeta && <LoaderCircle size={12} className="spin" aria-hidden="true" style={{ width: 12, height: 12, verticalAlign: "-2px", marginRight: 4, display: "inline-block" }} />}
              {leftMetaParts.join(" · ")}
            </span>
            {visibleTags.map(tag => <span key={tag.id} className="rowTag">
              <i className="tagDot" style={{ background: tag.color || "var(--blue)" }} />{tag.name}
            </span>)}
            {hiddenTagCount > 0 && <span className="rowTag rowTagMore num">+{hiddenTagCount}</span>}
          </span>
          {hasRightMeta && (
            <span className="metaRight wsMetaRight num">
              {speedText && <span className="wsMetaSpeed">{speedText}</span>}
              {rightSubText && <span className="wsMetaSubPill">{rightSubText}</span>}
            </span>
          )}
        </small>
      </span>
    </button>
    {!selecting && <div className="rowActions">
      {canFinishLive && <button className="icon rowAction liveStop" aria-label={text("task.finishRecording")}
        onClick={() => action("finish")}><CircleStop /></button>}
      {readyMedia && mediaKind
        ? <button className="icon rowAction mediaQuick" aria-label={mediaActionLabel}
            onClick={() => onOpenMedia(readyMedia, mediaKind)}><MediaActionIcon /></button>
        : <button className="icon rowAction" disabled={t.status === "verifying"}
            aria-label={control ? taskControlLabel(t, control.action, text) : text(done ? "task.viewDownloaded" : "task.verifyingFile")}
            onClick={() => control ? action(control.action) : open()}>
            {done ? <FileDown /> : control?.action === "pause" || !control ? <Pause /> : control.action === "resume" ? <Play /> : <RotateCw />}
          </button>}
      {onMenu && <button className="icon rowAction" aria-label={text("task.moreActions", { name: title })} onClick={onMenu}><MoreVertical /></button>}
    </div>}
    {!done && percent !== null && <span className={"progress" + (isDownloading ? " isActive" : "") + (t.status === "paused" ? " isPaused" : "") + (t.status === "failed" ? " isFailed" : "")}><i style={{ width: percent + "%" }} /></span>}
  </article>;
}
