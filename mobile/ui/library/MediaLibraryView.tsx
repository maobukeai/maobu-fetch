import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import {
  ArrowUpDown, Download, FileAudio, Film, Folder, FolderOpen, Image as ImageIcon, Info,
  LayoutGrid, List, Play, Search, X,
} from "lucide-react";
import { call, type DownloadTask, type PreviewInfo } from "../bridge";
import { bytes } from "../model";
import { useMediaText } from "../media-text";
import { SegmentedSlider } from "../components/SegmentedSlider";
import {
  collectMediaItems, countByMediaKind, filterMediaItems, formatShortDuration, sortMediaItems,
  type MediaFilter, type MediaLayout, type MediaLibraryItem, type MediaSort,
} from "./library-model";
import "./media-library.css";
import { mediaFileFolder, taskFileArgs, taskMediaKey, type TaskMediaFile } from "../task-media-file";

interface ThumbInfo {
  token?: string;
  url?: string;
  width?: number;
  height?: number;
  duration_ms?: number;
}

interface ThumbMeta {
  url: string;
  resolution: string;
  duration: string;
}

export interface MediaLibraryViewProps {
  tasks: DownloadTask[];
  onOpenPlayer: (task: TaskMediaFile, queue: TaskMediaFile[]) => void;
  onOpenViewer: (task: TaskMediaFile, images: TaskMediaFile[]) => void;
  onExport?: (task: TaskMediaFile) => void;
  onInspectTask?: (task: TaskMediaFile) => void;
  onGoTasks?: () => void;
  onOpenLocalVideos?: () => void;
  pickingLocalVideos?: boolean;
  onOpenLocalImages?: () => void;
  pickingLocalImages?: boolean;
  layout?: MediaLayout;
  onLayoutChange?: (layout: MediaLayout) => void;
  searchOpen?: boolean;
  onSearchOpenChange?: (open: boolean) => void;
  query?: string;
  onQueryChange?: (query: string) => void;
}

const MEDIA_FILTERS = ["all", "video", "image", "audio"] as const;
const MEDIA_SORTS: ReadonlyArray<{ value: MediaSort; key: "library.sortNewest" | "library.sortName" | "library.sortSize" }> = [
  { value: "newest", key: "library.sortNewest" },
  { value: "name", key: "library.sortName" },
  { value: "size", key: "library.sortSize" },
];
const MAX_THUMBS = 24;
const itemKey = ({ task }: MediaLibraryItem) => taskMediaKey(task.id, task.fileRelative);

function MediaThumbImage({
  src,
  alt,
  fallback,
}: {
  src?: string;
  alt: string;
  fallback: React.ReactNode;
}) {
  const [loadedSrc, setLoadedSrc] = useState("");
  const isLoaded = Boolean(src && loadedSrc === src);
  const onRef = useCallback((node: HTMLImageElement | null) => {
    if (node && src && node.complete && node.naturalWidth > 0) {
      setLoadedSrc(src);
    }
  }, [src]);

  return <>
    <span className={`mlThumbFallback${isLoaded ? " isHidden" : ""}`} aria-hidden={isLoaded || undefined}>
      {fallback}
    </span>
    {src && (
      <img
        ref={onRef}
        className={`mlThumbImg${isLoaded ? " isLoaded" : ""}`}
        src={src}
        alt={alt}
        loading="lazy"
        onLoad={() => setLoadedSrc(src)}
      />
    )}
  </>;
}

export function MediaLibraryView({
  tasks, onOpenPlayer, onOpenViewer, onExport, onInspectTask, onGoTasks,
  onOpenLocalVideos, pickingLocalVideos, onOpenLocalImages, pickingLocalImages,
  layout: controlledLayout, onLayoutChange,
  searchOpen: controlledSearchOpen, onSearchOpenChange,
  query: controlledQuery, onQueryChange,
}: MediaLibraryViewProps) {
  const viewText = useMediaText();
  const [filter, setFilter] = useState<MediaFilter>("all");
  const [sort, setSort] = useState<MediaSort>("newest");
  const [innerQuery, setInnerQuery] = useState("");
  const [innerSearchOpen, setInnerSearchOpen] = useState(false);
  const query = controlledQuery ?? innerQuery;
  const setQuery = onQueryChange ?? setInnerQuery;
  const searchOpen = controlledSearchOpen ?? innerSearchOpen;
  const setSearchOpen = onSearchOpenChange ?? setInnerSearchOpen;
  const searchInputRef = useRef<HTMLInputElement>(null);
  const [innerLayout, setInnerLayout] = useState<MediaLayout>("grid");
  const layout = controlledLayout ?? innerLayout;
  const setLayout = onLayoutChange ?? setInnerLayout;
  const [thumbs, setThumbs] = useState<Record<string, ThumbMeta>>({});
  const [mediaRevealTick, setMediaRevealTick] = useState(0);
  const prevLayoutRef = useRef(layout);
  const tokensRef = useRef<Map<string, string>>(new Map());
  const pendingRef = useRef<Set<string>>(new Set());

  useEffect(() => {
    if (prevLayoutRef.current !== layout) {
      prevLayoutRef.current = layout;
      setMediaRevealTick(tick => tick + 1);
    }
  }, [layout]);

  const activeSortIndex = MEDIA_SORTS.findIndex(item => item.value === sort);
  const activeSortOption = MEDIA_SORTS[activeSortIndex >= 0 ? activeSortIndex : 0];
  const cycleSort = () => {
    const next = MEDIA_SORTS[(Math.max(0, activeSortIndex) + 1) % MEDIA_SORTS.length];
    setSort(next.value);
    setMediaRevealTick(tick => tick + 1);
  };
  const showSearchBar = Boolean(searchOpen || query.length > 0);
  const hasTopBarControls = Boolean(onSearchOpenChange);

  const allItems = useMemo(() => collectMediaItems(tasks), [tasks]);
  const counts = useMemo(() => countByMediaKind(allItems), [allItems]);
  const sortedAll = useMemo(() => sortMediaItems(allItems, sort), [allItems, sort]);
  const visible = useMemo(() => filterMediaItems(sortedAll, filter, query), [sortedAll, filter, query]);

  const [thumbLimit, setThumbLimit] = useState(MAX_THUMBS);
  const loadMoreRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    setThumbLimit(MAX_THUMBS);
  }, [filter, query, sort]);

  useEffect(() => {
    const sentinel = loadMoreRef.current;
    if (!sentinel || visible.length <= thumbLimit || typeof IntersectionObserver === "undefined") return;
    const observer = new IntersectionObserver(entries => {
      if (entries.some(e => e.isIntersecting)) {
        setThumbLimit(prev => Math.min(visible.length, prev + MAX_THUMBS));
      }
    }, { rootMargin: "240px" });
    observer.observe(sentinel);
    return () => observer.disconnect();
  }, [visible.length, thumbLimit]);

  const videoQueue = useMemo(
    () => visible.filter(item => item.kind === "video").map(item => item.task),
    [visible]
  );
  const audioQueue = useMemo(
    () => visible.filter(item => item.kind === "audio").map(item => item.task),
    [visible]
  );
  const imageGallery = useMemo(
    () => visible.filter(item => item.kind === "image").map(item => item.task),
    [visible]
  );

  // Release stale thumbnail tokens when items leave the library.
  useEffect(() => {
    const liveKeys = new Set(allItems.map(itemKey));
    const removedKeys: string[] = [];
    for (const [key, token] of tokensRef.current.entries()) {
      if (!liveKeys.has(key)) {
        tokensRef.current.delete(key);
        removedKeys.push(key);
        if (token) void call("preview_release", { token }).catch(() => {});
      }
    }
    if (removedKeys.length) {
      setThumbs(prev => {
        const next = { ...prev };
        for (const k of removedKeys) delete next[k];
        return next;
      });
    }
  }, [allItems]);

  // Lazily fetch real thumbnails & metadata via media_thumb (with preview_prepare fallback for images).
  useEffect(() => {
    let cancelled = false;
    const targets = visible
      .slice(0, thumbLimit)
      .filter(item => !tokensRef.current.has(itemKey(item)) && !pendingRef.current.has(itemKey(item)));

    if (!targets.length) return;
    let cursor = 0;
    const worker = async () => {
      while (!cancelled && cursor < targets.length) {
        const item = targets[cursor++];
        if (!item) continue;
        const key = itemKey(item);
        if (tokensRef.current.has(key) || pendingRef.current.has(key)) continue;
        pendingRef.current.add(key);
        try {
          let meta: ThumbMeta | null = null;
          let token = "";
          try {
            const thumb = await call<ThumbInfo>("media_thumb", { ...taskFileArgs(item.task), maxSize: 480 });
            if (thumb && (thumb.url || (thumb.duration_ms && thumb.duration_ms > 0) || (thumb.height && thumb.height > 0))) {
              token = thumb.token || "";
              const resolution = thumb.height && thumb.height > 0 ? `${thumb.height}p` : "";
              const duration = thumb.duration_ms && thumb.duration_ms > 0
                ? formatShortDuration(thumb.duration_ms / 1000)
                : "";
              meta = { url: thumb.url || "", resolution, duration };
            }
          } catch {
            /* Fall back to preview_prepare for images when media_thumb is unavailable. */
          }
          if (!meta && item.kind === "image") {
            const info = await call<PreviewInfo>("preview_prepare", taskFileArgs(item.task));
            if (info?.url && info.kind === "image") {
              token = info.token || "";
              meta = { url: info.url, resolution: "", duration: "" };
            }
          }
          if (cancelled) {
            if (token) void call("preview_release", { token }).catch(() => {});
            return;
          }
          if (meta) {
            tokensRef.current.set(key, token);
            setThumbs(prev => ({ ...prev, [key]: meta! }));
          }
        } catch {
          /* Clean icon fallback when media preview is unavailable. */
        } finally {
          pendingRef.current.delete(key);
        }
      }
    };
    void Promise.all([worker(), worker()]);
    return () => { cancelled = true; };
  }, [visible, thumbLimit]);

  useEffect(() => {
    return () => {
      const tokens = Array.from(tokensRef.current.values());
      tokensRef.current.clear();
      for (const token of tokens) {
        if (token) void call("preview_release", { token }).catch(() => {});
      }
    };
  }, []);

  function openItem(item: MediaLibraryItem) {
    if (item.kind === "image") {
      onOpenViewer(item.task, imageGallery);
    } else if (item.kind === "audio") {
      onOpenPlayer(item.task, audioQueue);
    } else {
      onOpenPlayer(item.task, videoQueue);
    }
  }

  function renderIcon(kind: MediaLibraryItem["kind"]) {
    if (kind === "video") return <Film size={24} />;
    if (kind === "audio") return <FileAudio size={24} />;
    return <ImageIcon size={24} />;
  }

  return <section className="mlRoot" aria-label={viewText("library.title")}>
    {showSearchBar && (
      <div className="mlBar mlSearchBar">
        <div className={"mlSearch mediaSearch" + (query.trim() ? " hasQuery" : "")}>
          <Search size={15} aria-hidden="true" />
          <input
            ref={searchInputRef}
            autoFocus
            value={query}
            onChange={event => setQuery(event.target.value)}
            onKeyDown={event => {
              if (event.key === "Escape") {
                event.preventDefault();
                setQuery("");
                setSearchOpen(false);
              }
            }}
            placeholder={viewText("library.searchHint")}
            aria-label={viewText("library.search")}
          />
          {query.trim() && (
            <span className="mlSearchCount num" aria-live="polite">
              {viewText("library.searchMatches", { count: visible.length })}
            </span>
          )}
          <button
            type="button"
            className="icon searchClear"
            aria-label={viewText("library.clearSearch")}
            onClick={() => {
              if (query) {
                setQuery("");
                searchInputRef.current?.focus();
              } else {
                setSearchOpen(false);
              }
            }}
          >
            <X size={14} />
          </button>
        </div>
        {!hasTopBarControls && (onOpenLocalVideos || onOpenLocalImages) && <div className="mlLocalActions">
          {onOpenLocalVideos && <button type="button" className="mlLocalMini" aria-label={viewText("library.pickVideo")}
            disabled={pickingLocalVideos || pickingLocalImages} onClick={onOpenLocalVideos}><FolderOpen size={14} /><span>{viewText("library.localVideoShort")}</span></button>}
          {onOpenLocalImages && <button type="button" className="mlLocalMini" aria-label={viewText("library.pickImage")}
            disabled={pickingLocalVideos || pickingLocalImages} onClick={onOpenLocalImages}><ImageIcon size={14} /><span>{viewText("library.localImageShort")}</span></button>}
        </div>}
        {!onLayoutChange && <button
          type="button"
          className="icon"
          aria-label={layout === "grid" ? viewText("library.listView") : viewText("library.gridView")}
          aria-pressed={layout === "list"}
          onClick={() => setLayout(layout === "grid" ? "list" : "grid")}
        >
          {layout === "grid" ? <List size={18} /> : <LayoutGrid size={18} />}
        </button>}
      </div>
    )}

    <div className="mlToolbarRow">
      <div className="mlFilters">
        <SegmentedSlider
          options={MEDIA_FILTERS.map(value => ({ value, label: viewText(`library.${value}`), badge: counts[value] }))}
          value={filter}
          onChange={next => { if (next !== filter) setMediaRevealTick(tick => tick + 1); setFilter(next); }}
          variant="pill"
          size="sm"
          ariaLabel={viewText("library.filter")}
        />
      </div>
      <button
        type="button"
        className="mlSortToggle"
        data-ml-sort={sort}
        aria-label={`${viewText("library.sort")} · ${viewText(activeSortOption.key)}`}
        title={`${viewText("library.sort")} · ${viewText(activeSortOption.key)}`}
        onClick={cycleSort}
      >
        <ArrowUpDown size={13} aria-hidden="true" />
        <span>{viewText(activeSortOption.key)}</span>
      </button>
    </div>

    <div className="mlBody">
      {!allItems.length ? (
        <div className="mlEmpty">
          <div className="mlEmptyCard">
            <div className="emptyIcon"><Film size={30} /></div>
            <h2>{viewText("library.empty")}</h2>
            <p>{viewText("library.emptyHint")}</p>
            {onGoTasks && (
              <button type="button" className="primary mlEmptyCta" onClick={onGoTasks}>{viewText("library.goTasks")}</button>
            )}
          </div>
        </div>
      ) : !visible.length ? (
        <div className="mlEmpty">
          <div className="mlEmptyCard">
            <div className="emptyIcon"><Search size={26} /></div>
            <h2>{viewText("library.noMatches")}</h2>
            <p>{viewText("library.noMatchesHint")}</p>
            <button
              type="button"
              className="primary mlEmptyCta"
              onClick={() => { setFilter("all"); setQuery(""); }}
            >
              {viewText("library.reset")}
            </button>
          </div>
        </div>
      ) : layout === "grid" ? (
        <div className="mlGrid" data-reveal={mediaRevealTick === 0 ? undefined : (mediaRevealTick % 2 === 1 ? "a" : "b")} aria-label={viewText("library.grid")}>
          {visible.map(item => {
            const key = itemKey(item);
            const thumb = thumbs[key];
            const size = item.task.total_bytes || item.task.downloaded_bytes;
            const folder = mediaFileFolder(item.task.fileRelative);
            const badge = thumb?.resolution || item.qualityLabel || viewText(`library.${item.kind}`);
            const duration = thumb?.duration || item.durationLabel;
            return (
              <article className="mlCard" key={key}>
                <button
                  type="button"
                  className="mlThumbBtn"
                  aria-label={viewText("library.openNamed", { kind: viewText(`library.${item.kind}`), name: item.task.fileRelative || item.task.file_name })}
                  onClick={() => openItem(item)}
                >
                  <MediaThumbImage
                    src={thumb?.url}
                    alt={item.task.file_name}
                    fallback={renderIcon(item.kind)}
                  />
                  <span className="mlKindBadge">{badge}</span>
                  {duration && <span className="mlThumbBadge">{duration}</span>}
                </button>
                <div
                  className="mlCardInfo"
                  onClick={event => {
                    if ((event.target as Element).closest("button")) return;
                    openItem(item);
                  }}
                >
                  <span className="mlCardTitle" title={item.task.fileRelative || item.task.file_name}>{item.task.file_name}</span>
                  {folder && <small className="mlFolderChip" title={folder}><Folder size={10} aria-hidden="true" /><span>{folder}</span></small>}
                  <div className="mlCardMeta">
                    {size > 0 && <span>{bytes(size)}</span>}
                    <div className="mlCardActions">
                      {onExport && (
                        <button
                          type="button"
                          className="mlMiniIcon"
                          aria-label={viewText("library.saveNamed", { name: item.task.fileRelative || item.task.file_name })}
                          onClick={() => onExport(item.task)}
                        >
                          <Download />
                        </button>
                      )}
                      {onInspectTask && (
                        <button
                          type="button"
                          className="mlMiniIcon"
                          aria-label={viewText("library.taskNamed", { name: item.task.fileRelative || item.task.file_name })}
                          onClick={() => onInspectTask(item.task)}
                        >
                          <Info />
                        </button>
                      )}
                    </div>
                  </div>
                </div>
              </article>
            );
          })}
        </div>
      ) : (
        <div className="mlList" data-reveal={mediaRevealTick === 0 ? undefined : (mediaRevealTick % 2 === 1 ? "a" : "b")} aria-label={viewText("library.list")}>
          {visible.map(item => {
            const key = itemKey(item);
            const thumb = thumbs[key];
            const size = item.task.total_bytes || item.task.downloaded_bytes;
            const folder = mediaFileFolder(item.task.fileRelative);
            const badge = thumb?.resolution || item.qualityLabel;
            const duration = thumb?.duration || item.durationLabel;
            return (
              <div className="mlListRow" key={key}>
                <button
                  type="button"
                  className="mlListMain"
                  onClick={() => openItem(item)}
                >
                  <span className="mlListThumb">
                    <MediaThumbImage
                      src={thumb?.url}
                      alt=""
                      fallback={item.kind === "video" ? <Play size={18} /> : renderIcon(item.kind)}
                    />
                    {duration && <span className="mlListDur num">{duration}</span>}
                  </span>
                  <span className="mlListText">
                    <strong title={item.task.fileRelative || item.task.file_name}>{item.task.file_name}</strong>
                    <small>
                      {folder && <span className="mlFolderChip" title={folder}><Folder size={10} aria-hidden="true" /><span>{folder}</span></span>}
                      <span className="mlListMetaText">
                        {[viewText(`library.${item.kind}`), badge, size > 0 ? bytes(size) : ""].filter(Boolean).join(" · ")}
                      </span>
                    </small>
                  </span>
                </button>
                <div className="mlCardActions">
                  {onExport && (
                    <button
                      type="button"
                      className="mlMiniIcon"
                      aria-label={viewText("library.saveNamed", { name: item.task.fileRelative || item.task.file_name })}
                      onClick={() => onExport(item.task)}
                    >
                      <Download />
                    </button>
                  )}
                  {onInspectTask && (
                    <button
                      type="button"
                      className="mlMiniIcon"
                      aria-label={viewText("library.taskNamed", { name: item.task.fileRelative || item.task.file_name })}
                      onClick={() => onInspectTask(item.task)}
                    >
                      <Info />
                    </button>
                  )}
                </div>
              </div>
            );
          })}
        </div>
      )}
      {visible.length > thumbLimit && <div ref={loadMoreRef} style={{ height: 1 }} aria-hidden="true" />}
    </div>
  </section>;
}
