import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import {
  AlertCircle,
  AlertTriangle,
  Bookmark,
  Check,
  ChevronDown,
  Download,
  ExternalLink,
  FileText,
  Folder,
  FolderOpen,
  Globe2,
  Info,
  Link2,
  Search,
  ShieldCheck,
  Terminal,
  Trash2,
  Video,
  X,
  Zap,
} from "lucide-react";
import { open as pickPath } from "@tauri-apps/plugin-dialog";
import { api } from "../../api";
import { collectionFormatSelector, formatTrackDescription, selectInitialVideoFormat, selectOriginalFileFormat } from "../../media-format-selection";
import {
  isBilibiliMediaPage, isDouyinMediaPage, isKuaishouMediaPage, isTikTokMediaPage, isWeiboPublicMediaPage, isWeiboVideoPage, isXiaohongshuMediaPage, isXiguaMediaPage, sameOriginHeaders, xiaohongshuMediaReferer,
  telegramMessageLink, telegramScopeUrl,
} from "../../media-page-url";
import { telegramInput } from "../../telegram-downloads";
import {
  fxFiles, fxGroups, isXShortLink, isXSpacePage, normalizeXPostUrl, usesXAttachmentPicker,
  X_SYNDICATION_EXTRACTOR, xPostId, xSyndicationVideoUrl, type FxSelection,
} from "../../fxembed";
import { FxMediaPicker } from "./FxMediaPicker";
import { t, useLocale } from "../../i18n";
import type {
  AppSettings,
  BtFileEntry,
  BtTorrentInspectResult,
  CollisionPolicy,
  CompletionAction,
  DownloadPreset,
  DownloadTask,
  DuplicateCheckResult,
  FilenameCleanupRule,
  MediaPlatform,
  MediaProbeResult,
  NewTaskRequest,
  PlatformCompatibility,
  PrecheckResult,
  TaskStatus,
  TaskTemplateTestResult,
  ToolStatus,
  UrlHistoryEntry,
} from "../../types";
import {
  mediaPlatformDisplayName,
  supportLevelColor,
  supportLevelLabel,
} from "../../types";
import {
  applyFilenameCleanup,
  extractFileNameFromUrl,
  formatBytes,
  getDuplicateTypeLabel,
  getStatusText,
  isDownloadableUrlForDialog,
  parseMultilineUrls,
  safeDisplayName,
} from "../../formatters";
import { completionActionKind } from "../../types";
import { TASK_PRIORITY_PRESETS } from "../../priority";
import { CompletionActionEditor } from "../CompletionActionEditor";
import { EpisodePicker } from "../EpisodePicker";
import { PrecheckPanel } from "../PrecheckPanel";
import { Select } from "../Select";
import { Modal, ConfirmDialog } from "../common/Modal";
import { Field } from "../common/FormComponents";
import { MediaToolsCard } from "../settings/MediaSettingsGroup";
import { createSelectedTasks } from "./create-selected-tasks";
import { useShareFiles } from "./useShareFiles";
import { GalleryPicker } from "./GalleryPicker";
import { TelegramPicker } from "./TelegramPicker";
import { useTelegramSelection } from "./useTelegramSelection";
import { useTelegramWebCapture } from "./useTelegramWebCapture";
import {
  getOrCreateDeviceId,
  inspectPikPakShare,
  isPikPakShareUrl,
  isPikPakDirectLink,
  parsePikPakShareUrl,
  resolvePikPakDirectUrl,
} from "../../services/pikpak";

import { PikPakPicker } from "./PikPakPicker";
import {
  inspectQuarkShare,
  isQuarkUrl,
  parseQuarkUrl,
  resolveQuarkFile,
} from "../../services/quark";
import { QuarkPicker } from "./QuarkPicker";
import {
  inspectBaiduShare,
  isBaiduUrl,
  parseBaiduUrl,
  resolveBaiduFile,
} from "../../services/baidupan";
import { BaiduPanPicker } from "./BaiduPanPicker";
import { LanzouPicker } from "./LanzouPicker";
import { Pan123Picker } from "./Pan123Picker";
import { baiduEnterpriseSharePage, isLanzouUrl, isPan123Url, officialCloudSharePage, pan123SharePassword } from "../../services/share-url";
import { extractPassCodeFromText } from "../../services/share-passcode";
import {
  extractDownloadLinksFromMixedText,
  hasMixedTextNoise,
  parseCurlCommand,
} from "../../services/curl-parser";

export function NewTaskDialog({
  settings,
  allTasks,
  onClose,
  onCreated,
  defaultUrl,
  defaultTorrent,
  onLocateTask,
  notify,
}: {
  settings: AppSettings;
  allTasks?: DownloadTask[];
  onClose: () => void;
  onCreated: (tasks: DownloadTask | DownloadTask[]) => void;
  defaultUrl?: string;
  defaultTorrent?: { name: string; base64: string } | null;
  onLocateTask?: (taskId: string) => void;
  notify?: (text: string, kind?: "ok" | "error") => void;
}) {
  useLocale();
  const initialCurl = useMemo(
    () => (!defaultTorrent && defaultUrl ? parseCurlCommand(defaultUrl) : null),
    // eslint-disable-next-line react-hooks/exhaustive-deps
    []
  );
  const [torrentData, setTorrentData] = useState<{ name: string; base64: string } | null>(
    defaultTorrent ?? null
  );
  const [urls, setUrls] = useState(
    defaultTorrent ? defaultTorrent.name : initialCurl ? initialCurl.url : defaultUrl || ""
  );
  const [destination, setDestination] = useState(settings.download_dir);
  const [fileName, setFileName] = useState(() => {
    if (defaultTorrent) {
      return defaultTorrent.name.replace(/\.torrent$/i, "");
    }
    if (initialCurl) {
      return extractFileNameFromUrl(initialCurl.url);
    }
    if (defaultUrl) {
      const initLines = defaultUrl
        .split(/\r?\n/)
        .map((l) => l.trim())
        .filter(Boolean);
      if (initLines.length === 1) {
        return extractFileNameFromUrl(initLines[0]);
      }
    }
    return "";
  });
  const [advanced, setAdvanced] = useState(false);
  const [busy, setBusy] = useState(false);
  const submitLockRef = useRef(false);
  const prevDefaultUrlRef = useRef(defaultUrl || "");
  useEffect(() => {
    const incoming = (defaultUrl || "").trim();
    if (!incoming || incoming === prevDefaultUrlRef.current || defaultTorrent) return;
    prevDefaultUrlRef.current = incoming;
    const parsedCurl = parseCurlCommand(incoming);
    setUrls(parsedCurl ? parsedCurl.url : incoming);
  }, [defaultUrl, defaultTorrent]);
  const [error, setError] = useState<string>();
  const [btStartPaused, setBtStartPaused] = useState(false);
  const [btStreaming, setBtStreaming] = useState(false);
  const [btInspectResult, setBtInspectResult] = useState<BtTorrentInspectResult | null>(null);
  const [btInspecting, setBtInspecting] = useState(false);
  const [selectedBtFileIndices, setSelectedBtFileIndices] = useState<Set<number>>(new Set());
  const [btInspectOpen, setBtInspectOpen] = useState(false);
  const [duplicateRemovalIds, setDuplicateRemovalIds] = useState<string[] | null>(null);
  const [diskConfirm, setDiskConfirm] = useState<{ override?: string } | null>(null);
  const [schedule, setSchedule] = useState("");
  const [policy, setPolicy] = useState<CollisionPolicy>(
    settings.default_collision_policy
  );
  const [priority, setPriority] = useState(0);
  const [completionAction, setCompletionAction] = useState<CompletionAction>(
    settings.default_completion_action
  );
  const [referer, setReferer] = useState(initialCurl?.referer ?? "");
  const [cookie, setCookie] = useState(initialCurl?.cookie ?? "");
  const [authorization, setAuthorization] = useState(initialCurl?.authorization ?? "");
  const [userAgent, setUserAgent] = useState(initialCurl?.userAgent ?? "");
  const [extraHeaders, setExtraHeaders] = useState<Record<string, string>>(
    initialCurl?.extraHeaders ?? {}
  );
  const [curlHeaderCount, setCurlHeaderCount] = useState(initialCurl?.headerCount ?? 0);
  const [checksum, setChecksum] = useState("");
  const [limit, setLimit] = useState(0);
  const [connections, setConnections] = useState(
    settings.connections_per_download
  );
  const [media, setMedia] = useState<MediaProbeResult>();
  const [fxSelection, setFxSelection] = useState<FxSelection>({});
  const activeProbe = useRef<symbol | undefined>(undefined);
  const [format, setFormat] = useState("");
  const [mediaSelectionNotice, setMediaSelectionNotice] = useState<string>();
  const [subtitleLangs, setSubtitleLangs] = useState<string[]>([]);
  const [selectedImageIds, setSelectedImageIds] = useState<Set<string>>(new Set());
  const [selectedEpisodeIndices, setSelectedEpisodeIndices] = useState<Set<number>>(new Set());
  const [collectionQualityPreference, setCollectionQualityPreference] = useState<string>("best");
  const [toolStatus, setToolStatus] = useState<ToolStatus>();
  const [precheck, setPrecheck] = useState<PrecheckResult>();
  const [precheckLoading, setPrecheckLoading] = useState(false);
  const [precheckError, setPrecheckError] = useState<string>();
  const [ignoreUrlConflict, setIgnoreUrlConflict] = useState(false);
  const [duplicateResult, setDuplicateResult] = useState<DuplicateCheckResult>();
  const [presets, setPresets] = useState<DownloadPreset[]>([]);
  const [selectedPresetId, setSelectedPresetId] = useState<string>("");
  const [templateMatch, setTemplateMatch] = useState<TaskTemplateTestResult>();
  const [detectedPlatform, setDetectedPlatform] = useState<MediaPlatform | null>(null);
  const [platformCompat, setPlatformCompat] = useState<PlatformCompatibility | null>(null);
  const [normalizedUrlPreview, setNormalizedUrlPreview] = useState<string | null>(null);

  const fileNameInputRef = useRef<HTMLInputElement>(null);
  const userEditedFileName = useRef(false);
  const telegramNameKey = useRef("");
  const userEditedConnections = useRef(false);
  const userEditedDestination = useRef(false);
  const precheckSeqRef = useRef(0);

  useEffect(() => {
    let unlisten: (() => void) | undefined;
    let active = true;
    const report = (err: unknown) => { if (active) setError(String(err)); };
    void api.toolStatus().then(status => { if (active) setToolStatus(status); }).catch(report);
    void api.subscribeMediaTools(setToolStatus).then((value) => {
      if (active) unlisten = value;
      else value?.();
    }).catch(report);
    return () => { active = false; unlisten?.(); };
  }, []);

  useEffect(() => {
    void api
      .presetList()
      .then((list) => setPresets(list ?? []))
      .catch(() => setPresets([]));
  }, []);

  const [urlHistory, setUrlHistory] = useState<UrlHistoryEntry[]>([]);
  const [historyOpen, setHistoryOpen] = useState(false);
  const [historyActiveIdx, setHistoryActiveIdx] = useState(-1);
  const historyBlurTimerRef = useRef<number | null>(null);
  const reloadHistory = () => {
    void api
      .urlHistoryList()
      .then(setUrlHistory)
      .catch(() => setUrlHistory([]));
  };
  useEffect(() => {
    reloadHistory();
  }, []);

  const [cleanupRules, setCleanupRules] = useState<FilenameCleanupRule[]>([]);
  useEffect(() => {
    void api
      .filenameCleanupRuleList()
      .then(setCleanupRules)
      .catch(() => setCleanupRules([]));
  }, []);

  useEffect(() => {
    if (!fileName || cleanupRules.length === 0 || userEditedFileName.current) {
      return;
    }
    const cleaned = applyFilenameCleanup(fileName, cleanupRules);
    if (cleaned !== fileName) {
      setFileName(cleaned);
    }
  }, [fileName, cleanupRules]);

  const {
    lines,
    skippedCount,
    duplicateCount,
    sequenceExpanded,
    sequenceError,
  } = useMemo(() => parseMultilineUrls(urls), [urls]);

  const singleUrl = lines.length === 1 ? lines[0].trim() : "";
  const enterpriseBaiduPage = baiduEnterpriseSharePage(singleUrl);
  const telegram = useMemo(() => telegramInput(lines), [lines]);
  const telegramAuthorizedUrl = telegram?.kind === "authorized" ? telegram.url : undefined;
  const telegramSelection = useTelegramSelection();
  const telegramWeb = useTelegramWebCapture();
  const telegramCapture = telegramWeb.capture;
  const telegramFiles = telegramSelection.files.filter(file => telegramSelection.selected.has(file.key));
  const telegramButton = telegramCapture?.phase === "ready" ? "保存到猫步"
    : telegramCapture ? "等待 Telegram 下载"
    : telegramAuthorizedUrl ? "在 Telegram 授权下载"
    : telegramSelection.files.length ? "下载所选附件"
    : telegram?.kind === "history" && !telegramSelection.history ? "查询消息"
    : telegram?.kind === "history" ? "解析所选消息"
    : "解析 Telegram 消息";
  const sourceRef = useRef(singleUrl);
  sourceRef.current = singleUrl;
  const postId = xPostId(singleUrl, normalizedUrlPreview);
  const isFx = media?.extractor === "FxEmbed";
  const isXOfficial = media?.extractor === X_SYNDICATION_EXTRACTOR;
  const isPublicX = isFx || isXOfficial;
  const selectedFormat = media?.formats.find((item) => item.id === format);
  const nativeMediaUrl = isXOfficial ? xSyndicationVideoUrl(selectedFormat)
    : selectedFormat && !selectedFormat.requires_ffmpeg
      && ["Douyin", "DouyinLive", "TikTokPublic", "KuaishouPublic", "Xiaohongshu", "XiguaPublic", "WeiboPublic", "TelegramPublic"].includes(media?.extractor || "")
      ? selectedFormat.url || undefined : undefined;
  const fxMedia = useMemo(() => fxGroups(media), [media]);
  const groupedX = fxMedia.length > 0;
  const selectedFx = fxFiles(fxMedia, fxSelection, fileName || media?.title || "");
  const precheckUrl = enterpriseBaiduPage || telegram ? "" : groupedX
    ? (selectedFx.length === 1 ? selectedFx[0].url : "")
    : (postId || isXShortLink(singleUrl)) && !media ? "" : lines[0];
  const isLocalTorrent = !!singleUrl && !/^https?:/i.test(singleUrl) && /\.torrent$/i.test(singleUrl);
  const torrentSource = isLocalTorrent || /^magnet:/i.test(singleUrl) ? singleUrl : "";
  const torrentDataBase64 = torrentData?.name === torrentSource ? torrentData.base64 : undefined;
  const torrentRevision = useRef(0);
  const notifyError = (message: string) => notify?.(message, "error");
  const latestNotify = useRef(notifyError);
  latestNotify.current = notifyError;

  const inspectTorrentContent = useCallback(async () => {
    if (!torrentSource) return;
    const request = ++torrentRevision.current;
    setBtInspecting(true);
    try {
      const result = await api.inspectTorrent({
        source: torrentSource,
        torrentPath: isLocalTorrent && !torrentDataBase64 ? torrentSource : undefined,
        torrentBase64: torrentDataBase64,
      });
      if (request !== torrentRevision.current) return;
      setBtInspectResult(result);
      setSelectedBtFileIndices(new Set(result.files.map((file) => file.index)));
      setBtInspectOpen(true);
      if (result.name && !userEditedFileName.current) setFileName(result.name);
    } catch (cause) {
      if (request === torrentRevision.current) latestNotify.current(String(cause));
    } finally {
      if (request === torrentRevision.current) setBtInspecting(false);
    }
  }, [torrentSource, isLocalTorrent, torrentDataBase64]);

  useEffect(() => {
    setBtInspectResult(null);
    setBtInspectOpen(false);
    setBtInspecting(false);
    setSelectedBtFileIndices(new Set());
    if (isLocalTorrent) void inspectTorrentContent();
    return () => { ++torrentRevision.current; };
  }, [inspectTorrentContent, isLocalTorrent]);

  const applyShareDefaults = (title: string, connectionsForShare: number, hasFiles: boolean) => {
    if (!hasFiles) return;
    if (title && !userEditedFileName.current) setFileName(title);
    if (!userEditedConnections.current) {
      setConnections(current => Math.max(current, connectionsForShare));
    }
  };
  const detectedPassCode = useMemo(
    () => extractPassCodeFromText(urls, singleUrl),
    [urls, singleUrl]
  );
  const pikpak = useShareFiles(
    isPikPakShareUrl(singleUrl) ? singleUrl : "", inspectPikPakShare,
    share => share.passCodeRequired ? [] : share.files.filter(file => file.kind === "drive#file").map(file => file.id),
    (share, hasFiles) => applyShareDefaults(share.title, 16, hasFiles), notifyError,
    detectedPassCode ?? parsePikPakShareUrl(urls)?.passCode
  );
  const quark = useShareFiles(
    isQuarkUrl(singleUrl) ? singleUrl : "", inspectQuarkShare,
    share => share.pass_code_required ? [] : share.files.filter(file => file.kind === "drive#file").map(file => file.id),
    (share, hasFiles) => applyShareDefaults(share.title, 16, hasFiles), notifyError,
    detectedPassCode ?? parseQuarkUrl(urls)?.passCode
  );
  const [quarkSaveSelection, setQuarkSaveSelection] = useState<Set<string>>();
  const allowQuarkSave = quark.open && quarkSaveSelection === quark.selectedIds;
  const baidu = useShareFiles(
    isBaiduUrl(singleUrl) ? singleUrl : "", inspectBaiduShare,
    share => share.pass_code_required ? [] : share.files.filter(file => file.kind === "drive#file").map(file => file.id),
    (share, hasFiles) => applyShareDefaults(share.title, 16, hasFiles), notifyError,
    detectedPassCode ?? parseBaiduUrl(urls)?.passCode
  );
  const lanzou = useShareFiles(
    isLanzouUrl(singleUrl) ? singleUrl : "",
    (url, pass_code) => api.lanzouInspectShare({ url, pass_code }),
    share => share.files.map(file => file.id),
    (share, hasFiles) => applyShareDefaults(share.title, 32, hasFiles), notifyError,
    detectedPassCode
  );
  const pan123 = useShareFiles(
    isPan123Url(singleUrl) ? singleUrl : "",
    (url, pass_code) => api.pan123InspectShare({ url, pass_code }),
    share => share.files.filter(file => file.kind !== "folder").map(file => String(file.id)),
    (share, hasFiles) => applyShareDefaults(share.title, 32, hasFiles), notifyError,
    detectedPassCode ?? pan123SharePassword(singleUrl)
  );

  const mixedTextLinks = useMemo(() => {
    if (telegramCapture || torrentData) return [];
    const extracted = extractDownloadLinksFromMixedText(urls);
    return hasMixedTextNoise(urls, extracted) ? extracted : [];
  }, [urls, telegramCapture, torrentData]);

  const buildCustomHeaders = useCallback((): Record<string, string> => {
    const result: Record<string, string> = {};
    for (const [key, value] of Object.entries(extraHeaders)) {
      const trimmedKey = key.trim();
      const trimmedVal = value.trim();
      if (trimmedKey && trimmedVal) {
        result[trimmedKey] = trimmedVal;
      }
    }
    if (referer.trim()) result.Referer = referer.trim();
    if (cookie.trim()) result.Cookie = cookie.trim();
    if (authorization.trim()) result.Authorization = authorization.trim();
    if (userAgent.trim()) result["User-Agent"] = userAgent.trim();
    return result;
  }, [extraHeaders, referer, cookie, authorization, userAgent]);

  const updateSource = (value: string) => {
    if (telegramCapture) return;
    if (activeProbe.current) {
      activeProbe.current = undefined;
      setBusy(false);
    }
    const parsedCurl = parseCurlCommand(value);
    const nextValue = parsedCurl ? parsedCurl.url : value;
    setUrls(nextValue);
    if (parsedCurl) {
      setReferer(parsedCurl.referer ?? "");
      setCookie(parsedCurl.cookie ?? "");
      setAuthorization(parsedCurl.authorization ?? "");
      setUserAgent(parsedCurl.userAgent ?? "");
      setExtraHeaders(parsedCurl.extraHeaders);
      setCurlHeaderCount(parsedCurl.headerCount);
    } else if (!value.trim()) {
      setExtraHeaders({});
      setCurlHeaderCount(0);
    }
    setMedia(undefined);
    setNormalizedUrlPreview(null);
    setError(undefined);
    setDiskConfirm(null);
    setSelectedImageIds(new Set());
    telegramSelection.reset();
    telegramNameKey.current = "";
    userEditedFileName.current = false;
    setTorrentData(current => current?.name === nextValue.trim() ? current : null);
    const parsed = parseMultilineUrls(nextValue);
    setFileName(parsed.lines.length === 1 && !telegramInput(parsed.lines) ? extractFileNameFromUrl(parsed.lines[0]) : "");
  };

  useEffect(() => {
    const firstUrl = telegram ? undefined : lines[0];
    if (!firstUrl || userEditedDestination.current) return;
    let active = true;
    void api
      .categoryRuleApply(firstUrl, fileName || "", precheck?.content_type)
      .then((matched) => {
        if (
          active &&
          matched &&
          matched.trim() &&
          !userEditedDestination.current
        ) {
          setDestination(matched);
        }
      }).catch(error => { if (active) notify?.(String(error), "error"); });
    return () => {
      active = false;
    };
  }, [lines, telegram, fileName, precheck?.content_type]);

  useEffect(() => {
    const firstUrl = telegram ? undefined : lines[0];
    if (
      !firstUrl ||
      lines.length !== 1 ||
      !isDownloadableUrlForDialog(firstUrl)
    ) {
      setTemplateMatch(undefined);
      return;
    }
    let cancelled = false;
    const timer = setTimeout(async () => {
      try {
        const result = await api.taskTemplateTest(firstUrl);
        if (!cancelled) setTemplateMatch(result);
      } catch {
        if (!cancelled) setTemplateMatch(undefined);
      }
    }, 300);
    return () => {
      cancelled = true;
      clearTimeout(timer);
    };
  }, [lines, telegram]);

  useEffect(() => {
    if (telegram) {
      setDetectedPlatform("telegram");
      return;
    }
    const firstUrl = lines[0];
    if (
      !firstUrl ||
      lines.length !== 1 ||
      !isDownloadableUrlForDialog(firstUrl)
    ) {
      setDetectedPlatform(null);
      return;
    }
    let cancelled = false;
    const timer = setTimeout(async () => {
      try {
        const platform = await api.mediaDetectPlatform(firstUrl);
        if (!cancelled) setDetectedPlatform(platform);
      } catch {
        if (!cancelled) setDetectedPlatform(null);
      }
    }, 300);
    return () => {
      cancelled = true;
      clearTimeout(timer);
    };
  }, [lines, telegram]);

  useEffect(() => {
    if (!detectedPlatform || detectedPlatform === "unknown") {
      setPlatformCompat(null);
      return;
    }
    let cancelled = false;
    void (async () => {
      try {
        const compat = await api.platformCompatibilityGet(detectedPlatform);
        if (!cancelled) setPlatformCompat(compat);
      } catch {
        if (!cancelled) setPlatformCompat(null);
      }
    })();
    return () => {
      cancelled = true;
    };
  }, [detectedPlatform]);

  useEffect(() => {
    if (telegram) {
      setNormalizedUrlPreview(null);
      return;
    }
    const trimmed = urls.trim();
    if (!trimmed) {
      setNormalizedUrlPreview(null);
      return;
    }
    let cancelled = false;
    const timer = setTimeout(async () => {
      try {
        const normalized = await api.mediaNormalizeUrl(trimmed);
        if (cancelled) return;
        setNormalizedUrlPreview(normalized);
      } catch {
        if (!cancelled) setNormalizedUrlPreview(null);
      }
    }, 400);
    return () => {
      cancelled = true;
      clearTimeout(timer);
    };
  }, [urls, lines, telegram]);

  const requestedFilename = groupedX ? selectedFx[0]?.file_name : (media || userEditedFileName.current) && fileName ? fileName : undefined;
  useEffect(() => {
    if (userEditedFileName.current || media?.extractor !== "DouyinLive" || !media.is_live || !format) return;
    const flv = /^live-flv(?:-|$)/.test(format), hls = /^live-hls(?:-|$)/.test(format);
    if (!flv && !hls) return;
    const extension = (toolStatus?.ffmpeg_available ?? media.ffmpeg_available) ? "mp4" : flv ? "flv" : "ts";
    setFileName(name => `${(name || safeDisplayName(media.title)).replace(/\.(mp4|flv|ts)$/i, "")}.${extension}`);
  }, [format, media, toolStatus?.ffmpeg_available]);
  useEffect(() => {
    const firstUrl = precheckUrl;
    ++precheckSeqRef.current;
    setPrecheck(undefined);
    setDuplicateResult(undefined);
    setIgnoreUrlConflict(false);
    if (
      !firstUrl ||
      lines.length !== 1 ||
      !isDownloadableUrlForDialog(firstUrl)
    ) {
      setPrecheck(undefined);
      setPrecheckError(undefined);
      setPrecheckLoading(false);
      setDuplicateResult(undefined);
      return;
    }
    let cancelled = false;
    const timer = setTimeout(async () => {
      if (cancelled) return;
      const seq = ++precheckSeqRef.current;
      setPrecheckLoading(true);
      setPrecheckError(undefined);
      setDuplicateResult(undefined);

      const reqHeaders: Record<string, string> =
        !isPublicX && !telegram ? buildCustomHeaders() : {};

      try {
        const result = await api.precheck({
          url: firstUrl,
          target_directory: destination || undefined,
          suggested_filename: requestedFilename,
          headers:
            Object.keys(reqHeaders).length > 0 ? reqHeaders : undefined,
        }, false);
        if (cancelled || seq !== precheckSeqRef.current) return;
        setPrecheck(result);
        if (!userEditedConnections.current && result.suggested_connections) {
          setConnections(result.suggested_connections);
        }
        const finalFileName =
          result.file_name && cleanupRules.length > 0
            ? applyFilenameCleanup(result.file_name, cleanupRules)
            : result.file_name;
        const effectiveFileName = groupedX ? requestedFilename : userEditedFileName.current
          ? fileName
          : finalFileName || fileName;
        if (!groupedX && !userEditedFileName.current && finalFileName) {
          setFileName(finalFileName);
        }
        try {
          const sep =
            destination.endsWith("/") || destination.endsWith("\\") ? "" : "/";
          const targetPath = effectiveFileName
            ? `${destination}${sep}${effectiveFileName}`
            : destination;
          const dup = await api.duplicateCheck(firstUrl, targetPath, {
            fileSize: result.file_size,
          });
          if (!cancelled && seq === precheckSeqRef.current)
            setDuplicateResult(dup);
        } catch {
          if (!cancelled && seq === precheckSeqRef.current)
            setDuplicateResult(undefined);
        }
      } catch (err) {
        if (cancelled || seq !== precheckSeqRef.current) return;
        setPrecheckError(String(err));
      } finally {
        if (!cancelled && seq === precheckSeqRef.current)
          setPrecheckLoading(false);
      }
    }, 400);
    return () => {
      cancelled = true;
      clearTimeout(timer);
    };
  }, [urls, destination, buildCustomHeaders, requestedFilename, precheckUrl, groupedX, isPublicX, telegram]);

  const runPrecheckNow = useCallback(() => {
    const firstUrl = precheckUrl;
    if (
      !firstUrl ||
      lines.length !== 1 ||
      !isDownloadableUrlForDialog(firstUrl)
    )
      return;
    const seq = ++precheckSeqRef.current;
    setPrecheckLoading(true);
    setPrecheckError(undefined);

    const reqHeaders: Record<string, string> =
      !isPublicX && !telegram ? buildCustomHeaders() : {};

    void (async () => {
      try {
        const result = await api.precheck({
          url: firstUrl,
          target_directory: destination || undefined,
          suggested_filename: requestedFilename,
          headers:
            Object.keys(reqHeaders).length > 0 ? reqHeaders : undefined,
        }, false);
        if (seq !== precheckSeqRef.current) return;
        setPrecheck(result);
        if (!userEditedConnections.current && result.suggested_connections) {
          setConnections(result.suggested_connections);
        }
        const finalFileName =
          result.file_name && cleanupRules.length > 0
            ? applyFilenameCleanup(result.file_name, cleanupRules)
            : result.file_name;
        const effectiveFileName = groupedX ? requestedFilename : userEditedFileName.current
          ? fileName
          : finalFileName || fileName;
        if (!groupedX && !userEditedFileName.current && finalFileName) {
          setFileName(finalFileName);
        }
        try {
          const sep =
            destination.endsWith("/") || destination.endsWith("\\") ? "" : "/";
          const targetPath = effectiveFileName
            ? `${destination}${sep}${effectiveFileName}`
            : destination;
          const dup = await api.duplicateCheck(firstUrl, targetPath, {
            fileSize: result.file_size,
          });
          if (seq === precheckSeqRef.current) setDuplicateResult(dup);
        } catch {
          if (seq === precheckSeqRef.current) setDuplicateResult(undefined);
        }
      } catch (err) {
        if (seq !== precheckSeqRef.current) return;
        setPrecheckError(String(err));
      } finally {
        if (seq === precheckSeqRef.current) setPrecheckLoading(false);
      }
    })();
  }, [lines, destination, buildCustomHeaders, fileName, cleanupRules, requestedFilename, precheckUrl, groupedX, isPublicX, telegram]);

  const suffixedFileName = (name: string): string => {
    if (!name) return `download-${Date.now()}.bin`;
    const dotIndex = name.lastIndexOf(".");
    if (dotIndex <= 0) return `${name}-${Date.now()}`;
    return `${name.slice(0, dotIndex)}-${Date.now()}${name.slice(dotIndex)}`;
  };

  const activeConflicts = useMemo(() => {
    if (!precheck?.conflicts?.length) return [];
    const sep =
      destination.endsWith("/") || destination.endsWith("\\") ? "" : "/";
    const currentTargetPath =
      destination && fileName
        ? `${destination}${sep}${fileName}`.toLowerCase()
        : "";

    return precheck.conflicts.filter((conflict) => {
      if (
        ignoreUrlConflict &&
        (conflict.conflict_type === "duplicate-url" ||
          conflict.conflict_type === "duplicate-final-url")
      ) {
        return false;
      }
      if (conflict.conflict_type === "duplicate-target-path") {
        if (!currentTargetPath || !allTasks?.length) return true;
        return allTasks.some((t) => {
          if (t.status === "cancelled") return false;
          const tPath = `${t.destination}${
            t.destination.endsWith("/") || t.destination.endsWith("\\")
              ? ""
              : "/"
          }${t.file_name}`.toLowerCase();
          return tPath === currentTargetPath;
        });
      }
      return true;
    });
  }, [precheck?.conflicts, ignoreUrlConflict, destination, fileName, allTasks]);

  const isPikPak = isPikPakShareUrl(lines.length === 1 ? lines[0].trim() : "");
  const isPikPakDirect = isPikPakDirectLink(lines.length === 1 ? lines[0].trim() : "");
  const isPikPakActive = Boolean(isPikPak && pikpak.info && pikpak.selectedIds.size > 0);
  const isPikPakWithoutSelection = Boolean(isPikPak && (!pikpak.info || !pikpak.selectedIds.size));

  const isQuark = isQuarkUrl(lines.length === 1 ? lines[0].trim() : "");
  const isQuarkActive = Boolean(isQuark && quark.info && quark.selectedIds.size > 0);
  const isQuarkWithoutSelection = Boolean(isQuark && (!quark.info || !quark.selectedIds.size));

  const isBaidu = isBaiduUrl(lines.length === 1 ? lines[0].trim() : "");
  const isBaiduActive = Boolean(isBaidu && baidu.info && baidu.selectedIds.size > 0);
  const isBaiduWithoutSelection = Boolean(isBaidu && (!baidu.info || !baidu.selectedIds.size));

  const isLanzou = isLanzouUrl(lines.length === 1 ? lines[0].trim() : "");
  const isLanzouActive = Boolean(isLanzou && lanzou.info && lanzou.selectedIds.size > 0);
  const isLanzouWithoutSelection = Boolean(isLanzou && (!lanzou.info || !lanzou.selectedIds.size));

  const isPan123 = isPan123Url(lines.length === 1 ? lines[0].trim() : "");
  const isPan123Active = Boolean(isPan123 && pan123.info && pan123.selectedIds.size > 0);
  const isPan123WithoutSelection = Boolean(isPan123 && (!pan123.info || !pan123.selectedIds.size));
  const cloudSharePage = lines.length === 1 && (isPikPak || isQuark || isBaidu || isLanzou || isPan123)
    ? officialCloudSharePage(lines[0]) : undefined;
  const cloudShareError = (isPikPak && pikpak.error) || (isQuark && quark.error) ||
    (isBaidu && baidu.error) || (isLanzou && lanzou.error) || (isPan123 && pan123.error);

  const missingSourceSelection = isPikPakWithoutSelection || isQuarkWithoutSelection ||
    isBaiduWithoutSelection || isLanzouWithoutSelection || isPan123WithoutSelection ||
    (!!btInspectResult?.files.length && !selectedBtFileIndices.size);
  const selectionPending = btInspecting || pikpak.loading || quark.loading || baidu.loading ||
    lanzou.loading || pan123.loading;
  const isAnyCloudActive = isPikPakActive || isQuarkActive || isBaiduActive || isLanzouActive || isPan123Active;

  const hasConflicts = !isAnyCloudActive && activeConflicts.length > 0;
  const hasDuplicates = !isAnyCloudActive && Boolean(duplicateResult?.matches?.length);
  const isGalleryWithoutSelection =
    (groupedX ? selectedFx.length === 0 : media?.media_type === "gallery" && selectedImageIds.size === 0) ||
    (media?.media_type === "collection" && selectedEpisodeIndices.size === 0);
  const showConflictOptions = hasConflicts && !hasDuplicates;

  const { queueDiskTotal, queueUnknownCount } = useMemo(() => {
    if (!allTasks?.length || !destination)
      return { queueDiskTotal: 0, queueUnknownCount: 0 };
    const getVolume = (p: string) => {
      const norm = p.replace(/\//g, "\\");
      const match = /^([a-zA-Z]:)/.exec(norm);
      return match ? match[1].toUpperCase() : "\\";
    };
    const targetVolume = getVolume(destination);
    let total = 0;
    let unknownCount = 0;
    const activeStatuses = new Set([
      "downloading",
      "queued",
      "scheduled",
      "verifying",
      "paused-by-low-disk",
      "waiting-network",
    ]);

    for (const task of allTasks) {
      if (!activeStatuses.has(task.status)) continue;
      if (getVolume(task.destination) !== targetVolume) continue;
      if (task.total_bytes > 0) {
        const remaining =
          task.total_bytes > task.downloaded_bytes
            ? task.total_bytes - task.downloaded_bytes
            : 0;
        const isMulti = task.connection_count > 1;
        total += isMulti
          ? remaining + task.total_bytes + 100 * 1024 * 1024
          : remaining + 50 * 1024 * 1024;
      } else {
        unknownCount++;
      }
    }
    return { queueDiskTotal: total, queueUnknownCount: unknownCount };
  }, [allTasks, destination]);

  const hhmmToNextDatetimeLocal = (hhmm: string): string => {
    const match = /^(\d{1,2}):(\d{2})$/.exec(hhmm.trim());
    if (!match) return "";
    const hour = Number(match[1]);
    const minute = Number(match[2]);
    if (hour > 23 || minute > 59) return "";
    const now = new Date();
    const target = new Date(
      now.getFullYear(),
      now.getMonth(),
      now.getDate(),
      hour,
      minute,
      0,
      0
    );
    if (target.getTime() <= now.getTime()) {
      target.setDate(target.getDate() + 1);
    }
    const pad = (n: number) => String(n).padStart(2, "0");
    return `${target.getFullYear()}-${pad(target.getMonth() + 1)}-${pad(
      target.getDate()
    )}T${pad(hour)}:${pad(minute)}`;
  };

  const applyPreset = (preset: DownloadPreset | undefined) => {
    if (!preset) {
      setSelectedPresetId("");
      return;
    }
    setSelectedPresetId(preset.id);
    setConnections(preset.connections);
    setLimit(preset.speed_limit ? Math.round(preset.speed_limit / 1024) : 0);
    setCompletionAction(preset.completion_action ?? "none");
    setSchedule(
      preset.scheduled_at ? hhmmToNextDatetimeLocal(preset.scheduled_at) : ""
    );
  };

  const probe = async () => {
    const ticket = Symbol();
    activeProbe.current = ticket;
    setBusy(true);
    setError(undefined);
    setFormat("");
    setMedia(undefined);
    setMediaSelectionNotice(undefined);
    try {
      const probeTarget = normalizeXPostUrl(lines[0], normalizedUrlPreview) ?? lines[0];
      const result = await api.probeMedia(probeTarget, {
        cookie: cookie || undefined,
        referer: referer || undefined,
        include_collection: true,
      });
      if (activeProbe.current !== ticket) return;
      if (result.drm)
        throw new Error("检测到 DRM 保护，猫步下载器不处理此内容");
      if (usesXAttachmentPicker(result)) {
        const groups = fxGroups(result);
        if (!groups.length) throw new Error("这条公开帖子没有可下载的图片或视频");
        setFxSelection(Object.fromEntries(groups.map(g => [g.index, g.formats[0].id])));
        if (!userEditedFileName.current) setFileName(safeDisplayName(result.title || `X_${postId || "帖子"}`));
        setSubtitleLangs([]);
        setMedia(result);
        return;
      }
      setMedia(result);
      const availableFfmpeg = result.ffmpeg_available;
      if (typeof availableFfmpeg === "boolean") {
        setToolStatus((status) => status ? { ...status, ffmpeg_available: availableFfmpeg } : status);
      }
      setSubtitleLangs([]);
      if (result.media_type === "gallery") {
        setFormat("");
        const imageItems = result.formats.filter((item) => item.image_url);
        setSelectedImageIds(new Set(imageItems.map((item) => item.id)));
        if (!userEditedFileName.current) setFileName(safeDisplayName(result.title));
      } else if (result.media_type === "collection") {
        setFormat("");
        const eps = result.episodes || [];
        const current = eps.find((episode) => episode.current);
        setSelectedEpisodeIndices(new Set(current ? [current.index] : eps.map((episode) => episode.index)));
        if (!userEditedFileName.current) setFileName(safeDisplayName(result.title));
      } else if (result.formats.some((format) => format.original_file)) {
        const selected = selectOriginalFileFormat(result);
        setFormat(selected.id);
        if (!userEditedFileName.current) setFileName(safeDisplayName(result.title));
      } else if (result.media_type === "audio") {
        const audioFormats = result.formats
          .filter((item) => item.has_audio && !item.audio_unknown && (!item.requires_ffmpeg || (result.ffmpeg_available ?? toolStatus?.ffmpeg_available ?? false)))
          .sort((a, b) => (b.file_size ?? 0) - (a.file_size ?? 0));
        const selected = audioFormats.find((item) => !item.has_video) ?? audioFormats[0];
        if (!selected) throw new Error(result.formats.some((item) => item.audio_unknown) ? "来源未确认音轨，可手动选择‘音轨未确认’原文件后下载" : "未找到已确认可下载的音轨，请检查媒体权限与组件状态");
        setFormat(selected?.id ?? "");
        if (!userEditedFileName.current) setFileName(`${safeDisplayName(result.title)}.${selected.extension || "m4a"}`);
      } else {
        const hasFfmpeg = result.ffmpeg_available ?? toolStatus?.ffmpeg_available ?? false;
        const verifiedOriginal = [X_SYNDICATION_EXTRACTOR, "TikTokPublic", "KuaishouPublic", "Xiaohongshu", "XiguaPublic", "WeiboPublic"].includes(result.extractor || "");
        const selection = selectInitialVideoFormat(result.formats, hasFfmpeg, verifiedOriginal);
        setFormat(selection.formatId);
        setMediaSelectionNotice(selection.notice);
        if (!userEditedFileName.current) setFileName(`${safeDisplayName(result.title)}.mp4`);
      }
    } catch (reason) {
      if (activeProbe.current !== ticket) return;
      const text = String(reason);
      if (text.includes("MEDIA_YT_DLP_MISSING"))
        await api.toolStatus().then(setToolStatus).catch(err => setError(String(err)));
      else setError(text);
    } finally {
      if (activeProbe.current === ticket) {
        activeProbe.current = undefined;
        setBusy(false);
      }
    }
  };

  async function openTelegram(url: string) {
    const message = telegramMessageLink(url);
    const target = message && message.kind !== "copy-message" ? message.url : telegramScopeUrl(url);
    if (!target) throw new Error("Telegram 原消息链接无效");
    await api.openExternalUrl(target).catch(() => {
      throw new Error("无法打开 Telegram 原消息，请检查系统默认浏览器");
    });
  }

  async function telegramWork(action: () => Promise<void>) {
    if (busy) return;
    setBusy(true);
    setError(undefined);
    try {
      await action();
    } catch (reason) {
      setError(String(reason).replace(/^Error: /, ""));
    } finally {
      setBusy(false);
    }
  }

  async function queueTelegramFiles() {
    if (!telegramFiles.length) throw new Error("请至少勾选一个附件");
    const single = telegramFiles.length === 1;
    const editedName = single && telegramNameKey.current === telegramFiles[0].key && !!fileName.trim();
    const results = await createSelectedTasks(telegramFiles, file => api.add({
      url: file.url,
      file_name: editedName ? fileName.trim() : file.filename,
      destination,
      headers: {},
      scheduled_at: schedule ? new Date(schedule).getTime() : undefined,
      priority,
      expected_checksum: single ? checksum || undefined : undefined,
      source: "telegram",
      per_task_speed_limit: limit * 1024,
      collision_policy: policy,
      completion_action: single ? completionAction : "none",
      connection_count: connections,
      user_edited_file_name: editedName,
    }));
    const created = results.flatMap(result => result.status === "fulfilled" ? [result.value] : []);
    const createdPosts = new Set(telegramFiles.filter((_, index) => results[index].status === "fulfilled").map(file => file.post));
    void Promise.allSettled([...createdPosts].map(url => api.urlHistoryAdd(url))).then(reloadHistory);
    const failed = results.find(result => result.status === "rejected");
    if (failed) {
      telegramSelection.markQueued(telegramFiles.filter((_, index) => results[index].status === "fulfilled").map(file => file.url));
      telegramSelection.setSelected(new Set(telegramFiles.filter((_, index) => results[index].status === "rejected").map(file => file.key)));
      throw new Error(`已添加 ${created.length} / ${telegramFiles.length} 个附件。${String(failed.reason)}`);
    }
    if (created.length) onCreated(created.length === 1 ? created[0] : created);
  }

  async function submitTelegram() {
    if (!telegram) return;
    if (telegramCapture?.phase === "ready") return onCreated(await telegramWeb.accept());
    if (telegramCapture) return;
    if (telegram.kind === "invalid") throw new Error(telegram.message);
    if (telegram.kind === "authorized") return telegramWeb.begin(telegram.url);
    if (telegramSelection.files.length) return queueTelegramFiles();
    if (telegram.kind === "messages") return telegramSelection.inspect(telegram.urls);
    if (!telegramSelection.history) return telegramSelection.findMessages(telegram.url);
    return telegramSelection.inspect([...telegramSelection.messages]);
  }

  const performSubmit = async (
    overrideFileName?: string,
    ignoreDiskSpace = false
  ) => {
    if (busy || submitLockRef.current) return;
    if (telegram) return telegramWork(submitTelegram);
    if (enterpriseBaiduPage) {
      try {
        await api.openExternalUrl(enterpriseBaiduPage);
      } catch {
        setError("无法打开百度网盘官方分享页，请检查系统默认浏览器");
      }
      return;
    }
    if (lines.length > 1 && lines.some(baiduEnterpriseSharePage)) {
      setError("请单独添加百度网盘企业版分享链接，在官方页面中选择文件");
      return;
    }
    if (!lines.length || selectionPending || missingSourceSelection) return;
    if (!media && lines.length > 1 && lines.some(url => xPostId(url) || isXSpacePage(url))) {
      setError("X 帖子和 Spaces 请逐条添加，以选择要下载的媒体");
      return;
    }
    if (!media && singleUrl && (postId || isXSpacePage(singleUrl) || isXShortLink(singleUrl))) {
      submitLockRef.current = true;
      try {
        let targetPost = postId;
        let targetSpace = isXSpacePage(singleUrl, normalizedUrlPreview);
        if (!targetPost && !targetSpace && !normalizedUrlPreview) {
          const resolved = await api.mediaNormalizeUrl(singleUrl).catch(() => null);
          if (sourceRef.current !== singleUrl) return;
          targetPost = xPostId(singleUrl, resolved);
          targetSpace = isXSpacePage(singleUrl, resolved);
          if (resolved) setNormalizedUrlPreview(resolved);
        }
        if (targetPost || targetSpace) {
          await probe();
          return;
        }
      } finally {
        submitLockRef.current = false;
      }
    }
    if (!media && lines.some(line =>
      isBilibiliMediaPage(line) || isDouyinMediaPage(line) || isKuaishouMediaPage(line)
        || isTikTokMediaPage(line) || isWeiboPublicMediaPage(line) || isWeiboVideoPage(line)
        || isXiaohongshuMediaPage(line) || isXiguaMediaPage(line)
    )) {
      if (lines.length !== 1) {
        setError("请逐条添加作品链接，方便选择画质、分集或图片");
        return;
      }
      await probe();
      return;
    }
    setBusy(true);
    setError(undefined);
    const activeFileName =
      overrideFileName !== undefined ? overrideFileName : fileName;
    const firstLine = lines[0].trim();
    const isMagnet = firstLine.toLowerCase().startsWith("magnet:");
    const isTorrentFile =
      !isMagnet &&
      !/^https?:/i.test(firstLine) &&
      /\.torrent$/i.test(firstLine);
    if (isMagnet || isTorrentFile) {
      if (lines.length > 1) {
        setError(
          isMagnet
            ? "磁力链接请单独添加，一次一条"
            : "种子文件请单独添加，一次一个"
        );
        setBusy(false);
        return;
      }
      try {
        const task = await api.addBt({
          source: torrentData ? torrentData.name : firstLine,
          source_data_base64: torrentData ? torrentData.base64 : null,
          destination:
            destination && destination.trim() !== "" ? destination : null,
          selected_files:
            selectedBtFileIndices.size > 0
              ? Array.from(selectedBtFileIndices)
              : undefined,
          start_paused: btStartPaused,
          streaming_priority: btStreaming,
          source_tag: "desktop",
        });
        onCreated(task);
      } catch (reason) {
        setError(String(reason));
        setBusy(false);
      }
      return;
    }
    if (
      !ignoreDiskSpace &&
      (precheck?.disk_state === "insufficient" ||
        (precheck && !precheck.disk_ok))
    ) {
      setBusy(false);
      setDiskConfirm({ override: overrideFileName });
      return;
    }
    const headers: Record<string, string> = isPublicX ? {} : buildCustomHeaders();
    if (media && !groupedX && ["video", "mixed", "audio"].includes(media.media_type) && !selectedFormat) {
      setError(media.extractor === "TelegramPublic" ? "请先选择要下载的 Telegram 公开视频" : "请先选择要下载的原片或音视频格式");
      setBusy(false);
      return;
    }
    if (selectedFormat?.requires_ffmpeg && !(toolStatus?.ffmpeg_available ?? media?.ffmpeg_available ?? false)) {
      setError("当前最高画质需要先安装 FFmpeg 高清合并组件");
      setBusy(false);
      return;
    }
    if (media?.media_type === "collection") {
      const eps = (media.episodes || []).filter((e) =>
        selectedEpisodeIndices.has(e.index)
      );
      if (eps.length === 0) {
        setError("请至少选择一集再开始下载");
        setBusy(false);
        return;
      }
      const collectionTitleBase = safeDisplayName(
        activeFileName || media.title
      );
      const baseTemplate: Omit<NewTaskRequest, "url" | "file_name"> = {
        destination,
        headers,
        scheduled_at: schedule ? new Date(schedule).getTime() : undefined,
        priority,
        expected_checksum: checksum || undefined,
        source: "desktop",
        per_task_speed_limit: limit * 1024,
        collision_policy: policy,
        completion_action: eps.length > 1 ? "none" : completionAction,
        connection_count: connections,
        media: {
          is_live: media.is_live === true,
          extractor: media.extractor,
          format_id: collectionFormatSelector(collectionQualityPreference, toolStatus?.ffmpeg_available ?? media.ffmpeg_available ?? false),
          format_label: `合集画质：${collectionQualityPreference}`,
          subtitles: subtitleLangs,
          thumbnail: media.thumbnail,
          requires_ffmpeg: toolStatus?.ffmpeg_available ?? media.ffmpeg_available ?? false,
        },
        user_edited_file_name:
          userEditedFileName.current || overrideFileName !== undefined,
      };
      try {
        const results = await createSelectedTasks(eps, (ep) => {
            const epTitle = safeDisplayName(ep.title);
            const itemFileName = `${collectionTitleBase}_P${ep.index}_${epTitle}.mp4`;
            return api.add({ url: ep.url, file_name: itemFileName, ...baseTemplate, headers: sameOriginHeaders(lines[0], ep.url, headers) });
          });
        const fulfilled: DownloadTask[] = [];
        let firstError: string | undefined;
        for (const r of results) {
          if (r.status === "fulfilled") fulfilled.push(r.value);
          else if (!firstError) firstError = String(r.reason);
        }
        void api.urlHistoryAdd(lines[0]).then(reloadHistory).catch(() => {});
        if (fulfilled.length > 0) {
          onCreated(fulfilled.length === 1 ? fulfilled[0] : fulfilled);
        }
        if (firstError) {
          if (fulfilled.length === 0) {
            setError(firstError);
          } else {
            notify?.(
              `部分集数创建失败：${firstError}（成功 ${fulfilled.length}/${eps.length}）`,
              "error"
            );
          }
        }
      } catch (reason) {
        setError(String(reason));
      }
      setBusy(false);
      return;
    }
    if (!groupedX && media?.media_type === "gallery") {
      const allImages = media.formats.filter(item => item.image_url);
      const imageItems = allImages.filter(item => selectedImageIds.has(item.id));
      if (imageItems.length === 0) {
        setError("请至少选择一张图片再开始下载");
        setBusy(false);
        return;
      }
      const titleBase = safeDisplayName(activeFileName || media.title);
      const baseTemplate: Omit<NewTaskRequest, "url" | "file_name"> = {
        destination,
        headers,
        scheduled_at: schedule ? new Date(schedule).getTime() : undefined,
        priority,
        expected_checksum: checksum || undefined,
        source: "desktop",
        per_task_speed_limit: limit * 1024,
        collision_policy: policy,
        completion_action: imageItems.length > 1 ? "none" : completionAction,
        connection_count: connections,
        media: undefined,
        user_edited_file_name:
          userEditedFileName.current || overrideFileName !== undefined,
      };
      try {
        const results = await createSelectedTasks(imageItems, item => {
            const ext = (item.extension || "jpg")
              .replace(/^\./, "")
              .toLowerCase();
            const itemFileName = `${titleBase}_${allImages.indexOf(item) + 1}.${ext}`;
            return api.add({
              url: item.image_url!,
              file_name: itemFileName,
              ...baseTemplate,
              headers: ["TikTokPublic", "KuaishouPublic"].includes(media.extractor || "")
                ? { "Referer": media.extractor === "KuaishouPublic" ? "https://www.kuaishou.com/" : "https://www.tiktok.com/", "User-Agent": "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/142.0.0.0 Safari/537.36" }
                : media.extractor === "Xiaohongshu" ? { "Referer": xiaohongshuMediaReferer(item.image_url!) }
                : sameOriginHeaders(lines[0], item.image_url!, headers),
            });
          });
        const fulfilled: DownloadTask[] = [];
        let firstError: string | undefined;
        for (const r of results) {
          if (r.status === "fulfilled") fulfilled.push(r.value);
          else if (!firstError) firstError = String(r.reason);
        }
        void api.urlHistoryAdd(lines[0]).then(reloadHistory).catch(() => {});
        if (fulfilled.length > 0) {
          onCreated(fulfilled.length === 1 ? fulfilled[0] : fulfilled);
        }
        if (firstError) {
          if (fulfilled.length === 0) {
            setError(firstError);
          } else {
            notify?.(
              `部分图片创建失败：${firstError}（成功 ${fulfilled.length}/${imageItems.length}）`,
              "error"
            );
          }
        }
      } catch (reason) {
        setError(String(reason));
      }
      setBusy(false);
      return;
    }

    // 处理 PikPak 分享文件批量/单文件直链下载
    if (pikpak.info && pikpak.selectedIds.size > 0) {
      const selectedFiles = pikpak.info.files.filter(
        (f) => f.kind === "drive#file" && pikpak.selectedIds.has(f.id)
      );
      if (selectedFiles.length === 0) {
        setError("请至少勾选一个需要下载的 PikPak 文件");
        setBusy(false);
        return;
      }

      const pikpakHeaders = {
        "User-Agent":
          "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/120.0.0.0 Safari/537.36",
        Referer: "https://mypikpak.com/",
      };

      const baseTemplate: Omit<NewTaskRequest, "url" | "file_name"> = {
        destination,
        headers: pikpakHeaders,
        scheduled_at: schedule ? new Date(schedule).getTime() : undefined,
        priority,
        expected_checksum: checksum || undefined,
        source: "desktop",
        per_task_speed_limit: limit * 1024,
        collision_policy: policy,
        completion_action:
          selectedFiles.length > 1 ? "none" : completionAction,
        connection_count: connections || 32,
        media: undefined,
        user_edited_file_name:
          userEditedFileName.current || overrideFileName !== undefined,
      };

      try {
        const currentShareId =
          pikpak.info.shareId ||
          (pikpak.info as any).share_id ||
          parsePikPakShareUrl(lines[0])?.shareId ||
          "";
        const currentPassCodeToken =
          pikpak.info.passCodeToken ||
          (pikpak.info as any).pass_code_token;

        const results = await createSelectedTasks(selectedFiles, async (fileItem) => {
            const { url: directUrl } = await resolvePikPakDirectUrl(
              currentShareId,
              fileItem.id,
              currentPassCodeToken
            );
            const itemFileName =
              selectedFiles.length === 1 && userEditedFileName.current && activeFileName
                ? activeFileName
                : fileItem.name;
            return api.add({
              url: directUrl,
              file_name: itemFileName,
              ...baseTemplate,
              cloud_refresh: {
                platform: "pikpak",
                share_id: currentShareId,
                file_id: fileItem.id,
                pass_code_token: currentPassCodeToken ?? null,
                device_id: getOrCreateDeviceId(),
              },
            });
          });

        const fulfilled: DownloadTask[] = [];
        let firstError: string | undefined;
        for (const r of results) {
          if (r.status === "fulfilled") fulfilled.push(r.value);
          else if (!firstError) firstError = String(r.reason);
        }
        if (lines[0]) {
          void api.urlHistoryAdd(lines[0]).then(reloadHistory).catch(() => {});
        }
        if (fulfilled.length > 0) {
          onCreated(fulfilled.length === 1 ? fulfilled[0] : fulfilled);
        }
        if (firstError) {
          if (fulfilled.length === 0) {
            setError(firstError);
          } else {
            notify?.(
              `部分 PikPak 文件创建失败：${firstError}（成功 ${fulfilled.length}/${selectedFiles.length}）`,
              "error"
            );
          }
        }
      } catch (reason) {
        setError(String(reason));
      }
      setBusy(false);
      return;
    }

    // 处理 Quark 分享文件批量/单文件直链下载
    if (quark.info && quark.selectedIds.size > 0) {
      const selectedFiles = quark.info.files.filter(
        (f) => f.kind === "drive#file" && quark.selectedIds.has(f.id)
      );
      if (selectedFiles.length === 0) {
        setError("请至少勾选一个需要下载的夸克文件");
        setBusy(false);
        return;
      }

      const baseTemplate: Omit<NewTaskRequest, "url" | "file_name"> = {
        destination,
        headers,
        scheduled_at: schedule ? new Date(schedule).getTime() : undefined,
        priority,
        expected_checksum: checksum || undefined,
        source: "desktop",
        per_task_speed_limit: limit * 1024,
        collision_policy: policy,
        completion_action:
          selectedFiles.length > 1 ? "none" : completionAction,
        connection_count: connections || 32,
        media: undefined,
        user_edited_file_name:
          userEditedFileName.current || overrideFileName !== undefined,
      };

      try {
        const parsedShare = parseQuarkUrl(lines[0]);
        const currentPwdId = quark.info.pwd_id || parsedShare?.pwdId || "";
        const currentStoken = quark.info.stoken;
        const passCode = quark.listingPassword || parsedShare?.passCode;

        const results = await createSelectedTasks(selectedFiles, async (fileItem) => {
            const { url: directUrl, headers: directHeaders, cloudRefresh } = await resolveQuarkFile(
              currentPwdId,
              fileItem.id,
              fileItem.share_fid_token,
              currentStoken,
              cookie,
              allowQuarkSave,
              { passCode, expectedSize: fileItem.size > 0 ? fileItem.size : undefined }
            );
            const itemFileName =
              selectedFiles.length === 1 && (userEditedFileName.current || overrideFileName !== undefined) && activeFileName
                ? activeFileName
                : fileItem.path || fileItem.name;
            return api.add({
              url: directUrl,
              file_name: itemFileName,
              ...baseTemplate,
              headers: directHeaders,
              cloud_refresh: cloudRefresh,
              source: "quark",
            });
          });

        const fulfilled: DownloadTask[] = [];
        let firstError: string | undefined;
        for (const r of results) {
          if (r.status === "fulfilled") fulfilled.push(r.value);
          else if (!firstError) firstError = String(r.reason);
        }
        if (lines[0] && !passCode) {
          void api.urlHistoryAdd(lines[0]).then(reloadHistory).catch(() => {});
        }
        if (fulfilled.length > 0) {
          onCreated(fulfilled.length === 1 ? fulfilled[0] : fulfilled);
        }
        if (firstError) {
          if (fulfilled.length === 0) {
            setError(firstError);
          } else {
            notify?.(
              `部分夸克文件创建失败：${firstError}（成功 ${fulfilled.length}/${selectedFiles.length}）`,
              "error"
            );
          }
        }
      } catch (reason) {
        setError(String(reason));
      }
      setBusy(false);
      return;
    }

    if (baidu.info && baidu.selectedIds.size > 0) {
      const share = baidu.info;
      const selectedFiles = share.files.filter(
        (f) => f.kind === "drive#file" && baidu.selectedIds.has(f.id)
      );
      if (selectedFiles.length === 0) {
        setError("请至少勾选一个文件再开始下载");
        setBusy(false);
        return;
      }

      const baseTemplate: Omit<NewTaskRequest, "url" | "file_name"> = {
        destination,
        headers,
        scheduled_at: schedule ? new Date(schedule).getTime() : undefined,
        priority,
        expected_checksum: checksum || undefined,
        source: "desktop",
        per_task_speed_limit: limit * 1024,
        collision_policy: policy,
        completion_action:
          selectedFiles.length > 1 ? "none" : completionAction,
        connection_count: connections || 16,
        media: undefined,
        user_edited_file_name:
          userEditedFileName.current || overrideFileName !== undefined,
      };

      try {
        const currentSurl =
          share.surl ||
          parseBaiduUrl(lines[0])?.surl ||
          "";

        const results = await createSelectedTasks(selectedFiles, async (fileItem) => {
            const { url: directUrl, headers: directHeaders } = await resolveBaiduFile(
              currentSurl,
              fileItem.id,
              share.shareId || share.share_id,
              share.uk,
              share.sign,
              share.timestamp,
              share.seckey,
              share.randsk,
              cookie
            );
            const itemFileName =
              selectedFiles.length === 1 && (userEditedFileName.current || overrideFileName !== undefined) && activeFileName
                ? activeFileName
                : fileItem.path || fileItem.name;
            return api.add({
              url: directUrl,
              file_name: itemFileName,
              ...baseTemplate,
              headers: directHeaders,
            });
          });

        const fulfilled: DownloadTask[] = [];
        let firstError: string | undefined;
        for (const r of results) {
          if (r.status === "fulfilled") fulfilled.push(r.value);
          else if (!firstError) firstError = String(r.reason);
        }
        if (lines[0]) {
          void api.urlHistoryAdd(lines[0]).then(reloadHistory).catch(() => {});
        }
        if (fulfilled.length > 0) {
          onCreated(fulfilled.length === 1 ? fulfilled[0] : fulfilled);
        }
        if (firstError) {
          if (fulfilled.length === 0) {
            setError(firstError);
          } else {
            notify?.(
              `部分百度网盘文件创建失败：${firstError}（成功 ${fulfilled.length}/${selectedFiles.length}）`,
              "error"
            );
          }
        }
      } catch (reason) {
        setError(String(reason));
      }
      setBusy(false);
      return;
    }

    if (lanzou.info && lanzou.selectedIds.size > 0) {
      const selectedFiles = lanzou.info.files.filter(
        (f) => lanzou.selectedIds.has(f.id)
      );
      if (selectedFiles.length === 0) {
        setError("请至少勾选一个文件再开始下载");
        setBusy(false);
        return;
      }

      const baseTemplate: Omit<NewTaskRequest, "url" | "file_name"> = {
        destination,
        headers,
        scheduled_at: schedule ? new Date(schedule).getTime() : undefined,
        priority,
        expected_checksum: checksum || undefined,
        source: "lanzou",
        per_task_speed_limit: limit * 1024,
        collision_policy: policy,
        completion_action:
          selectedFiles.length > 1 ? "none" : completionAction,
        connection_count: connections || 32,
        media: undefined,
        user_edited_file_name:
          userEditedFileName.current || overrideFileName !== undefined,
      };

      try {
        const results = await createSelectedTasks(selectedFiles, async (fileItem) => {
            const { url: directUrl, headers: directHeaders } = await api.lanzouResolveFile({
              share_url: fileItem.url || lines[0].trim(),
              file_id: fileItem.id,
              pass_code: lanzou.listingPassword || undefined,
            });
            const itemFileName =
              selectedFiles.length === 1 && (userEditedFileName.current || overrideFileName !== undefined) && activeFileName
                ? activeFileName
                : fileItem.name;
            return api.add({
              url: directUrl,
              file_name: itemFileName,
              ...baseTemplate,
              headers: directHeaders,
            });
          });
        const fulfilled: DownloadTask[] = [];
        let firstError: string | undefined;
        for (const r of results) {
          if (r.status === "fulfilled") fulfilled.push(r.value);
          else if (!firstError) firstError = String(r.reason);
        }
        if (lines[0]) {
          void api.urlHistoryAdd(lines[0]).then(reloadHistory).catch(() => {});
        }
        if (fulfilled.length > 0) {
          onCreated(fulfilled.length === 1 ? fulfilled[0] : fulfilled);
        }
        if (firstError) {
          if (fulfilled.length === 0) {
            setError(firstError);
          } else {
            notify?.(
              `部分蓝奏云文件创建失败：${firstError}（成功 ${fulfilled.length}/${selectedFiles.length}）`,
              "error"
            );
          }
        }
      } catch (reason) {
        setError(String(reason));
      }
      setBusy(false);
      return;
    }

    if (pan123.info && pan123.selectedIds.size > 0) {
      const share = pan123.info;
      const selectedFiles = share.files.filter(
        (f) => f.kind !== "folder" && pan123.selectedIds.has(String(f.id))
      );
      if (selectedFiles.length === 0) {
        setError("请至少勾选一个文件再开始下载");
        setBusy(false);
        return;
      }

      const baseTemplate: Omit<NewTaskRequest, "url" | "file_name"> = {
        destination,
        headers,
        scheduled_at: schedule ? new Date(schedule).getTime() : undefined,
        priority,
        expected_checksum: checksum || undefined,
        source: "pan123",
        per_task_speed_limit: limit * 1024,
        collision_policy: policy,
        completion_action:
          selectedFiles.length > 1 ? "none" : completionAction,
        connection_count: connections || 32,
        media: undefined,
        user_edited_file_name:
          userEditedFileName.current || overrideFileName !== undefined,
      };

      try {
        const results = await createSelectedTasks(selectedFiles, async (fileItem) => {
            const { url: directUrl, headers: directHeaders } = await api.pan123ResolveFile({
              share_key: share.share_key,
              file_id: fileItem.id,
              s3_key_flag: fileItem.s3_key_flag,
              size: fileItem.size,
              etag: fileItem.etag,
              pass_code: pan123.listingPassword,
            });
            const itemFileName =
              selectedFiles.length === 1 && (userEditedFileName.current || overrideFileName !== undefined) && activeFileName
                ? activeFileName
                : fileItem.name;
            return api.add({
              url: directUrl,
              file_name: itemFileName,
              ...baseTemplate,
              headers: directHeaders,
            });
          });
        const fulfilled: DownloadTask[] = [];
        let firstError: string | undefined;
        for (const r of results) {
          if (r.status === "fulfilled") fulfilled.push(r.value);
          else if (!firstError) firstError = String(r.reason);
        }
        if (lines[0]) {
          void api.urlHistoryAdd(lines[0]).then(reloadHistory).catch(() => {});
        }
        if (fulfilled.length > 0) {
          onCreated(fulfilled.length === 1 ? fulfilled[0] : fulfilled);
        }
        if (firstError) {
          if (fulfilled.length === 0) {
            setError(firstError);
          } else {
            notify?.(
              `部分123云盘文件创建失败：${firstError}（成功 ${fulfilled.length}/${selectedFiles.length}）`,
              "error"
            );
          }
        }
      } catch (reason) {
        setError(String(reason));
      }
      setBusy(false);
      return;
    }
    if (isPikPakDirect) {
      headers["Referer"] = "https://mypikpak.com/";
      if (!headers["User-Agent"] && !headers["user-agent"]) {
        headers["User-Agent"] = "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36";
      }
    }

    const template: Omit<NewTaskRequest, "url"> = {
      file_name: activeFileName || undefined,
      destination,
      headers,
      scheduled_at: schedule ? new Date(schedule).getTime() : undefined,
      priority,
      expected_checksum: checksum || undefined,
      source: media?.extractor === "TelegramPublic" ? "telegram" : "desktop",
      per_task_speed_limit: limit * 1024,
      collision_policy: policy,
      completion_action: lines.length > 1 || selectedFx.length > 1 ? "none" : completionAction,
      connection_count: connections,
      media: media && !groupedX
        ? {
            extractor: media.extractor,
            is_live: media.is_live === true,
            format_id: format,
            format_label: selectedFormat?.label,
            url: nativeMediaUrl,
            subtitles: subtitleLangs,
            thumbnail: media.thumbnail,
            requires_ffmpeg: selectedFormat?.requires_ffmpeg,
          }
        : undefined,
      user_edited_file_name:
        userEditedFileName.current || overrideFileName !== undefined,
    };
    try {
      if (groupedX && media) {
        const files = fxFiles(fxMedia, fxSelection, activeFileName || media.title);
        if (!files.length) throw new Error("请至少选择一个媒体文件");
        const results = await createSelectedTasks(files, item => api.add({ ...template, ...item }));
        const created = results.flatMap(r => r.status === "fulfilled" ? [r.value] : []);
        const failed = results.find(r => r.status === "rejected");
        if (!created.length && failed) throw failed.reason;
        if (failed) notify?.(`已创建 ${created.length}/${files.length} 个任务：${String(failed.reason)}`, "error");
        void api.urlHistoryAdd(singleUrl).then(reloadHistory).catch(() => {});
        onCreated(created.length === 1 ? created[0] : created);
      } else if (lines.length === 1) {
        const source = lines[0];
        const task = await api.add({ url: source, ...template });
        void api.urlHistoryAdd(source).then(reloadHistory).catch(() => {});
        onCreated(task);
      } else {
        const tasks = await api.addBatch(lines, template);
        void (async () => {
          for (const url of lines) {
            try {
              await api.urlHistoryAdd(url);
            } catch {}
          }
          reloadHistory();
        })();
        onCreated(tasks);
      }
    } catch (reason) {
      setError(String(reason));
      setBusy(false);
    }
  };

  const submit = () => performSubmit();

  const confirmDuplicateRemoval = () => {
    const matches = hasDuplicates ? duplicateResult?.matches ?? [] : activeConflicts;
    const ids = [...new Set(matches.map(match => match.existing_task_id))];
    if (ids.length) setDuplicateRemovalIds(ids);
  };

  const handleRedownloadDirectly = async (ids: string[]) => {
    setBusy(true);
    setError(undefined);
    try {
      for (const id of ids) {
        try {
          await api.remove(id, true);
        } catch (cause) {
          runPrecheckNow();
          throw new Error(`原任务清理失败，已停止重新下载。请核对剩余任务后重试。
${String(cause)}`);
        }
      }

      setDuplicateResult(undefined);
      setPrecheck((prev) => (prev ? { ...prev, conflicts: [] } : undefined));
      setIgnoreUrlConflict(true);

      await performSubmit();
    } catch (err) {
      setError(String(err));
      setBusy(false);
    }
  };

  const handleRenameAndSubmit = async () => {
    if (busy || submitLockRef.current) return;
    const next = suffixedFileName(fileName || precheck?.file_name || "");
    setFileName(next);
    userEditedFileName.current = true;

    setDuplicateResult(undefined);
    setPrecheck((prev) => (prev ? { ...prev, conflicts: [] } : undefined));
    setIgnoreUrlConflict(true);

    await performSubmit(next);
  };

  useEffect(() => {
    return () => {
      if (historyBlurTimerRef.current !== null) {
        window.clearTimeout(historyBlurTimerRef.current);
      }
    };
  }, []);

  return (
    <Modal
      title="新建下载任务"
      onClose={onClose}
      dialogClassName="new-task-dialog"
      escapeClosable={urls.trim() === "" && !historyOpen}
    >
      <div className="new-task-form">
        <div className="new-task-scrollable">
          <div className="new-task-split">
            <div className="new-task-col-main">
          {presets.length > 0 && (
            <div className="form-group-row">
              <label className="form-field grow">
                <span>下载预设</span>
                <div className="input-group">
                  <Select
                    value={selectedPresetId}
                    onChange={(val: any) => {
                      const id = String(val);
                      setSelectedPresetId(id);
                      const preset = presets.find((p) => p.id === id);
                      applyPreset(preset);
                    }}
                    options={[
                      { value: "", label: "不使用预设" },
                      ...presets.map((p) => ({
                        value: p.id,
                        label: `${p.name}${p.is_builtin ? "（内置）" : ""} · ${
                          p.connections
                        } 连接${
                          p.speed_limit
                            ? ` · 限速 ${Math.round(p.speed_limit / 1024)} KB/s`
                            : ""
                        }${
                          p.completion_action && p.completion_action !== "none"
                            ? ` · ${
                                p.completion_action === "open-folder"
                                  ? "打开文件夹"
                                  : p.completion_action === "run-file"
                                  ? "运行文件"
                                  : p.completion_action === "shutdown"
                                  ? "完成后关机"
                                  : "完成后休眠"
                              }`
                            : ""
                        }${p.scheduled_at ? ` · 计划 ${p.scheduled_at}` : ""}`,
                      })),
                    ]}
                    ariaLabel="选择下载预设"
                  />
                </div>
              </label>
            </div>
          )}
          <div className="form-section">
            <label className="form-field url-input-field">
              <div className="form-label-bar">
                <span>下载链接（每行一个）</span>
                <div className="nt-label-bar-meta">
                  {(() => {
                    if (!normalizedUrlPreview || lines.length !== 1)
                      return null;
                    const firstUrl = lines[0];
                    const isPurified =
                      normalizedUrlPreview.trim().toLowerCase() !==
                      firstUrl.trim().toLowerCase();
                    return (
                      <span
                        className={
                          isPurified
                            ? "normalized-badge is-purified"
                            : "normalized-badge"
                        }
                        title={
                          isPurified
                            ? `链接已自动净化（双击复制完整链接）：\n${normalizedUrlPreview}`
                            : `链接已成功解析并验证（双击复制完整链接）：\n${normalizedUrlPreview}`
                        }
                        onDoubleClick={(e) => {
                          e.stopPropagation();
                          void navigator.clipboard.writeText(
                            normalizedUrlPreview
                          );
                          notify?.("已复制规范化 URL 到剪贴板", "ok");
                        }}
                      >
                        <Check size={8} strokeWidth={3} />
                        {isPurified ? "链接已净化" : "链接已解析"}
                      </span>
                    );
                  })()}
                  {lines.length > 0 && (
                    <span className="form-label-counter">
                      {lines.length > 1
                        ? t("newTask.urlDetectedMulti", {
                            count: lines.length,
                          })
                        : t("newTask.urlDetectedSingle", {
                            count: lines.length,
                          })}
                    </span>
                  )}
                  {sequenceExpanded > 0 && lines.length > 0 && (
                    <span className="form-label-counter">
                      {t("newTask.sequenceExpandedBadge")}
                    </span>
                  )}
                </div>
              </div>
              <div className="new-task-url-shell">
                <div className="new-task-cmd-box">
                  <div className="url-input-wrap">
                    <textarea
                      autoFocus
                      value={urls}
                      onFocus={() => {
                        if (historyBlurTimerRef.current !== null) {
                          window.clearTimeout(historyBlurTimerRef.current);
                          historyBlurTimerRef.current = null;
                        }
                        setHistoryOpen(true);
                      }}
                      onBlur={() => {
                        if (historyBlurTimerRef.current !== null) {
                          window.clearTimeout(historyBlurTimerRef.current);
                        }
                        historyBlurTimerRef.current = window.setTimeout(() => {
                          historyBlurTimerRef.current = null;
                          setHistoryOpen(false);
                          setHistoryActiveIdx(-1);
                        }, 180);
                      }}
                      onKeyDown={(e) => {
                        if ((e.ctrlKey || e.metaKey) && e.key === "Enter") {
                          e.preventDefault();
                          if (!busy && !telegramCapture && urls.trim()) {
                            void submit();
                          }
                          return;
                        }
                        if (historyOpen && urlHistory.length > 0) {
                          if (e.key === "Escape") {
                            e.preventDefault();
                            e.stopPropagation();
                            setHistoryOpen(false);
                            setHistoryActiveIdx(-1);
                          } else if (e.key === "ArrowDown") {
                            e.preventDefault();
                            setHistoryActiveIdx((idx) => (idx + 1) % urlHistory.length);
                          } else if (e.key === "ArrowUp") {
                            e.preventDefault();
                            setHistoryActiveIdx((idx) => (idx <= 0 ? urlHistory.length - 1 : idx - 1));
                          } else if (e.key === "Enter" && historyActiveIdx >= 0 && urlHistory[historyActiveIdx]) {
                            e.preventDefault();
                            updateSource(urlHistory[historyActiveIdx].url);
                            setHistoryOpen(false);
                            setHistoryActiveIdx(-1);
                          }
                        }
                      }}
                      disabled={busy || !!telegramCapture}
                      onChange={e => updateSource(e.target.value)}
                      placeholder={t("newTask.urlPlaceholder")}
                      aria-label={t("newTask.urlAriaLabel")}
                    />
                  </div>
                  <div className="url-input-tools-bar">
                <div className="url-input-tools-left">
                  {(() => {
                    const single = lines.length === 1 ? lines[0].trim() : "";
                    const magnet = single
                      .toLowerCase()
                      .startsWith("magnet:");
                    const torrent =
                      !magnet &&
                      single !== "" &&
                      !/^https?:/i.test(single) &&
                      /\.torrent$/i.test(single);
                    if (!magnet && !torrent && !torrentData) return null;
                    return (
                      <>
                        <span
                          className="bt-input-badge"
                          title={
                            magnet
                              ? "将作为 BT 任务下载：元数据获取完成后才显示真实文件名与大小"
                              : "将作为 BT 任务下载该种子"
                          }
                        >
                          <Zap size={10} strokeWidth={2.5} />{" "}
                          {magnet ? "磁力任务" : "种子任务"}
                        </span>
                        <label
                          className="bt-start-paused-toggle"
                          title={t("newTask.btStartPausedHint")}
                        >
                          <input
                            type="checkbox"
                            checked={btStartPaused}
                            onChange={(e) =>
                              setBtStartPaused(e.target.checked)
                            }
                          />
                          {t("newTask.btStartPaused")}
                        </label>
                        <label
                          className="bt-start-paused-toggle"
                          title={t("newTask.btStreamingHint")}
                        >
                          <input
                            type="checkbox"
                            checked={btStreaming}
                            onChange={(e) =>
                              setBtStreaming(e.target.checked)
                            }
                          />
                          {t("newTask.btStreaming")}
                        </label>
                      </>
                    );
                  })()}
                  {curlHeaderCount > 0 && (
                    <button
                      type="button"
                      className="nt-curl-badge"
                      onClick={() => setAdvanced(true)}
                      title="点击展开高级下载选项查看已解析的请求头"
                    >
                      <Terminal size={10} strokeWidth={2.3} />
                      已解析 cURL 请求头（{curlHeaderCount} 项）
                    </button>
                  )}
                  {(() => {
                    const single = lines.length === 1 ? lines[0].trim() : "";
                    if (!isPikPakShareUrl(single)) return null;
                    return (
                      <span
                        className="bt-input-badge nt-cloud-badge nt-cloud-badge--pikpak"
                        title="已识别为 PikPak 分享链接，可查看允许访问的文件"
                      >
                        <Globe2 size={10} strokeWidth={2.5} /> PikPak 分享
                      </span>
                    );
                  })()}
                  {(() => {
                    const single = lines.length === 1 ? lines[0].trim() : "";
                    if (!isQuarkUrl(single)) return null;
                    return (
                      <span
                        className="bt-input-badge nt-cloud-badge nt-cloud-badge--quark"
                        title="已识别为夸克网盘分享链接，支持解析目录树并开启多连接 Range 加速下载"
                      >
                        <Globe2 size={10} strokeWidth={2.5} /> 夸克分享
                      </span>
                    );
                  })()}
                  {(() => {
                    const single = lines.length === 1 ? lines[0].trim() : "";
                    if (!isBaiduUrl(single)) return null;
                    return (
                      <span
                        className="bt-input-badge nt-cloud-badge nt-cloud-badge--baidu"
                        title="已识别为百度网盘分享链接，支持解析目录树与直链下载"
                      >
                        <Globe2 size={10} strokeWidth={2.5} /> 百度网盘
                      </span>
                    );
                  })()}
                </div>
                <div className="url-input-tools-right">
                  {mixedTextLinks.length >= 2 && (
                    <button
                      type="button"
                      className="torrent-pick-button nt-extract-links-btn"
                      onClick={() => updateSource(mixedTextLinks.join("\n"))}
                      title="从混杂文本中提取去重后的纯净下载链接"
                    >
                      <Link2 size={11} />
                      提取纯净链接（{mixedTextLinks.length} 条）
                    </button>
                  )}
                  {(() => {
                    const single = lines.length === 1 ? lines[0].trim() : "";
                    if (!isPikPakShareUrl(single)) return null;
                    return (
                      <button
                        type="button"
                        className="torrent-pick-button nt-cloud-btn nt-cloud-btn--pikpak"
                        disabled={pikpak.loading}
                        onClick={() => {
                          if (pikpak.info) {
                            pikpak.setOpen((prev) => !prev);
                          } else {
                            void pikpak.inspect();
                          }
                        }}
                        title="查看 PikPak 分享文件并勾选需要下载的文件"
                      >
                        <Search
                          size={11}
                          className={pikpak.loading ? "spin" : undefined}
                        />
                        {pikpak.loading
                          ? "解析分享中..."
                          : pikpak.info
                          ? pikpak.open
                            ? "收起 PikPak 文件"
                            : "展开 PikPak 文件"
                          : "解析 PikPak 分享"}
                      </button>
                    );
                  })()}
                  {(() => {
                    const single = lines.length === 1 ? lines[0].trim() : "";
                    if (!isQuarkUrl(single)) return null;
                    return (
                      <button
                        type="button"
                        className="torrent-pick-button nt-cloud-btn nt-cloud-btn--quark"
                        disabled={quark.loading}
                        onClick={() => {
                          if (quark.info) {
                            setQuarkSaveSelection(undefined);
                            quark.setOpen((prev) => !prev);
                          } else if (quark.error?.includes("目录分页未返回全部条目")) {
                            void quark.inspectForIndividualSelection((url, password) => inspectQuarkShare(url, password, undefined, true));
                          } else {
                            void quark.inspect();
                          }
                        }}
                        title="解析夸克网盘分享文件树，支持勾选特定文件下载"
                      >
                        <Search
                          size={11}
                          className={quark.loading ? "spin" : undefined}
                        />
                        {quark.loading
                          ? "解析分享中..."
                          : quark.info
                          ? quark.open
                            ? "收起夸克文件"
                            : "展开夸克文件"
                          : quark.error?.includes("目录分页未返回全部条目")
                            ? "查看夸克已返回的文件"
                            : "解析夸克分享"}
                      </button>
                    );
                  })()}
                  {(() => {
                    const single = lines.length === 1 ? lines[0].trim() : "";
                    if (!isBaiduUrl(single)) return null;
                    return (
                      <button
                        type="button"
                        className="torrent-pick-button nt-cloud-btn nt-cloud-btn--baidu"
                        disabled={baidu.loading}
                        onClick={() => {
                          if (baidu.info) {
                            baidu.setOpen((prev) => !prev);
                          } else {
                            void baidu.inspect();
                          }
                        }}
                        title="解析百度网盘分享文件树，支持勾选特定文件下载"
                      >
                        <Search
                          size={11}
                          className={baidu.loading ? "spin" : undefined}
                        />
                        {baidu.loading
                          ? "解析分享中..."
                          : baidu.info
                          ? baidu.open
                            ? "收起百度网盘文件"
                            : "展开百度网盘文件"
                          : "解析百度网盘"}
                      </button>
                    );
                  })()}
                  {(() => {
                    const single = lines.length === 1 ? lines[0].trim() : "";
                    if (!isLanzouUrl(single)) return null;
                    return (
                      <button
                        type="button"
                        className="torrent-pick-button nt-cloud-btn nt-cloud-btn--lanzou"
                        disabled={lanzou.loading}
                        onClick={() => {
                          if (lanzou.info) {
                            lanzou.setOpen((prev) => !prev);
                          } else {
                            void lanzou.inspect();
                          }
                        }}
                        title="解析蓝奏云分享文件树，支持勾选特定文件下载"
                      >
                        <Search
                          size={11}
                          className={lanzou.loading ? "spin" : undefined}
                        />
                        {lanzou.loading
                          ? "解析分享中..."
                          : lanzou.info
                          ? lanzou.open
                            ? "收起蓝奏云文件"
                            : "展开蓝奏云文件"
                          : "解析蓝奏云"}
                      </button>
                    );
                  })()}
                  {(() => {
                    const single = lines.length === 1 ? lines[0].trim() : "";
                    if (!isPan123Url(single)) return null;
                    return (
                      <button
                        type="button"
                        className="torrent-pick-button nt-cloud-btn nt-cloud-btn--pan123"
                        disabled={pan123.loading}
                        onClick={() => {
                          if (pan123.info) {
                            pan123.setOpen((prev) => !prev);
                          } else {
                            void pan123.inspect();
                          }
                        }}
                        title="解析 123云盘公开分享文件树，支持勾选特定文件下载"
                      >
                        <Search
                          size={11}
                          className={pan123.loading ? "spin" : undefined}
                        />
                        {pan123.loading
                          ? "解析分享中..."
                          : pan123.info
                          ? pan123.open
                            ? "收起 123云盘文件"
                            : "展开 123云盘文件"
                          : "解析 123云盘"}
                      </button>
                    );
                  })()}
                  {(() => {
                    const single = lines.length === 1 ? lines[0].trim() : "";
                    const magnet = single
                      .toLowerCase()
                      .startsWith("magnet:");
                    const torrent =
                      !magnet &&
                      single !== "" &&
                      !/^https?:/i.test(single) &&
                      /\.torrent$/i.test(single);
                    if (!magnet && !torrent && !torrentData) return null;
                    return (
                      <button
                        type="button"
                        className="torrent-pick-button"
                        disabled={btInspecting}
                        onClick={() => {
                          if (btInspectResult) {
                            setBtInspectOpen((prev) => !prev);
                          } else {
                            void inspectTorrentContent();
                          }
                        }}
                        title={
                          magnet
                            ? "从 DHT/Trackers 网络获取种子元数据并预览/勾选文件"
                            : "解析并查看种子内的文件列表，勾选需要下载的文件"
                        }
                      >
                        <Search
                          size={11}
                          className={btInspecting ? "spin" : undefined}
                        />
                        {btInspecting
                          ? magnet
                            ? "获取元数据中..."
                            : "解析中..."
                          : btInspectResult
                          ? btInspectOpen
                            ? "收起文件"
                            : "展开文件"
                          : "预览文件"}
                      </button>
                    );
                  })()}
                  <button
                    type="button"
                    className="torrent-pick-button"
                    title="选择本地 .torrent 种子文件（走 BT 内核下载）"
                    disabled={busy}
                    onClick={async () => {
                      const picked = await pickPath({
                        multiple: false,
                        filters: [
                          {
                            name: "BitTorrent 种子",
                            extensions: ["torrent"],
                          },
                        ],
                      });
                      if (typeof picked === "string" && picked) {
                        updateSource(picked);
                        const stem =
                          picked
                            .replace(/\\/g, "/")
                            .split("/")
                            .pop()
                            ?.replace(/\.torrent$/i, "") || "";
                        if (stem) setFileName(stem);
                      }
                    }}
                  >
                    <FileText size={12} /> 种子文件
                  </button>
                </div>
              </div>
              </div>
              {historyOpen && urlHistory.length > 0 && (
                <div
                  className="url-history-dropdown"
                  role="listbox"
                  aria-label="最近 URL 历史"
                >
                  <div className="url-history-header">
                    <span>最近 URL</span>
                    <button
                      type="button"
                      className="url-history-clear"
                      onMouseDown={(e) => {
                        e.preventDefault();
                        void api
                          .urlHistoryClear()
                          .then(() => {
                            setUrlHistory([]);
                          })
                          .catch(() => {});
                      }}
                      title="清空全部历史"
                    >
                      <Trash2 size={11} />
                      <span>清空</span>
                    </button>
                  </div>
                  <ul className="url-history-list">
                    {urlHistory.map((entry, idx) => (
                      <li key={entry.url}>
                        <button
                          type="button"
                          className={`url-history-item${idx === historyActiveIdx ? " active" : ""}`}
                          disabled={busy}
                          onMouseDown={(e) => {
                            e.preventDefault();
                            updateSource(entry.url);
                            setHistoryOpen(false);
                            setHistoryActiveIdx(-1);
                          }}
                          title={entry.url}
                        >
                          <Globe2 size={11} />
                          <span className="url-history-text">
                            {entry.url}
                          </span>
                        </button>
                      </li>
                    ))}
                  </ul>
                </div>
              )}
              </div>
              {isPikPakDirect && (
                <div style={{
                  padding: "8px 12px",
                  background: "var(--warning-bg, #fff3cd)",
                  border: "1px solid var(--warning-border, #ffc107)",
                  borderRadius: 6,
                  fontSize: 12,
                  color: "var(--warning-text, #856404)",
                  marginTop: 8
                }}>
                  ⚠️ PikPak 裸直链存在单链接流量配额限制（约 330MB），大文件可能无法一次下载完成。
                  建议使用 PikPak 分享链接（mypikpak.com/s/xxx）以获得直链自动刷新续传能力。
                </div>
              )}
              {(() => {
                const single = lines.length === 1 ? lines[0].trim() : "";
                if (!isPikPakShareUrl(single) || !pikpak.info || !pikpak.open) return null;
                return (
                  <PikPakPicker
                    shareInfo={pikpak.info}
                    selectedIds={pikpak.selectedIds}
                    onChange={pikpak.setSelectedIds}
                    initialPassCode={detectedPassCode}
                    verifyingPassCode={pikpak.loading}
                    passCodeError={pikpak.error}
                    onVerifyPassCode={pikpak.inspect}
                  />
                );
              })()}
              {(() => {
                const single = lines.length === 1 ? lines[0].trim() : "";
                if (!isQuarkUrl(single) || !quark.info || !quark.open) return null;
                return (
                  <QuarkPicker
                    shareInfo={quark.info}
                    selectedIds={quark.selectedIds}
                    onChange={quark.setSelectedIds}
                    initialPassCode={detectedPassCode}
                    verifyingPassCode={quark.loading}
                    passCodeError={quark.error}
                    onVerifyPassCode={quark.inspect}
                    allowSave={allowQuarkSave}
                    onAllowSaveChange={allow => setQuarkSaveSelection(allow ? quark.selectedIds : undefined)}
                    downloading={busy}
                  />
                );
              })()}
              {(() => {
                const single = lines.length === 1 ? lines[0].trim() : "";
                if (!isBaiduUrl(single) || !baidu.info || !baidu.open) return null;
                return (
                  <BaiduPanPicker
                    shareInfo={baidu.info}
                    selectedIds={baidu.selectedIds}
                    onChange={baidu.setSelectedIds}
                    initialPassCode={detectedPassCode}
                    verifyingPassCode={baidu.loading}
                    passCodeError={baidu.error}
                    onVerifyPassCode={baidu.inspect}
                  />
                );
              })()}
              {(() => {
                const single = lines.length === 1 ? lines[0].trim() : "";
                if (!isLanzouUrl(single) || !lanzou.info || !lanzou.open) return null;
                return (
                  <LanzouPicker
                    shareInfo={lanzou.info}
                    selectedIds={lanzou.selectedIds}
                    onChange={lanzou.setSelectedIds}
                    initialPassCode={detectedPassCode}
                    verifyingPassCode={lanzou.loading}
                    passCodeError={lanzou.error}
                    onVerifyPassCode={lanzou.inspect}
                  />
                );
              })()}
              {(() => {
                const single = lines.length === 1 ? lines[0].trim() : "";
                if (!isPan123Url(single) || !pan123.info || !pan123.open) return null;
                return (
                  <Pan123Picker
                    shareInfo={pan123.info}
                    selectedIds={pan123.selectedIds}
                    onChange={pan123.setSelectedIds}
                    initialPassCode={detectedPassCode}
                    verifyingPassCode={pan123.loading}
                    passCodeError={pan123.error}
                    onVerifyPassCode={pan123.inspect}
                  />
                );
              })()}
              {btInspectResult && btInspectOpen && (
                <div className="bt-preview-box">
                  <div className="bt-preview-header">
                    <span
                      style={{
                        fontWeight: 600,
                        display: "inline-flex",
                        alignItems: "center",
                        gap: "4px",
                      }}
                    >
                      <Folder size={13} /> {btInspectResult.name}
                    </span>
                    <div
                      style={{
                        display: "inline-flex",
                        gap: "10px",
                        alignItems: "center",
                      }}
                    >
                      <span
                        style={{ color: "var(--text-secondary, #666)" }}
                      >
                        已选 {selectedBtFileIndices.size} /{" "}
                        {btInspectResult.files.length} 个文件 · 共{" "}
                        {formatBytes(
                          btInspectResult.files
                            .filter((f: BtFileEntry) =>
                              selectedBtFileIndices.has(f.index)
                            )
                            .reduce(
                              (sum: number, f: BtFileEntry) =>
                                sum + f.length_bytes,
                              0
                            )
                        )}
                      </span>
                      <button
                        type="button"
                        className="link-button"
                        style={{
                          fontSize: "11px",
                          color: "var(--accent, #0078d4)",
                          background: "transparent",
                          border: "none",
                          cursor: "pointer",
                        }}
                        onClick={() => {
                          if (
                            selectedBtFileIndices.size ===
                            btInspectResult.files.length
                          ) {
                            setSelectedBtFileIndices(new Set());
                          } else {
                            setSelectedBtFileIndices(
                              new Set(
                                btInspectResult.files.map(
                                  (f: BtFileEntry) => f.index
                                )
                              )
                            );
                          }
                        }}
                      >
                        {selectedBtFileIndices.size ===
                        btInspectResult.files.length
                          ? "全不选"
                          : "全选"}
                      </button>
                    </div>
                  </div>
                  <div className="bt-preview-list">
                    {btInspectResult.files.map((file: BtFileEntry) => {
                      const isChecked = selectedBtFileIndices.has(file.index);
                      return (
                        <label
                          key={file.index}
                          className={`bt-preview-item ${
                            isChecked ? "checked" : ""
                          }`}
                        >
                          <input
                            type="checkbox"
                            checked={isChecked}
                            onChange={(e) => {
                              const next = new Set(selectedBtFileIndices);
                              if (e.target.checked) {
                                next.add(file.index);
                              } else {
                                if (next.size <= 1) {
                                  notify?.(
                                    "至少需要保留一个选中的文件",
                                    "error"
                                  );
                                  return;
                                }
                                next.delete(file.index);
                              }
                              setSelectedBtFileIndices(next);
                            }}
                          />
                          <span
                            className="bt-preview-item-name"
                            title={file.path}
                          >
                            {file.path}
                          </span>
                          <span className="bt-preview-item-size">
                            {formatBytes(file.length_bytes)}
                          </span>
                        </label>
                      );
                    })}
                  </div>
                </div>
              )}
              {(skippedCount > 0 || duplicateCount > 0 || sequenceError) && (
                <div
                  className="url-parse-hint"
                  style={sequenceError ? { color: "var(--danger)" } : undefined}
                >
                  {sequenceError && <span>{sequenceError}</span>}
                  {sequenceError && skippedCount > 0 && <span> · </span>}
                  {skippedCount > 0 && (
                    <span>
                      {t("newTask.urlParseSkipped", { count: skippedCount })}
                    </span>
                  )}
                  {skippedCount > 0 && duplicateCount > 0 && (
                    <span> · </span>
                  )}
                  {duplicateCount > 0 && (
                    <span>
                      {t("newTask.urlParseDuplicated", {
                        count: duplicateCount,
                      })}
                    </span>
                  )}
                </div>
              )}
              {templateMatch?.matched && (
                <div
                  className="url-template-hint"
                  title="任务模板将自动套用到未由用户显式设置的字段"
                >
                  <Bookmark size={11} />
                  <span>
                    已匹配模板：
                    <code>
                      {templateMatch.matched_template_name ??
                        templateMatch.matched_template_id}
                    </code>
                  </span>
                </div>
              )}
              {detectedPlatform && detectedPlatform !== "unknown" && (
                <div className="url-platform-hint" title="已识别媒体平台">
                  <Globe2 size={11} />
                  <span>
                    检测到：{mediaPlatformDisplayName(detectedPlatform)}
                  </span>
                  {platformCompat && (
                    <span
                      className={`platform-badge platform-badge-${platformCompat.level}`}
                      title={
                        platformCompat.notes ||
                        supportLevelLabel(platformCompat.level)
                      }
                      style={{
                        marginLeft: 6,
                        padding: "1px 6px",
                        borderRadius: 4,
                        fontSize: 11,
                        color: "#fff",
                        backgroundColor: supportLevelColor(platformCompat.level),
                        border: `1px solid ${supportLevelColor(
                          platformCompat.level
                        )}`,
                      }}
                    >
                      {supportLevelLabel(platformCompat.level)}
                    </span>
                  )}
                </div>
              )}
              {platformCompat && platformCompat.level === "unsupported" && (
                <div
                  className="url-platform-hint"
                  title="该平台暂不支持下载，请使用浏览器原生下载"
                  role="alert"
                >
                  <AlertCircle size={11} />
                  <span>该平台暂不支持下载，已禁用下载按钮</span>
                </div>
              )}
              {platformCompat &&
                platformCompat.notes &&
                platformCompat.level !== "unsupported" && (
                  <div
                    className="url-platform-hint"
                    title={platformCompat.notes}
                    role="status"
                  >
                    <Info size={11} />
                    <span>{platformCompat.notes}</span>
                  </div>
                )}
              {detectedPlatform === "twitter" && !isPublicX && (
                <div
                  className="url-platform-hint"
                  title="FxEmbed 只会收到帖子编号"
                >
                  <ShieldCheck size={11} />
                  <span>优先用 FxEmbed 解析，失败后检查 X 原帖</span>
                </div>
              )}
            </label>
          </div>

          <div className="form-group-row">
            <label className="form-field grow">
              <span>保存位置</span>
              <div className="input-group">
                <input
                  value={destination}
                  onChange={(e) => {
                    setDestination(e.target.value);
                    userEditedDestination.current = true;
                  }}
                />
                <button
                  className="input-button primary-border"
                  onClick={async () => {
                    const path = await pickPath({
                      directory: true,
                      multiple: false,
                      defaultPath: destination,
                    });
                    if (typeof path === "string") {
                      setDestination(path);
                      userEditedDestination.current = true;
                    }
                  }}
                >
                  <FolderOpen size={13} />
                  <span>浏览</span>
                </button>
              </div>
            </label>
          </div>

          {(!telegram && lines.length === 1 || telegram && telegramFiles.length === 1) && (
            <div className="form-group-row">
              <label className="form-field grow">
                <span>文件名（可选）</span>
                <div className="input-group">
                  <input
                    ref={fileNameInputRef}
                    value={telegram && telegramNameKey.current !== telegramFiles[0]?.key ? "" : fileName}
                    onChange={(e) => {
                      userEditedFileName.current = true;
                      telegramNameKey.current = telegramFiles[0]?.key || "";
                      setFileName(e.target.value);
                    }}
                    placeholder={telegram ? telegramFiles[0]?.filename : "保持默认（根据服务器响应解析）"}
                  />
                  {!telegram && <button
                    className="input-button media-probe-btn"
                    disabled={busy}
                    onClick={() => void probe()}
                  >
                    <Video size={13} />
                    <span>{busy ? "正在分析..." : "分析媒体"}</span>
                  </button>}
                </div>
              </label>
            </div>
          )}

            </div>

            <div className="new-task-col-side">
              <div className="new-task-side-card">
                <div className="form-field">
                  <div className="field-label-row">
                    <span>分段连接数</span>
                    <span className="field-label-value">
                      <span className="field-label-num">{connections}</span>
                      <span className="field-label-text">路并发</span>
                    </span>
                  </div>
                  <div className="slider-container">
                    <input
                      type="range"
                      min="0"
                      max="5"
                      step="1"
                      value={[1, 2, 4, 8, 16, 32].indexOf(connections)}
                      onChange={(e) => {
                        const values = [1, 2, 4, 8, 16, 32];
                        userEditedConnections.current = true;
                        setConnections(values[+e.target.value]);
                      }}
                      className="fluent-slider"
                    />
                    <div className="slider-ticks">
                      <span>1</span>
                      <span>2</span>
                      <span>4</span>
                      <span>8</span>
                      <span>16</span>
                      <span>32</span>
                    </div>
                  </div>
                </div>
              </div>

              <div className="new-task-side-card">
                <div className="form-field">
                  <div className="field-label-row">
                    <span>重名处理</span>
                  </div>
                  <div className="fluent-segmented-control">
                    <button
                      type="button"
                      className={policy === "rename" ? "active" : ""}
                      onClick={() => setPolicy("rename")}
                    >
                      重命名
                    </button>
                    <button
                      type="button"
                      className={policy === "overwrite" ? "active" : ""}
                      onClick={() => setPolicy("overwrite")}
                    >
                      覆盖
                    </button>
                    <button
                      type="button"
                      className={policy === "skip" ? "active" : ""}
                      onClick={() => setPolicy("skip")}
                    >
                      跳过
                    </button>
                  </div>
                  <div className="field-helper-text">
                    {policy === "rename" &&
                      "当文件名存在冲突时自动追加数字后缀"}
                    {policy === "overwrite" &&
                      "直接覆盖同名文件，旧文件将被完全替换"}
                    {policy === "skip" &&
                      "跳过该任务的下载，直接保留本地文件"}
                  </div>
                </div>
              </div>

              {!telegram && lines.length === 1 &&
                isDownloadableUrlForDialog(lines[0]) && (
                  <PrecheckPanel
                    result={precheck}
                    loading={precheckLoading}
                    error={precheckError}
                    queueDiskTotal={queueDiskTotal}
                    queueUnknownCount={queueUnknownCount}
                    onLocateConflict={(conflict) =>
                      onLocateTask?.(conflict.existing_task_id)
                    }
                    onRefresh={runPrecheckNow}
                  />
                )}
            </div>
          </div>

          <div className="new-task-full-span">

          {telegram && <TelegramPicker input={telegram} state={telegramSelection} busy={busy}
            open={url => void telegramWork(() => openTelegram(url))}
            authorize={url => void telegramWork(() => telegramWeb.begin(url))}
            capture={telegramCapture} discard={() => void telegramWork(telegramWeb.discard)}
            loadMore={() => {
              if (telegram.kind === "history" && telegramSelection.history?.next_before != null) {
                void telegramWork(() => telegramSelection.findMessages(telegram.url, telegramSelection.history?.next_before));
              }
            }} />}

          {!isPublicX && !telegram && !nativeMediaUrl && toolStatus &&
            (!toolStatus.yt_dlp_available ||
              ((media?.formats.find((item) => item.id === format)?.requires_ffmpeg ||
                (!format && media?.formats.some((item) => item.requires_ffmpeg))) &&
                !toolStatus.ffmpeg_available)) && (
              <MediaToolsCard
                status={toolStatus}
                compact
                required={
                  !toolStatus.yt_dlp_available ? "yt-dlp" : "ffmpeg"
                }
                onStatus={setToolStatus}
              />
            )}

          {media && (
            <div className="media-result-card">
              <div className="media-result-header">
                <span className="media-tag">{isFx ? "FxEmbed" : isXOfficial ? "X 官方" : "已探测媒体"}</span>
                <strong>{media.title}</strong>
              </div>
              {mediaSelectionNotice && !format && (
                <div className="media-empty-hint" role="status" style={{ display: "flex", alignItems: "center", justifyContent: "space-between", gap: "8px" }}>
                  <span>{mediaSelectionNotice}</span>
                  {(() => {
                    const fallbackFormat = media.formats.find(
                      (item) => item.audio_unknown && (!item.requires_ffmpeg || (toolStatus?.ffmpeg_available ?? media.ffmpeg_available ?? false))
                    );
                    if (!fallbackFormat) return null;
                    return (
                      <button
                        type="button"
                        style={{
                          whiteSpace: "nowrap",
                          cursor: "pointer",
                          fontSize: "12px",
                          color: "var(--accent)",
                          background: "transparent",
                          border: "none",
                          padding: "2px 6px",
                          textDecoration: "underline",
                        }}
                        onClick={() => setFormat(fallbackFormat.id)}
                      >
                        选择此原片
                      </button>
                    );
                  })()}
                </div>
              )}
              {groupedX ? <FxMediaPicker groups={fxMedia} selected={fxSelection} onChange={setFxSelection} /> : media.media_type === "gallery" ? (
                <GalleryPicker
                  formats={media.formats}
                  thumbnail={media.thumbnail}
                  selectedIds={selectedImageIds}
                  onChange={setSelectedImageIds}
                />
              ) : media.media_type === "collection" ? (
                <EpisodePicker
                  episodes={media.episodes || []}
                  selectedIndices={selectedEpisodeIndices}
                  onChange={setSelectedEpisodeIndices}
                  qualityPreference={collectionQualityPreference}
                  onQualityChange={setCollectionQualityPreference}
                  ffmpegAvailable={toolStatus?.ffmpeg_available ?? media.ffmpeg_available ?? false}
                />
              ) : media.media_type === "audio" ? (
                <div className="media-format-select-row">
                  <Select
                    value={format}
                    onChange={(val: any) => setFormat(String(val))}
                    options={media.formats
                      .filter((item) => item.has_audio || item.original_file || item.audio_unknown)
                      .map((item) => ({
                        value: item.id,
                        label: `${item.label}${formatTrackDescription(item)}${item.has_video ? " · 含视频" : ""}${
                          item.file_size
                            ? ` (${item.file_size_approximate ? "约 " : ""}${formatBytes(item.file_size)})`
                            : ""
                        }`,
                      }))}
                    ariaLabel="音频格式选择"
                    style={{ width: "100%" }}
                  />
                  {!media.formats.some((item) => item.has_audio || item.original_file || item.audio_unknown) && (
                    <div className="media-empty-hint">
                      未识别到可下载音轨，请检查媒体权限与组件状态
                    </div>
                  )}
                </div>
              ) : (
                <div className="media-format-select-row">
                  <Select
                    value={format}
                    onChange={(val: any) => setFormat(String(val))}
                    options={media.formats
                      .filter((item) => item.has_video || item.has_audio || item.original_file || item.audio_unknown)
                      .map((item) => ({
                        value: item.id,
                        label: `${item.label}${
                          item.file_size
                            ? ` (${item.file_size_approximate ? "约 " : ""}${formatBytes(item.file_size)})`
                            : ""
                        }${formatTrackDescription(item)}`,
                      }))}
                    ariaLabel="视频格式选择"
                    style={{ width: "100%" }}
                  />
                </div>
              )}
              {media.subtitles.length > 0 && (
                <div className="media-format-select-row nt-subtitle-row">
                  <span className="nt-subtitle-label">下载字幕：</span>
                  {media.subtitles.slice(0, 10).map((lang) => {
                    const active = subtitleLangs.includes(lang);
                    return (
                      <button
                        type="button"
                        key={lang}
                        className={
                          active
                            ? "nt-subtitle-pill is-active"
                            : "nt-subtitle-pill"
                        }
                        aria-pressed={active}
                        title={
                          active
                            ? `点击取消下载 ${lang} 字幕`
                            : `点击下载 ${lang} 字幕`
                        }
                        onClick={() =>
                          setSubtitleLangs((current) =>
                            current.includes(lang)
                              ? current.filter((item) => item !== lang)
                              : [...current, lang]
                          )
                        }
                      >
                        {lang}
                      </button>
                    );
                  })}
                  {media.subtitles.length > 10 && (
                    <span className="nt-subtitle-more">
                      等 {media.subtitles.length} 种语言
                    </span>
                  )}
                </div>
              )}
            </div>
          )}

          <div className="advanced-divider">
            <button
              className={
                advanced ? "advanced-toggle active" : "advanced-toggle"
              }
              onClick={() => setAdvanced((value) => !value)}
            >
              <ChevronDown size={13} />
              <span>高级下载选项</span>
            </button>
          </div>

          {advanced && (
            <div className="advanced-options-panel">
              <div className="advanced-grid">
                <Field label="计划开始时间">
                  <input
                    type="datetime-local"
                    value={schedule}
                    onChange={(e) => setSchedule(e.target.value)}
                  />
                </Field>
                <Field label="单任务限速">
                  <div className="input-with-unit">
                    <input
                      type="number"
                      min="0"
                      value={limit}
                      onChange={(e) => setLimit(+e.target.value)}
                      placeholder="0 表示不限制"
                    />
                    <span className="unit-label">KB/s</span>
                  </div>
                </Field>
                <Field label="任务优先级（排队与带宽）">
                  <Select
                    value={priority}
                    onChange={(val: any) => setPriority(+val)}
                    options={[
                      {
                        value: TASK_PRIORITY_PRESETS.high,
                        label: "高优先级",
                      },
                      {
                        value: TASK_PRIORITY_PRESETS.normal,
                        label: "普通",
                      },
                      {
                        value: TASK_PRIORITY_PRESETS.low,
                        label: "低优先级",
                      },
                    ]}
                    ariaLabel="任务优先级"
                    style={{ width: "100%" }}
                  />
                </Field>
                {!telegram && <><Field label="自定义 Referer">
                  <input
                    value={referer}
                    onChange={(e) => setReferer(e.target.value)}
                    placeholder="https://..."
                  />
                </Field>
                <Field label="自定义 Cookie">
                  <input
                    value={cookie}
                    onChange={(e) => setCookie(e.target.value)}
                    placeholder="key=value; ..."
                  />
                </Field>
                <Field label="自定义 Authorization 头部">
                  <input
                    value={authorization}
                    onChange={(e) => setAuthorization(e.target.value)}
                    placeholder="Bearer ... 或 Basic ..."
                  />
                </Field>
                <Field label="自定义 User-Agent">
                  <input
                    value={userAgent}
                    onChange={(e) => setUserAgent(e.target.value)}
                    placeholder="Mozilla/5.0 ..."
                  />
                </Field>
                {Object.keys(extraHeaders).length > 0 && (
                  <div className="nt-extra-headers-note wide">
                    <span className="nt-extra-headers-text">
                      已附加 {Object.keys(extraHeaders).length} 项 cURL 扩展请求头：
                      {Object.keys(extraHeaders).join("、")}
                    </span>
                    <button
                      type="button"
                      className="nt-extra-headers-clear"
                      onClick={() => {
                        setExtraHeaders({});
                        setCurlHeaderCount(
                          (referer.trim() ? 1 : 0) +
                            (cookie.trim() ? 1 : 0) +
                            (authorization.trim() ? 1 : 0) +
                            (userAgent.trim() ? 1 : 0)
                        );
                      }}
                    >
                      清除扩展头
                    </button>
                  </div>
                )}</>}
                {(!telegram || telegramFiles.length === 1) && <Field
                  className={
                    [
                      "run-command",
                      "copy-to",
                      "move-to",
                    ].includes(completionActionKind(completionAction))
                      ? "wide"
                      : ""
                  }
                  label="预期文件校验和"
                >
                  <input
                    value={checksum}
                    onChange={(e) => setChecksum(e.target.value)}
                    placeholder="MD5(32位) / SHA-1(40位) / SHA-256(64位) 十六进制"
                  />
                </Field>}
                {(!telegram || telegramFiles.length === 1) && <Field
                  className={
                    [
                      "run-command",
                      "copy-to",
                      "move-to",
                    ].includes(completionActionKind(completionAction))
                      ? "wide"
                      : ""
                  }
                  label="下载完成后"
                >
                  <CompletionActionEditor
                    value={completionAction}
                    onChange={setCompletionAction}
                    allowRunFile={telegram ? telegramFiles.length === 1 : lines.length === 1}
                  />
                </Field>}
              </div>
            </div>
          )}

          {error && <div className="inline-error">{error}</div>}
          {cloudSharePage && (error || cloudShareError) && (
            <button type="button" className="input-button compact" onClick={() => {
              void api.openExternalUrl(cloudSharePage).catch(() => setError("无法打开浏览器，请检查系统默认浏览器"));
            }}>
              <ExternalLink size={12} />
              打开官方分享页
            </button>
          )}
          </div>
        </div>

        <div className="new-task-sticky-footer">
          {showConflictOptions && (
            <div
              className="conflict-options"
              role="group"
              aria-label="冲突处理"
            >
              <div className="conflict-options-header">
                <AlertTriangle size={11} />
                <span>检测到与已有任务冲突，请选择处理方式：</span>
              </div>
              <div className="conflict-options-row">
                <button
                  type="button"
                  className="conflict-option"
                  onClick={() => {
                    const first =
                      activeConflicts[0] || precheck?.conflicts?.[0];
                    if (first) onLocateTask?.(first.existing_task_id);
                  }}
                  title="在主列表中选中已有任务"
                >
                  <ExternalLink size={11} />
                  <span>定位已有任务</span>
                </button>
                <button
                  type="button"
                  className="conflict-option"
                  disabled={busy}
                  onClick={confirmDuplicateRemoval}
                  title="删除已有的冲突任务与文件，并立即重新开始下载"
                >
                  <Download size={11} />
                  <span>删除并重新下载</span>
                </button>
                <button
                  type="button"
                  className="conflict-option"
                  disabled={busy}
                  onClick={handleRenameAndSubmit}
                  title="自动在文件名后增加时间戳后缀以避免冲突，并立即开始下载"
                >
                  <FileText size={11} />
                  <span>改文件名</span>
                </button>
                <button
                  type="button"
                  className="conflict-option secondary"
                  onClick={onClose}
                  title="关闭对话框，不创建任务"
                >
                  <X size={11} />
                  <span>跳过</span>
                </button>
              </div>
            </div>
          )}

          {hasDuplicates && duplicateResult && (
            <div
              className="conflict-options"
              role="group"
              aria-label="重复任务处理"
            >
              <div className="conflict-options-header">
                <AlertTriangle size={11} />
                <span>
                  检测到与已有任务重复（
                  {duplicateResult.matches
                    .map((m) => getDuplicateTypeLabel()[m.duplicate_type])
                    .join("、")}
                  ），请选择处理方式：
                </span>
              </div>
              <ul className="duplicate-match-list">
                {duplicateResult.matches.map((m) => (
                  <li
                    key={`${m.duplicate_type}-${m.existing_task_id}`}
                    className="duplicate-match-item"
                  >
                    <span className="duplicate-match-type">
                      {getDuplicateTypeLabel()[m.duplicate_type]}
                    </span>
                    <span
                      className="duplicate-match-label"
                      title={m.existing_task_label}
                    >
                      {m.existing_task_label}
                    </span>
                    <span className="duplicate-match-status">
                      （
                      {getStatusText()[m.existing_task_status as TaskStatus] ??
                        m.existing_task_status}
                      ）
                    </span>
                  </li>
                ))}
              </ul>
              <div className="conflict-options-row">
                <button
                  type="button"
                  className="conflict-option"
                  onClick={() => {
                    const first = duplicateResult.matches[0];
                    if (first) onLocateTask?.(first.existing_task_id);
                  }}
                  title="在主列表中选中已有任务"
                >
                  <ExternalLink size={11} />
                  <span>定位已有任务</span>
                </button>
                <button
                  type="button"
                  className="conflict-option"
                  disabled={busy}
                  onClick={confirmDuplicateRemoval}
                  title="删除已有的冲突任务与文件，并立即重新开始下载"
                >
                  <Download size={11} />
                  <span>删除并重新下载</span>
                </button>
                <button
                  type="button"
                  className="conflict-option"
                  disabled={busy}
                  onClick={handleRenameAndSubmit}
                  title="自动在文件名后增加时间戳后缀以避免冲突，并立即开始下载"
                >
                  <FileText size={11} />
                  <span>改文件名</span>
                </button>
                <button
                  type="button"
                  className="conflict-option secondary"
                  onClick={onClose}
                  title="关闭对话框，不创建任务"
                >
                  <X size={11} />
                  <span>跳过</span>
                </button>
              </div>
            </div>
          )}

          <div className="dialog-actions new-task-actions">
            <span className="new-task-footer-summary">
              {connections} 路并发 ·{" "}
              {policy === "rename"
                ? "重命名"
                : policy === "overwrite"
                ? "覆盖"
                : "跳过"}
              {precheck?.available_disk_bytes != null
                ? ` · 可用 ${formatBytes(precheck.available_disk_bytes)}`
                : ""}
            </span>
            <div className="new-task-footer-buttons">
              <button className="cancel-btn" onClick={onClose}>
                取消
              </button>
              <button
                className="primary confirm-btn"
                disabled={
                  busy ||
                  !lines.length ||
                  (telegram ? (
                    telegramCapture ? telegramCapture.phase !== "ready" : telegram.kind === "invalid" ||
                    (telegramSelection.files.length > 0 && telegramFiles.length === 0) ||
                    (telegram.kind === "history" && (
                      !telegramSelection.dateFrom || !telegramSelection.dateTo || telegramSelection.dateFrom > telegramSelection.dateTo ||
                      (!!telegramSelection.history && telegramSelection.messages.size === 0)
                    ))
                  ) : !enterpriseBaiduPage && (
                    hasConflicts || hasDuplicates || isGalleryWithoutSelection ||
                    selectionPending || missingSourceSelection || platformCompat?.level === "unsupported"
                  ))
                }
                title={
                  telegramAuthorizedUrl
                    ? "在 Telegram 官方窗口使用有权限的账号下载附件"
                    : enterpriseBaiduPage
                    ? "在百度网盘官方页面中选择要下载的文件"
                    : platformCompat?.level === "unsupported"
                    ? "该平台暂不支持下载，请使用浏览器原生下载"
                    : selectionPending
                    ? "正在读取文件列表"
                    : missingSourceSelection
                    ? "请先解析文件列表并勾选要下载的文件"
                    : hasConflicts || hasDuplicates
                    ? "存在冲突或重复，请先选择处理方式"
                    : isGalleryWithoutSelection
                    ? "请至少选择一个媒体文件"
                    : undefined
                }
                onClick={() => void submit()}
              >
                {busy ? (telegram ? "正在处理…" : "正在创建任务...") : telegram ? telegramButton : enterpriseBaiduPage ? "打开官方分享页" : "开始下载"}
              </button>
            </div>
          </div>
        </div>
      </div>
      {duplicateRemovalIds && (
        <ConfirmDialog
          title="删除已有任务及文件？"
          message={`将删除 ${duplicateRemovalIds.length} 个已列出的任务及其文件，然后创建新下载。`}
          confirmLabel="删除并重新下载"
          cancelLabel="取消"
          danger
          onCancel={() => setDuplicateRemovalIds(null)}
          onConfirm={() => {
            setDuplicateRemovalIds(null);
            void handleRedownloadDirectly(duplicateRemovalIds);
          }}
        />
      )}
      {diskConfirm && (
        <ConfirmDialog
          title={t("dialogs.diskShortTitle")}
          message={t("dialogs.diskShortMessage", {
            avail: formatBytes(precheck?.available_disk_bytes ?? 0),
            need: formatBytes(precheck?.required_disk_bytes ?? 0),
          })}
          confirmLabel={t("dialogs.diskShortConfirm")}
          cancelLabel={t("common.cancel")}
          danger
          onCancel={() => setDiskConfirm(null)}
          onConfirm={() => {
            const override = diskConfirm.override;
            setDiskConfirm(null);
            void performSubmit(override, true);
          }}
        />
      )}
    </Modal>
  );
}
