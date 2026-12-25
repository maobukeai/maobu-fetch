import {
  useCallback,
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  type MouseEvent,
  type ReactNode,
  type RefObject,
} from "react";
import {
  ArrowUpDown,
  Check,
  Copy,
  FolderOpen,
  History,
  LocateFixed,
  Plus,
  Search,
  Trash2,
  X,
} from "lucide-react";
import { formatBytes } from "../../formatters";
import type { PlaylistItem } from "../../types";
import {
  formatPlayerTime,
  splitMediaFilename,
  type PlayMode,
  type PlaylistSortType,
} from "./player-ui-model";
import {
  computeProgressPercent,
  formatProgressSummary,
  isProgressCompleted,
  loadVideoProgress,
  normalizeMediaPathKey,
  type FolderLastPlayedRecord,
  type VideoProgressMap,
} from "./playback-progress";

const SORT_LABELS: Record<PlaylistSortType, string> = {
  default: "默认",
  "name-asc": "名称 ↑",
  "name-desc": "名称 ↓",
  "size-desc": "大小 ↓",
  "size-asc": "大小 ↑",
};

interface PlayerPlaylistDrawerProps {
  drawerRef: RefObject<HTMLDivElement | null>;
  activeItemRef: RefObject<HTMLDivElement | null>;
  open: boolean;
  isPlaying: boolean;
  playlist: PlaylistItem[];
  displayPlaylist: PlaylistItem[];
  filePath: string;
  liveCurrentTime: number;
  liveDuration: number;
  progressMap: VideoProgressMap;
  folderResumeHint: FolderLastPlayedRecord | null;
  lastPlayedPath: string;
  locateNonce: number;
  searchKeyword: string;
  playMode: PlayMode;
  sortType: PlaylistSortType;
  showSortMenu: boolean;
  modeLabel: Record<PlayMode, string>;
  renderModeIcon: () => ReactNode;
  onClose: () => void;
  onLocateActive: () => void;
  onAddClick: () => void;
  onClearPlaylist: () => void;
  onSearchChange: (val: string) => void;
  onCyclePlayMode: () => void;
  onToggleSortMenu: () => void;
  onSelectSort: (nextSort: PlaylistSortType) => void;
  onPlayItem: (path: string, name: string) => void;
  onResumeFolderLast: () => void;
  onDismissFolderResume: () => void;
  onCopyItemPath: (e: MouseEvent, path: string) => void;
  onOpenItemFolder: (e: MouseEvent, path: string) => void;
  onRemoveItem: (e: MouseEvent, path: string) => void;
}

export function PlayerPlaylistDrawer({
  drawerRef,
  activeItemRef,
  open,
  isPlaying,
  playlist,
  displayPlaylist,
  filePath,
  liveCurrentTime,
  liveDuration,
  progressMap,
  folderResumeHint,
  lastPlayedPath,
  locateNonce,
  searchKeyword,
  playMode,
  sortType,
  showSortMenu,
  modeLabel,
  renderModeIcon,
  onClose,
  onLocateActive,
  onAddClick,
  onClearPlaylist,
  onSearchChange,
  onCyclePlayMode,
  onToggleSortMenu,
  onSelectSort,
  onPlayItem,
  onResumeFolderLast,
  onDismissFolderResume,
  onCopyItemPath,
  onOpenItemFolder,
  onRemoveItem,
}: PlayerPlaylistDrawerProps) {
  const listRef = useRef<HTMLDivElement | null>(null);
  const wasOpenRef = useRef(false);
  const prevFilePathRef = useRef(filePath);
  const prevLocateNonceRef = useRef(locateNonce);
  const centeredForCurrentOpenRef = useRef(false);
  const [locatePulse, setLocatePulse] = useState(false);

  const centerActiveItem = useCallback(
    (behavior: ScrollBehavior = "auto"): boolean => {
      const listEl = listRef.current;
      const activeEl = activeItemRef.current;
      if (!listEl || !activeEl) return false;
      const listRect = listEl.getBoundingClientRect();
      const itemRect = activeEl.getBoundingClientRect();
      if (listEl.clientHeight <= 0 || itemRect.height <= 0) return false;
      const targetTop =
        listEl.scrollTop +
        (itemRect.top - listRect.top) -
        (listEl.clientHeight - activeEl.offsetHeight) / 2;
      const maxTop = Math.max(0, listEl.scrollHeight - listEl.clientHeight);
      const clamped = Math.max(0, Math.min(maxTop, Math.round(targetTop)));
      listEl.scrollTo({ top: clamped, behavior });
      return true;
    },
    [activeItemRef],
  );

  // 打开播放列表时立即居中定位到当前播放视频（包含列表异步载入完成后的补定位）
  useLayoutEffect(() => {
    if (!open) {
      wasOpenRef.current = false;
      centeredForCurrentOpenRef.current = false;
      return;
    }

    const justOpened = !wasOpenRef.current;
    wasOpenRef.current = true;

    if (justOpened || (!centeredForCurrentOpenRef.current && displayPlaylist.length > 1)) {
      const didCenter = centerActiveItem("auto");
      if (didCenter && displayPlaylist.length > 1) {
        centeredForCurrentOpenRef.current = true;
      }
      const raf = window.requestAnimationFrame(() => {
        if (centerActiveItem("auto") && displayPlaylist.length > 1) {
          centeredForCurrentOpenRef.current = true;
        }
      });
      return () => window.cancelAnimationFrame(raf);
    }
  }, [open, displayPlaylist.length, filePath, centerActiveItem]);

  // 列表处于展开态时切集，平滑跟随到新播放项
  useEffect(() => {
    if (prevFilePathRef.current === filePath) return;
    prevFilePathRef.current = filePath;
    if (!open) return;
    const raf = window.requestAnimationFrame(() => {
      centerActiveItem("smooth");
    });
    return () => window.cancelAnimationFrame(raf);
  }, [filePath, open, centerActiveItem]);

  // 点击定位按钮时平滑居中并轻脉冲高亮当前行
  useEffect(() => {
    if (prevLocateNonceRef.current === locateNonce) return;
    prevLocateNonceRef.current = locateNonce;
    if (!open) return;
    const raf = window.requestAnimationFrame(() => {
      if (centerActiveItem("smooth")) {
        setLocatePulse(true);
      }
    });
    const timer = window.setTimeout(() => setLocatePulse(false), 780);
    return () => {
      window.cancelAnimationFrame(raf);
      window.clearTimeout(timer);
    };
  }, [locateNonce, open, centerActiveItem]);

  const activeKey = normalizeMediaPathKey(filePath);
  const lastPlayedKey = normalizeMediaPathKey(lastPlayedPath);

  const hasQuery = searchKeyword.trim().length > 0;
  const activePlaylistIndex = useMemo(
    () => playlist.findIndex((it) => normalizeMediaPathKey(it.path) === activeKey),
    [playlist, activeKey],
  );
  const countLabel = hasQuery
    ? `${displayPlaylist.length}/${playlist.length}`
    : activePlaylistIndex >= 0 && playlist.length > 0
      ? `${activePlaylistIndex + 1} / ${playlist.length}`
      : String(playlist.length);

  const watchedCount = useMemo(() => {
    let count = 0;
    for (const item of playlist) {
      const itemKey = normalizeMediaPathKey(item.path);
      if (itemKey === activeKey && liveDuration > 0 && isProgressCompleted(liveCurrentTime, liveDuration)) {
        count += 1;
        continue;
      }
      if (progressMap[itemKey]?.completed) {
        count += 1;
      }
    }
    return count;
  }, [playlist, progressMap, activeKey, liveCurrentTime, liveDuration]);

  const resumeBannerInfo = useMemo(() => {
    if (!folderResumeHint) return null;
    const { stem } = splitMediaFilename(folderResumeHint.name);
    const saved = loadVideoProgress(folderResumeHint.path, undefined, progressMap);
    const source = saved ?? folderResumeHint;
    const detail = source.completed
      ? "已看完"
      : source.duration > 0
        ? `${formatProgressSummary(source)} / ${formatPlayerTime(source.duration)}`
        : formatProgressSummary(source);
    return {
      stem: stem || folderResumeHint.name,
      detail,
      completed: source.completed,
      percent: source.completed ? 100 : source.percent,
    };
  }, [folderResumeHint, progressMap]);

  return (
    <div
      ref={drawerRef}
      className={`maobu-player-playlist-drawer ${open ? "open" : ""}`}
      aria-hidden={!open}
      onClick={(e) => e.stopPropagation()}
      onMouseDown={(e) => e.stopPropagation()}
    >
      <div className="maobu-player-playlist-header">
        <div className="maobu-player-playlist-title">
          <span>播放列表</span>
          <span
            className="maobu-player-playlist-count"
            title={
              hasQuery
                ? `匹配 ${displayPlaylist.length} / 共 ${playlist.length} 项`
                : activePlaylistIndex >= 0
                  ? `当前第 ${activePlaylistIndex + 1} 项 / 共 ${playlist.length} 项`
                  : `共 ${playlist.length} 项`
            }
          >
            {countLabel}
          </span>
        </div>

        <div className="maobu-player-playlist-header-actions">
          <button
            type="button"
            onClick={onLocateActive}
            title="定位当前视频"
            aria-label="定位当前视频"
            className="maobu-player-icon-btn"
          >
            <LocateFixed size={14} />
          </button>
          <button
            type="button"
            onClick={onAddClick}
            title="添加视频"
            aria-label="添加视频"
            className="maobu-player-icon-btn"
          >
            <Plus size={14} />
          </button>
          <button
            type="button"
            onClick={onClose}
            title="关闭列表 (L)"
            aria-label="关闭列表 (L)"
            className="maobu-player-icon-btn"
          >
            <X size={14} />
          </button>
        </div>
      </div>

      <div className="maobu-player-playlist-search-wrap">
        <div className="maobu-player-playlist-search-box">
          <Search
            size={13}
            className="maobu-player-playlist-search-icon"
            aria-hidden="true"
          />
          <input
            type="text"
            value={searchKeyword}
            onChange={(e) => onSearchChange(e.target.value)}
            placeholder="搜索视频..."
            className="maobu-player-playlist-search-input"
          />
          {searchKeyword && (
            <button
              type="button"
              onClick={() => onSearchChange("")}
              className="maobu-player-playlist-search-clear"
              title="清除搜索"
              aria-label="清除搜索"
            >
              <X size={12} />
            </button>
          )}
        </div>
      </div>

      {resumeBannerInfo && (
        <div className="maobu-player-resume-card" role="region" aria-label="上次播放记录">
          <button
            type="button"
            className="maobu-player-resume-card-main"
            onClick={onResumeFolderLast}
            title={`继续播放 ${folderResumeHint?.name || ""}`}
          >
            <span className="maobu-player-resume-icon" aria-hidden="true">
              <History size={13} />
            </span>
            <span className="maobu-player-resume-body">
              <span className="maobu-player-resume-heading">
                <span className="maobu-player-resume-tag">上次看到</span>
                <span className="maobu-player-resume-name">{resumeBannerInfo.stem}</span>
              </span>
              {resumeBannerInfo.detail && (
                <span className="maobu-player-resume-meta">{resumeBannerInfo.detail}</span>
              )}
            </span>
            <span className="maobu-player-resume-cta">继续</span>
          </button>
          <button
            type="button"
            className="maobu-player-resume-dismiss"
            onClick={onDismissFolderResume}
            title="关闭提示"
            aria-label="关闭上次播放提示"
          >
            <X size={12} />
          </button>
        </div>
      )}

      <div ref={listRef} className="maobu-player-playlist-items">
        {displayPlaylist.length > 0 ? (
          displayPlaylist.map((item, idx) => {
            const itemKey = normalizeMediaPathKey(item.path);
            const isActive = itemKey === activeKey;
            const isLastPlayed = !isActive && Boolean(lastPlayedKey) && itemKey === lastPlayedKey;
            const { stem, ext } = splitMediaFilename(item.name);
            const savedProgress = loadVideoProgress(item.path, undefined, progressMap);

            let progressPercent = 0;
            let progressText = "";
            let isCompleted = false;

            if (isActive) {
              if (liveDuration > 0) {
                isCompleted = isProgressCompleted(liveCurrentTime, liveDuration);
                progressPercent = computeProgressPercent(liveCurrentTime, liveDuration, isCompleted);
                if (isCompleted) {
                  progressText = "已看完";
                } else if (liveCurrentTime > 0) {
                  progressText = `${Math.max(1, progressPercent)}% · ${formatPlayerTime(liveCurrentTime)}`;
                } else {
                  progressText = `播放中 · ${formatPlayerTime(liveDuration)}`;
                }
              } else if (savedProgress) {
                isCompleted = savedProgress.completed;
                progressPercent = savedProgress.completed ? 100 : savedProgress.percent;
                progressText = formatProgressSummary(savedProgress);
              } else {
                progressText = "播放中";
              }
            } else if (savedProgress) {
              isCompleted = savedProgress.completed;
              progressPercent = savedProgress.completed ? 100 : savedProgress.percent;
              progressText = formatProgressSummary(savedProgress);
            }

            const showProgressBar = (isActive && liveDuration > 0) || isCompleted || progressPercent > 0;
            const metaText = [item.size_bytes > 0 ? formatBytes(item.size_bytes) : "", ext]
              .filter(Boolean)
              .join(" · ");

            return (
              <div
                key={item.path}
                ref={isActive ? activeItemRef : undefined}
                role="button"
                tabIndex={0}
                aria-current={isActive ? "true" : undefined}
                className={`maobu-player-playlist-item${isActive ? " active" : ""}${isCompleted && !isActive ? " is-watched" : ""}${isLastPlayed ? " is-last-played" : ""}${isActive && locatePulse ? " is-locate-pulse" : ""}`}
                onClick={() => onPlayItem(item.path, item.name)}
                onKeyDown={(e) => {
                  if (e.target !== e.currentTarget) return;
                  if (e.key === "Enter" || e.key === " ") {
                    e.preventDefault();
                    onPlayItem(item.path, item.name);
                  }
                }}
              >
                <div className="maobu-player-item-left">
                  <span className="maobu-player-item-badge">
                    {isActive ? (
                      <div
                        className={`maobu-wave-icon${isPlaying ? "" : " is-paused"}`}
                        aria-hidden="true"
                      >
                        <div className="maobu-wave-bar" />
                        <div className="maobu-wave-bar" />
                        <div className="maobu-wave-bar" />
                      </div>
                    ) : (
                      <span className="maobu-player-item-index">{idx + 1}</span>
                    )}
                  </span>

                  <div className="maobu-player-item-details">
                    <div className="maobu-player-item-title-row">
                      <span className="maobu-player-item-name" title={item.name}>
                        {stem}
                      </span>
                      {isLastPlayed && (
                        <span className="maobu-player-item-last-tag" title="上次播放到此视频">
                          上次
                        </span>
                      )}
                    </div>

                    {(metaText || progressText) && (
                      <div className="maobu-player-item-subrow">
                        {metaText && (
                          <span className="maobu-player-item-meta">{metaText}</span>
                        )}
                        {progressText && (
                          <span
                            className={`maobu-player-item-progress-label${isActive ? " is-active" : ""}${isCompleted ? " is-completed" : ""}`}
                          >
                            {isCompleted && <Check size={10} strokeWidth={2.6} aria-hidden="true" />}
                            <span>{progressText}</span>
                          </span>
                        )}
                      </div>
                    )}

                    {showProgressBar && (
                      <div
                        className="maobu-player-item-progress-track"
                        aria-hidden="true"
                      >
                        <div
                          className={`maobu-player-item-progress-fill${isActive ? " is-active" : ""}${isCompleted ? " is-completed" : ""}`}
                          style={{ width: `${Math.max(0, Math.min(100, progressPercent))}%` }}
                        />
                      </div>
                    )}
                  </div>
                </div>

                <div className="maobu-player-item-actions">
                  <button
                    type="button"
                    onClick={(e) => onCopyItemPath(e, item.path)}
                    title="复制路径"
                    aria-label="复制路径"
                    className="maobu-player-icon-btn maobu-player-item-btn"
                  >
                    <Copy size={12} />
                  </button>
                  <button
                    type="button"
                    onClick={(e) => onOpenItemFolder(e, item.path)}
                    title="打开所在目录"
                    aria-label="打开所在目录"
                    className="maobu-player-icon-btn maobu-player-item-btn"
                  >
                    <FolderOpen size={12} />
                  </button>
                  <button
                    type="button"
                    onClick={(e) => onRemoveItem(e, item.path)}
                    title="移除"
                    aria-label="移除"
                    className="maobu-player-icon-btn maobu-player-item-btn maobu-player-item-btn-danger"
                  >
                    <X size={12} />
                  </button>
                </div>
              </div>
            );
          })
        ) : (
          <div className="maobu-player-playlist-empty">
            {hasQuery ? "未找到匹配视频" : "拖入视频文件或点击 + 添加"}
          </div>
        )}
      </div>

      <div className="maobu-player-playlist-footer">
        <div className="maobu-player-playlist-footer-left">
          <button
            type="button"
            onClick={onCyclePlayMode}
            className="maobu-player-playlist-footer-btn"
            title="切换播放模式"
          >
            {renderModeIcon()}
            <span>{modeLabel[playMode]}</span>
          </button>
          {watchedCount > 0 && (
            <span
              className="maobu-player-playlist-watched"
              title={`已看完 ${watchedCount} / ${playlist.length} 个视频`}
            >
              已看 {watchedCount}
            </span>
          )}
        </div>

        <div className="maobu-player-playlist-footer-right">
          <div className="maobu-player-rel">
            <button
              type="button"
              onClick={onToggleSortMenu}
              className={`maobu-player-playlist-footer-btn ${sortType !== "default" ? "active" : ""}`}
              title="列表排序"
            >
              <ArrowUpDown size={12} />
              <span>{SORT_LABELS[sortType]}</span>
            </button>

            {showSortMenu && (
              <div className="maobu-player-sort-menu">
                {(
                  [
                    ["default", "默认排序"],
                    ["name-asc", "名称升序 (A → Z)"],
                    ["name-desc", "名称降序 (Z → A)"],
                    ["size-desc", "大小降序"],
                    ["size-asc", "大小升序"],
                  ] as const
                ).map(([key, label]) => (
                  <button
                    key={key}
                    type="button"
                    onClick={() => onSelectSort(key)}
                    className={`maobu-player-menu-item ${sortType === key ? "active" : ""}`}
                  >
                    <span>{label}</span>
                    {sortType === key && <Check size={12} />}
                  </button>
                ))}
              </div>
            )}
          </div>

          <button
            type="button"
            onClick={onClearPlaylist}
            title="清空列表"
            aria-label="清空列表"
            className="maobu-player-icon-btn maobu-player-playlist-clear-btn"
          >
            <Trash2 size={13} />
          </button>
        </div>
      </div>
    </div>
  );
}
