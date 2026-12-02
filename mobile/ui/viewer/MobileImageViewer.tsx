import { useEffect, useMemo, useRef, useState } from "react";
import {
  ArrowLeft, ChevronLeft, ChevronRight, Copy, Download, Ellipsis, ExternalLink, FlipHorizontal, Grid2X2, Share2,
  Image as ImageIcon, Info, Maximize, Pause, Play, RotateCw, Sun, X, ZoomIn, ZoomOut,
} from "lucide-react";
import { call, copyToClipboard, message, type PreviewInfo } from "../bridge";
import { bytes } from "../model";
import { useMobileLocale } from "../locale";
import { mediaText, useMediaText } from "../media-text";
import { taskFileArgs, taskMediaKey, type TaskMediaFile } from "../task-media-file";
import { formatAspectRatio, nextFilterMode, type ViewerFilterMode } from "../../../src/components/viewer/image-viewer-model";
import { formatSourceHost } from "./viewer-gestures";
import { useMobileViewerTransform } from "./useMobileViewerTransform";
import { isLocalImage, releaseLocalImages, type ViewerItem } from "./local-images";
import "./mobile-viewer.css";

export interface MobileImageViewerProps {
  image: ViewerItem;
  images?: ViewerItem[];
  onSelectImage?: (image: ViewerItem) => void;
  onClose: () => void;
  onOpenExternal?: (task: TaskMediaFile) => void;
  onExport?: (task: TaskMediaFile) => void;
  onInspectTask?: (task: TaskMediaFile) => void;
}

const FILTER_LABELS = {
  none: "viewer.filterNo",
  contrast: "viewer.filterContrast",
  grayscale: "viewer.filterGrayscale",
  invert: "viewer.filterInvert",
} as const;
const MAX_CACHE = 5;
const SLIDESHOW_MS = 3000;
type ImageFileInfo = { ext: string; mime: string; size_bytes: number; modified_ms: number };
const fileKey = (image: ViewerItem) => isLocalImage(image) ? `local-image:${image.localImageToken}` : taskMediaKey(image.id, image.fileRelative);

export function MobileImageViewer({
  image, images, onSelectImage, onClose, onOpenExternal, onExport, onInspectTask,
}: MobileImageViewerProps) {
  const viewText = useMediaText();
  const locale = useMobileLocale();
  const gallery = useMemo(() => images?.some(item => fileKey(item) === fileKey(image)) ? images : [image, ...(images ?? [])], [images, image]);
  const [current, setCurrent] = useState<ViewerItem>(image);
  const currentKey = fileKey(current);
  const download = isLocalImage(current) ? undefined : current;
  const [urls, setUrls] = useState<ReadonlyMap<string, PreviewInfo>>(() => new Map());
  const [loadError, setLoadError] = useState("");
  const [dims, setDims] = useState<{ w: number; h: number }>({ w: 0, h: 0 });
  const [infoOpen, setInfoOpen] = useState(false);
  const [toolsOpen, setToolsOpen] = useState(false);
  const [flipped, setFlipped] = useState(false);
  const [filter, setFilter] = useState<ViewerFilterMode>("none");
  const [checkerboard, setCheckerboard] = useState(false);
  const [slideshow, setSlideshow] = useState(false);
  const [fileInfo, setFileInfo] = useState<ImageFileInfo>();
  const [actionFeedback, setActionFeedback] = useState<{ text: string; error: boolean }>();
  const [actionBusy, setActionBusy] = useState(false);

  const cacheRef = useRef<Map<string, PreviewInfo>>(new Map());
  const thumbRef = useRef<HTMLButtonElement>(null);

  useEffect(() => { setCurrent(image); }, [image]);

  useEffect(() => () => { void releaseLocalImages(gallery).catch(() => {}); }, [gallery]);

  const index = Math.max(0, gallery.findIndex(item => fileKey(item) === currentKey));
  const activeInfo = urls.get(currentKey);
  const transform = useMobileViewerTransform(dims, step);

  // Android back button closes info drawer first, then closes viewer.
  useEffect(() => {
    const previous = window.maobuBack;
    window.maobuBack = () => {
      if (infoOpen) { setInfoOpen(false); return true; }
      if (toolsOpen) { setToolsOpen(false); return true; }
      onClose();
      return true;
    };
    return () => { window.maobuBack = previous; };
  }, [infoOpen, onClose, toolsOpen]);

  function goTo(target: ViewerItem) {
    if (fileKey(target) === currentKey) return;
    transform.reset();
    setFlipped(false);
    setDims({ w: 0, h: 0 });
    setLoadError("");
    setFileInfo(undefined);
    setActionFeedback(undefined);
    setCurrent(target);
    onSelectImage?.(target);
  }

  function step(delta: -1 | 1) {
    const nextIdx = index + delta;
    if (nextIdx >= 0 && nextIdx < gallery.length) goTo(gallery[nextIdx]);
  }

  useEffect(() => {
    if (!slideshow || gallery.length < 2 || infoOpen || toolsOpen || (!dims.w && !loadError)) return;
    const timer = window.setInterval(() => {
      if (!document.hidden) goTo(gallery[(index + 1) % gallery.length]);
    }, SLIDESHOW_MS);
    return () => window.clearInterval(timer);
  }, [slideshow, gallery, index, infoOpen, toolsOpen, dims.w, loadError]);

  function toggleSlideshow() {
    setSlideshow(active => !active);
    setToolsOpen(false);
    setActionFeedback({ text: slideshow ? viewText("viewer.slidePaused") : viewText("viewer.slidePlaying"), error: false });
  }

  function cycleFilter() {
    setFilter(currentFilter => nextFilterMode(currentFilter).mode);
  }

  useEffect(() => {
    if (!infoOpen || !download) return;
    let active = true;
    setFileInfo(undefined);
    void call<ImageFileInfo>("image_file_info", taskFileArgs(download))
      .then(info => { if (active) setFileInfo(info); })
      .catch(() => { /* File metadata can be absent if the file was moved. */ });
    return () => { active = false; };
  }, [currentKey, infoOpen]);

  useEffect(() => {
    const currentThumb = thumbRef.current;
    if (currentThumb) currentThumb.scrollIntoView({ block: "nearest", inline: "nearest" });
  }, [currentKey]);

  async function fileAction(name: "image_copy" | "share_file") {
    if (actionBusy || !download) return;
    setActionBusy(true);
    setActionFeedback(undefined);
    try {
      await call(name, taskFileArgs(download));
      setActionFeedback({ text: name === "image_copy" ? viewText("viewer.originalCopied") : viewText("viewer.shareOpened"), error: false });
    } catch (e) { setActionFeedback({ text: message(e), error: true }); }
    finally { setActionBusy(false); }
  }

  useEffect(() => {
    const keyDown = (event: KeyboardEvent) => {
      if (event.target instanceof HTMLElement && (event.target.isContentEditable || ["INPUT", "TEXTAREA", "SELECT"].includes(event.target.tagName))) return;
      if (event.key === "Escape") {
        event.preventDefault();
        window.maobuBack();
        return;
      }
      const key = event.key.toLowerCase();
      if (download && (event.ctrlKey || event.metaKey) && !event.shiftKey && key === "c") {
        event.preventDefault();
        void fileAction("image_copy");
        return;
      }
      if (infoOpen || event.ctrlKey || event.altKey || event.metaKey) return;
      if (["arrowleft", "pageup", "arrowright", "pagedown"].includes(key)) {
        event.preventDefault(); step(key === "arrowleft" || key === "pageup" ? -1 : 1);
      } else if (key === "0" || key === "f") transform.fit();
      else if (key === "1" && dims.w > 0) transform.actualSize();
      else if (key === "+" || key === "=") transform.updateZoom(transform.zoom * 1.35);
      else if (key === "-") transform.updateZoom(transform.zoom / 1.35);
      else if (key === "r") transform.rotate();
      else if (key === "h" && dims.w > 0) setFlipped(value => !value);
      else if (key === "b") setCheckerboard(value => !value);
      else if (key === "i") { setToolsOpen(false); setInfoOpen(true); }
    };
    window.addEventListener("keydown", keyDown);
    return () => window.removeEventListener("keydown", keyDown);
  });

  // Load current + adjacent preview tokens with bounded LRU pool.
  useEffect(() => {
    let alive = true;
    setLoadError("");
    const want = [gallery[index], gallery[index + 1], gallery[index - 1]]
      .filter((item): item is ViewerItem => !!item);

    void (async () => {
      for (const item of want) {
        if (!alive) return;
        const key = fileKey(item);
        if (cacheRef.current.has(key)) continue;
        try {
          const info = isLocalImage(item) ? item.preview : await call<PreviewInfo>("preview_prepare", taskFileArgs(item));
          if (!alive) {
            if (info?.token) void call("preview_release", { token: info.token }).catch(() => {});
            return;
          }
          if (cacheRef.current.size >= MAX_CACHE) {
            const oldestKey = [...cacheRef.current.keys()].find(old => !want.some(entry => fileKey(entry) === old));
            if (oldestKey) {
              const old = cacheRef.current.get(oldestKey);
              cacheRef.current.delete(oldestKey);
              if (old?.token) void call("preview_release", { token: old.token }).catch(() => {});
            }
          }
          cacheRef.current.set(key, info);
          setUrls(new Map(cacheRef.current));
        } catch (err) {
          if (key === currentKey && alive) {
            setLoadError(err instanceof Error ? err.message : mediaText("viewer.previewFailed"));
          }
        }
      }
    })();

    return () => { alive = false; };
  }, [currentKey, gallery, index]);

  useEffect(() => {
    return () => {
      const all = Array.from(cacheRef.current.values());
      cacheRef.current.clear();
      for (const item of all) {
        if (item.token) void call("preview_release", { token: item.token }).catch(() => {});
      }
    };
  }, []);

  useEffect(() => {
    if (!actionFeedback) return;
    const timer = window.setTimeout(() => setActionFeedback(undefined), actionFeedback.error ? 4500 : 2000);
    return () => window.clearTimeout(timer);
  }, [actionFeedback]);

  const hash = download?.checksum_sha256 || download?.expected_checksum || "";
  const size = activeInfo?.size || (isLocalImage(current) ? current.preview.size : current.total_bytes || current.downloaded_bytes);
  const sizeLabel = size > 0 ? bytes(size) : viewText("viewer.sizeUnknown");

  return (
    <div className="mvOverlay" role="dialog" aria-label={viewText("viewer.dialog")}>
      <header className="mvTopBar">
        <button type="button" className="mvBtn" aria-label={viewText("viewer.back")} onClick={onClose}>
          <ArrowLeft size={20} />
        </button>
        <div className="mvTitle">
          <strong title={current.file_name}>{current.file_name}</strong>
          <small>
            {gallery.length > 1 ? `${index + 1} / ${gallery.length} · ` : ""}
            {dims.w > 0 ? `${dims.w}×${dims.h} · ` : ""}
            {sizeLabel}
          </small>
        </div>
        {slideshow && <button type="button" className="mvBtn" aria-label={viewText("viewer.pauseSlide")} onClick={toggleSlideshow}><Pause size={18} /></button>}
        <button type="button" className="mvBtn" aria-label={viewText("viewer.info")} aria-pressed={infoOpen}
          onClick={() => { setToolsOpen(false); setInfoOpen(open => !open); }}>
          <Info size={18} />
        </button>
        <button type="button" className="mvBtn" aria-label={viewText("viewer.more")} aria-expanded={toolsOpen}
          onClick={() => { setInfoOpen(false); setToolsOpen(open => !open); }}><Ellipsis size={20} /></button>
      </header>

      {toolsOpen && <div className="mvExtraTools" role="group" aria-label={viewText("viewer.tools")}>
        <button type="button" className="mvBtn" disabled={!dims.w} aria-pressed={flipped}
          onClick={() => setFlipped(value => !value)}><FlipHorizontal size={17} />{viewText("viewer.flip")}</button>
        <button type="button" className="mvBtn" disabled={!dims.w} aria-pressed={filter !== "none"}
          onClick={cycleFilter}><Sun size={17} />{viewText("viewer.filter", { filter: viewText(FILTER_LABELS[filter]) })}</button>
        <button type="button" className="mvBtn" aria-pressed={checkerboard} onClick={() => setCheckerboard(value => !value)}>
          <Grid2X2 size={17} />{viewText("viewer.checker")}
        </button>
        {!slideshow && gallery.length > 1 && <button type="button" className="mvBtn" onClick={toggleSlideshow}>
          <Play size={17} />{viewText("viewer.startSlide")}
        </button>}
      </div>}

      <div
        ref={transform.stageRef}
        className={`mvStage${checkerboard ? " mvCheckerboard" : ""}`}
        onTouchStart={transform.touchStart}
        onTouchMove={transform.touchMove}
        onTouchEnd={transform.touchEnd}
        onDoubleClick={event => { if (!(event.target as Element).closest("button")) transform.zoomAt(event.clientX, event.clientY); }}
      >
        {gallery.length > 1 && index > 0 && (
          <button type="button" className="mvNavBtn mvNavPrev" aria-label={viewText("viewer.prev")} onClick={() => step(-1)}>
            <ChevronLeft size={22} />
          </button>
        )}
        {loadError ? (
          <div className="mvFallback">
            <p>{loadError}</p>
            {onOpenExternal && download && (
              <button type="button" className="primary" onClick={() => onOpenExternal(download)}>
                <ExternalLink size={16} />{viewText("viewer.systemOpen")}
              </button>
            )}
          </div>
        ) : activeInfo ? (
          <img
            key={currentKey}
            className={`mvCanvasImg${dims.w > 0 ? " hasDimensions" : ""} mvFilter-${filter}`}
            src={activeInfo.url}
            alt={current.file_name}
            style={{
              ...(dims.w > 0 ? { width: dims.w * transform.fitScale, height: dims.h * transform.fitScale } : {}),
              transform: `translate(-50%, -50%) translate(${transform.pos.x}px, ${transform.pos.y}px) scale(${transform.zoom}) rotate(${transform.rotation}deg) scaleX(${flipped ? -1 : 1})`,
            }}
            onLoad={event => {
              const img = event.currentTarget;
              setDims({ w: img.naturalWidth, h: img.naturalHeight });
            }}
            onError={() => setLoadError(download ? viewText("viewer.decodeFallback") : viewText("viewer.invalidImage"))}
          />
        ) : (
          <div className="mvFallback"><p>{viewText("viewer.loading")}</p></div>
        )}
        {gallery.length > 1 && index < gallery.length - 1 && (
          <button type="button" className="mvNavBtn mvNavNext" aria-label={viewText("viewer.next")} onClick={() => step(1)}>
            <ChevronRight size={22} />
          </button>
        )}
      </div>

      <footer className="mvBottom">
        <div className="mvToolbar">
          <div className="mvToolGroup">
            <button type="button" className="mvBtn" aria-label={viewText("viewer.zoomOut")} disabled={!dims.w} onClick={() => transform.updateZoom(transform.zoom / 1.35)}>
              <ZoomOut size={17} />
            </button>
            <span className="mvScaleLabel">{dims.w > 0 ? `${Math.round(transform.renderedScale * 100)}%` : "—"}</span>
            <button type="button" className="mvBtn" aria-label={viewText("viewer.zoomIn")} disabled={!dims.w} onClick={() => transform.updateZoom(transform.zoom * 1.35)}>
              <ZoomIn size={17} />
            </button>
            <button type="button" className="mvBtn" aria-label={viewText("viewer.fit")} disabled={!dims.w} onClick={transform.fit}>
              <Maximize size={16} />{viewText("viewer.fitShort")}
            </button>
            <button type="button" className="mvBtn" aria-label={viewText("viewer.actual")} aria-pressed={transform.actual && transform.zoom === 1}
              disabled={!dims.w} onClick={transform.actualSize}>1:1</button>
            <button type="button" className="mvBtn" aria-label={viewText("viewer.rotate")} disabled={!dims.w} onClick={transform.rotate}>
              <RotateCw size={17} />
            </button>
          </div>
          {download && <div className="mvToolGroup">
            {onExport && (
              <button type="button" className="mvBtn" aria-label={viewText("viewer.save")} onClick={() => onExport(download)}>
                <Download size={17} />{viewText("viewer.saveShort")}
              </button>
            )}
            {onOpenExternal && (
              <button type="button" className="mvBtn" aria-label={viewText("viewer.openExternal")} onClick={() => onOpenExternal(download)}>
                <ExternalLink size={17} />
              </button>
            )}
          </div>}
        </div>

        {gallery.length > 1 && (
          <div className="mvFilmstrip" aria-label={viewText("viewer.filmstrip")}>
            {gallery.map((item, idx) => {
              const key = fileKey(item);
              const cached = urls.get(key);
              return (
                <button
                  key={key}
                  ref={key === currentKey ? thumbRef : undefined}
                  type="button"
                  className={`mvThumb${key === currentKey ? " active" : ""}`}
                  aria-label={viewText("viewer.imagePosition", { index: idx + 1, name: item.file_name })}
                  aria-pressed={key === currentKey}
                  onClick={() => goTo(item)}
                >
                  {cached ? <img src={cached.url} alt="" /> : <ImageIcon size={18} />}
                </button>
              );
            })}
          </div>
        )}
      </footer>

      {actionFeedback && <p className="mvFeedback" role={actionFeedback.error ? "alert" : "status"}>{actionFeedback.text}</p>}

      {infoOpen && (
        <div className="mvInfoMask" role="dialog" aria-label={viewText("viewer.details")} onClick={() => setInfoOpen(false)}>
          <div className="mvInfoDrawer" onClick={event => event.stopPropagation()}>
            <div className="mvInfoHead">
              <strong>{viewText("viewer.info")}</strong>
              <button type="button" className="mvBtn" aria-label={viewText("viewer.closeInfo")} onClick={() => setInfoOpen(false)}>
                <X size={18} />
              </button>
            </div>
            <div className="mvInfoBody">
              <dl className="mvFacts">
                <div><dt>{viewText("viewer.fileName")}</dt><dd>{current.file_name}</dd></div>
                <div><dt>{viewText("viewer.resolution")}</dt><dd>{dims.w > 0 ? viewText("viewer.dimensions", { width: dims.w, height: dims.h, ratio: formatAspectRatio(dims.w, dims.h) }) : viewText("viewer.unknown")}</dd></div>
                {dims.w > 0 && <div><dt>{viewText("viewer.zoomRatio")}</dt><dd>{Math.round(transform.renderedScale * 100)}%</dd></div>}
                <div><dt>{viewText("viewer.imageFormat")}</dt><dd>{fileInfo?.ext?.toUpperCase() || activeInfo?.mime || viewText("viewer.unknown")}</dd></div>
                <div><dt>{viewText("viewer.fileSize")}</dt><dd>{fileInfo?.size_bytes != null ? bytes(fileInfo.size_bytes) : sizeLabel}</dd></div>
                {!!fileInfo?.modified_ms && <div><dt>{viewText("viewer.modified")}</dt><dd>{new Date(fileInfo.modified_ms).toLocaleString(locale)}</dd></div>}
                <div><dt>{viewText("viewer.source")}</dt><dd>{download ? formatSourceHost(download.url, viewText) : viewText("viewer.localImage")}</dd></div>
                {download && <div><dt>{viewText("viewer.completed")}</dt><dd>{new Date(download.completed_at || download.created_at).toLocaleString(locale)}</dd></div>}
                {hash && (
                  <div>
                    <dt>SHA-256</dt>
                    <dd className="mvHash">
                      {hash}
                      <button
                        type="button"
                        className="mvBtn"
                        aria-label={viewText("viewer.copyHash")}
                        onClick={() => void copyToClipboard("SHA-256", hash)
                          .then(() => setActionFeedback({ text: viewText("viewer.copiedHash"), error: false }))
                          .catch(e => setActionFeedback({ text: message(e), error: true }))}
                      >
                        <Copy size={14} />{viewText("viewer.copy")}
                      </button>
                    </dd>
                  </div>
                )}
              </dl>
              {download && <div className="mvToolGroup mvFileActions">
                <button type="button" className="mvBtn" disabled={actionBusy} onClick={() => void fileAction("image_copy")}>
                  <Copy size={16} />{viewText("viewer.copyImage")}
                </button>
                <button type="button" className="mvBtn" disabled={actionBusy} onClick={() => void fileAction("share_file")}>
                  <Share2 size={16} />{viewText("viewer.share")}
                </button>
                {onOpenExternal && (
                  <button type="button" className="mvBtn" onClick={() => onOpenExternal(download)}>
                    <ExternalLink size={16} />{viewText("viewer.openExternal")}
                  </button>
                )}
                {onExport && (
                  <button type="button" className="primary" onClick={() => onExport(download)}>
                    <Download size={16} />{viewText("viewer.save")}
                  </button>
                )}
                {onInspectTask && (
                  <button type="button" className="mvBtn" onClick={() => { setInfoOpen(false); onClose(); onInspectTask(download); }}>
                    {viewText("viewer.viewTask")}
                  </button>
                )}
              </div>}
            </div>
          </div>
        </div>
      )}
    </div>
  );
}
