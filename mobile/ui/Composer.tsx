import { useEffect, useMemo, useRef, useState } from "react";
import { CustomSelect } from "./components/CustomSelect";
import {
  ArrowDownToLine, ClipboardPaste, FileUp, FolderOpen, History, KeyRound, Link2, ListFilter, LoaderCircle,
  SearchCheck, Terminal, X,
} from "lucide-react";
import {
  call, message,
  type BtFileEntry, type CollisionPolicy, type DownloadDirConfig, type Incoming,
  type MobilePrefs, type MobileTaskTemplate, type PrecheckResult, type TaskDirPick, type Torrent,
} from "./bridge";
import { bytes, drives, isMagnetUrl, links, platform } from "./model";
import { Sheet } from "./Sheet";
import { ToggleSwitch } from "./components/ToggleSwitch";
import { MediaPicker } from "./MediaPicker";
import { TelegramBatch } from "./TelegramBatch";
import { qualityLimit, useMediaDownload } from "./media";
import { expandSequenceUrls, MAX_SEQUENCE_EXPANSION } from "../../src/url-sequence";
import type { PrecheckConflict } from "../../src/types";
import { baiduEnterpriseSharePage } from "../../src/services/share-url";
import { ComposerBtOptions } from "./ComposerBtOptions";
import { ComposerHistory } from "./ComposerHistory";
import { ComposerFileSelection, type ComposerFile } from "./ComposerFileSelection";
import { ComposerConflicts } from "./ComposerConflicts";
import { PageLinkSelection } from "./PageLinkSelection";
import { canReadPageLinks, parsePageFileLinks, type PageFileLinks } from "./page-file-links";
import { composerHeaders, mobilePriorities, sameComposerOrigin } from "./composer-options";
import { ComposerError, useComposerText } from "./composer-text";
import { extractCleanLinksFromMixedText, hasMixedLinksNoise, parseMobileCurlCommand } from "./curl-parser";
import { extractSharePasscode } from "./share-passcode";
import { nextPresetStart } from "./template-schedule";
import { MOBILE_COMPLETION_OPTIONS, normalizeMobileCompletionAction, type MobileCompletionAction } from "./completion-action";
import "./composer.css";

interface Selection { torrent?: Torrent; key?: string; provider?: string; rows: ComposerFile[]; omitted?: number }
type DomainDefaults = { save_dir_label?: string; directory_authorized?: boolean; mobile_completion_action?: MobileCompletionAction };

function directFileKind(mode: string, url: string) {
  const path = new URL(url).pathname.toLowerCase();
  return mode === "file" ? "http" : mode === "hls" || mode === "dash" ? mode : path.endsWith(".m3u8") ? "hls" : path.endsWith(".mpd") ? "dash" : "http";
}

function isDirectDomainFile(mode: string, url: string) {
  try { return /^https?:\/\//i.test(url) && directFileKind(mode, url) === "http"; }
  catch { return false; }
}

export function Composer({ input, close, added, onLocateTask, onConfirmation, suspended, waitingShares, backRef }: {
  input: Incoming;
  close: () => void;
  added: (count: number) => void;
  onLocateTask: (id: string) => void;
  onConfirmation: () => void;
  suspended?: boolean;
  waitingShares: number;
  backRef?: { current: (() => boolean) | null };
}) {
  const tr = useComposerText();
  const initialRawText = input.text || "";
  const initialCurl = parseMobileCurlCommand(initialRawText);
  const initialText = initialCurl ? initialCurl.url : initialRawText;
  const initialPrimaryUrl = links(initialText)[0] || "";
  const initialDetectedCode = extractSharePasscode(initialRawText, initialPrimaryUrl);
  const [text, setText] = useState(initialText);
  const [mode, setMode] = useState("auto");
  const [name, setName] = useState("");
  const [code, setCode] = useState(initialDetectedCode);
  const [autoDetectedCode, setAutoDetectedCode] = useState(initialDetectedCode);
  const codeEditedManually = useRef(false);
  const lastPrimaryUrlRef = useRef(initialPrimaryUrl);
  const [connections, setConnections] = useState("");
  const [priority, setPriority] = useState(0);
  const [btPaused, setBtPaused] = useState(false);
  const [btStreaming, setBtStreaming] = useState(false);
  const [limit, setLimit] = useState("");
  const [collision, setCollision] = useState<"" | CollisionPolicy>("");
  const [checksum, setChecksum] = useState("");
  const [schedule, setSchedule] = useState("");
  const [headerReferer, setHeaderReferer] = useState(initialCurl?.referer || "");
  const [headerUa, setHeaderUa] = useState(initialCurl?.userAgent || "");
  const [headerCookie, setHeaderCookie] = useState(initialCurl?.cookie || "");
  const [headerAuthorization, setHeaderAuthorization] = useState(initialCurl?.authorization || "");
  const [curlParsed, setCurlParsed] = useState<{ headerCount: number } | null>(
    initialCurl ? { headerCount: initialCurl.headerCount } : null,
  );
  const [defaultCompletionAction, setDefaultCompletionAction] = useState<MobileCompletionAction | null>(null);
  const [completionOverride, setCompletionOverride] = useState<MobileCompletionAction>();
  const [globalDir, setGlobalDir] = useState<DownloadDirConfig | null>(null);
  const [taskDir, setTaskDir] = useState<TaskDirPick | null>(null);
  const taskDirFromTemplate = useRef(false);
  const [useGlobalDirectory, setUseGlobalDirectory] = useState(false);
  const [loadedDomainDefaults, setLoadedDomainDefaults] = useState<{ url: string; value: DomainDefaults }>();
  const [templates, setTemplates] = useState<MobileTaskTemplate[]>([]);
  const [activeTpl, setActiveTpl] = useState("");
  const [historyOpen, setHistoryOpen] = useState(false);
  const [advOpen, setAdvOpen] = useState(false);
  const advRef = useRef<HTMLDivElement>(null);
  const mediaRef = useRef<HTMLDivElement>(null);
  const errorRef = useRef<HTMLParagraphElement>(null);
  const [sel, setSel] = useState<Selection>();
  const [pageLinks, setPageLinks] = useState<PageFileLinks>();
  const [exactLinks, setExactLinks] = useState<string[]>();
  const [indices, setIndices] = useState<number[]>([]);
  const [quarkSaveSelection, setQuarkSaveSelection] = useState<number[]>();
  const [busy, setBusy] = useState(false);
  const [cancellable, setCancellable] = useState(false);
  const [error, setError] = useState<string | ComposerError>("");
  const [precheck, setPrecheck] = useState<PrecheckResult | null>(null);
  const [prechecking, setPrechecking] = useState(false);
  const [localConflicts, setLocalConflicts] = useState<PrecheckConflict[] | null>(null);
  const [pendingConflictConfirmation, setPendingConflictConfirmation] = useState<PrecheckConflict[] | null>(null);
  const [pendingDiskConfirmation, setPendingDiskConfirmation] = useState<PrecheckResult | null>(null);
  const precheckRevision = useRef(0);
  const running = useRef(false);
  const media = useMediaDownload();
  const editable = useRef(false);
  const resumeAfterLogin = useRef(false);
  const urls = exactLinks ?? links(text);
  const enterpriseBaiduPage = !exactLinks && urls.length === 1 ? baiduEnterpriseSharePage(urls[0]) : undefined;
  const provider = exactLinks ? "" : platform(urls[0] || "");
  const telegram = provider === "Telegram";
  const telegramFlow = (mode === "auto" || mode === "enhanced") && urls.length > 0 && urls.every(url => platform(url) === "Telegram");
  const isDrive = drives.includes(provider) && mode === "auto" && !enterpriseBaiduPage;
  const canViewReturned = isDrive && provider === "quark" && typeof error === "string" && error.includes("目录分页未返回全部条目");
  const allBt = !!sel?.torrent || !!input.torrent || (urls.length > 0 && urls.every(url => isMagnetUrl(url) || /\.torrent(?:$|\?)/i.test(url)));
  const directDomainUrl = !sel && !enterpriseBaiduPage && urls.length === 1
    && (mode === "file" || (mode === "auto" && !provider && !allBt)) && isDirectDomainFile(mode, urls[0]) ? urls[0] : "";
  const domainDefaults = directDomainUrl && loadedDomainDefaults?.url === directDomainUrl ? loadedDomainDefaults.value : undefined;
  const waitingForCompletionDefault = (defaultCompletionAction === null || (!!directDomainUrl && !domainDefaults)) && !allBt && !telegramFlow
    && !enterpriseBaiduPage && mode !== "page" && (!isDrive || !!sel);
  const canPrecheck = !sel && urls.length === 1 && !telegramFlow && !isDrive && !allBt && !enterpriseBaiduPage && !provider
    && /^https?:\/\//i.test(urls[0]) && (mode === "auto" || mode === "file");

  useEffect(() => {
    if (!media.view) return;
    const raf = requestAnimationFrame(() => {
      mediaRef.current?.scrollIntoView({ behavior: "smooth", block: "nearest" });
    });
    return () => cancelAnimationFrame(raf);
  }, [media.view]);

  useEffect(() => {
    if (!error) return;
    const raf = requestAnimationFrame(() => {
      errorRef.current?.scrollIntoView({ behavior: "smooth", block: "nearest" });
    });
    return () => cancelAnimationFrame(raf);
  }, [error]);

  function openAdvancedSection() {
    setAdvOpen(true);
    requestAnimationFrame(() => {
      advRef.current?.scrollIntoView({ behavior: "smooth", block: "nearest" });
    });
  }
  const precheckConflicts = canPrecheck && precheck?.conflicts?.length ? precheck.conflicts : null;
  const conflicts = canPrecheck ? precheckConflicts ?? localConflicts : null;
  const confirmingConflict = !!conflicts?.length && pendingConflictConfirmation === conflicts;
  const diskShortage = canPrecheck && precheck?.disk_state === "insufficient" ? precheck : null;
  const confirmingDisk = !!diskShortage && pendingDiskConfirmation === diskShortage;
  const safeClose = () => { if (!running.current || editable.current) { media.cancel(); close(); } };
  useEffect(() => {
    if (!backRef) return;
    if (suspended) {
      backRef.current = null;
      return;
    }
    backRef.current = () => {
      if (pageLinks) setPageLinks(undefined);
      else if (confirmingDisk) setPendingDiskConfirmation(null);
      else if (confirmingConflict) setPendingConflictConfirmation(null);
      else safeClose();
      return true;
    };
    return () => { backRef.current = null; };
  });

  useEffect(() => {
    let alive = true;
    void call<MobilePrefs>("mobile_prefs_get")
      .then(prefs => { if (alive) setDefaultCompletionAction(normalizeMobileCompletionAction(prefs?.default_completion_action)); })
      .catch(() => { if (alive) setDefaultCompletionAction("none"); });
    void call<DownloadDirConfig>("dir_get").then(d => { if (alive && d?.label) setGlobalDir(d); }).catch(() => {});
    void call<MobileTaskTemplate[]>("task_templates_list").then(list => { if (alive && Array.isArray(list)) setTemplates(list); }).catch(() => {});
    return () => { alive = false; precheckRevision.current++; };
  }, []);

  useEffect(() => {
    if (!directDomainUrl) return;
    let alive = true;
    void call<DomainDefaults>("domain_template_defaults", { url: directDomainUrl })
      .then(value => { if (alive) setLoadedDomainDefaults({ url: directDomainUrl, value: value ?? {} }); })
      .catch(() => { if (alive) setLoadedDomainDefaults({ url: directDomainUrl, value: {} }); });
    return () => { alive = false; };
  }, [directDomainUrl]);

  async function work(operation: () => Promise<void>) {
    if (running.current) return;
    running.current = true; media.start(); setBusy(true); setError("");
    try { await operation(); } catch (e) { setError(e instanceof ComposerError ? e : message(e)); }
    finally { running.current = false; editable.current = false; setCancellable(false); setBusy(false); }
  }
  async function inspectTorrent(torrent: Torrent) {
    const info = await call<{ files: BtFileEntry[] }>("bt_inspect_torrent", torrent);
    const rows = info.files.map(f => ({ index: f.index, name: f.path, size: f.length_bytes }));
    setSel({ torrent, rows }); setIndices(rows.map(r => r.index));
  }
  useEffect(() => { if (input.torrent) void work(() => inspectTorrent(input.torrent!)); }, [input]);
  function pick() { void work(async () => { const file = await call<Torrent | null>("pick_torrent"); if (file) await inspectTorrent(file); }); }
  function invalidatePrecheck() {
    precheckRevision.current++;
    setPrecheck(null);
    setLocalConflicts(null);
    setPrechecking(false);
    setPendingConflictConfirmation(null);
    setPendingDiskConfirmation(null);
  }
  function handleCodeChange(value: string) {
    codeEditedManually.current = value.trim().length > 0;
    setCode(value);
  }
  function changeText(value: string, explicitLinks?: string[], preservePasscode?: string) {
    resumeAfterLogin.current = false;
    media.reset();
    invalidatePrecheck();
    const parsedCurl = explicitLinks ? null : parseMobileCurlCommand(value);
    const effectiveValue = parsedCurl ? parsedCurl.url : value;
    const nextUrls = explicitLinks ?? links(effectiveValue);
    const prevPrimary = urls[0] || "";
    const nextPrimary = nextUrls[0] || "";
    if (parsedCurl) {
      setHeaderReferer(parsedCurl.referer);
      setHeaderUa(parsedCurl.userAgent);
      setHeaderCookie(parsedCurl.cookie);
      setHeaderAuthorization(parsedCurl.authorization);
      setCurlParsed({ headerCount: parsedCurl.headerCount });
    } else {
      setCurlParsed(null);
      if (prevPrimary && !sameComposerOrigin(prevPrimary, nextPrimary)) {
        setHeaderCookie("");
        setHeaderAuthorization("");
        setHeaderReferer("");
      }
    }
    const detected = explicitLinks
      ? ""
      : (extractSharePasscode(effectiveValue, nextPrimary) || preservePasscode || "");
    if (nextPrimary) {
      const priorPrimary = lastPrimaryUrlRef.current;
      const isPrefixOfPrior = Boolean(priorPrimary && priorPrimary.startsWith(nextPrimary));
      const switchedLink = Boolean(priorPrimary && !isPrefixOfPrior && !nextPrimary.startsWith(priorPrimary));
      if (!isPrefixOfPrior) lastPrimaryUrlRef.current = nextPrimary;
      if (switchedLink) {
        codeEditedManually.current = false;
        setCode(detected);
        setAutoDetectedCode(detected);
      } else if (!codeEditedManually.current || !code.trim()) {
        if (detected) {
          setCode(detected);
          setAutoDetectedCode(detected);
        } else if (!codeEditedManually.current) {
          setCode("");
          setAutoDetectedCode("");
        }
      }
    } else if (!codeEditedManually.current) {
      setCode("");
      setAutoDetectedCode("");
    }
    setText(effectiveValue);
    setExactLinks(explicitLinks);
    setError("");
  }
  const cleanMixedLinks = useMemo(
    () => (exactLinks ? [] : extractCleanLinksFromMixedText(text)),
    [exactLinks, text],
  );
  const showExtractCleanLinks = useMemo(
    () => !exactLinks && hasMixedLinksNoise(text, cleanMixedLinks),
    [exactLinks, text, cleanMixedLinks],
  );
  const [textBeforeClean, setTextBeforeClean] = useState<string | null>(null);
  function handleExtractCleanLinks() {
    if (cleanMixedLinks.length < 2) return;
    setTextBeforeClean(text);
    const preservedCode = code.trim() || extractSharePasscode(text, cleanMixedLinks[0]);
    changeText(cleanMixedLinks.join("\n"), undefined, preservedCode);
  }
  async function extractFromPage() {
    const response = await call<{ links?: unknown; truncated?: boolean } | null>("page_extract_links", { url: urls[0] });
    if (!response) return;
    const result = parsePageFileLinks(response);
    if (result.links.length) setPageLinks(result);
    else setError(new ComposerError("error.noPageLinks"));
  }
  const showMedia = !telegramFlow && urls.length === 1 && !enterpriseBaiduPage && (mode === "enhanced" || (mode === "auto" && !!provider && !isDrive));
  async function chooseMedia(episode = "") {
    resumeAfterLogin.current = false; editable.current = true; setCancellable(true);
    const value = await media.inspect(urls[0], mode === "enhanced", episode);
    if (value) media.show(value, !!episode);
  }
  async function confirmAccess() {
    const url = urls[0], enhanced = mode === "enhanced";
    const result = await media.authorize(url, enhanced);
    if (result?.formats.length && resumeAfterLogin.current) {
      resumeAfterLogin.current = false;
      const count = await media.enqueue(url, enhanced, options(url, false), undefined, result, defaultCompletionAction ?? undefined);
      if (count !== null) added(count);
    }
  }
  async function runPrecheck() {
    if (!canPrecheck || prechecking) return;
    const revision = ++precheckRevision.current;
    setPrechecking(true); setError("");
    setLocalConflicts(null);
    setPendingConflictConfirmation(null);
    setPendingDiskConfirmation(null);
    try {
      const result = await call<PrecheckResult>("precheck_url", {
        url: urls[0], file_name: name.trim() || undefined, headers: headersFor(urls[0]),
      });
      if (precheckRevision.current === revision) setPrecheck(result);
    } catch (cause) {
      if (precheckRevision.current === revision) setError(cause instanceof ComposerError ? cause : message(cause));
    } finally {
      if (precheckRevision.current === revision) setPrechecking(false);
    }
  }
  async function pickTaskDir() {
    if (busy) return;
    setError("");
    try {
      const picked = await call<TaskDirPick | null>("dir_pick_for_task");
      if (picked && picked.treeUri) { invalidatePrecheck(); taskDirFromTemplate.current = false; setTaskDir(picked); setUseGlobalDirectory(false); }
    } catch (e) { setError(message(e)); }
  }
  function resetTemplate() {
    invalidatePrecheck();
    setActiveTpl("");
    setConnections("");
    setLimit("");
    setSchedule("");
    setCollision("");
    if (taskDirFromTemplate.current) {
      taskDirFromTemplate.current = false;
      setTaskDir(null);
    }
    setHeaderReferer("");
    setHeaderUa("");
    setHeaderCookie("");
    setHeaderAuthorization("");
  }
  function applyTemplate(tpl: MobileTaskTemplate) {
    invalidatePrecheck();
    setCurlParsed(null);
    setActiveTpl(tpl.id);
    setConnections(tpl.connections ? String(tpl.connections) : "");
    setLimit(tpl.speed_limit_kbps ? String(tpl.speed_limit_kbps) : "");
    setSchedule(nextPresetStart(tpl.scheduled_at));
    setCollision(tpl.collision_policy || "");
    if (tpl.save_dir_uri && tpl.save_dir_label) {
      taskDirFromTemplate.current = true;
      setTaskDir({ treeUri: tpl.save_dir_uri, label: tpl.save_dir_label });
    } else if (taskDirFromTemplate.current) {
      taskDirFromTemplate.current = false;
      setTaskDir(null);
    }
    setHeaderReferer(tpl.headers?.Referer || tpl.headers?.referer || "");
    setHeaderUa(tpl.headers?.["User-Agent"] || tpl.headers?.["user-agent"] || "");
    setHeaderCookie(tpl.headers?.Cookie || tpl.headers?.cookie || "");
    setHeaderAuthorization(tpl.headers?.Authorization || tpl.headers?.authorization || "");
  }
  async function openSourcePage(url = urls[0]) {
    const result = await call<{ count?: number } | null>("resolve_page", { url, ...options(url, false) });
    if (result !== null) added(result.count || 1);
  }

  function headersFor(target: string) {
    return composerHeaders(urls[0], target, {
      Referer: headerReferer, "User-Agent": headerUa, Cookie: headerCookie, Authorization: headerAuthorization,
    });
  }

  function options(target = urls[0], inheritCompletion = true) {
    const time = schedule ? new Date(schedule).getTime() : 0;
    if (schedule && (!Number.isFinite(time) || time <= Date.now())) throw new ComposerError("error.futureStart");
    const digest = checksum.replace(/^(?:md5|sha-?1|sha-?256):/i, "");
    if (checksum && (!/^[0-9a-f]+$/i.test(digest) || ![32, 40, 64].includes(digest.length))) {
      throw new ComposerError("error.checksum");
    }
    if (Number(limit) < 0 || !Number.isFinite(Number(limit))) throw new ComposerError("error.speed");
    const inheritedAction = inheritCompletion && defaultCompletionAction !== "none" ? defaultCompletionAction : undefined;
    return {
      filename: name.trim() || undefined,
      connections: connections ? Number(connections) : undefined,
      priority,
      scheduled_at: time || undefined,
      expected_checksum: checksum || undefined,
      per_task_speed_limit: Math.round(Number(limit) * 1024),
      collision_policy: collision || undefined,
      save_dir_uri: taskDir?.treeUri || undefined,
      save_dir_label: taskDir?.label || undefined,
      headers: headersFor(target),
      completion_action: completionOverride ?? inheritedAction ?? undefined,
    };
  }

  function btOptions() {
    if (Number(limit) < 0 || !Number.isFinite(Number(limit))) throw new ComposerError("error.speed");
    return {
      save_dir_uri: taskDir?.treeUri || undefined,
      save_dir_label: taskDir?.label || undefined,
      per_task_speed_limit: Math.round(Number(limit) * 1024),
      collision_policy: collision || undefined,
      start_paused: btPaused,
      streaming_priority: btStreaming,
    };
  }

  async function addSelection() {
    if (!sel || !indices.length) throw new ComposerError("error.noFiles");
    if (sel.torrent) { await call("bt_task_add", { ...sel.torrent, selected_files: indices, ...btOptions() }); added(1); return; }
    const allowQuarkSave = sel.provider === "quark" && quarkSaveSelection === indices;
    const selectionOptions = options();
    let count = 0;
    for (const index of indices) {
      const downloadOptions = { ...selectionOptions, filename: indices.length === 1 ? name.trim() || undefined : undefined,
        expected_checksum: indices.length === 1 ? checksum || undefined : undefined,
        completion_action: indices.length === 1 ? selectionOptions.completion_action : undefined,
        allow_save: allowQuarkSave };
      await call("drive_add", { key: sel.key, index, options: downloadOptions });
      setIndices(current => current.filter(id => id !== index));
      setSel(current => current && ({ ...current, rows: current.rows.filter(row => row.index !== index) }));
      count++;
    }
    added(count);
  }

  async function inspectDrive(url: string, site: string, allowVisible = false) {
    const info = await call<{ key: string; files: ComposerFile[]; omitted_items?: number }>("drive_inspect", {
      provider: site, url, pass_code: code, ...(allowVisible ? { allow_visible: true } : {}),
    });
    setSel({ key: info.key, provider: site, rows: info.files, omitted: info.omitted_items });
    setIndices(allowVisible ? [] : info.files.map(file => file.index));
  }

  async function addLinks() {
    if (!urls.length) throw new ComposerError("error.noLinks");
    if (enterpriseBaiduPage) { await openSourcePage(enterpriseBaiduPage); return; }
    if (!exactLinks && urls.some(baiduEnterpriseSharePage)) throw new ComposerError("error.enterpriseAlone");
    let batch = exactLinks;
    if (!batch) {
      const expanded = new Set<string>();
      for (const url of urls) {
        const group = expandSequenceUrls(url);
        if (group.error) throw new Error(group.error);
        group.urls.forEach(link => expanded.add(link));
        if (expanded.size > MAX_SEQUENCE_EXPANSION) throw new ComposerError("error.tooManyLinks", { count: MAX_SEQUENCE_EXPANSION });
      }
      batch = Array.from(expanded);
    }
    let count = 0, consumed = 0;
    for (const url of batch) {
      const site = exactLinks ? "" : platform(url);
      if (isMagnetUrl(url)) await call("bt_task_add", { source: url, ...btOptions() });
      else if (mode === "auto" && /\.torrent$/i.test(new URL(url).pathname) && (!exactLinks || batch.length === 1)) {
        if (batch.length > 1) throw new ComposerError("error.torrentAlone");
        await inspectTorrent(await call<Torrent>("remote_torrent", { url })); return;
      } else if (mode === "auto" && drives.includes(site)) {
        if (batch.length > 1) throw new ComposerError("error.driveAlone");
        await inspectDrive(url, site);
        return;
      } else if (mode === "enhanced" || (mode === "auto" && site)) {
        editable.current = true; setCancellable(true);
        const inheritedAction = batch.length === 1 ? defaultCompletionAction ?? undefined : undefined;
        const n = await media.enqueue(url, mode === "enhanced", options(url, false), media.view, undefined, inheritedAction);
        if (n === null) { resumeAfterLogin.current = batch.length === 1 && !media.view; return; }
        editable.current = false; setCancellable(false); count += n - 1;
      } else if (mode === "page") {
        const selected = await call<{ count?: number } | null>("resolve_page", { url, ...options(url, false) });
        if (selected == null) return;
        if (selected.count) count += selected.count - 1;
      } else {
        const kind = directFileKind(mode, url);
        const download = options(url, batch.length === 1);
        const taskDownload = batch.length > 1
          ? { ...download, filename: undefined, expected_checksum: undefined }
          : download;
        await call("task_add", { url, ...taskDownload, kind, ...(kind === "http" ? {
          use_domain_defaults: true, domain_completion_shown: batch.length === 1 ? domainDefaults?.mobile_completion_action : undefined,
          completion_action_explicit: completionOverride !== undefined, use_global_directory: useGlobalDirectory,
        } : {}) });
        if (!download.headers && kind === "http") void call("composer_history_remember", { url }).catch(() => {});
      }
      count++; consumed++;
      if (batch.length > 1) {
        const remaining = batch.slice(consumed);
        changeText(remaining.join("\n"), exactLinks ? remaining : undefined);
      }
    }
    added(count);
  }

  function submit(confirmed?: "conflict" | "disk") {
    if (busy || prechecking || waitingForCompletionDefault) return;
    if ((confirmed === "conflict" && !confirmingConflict) || (confirmed === "disk" && !confirmingDisk)) return;
    if (conflicts?.length && !confirmed) {
      onConfirmation();
      setPendingConflictConfirmation(conflicts);
      return;
    }
    setPendingConflictConfirmation(null);
    void work(async () => {
      // Compare existing records before starting a direct file task. Streams can be recorded again.
      if (!confirmed && canPrecheck && (mode === "file" || !/\.(?:m3u8|mpd|torrent)$/i.test(new URL(urls[0]).pathname))) {
        const revision = precheckRevision.current;
        const matches = await call<PrecheckConflict[]>("composer_duplicate_check", { url: urls[0] });
        if (revision !== precheckRevision.current) return;
        if (matches.length) {
          onConfirmation();
          setLocalConflicts(matches);
          setPendingConflictConfirmation(matches);
          return;
        }
      }
      if (diskShortage && confirmed !== "disk") {
        onConfirmation();
        setPendingDiskConfirmation(diskShortage);
        return;
      }
      setPendingDiskConfirmation(null);
      await (sel ? addSelection() : addLinks());
    });
  }

  if (suspended) return null;
  if (pageLinks) return <PageLinkSelection result={pageLinks} back={() => setPageLinks(undefined)}
    useSelection={picked => {
      changeText(picked.join("\n"), picked);
      setMode("auto");
      setPageLinks(undefined);
    }} />;

  const domainDirectory = !useGlobalDirectory && domainDefaults?.save_dir_label;
  const batchUsesDomainFolders = urls.length > 1 && (mode === "auto" || mode === "file") && urls.some(url => isDirectDomainFile(mode, url));
  const domainAction = completionOverride === undefined && MOBILE_COMPLETION_OPTIONS.find(option => option.value === domainDefaults?.mobile_completion_action);
  const displayDir = taskDir?.label || domainDirectory || globalDir?.label || "Download/MaobuFetch";
  const switchableDomainDirectory = !taskDir && (!!domainDefaults?.save_dir_label || batchUsesDomainFolders);
  const directoryPicker = <div className={"dirPickBar" + (switchableDomainDirectory ? " domainDirPickBar" : "")} role="group" aria-label={tr("location")}>
    <div className="dirPickInfo">
      <FolderOpen aria-hidden="true" />
      <span>
        {!taskDir && domainDirectory && <small className="composerDomainPrefix">{tr("templateSaveTo")}</small>}
        <strong className="dirPathText">{displayDir}</strong>
      </span>
    </div>
    <div className="composerDirActions">
      {taskDir && <button type="button" className="icon searchClear" aria-label={tr("resetFolder")}
        disabled={busy} onClick={() => { invalidatePrecheck(); setTaskDir(null); setUseGlobalDirectory(true); }}><X /></button>}
      {switchableDomainDirectory && <button type="button" className="composerLinkBtn" disabled={busy}
        onClick={() => { invalidatePrecheck(); setUseGlobalDirectory(!useGlobalDirectory); }}>{tr(useGlobalDirectory ? "useTemplateFolder" : "useGlobalFolder")}</button>}
      <button type="button" className="composerLinkBtn" aria-label={tr("changeFolder")} disabled={busy} onClick={() => void pickTaskDir()}>{tr("changeShort")}</button>
    </div>
  </div>;
  const btControls = <ComposerBtOptions limit={limit} collision={collision} paused={btPaused} streaming={btStreaming}
    busy={busy} onLimit={setLimit} onCollision={setCollision} onPaused={setBtPaused} onStreaming={setBtStreaming} />;

  const needsMediaAuthorize = !sel && !!media.view && !media.view.formats.length && !!media.view.canAuthorize
    && media.episodes.every(id => id === (media.view?.episodes.find(e => e.current)?.id || ""));
  const authorizeLabel = provider === "X / Twitter"
    ? tr("picker.openX")
    : media.view?.source === "Telegram"
      ? tr("picker.openTelegram")
      : tr("picker.retryOfficial");

  const footerAction = confirmingDisk && diskShortage ? (
    <div className="composerConfirmation">
      <p role="status">{tr("diskConfirm", {
        available: bytes(diskShortage.available_disk_bytes), required: bytes(diskShortage.required_disk_bytes),
      })}</p>
      <div className="tools">
        <button type="button" onClick={() => setPendingDiskConfirmation(null)}>{tr("backCheck")}</button>
        <button type="button" className="primary" disabled={busy || waitingForCompletionDefault} onClick={() => submit("disk")}>{tr("diskContinue")}</button>
      </div>
    </div>
  ) : confirmingConflict && conflicts ? (
    <div className="composerConfirmation">
      <p role="status">{tr(precheckConflicts ? "precheckConfirm" : "localConfirm", { count: conflicts.length })}</p>
      <div className="tools">
        <button type="button" onClick={() => setPendingConflictConfirmation(null)}>{tr("backCheck")}</button>
        <button type="button" className="primary" disabled={busy || waitingForCompletionDefault} onClick={() => submit("conflict")}>{tr("conflictContinue")}</button>
      </div>
    </div>
  ) : (sel || !telegramFlow) ? (
    <div className="composerFooterRow">
      <button className="primary full composerSubmitBtn" disabled={busy || prechecking || waitingForCompletionDefault || (sel ? !indices.length : !text.trim()) ||
        (!needsMediaAuthorize && !!media.view && (!media.episodes.length || (!media.view.formats.length && media.episodes.every(id => id === (media.view?.episodes.find(e => e.current)?.id || "")))))}
        onClick={() => needsMediaAuthorize ? void work(confirmAccess) : submit()}>
        {busy ? <LoaderCircle className="spin" /> : <ArrowDownToLine />}
        {busy ? media.stage || tr("working") : needsMediaAuthorize ? authorizeLabel : tr(
          allBt && btPaused && (sel || urls.some(isMagnetUrl)) ? "addPaused" :
            sel ? (allBt || !schedule ? "downloadSelected" : "scheduleDownload") :
            enterpriseBaiduPage ? "openShare" : isDrive ? "viewShare" :
            !allBt && schedule ? "scheduleDownload" :
            media.view?.formats.some(f => f.live) ? "record" : "download"
        )}
      </button>
    </div>
  ) : undefined;

  const titleBadge = !sel ? (
    <span className={"composerCountBadge" + (urls.length ? " isBlue" : "")}>
      {urls.length ? tr("summary.links", { count: urls.length }) : tr("summary.hint")}
    </span>
  ) : undefined;

  return <Sheet title={tr(sel ? "files" : "new")} titleBadge={titleBadge} close={safeClose} closeLabel={tr("close")} dismissible={!busy || cancellable} footer={footerAction} variant="sheet" className="composerDialog">
    {waitingShares > 0 && <p className="mutedSmall" role="status">
      {tr("waitingShares", { count: waitingShares })}
    </p>}
    {sel ? <>
      {!!sel.omitted && <p role="status" className="mutedSmall">
        {tr("quarkOmitted", { count: sel.omitted })}
      </p>}
      <ComposerFileSelection rows={sel.rows} indices={indices} onChange={setIndices} busy={busy}
        individualSelection={!!sel.omitted} />
      <div className="composerSettingsGroup">{directoryPicker}</div>
      {sel.torrent && btControls}
      {sel.provider === "quark" && indices.length > 0 && (
        <ToggleSwitch checked={quarkSaveSelection === indices} disabled={busy}
          label={tr("quarkSave")} hint={tr("quarkSaveHint")}
          onChange={checked => setQuarkSaveSelection(checked ? indices : undefined)} />
      )}
      <button className="textBtn" disabled={busy} onClick={() => { setSel(undefined); setQuarkSaveSelection(undefined); setError(""); }}>{tr("backToLinks")}</button>
    </> : <>
      <div className="composerBasicPane">
        <section className="composerInputCard">
          <textarea id="composer-url-input" aria-label={tr("input")} autoCapitalize="none" spellCheck={false} value={text} disabled={busy}
            onChange={e => changeText(e.target.value)} placeholder={tr("placeholder")} rows={media.view ? 2 : 3} />
          {(curlParsed || showExtractCleanLinks || textBeforeClean !== null) && (
            <div className="composerSmartBar">
              {textBeforeClean !== null && (
                <button
                  type="button"
                  className="composerSmartInspectBtn"
                  disabled={busy}
                  onClick={() => {
                    changeText(textBeforeClean);
                    setTextBeforeClean(null);
                  }}
                >
                  <span>撤销提取</span>
                </button>
              )}
              {curlParsed && (
                <div className="composerSmartBadge" role="status">
                  <Terminal size={13} aria-hidden="true" />
                  <span className="composerSmartText">
                    {curlParsed.headerCount > 0
                      ? tr("curl.parsedHeaders", { count: curlParsed.headerCount })
                      : tr("curl.parsedUrl")}
                  </span>
                  {curlParsed.headerCount > 0 && !sel && !allBt && !telegramFlow && (
                    <button
                      type="button"
                      className="composerSmartInspectBtn"
                      disabled={busy}
                      onClick={openAdvancedSection}
                    >
                      {tr("curl.inspectAdvanced")}
                    </button>
                  )}
                </div>
              )}
              {showExtractCleanLinks && (
                <button
                  type="button"
                  className="composerSmartPill"
                  disabled={busy}
                  onClick={handleExtractCleanLinks}
                >
                  <ListFilter size={13} aria-hidden="true" />
                  <span>{tr("cleanLinks.action", { count: cleanMixedLinks.length })}</span>
                </button>
              )}
            </div>
          )}
          <div className="composerQuickTools">
            <div className="composerQuickLeft">
              <button type="button" className="composerChip" disabled={busy} onClick={() => void work(async () => {
                const value = await call<string>("clipboard"); if (!value) throw new ComposerError("error.emptyClipboard");
                changeText(value);
              })}><ClipboardPaste /><span>{tr("paste")}</span></button>
              <button type="button" className="composerChip" disabled={busy} aria-label={tr("pickTorrent")} onClick={pick}>
                <FileUp /><span>{tr("pickTorrentShort")}</span>
              </button>
              <button type="button" className={"composerChip" + (historyOpen ? " isActive" : "")} disabled={busy}
                aria-expanded={historyOpen} aria-label={tr("history.title")}
                onClick={() => setHistoryOpen(open => !open)}>
                <History /><span>{tr("history.short")}</span>
              </button>
              {!exactLinks && urls.length === 1 && !isDrive && canReadPageLinks(urls[0]) && (
                <button type="button" className="composerChip" disabled={busy} onClick={() => void work(extractFromPage)}>
                  <Link2 /><span>{tr("extractLinks")}</span>
                </button>
              )}
            </div>
            {canPrecheck && (
              <button type="button" className="composerChip isAccent" disabled={busy || prechecking}
                aria-label={tr(prechecking ? "prechecking" : "precheck")}
                onClick={() => void runPrecheck()}>
                {prechecking ? <LoaderCircle className="spin" /> : <SearchCheck />}
                <span>{tr(prechecking ? "prechecking" : "precheckShort")}</span>
              </button>
            )}
          </div>
          {historyOpen && <ComposerHistory disabled={busy} onChoose={url => { changeText(url); setHistoryOpen(false); }} />}
        </section>

        <div className="composerSettingsGroup">
          {directoryPicker}
          {!allBt && (
            <div className="composerTplRow">
              <div className="composerTplList" role="group" aria-label={tr("applyTemplate")}>
                <button type="button" disabled={busy}
                  className={"composerTplPill" + (!activeTpl ? " active" : "")}
                  aria-pressed={!activeTpl} onClick={resetTemplate}>{tr("templateDefault")}</button>
                {templates.map(tpl => (
                  <button key={tpl.id} type="button" disabled={busy}
                    className={"composerTplPill" + (activeTpl === tpl.id ? " active" : "")}
                    aria-pressed={activeTpl === tpl.id}
                    onClick={() => activeTpl === tpl.id ? resetTemplate() : applyTemplate(tpl)}>{tpl.name}</button>
                ))}
              </div>
              <button
                type="button"
                className={"composerLinkBtn composerAdvToggle" + (advOpen ? " isOpen" : "")}
                disabled={busy}
                aria-expanded={advOpen}
                aria-label={tr("advanced")}
                onClick={() => setAdvOpen(open => !open)}
              >
                {tr(advOpen ? "advancedCollapse" : "advancedShort")}
              </button>
            </div>
          )}
          {!allBt && advOpen && (
            <div ref={advRef} className="composerAdvPanel">
              <fieldset className="composer-options" disabled={busy}>
                <div className="composerAdvGrid">
                  <label className="field">{tr("linkType")}<CustomSelect
                    value={mode}
                    onChange={next => { media.reset(); invalidatePrecheck(); setMode(next); }}
                    options={(["auto", "page", "enhanced", "hls", "dash", "file"] as const).map(id => ({ value: id, label: tr(`mode.${id}`) }))}
                  /></label>
                  <label className="field">{tr("priority")}<CustomSelect
                    value={priority}
                    onChange={next => setPriority(Number(next))}
                    options={mobilePriorities.map(item => ({ value: item.value, label: tr(item.key) }))}
                  /></label>
                </div>
                <label className="field">{tr("name")}<input value={name} onChange={e => { setName(e.target.value); invalidatePrecheck(); }} placeholder={tr("originalName")} /></label>
                <div className="composerAdvGrid">
                  <label className="field">{tr("connections")}<CustomSelect
                    ariaLabel={tr("taskConnections")}
                    value={connections}
                    onChange={next => setConnections(String(next))}
                    options={[
                      { value: "", label: tr("inheritSettings") },
                      ...[1, 2, 4, 8, 16, 32].map(i => ({ value: String(i), label: String(i) })),
                    ]}
                  /></label>
                  <label className="field">{tr("speedLimit")}<input type="number" min="0" value={limit} placeholder={tr("unlimited")} onChange={e => setLimit(e.target.value)} /></label>
                </div>
                <div className="composerAdvGrid">
                  <label className="field">{tr("collision")}<CustomSelect
                    value={collision}
                    onChange={next => setCollision(next as "" | CollisionPolicy)}
                    options={[
                      { value: "", label: tr("inheritGlobal") },
                      ...(["rename", "skip", "overwrite"] as const).map(id => ({ value: id, label: tr(id) })),
                    ]}
                  /></label>
                  <label className="field">{tr("completion")}<CustomSelect
                    ariaLabel={tr("completion")}
                    value={completionOverride ?? domainDefaults?.mobile_completion_action ?? defaultCompletionAction ?? "none"}
                    disabled={busy || waitingForCompletionDefault}
                    onChange={next => setCompletionOverride(normalizeMobileCompletionAction(String(next)))}
                    options={MOBILE_COMPLETION_OPTIONS.map(action => ({ value: action.value, label: tr(`completion.${action.value}`) }))}
                  /></label>
                </div>
                <small className="composerAdvHint">{tr("completionHint")}</small>

                <div className="composerAdvSection"><span>{tr("advGroup.headers")}</span></div>
                <div className="composerAdvGrid">
                  <label className="field">Referer<input autoCapitalize="none" spellCheck={false} value={headerReferer} onChange={e => { setHeaderReferer(e.target.value); invalidatePrecheck(); }} placeholder={tr("refererHint")} /></label>
                  <label className="field">User-Agent<input autoCapitalize="none" spellCheck={false} value={headerUa} onChange={e => { setHeaderUa(e.target.value); invalidatePrecheck(); }} placeholder={tr("userAgentHint")} /></label>
                </div>
                <div className="composerAdvGrid">
                  <label className="field">Cookie<input type="password" autoComplete="off" value={headerCookie} onChange={e => { setHeaderCookie(e.target.value); invalidatePrecheck(); }} placeholder={tr("cookieHint")} /></label>
                  <label className="field">Authorization<input type="password" autoComplete="off" value={headerAuthorization} onChange={e => { setHeaderAuthorization(e.target.value); invalidatePrecheck(); }} placeholder={tr("authHint")} /></label>
                </div>

                <div className="composerAdvSection"><span>{tr("advGroup.verifySchedule")}</span></div>
                <label className="field">{tr("checksum")}<input value={checksum} autoCapitalize="none" spellCheck={false}
                  onChange={e => setChecksum(e.target.value.trim())} placeholder={tr("checksumHint")} /></label>
                <label className="field">{tr("startTime")}<input type="datetime-local" value={schedule} onChange={e => setSchedule(e.target.value)} /></label>
                <small className="composerAdvHint">{tr("startTimeHint")}</small>
              </fieldset>
            </div>
          )}
        </div>

        {!taskDir && !useGlobalDirectory && batchUsesDomainFolders && <small className="mutedSmall">{tr("useDomainFolder")}</small>}
        {!taskDir && domainDirectory && domainDefaults?.directory_authorized === false && <small className="badText">{tr("reauthorizeFolder")}</small>}
        {domainAction && <small className="mutedSmall">{tr("templateAction", { action: tr(`completion.${domainAction.value}`) })}</small>}
        {!allBt && schedule && <small className="mutedSmall" role="status">{tr("scheduledAt", { time: schedule.replace("T", " ") })}</small>}

        {precheck && <section className="precheckBox" aria-label={tr("precheckResult")}>
          <div className="between precheckHead">
            <strong className="precheckName">{precheck.file_name || tr("unknownFile")}</strong>
            <small className="precheckSizeBadge num">{precheck.file_size ? bytes(precheck.file_size) : tr("unknownSize")}</small>
          </div>
          <div className="precheckMetaRow">
            <small className="precheckMetaChip">
              {precheck.accepts_ranges ? tr("rangeSupport", { count: precheck.suggested_connections || 8 }) : tr("singleConnection")}
            </small>
            {precheck.available_disk_bytes > 0 && (
              <small className="precheckMetaChip num">{tr("available", { size: bytes(precheck.available_disk_bytes) })}</small>
            )}
          </div>
          {diskShortage && <small className="badText precheckAlertLine">{tr("diskHint")}</small>}
          {precheckConflicts && <ComposerConflicts conflicts={precheckConflicts} fromPrecheck busy={busy} locate={onLocateTask} />}
          {precheck.warnings?.map((w, i) => <small key={i} className="warnText precheckWarnLine">{w}</small>)}
        </section>}
        {!precheckConflicts && !!conflicts?.length && <section className="precheckBox precheckConflictOnly" aria-label={tr("localDuplicate")}>
          <ComposerConflicts conflicts={conflicts} fromPrecheck={false} busy={busy} locate={onLocateTask} />
        </section>}
        {showMedia && !media.view && <div className="between"><small>
          {provider === "X / Twitter" && mode === "auto" ? `${tr("fxembed")} · ` : ""}
          {qualityLimit() ? tr("qualityPreference", { height: qualityLimit() }) : tr("bestQuality")}</small>
          <button className="textBtn" disabled={busy} onClick={() => void work(() => chooseMedia())}>{tr("mediaOptions")}</button></div>}
        {media.view && <div ref={mediaRef}><MediaPicker media={media.view} picks={media.picks} choose={media.setPicks}
          ids={media.episodes} select={media.setEpisodes} busy={busy}
          isX={provider === "X / Twitter"} resume={resumeAfterLogin.current} authorize={() => void work(confirmAccess)}
          preview={id => void work(() => chooseMedia(id))} /></div>}
        {isDrive && (
          <div className="field composerPasscodeField">
            <div className="composerPasscodeHead">
              <label htmlFor="composer-passcode-input">{tr("passcode")}</label>
              {Boolean(autoDetectedCode && code.trim() === autoDetectedCode) && (
                <span className="composerAutoBadge" role="status">
                  <KeyRound size={12} aria-hidden="true" />
                  {tr("passcodeDetected")}
                </span>
              )}
            </div>
            <input
              id="composer-passcode-input"
              value={code}
              onChange={e => handleCodeChange(e.target.value)}
              placeholder={tr("passcodeHint")}
            />
          </div>
        )}
        {allBt && btControls}
      </div>
      {isDrive && <button className="textBtn" disabled={busy || !urls.length} onClick={() => void work(openSourcePage)}>{tr("chooseFromShare")}</button>}
      {showMedia && !telegram && provider !== "X / Twitter" && (error || media.view?.access && !media.view.formats.length) &&
        <button className="textBtn" disabled={busy} onClick={() => void work(openSourcePage)}>{tr("chooseFromSource")}</button>}
    </>}
    {error && <p ref={errorRef} role="alert" className="error">{error instanceof ComposerError ? error.localized(tr) : error}</p>}
    {!sel && canViewReturned && <button type="button" className="textBtn" disabled={busy}
      onClick={() => void work(() => inspectDrive(urls[0], "quark", true))}>{tr("viewPartialQuark")}</button>}
    {!sel && telegramFlow && <TelegramBatch key={urls.join("\n")} urls={urls} busy={busy} work={work} options={options}
      added={added} resumeMessage={input.telegramResume && text === input.text ? input.text : undefined} />}
  </Sheet>;
}
