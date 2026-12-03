import { useMediaText } from "../media-text";
import { useCallback, useLayoutEffect, useMemo, useRef, useState, type CSSProperties, type RefObject } from "react";
import { Camera, Copy, Download, ExternalLink, FolderOpen, Minus, Repeat, Repeat1, Shuffle, Upload, X } from "lucide-react";
import type { PlayerItem } from "./local-videos";
import { mediaFileFolder, taskMediaKey } from "../task-media-file";
import { bytes } from "../model";
import { ToggleSwitch } from "../components/ToggleSwitch";
import { PLAYBACK_RATES, type PlaylistSortType, type PlayMode } from "../../../src/components/player/player-ui-model";
import type { SubtitleStyleConfig } from "../../../src/types";
import type { ResolvedSkipSettings, SkipIntroOutroConfig } from "../../../src/components/player/skip/SkipTypes";
import {
  filterPlayerQueue, groupNativeTracks, hasSwitchableNativeTracks,
  playModeLabel, type MobileSubtitleTrack, type NativeMediaTrack,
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
  onUpdateSkip: (next: SkipIntroOutroConfig) => void;
  onCapture?: () => void;
  onCopyFrame?: () => void;
  onExport?: () => void;
  onOpenExternal?: () => void;
}) {
  const viewText = useMediaText();
  const [queueSearch, setQueueSearch] = useState("");
  const [queueSort, setQueueSort] = useState<PlaylistSortType>("default");
  const visibleQueue = useMemo(() => filterPlayerQueue(playlist, queueSearch, queueSort), [playlist, queueSearch, queueSort]);
  const popRef = useRef<HTMLDivElement>(null);
  const [placement, setPlacement] = useState<PopPlacement>({ style: {}, fromRail: false });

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
    if (!drawer) return;
    updatePlacement();
    window.addEventListener("resize", updatePlacement);
    return () => window.removeEventListener("resize", updatePlacement);
  }, [drawer, updatePlacement, playlist.length]);

  if (!drawer) return null;

  const titles: Record<ActiveDrawer, string> = {
    playlist: viewText("drawer.playlistTitle", { count: playlist.length }),
    subtitle: viewText("drawer.subtitleSettings"),
    skip: viewText("drawer.skipSettings"),
    speed: viewText("player.speed"),
    actions: viewText("drawer.actions"),
  };

  function updateSeriesSkip(introSeconds: number, outroSeconds: number) {
    const safeIntro = Math.max(0, Math.min(600, Math.round(introSeconds || 0)));
    const safeOutro = Math.max(0, Math.min(600, Math.round(outroSeconds || 0)));
    onUpdateSkip({
      ...skipConfig,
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

  const drawerCls = `mpDrawer ${POP_CLASS[drawer]}${placement.fromRail ? " mpPopFromRail" : ""}${drawer === "actions" ? " mpPopFromTop" : ""}`;

  return (
    <div className="mpDrawerMask" role="dialog" aria-label={titles[drawer]} onClick={close}>
      <div ref={popRef} className={drawerCls} style={placement.style} onClick={event => event.stopPropagation()}>
        <div className="mpDrawerHead">
          <strong>{titles[drawer]}</strong>
          <button type="button" className="mpBtn" aria-label={viewText("drawer.close")} onClick={close}><X size={16} /></button>
        </div>

        <div className="mpDrawerBody">
          {drawer === "actions" && <div className="mpActionList">
            {onCapture && <button type="button" onClick={onCapture}><Camera size={18} />{viewText("drawer.saveFrame")}</button>}
            {onCopyFrame && <button type="button" onClick={onCopyFrame}><Copy size={18} />{viewText("drawer.copyFrame")}</button>}
            {onExport && <button type="button" onClick={onExport}><Download size={18} />{viewText("drawer.export")}</button>}
            {onOpenExternal && <button type="button" onClick={onOpenExternal}><ExternalLink size={18} />{viewText("drawer.openExternal")}</button>}
          </div>}
          {drawer === "playlist" && <>
            {onPickLocalVideos && <button type="button" className="mpChip" disabled={pickingLocalVideos} onClick={onPickLocalVideos}>
              <FolderOpen size={15} />{pickingLocalVideos ? viewText("drawer.pickingVideos") : viewText("drawer.addVideos")}
            </button>}
            <div className="mpQueueFilters">
              <label>{viewText("drawer.searchQueue")}<input type="search" placeholder={viewText("drawer.searchQueueHint")} value={queueSearch}
                onChange={event => setQueueSearch(event.currentTarget.value)} /></label>
              <label>{viewText("drawer.sort")}<select value={queueSort} onChange={event => setQueueSort(event.currentTarget.value as PlaylistSortType)}>
                <option value="default">{viewText("drawer.sortDefault")}</option>
                <option value="name-asc">{viewText("drawer.nameAscending")}</option><option value="name-desc">{viewText("drawer.nameDescending")}</option>
                <option value="size-asc">{viewText("drawer.sizeAscending")}</option><option value="size-desc">{viewText("drawer.sizeDescending")}</option>
              </select></label>
            </div>
            {queueActions && <div className="mpQueueActions">
              <small role="status" aria-live="polite">{viewText("drawer.items", { count: playlist.length })}</small>
              <button type="button" disabled={playlist.length <= 1} onClick={queueActions.keepCurrent}>{viewText("drawer.keepCurrent")}</button>
              <button type="button" disabled={!queueActions.restore} onClick={queueActions.restore}>{viewText("drawer.restoreQueue")}</button>
            </div>}
            {visibleQueue.length === 0 && <p className="mpQueueEmpty" role="status">{viewText("drawer.noQueueMatches")}</p>}
            {visibleQueue.map(item => {
              const key = taskMediaKey(item.id, item.fileRelative);
              const current = key === currentKey;
              const size = item.total_bytes || item.downloaded_bytes;
              const folder = mediaFileFolder(item.fileRelative);
              return <div className="mpQueueRow" key={key}>
                <button
                  type="button"
                  className={`mpQueueItem${current ? " active" : ""}`}
                  aria-current={current ? "true" : undefined}
                  title={item.fileRelative || item.file_name}
                  onClick={() => { onPickTask(item); close(); }}
                >
                  <span className="mpQueueText">
                    <span>{item.file_name}</span>
                    {(folder || size > 0) && <small>{[folder, size > 0 ? bytes(size) : ""].filter(Boolean).join(" · ")}</small>}
                  </span>
                  {current && <small>{viewText("drawer.nowPlaying")}</small>}
                </button>
                {queueActions && !current && <button type="button" className="mpQueueRemove"
                  aria-label={viewText("drawer.removeNamed", { name: item.fileRelative || item.file_name })} onClick={() => queueActions.remove(key)}>
                  <Minus size={18} aria-hidden="true" />
                </button>}
              </div>
            })}
          </>}

          {drawer === "speed" && <>
            <div className="mpChipRow">
              {PLAYBACK_RATES.map(rate => (
                <button
                  key={rate}
                  type="button"
                  className="mpChip"
                  aria-pressed={Math.abs(playbackRate - rate) < 0.01}
                  onClick={() => { onRateChange(rate); close(); }}
                >
                  {rate === 1 ? viewText("drawer.normalSpeed") : `${rate}x`}
                </button>
              ))}
            </div>
            {playMode && onCyclePlayMode && (
              <div className="mpSkipField">
                <span>{viewText("drawer.playMode")}</span>
                <button type="button" className="mpChip" onClick={onCyclePlayMode}>
                  {playMode === "single" ? <Repeat1 size={15} /> : playMode === "shuffle" ? <Shuffle size={15} /> : <Repeat size={15} />}
                  {playModeLabel(playMode, viewText)}
                </button>
              </div>
            )}
          </>}

          {drawer === "subtitle" && (() => {
            const grouped = groupNativeTracks(nativeTracks);
            const showNativeTracks = hasSwitchableNativeTracks(nativeTracks);
            return <>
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
              <span className="mpTrackLabel">{viewText("drawer.externalSubs")}</span>
              <div className="mpChipRow">
                <button
                  type="button"
                  className="mpChip"
                  aria-pressed={!activeSubtitleId}
                  onClick={() => onSelectSubtitle(null)}
                >
                  {viewText("drawer.subsOff")}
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
              </div>
              <button type="button" className="mpChip" disabled={pickingLocalSubtitle} onClick={onPickLocalSubtitle}>
                <Upload size={15} />{viewText(pickingLocalSubtitle ? "drawer.pickingSubs" : "drawer.importSubs")}
              </button>
              <div className="mpSkipField">
                <span>{viewText("drawer.timeOffset", { offset: (subtitleOffset >= 0 ? "+" : "") + subtitleOffset.toFixed(1) + "s" })}</span>
                <div className="mpControlGroup">
                  <button type="button" className="mpChip" onClick={() => onOffsetChange(Number((subtitleOffset - 0.5).toFixed(1)))}>-0.5s</button>
                  <button type="button" className="mpChip" onClick={() => onOffsetChange(0)}>{viewText("drawer.reset")}</button>
                  <button type="button" className="mpChip" onClick={() => onOffsetChange(Number((subtitleOffset + 0.5).toFixed(1)))}>+0.5s</button>
                </div>
              </div>
              <SubtitleAppearance value={subtitleAppearance} cue={activeCue} onChange={onSubtitleAppearanceChange} />
            </>;
          })()}

          {drawer === "skip" && <>
            <ToggleSwitch
              label={viewText("drawer.skipEnable")}
              hint={resolvedSkip.sourceLabel}
              checked={skipConfig.enabled}
              onChange={checked => onUpdateSkip({ ...skipConfig, enabled: checked })}
            />
            <label className="mpSkipField">
              <span>{viewText("drawer.introSeconds")}</span>
              <input
                type="number"
                min={0}
                max={600}
                value={resolvedSkip.introSeconds}
                disabled={!skipConfig.enabled}
                onChange={event => updateSeriesSkip(Number(event.target.value), resolvedSkip.outroSeconds)}
              />
            </label>
            <label className="mpSkipField">
              <span>{viewText("drawer.outroSeconds")}</span>
              <input
                type="number"
                min={0}
                max={600}
                value={resolvedSkip.outroSeconds}
                disabled={!skipConfig.enabled}
                onChange={event => updateSeriesSkip(resolvedSkip.introSeconds, Number(event.target.value))}
              />
            </label>
            <ToggleSwitch
              label={viewText("drawer.autoNext")}
              checked={skipConfig.autoPlayNextOnOutro}
              disabled={!skipConfig.enabled}
              onChange={checked => onUpdateSkip({ ...skipConfig, autoPlayNextOnOutro: checked })}
            />
          </>}
        </div>
        {drawer !== "actions" && (placement.fromRail || placement.caretLeft !== undefined) && (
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
