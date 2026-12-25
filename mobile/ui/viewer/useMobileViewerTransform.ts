import { useEffect, useRef, useState, type TouchEvent } from "react";
import type { ViewerPosition } from "../../../src/components/viewer/image-viewer-model";
import { anchoredImagePan, clampMobileScale, clampPanPosition, detectHorizontalSwipe, imageFitScale,
  normalizeRotation, pinchDistance, type ImageSize, type TouchPoint } from "./viewer-gestures";

const CENTER = { x: 0, y: 0 };

export function useMobileViewerTransform(dims: ImageSize, onStep: (delta: -1 | 1) => void) {
  const stageRef = useRef<HTMLDivElement>(null);
  const gesture = useRef({ origin: CENTER, distance: 0, zoom: 1, basePan: CENTER, moved: false, lastTap: 0, lastTouchEndAt: 0 });
  const [stage, setStage] = useState<ImageSize>({ w: 0, h: 0 });
  const [zoom, setZoom] = useState(1);
  const [rotation, setRotation] = useState(0);
  const [pos, setPos] = useState<ViewerPosition>(CENTER);
  const [actual, setActual] = useState(false);
  const fitScale = actual ? 1 : imageFitScale(dims, stage, rotation);
  const renderedScale = fitScale * zoom;
  const travel = clampPanPosition({ x: Infinity, y: Infinity }, dims, stage, renderedScale, rotation);
  const canPan = travel.x > 0 || travel.y > 0;

  useEffect(() => {
    const target = stageRef.current;
    if (!target) return;
    const measure = () => {
      const { width: w, height: h } = target.getBoundingClientRect();
      setStage(current => current.w === w && current.h === h ? current : { w, h });
    };
    const observer = typeof ResizeObserver === "undefined" ? null : new ResizeObserver(measure);
    observer?.observe(target);
    window.addEventListener("resize", measure);
    measure();
    return () => { observer?.disconnect(); window.removeEventListener("resize", measure); };
  }, []);

  useEffect(() => {
    setPos(current => clampPanPosition(current, dims, stage, renderedScale, rotation));
  }, [dims, stage, renderedScale, rotation]);

  const locate = (x: number, y: number): TouchPoint => {
    const box = stageRef.current?.getBoundingClientRect();
    return box ? { x: x - box.left - box.width / 2, y: y - box.top - box.height / 2 } : CENTER;
  };

  function fit() { setActual(false); setZoom(1); setPos(CENTER); }
  function actualSize() { setActual(true); setZoom(1); setPos(CENTER); }
  function reset() { fit(); setRotation(0); gesture.current.lastTap = 0; }
  function rotate() { setRotation(current => normalizeRotation(current + 90)); setPos(CENTER); }

  function updateZoom(nextRaw: number, start = CENTER, end = start, startZoom = zoom, startPan = pos) {
    const next = clampMobileScale(nextRaw);
    const moved = anchoredImagePan(startPan, start, end, next / startZoom);
    setZoom(next);
    setPos(clampPanPosition(moved, dims, stage, fitScale * next, rotation));
  }

  function zoomAt(clientX: number, clientY: number) {
    if (actual || zoom > 1.05) { fit(); return; }
    updateZoom(2.2, locate(clientX, clientY));
  }

  function touchStart(event: TouchEvent<HTMLDivElement>) {
    const g = gesture.current;
    const [a, b] = Array.from(event.touches);
    if (!a || event.touches.length > 2) return;
    g.origin = locate(b ? (a.clientX + b.clientX) / 2 : a.clientX, b ? (a.clientY + b.clientY) / 2 : a.clientY);
    g.distance = b ? pinchDistance({ x: a.clientX, y: a.clientY }, { x: b.clientX, y: b.clientY }) : 0;
    g.zoom = zoom;
    g.basePan = pos;
    g.moved = Boolean(b);
  }

  function touchMove(event: TouchEvent<HTMLDivElement>) {
    const g = gesture.current;
    const [a, b] = Array.from(event.touches);
    if (!a || event.touches.length > 2) return;
    if (b && g.distance > 0) {
      const distance = pinchDistance({ x: a.clientX, y: a.clientY }, { x: b.clientX, y: b.clientY });
      const target = locate((a.clientX + b.clientX) / 2, (a.clientY + b.clientY) / 2);
      updateZoom(g.zoom * distance / g.distance, g.origin, target, g.zoom, g.basePan);
    } else if (!b && g.distance === 0 && canPan) {
      const target = locate(a.clientX, a.clientY);
      if (Math.abs(target.x - g.origin.x) > 4 || Math.abs(target.y - g.origin.y) > 4) g.moved = true;
      const moved = anchoredImagePan(g.basePan, g.origin, target, 1);
      setPos(clampPanPosition(moved, dims, stage, renderedScale, rotation));
    }
  }

  function touchEnd(event: TouchEvent<HTMLDivElement>) {
    const g = gesture.current;
    g.lastTouchEndAt = Date.now();
    if (g.distance > 0 || event.touches.length > 0) {
      if (event.touches.length === 0) { g.distance = 0; g.lastTap = 0; }
      return;
    }
    const point = event.changedTouches[0];
    if (!point) return;
    const end = locate(point.clientX, point.clientY);
    const dx = end.x - g.origin.x, dy = end.y - g.origin.y;
    const swipe = detectHorizontalSwipe(dx, dy, canPan ? 2 : 1);
    if (swipe) { g.lastTap = 0; onStep(swipe); return; }
    if (!g.moved && Math.abs(dx) < 10 && Math.abs(dy) < 10) {
      const now = Date.now();
      if (now - g.lastTap < 280) { zoomAt(point.clientX, point.clientY); g.lastTap = 0; }
      else g.lastTap = now;
    }
  }

  function touchCancel() {
    const g = gesture.current;
    g.lastTouchEndAt = Date.now();
    g.distance = 0;
    g.moved = false;
    g.lastTap = 0;
  }

  function wasRecentTouch() {
    return Date.now() - gesture.current.lastTouchEndAt < 500;
  }

  return { stageRef, fitScale, renderedScale, actual, zoom, rotation, pos, fit, actualSize, reset, rotate,
    updateZoom, zoomAt, touchStart, touchMove, touchEnd, touchCancel, wasRecentTouch };
}
