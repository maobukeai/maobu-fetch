import {
  useCallback,
  useEffect,
  useRef,
  useState,
  type PointerEvent as ReactPointerEvent,
} from "react";
import { convertFileSrc } from "@tauri-apps/api/core";
import { getCurrentWindow } from "@tauri-apps/api/window";
import { useFileWindow } from "../useFileWindow";
import {
  ChevronLeft,
  ChevronRight,
  Film,
  FlipHorizontal,
  FlipVertical,
  Info,
  Maximize2,
  Minimize2,
  Minus,
  MoreHorizontal,
  Pin,
  PinOff,
  Plus,
  RotateCw,
  X,
} from "lucide-react";
import { api, isDesktop } from "../../api";
import type { ImageFileInfo, ImageItem } from "../../types";
import {
  clampPanPosition,
  clampScale,
  computeCursorAnchoredZoom,
  computeViewerImageUrl,
  nextFilterMode,
  VIEWER_FILTER_LABELS,
  type ViewerFilterMode,
  type ViewerPosition,
} from "./image-viewer-model";
import { ViewerThumbnailStrip } from "./ViewerThumbnailStrip";
import { ViewerInfoDrawer } from "./ViewerInfoDrawer";
import { ViewerMoreMenu } from "./ViewerMoreMenu";
import "./ImageViewer.css";

interface ImageViewerProps {
  initialFile?: string;
  initialTitle?: string;
}

interface ViewportTransform {
  scale: number;
  position: ViewerPosition;
}

type ViewerBackdropMode = "dark" | "checkerboard" | "light";

const VIEWER_BACKDROP_ORDER: readonly ViewerBackdropMode[] = [
  "dark",
  "checkerboard",
  "light",
];

const VIEWER_BACKDROP_LABELS: Record<ViewerBackdropMode, string> = {
  dark: "深色",
  checkerboard: "透明棋盘格",
  light: "浅灰",
};

export function ImageViewerView({ initialFile, initialTitle }: ImageViewerProps) {
  const [currentPath, setCurrentPath] = useState<string>(() => {
    if (initialFile) return initialFile;
    const params = new URLSearchParams(window.location.search);
    return params.get("file") || "";
  });

  const [imageTitle, setImageTitle] = useState<string>(() => {
    if (initialTitle) return initialTitle;
    const params = new URLSearchParams(window.location.search);
    return params.get("title") || "";
  });

  const [gallery, setGallery] = useState<ImageItem[]>([]);
  const [currentIndex, setCurrentIndex] = useState<number>(0);

  const [viewport, setViewport] = useState<ViewportTransform>({
    scale: 1,
    position: { x: 0, y: 0 },
  });
  const [rotation, setRotation] = useState<number>(0);
  const [flipH, setFlipH] = useState<boolean>(false);
  const [flipV, setFlipV] = useState<boolean>(false);
  const [filterMode, setFilterMode] = useState<ViewerFilterMode>("none");
  const [backdropMode, setBackdropMode] = useState<ViewerBackdropMode>("dark");

  const [isDragging, setIsDragging] = useState<boolean>(false);
  const dragStartRef = useRef<{ x: number; y: number }>({ x: 0, y: 0 });
  const dragPointerIdRef = useRef<number | null>(null);
  const dragMovedRef = useRef<boolean>(false);
  const posStartRef = useRef<ViewerPosition>({ x: 0, y: 0 });
  const clickStartRef = useRef<{ time: number; x: number; y: number }>({ time: 0, x: 0, y: 0 });

  const [isAlwaysOnTop, setIsAlwaysOnTop] = useState<boolean>(false);
  const [isFullscreen, setIsFullscreen] = useState<boolean>(false);
  const [isMaximized, setIsMaximized] = useState<boolean>(false);
  const [showControls, setShowControls] = useState<boolean>(true);
  const [isManualHidden, setIsManualHidden] = useState<boolean>(false);
  const [pointerInsideWindow, setPointerInsideWindow] = useState<boolean>(true);
  const [showMoreMenu, setShowMoreMenu] = useState<boolean>(false);
  const [showThumbnailStrip, setShowThumbnailStrip] = useState<boolean>(false);
  const [showInfoModal, setShowInfoModal] = useState<boolean>(false);
  const [isPlayingSlideshow, setIsPlayingSlideshow] = useState<boolean>(false);
  const [imageInfo, setImageInfo] = useState<ImageFileInfo | null>(null);
  const [naturalSize, setNaturalSize] = useState<{ width: number; height: number } | null>(null);
  const [toastMessage, setToastMessage] = useState<string>("");
  const [loadFallback, setLoadFallback] = useState<boolean>(false);

  const stageRef = useRef<HTMLDivElement | null>(null);
  const imgRef = useRef<HTMLImageElement | null>(null);
  const hideTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const toastTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const slideshowTimerRef = useRef<ReturnType<typeof setInterval> | null>(null);
  const fileRevision = useRef(0);
  const [actualSize, setActualSize] = useState(false);
  const [baseScale, setBaseScale] = useState(1);
  const isRotatedQuarter = rotation % 180 !== 0;

  const getClampedPosition = useCallback(
    (rawPos: ViewerPosition, nextScale: number): ViewerPosition => {
      const stage = stageRef.current;
      const img = imgRef.current;
      if (!stage || !img) return rawPos;
      const stageW = stage.clientWidth;
      const stageH = stage.clientHeight;
      const rawW = img.clientWidth * nextScale;
      const rawH = img.clientHeight * nextScale;
      const displayedW = isRotatedQuarter ? rawH : rawW;
      const displayedH = isRotatedQuarter ? rawW : rawH;
      return clampPanPosition({
        position: rawPos,
        displayedWidth: displayedW,
        displayedHeight: displayedH,
        stageWidth: stageW,
        stageHeight: stageH,
      });
    },
    [isRotatedQuarter]
  );
  useEffect(() => {
    const image = imgRef.current;
    if (!image || !naturalSize?.width) return;
    const measure = () => setBaseScale(image.clientWidth / naturalSize.width);
    measure();
    const observer = new ResizeObserver(measure);
    observer.observe(image);
    return () => observer.disconnect();
  }, [naturalSize]);

  const triggerToast = useCallback((msg: string) => {
    setToastMessage(msg);
    if (toastTimerRef.current) clearTimeout(toastTimerRef.current);
    toastTimerRef.current = setTimeout(() => setToastMessage(""), 2000);
  }, []);

  const resetFit = useCallback(() => {
    setActualSize(false);
    setRotation(0);
    setFlipH(false);
    setFlipV(false);
    setViewport({ scale: 1, position: { x: 0, y: 0 } });
  }, []);

  const showActualSize = useCallback(() => {
    setActualSize(true);
    setViewport({ scale: 1, position: { x: 0, y: 0 } });
    triggerToast("100% 原始尺寸");
  }, [triggerToast]);

  const toggleFitOrActual = useCallback(() => {
    if (actualSize || Math.abs(viewport.scale - 1) > 0.05) {
      resetFit();
      triggerToast("已适应窗口");
    } else {
      showActualSize();
    }
  }, [actualSize, resetFit, showActualSize, triggerToast, viewport.scale]);

  const stepScale = useCallback((factor: number) => {
    setViewport((prev) => {
      const nextScale = clampScale(prev.scale * factor);
      return {
        scale: nextScale,
        position: getClampedPosition(prev.position, nextScale),
      };
    });
  }, [getClampedPosition]);

  const cycleFilter = useCallback(() => {
    setFilterMode((prev) => {
      const next = nextFilterMode(prev);
      triggerToast(next.toast);
      return next.mode;
    });
  }, [triggerToast]);

  const loadImage = useCallback((filePath: string, title?: string, galleryIndex?: number) => {
    if (!filePath) return;
    const revision = ++fileRevision.current;
    setCurrentPath(filePath);
    setActualSize(false);
    setImageInfo(null);
    setLoadFallback(false);
    const name = filePath.split(/[\\/]/).pop() || filePath;
    setImageTitle(title || name);
    setRotation(0);
    setFlipH(false);
    setFlipV(false);
    setViewport({ scale: 1, position: { x: 0, y: 0 } });
    setNaturalSize(null);

    if (galleryIndex !== undefined) setCurrentIndex(galleryIndex);
    else { setCurrentIndex(0); setGallery([]); }
    if (!isDesktop()) return;

    const report = (message: string) => {
      if (revision === fileRevision.current) triggerToast(message);
    };
    void api.imageViewerNotifyFileChanged(filePath, title || name)
      .catch(() => report("无法同步当前图片的窗口信息"));
    void api.imageViewerGetInfo(filePath).then(info => {
      if (revision === fileRevision.current) setImageInfo(info);
    }).catch(() => report("无法读取图片属性，请检查文件是否仍然存在"));
    if (galleryIndex === undefined) {
      void api.imageViewerGetFolderImages(filePath).then(items => {
        if (revision !== fileRevision.current) return;
        setGallery(items);
        setCurrentIndex(Math.max(0, items.findIndex(item => item.path === filePath)));
      }).catch(() => report("无法读取同目录图片，请检查文件夹权限"));
    }
  }, [triggerToast]);

  useFileWindow("image-viewer-load-file", api.imageViewerGetCurrentFile, loadImage, triggerToast,
    fileRevision, initialFile, initialTitle);

  const handlePrev = useCallback(() => {
    if (gallery.length <= 1) return;
    const nextIdx = (currentIndex - 1 + gallery.length) % gallery.length;
    const target = gallery[nextIdx];
    if (target) void loadImage(target.path, target.name, nextIdx);
  }, [gallery, currentIndex, loadImage]);

  const handleNext = useCallback(() => {
    if (gallery.length <= 1) return;
    const nextIdx = (currentIndex + 1) % gallery.length;
    const target = gallery[nextIdx];
    if (target) void loadImage(target.path, target.name, nextIdx);
  }, [gallery, currentIndex, loadImage]);

  const slideshowPaused = viewport.scale > 1.05 || actualSize || showInfoModal;
  useEffect(() => {
    if (!isPlayingSlideshow || slideshowPaused) {
      if (slideshowTimerRef.current) clearInterval(slideshowTimerRef.current);
      return;
    }
    slideshowTimerRef.current = setInterval(handleNext, 3000);
    return () => {
      if (slideshowTimerRef.current) clearInterval(slideshowTimerRef.current);
    };
  }, [isPlayingSlideshow, slideshowPaused, handleNext]);

  // 静默预加载相邻图片，减少连续翻图闪黑
  useEffect(() => {
    if (gallery.length <= 1) return;
    const neighbors = [
      gallery[(currentIndex - 1 + gallery.length) % gallery.length],
      gallery[(currentIndex + 1) % gallery.length],
    ];
    for (const item of neighbors) {
      if (!item?.path) continue;
      const img = new Image();
      img.src = computeViewerImageUrl(item.path, false, isDesktop(), convertFileSrc);
    }
  }, [gallery, currentIndex]);

  // 同步最大化 / 全屏真实状态
  useEffect(() => {
    let unlisten: (() => void) | undefined;
    if (isDesktop()) {
      const win = getCurrentWindow();
      const sync = () => {
        win.isMaximized().then(setIsMaximized).catch(() => {});
        win.isFullscreen().then(setIsFullscreen).catch(() => {});
      };
      sync();
      win.onResized(sync).then((fn) => {
        unlisten = fn;
      }).catch(() => {});
    }
    return () => {
      unlisten?.();
    };
  }, []);

  const clearHideTimer = useCallback(() => {
    if (hideTimerRef.current) {
      clearTimeout(hideTimerRef.current);
      hideTimerRef.current = null;
    }
  }, []);

  const resetHideControlsTimer = useCallback(() => {
    if (isManualHidden) return;
    setPointerInsideWindow(true);
    setShowControls(true);
    clearHideTimer();
    hideTimerRef.current = setTimeout(() => {
      if (!showThumbnailStrip && !showInfoModal && !showMoreMenu) {
        setShowControls(false);
        setShowMoreMenu(false);
      }
    }, 1800);
  }, [isManualHidden, showThumbnailStrip, showInfoModal, showMoreMenu, clearHideTimer]);

  const hideFloatingChrome = useCallback(() => {
    setIsDragging(false);
    setPointerInsideWindow(false);
    clearHideTimer();
    if (!showThumbnailStrip && !showInfoModal && !showMoreMenu) {
      setShowControls(false);
    }
  }, [clearHideTimer, showInfoModal, showMoreMenu, showThumbnailStrip]);

  useEffect(() => {
    const onBlur = () => hideFloatingChrome();
    const onVisibility = () => {
      if (document.hidden) hideFloatingChrome();
    };
    window.addEventListener("blur", onBlur);
    document.addEventListener("visibilitychange", onVisibility);
    return () => {
      window.removeEventListener("blur", onBlur);
      document.removeEventListener("visibilitychange", onVisibility);
    };
  }, [hideFloatingChrome]);

  const toggleControls = useCallback(() => {
    setIsManualHidden((prev) => {
      const nextManual = !prev;
      if (nextManual) {
        setShowControls(false);
        setShowMoreMenu(false);
        clearHideTimer();
        triggerToast("已隐藏工具栏，单击或移至边缘恢复");
      } else {
        setShowControls(true);
        clearHideTimer();
        hideTimerRef.current = setTimeout(() => {
          if (!showThumbnailStrip && !showInfoModal && !showMoreMenu) {
            setShowControls(false);
          }
        }, 1800);
      }
      return nextManual;
    });
  }, [showThumbnailStrip, showInfoModal, showMoreMenu, clearHideTimer, triggerToast]);

  useEffect(() => {
    const stageEl = stageRef.current;
    if (!stageEl) return;

    const handleWheel = (e: WheelEvent) => {
      e.preventDefault();
      const factor = e.deltaY < 0 ? 1.15 : 0.87;
      const rect = stageEl.getBoundingClientRect();
      const pointerX = e.clientX;
      const pointerY = e.clientY;
      setViewport((prev) => {
        const next = computeCursorAnchoredZoom({
          scale: prev.scale,
          position: prev.position,
          factor,
          pointerX,
          pointerY,
          stageRect: rect,
        });
        return {
          scale: next.scale,
          position: getClampedPosition(next.position, next.scale),
        };
      });
      resetHideControlsTimer();
    };

    stageEl.addEventListener("wheel", handleWheel, { passive: false });
    return () => stageEl.removeEventListener("wheel", handleWheel);
  }, [getClampedPosition, resetHideControlsTimer]);

  const handlePointerDown = (e: ReactPointerEvent<HTMLDivElement>) => {
    if (e.button !== 0) return;
    dragPointerIdRef.current = e.pointerId;
    dragMovedRef.current = false;
    setIsDragging(true);
    dragStartRef.current = { x: e.clientX, y: e.clientY };
    posStartRef.current = { ...viewport.position };
    clickStartRef.current = { time: Date.now(), x: e.clientX, y: e.clientY };
  };

  const handlePointerMove = (e: ReactPointerEvent<HTMLDivElement>) => {
    setPointerInsideWindow(true);
    if (isManualHidden) {
      if (e.clientY < 36 || e.clientY > window.innerHeight - 48) {
        setIsManualHidden(false);
        setShowControls(true);
        clearHideTimer();
        hideTimerRef.current = setTimeout(() => {
          if (!showThumbnailStrip && !showInfoModal && !showMoreMenu) {
            setShowControls(false);
          }
        }, 1800);
      } else if (isDragging) {
        const dx = e.clientX - dragStartRef.current.x;
        const dy = e.clientY - dragStartRef.current.y;
        const rawPos = {
          x: posStartRef.current.x + dx,
          y: posStartRef.current.y + dy,
        };
        setViewport((prev) => ({
          ...prev,
          position: getClampedPosition(rawPos, prev.scale),
        }));
        return;
      } else {
        return;
      }
    }

    resetHideControlsTimer();
    if (!isDragging) return;
    const dx = e.clientX - dragStartRef.current.x;
    const dy = e.clientY - dragStartRef.current.y;
    if (!dragMovedRef.current && Math.hypot(dx, dy) >= 5) {
      dragMovedRef.current = true;
      const stage = stageRef.current;
      if (stage && dragPointerIdRef.current !== null && !stage.hasPointerCapture(dragPointerIdRef.current)) {
        try { stage.setPointerCapture(dragPointerIdRef.current); } catch {}
      }
    }
    if (!dragMovedRef.current) return;
    const rawPos = {
      x: posStartRef.current.x + dx,
      y: posStartRef.current.y + dy,
    };
    setViewport((prev) => ({
      ...prev,
      position: getClampedPosition(rawPos, prev.scale),
    }));
  };

  const handlePointerUp = (e: ReactPointerEvent<HTMLDivElement>) => {
    const stage = stageRef.current;
    if (stage && dragPointerIdRef.current !== null && stage.hasPointerCapture(dragPointerIdRef.current)) {
      try { stage.releasePointerCapture(dragPointerIdRef.current); } catch {}
    }
    dragPointerIdRef.current = null;
    if (!isDragging) return;
    setIsDragging(false);
    const wasMoved = dragMovedRef.current;
    dragMovedRef.current = false;
    const duration = Date.now() - clickStartRef.current.time;
    const dx = Math.abs(e.clientX - clickStartRef.current.x);
    const dy = Math.abs(e.clientY - clickStartRef.current.y);
    if (!wasMoved && duration < 250 && dx < 5 && dy < 5) {
      if (showMoreMenu) {
        setShowMoreMenu(false);
      } else {
        toggleControls();
      }
    }
  };

  const handlePointerCancel = () => {
    dragPointerIdRef.current = null;
    dragMovedRef.current = false;
    setIsDragging(false);
  };

  const copyPath = useCallback(async () => {
    if (!currentPath) return;
    try {
      await navigator.clipboard.writeText(currentPath);
      triggerToast("已复制文件路径");
    } catch {
      triggerToast("当前环境不支持剪贴板写入");
    }
  }, [currentPath, triggerToast]);

  const copyImage = useCallback(async () => {
    if (!currentPath || !imgRef.current) {
      triggerToast("当前无可复制的图片");
      return;
    }
    try {
      const canvas = document.createElement("canvas");
      canvas.width = imgRef.current.naturalWidth;
      canvas.height = imgRef.current.naturalHeight;
      const ctx = canvas.getContext("2d");
      if (!ctx || canvas.width <= 0 || canvas.height <= 0) {
        triggerToast("复制图片失败（可按 Ctrl+Shift+C 复制路径）");
        return;
      }
      ctx.drawImage(imgRef.current, 0, 0);
      canvas.toBlob(async (blob) => {
        if (!blob || !navigator.clipboard?.write || typeof ClipboardItem === "undefined") {
          triggerToast("复制图片失败（可按 Ctrl+Shift+C 复制路径）");
          return;
        }
        try {
          await navigator.clipboard.write([
            new ClipboardItem({ "image/png": blob }),
          ]);
          triggerToast("已复制图片到剪贴板");
        } catch {
          triggerToast("复制图片失败（可按 Ctrl+Shift+C 复制路径）");
        }
      }, "image/png");
    } catch {
      triggerToast("复制图片失败（可按 Ctrl+Shift+C 复制路径）");
    }
  }, [currentPath, triggerToast]);

  const handleMinimize = () => void api.imageViewerWindowMinimize();
  const handleToggleMaximize = () => {
    void api.imageViewerWindowToggleMaximize().then(setIsMaximized).catch(() => {});
  };
  const handleClose = useCallback(() => void api.imageViewerWindowClose(), []);
  const handleToggleFullscreen = useCallback(async () => {
    const fs = await api.imageViewerWindowToggleFullscreen();
    setIsFullscreen(fs);
  }, []);
  const handleToggleAlwaysOnTop = useCallback(async () => {
    const top = await api.imageViewerWindowToggleAlwaysOnTop();
    setIsAlwaysOnTop(top);
    triggerToast(top ? "已置顶窗口" : "已取消置顶");
  }, [triggerToast]);

  const handleCycleBackdrop = useCallback(() => {
    setBackdropMode((prev) => {
      const idx = VIEWER_BACKDROP_ORDER.indexOf(prev);
      const next = VIEWER_BACKDROP_ORDER[(idx + 1) % VIEWER_BACKDROP_ORDER.length];
      triggerToast(`画布背景：${VIEWER_BACKDROP_LABELS[next]}`);
      return next;
    });
  }, [triggerToast]);

  const handleToggleSlideshow = useCallback(() => {
    setIsPlayingSlideshow((prev) => {
      const next = !prev;
      triggerToast(next ? "开始幻灯片轮播" : "已暂停幻灯片");
      return next;
    });
  }, [triggerToast]);

  useEffect(() => {
    const handleKeyDown = (e: KeyboardEvent) => {
      if (e.target instanceof HTMLInputElement || e.target instanceof HTMLTextAreaElement) return;

      switch (e.key) {
        case "ArrowLeft":
        case "a":
        case "A":
        case "PageUp":
          e.preventDefault();
          handlePrev();
          break;
        case "ArrowRight":
        case "d":
        case "D":
        case "PageDown":
        case " ":
          e.preventDefault();
          handleNext();
          break;
        case "+":
        case "=":
          e.preventDefault();
          stepScale(1.25);
          break;
        case "-":
        case "_":
          e.preventDefault();
          stepScale(0.8);
          break;
        case "p":
        case "P":
          e.preventDefault();
          void handleToggleAlwaysOnTop();
          break;
        case "r":
        case "R":
          e.preventDefault();
          setRotation((prev) => (prev + 90) % 360);
          break;
        case "h":
        case "H":
          e.preventDefault();
          setFlipH((prev) => !prev);
          break;
        case "v":
        case "V":
          e.preventDefault();
          setFlipV((prev) => !prev);
          break;
        case "b":
        case "B":
          e.preventDefault();
          handleCycleBackdrop();
          break;
        case "1":
          e.preventDefault();
          showActualSize();
          break;
        case "0":
        case "f":
        case "F":
          e.preventDefault();
          resetFit();
          triggerToast("已适应窗口");
          break;
        case "i":
        case "I":
          e.preventDefault();
          setShowInfoModal((prev) => !prev);
          break;
        case "t":
        case "T":
          e.preventDefault();
          setShowThumbnailStrip((prev) => !prev);
          break;
        case "c":
        case "C":
          if (e.ctrlKey || e.metaKey) {
            e.preventDefault();
            if (e.shiftKey) {
              void copyPath();
            } else {
              void copyImage();
            }
          }
          break;
        case "F11":
          e.preventDefault();
          void handleToggleFullscreen();
          break;
        case "Escape":
          e.preventDefault();
          if (showMoreMenu) {
            setShowMoreMenu(false);
          } else if (showInfoModal) {
            setShowInfoModal(false);
          } else if (showThumbnailStrip) {
            setShowThumbnailStrip(false);
          } else if (isManualHidden) {
            setIsManualHidden(false);
            setShowControls(true);
            clearHideTimer();
          } else if (isFullscreen) {
            void handleToggleFullscreen();
          } else {
            handleClose();
          }
          break;
      }
    };

    window.addEventListener("keydown", handleKeyDown);
    return () => window.removeEventListener("keydown", handleKeyDown);
  }, [
    handlePrev,
    handleNext,
    stepScale,
    resetFit,
    showActualSize,
    showMoreMenu,
    showInfoModal,
    showThumbnailStrip,
    isManualHidden,
    clearHideTimer,
    isFullscreen,
    copyImage,
    copyPath,
    handleClose,
    handleToggleAlwaysOnTop,
    handleCycleBackdrop,
    handleToggleFullscreen,
    triggerToast,
  ]);

  const resolveImageUrl = useCallback(
    (path: string, fallback = false) =>
      computeViewerImageUrl(path, fallback, isDesktop(), convertFileSrc),
    []
  );

  const imgUrl = resolveImageUrl(currentPath, loadFallback);
  const filterLabel = VIEWER_FILTER_LABELS[filterMode];
  const hasGalleryStrip = showThumbnailStrip && gallery.length > 0;

  return (
    <div
      className={`maobu-viewer-root backdrop-${backdropMode}${backdropMode === "checkerboard" ? " checkerboard-bg" : ""}${!showControls && !isDragging && pointerInsideWindow ? " hide-cursor" : ""}`}
      onPointerMove={handlePointerMove}
      onPointerUp={handlePointerUp}
      onPointerCancel={handlePointerCancel}
      onMouseLeave={hideFloatingChrome}
    >
      {/* 顶部标题栏 */}
      <div
        data-tauri-drag-region
        className={`maobu-viewer-titlebar ${!showControls ? "hidden" : ""}`}
        onMouseEnter={clearHideTimer}
        onMouseLeave={resetHideControlsTimer}
      >
        <div className="maobu-viewer-title-info" data-tauri-drag-region>
          <span className="maobu-viewer-title-text" data-tauri-drag-region>
            {imageTitle || "猫步看图"}
          </span>
          {gallery.length > 0 && (
            <span className="maobu-viewer-counter-badge">
              {currentIndex + 1} / {gallery.length}
            </span>
          )}
          {filterLabel && (
            <span className="maobu-viewer-filter-badge">{filterLabel}</span>
          )}
          {isPlayingSlideshow && (
            <button
              type="button"
              onClick={handleToggleSlideshow}
              className="maobu-viewer-slideshow-badge"
              title="点击暂停幻灯片轮播"
            >
              {slideshowPaused ? "轮播已暂停" : "轮播中"}
            </button>
          )}
        </div>

        <div className="maobu-viewer-window-controls">
          <button
            type="button"
            onClick={handleToggleAlwaysOnTop}
            title={isAlwaysOnTop ? "取消置顶 (P)" : "置顶窗口 (P)"}
            className={`maobu-viewer-icon-btn ${isAlwaysOnTop ? "active" : ""}`}
          >
            {isAlwaysOnTop ? <Pin size={13} /> : <PinOff size={13} />}
          </button>
          {isDesktop() && (
            <>
              <button
                type="button"
                onClick={handleMinimize}
                title="最小化"
                className="maobu-viewer-icon-btn"
              >
                <Minus size={13} />
              </button>
              <button
                type="button"
                onClick={handleToggleMaximize}
                title={isMaximized ? "还原" : "最大化"}
                className="maobu-viewer-icon-btn"
              >
                {isMaximized ? <Minimize2 size={13} /> : <Maximize2 size={13} />}
              </button>
              <button
                type="button"
                onClick={handleClose}
                title="关闭 (Esc)"
                className="maobu-viewer-icon-btn close"
              >
                <X size={14} />
              </button>
            </>
          )}
        </div>
      </div>

      {/* 核心视口与画布 */}
      <div
        ref={stageRef}
        className={`maobu-viewer-stage ${isDragging ? "dragging" : ""}`}
        onPointerDown={handlePointerDown}
        onDoubleClick={toggleFitOrActual}
      >
        {gallery.length > 1 && (
          <>
            <button
              type="button"
              onMouseDown={(e) => e.stopPropagation()}
              onClick={(e) => {
                e.stopPropagation();
                handlePrev();
              }}
              title="上一张 (← / A)"
              className={`maobu-viewer-nav-btn left ${!showControls ? "hidden-controls" : ""}`}
            >
              <ChevronLeft size={18} />
            </button>
            <button
              type="button"
              onMouseDown={(e) => e.stopPropagation()}
              onPointerDown={(e) => e.stopPropagation()}
              onClick={(e) => {
                e.stopPropagation();
                handleNext();
              }}
              title="下一张 (→ / D / 空格)"
              className={`maobu-viewer-nav-btn right ${!showControls ? "hidden-controls" : ""} ${showInfoModal ? "with-info" : ""}`}
            >
              <ChevronRight size={18} />
            </button>
          </>
        )}

        <div
          className="maobu-viewer-canvas-wrap"
          style={{
            transform: `translate(${viewport.position.x}px, ${viewport.position.y}px) scale(${viewport.scale}) rotate(${rotation}deg) scale(${flipH ? -1 : 1}, ${flipV ? -1 : 1})`,
          }}
        >
          {imgUrl && (
            <img
              key={currentPath}
              ref={imgRef}
              src={imgUrl}
              alt={imageTitle}
              className={`maobu-viewer-image ${actualSize ? "actual-size" : ""} ${filterMode !== "none" ? `filter-${filterMode}` : ""}`}
              style={
                !actualSize && isRotatedQuarter
                  ? { maxWidth: "100vh", maxHeight: "100vw" }
                  : undefined
              }
              onLoad={(e) => {
                const img = e.currentTarget;
                const naturalW = img.naturalWidth;
                const naturalH = img.naturalHeight;
                setNaturalSize({ width: naturalW, height: naturalH });
                setViewport({ scale: 1, position: { x: 0, y: 0 } });
              }}
              onError={() => {
                if (!loadFallback) {
                  setLoadFallback(true);
                } else {
                  triggerToast("加载图片失败，可能文件已移动或损坏");
                }
              }}
            />
          )}
        </div>
      </div>

      {/* 底部更多工具浮层（胶卷开启时自动上抬避免重叠） */}
      {showControls && showMoreMenu && (
        <ViewerMoreMenu
          filterMode={filterMode}
          backdropMode={backdropMode}
          isPlayingSlideshow={isPlayingSlideshow}
          hasThumbnailStrip={hasGalleryStrip}
          onCycleFilter={cycleFilter}
          onCycleBackdrop={handleCycleBackdrop}
          onToggleSlideshow={handleToggleSlideshow}
          onCopyImage={() => void copyImage()}
          onPointerEnter={clearHideTimer}
          onPointerLeave={resetHideControlsTimer}
        />
      )}

      {/* 底部精密控制浮岛 */}
      <div
        className={`maobu-viewer-bottom-bar ${!showControls ? "hidden" : ""}`}
        onClick={(e) => e.stopPropagation()}
        onMouseEnter={clearHideTimer}
        onMouseLeave={resetHideControlsTimer}
      >
        <button
          type="button"
          onClick={handlePrev}
          disabled={gallery.length <= 1}
          title="上一张 (←)"
          className="maobu-viewer-icon-btn"
        >
          <ChevronLeft size={14} />
        </button>
        <button
          type="button"
          onClick={handleNext}
          disabled={gallery.length <= 1}
          title="下一张 (→)"
          className="maobu-viewer-icon-btn"
        >
          <ChevronRight size={14} />
        </button>

        <div className="maobu-viewer-bar-divider" />

        <button
          type="button"
          onClick={() => stepScale(0.8)}
          title="缩小 (-)"
          className="maobu-viewer-icon-btn"
        >
          <Minus size={13} />
        </button>
        <button
          type="button"
          onClick={resetFit}
          title="点击重置为适应窗口 (0/F)"
          className="maobu-viewer-scale-text"
        >
          {Math.round(viewport.scale * baseScale * 100)}%
        </button>
        <button
          type="button"
          onClick={() => stepScale(1.25)}
          title="放大 (+)"
          className="maobu-viewer-icon-btn"
        >
          <Plus size={13} />
        </button>
        <button
          type="button"
          onClick={showActualSize}
          title="1:1 实际像素 (1)"
          className={`maobu-viewer-icon-btn maobu-viewer-ratio-btn ${actualSize && viewport.scale === 1 ? "active" : ""}`}
        >
          1:1
        </button>

        <div className="maobu-viewer-bar-divider" />

        <button
          type="button"
          onClick={() => setRotation((prev) => (prev + 90) % 360)}
          title="顺时针旋转 90° (R)"
          aria-label="顺时针旋转 90°"
          className={`maobu-viewer-icon-btn ${rotation !== 0 ? "active" : ""}`}
        >
          <RotateCw size={13} />
        </button>
        <button
          type="button"
          onClick={() => setFlipH((prev) => !prev)}
          title="水平翻转 (H)"
          aria-label="水平翻转"
          className={`maobu-viewer-icon-btn ${flipH ? "active" : ""}`}
        >
          <FlipHorizontal size={13} />
        </button>
        <button
          type="button"
          onClick={() => setFlipV((prev) => !prev)}
          title="垂直翻转 (V)"
          aria-label="垂直翻转"
          className={`maobu-viewer-icon-btn ${flipV ? "active" : ""}`}
        >
          <FlipVertical size={13} />
        </button>
        <button
          type="button"
          onClick={handleCycleBackdrop}
          title={`背景：${VIEWER_BACKDROP_LABELS[backdropMode]}（点击切换深色 / 透明棋盘格 / 浅灰，快捷键 B）`}
          aria-label={`切换画布背景，当前：${VIEWER_BACKDROP_LABELS[backdropMode]}`}
          className={`maobu-viewer-icon-btn maobu-viewer-backdrop-btn ${backdropMode !== "dark" ? "active" : ""}`}
        >
          <span
            className={`maobu-viewer-backdrop-swatch mode-${backdropMode}`}
            aria-hidden="true"
          />
          <span>背景</span>
        </button>
        <button
          type="button"
          onClick={() => setShowThumbnailStrip((prev) => !prev)}
          title="缩略图胶卷 (T)"
          className={`maobu-viewer-icon-btn ${showThumbnailStrip ? "active" : ""}`}
        >
          <Film size={13} />
        </button>
        <button
          type="button"
          onClick={() => setShowInfoModal((prev) => !prev)}
          title="图片属性 (I)"
          className={`maobu-viewer-icon-btn ${showInfoModal ? "active" : ""}`}
        >
          <Info size={13} />
        </button>
        <button
          type="button"
          onClick={() => setShowMoreMenu((prev) => !prev)}
          title="更多工具"
          className={`maobu-viewer-icon-btn ${showMoreMenu ? "active" : ""}`}
        >
          <MoreHorizontal size={14} />
        </button>

        <div className="maobu-viewer-bar-divider" />

        <button
          type="button"
          onClick={() => void handleToggleFullscreen()}
          title="全屏 (F11)"
          className={`maobu-viewer-icon-btn ${isFullscreen ? "active" : ""}`}
        >
          {isFullscreen ? <Minimize2 size={13} /> : <Maximize2 size={13} />}
        </button>
      </div>

      {/* 底部缩略图胶卷 */}
      {showThumbnailStrip && (
        <ViewerThumbnailStrip
          gallery={gallery}
          currentIndex={currentIndex}
          resolveUrl={(p) => resolveImageUrl(p, false)}
          onSelect={(item) => loadImage(item.path, item.name, gallery.indexOf(item))}
          onPointerEnter={clearHideTimer}
          onPointerLeave={resetHideControlsTimer}
        />
      )}

      {/* 右侧图片属性抽屉 */}
      {showInfoModal && (
        <ViewerInfoDrawer
          imageInfo={imageInfo}
          imageTitle={imageTitle}
          naturalSize={naturalSize}
          scale={viewport.scale * baseScale}
          onClose={() => setShowInfoModal(false)}
          onCopyImage={() => void copyImage()}
          onCopyPath={() => void copyPath()}
          onRevealInFolder={
            isDesktop() && currentPath
              ? () => {
                  api.revealPathInFolder(currentPath).catch((err) => triggerToast(`定位文件失败: ${err}`));
                }
              : undefined
          }
          onPointerEnter={clearHideTimer}
          onPointerLeave={resetHideControlsTimer}
        />
      )}

      {/* 轻提示 Toast */}
      {toastMessage && <div className="maobu-viewer-toast">{toastMessage}</div>}
    </div>
  );
}
