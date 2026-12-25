import { useEffect, useRef, type PointerEvent } from "react";
import {
  Check, CircleStop, ExternalLink, Eye, File, FileArchive, FileAudio, FileDown, FileImage,
  FileVideo, LoaderCircle, MoreVertical, Network, Pause, Play, RotateCw,
} from "lucide-react";
import type { DownloadTask } from "./bridge";
import { active, bytes, isBtMetadataFetching, previewKind, taskControl, type TaskControlAction } from "./model";
import { taskControlLabel, taskPeerCount, taskSeedCount, taskStatusLabel, taskTitle, useTaskText } from "./task-list-text";
import { singleTaskMediaFile, type TaskMediaFile } from "./task-media-file";

function statusToneColor(task: DownloadTask): string | undefined {
  if (task.bt_runtime?.seeding) return "var(--ok)";
  switch (task.status) {
    case "failed":
    case "remote-changed":
      return "var(--bad)";
    case "interrupted":
    case "paused-by-low-disk":
    case "paused-by-metered":
    case "waiting-network":
      return "var(--amber)";
    case "downloading":
    case "verifying":
      return "var(--blue)";
    case "scheduled":
      return "var(--indigo)";
    default:
      return undefined;
  }
}

export function TaskRow({
  task: t,
  open,
  action,
  onOpenMedia,
  systemMediaOpen,
  onMenu,
  menuOpen = false,
  onLongSelect,
  selecting,
  selected,
}: {
  task: DownloadTask;
  open: () => void;
  action: (action: TaskControlAction | "finish") => void;
  onOpenMedia: (file: TaskMediaFile, kind: "audio" | "image" | "video") => void;
  systemMediaOpen: boolean;
  onMenu?: () => void;
  menuOpen?: boolean;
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
  const percent = !live && t.total_bytes > 0
    ? Math.max(0, Math.min(100, Math.floor((t.downloaded_bytes * 100) / t.total_bytes)))
    : null;
  const working = active(t);
  const fetchingMeta = isBtMetadataFetching(t);
  const control = taskControl(t);
  const canFinishLive = !done && live && (working || t.downloaded_bytes > 0);
  const MediaActionIcon = systemMediaOpen ? ExternalLink : mediaKind === "image" ? Eye : Play;
  const mediaActionLabel = text(systemMediaOpen ? "task.openSystem" : mediaKind === "image" ? "task.openImage" : "task.playMedia");

  const sizeText = done
    ? (t.total_bytes > 0 ? bytes(t.total_bytes) : t.downloaded_bytes > 0 ? bytes(t.downloaded_bytes) : "")
    : t.total_bytes > 0
      ? `${bytes(t.downloaded_bytes)} / ${bytes(t.total_bytes)}`
      : t.downloaded_bytes > 0
        ? bytes(t.downloaded_bytes)
        : "";

  const fetchingParts: string[] = [];
  if (fetchingMeta) {
    fetchingParts.push(text("task.metadataFetching"));
    if (t.bt_runtime?.dht_nodes) fetchingParts.push(`DHT ${t.bt_runtime.dht_nodes}`);
    if (t.bt_runtime && t.bt_runtime.num_peers > 0) fetchingParts.push(taskPeerCount(t.bt_runtime.num_peers, text));
  }

  const btExtraParts: string[] = [];
  if (!fetchingMeta && bt && t.bt_runtime) {
    if (working && (t.bt_runtime.fetched_bytes ?? 0) > t.downloaded_bytes) {
      btExtraParts.push(text("task.buffering", { size: bytes(t.bt_runtime.fetched_bytes!) }));
    }
    if ((working || t.bt_runtime.seeding) && (t.bt_runtime.num_peers > 0 || t.bt_runtime.seeds_known)) {
      btExtraParts.push(
        t.bt_runtime.seeds_known
          ? `${taskPeerCount(t.bt_runtime.num_peers, text)} · ${taskSeedCount(t.bt_runtime.num_seeds, text)}`
          : taskPeerCount(t.bt_runtime.num_peers, text),
      );
    }
  }
  const btExtraText = btExtraParts.join(" · ");

  const isDownloading = t.status === "downloading";
  const isPausedState = t.status === "paused" || t.status === "paused-by-low-disk" || t.status === "paused-by-metered";
  const isScheduledState = t.status === "scheduled";
  const isSeeding = Boolean(t.bt_runtime?.seeding);
  const statusDotClass = (isDownloading || t.status === "verifying")
    ? "dotActive"
    : isScheduledState
      ? "dotScheduled"
      : (t.status === "failed" || t.status === "remote-changed")
        ? "dotFailed"
        : done
          ? "dotDone"
          : "dotPaused";
  const showProgress = !selecting && !done && percent !== null && (isDownloading || percent > 0 || t.status === "failed");
  const statusTone = statusToneColor(t);
  const speedText = t.speed > 0 && working
    ? `${bytes(t.speed)}/s`
    : isSeeding && (t.bt_runtime?.upload_speed ?? 0) > 0
      ? `${bytes(t.bt_runtime!.upload_speed)}/s`
      : "";
  const isActiveTransfer = isDownloading && !live && !isSeeding;
  const rightSpeedText = isActiveTransfer
    ? (speedText && percent !== null ? `${speedText} · ${percent}%` : speedText || (percent !== null ? `${percent}%` : ""))
    : speedText;
  const showNonActiveStatus = !fetchingMeta && !done && !live && !isActiveTransfer;
  const nonActiveStatusLabel = isSeeding ? text("task.seeding") : taskStatusLabel(t.status, text);
  const inlineStatusText = showNonActiveStatus
    ? (percent !== null && percent > 0 && t.status !== "failed" && t.status !== "remote-changed"
      ? `${nonActiveStatusLabel} ${percent}%`
      : nonActiveStatusLabel)
    : "";
  const isRetryAction = Boolean(control && control.action !== "pause" && control.action !== "resume");

  function clearPress() {
    window.clearTimeout(pressTimer.current);
    pressTimer.current = 0;
    pressOrigin.current = null;
  }
  function onMainPointerDown(e: PointerEvent<HTMLButtonElement>) {
    longPressed.current = false;
    if (selecting || !e.isPrimary || e.button !== 0) return;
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

  return <article className={"taskRow" + (selected ? " selected" : "") + (menuOpen ? " isMenuOpen" : "") + (isDownloading ? " isActive" : "") + (isPausedState ? " isPaused" : "") + (isScheduledState ? " isScheduled" : "") + (done ? " isDone" : "") + (t.status === "failed" ? " isFailed" : "") + (selecting ? " isSelecting" : "") + (canFinishLive ? " hasLiveStop" : "")}>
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
      {selecting ? (
        <span className="fileTile pick">
          {selected && <Check />}
        </span>
      ) : (
        <span className="fileTileWrap">
          <span className={"fileTile" + (done ? " doneTile" : "") + (t.status === "failed" ? " badTile" : "")}>
            <Icon />
          </span>
          <span className={"taskStatusDot " + statusDotClass} aria-hidden="true" />
        </span>
      )}
      <span className="taskInfo">
        <span className="taskTitleRow">
          <strong className="taskTitle">{title}</strong>
        </span>
        <small className="taskMeta">
          <span className="metaLeft">
            {fetchingMeta ? (
              <span className="metaText num">
                <LoaderCircle size={12} className="spin" aria-hidden="true" style={{ width: 12, height: 12, verticalAlign: "-2px", marginRight: 4, display: "inline-block" }} />
                {fetchingParts.join(" · ")}
              </span>
            ) : done ? (
              <>
                {sizeText && <span className="metaSize num">{sizeText}</span>}
                {sizeText && <span className="metaDot" aria-hidden="true">·</span>}
                <span className="wsDoneStatus">
                  {isSeeding ? text("task.seeding") : taskStatusLabel(t.status, text)}
                </span>
                {btExtraText && <span className="metaText num"> · {btExtraText}</span>}
              </>
            ) : live ? (
              <>
                <span className={"liveBadge" + (working ? " liveOn" : "")}>{text(working ? "task.recording" : "task.live")}</span>
                {sizeText && <span className="metaSize num">{sizeText}</span>}
              </>
            ) : isActiveTransfer ? (
              <>
                {sizeText
                  ? <span className="metaSize num">{sizeText}</span>
                  : <span className="metaStatus num" style={{ color: "var(--blue)" }}>{taskStatusLabel(t.status, text)}</span>}
                {btExtraText && <span className="metaText num">{sizeText ? " · " : ""}{btExtraText}</span>}
              </>
            ) : (
              <>
                {inlineStatusText && (
                  <span className="metaStatus num" style={{ color: statusTone ?? "var(--muted)" }}>
                    {inlineStatusText}
                  </span>
                )}
                {inlineStatusText && sizeText && <span className="metaDot" aria-hidden="true">·</span>}
                {sizeText && <span className="metaSize num">{sizeText}</span>}
                {btExtraText && <span className="metaText num"> · {btExtraText}</span>}
              </>
            )}
          </span>
          {rightSpeedText && (
            <span className={"metaRight wsMetaRight num" + (isActiveTransfer ? " isSpeedPill" : "")}>
              {isActiveTransfer && <span className="speedEq" aria-hidden="true"><b /><b /><b /></span>}
              <span className="wsMetaSpeed">{rightSpeedText}</span>
            </span>
          )}
        </small>
        {showProgress && (
          <span className={"progress" + (isDownloading ? " isActive" : "") + (isPausedState ? " isPaused" : "") + (t.status === "failed" ? " isFailed" : "")}>
            <i style={{ width: percent + "%" }} />
            {isDownloading && percent > 0 && percent < 100 && (
              <span className="progressComet" style={{ left: percent + "%" }} aria-hidden="true" />
            )}
          </span>
        )}
      </span>
    </button>
    {!selecting && <div className="rowActions">
      {canFinishLive && <button className="icon rowAction isPrimaryAct liveStop" aria-label={text("task.finishRecording")} title={text("task.finishRecording")}
        onClick={() => action("finish")}><CircleStop /></button>}
      {readyMedia && mediaKind
        ? <button className="icon rowAction isPrimaryAct mediaQuick" aria-label={mediaActionLabel} title={mediaActionLabel}
            onClick={() => onOpenMedia(readyMedia, mediaKind)}><MediaActionIcon /></button>
        : <button className={"icon rowAction isPrimaryAct" + (isRetryAction ? " isRetry" : "")} disabled={t.status === "verifying"}
            aria-label={control ? taskControlLabel(t, control.action, text) : text(done ? "task.viewDownloaded" : "task.verifyingFile")} title={control ? taskControlLabel(t, control.action, text) : text(done ? "task.viewDownloaded" : "task.verifyingFile")}
            onClick={() => control ? action(control.action) : open()}>
            {done ? <FileDown /> : control?.action === "pause" || !control ? <Pause /> : control.action === "resume" ? <Play /> : <RotateCw />}
          </button>}
      {onMenu && <button className={"icon rowAction isMoreAct" + (menuOpen ? " isMenuActive" : "")} data-task-menu-id={t.id} aria-haspopup="menu" aria-expanded={menuOpen} aria-label={text("task.moreActions", { name: title })} title={text("task.moreActions", { name: title })} onClick={onMenu}><MoreVertical /></button>}
    </div>}
  </article>;
}
