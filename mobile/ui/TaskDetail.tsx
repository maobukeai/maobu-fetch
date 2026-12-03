import { useEffect, useMemo, useRef, useState } from "react";
import {
  AlertCircle, ArrowUpToLine, ChevronDown, CircleStop, Copy, Eye, ExternalLink,
  FolderOutput, Gauge, Info, LoaderCircle, MoreHorizontal, Pause, Pencil, Play, RotateCw, Share2, ShieldCheck, SlidersHorizontal, Trash2,
} from "lucide-react";
import { MAX_PRIORITY, MIN_PRIORITY, TASK_PRIORITY_PRESETS } from "../../src/priority";
import {
  call, copyToClipboard, message,
  type BtFileEntry, type CollisionPolicy, type DownloadTask, type ErrorDiagnosis,
  type ExportResult, type SuggestedAction, type Tag,
} from "./bridge";
import { active, bytes, canRedownloadCompletedTask, isBtMetadataFetching, isMagnetUrl, previewKind, taskControl, taskDomain, taskName, taskSavedLocation } from "./model";
import { Sheet } from "./Sheet";
import { useMobileLocale } from "./locale";
import { formatTaskDetailEta, useTaskDetailText } from "./task-detail-text";
import { taskControlLabel, taskStatusLabel, taskTitle, useTaskText } from "./task-list-text";
import { SegmentBar } from "./SegmentBar";
import { SpeedSpark } from "./SpeedSpark";
import { TaskPrecheckSection, TaskRetrySection } from "./TaskNetworkSections";
import { TaskProxyTest, taskProxyParams } from "./TaskProxyTest";
import { TaskRefreshSection } from "./TaskRefreshSection";
import { TaskIntegrityRow, TaskTemplateSection } from "./TaskFileWorkflows";
import { TaskCompletionSection } from "./TaskCompletionSection";
import { TaskTagEditor } from "./TaskTagEditor";
import { TaskWaitReason } from "./TaskWaitReason";
import { BtTaskFacts } from "./BtTaskFacts";
import { BtFileProgress, useBtFileText } from "./BtFileProgress";
import { useBtTaskFiles } from "./useBtTaskFiles";
import { SegmentedSlider } from "./components/SegmentedSlider";
import { isNativePlayerBridgeAvailable } from "./player/native-player";
import { taskMediaFile, type TaskMediaFile } from "./task-media-file";

type DetailTab = "progress" | "info";
type TaskProxyChoice = "global" | "direct" | "custom";
const DIAG_STATUSES = ["failed", "interrupted", "remote-changed", "paused-by-low-disk"];
const AUTO_EXPORT_ERRORS = {
  destination_unavailable: "detail.exportDestination",
  write_failed: "detail.exportWrite",
  source_unavailable: "detail.exportSource",
} as const;
const COLLISION_LABELS = { rename: "detail.renamePolicy", skip: "detail.skipPolicy", overwrite: "detail.overwritePolicy" } as const;
const PRIORITY_CHOICES = [
  [TASK_PRIORITY_PRESETS.high, "detail.priorityHigh"],
  [TASK_PRIORITY_PRESETS.normal, "detail.priorityNormal"],
  [TASK_PRIORITY_PRESETS.low, "detail.priorityLow"],
] as const;
const DETAIL_TABS = [
  { value: "progress", label: "detail.progress" },
  { value: "info", label: "detail.info" },
] as const;

function initialProxyChoice(override: string | null | undefined): TaskProxyChoice {
  if (override === undefined || override === null) return "global";
  return override === "" ? "direct" : "custom";
}

export function TaskDetail({
  task: t, initialRestart = false, queueKey, allTags, taskTags, onTagsChanged, onTagCreated,
  onOpenPlayer, onOpenViewer, systemMediaOpen, onOpenBtPreview, onOpenHttpPreview, onOpenSettings, onCopyLink, onSendToDesktop, onNotify, close, remove,
}: {
  task: DownloadTask; initialRestart?: boolean; queueKey: string; allTags: Tag[]; taskTags: Tag[];
  onTagsChanged: (taskId: string, tags: Tag[]) => void;
  onTagCreated: (tag: Tag) => void;
  onOpenPlayer: (task: TaskMediaFile) => void; onOpenViewer: (task: TaskMediaFile) => void;
  systemMediaOpen: boolean;
  onOpenBtPreview?: (task: DownloadTask, file: BtFileEntry) => void;
  onOpenHttpPreview?: (task: DownloadTask) => void;
  onOpenSettings: () => void; onCopyLink: () => void; onSendToDesktop?: () => void; onNotify?: (msg: string) => void;
  close: () => void; remove: () => void;
}) {
  const detailText = useTaskDetailText();
  const taskText = useTaskText();
  const btFileText = useBtFileText();
  const locale = useMobileLocale();
  const bt = t.task_kind === "bt", done = t.status === "completed";
  const working = active(t);
  const fetchingMeta = isBtMetadataFetching(t);
  const savedBtSelection = t.bt_meta?.selected_files?.join(",");
  const control = taskControl(t);
  const telegramImport = t.source === "telegram-authorized";
  const [tab, setTab] = useState<DetailTab>(done ? "info" : "progress");
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);
  const [btFilesOpen, setBtFilesOpen] = useState(true);
  const btFilesPanel = useRef<HTMLDetailsElement>(null);
  const [selectionDraft, setSelectionDraft] = useState<number[] | null>(null);
  const [notice, setNotice] = useState("");
  const [restart, setRestart] = useState(initialRestart);
  const [chosen, setChosen] = useState("");
  const [limit, setLimit] = useState(String(Math.round((t.per_task_speed_limit || 0) / 1024)));
  const [connections, setConnections] = useState(String(t.connection_count || 8));
  const [refreshUrl, setRefreshUrl] = useState("");
  const [renameText, setRenameText] = useState(taskName(t));
  const [priority, setPriority] = useState(String(t.priority ?? 0));
  const [maxRetries, setMaxRetries] = useState(t.retry_policy_override == null ? "" : String(t.retry_policy_override.max_retries));
  const [collision, setCollision] = useState<CollisionPolicy>(t.collision_policy || "rename");
  const [proxyChoice, setProxyChoice] = useState<TaskProxyChoice>(() => initialProxyChoice(t.proxy_override));
  const [proxyUrl, setProxyUrl] = useState(typeof t.proxy_override === "string" ? t.proxy_override : "");
  const [proxyUser, setProxyUser] = useState("");
  const [proxyPassword, setProxyPassword] = useState("");
  const [clearProxyAuth, setClearProxyAuth] = useState(false);
  const proxyDraft = useMemo(() => ({
    url: proxyUrl, username: proxyUser, password: proxyPassword, clearAuth: clearProxyAuth,
  }), [proxyUrl, proxyUser, proxyPassword, clearProxyAuth]);
  const [diagnosis, setDiagnosis] = useState<ErrorDiagnosis | null>(null);
  const [showRawErr, setShowRawErr] = useState(false);
  const [httpPreviewTaskId, setHttpPreviewTaskId] = useState("");
  const [retainedOutput, setRetainedOutput] = useState("");

  const canRefreshUrl = !bt && !done && !telegramImport;
  const canRename = !bt && !done && !working && !telegramImport;
  const canEditCompletion = !bt && !done && !telegramImport && t.completed_at == null
    && t.status !== "verifying" && t.status !== "cancelled";
  const canFinishLive = !done && !!t.media?.is_live && (working || t.downloaded_bytes > 0);
  const proxyHasAuth = Boolean((t as DownloadTask & { proxy_has_auth?: boolean }).proxy_has_auth);
  const btFilesReady = bt && (done || t.bt_meta?.metadata_ready === true);
  const btFileKey = btFilesReady ? JSON.stringify([t.id, savedBtSelection, t.bt_meta?.info_hash, done]) : "";
  const btFilesVisible = !restart && (done || (tab === "progress" && btFilesOpen));
  const btFileReading = useBtTaskFiles(t.id, btFileKey, btFilesVisible, done ? "" : `${t.status}:${t.downloaded_bytes}`,
    done ? undefined : btFilesPanel);
  const filesLoaded = btFileReading.rows !== null;
  const files = btFileReading.rows ?? [];
  const selectedFiles = files.filter(file => file.selected);
  const selection = selectionDraft ?? selectedFiles.map(file => file.index);
  const selectedIndices = new Set(selection);
  const chosenFile = selectedFiles.find(file => file.path === chosen) ?? (selectedFiles.length === 1 ? selectedFiles[0] : undefined);
  const readyFile = !bt || Boolean(chosenFile);
  const mediaTarget = bt ? chosenFile?.path ?? "" : taskName(t);
  const mediaKind = done ? previewKind(mediaTarget) : null;
  const relative = chosenFile?.path;
  const savedLocation = taskSavedLocation(t);
  const exportError = (t as DownloadTask & { auto_export_error?: keyof typeof AUTO_EXPORT_ERRORS }).auto_export_error;
  const checkHttpPreview = Boolean(onOpenHttpPreview) && !bt && t.status === "downloading"
    && !t.media?.is_live && t.accepts_ranges !== false
    && /\.(mp4|m4v|mov|webm|mkv|mp3|m4a|aac|flac|ogg|opus|wav)$/i.test(mediaTarget) && isNativePlayerBridgeAvailable();
  const httpPreviewReady = checkHttpPreview && httpPreviewTaskId === t.id;
  const historyOutputKey = t.task_kind === "http" && t.status === "cancelled"
    ? JSON.stringify([t.id, t.completed_at, t.file_name, t.destination]) : "";
  const hasRetainedFile = Boolean(historyOutputKey) && retainedOutput === historyOutputKey;

  useEffect(() => {
    setRetainedOutput("");
    if (!historyOutputKey) return;
    let pending = true;
    void call<boolean>("task_history_output_available", { id: t.id }).then(available => {
      if (pending && available === true) setRetainedOutput(historyOutputKey);
    }).catch(() => {});
    return () => { pending = false; };
  }, [t.id, historyOutputKey]);

  useEffect(() => {
    if (!checkHttpPreview) {
      setHttpPreviewTaskId("");
      return;
    }
    let activeCheck = true;
    let changed = false;
    const onAvailability = (event: Event) => {
      const detail = (event as CustomEvent<{ id: string; ready: boolean }>).detail;
      if (detail?.id !== t.id) return;
      changed = true;
      setHttpPreviewTaskId(detail.ready === true ? t.id : "");
    };
    window.addEventListener("maobu-http-preview-availability", onAvailability);
    void call<boolean>("http_preview_available", { id: t.id }).then(available => {
      if (activeCheck && !changed) setHttpPreviewTaskId(available === true ? t.id : "");
    }).catch(() => {});
    return () => {
      activeCheck = false;
      window.removeEventListener("maobu-http-preview-availability", onAvailability);
    };
  }, [t.id, checkHttpPreview]);

  useEffect(() => {
    setRefreshUrl(""); setShowRawErr(false);
    setProxyUser(""); setProxyPassword(""); setClearProxyAuth(false);
  }, [t.id]);

  useEffect(() => {
    setLimit(String(Math.round((t.per_task_speed_limit || 0) / 1024)));
    setConnections(String(t.connection_count || 8));
    setRenameText(taskName(t));
    setPriority(String(t.priority ?? 0));
    setMaxRetries(t.retry_policy_override == null ? "" : String(t.retry_policy_override.max_retries));
    setCollision(t.collision_policy || "rename");
    setProxyChoice(initialProxyChoice(t.proxy_override));
    setProxyUrl(typeof t.proxy_override === "string" ? t.proxy_override : "");
  }, [t.id, t.per_task_speed_limit, t.connection_count, t.file_name, t.priority, t.retry_policy_override?.max_retries, t.collision_policy, t.proxy_override]);

  useEffect(() => {
    if (!DIAG_STATUSES.includes(t.status)) { setDiagnosis(null); return; }
    let cancelled = false;
    call<ErrorDiagnosis | null>("diagnose_task", { id: t.id })
      .then(res => { if (!cancelled) setDiagnosis(res || null); })
      .catch(() => { if (!cancelled) setDiagnosis(null); });
    return () => { cancelled = true; };
  }, [t.id, t.status, t.error]);

  useEffect(() => {
    if (!btFilesReady) { setSelectionDraft(null); return; }
    if (!btFileReading.rows || !selectionDraft) return;
    const saved = btFileReading.rows.filter(file => file.selected);
    const draft = new Set(selectionDraft);
    if (saved.length === draft.size && saved.every(file => draft.has(file.index))) setSelectionDraft(null);
  }, [btFilesReady, btFileReading.rows, selectionDraft]);

  async function act(name: string, args: object = {}, success = "") {
    if (busy) return false;
    setBusy(true); setError(""); setNotice("");
    try {
      const result = await call<unknown>(name, { id: t.id, ...args });
      if (name === "export") {
        if (result !== null) {
          const exported = result as ExportResult | boolean;
          const exportedName = typeof exported === "object" && exported?.name ? exported.name : "";
          setNotice(exportedName ? detailText("detail.savedCopyNamed", { name: exportedName }) : success);
        }
      } else if (success) setNotice(success);
      return true;
    } catch (e) { setError(message(e)); return false; } finally { setBusy(false); }
  }

  async function saveAdvanced(moveToTop = false) {
    if (busy) return;
    setError(""); setNotice("");
    const parsedPriority = priority.trim() === "" ? NaN : Number(priority);
    if (!Number.isInteger(parsedPriority) || parsedPriority < MIN_PRIORITY || parsedPriority > MAX_PRIORITY) {
      setError(detailText("detail.priorityInvalid", { min: MIN_PRIORITY, max: MAX_PRIORITY }));
      return;
    }
    let proxy: { proxy_override: string | null; proxy_auth?: ReturnType<typeof taskProxyParams>["proxy_auth"] } = {
      proxy_override: proxyChoice === "direct" ? "" : null,
    };
    if (proxyChoice === "custom") {
      try { proxy = taskProxyParams(proxyDraft, detailText); }
      catch (e) { setError(message(e)); return; }
    }
    const parsedRetries = maxRetries.trim() === "" ? null : Number(maxRetries);
    if (parsedRetries !== null && (!Number.isInteger(parsedRetries) || parsedRetries < 0 || parsedRetries > 32)) {
      setError(detailText("detail.retryInvalid"));
      return;
    }
    if (await act("task_update_advanced", {
      priority: parsedPriority,
      max_retries: parsedRetries,
      collision_policy: collision,
      ...proxy,
      move_to_top: moveToTop,
    }, moveToTop ? detailText("detail.queuePinned") : detailText("detail.advancedSaved"))) {
      setProxyUser(""); setProxyPassword(""); setClearProxyAuth(false);
    }
  }

  async function runDiagnosisAction(action: SuggestedAction) {
    if (action.action_id === "refetch_url") {
      setTab("info");
      setNotice(canRefreshUrl ? detailText("detail.refreshDirection") : detailText("detail.refetchDirection"));
      return;
    }
    if (action.action_id === "disable_proxy") { close(); onOpenSettings(); return; }
    if (action.action_id === "clear_shards" || action.action_id === "redownload") { setRestart(true); return; }
    if (action.action_id === "reverify") { await act("task_verify", {}, detailText("detail.verified")); return; }
    if (action.action_id === "change_dir") { close(); onOpenSettings(); return; }
    if (action.action_id === "retry") await act("task_action", { action: "retry" }, detailText("detail.retryStarted"));
  }

  async function copy(label: string, text: string, okText: string) {
    setError("");
    try {
      await copyToClipboard(label, text);
      setNotice(okText);
      onNotify?.(okText);
    } catch (e) { setError(message(e)); }
  }

  async function submitRefreshUrl(input: { url: string; header_updates?: Record<string, string> }, resume: boolean) {
    if (busy) return false;
    setBusy(true); setError(""); setNotice("");
    try {
      await call("task_refresh_url", { id: t.id, ...input });
      if (resume) {
        try { await call("task_action", { id: t.id, action: "resume" }); }
        catch (e) { setError(detailText("detail.refreshResumeFailed", { error: message(e) })); return true; }
      }
      setNotice(resume ? detailText("detail.refreshResumed") : detailText("detail.refreshSaved"));
      return true;
    } catch (e) {
      setError(message(e));
      return false;
    } finally {
      setBusy(false);
    }
  }

  const safeClose = () => { if (!busy) { if (restart) setRestart(false); else close(); } };
  window.maobuBack = () => { safeClose(); return true; };

  const host = taskDomain(t);
  const templateHost = !bt && !telegramImport && /^https?:\/\//i.test(t.url) && !host.includes(":") ? host : "";
  const source = host || (
    telegramImport
      ? detailText("detail.telegramSource")
      : bt && t.url
        ? detailText(isMagnetUrl(t.url) ? "detail.magnetSource" : "detail.btSource")
        : ""
  );
  const percent = !t.media?.is_live && t.total_bytes > 0
    ? Math.max(0, Math.min(100, Math.floor((t.downloaded_bytes * 100) / t.total_bytes))) : null;
  const eta = working ? formatTaskDetailEta(t.eta_seconds, detailText) : "";
  const rate = bytes(t.speed);
  const transferRate = eta ? detailText("detail.speedEta", { rate, eta }) : rate + "/s";
  const hasRespMeta = t.response_status != null || !!t.content_type || !!t.etag || t.accepts_ranges != null || !!t.destination;
  const systemOpen = <button className={systemMediaOpen || !mediaKind ? "primary" : ""} disabled={busy || !readyFile}
    onClick={() => act("open", { relative })}><ExternalLink />{detailText("detail.openFile")}</button>;
  const builtInOpen = mediaKind && <button className={systemMediaOpen ? "" : "primary"} disabled={busy} onClick={() => {
    const file = chosenFile ? taskMediaFile(t, chosenFile.path, chosenFile.length_bytes) : t;
    close();
    if (mediaKind === "image") onOpenViewer(file);
    else onOpenPlayer(file);
  }}>{mediaKind === "image" ? <><Eye />{detailText("detail.viewImage")}</> : <><Play />{detailText("detail.play")}</>}</button>;

  if (restart) return <Sheet key="restart" variant="dialog" title={detailText("detail.restartConfirm")} subtitle={taskTitle(t, taskText)} close={safeClose} closeLabel={detailText("detail.close")} dismissible={!busy}>
    <p>{bt ? detailText("detail.restartBt") : detailText("detail.restartHttp")}</p>
    <div className="tools wrap">
      <button type="button" disabled={busy} onClick={safeClose}>{detailText("detail.backToDetail")}</button>
      <button type="button" className="primary" disabled={busy} onClick={() => void act("task_action", { action: "redownload" }, detailText("detail.redownloadStarted")).then(ok => {
        if (ok) setRestart(false);
      })}>{detailText("detail.restartConfirm")}</button>
    </div>
    {error && <p role="alert" className="error">{error}</p>}
  </Sheet>;

  const showSpark = working && !fetchingMeta;
  const showSegments = !bt && Boolean(t.segments && t.segments.length > 0);
  const statusBadgeText = t.media?.is_live && working
    ? detailText("detail.recording")
    : fetchingMeta
      ? detailText("detail.fetchingMagnet")
      : taskStatusLabel(t.status, taskText);

  const detailFooter = (
    <div className="detailFooterWrap">
      {error && <p role="alert" className="error">{error}</p>}
      {notice && <p role="status" className="notice">{notice}</p>}
      <div className="tools detailFooterTools">
        <div className="detailPrimaryActions">
          {(done || hasRetainedFile) && (
            systemMediaOpen ? <>{systemOpen}{builtInOpen}</> : <>{builtInOpen}{systemOpen}</>
          )}
          {control && <button className={hasRetainedFile ? "" : "primary"} disabled={busy}
            onClick={() => control.action === "redownload" ? setRestart(true) : void act("task_action", { action: control.action })}>
            {control.action === "pause" ? <Pause /> : control.action === "resume" ? <Play /> : <RotateCw />}
            {taskControlLabel(t, control.action, taskText)}
          </button>}
          {canFinishLive && <button disabled={busy} onClick={() => act("task_action", { action: "finish" }, detailText("detail.savingRecording"))}><CircleStop />{detailText("detail.finishRecording")}</button>}
          {done && bt && <button disabled={busy} onClick={() => act("bt_request_seeding", { requested: !t.bt_runtime?.seeding })}>{t.bt_runtime?.seeding ? detailText("detail.stopSeeding") : detailText("detail.startSeeding")}</button>}
        </div>
        <div className="detailIconActions">
          {(done || hasRetainedFile) && <>
            <button type="button" className="detailIconBtn" disabled={busy || !readyFile}
              aria-label={detailText("detail.shareFile")} title={detailText("detail.shareFile")}
              onClick={() => act("share_file", { relative }, detailText("detail.sharingOpened"))}><Share2 size={16} /></button>
            <button type="button" className="detailIconBtn" disabled={busy || !readyFile}
              aria-label={detailText("detail.saveCopy")} title={detailText("detail.saveCopy")}
              onClick={() => act("export", { relative }, detailText("detail.savedCopy"))}><FolderOutput size={16} /></button>
          </>}
          <button type="button" className="detailIconBtn dangerBtn" disabled={busy}
            aria-label={detailText("detail.remove")} title={detailText("detail.remove")}
            onClick={remove}><Trash2 size={16} /></button>
        </div>
      </div>
    </div>
  );

  return <Sheet key="details" variant="dialog" className="taskDetailSheet" title={detailText("detail.title")} subtitle={taskTitle(t, taskText)} close={safeClose} closeLabel={detailText("detail.close")} dismissible={!busy} footer={detailFooter}>
    <SegmentedSlider options={DETAIL_TABS.map(option => ({ ...option, label: detailText(option.label), disabled: busy }))}
      value={tab} onChange={setTab} variant="pill" size="sm" role="tablist" ariaLabel={detailText("detail.views")} />
    <TaskWaitReason task={t} queueKey={queueKey} />
    {t.has_temporary_headers && <aside className="taskAuthContext" aria-label={detailText("detail.tempAuthTitle")}>
      <ShieldCheck size={17} aria-hidden="true" />
      <div><strong>{detailText("detail.tempAuthTitle")}</strong><p>{detailText("detail.tempAuthHint")}</p></div>
    </aside>}

    {tab === "progress" && <div key="progress" className="detailPane">
      <div className="statusSummary">
        <div className="between">
          <span className={`detailStatusPill${working ? " isActive" : t.status === "failed" || t.status === "interrupted" || t.status === "remote-changed" ? " isFailed" : ""}`}>{statusBadgeText}</span>
          <strong className="num detailPctText">{fetchingMeta ? detailText("detail.searchingPeers") : percent !== null ? `${percent}%` : bytes(t.downloaded_bytes)}</strong>
        </div>
        {!done && percent !== null && (
          <span className={`progress${working ? " isActive" : t.status === "failed" || t.status === "interrupted" || t.status === "remote-changed" ? " isFailed" : t.status.startsWith("paused") ? " isPaused" : ""}`}>
            <i style={{ width: percent + "%" }} />
          </span>
        )}
        <div className="detailMetricsStrip num">
          <div className="detailMetricCell">
            <small>{detailText("detail.size")}</small>
            <strong>{bytes(t.downloaded_bytes)} / {t.total_bytes ? bytes(t.total_bytes) : detailText("detail.pending")}</strong>
          </div>
          <div className="detailMetricCell">
            <small>{working && !fetchingMeta ? (eta || detailText("detail.progress")) : detailText("detail.status")}</small>
            <strong>{working && !fetchingMeta ? transferRate : t.created_at ? new Date(t.created_at).toLocaleDateString(locale) : statusBadgeText}</strong>
          </div>
          <div className="detailMetricCell">
            <small>{detailText("detail.connections")}</small>
            <strong>{bt && t.bt_runtime ? `${t.bt_runtime.num_peers} peers` : (t.active_connections > 0 ? `${t.active_connections}/${t.connection_count || t.active_connections}` : `${t.connection_count || 1}`)}</strong>
          </div>
        </div>
        {fetchingMeta && <p className="mutedSmall" role="status" style={{ display: "flex", alignItems: "flex-start", gap: 6, margin: "4px 0 0" }}>
          <LoaderCircle size={14} className="spin" aria-hidden="true" style={{ width: 14, height: 14, flexShrink: 0, marginTop: 2 }} />
          <span>{detailText("detail.metadataHint")}</span>
        </p>}
        {bt && working && !fetchingMeta && (t.bt_runtime?.fetched_bytes ?? 0) > t.downloaded_bytes && (
          <p className="btDiagHint" role="status">
            {detailText("detail.buffering", { size: bytes(t.bt_runtime!.fetched_bytes!) })}
          </p>
        )}
      </div>

      {(showSpark || showSegments) && (
        <section className="detailTelemetryCard">
          {showSpark && <SpeedSpark speed={t.speed} active={working} variant="panel" />}
          {showSpark && showSegments && <div className="detailTelemetrySep" aria-hidden="true" />}
          {showSegments && <SegmentBar task={t} />}
        </section>
      )}
      {httpPreviewReady && onOpenHttpPreview && <div className="tools">
        <button type="button" disabled={busy} onClick={() => onOpenHttpPreview(t)}><Play size={16} />{detailText("detail.playWhileDownloading")}</button>
      </div>}

      {bt && t.bt_runtime && <div className="detailFactsCard"><dl className="facts">
        <div><dt>{detailText("detail.btPeers")}</dt><dd className="num">{t.bt_runtime.num_peers} / {t.bt_runtime.seeds_known ? t.bt_runtime.num_seeds : detailText("detail.unknown")}</dd></div>
        <div><dt>{detailText("detail.connectionDiagnosis")}</dt><dd className="num">{detailText("detail.btConnections", {
          nodes: t.bt_runtime.dht_nodes ?? 0,
          active: t.bt_runtime.live_peers ?? t.bt_runtime.num_peers,
          queued: t.bt_runtime.queued_peers ?? 0,
          handshakes: t.bt_runtime.connecting_peers ? detailText("detail.btHandshakes", { count: t.bt_runtime.connecting_peers }) : "",
          trackers: t.bt_runtime.tracker_count ?? 0,
        })}</dd></div>
        {t.bt_runtime.upload_speed > 0 && <div><dt>{detailText("detail.uploadSpeed")}</dt><dd className="num">{bytes(t.bt_runtime.upload_speed)}/s</dd></div>}
      </dl></div>}

      {btFilesReady && !done && <details ref={btFilesPanel} className="btFilesSection" open={btFilesOpen}>
        <summary onClick={event => { event.preventDefault(); setBtFilesOpen(open => !open); }}>
          {filesLoaded ? detailText("detail.torrentSelection", { selected: selection.length, total: files.length }) : btFileText("title")}
        </summary>
        {btFileReading.failed && <div className="tools wrap">
          <small role="status">{btFileText(filesLoaded ? "stale" : "failed")}</small>
          <button type="button" disabled={busy} onClick={btFileReading.refresh}>{btFileText("retry")}</button>
        </div>}
        {!filesLoaded && !btFileReading.failed && <p className="mutedSmall" role="status">{detailText("detail.readingBtFiles")}</p>}
        {filesLoaded && files.length === 0 && <p className="mutedSmall" role="status">{detailText("detail.noSelectedFiles")}</p>}
        {files.length > 0 && <>
          <div className="choices">{files.map(f => <div className="btPreviewChoice" key={f.index}>
            <div className="btFileChoiceBody">
              <label><input type="checkbox" checked={selectedIndices.has(f.index)} disabled={busy}
                onChange={e => setSelectionDraft(e.target.checked ? [...selection, f.index] : selection.filter(i => i !== f.index))} />
                <span>{f.path}</span>
              </label>
              <div className="btFileMetrics"><BtFileProgress file={f} /></div>
            </div>
            {onOpenBtPreview && t.status === "downloading" && f.selected && selectedIndices.has(f.index) && f.length_bytes > 0 && /\.(mp4|m4v|mov|webm|mkv)$/i.test(f.path) &&
              <button type="button" className="miniBtn" disabled={busy} aria-label={detailText("detail.playFileWhileDownloading", { file: f.path })}
                onClick={() => onOpenBtPreview(t, f)}>{detailText("detail.play")}</button>}
          </div>)}</div>
          <div className="tools">
            {files.length > 1 && files.some(f => previewKind(f.path) === "video") && (
              <button type="button" disabled={busy} onClick={() => setSelectionDraft(files.filter(f => previewKind(f.path) === "video").map(f => f.index))}>{detailText("detail.videoOnly")}</button>
            )}
            {files.length > 1 && (
              <button type="button" disabled={busy} onClick={() => setSelectionDraft(selection.length === files.length ? [] : files.map(f => f.index))}>
                {selection.length === files.length ? detailText("detail.deselectAll") : detailText("detail.selectAll")}
              </button>
            )}
            <button disabled={busy || !selection.length} onClick={() => act("bt_select_files", { indices: selection }, detailText("detail.selectionSaved"))}>{detailText("detail.saveSelection")}</button>
          </div>
        </>}
      </details>}

      {diagnosis ? <section className="diagBox" aria-label={detailText("detail.diagnosis")}>
        <div className="diagHead"><AlertCircle size={17} aria-hidden="true" /><strong>{diagnosis.title}</strong></div>
        <p className="diagDesc">{diagnosis.description}</p>
        {diagnosis.suggested_actions?.length > 0 && <div className="tools diagActions">
          {diagnosis.suggested_actions.map((a, idx) => <button key={idx} type="button" className={idx === 0 ? "diagPrimaryAction" : ""} disabled={busy}
            onClick={() => void runDiagnosisAction(a)}>{a.label}</button>)}
        </div>}
        {diagnosis.raw_error_redacted && <button type="button" className="textBtn compactBtn diagRawToggle" aria-expanded={showRawErr} onClick={() => setShowRawErr(v => !v)}>
          <span>{showRawErr ? detailText("detail.hideRaw") : detailText("detail.showRaw")}</span>
          <ChevronDown size={14} className={"diagRawChevron" + (showRawErr ? " isOpen" : "")} aria-hidden="true" />
        </button>}
        {showRawErr && <div className="rawErrWrap">
          <pre className="rawErr">{diagnosis.raw_error_redacted}</pre>
          <div className="tools"><button type="button" onClick={() => void copy(detailText("detail.redactedDiagnosis"), [diagnosis.title, diagnosis.description, diagnosis.raw_error_redacted].join("\n"), detailText("detail.diagnosisCopied"))}><Copy size={14} aria-hidden="true" />{detailText("detail.copyDiagnosis")}</button></div>
        </div>}
      </section> : t.error && <p className="error">{t.error}</p>}
    </div>}

    {tab === "info" && <div key="info" className="detailPane">
      <div className="detailKpiGrid">
        <div className="detailKpiCard">
          <small>{detailText("detail.size")}</small>
          <strong className="num">{bytes(t.downloaded_bytes)} / {t.total_bytes ? bytes(t.total_bytes) : detailText("detail.pending")}</strong>
        </div>
        <div className="detailKpiCard">
          <small>{!bt && (t.active_connections > 0 || t.connection_count > 0) ? detailText("detail.connections") : detailText("detail.status")}</small>
          <strong className="num">
            {!bt && (t.active_connections > 0 || t.connection_count > 0)
              ? (t.active_connections > 0
                  ? detailText("detail.activeConnections", { active: t.active_connections, total: t.connection_count || t.active_connections })
                  : detailText("detail.connectionCount", { count: t.connection_count }))
              : (fetchingMeta ? detailText("detail.metadataStatus") : taskStatusLabel(t.status, taskText))}
          </strong>
        </div>
      </div>

      <div className="detailFactsCard">
        <dl className="facts">
        <div><dt>{detailText("detail.status")}</dt><dd>{fetchingMeta ? detailText("detail.metadataStatus") : taskStatusLabel(t.status, taskText)}</dd></div>
        <div><dt>{detailText("detail.size")}</dt><dd className="num">{bytes(t.downloaded_bytes)} / {t.total_bytes ? bytes(t.total_bytes) : detailText("detail.pending")}</dd></div>
        {savedLocation && <div><dt>{detailText("detail.savedLocation")}</dt><dd className="hash">{savedLocation}</dd></div>}
        {exportError && Object.prototype.hasOwnProperty.call(AUTO_EXPORT_ERRORS, exportError) && (
          <div><dt>{detailText("detail.exportFailed")}</dt><dd role="status">{detailText(AUTO_EXPORT_ERRORS[exportError])}</dd></div>
        )}
        {t.status === "scheduled" && t.scheduled_at && <div><dt>{detailText("detail.scheduledStart")}</dt><dd>{new Date(t.scheduled_at).toLocaleString(locale)}</dd></div>}
        {source && <div><dt>{detailText("detail.source")}</dt><dd className="factAction"><span>{source}</span>
          {t.url && <button type="button" className="miniBtn" disabled={busy} aria-label={detailText("detail.copyLink")} onClick={onCopyLink}><Copy />{detailText("detail.copy")}</button>}
          {t.url && onSendToDesktop && <button type="button" className="miniBtn" disabled={busy} aria-label={detailText("detail.sendToDesktop")} onClick={onSendToDesktop}>{detailText("detail.sendToDesktop")}</button>}
        </dd></div>}
        {!bt && (t.active_connections > 0 || t.connection_count > 0) && <div><dt>{detailText("detail.connections")}</dt>
          <dd>{t.active_connections > 0 ? detailText("detail.activeConnections", { active: t.active_connections, total: t.connection_count || t.active_connections })
            : detailText("detail.connectionCount", { count: t.connection_count })}</dd></div>}
        {bt && <BtTaskFacts task={t} onCopyHash={(label, hash, success) => void copy(label, hash, success)} />}
        <TaskIntegrityRow key={`integrity:${t.id}`} task={t} busy={busy} onVerify={() => void act("task_verify", {}, detailText("detail.verified"))}
          onCopy={(label, digest) => void copy(label, digest, detailText("detail.copiedNamed", { label }))} />
        </dl>
      </div>

      {hasRespMeta && <details><summary><Info size={15} aria-hidden="true" />{detailText("detail.responseMetadata")}</summary>
        <dl className="facts metaFacts">
          {t.response_status != null && <div><dt>{detailText("detail.httpStatus")}</dt><dd className="num">{t.response_status}</dd></div>}
          {t.content_type && <div><dt>Content-Type</dt><dd className="hash">{t.content_type}</dd></div>}
          {t.etag && <div><dt>ETag</dt><dd className="hash">{t.etag}</dd></div>}
          {t.accepts_ranges != null && <div><dt>{detailText("detail.resumeSupport")}</dt><dd>{t.accepts_ranges ? detailText("detail.rangeSupported") : detailText("detail.noSegments")}</dd></div>}
          {t.destination && <div><dt>{detailText("detail.destination")}</dt><dd className="hash">{t.destination}</dd></div>}
          {t.collision_policy && <div><dt>{detailText("detail.collisionPolicy")}</dt><dd>{Object.prototype.hasOwnProperty.call(COLLISION_LABELS, t.collision_policy) ? detailText(COLLISION_LABELS[t.collision_policy]) : t.collision_policy}</dd></div>}
        </dl>
      </details>}

      <TaskTagEditor taskId={t.id} allTags={allTags} taskTags={taskTags} busy={busy} onBusyChange={setBusy}
        onTagsChanged={onTagsChanged} onTagCreated={onTagCreated} />

      {canRename && <details><summary><Pencil size={15} aria-hidden="true" />{detailText("detail.rename")}</summary>
        <label className="field">{detailText("detail.newFilename")}<input value={renameText} onChange={e => setRenameText(e.target.value)} placeholder={detailText("detail.newFilenameHint")} /></label>
        <div className="tools"><button type="button" disabled={busy || !renameText.trim() || renameText.trim() === taskName(t)}
          onClick={() => act("task_rename", { file_name: renameText.trim(), new_filename: renameText.trim() }, detailText("detail.filenameSaved"))}>{detailText("detail.saveFilename")}</button></div>
      </details>}

      {templateHost && <TaskTemplateSection key={`template:${t.id}:${templateHost}`} host={templateHost} task={t} busy={busy}
        onSave={name => act("domain_template_from_task", { name }, detailText("detail.domainTemplateSaved"))} />}

      {canRefreshUrl && <TaskRefreshSection key={`refresh:${t.id}`} autoOpen={["failed", "interrupted", "remote-changed"].includes(t.status)}
        taskId={t.id} originalUrl={t.url}
        busy={busy} working={working} url={refreshUrl} onUrlChange={setRefreshUrl} onSubmit={submitRefreshUrl}
        onError={setError} onNotice={setNotice} />}

      {canRefreshUrl && <TaskPrecheckSection key={`precheck:${t.id}:${t.url}`} id={t.id} disabled={busy || working} />}

      {canEditCompletion && <TaskCompletionSection key={`completion:${t.id}`} id={t.id} busy={busy}
        onSave={action => act("task_completion_action_set", { action }, detailText("detail.completionSaved"))} />}

      {!done && !bt && !telegramImport && <TaskRetrySection key={`retry:${t.id}`} policy={t.retry_policy_override} busy={busy}
        onSave={policy => act("task_update_advanced", { retry_policy: policy }, policy ? detailText("detail.retrySaved") : detailText("detail.retryReset"))} />}

      {!done && <details><summary><Gauge size={15} aria-hidden="true" />{detailText("detail.transferOptions")}</summary>
        <label className="field">{detailText("detail.limitRate")}<input type="number" min="0" value={limit} onChange={e => setLimit(e.target.value)} /><small>{detailText("detail.limitRateHint")}</small></label>
        <div className="tools">
          <button disabled={busy || Number(limit) < 0} onClick={() => act("task_set_limit", { bytesPerSecond: Math.round(Number(limit) * 1024) }, detailText("detail.limitRateSaved"))}>{detailText("detail.limitApply")}</button>
          {t.status !== "cancelled" && <button disabled={busy} onClick={() => act("task_action", { action: "cancel" })}>{detailText("detail.cancelDownload")}</button>}
        </div>
        {!bt && <>
          <label className="field">{detailText("detail.taskConnections")}<select value={connections} disabled={busy || working} onChange={e => setConnections(e.target.value)}>
            {[1, 2, 4, 8, 16, 32].map(n => <option key={n} value={n}>{detailText("detail.connectionCount", { count: n })}</option>)}</select>
            <small>{working ? detailText("detail.pauseBeforeConnections") : detailText("detail.newSegmentsHint")}</small></label>
          <div className="tools"><button disabled={busy || working} onClick={() => act("task_set_connections", { connections: Number(connections) }, detailText("detail.connectionsSaved"))}>{detailText("detail.connectionApply")}</button></div>
        </>}
      </details>}

      {!done && !telegramImport && <details><summary><SlidersHorizontal size={15} aria-hidden="true" />{detailText("detail.advancedQueue")}</summary>
        <div className="pair">
          <label className="field">{detailText("detail.priority")}<input aria-label={detailText("detail.priority")} type="number" step={1}
            min={MIN_PRIORITY} max={MAX_PRIORITY} value={priority} onChange={e => setPriority(e.target.value)} />
            <small>{detailText("detail.priorityHint")}</small></label>
          <label className="field">{detailText("detail.maxRetries")}<input aria-label={detailText("detail.maxRetries")} type="number" min="0" max="32" placeholder={detailText("detail.useGlobal")}
            value={maxRetries} onChange={e => setMaxRetries(e.target.value)} /></label>
        </div>
        <div className="chipWrap" role="group" aria-label={detailText("detail.priorityPresets")}>
          {PRIORITY_CHOICES.map(([value, label]) => <button type="button" key={value}
            className={priority === String(value) ? "chipBtn active" : "chipBtn"} aria-pressed={priority === String(value)}
            onClick={() => setPriority(String(value))}>{detailText(label)}</button>)}
        </div>
        <label className="field">{detailText("detail.conflictHandling")}<select aria-label={detailText("detail.taskConflictPolicy")} value={collision} onChange={e => setCollision(e.target.value as CollisionPolicy)}>
          <option value="rename">{detailText("detail.renamePolicy")}</option><option value="skip">{detailText("detail.skipPolicy")}</option><option value="overwrite">{detailText("detail.overwritePolicy")}</option></select></label>
        <label className="field">{detailText("detail.taskProxyOverride")}<select aria-label={detailText("detail.taskProxyOverride")} value={proxyChoice} onChange={e => setProxyChoice(e.target.value as TaskProxyChoice)}>
          <option value="global">{detailText("detail.useGlobalSettings")}</option><option value="direct">{detailText("detail.directProxy")}</option><option value="custom">{detailText("detail.customProxy")}</option></select></label>
        {proxyChoice === "custom" && <label className="field">{detailText("detail.taskProxyAddress")}<input autoCapitalize="none" spellCheck={false}
          placeholder="http://127.0.0.1:7890" value={proxyUrl} onChange={e => setProxyUrl(e.target.value)} /></label>}
        {proxyChoice === "custom" && <div className="taskProxyAuth">
          {proxyHasAuth && <small>{detailText("detail.keepProxyAuth")}</small>}
          <div className="taskNetworkGrid">
            <label className="field">{detailText("detail.proxyUsername")}<input autoCapitalize="none" autoComplete="off" spellCheck={false}
              value={proxyUser} disabled={busy || clearProxyAuth} onChange={e => setProxyUser(e.target.value)} /></label>
            <label className="field">{detailText("detail.proxyPassword")}<input type="password" autoComplete="off"
              value={proxyPassword} disabled={busy || clearProxyAuth} onChange={e => setProxyPassword(e.target.value)} /></label>
          </div>
          {proxyHasAuth && <label className="taskProxyClear"><input type="checkbox" checked={clearProxyAuth} disabled={busy}
            onChange={e => setClearProxyAuth(e.target.checked)} />{detailText("detail.clearTaskProxyAuth")}</label>}
          <TaskProxyTest key={t.id} id={t.id} draft={proxyDraft} disabled={busy} />
        </div>}
        <div className="tools">
          <button type="button" disabled={busy} onClick={() => void saveAdvanced(false)}>{detailText("detail.saveAdvanced")}</button>
          <button type="button" disabled={busy} onClick={() => void saveAdvanced(true)}><ArrowUpToLine />{detailText("detail.pinToQueueTop")}</button>
        </div>
      </details>}

      {canRedownloadCompletedTask(t) && <details><summary><MoreHorizontal size={15} aria-hidden="true" />{detailText("detail.moreActions")}</summary>
        <button disabled={busy} onClick={() => setRestart(true)}>{detailText("detail.redownload")}</button></details>}
    </div>}

    {done && bt && (selectedFiles.length > 0 ? <label className="field">{detailText("detail.chooseDownloaded")}<select aria-label={detailText("detail.chooseDownloaded")} value={chosenFile?.path ?? ""} onChange={e => setChosen(e.target.value)}>
      {selectedFiles.length > 1 && <option value="" disabled>{detailText("detail.chooseFile")}</option>}
      {selectedFiles.map(f => <option key={f.index} value={f.path}>{f.path}</option>)}</select></label>
      : btFileReading.failed ? <div className="tools wrap">
        <small role="status">{btFileText("failed")}</small>
        <button type="button" disabled={busy} onClick={btFileReading.refresh}>{btFileText("retry")}</button>
      </div> : <p className="mutedSmall" role="status">{filesLoaded ? detailText("detail.noSelectedFiles") : detailText("detail.readingBtFiles")}</p>)}
  </Sheet>;
}
