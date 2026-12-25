import { useMediaText } from "../media-text";
import { CustomSelect } from "../components/CustomSelect";
import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState, type CSSProperties, type RefObject } from "react";
import { Bookmark, Camera, Check, Copy, Download, ExternalLink, History, ListFilter, Minus, Plus, Repeat, Repeat1, Search, Shuffle, SkipForward, Upload, X } from "lucide-react";
import type { PlayerItem } from "./local-videos";
import { mediaFileFolder, taskMediaKey } from "../task-media-file";
import { bytes } from "../model";
import { ToggleSwitch } from "../components/ToggleSwitch";
import { formatPlayerTime, PLAYBACK_RATES, type PlaylistSortType, type PlayMode } from "../../../src/components/player/player-ui-model";
import { computeProgressPercent, isProgressCompleted } from "../../../src/components/player/playback-progress";
import { clampSkipSeconds, parseSkipDurationInput } from "../../../src/components/player/skip/SkipIntroOutroManager";
import type { SubtitleStyleConfig } from "../../../src/types";
import type { ResolvedSkipSettings, SkipIntroOutroConfig } from "../../../src/components/player/skip/SkipTypes";
import {
  filterPlayerQueue, groupNativeTracks, hasSwitchableNativeTracks,
  playModeLabel, type MobilePlaybackProgress, type MobileQueueLastPlayed, type MobileSubtitleTrack, type NativeMediaTrack,
} from "./player-storage";
import type { PopoverOrigin } from "./PlayerControls";
import { SubtitleAppearance } from "./SubtitleAppearance";

export type PlayerDrawer = "playlist" | "subtitle" | "skip" | "speed" | "actions" | null;
type ActiveDrawer = Exclude<PlayerDrawer, null>;

interface PopPlacement {
  style: CSSProperties;
  caretLeft?: number;
  fromRail: boolean;
}

const POP_CLASS: Record<ActiveDrawer, string> = {
  speed: "mpPopSpeed",
  subtitle: "mpPopSubtitle",
  skip: "mpPopSkip",
  playlist: "mpPopPlaylist",
  actions: "mpPopActions",
};

export function PlayerDrawers({
  drawer,
  origin = "dock",
  isLandscape = false,
  overlayRef,
  close,
  playlist,
  currentKey,
  progressMap = {},
  queueResumeHint = null,
  lastPlayedKey = "",
  onDismissResume,
  queueActions,
  onPickLocalVideos,
  pickingLocalVideos,
  playMode,
  onCyclePlayMode,
  onPickTask,
  playbackRate,
  onRateChange,
  subtitles,
  nativeTracks = [],
  onSelectNativeTrack,
  activeSubtitleId,
  subtitleOffset,
  onSelectSubtitle,
  onPickLocalSubtitle,
  pickingLocalSubtitle,
  onOffsetChange,
  subtitleAppearance,
  activeCue,
  onSubtitleAppearanceChange,
  skipConfig,
  resolvedSkip,
  currentTime = 0,
  duration = 0,
  onToast,
  onUpdateSkip,
  onCapture,
  onCopyFrame,
  onExport,
  onOpenExternal,
}: {
  drawer: PlayerDrawer;
  origin?: PopoverOrigin;
  isLandscape?: boolean;
  overlayRef?: RefObject<HTMLDivElement | null>;
  onSwitchDrawer?: (next: ActiveDrawer) => void;
  close: () => void;
  playlist: PlayerItem[];
  currentKey: string;
  progressMap?: Record<string, MobilePlaybackProgress>;
  queueResumeHint?: MobileQueueLastPlayed | null;
  lastPlayedKey?: string;
  onDismissResume?: () => void;
  queueActions?: { remove: (key: string) => void; keepCurrent: () => void; restore?: () => void };
  onPickLocalVideos?: () => void;
  pickingLocalVideos?: boolean;
  playMode?: PlayMode;
  onCyclePlayMode?: () => void;
  onPickTask: (task: PlayerItem) => void;
  playbackRate: number;
  onRateChange: (rate: number) => void;
  subtitles: MobileSubtitleTrack[];
  nativeTracks?: NativeMediaTrack[];
  onSelectNativeTrack?: (track: NativeMediaTrack) => void;
  activeSubtitleId: string;
  subtitleOffset: number;
  onSelectSubtitle: (track: MobileSubtitleTrack | null) => void;
  onPickLocalSubtitle: () => void;
  pickingLocalSubtitle: boolean;
  onOffsetChange: (offset: number) => void;
  subtitleAppearance: SubtitleStyleConfig;
  activeCue: string;
  onSubtitleAppearanceChange: (value: SubtitleStyleConfig) => void;
  skipConfig: SkipIntroOutroConfig;
  resolvedSkip: ResolvedSkipSettings;
  currentTime?: number;
  duration?: number;
  onToast?: (msg: string) => void;
  onUpdateSkip: (next: SkipIntroOutroConfig) => void;
  onCapture?: () => void;
  onCopyFrame?: () => void;
  onExport?: () => void;
  onOpenExternal?: () => void;
}) {
  const viewText = useMediaText();
  const [queueSearch, setQueueSearch] = useState("");
  const [queueSort, setQueueSort] = useState<PlaylistSortType>("default");
  const [queueFilterOpen, setQueueFilterOpen] = useState(false);
  const [subtitleTab, setSubtitleTab] = useState<"tracks" | "style">("tracks");
  const effectiveIntro = skipConfig.enabled ? resolvedSkip.introSeconds : skipConfig.defaultIntroSeconds;
  const effectiveOutro = skipConfig.enabled ? resolvedSkip.outroSeconds : skipConfig.defaultOutroSeconds;
  const [introDraft, setIntroDraft] = useState(String(effectiveIntro));
  const [outroDraft, setOutroDraft] = useState(String(effectiveOutro));
  const visibleQueue = useMemo(() => filterPlayerQueue(playlist, queueSearch, queueSort), [playlist, queueSearch, queueSort]);
  const popRef = useRef<HTMLDivElement>(null);
  const [placement, setPlacement] = useState<PopPlacement>({ style: {}, fromRail: false });

  useEffect(() => {
    setIntroDraft(String(effectiveIntro));
  }, [effectiveIntro]);

  useEffect(() => {
    setOutroDraft(String(effectiveOutro));
  }, [effectiveOutro]);

  const updatePlacement = useCallback(() => {
    if (!drawer) return;
    const overlay = overlayRef?.current;
    const pop = popRef.current;
    if (!overlay || !pop) return;
    const oRect = overlay.getBoundingClientRect();
    if (!oRect.width) return;

    if (drawer === "actions") {
      setPlacement({ style: { top: 48, right: 10, bottom: "auto", left: "auto" }, fromRail: false });
      return;
    }

    if (drawer === "playlist" && isLandscape) {
      const dock = overlay.querySelector(".mpDock");
      const dockBottom = dock
        ? Math.max(72, Math.round(oRect.bottom - dock.getBoundingClientRect().top + 8))
        : 88;
      setPlacement({
        style: { top: 10, right: 10, bottom: dockBottom, left: "auto" },
        fromRail: true,
      });
      return;
    }

    if (origin === "rail" && oRect.width >= 460) {
      setPlacement({
        style: { right: 56, left: "auto", bottom: isLandscape ? 88 : 124 },
        fromRail: true,
      });
      return;
    }

    const dock = overlay.querySelector(".mpDock");
    const dockBottom = dock
      ? Math.max(72, Math.round(oRect.bottom - dock.getBoundingClientRect().top + 8))
      : (isLandscape ? 88 : 124);
    const popW = pop.offsetWidth || Math.min(340, oRect.width - 16);
    const rightMargin = oRect.width >= 460 ? 58 : 8;
    const trigger = overlay.querySelector<HTMLElement>(`[data-mp-trigger="${drawer}"]`);
    if (trigger) {
      const tRect = trigger.getBoundingClientRect();
      const btnCenterX = tRect.left - oRect.left + tRect.width / 2;
      const maxLeft = Math.max(8, oRect.width - popW - rightMargin);
      const popLeft = Math.round(Math.max(8, Math.min(maxLeft, btnCenterX - popW / 2)));
      const caretLeft = Math.round(Math.max(14, Math.min(popW - 14, btnCenterX - popLeft)));
      setPlacement({
        style: { left: popLeft, right: "auto", bottom: dockBottom },
        caretLeft,
        fromRail: false,
      });
      return;
    }

    const fallbackLeft = Math.round(Math.max(8, (oRect.width - popW) / 2));
    setPlacement({ style: { left: fallbackLeft, right: "auto", bottom: dockBottom }, fromRail: false });
  }, [drawer, isLandscape, origin, overlayRef]);

  useLayoutEffect(() => {
    if (drawer === "subtitle") setSubtitleTab("tracks");
    if (drawer === "playlist") setQueueFilterOpen(Boolean(queueSearch) || queueSort !== "default");
  }, [drawer]);

  useLayoutEffect(() => {
    if (!drawer) return;
    updatePlacement();
    window.addEventListener("resize", updatePlacement);
    const vv = window.visualViewport;
    vv?.addEventListener("resize", updatePlacement);
    return () => {
      window.removeEventListener("resize", updatePlacement);
      vv?.removeEventListener("resize", updatePlacement);
    };
  }, [drawer, updatePlacement, playlist.length, subtitleTab, queueFilterOpen]);

  useLayoutEffect(() => {
    if (drawer !== "playlist") return;
    const centerActive = () => {
      const active = popRef.current?.querySelector<HTMLElement>(".mpQueueItem.active")
        ?? overlayRef?.current?.querySelector<HTMLElement>(".mpQueueItem.active");
      const scroller = popRef.current?.querySelector<HTMLElement>(".mpDrawerBody");
      if (active && scroller && scroller.clientHeight > 0) {
        const sRect = scroller.getBoundingClientRect();
        const aRect = active.getBoundingClientRect();
        const target = scroller.scrollTop + (aRect.top - sRect.top) - (scroller.clientHeight - aRect.height) / 2;
        scroller.scrollTop = Math.max(0, Math.min(scroller.scrollHeight - scroller.clientHeight, Math.round(target)));
      } else {
        active?.scrollIntoView({ block: "center" });
      }
    };
    centerActive();
    const raf = window.requestAnimationFrame(centerActive);
    return () => window.cancelAnimationFrame(raf);
  }, [drawer, currentKey, overlayRef, visibleQueue.length]);

  if (!drawer) return null;

  const titles: Record<ActiveDrawer, string> = {
    playlist: viewText("drawer.playlistTitle", { count: playlist.length }),
    subtitle: viewText("drawer.subtitleSettings"),
    skip: viewText("drawer.skipSettings"),
    speed: viewText("player.speed"),
    actions: viewText("drawer.actions"),
  };

  function updateSeriesSkip(introSeconds: number, outroSeconds: number) {
    const safeIntro = clampSkipSeconds(introSeconds);
    const safeOutro = clampSkipSeconds(outroSeconds);
    onUpdateSkip({
      ...skipConfig,
      enabled: true,
      autoDetect: resolvedSkip.source === "chapter" ? false : skipConfig.autoDetect,
      defaultIntroSeconds: safeIntro,
      defaultOutroSeconds: safeOutro,
      seriesSettings: {
        ...skipConfig.seriesSettings,
        [resolvedSkip.seriesKey]: {
          introSeconds: safeIntro,
          outroSeconds: safeOutro,
          updatedAt: Date.now(),
        },
      },
    });
  }

  function commitSkipDraft(kind: "intro" | "outro", raw: string) {
    const parsed = parseSkipDurationInput(raw);
    const fallback = kind === "intro" ? effectiveIntro : effectiveOutro;
    if (parsed === null) {
      if (kind === "intro") setIntroDraft(String(fallback));
      else setOutroDraft(String(fallback));
      onToast?.(viewText("drawer.skipInputInvalid"));
      return;
    }
    if (kind === "intro") {
      setIntroDraft(String(parsed));
      updateSeriesSkip(parsed, effectiveOutro);
    } else {
      setOutroDraft(String(parsed));
      updateSeriesSkip(effectiveIntro, parsed);
    }
  }

  function markCurrentPosition(kind: "intro" | "outro") {
    if (kind === "intro") {
      if (currentTime <= 0 || (duration > 0 && currentTime > duration * 0.5)) {
        onToast?.(viewText("drawer.introMarkInvalid"));
        return;
      }
      const secs = clampSkipSeconds(currentTime);
      updateSeriesSkip(secs, effectiveOutro);
      onToast?.(viewText("drawer.introMarked", { time: formatPlayerTime(secs) }));
      return;
    }
    if (duration <= 0 || currentTime < duration * 0.5) {
      onToast?.(viewText("drawer.outroMarkInvalid"));
      return;
    }
    const secs = clampSkipSeconds(duration - currentTime);
    updateSeriesSkip(effectiveIntro, secs);
    onToast?.(viewText("drawer.outroMarked", { time: formatPlayerTime(secs) }));
  }

  const activeRateIndex = Math.max(0, PLAYBACK_RATES.findIndex(r => Math.abs(playbackRate - r) < 0.01));
  const isDefaultRate = Math.abs(playbackRate - 1) < 0.01;
  const isPlaylistSide = drawer === "playlist" && isLandscape;
  const drawerCls = `mpDrawer ${POP_CLASS[drawer]}${isPlaylistSide ? " mpPopSideSheet" : ""}${placement.fromRail ? " mpPopFromRail" : ""}${drawer === "actions" ? " mpPopFromTop" : ""}`;

  return (
    <div className="mpDrawerMask" role="dialog" aria-label={titles[drawer]} onClick={close}>
      <div ref={popRef} className={drawerCls} style={placement.style} onClick={event => event.stopPropagation()}>
        {drawer !== "actions" && <div className="mpDrawerHead">
          {drawer === "speed" ? (
            <>
              <div className="mpSpeedHeadLeft">
                <strong>{titles.speed}</strong>
                {!isDefaultRate && (
                  <button
                    type="button"
                    className="mpSpeedResetBtn"
                    onClick={() => {
                      onRateChange(1);
                      close();
                    }}
                  >
                    1.0x
                  </button>
                )}
              </div>
              <div className="mpSpeedHeadRight">
                {playMode && onCyclePlayMode && (
                  <button type="button" className="mpSpeedModeBtn" onClick={onCyclePlayMode}>
                    {playMode === "single" ? <Repeat1 size={12} aria-hidden="true" /> : playMode === "shuffle" ? <Shuffle size={12} aria-hidden="true" /> : <Repeat size={12} aria-hidden="true" />}
                    <span>{playModeLabel(playMode, viewText)}</span>
                  </button>
                )}
                <button type="button" className="mpBtn" aria-label={viewText("drawer.close")} onClick={close}><X size={13} /></button>
              </div>
            </>
          ) : drawer === "subtitle" ? (
            <>
              <div
                className="mpSubTabs"
                role="tablist"
                aria-label={titles.subtitle}
                style={{ "--mp-sub-tab": subtitleTab === "style" ? 1 : 0 } as CSSProperties}
              >
                <span className="mpSubTabThumb" aria-hidden="true" />
                <button
                  type="button"
                  role="tab"
                  className={`mpSubTab${subtitleTab === "tracks" ? " isActive" : ""}`}
                  aria-selected={subtitleTab === "tracks"}
                  onClick={() => setSubtitleTab("tracks")}
                >
                  {viewText("drawer.subTabTracks")}
                </button>
                <button
                  type="button"
                  role="tab"
                  className={`mpSubTab${subtitleTab === "style" ? " isActive" : ""}`}
                  aria-selected={subtitleTab === "style"}
                  onClick={() => setSubtitleTab("style")}
                >
                  {viewText("drawer.subTabStyle")}
                </button>
              </div>
              <button type="button" className="mpBtn" aria-label={viewText("drawer.close")} onClick={close}><X size={13} /></button>
            </>
          ) : drawer === "skip" ? (
            <>
              <div className="mpSkipHeadLeft">
                <strong title={resolvedSkip.sourceLabel}>{viewText("drawer.skipShort")}</strong>
                <ToggleSwitch
                  checked={skipConfig.enabled}
                  ariaLabel={viewText("drawer.skipEnable")}
                  className="mpSkipMiniSwitch"
                  onChange={checked => onUpdateSkip({ ...skipConfig, enabled: checked })}
                />
              </div>
              <div className="mpSkipHeadRight">
                <button
                  type="button"
                  className={`mpSkipNextBtn${skipConfig.autoPlayNextOnOutro ? " isOn" : ""}`}
                  aria-label={viewText("drawer.autoNext")}
                  aria-pressed={skipConfig.autoPlayNextOnOutro}
                  disabled={!skipConfig.enabled}
                  onClick={() => onUpdateSkip({ ...skipConfig, autoPlayNextOnOutro: !skipConfig.autoPlayNextOnOutro })}
                >
                  <SkipForward size={11} aria-hidden="true" />
                  <span>{viewText("drawer.autoNextShort")}</span>
                </button>
                <button type="button" className="mpBtn" aria-label={viewText("drawer.close")} onClick={close}><X size={13} /></button>
              </div>
            </>
          ) : drawer === "playlist" ? (
            <>
              <div className="mpQueueHeadLeft">
                <strong>{viewText("drawer.playlistTab")}</strong>
                <span className="mpQueueCount" role="status" aria-live="polite">{playlist.length}</span>
              </div>
              <div className="mpQueueHeadRight">
                {onPickLocalVideos && (
                  <button
                    type="button"
                    className="mpQueueIconBtn isAccent"
                    aria-label={viewText("drawer.addVideos")}
                    title={pickingLocalVideos ? viewText("drawer.pickingVideos") : viewText("drawer.addVideos")}
                    disabled={pickingLocalVideos}
                    onClick={onPickLocalVideos}
                  >
                    <Plus size={13} aria-hidden="true" />
                  </button>
                )}
                <button
                  type="button"
                  className={`mpQueueIconBtn${queueFilterOpen || queueSearch || queueSort !== "default" ? " isActive" : ""}`}
                  aria-label={viewText("drawer.searchAndSort")}
                  aria-pressed={queueFilterOpen}
                  title={viewText("drawer.searchAndSort")}
                  onClick={() => setQueueFilterOpen(open => !open)}
                >
                  <Search size={12.5} aria-hidden="true" />
                </button>
                {queueActions && (
                  <button
                    type="button"
                    className="mpQueueIconBtn"
                    aria-label={viewText("drawer.keepCurrent")}
                    title={viewText("drawer.keepCurrent")}
                    disabled={playlist.length <= 1}
                    onClick={queueActions.keepCurrent}
                  >
                    <ListFilter size={12.5} aria-hidden="true" />
                  </button>
                )}
                {queueActions?.restore && (
                  <button
                    type="button"
                    className="mpQueueRestoreBtn"
                    aria-label={viewText("drawer.restoreQueue")}
                    onClick={queueActions.restore}
                  >
                    {viewText("drawer.restoreShort")}
                  </button>
                )}
                <button type="button" className="mpBtn" aria-label={viewText("drawer.close")} onClick={close}><X size={13} /></button>
              </div>
            </>
          ) : (
            <>
              <strong>{titles[drawer]}</strong>
              <button type="button" className="mpBtn" aria-label={viewText("drawer.close")} onClick={close}><X size={14} /></button>
            </>
          )}
        </div>}

        <div className="mpDrawerBody">
          {drawer === "actions" && (
            <div className="mpActionList" role="menu" aria-label={titles.actions}>
              {onCapture && <button type="button" role="menuitem" onClick={onCapture}><Camera size={14} aria-hidden="true" /><span>{viewText("drawer.saveFrame")}</span></button>}
              {onCopyFrame && <button type="button" role="menuitem" onClick={onCopyFrame}><Copy size={14} aria-hidden="true" /><span>{viewText("drawer.copyFrame")}</span></button>}
              {(onCapture || onCopyFrame) && (onExport || onOpenExternal) && <span className="mpActionSep" aria-hidden="true" />}
              {onExport && <button type="button" role="menuitem" onClick={onExport}><Download size={14} aria-hidden="true" /><span>{viewText("drawer.export")}</span></button>}
              {onOpenExternal && <button type="button" role="menuitem" onClick={onOpenExternal}><ExternalLink size={14} aria-hidden="true" /><span>{viewText("drawer.openExternal")}</span></button>}
            </div>
          )}
          {drawer === "playlist" && <>
            {queueResumeHint && (() => {
              const targetItem = playlist.find(it => taskMediaKey(it.id, it.fileRelative) === queueResumeHint.key);
              if (!targetItem) return null;
              const liveSaved = progressMap[queueResumeHint.key] ?? queueResumeHint;
              const detail = liveSaved.completed
                ? viewText("drawer.watched")
                : liveSaved.duration > 0
                  ? `${Math.max(1, liveSaved.percent)}% · ${formatPlayerTime(liveSaved.time)}`
                  : liveSaved.time > 0
                    ? formatPlayerTime(liveSaved.time)
                    : "";
              return (
                <div className="mpQueueResumeCard" role="region" aria-label={viewText("drawer.lastPlayed")}>
                  <button
                    type="button"
                    className="mpQueueResumeMain"
                    onClick={() => { onPickTask(targetItem); close(); }}
                  >
                    <History size={12.5} aria-hidden="true" />
                    <div className="mpQueueResumeInfo">
                      <strong>{viewText("drawer.lastPlayed")} · {targetItem.file_name}</strong>
                      {detail && <small>{detail}</small>}
                    </div>
                    <em className="mpQueueResumeBtn">{viewText("drawer.continueShort")}</em>
                  </button>
                  {onDismissResume && (
                    <button
                      type="button"
                      className="mpQueueResumeDismiss"
                      aria-label={viewText("drawer.close")}
                      onClick={onDismissResume}
                    >
                      <X size={11.5} aria-hidden="true" />
                    </button>
                  )}
                </div>
              );
            })()}
            {queueFilterOpen && (
              <div className="mpQueueFilters">
                <div className="mpQueueSearchBox">
                  <Search size={11.5} aria-hidden="true" />
                  <input
                    type="search"
                    aria-label={viewText("drawer.searchQueue")}
                    placeholder={viewText("drawer.searchShort")}
                    value={queueSearch}
                    onChange={event => setQueueSearch(event.currentTarget.value)}
                  />
                </div>
                <CustomSelect
                  tone="dark"
                  ariaLabel={viewText("drawer.sort")}
                  value={queueSort}
                  onChange={next => setQueueSort(next as PlaylistSortType)}
                  options={[
                    { value: "default", label: viewText("drawer.sortDefault") },
                    { value: "name-asc", label: viewText("drawer.nameAscending") },
                    { value: "name-desc", label: viewText("drawer.nameDescending") },
                    { value: "size-asc", label: viewText("drawer.sizeAscending") },
                    { value: "size-desc", label: viewText("drawer.sizeDescending") },
                  ]}
                />
              </div>
            )}
            {visibleQueue.length === 0 ? (
              <p className="mpQueueEmpty" role="status">{viewText("drawer.noQueueMatches")}</p>
            ) : (
              <div className="mpQueueList">
                {visibleQueue.map((item, idx) => {
                  const key = taskMediaKey(item.id, item.fileRelative);
                  const current = key === currentKey;
                  const isLast = !current && Boolean(lastPlayedKey) && key === lastPlayedKey;
                  const size = item.total_bytes || item.downloaded_bytes;
                  const folder = mediaFileFolder(item.fileRelative);
                  const saved = progressMap[key];
                  let progressPct = 0;
                  let progressLabel = "";
                  let completed = false;
                  if (current && duration > 0) {
                    completed = isProgressCompleted(currentTime, duration);
                    progressPct = computeProgressPercent(currentTime, duration, completed);
                    progressLabel = completed
                      ? viewText("drawer.watched")
                      : currentTime > 0
                        ? `${Math.max(1, progressPct)}% · ${formatPlayerTime(currentTime)}`
                        : "";
                  } else if (saved) {
                    completed = saved.completed;
                    progressPct = saved.completed ? 100 : saved.percent;
                    progressLabel = saved.completed
                      ? viewText("drawer.watched")
                      : saved.duration > 0
                        ? `${Math.max(1, saved.percent)}% · ${formatPlayerTime(saved.time)}`
                        : saved.time > 0
                          ? formatPlayerTime(saved.time)
                          : "";
                  }
                  const metaLine = [folder, size > 0 ? bytes(size) : ""].filter(Boolean).join(" · ");
                  const showBar = (current && duration > 0) || completed || progressPct > 0;
                  return (
                    <div className={`mpQueueRow${current ? " isCurrent" : ""}${completed && !current ? " isWatched" : ""}`} key={key}>
                      <button
                        type="button"
                        className={`mpQueueItem${current ? " active" : ""}`}
                        aria-current={current ? "true" : undefined}
                        title={item.fileRelative || item.file_name}
                        onClick={() => { onPickTask(item); close(); }}
                      >
                        <span className="mpQueueIndex" aria-hidden="true">{String(idx + 1).padStart(2, "0")}</span>
                        <div className="mpQueueText">
                          <span>{item.file_name}</span>
                          {(metaLine || progressLabel) && (
                            <div className="mpQueueSubRow">
                              {metaLine && <small>{metaLine}</small>}
                              {progressLabel && (
                                <small className={`mpQueueProgressText${current ? " isCurrent" : ""}${completed ? " isCompleted" : ""}`}>
                                  {completed && <Check size={9.5} strokeWidth={2.6} aria-hidden="true" />}
                                  {progressLabel}
                                </small>
                              )}
                            </div>
                          )}
                          {showBar && (
                            <div className="mpQueueProgressTrack" aria-hidden="true">
                              <div
                                className={`mpQueueProgressFill${current ? " isCurrent" : ""}${completed ? " isCompleted" : ""}`}
                                style={{ width: `${Math.max(0, Math.min(100, progressPct))}%` }}
                              />
                            </div>
                          )}
                        </div>
                        {current ? (
                          <small className="mpQueueNow">{viewText("drawer.nowPlaying")}</small>
                        ) : isLast ? (
                          <small className="mpQueueLastTag">{viewText("drawer.lastPlayedShort")}</small>
                        ) : null}
                      </button>
                      {queueActions && !current && (
                        <button
                          type="button"
                          className="mpQueueRemove"
                          aria-label={viewText("drawer.removeNamed", { name: item.fileRelative || item.file_name })}
                          onClick={() => queueActions.remove(key)}
                        >
                          <Minus size={14} aria-hidden="true" />
                        </button>
                      )}
                    </div>
                  );
                })}
              </div>
            )}
          </>}

          {drawer === "speed" && (
            <div
              className="mpSpeedRail"
              role="group"
              aria-label={viewText("player.speed")}
              style={{ "--mp-speed-idx": activeRateIndex } as CSSProperties}
            >
              <span className="mpSpeedThumb" aria-hidden="true" />
              {PLAYBACK_RATES.map(rate => (
                <button
                  key={rate}
                  type="button"
                  className="mpChip mpSpeedStop"
                  aria-pressed={Math.abs(playbackRate - rate) < 0.01}
                  aria-label={rate === 1 ? viewText("drawer.normalSpeed") : `${rate}x`}
                  onClick={() => { onRateChange(rate); close(); }}
                >
                  {rate === 1 ? "1.0x" : `${rate}x`}
                </button>
              ))}
            </div>
          )}

          {drawer === "subtitle" && (() => {
            const grouped = groupNativeTracks(nativeTracks);
            const showNativeTracks = hasSwitchableNativeTracks(nativeTracks);
            const formattedOffset = `${subtitleOffset >= 0 ? "+" : ""}${subtitleOffset.toFixed(1)}s`;
            if (subtitleTab === "style") {
              return (
                <div className="mpSubPane" role="tabpanel">
                  <SubtitleAppearance value={subtitleAppearance} cue={activeCue} onChange={onSubtitleAppearanceChange} />
                </div>
              );
            }
            return (
              <div className="mpSubPane" role="tabpanel">
                {showNativeTracks && (
                  <div className="mpTrackSection" role="region" aria-label={viewText("drawer.tracks")}>
                    {grouped.audio.length > 0 && <>
                      <span className="mpTrackLabel">{viewText("drawer.audioTracks")}</span>
                      <div className="mpChipRow">
                        {grouped.audio.map(track => (
                          <button
                            key={`audio-${track.index}`}
                            type="button"
                            className="mpChip"
                            aria-pressed={track.selected}
                            onClick={() => onSelectNativeTrack?.(track)}
                          >
                            {track.label}
                          </button>
                        ))}
                      </div>
                    </>}
                    {grouped.subtitle.length > 0 && <>
                      <span className="mpTrackLabel">{viewText("drawer.embeddedSubs")}</span>
                      <div className="mpChipRow">
                        {grouped.subtitle.map(track => (
                          <button
                            key={`sub-${track.index}`}
                            type="button"
                            className="mpChip"
                            aria-pressed={track.selected}
                            onClick={() => onSelectNativeTrack?.(track)}
                          >
                            {track.label}
                          </button>
                        ))}
                      </div>
                    </>}
                  </div>
                )}
                <div className="mpChipRow" role="group" aria-label={viewText("drawer.externalSubs")}>
                  <button
                    type="button"
                    className="mpChip"
                    aria-label={viewText("drawer.subsOff")}
                    aria-pressed={!activeSubtitleId}
                    onClick={() => onSelectSubtitle(null)}
                  >
                    {viewText("drawer.subsOffShort")}
                  </button>
                  {subtitles.map(track => (
                    <button
                      key={track.id}
                      type="button"
                      className="mpChip"
                      aria-pressed={activeSubtitleId === track.id}
                      onClick={() => onSelectSubtitle(track)}
                    >
                      {track.name}
                    </button>
                  ))}
                  <button
                    type="button"
                    className="mpChip mpSubImportPill"
                    aria-label={viewText("drawer.importSubs")}
                    title={viewText("drawer.importSubs")}
                    disabled={pickingLocalSubtitle}
                    onClick={onPickLocalSubtitle}
                  >
                    <Upload size={11} aria-hidden="true" />
                    <span>{viewText(pickingLocalSubtitle ? "drawer.pickingSubs" : "drawer.importShort")}</span>
                  </button>
                </div>
                <div className="mpSkipField mpSubOffsetRow">
                  <span className="mpSubOffsetLabel">
                    {viewText("drawer.timeOffsetShort")}
                    <strong className={`mpSubOffsetVal${Math.abs(subtitleOffset) > 0.01 ? " isNonZero" : ""}`}>{formattedOffset}</strong>
                  </span>
                  <div className="mpControlGroup mpOffsetGroup">
                    <button type="button" className="mpChip" onClick={() => onOffsetChange(Number((subtitleOffset - 0.5).toFixed(1)))}>-0.5s</button>
                    <button type="button" className="mpChip" onClick={() => onOffsetChange(0)}>{viewText("drawer.reset")}</button>
                    <button type="button" className="mpChip" onClick={() => onOffsetChange(Number((subtitleOffset + 0.5).toFixed(1)))}>+0.5s</button>
                  </div>
                </div>
              </div>
            );
          })()}

          {drawer === "skip" && (
            <div className={`mpSkipRail${skipConfig.enabled ? "" : " isDisabled"}`}>
              <div className="mpSkipRow">
                <span className="mpSkipCellLabel">{viewText("drawer.introShort")}</span>
                <div className="mpSkipStepper">
                  <button
                    type="button"
                    className="mpSkipStepBtn"
                    aria-label={viewText("drawer.decrease5s")}
                    disabled={!skipConfig.enabled}
                    onClick={() => updateSeriesSkip(effectiveIntro - 5, effectiveOutro)}
                  >
                    -5
                  </button>
                  <label className="mpSkipCellInput">
                    <input
                      type="text"
                      inputMode="numeric"
                      aria-label={viewText("drawer.introSeconds")}
                      value={introDraft}
                      disabled={!skipConfig.enabled}
                      onChange={event => setIntroDraft(event.target.value)}
                      onFocus={event => event.currentTarget.select()}
                      onBlur={() => commitSkipDraft("intro", introDraft)}
                      onKeyDown={event => {
                        if (event.key === "Enter") {
                          event.preventDefault();
                          commitSkipDraft("intro", introDraft);
                          event.currentTarget.blur();
                        }
                      }}
                    />
                    <span className="mpSkipUnit" aria-hidden="true">s</span>
                  </label>
                  <button
                    type="button"
                    className="mpSkipStepBtn"
                    aria-label={viewText("drawer.increase5s")}
                    disabled={!skipConfig.enabled}
                    onClick={() => updateSeriesSkip(effectiveIntro + 5, effectiveOutro)}
                  >
                    +5
                  </button>
                </div>
                <button
                  type="button"
                  className="mpSkipMarkBtn"
                  aria-label={viewText("drawer.markIntro")}
                  disabled={!skipConfig.enabled || duration <= 0}
                  onClick={() => markCurrentPosition("intro")}
                >
                  <Bookmark size={10} aria-hidden="true" />
                  <span>{viewText("drawer.markCurrent")}</span>
                </button>
              </div>
              <div className="mpSkipRow">
                <span className="mpSkipCellLabel">{viewText("drawer.outroShort")}</span>
                <div className="mpSkipStepper">
                  <button
                    type="button"
                    className="mpSkipStepBtn"
                    aria-label={viewText("drawer.decrease5s")}
                    disabled={!skipConfig.enabled}
                    onClick={() => updateSeriesSkip(effectiveIntro, effectiveOutro - 5)}
                  >
                    -5
                  </button>
                  <label className="mpSkipCellInput">
                    <input
                      type="text"
                      inputMode="numeric"
                      aria-label={viewText("drawer.outroSeconds")}
                      value={outroDraft}
                      disabled={!skipConfig.enabled}
                      onChange={event => setOutroDraft(event.target.value)}
                      onFocus={event => event.currentTarget.select()}
                      onBlur={() => commitSkipDraft("outro", outroDraft)}
                      onKeyDown={event => {
                        if (event.key === "Enter") {
                          event.preventDefault();
                          commitSkipDraft("outro", outroDraft);
                          event.currentTarget.blur();
                        }
                      }}
                    />
                    <span className="mpSkipUnit" aria-hidden="true">s</span>
                  </label>
                  <button
                    type="button"
                    className="mpSkipStepBtn"
                    aria-label={viewText("drawer.increase5s")}
                    disabled={!skipConfig.enabled}
                    onClick={() => updateSeriesSkip(effectiveIntro, effectiveOutro + 5)}
                  >
                    +5
                  </button>
                </div>
                <button
                  type="button"
                  className="mpSkipMarkBtn"
                  aria-label={viewText("drawer.markOutro")}
                  disabled={!skipConfig.enabled || duration <= 0}
                  onClick={() => markCurrentPosition("outro")}
                >
                  <Bookmark size={10} aria-hidden="true" />
                  <span>{viewText("drawer.markCurrent")}</span>
                </button>
              </div>
            </div>
          )}
        </div>
        {drawer !== "actions" && !isPlaylistSide && (placement.fromRail || placement.caretLeft !== undefined) && (
          <span
            className="mpPopCaret"
            aria-hidden="true"
            style={placement.fromRail ? undefined : { left: `${placement.caretLeft}px` }}
          />
        )}
      </div>
    </div>
  );
}
