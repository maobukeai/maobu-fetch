import { clampScale, type ViewerPosition } from "../../../src/components/viewer/image-viewer-model";

import { mediaText, type MediaText } from "../media-text";

export const MOBILE_VIEWER_MIN_SCALE = 0.5;
export const MOBILE_VIEWER_MAX_SCALE = 6;

export interface TouchPoint {
  x: number;
  y: number;
}

export interface ImageSize { w: number; h: number }

export function pinchDistance(a: TouchPoint, b: TouchPoint): number {
  return Math.hypot(b.x - a.x, b.y - a.y);
}

export function clampMobileScale(scale: number): number {
  const clamped = clampScale(scale);
  return Math.min(MOBILE_VIEWER_MAX_SCALE, Math.max(MOBILE_VIEWER_MIN_SCALE, clamped));
}

export function normalizeRotation(deg: number): number {
  if (!Number.isFinite(deg)) return 0;
  return ((Math.round(deg / 90) * 90) % 360 + 360) % 360;
}

export function clampPanPosition(
  pos: ViewerPosition,
  image: ImageSize,
  stage: ImageSize,
  scale: number,
  rotation: number,
): ViewerPosition {
  if (stage.w <= 0 || stage.h <= 0) return { x: 0, y: 0 };
  const bounds = rotatedSize(image, rotation);
  const maxX = Math.max(0, (bounds.w * scale - stage.w) / 2);
  const maxY = Math.max(0, (bounds.h * scale - stage.h) / 2);
  return {
    x: Math.max(-maxX, Math.min(maxX, pos.x)),
    y: Math.max(-maxY, Math.min(maxY, pos.y)),
  };
}

function rotatedSize(size: ImageSize, rotation: number): ImageSize {
  return rotation % 180 === 0 ? size : { w: size.h, h: size.w };
}

export function imageFitScale(image: ImageSize, stage: ImageSize, rotation: number): number {
  const bounds = rotatedSize(image, rotation);
  if (bounds.w <= 0 || bounds.h <= 0 || stage.w <= 0 || stage.h <= 0) return 1;
  return Math.min(1, stage.w / bounds.w, stage.h / bounds.h);
}

export function anchoredImagePan(position: ViewerPosition, start: TouchPoint, end: TouchPoint, ratio: number): ViewerPosition {
  return { x: end.x - (start.x - position.x) * ratio, y: end.y - (start.y - position.y) * ratio };
}

export function detectHorizontalSwipe(
  deltaX: number,
  deltaY: number,
  scale: number,
  threshold = 54
): -1 | 0 | 1 {
  if (scale > 1.05) return 0;
  if (Math.abs(deltaX) < threshold || Math.abs(deltaX) < Math.abs(deltaY) * 1.35) {
    return 0;
  }
  return deltaX < 0 ? 1 : -1;
}

export function formatSourceHost(url: string, viewText: MediaText = mediaText): string {
  if (!url) return viewText("viewer.localImport");
  try {
    return new URL(url).hostname || viewText("viewer.unknownSource");
  } catch {
    return viewText("viewer.localImport");
  }
}
