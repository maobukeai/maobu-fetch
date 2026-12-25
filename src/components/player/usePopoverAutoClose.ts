import {
  useCallback,
  useEffect,
  useRef,
  type FocusEvent,
  type MouseEvent,
  type PointerEvent,
} from "react";
import {
  POPOVER_CLOSE_DELAYS,
  isTextEditingTarget,
  shouldAutoClosePopover,
  type PlayerPopoverKey,
} from "./popover-auto-close";

interface UsePopoverAutoCloseOptions {
  activePopover: PlayerPopoverKey | null;
  onClosePopover: (key: PlayerPopoverKey) => void;
}

/**
 * Auto-closes player dock popovers shortly after the pointer leaves both the
 * trigger button and its floating panel, while keeping them locked open during
 * slider drags or text input editing. Playlist drawer is intentionally excluded.
 */
export function usePopoverAutoClose({
  activePopover,
  onClosePopover,
}: UsePopoverAutoCloseOptions) {
  const activeRef = useRef<PlayerPopoverKey | null>(activePopover);
  const onCloseRef = useRef(onClosePopover);
  onCloseRef.current = onClosePopover;

  const timerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const hoveredKeyRef = useRef<PlayerPopoverKey | null>(null);
  const draggingKeyRef = useRef<PlayerPopoverKey | null>(null);
  const editingKeyRef = useRef<PlayerPopoverKey | null>(null);

  const clearTimer = useCallback(() => {
    if (timerRef.current !== null) {
      clearTimeout(timerRef.current);
      timerRef.current = null;
    }
  }, []);

  const syncCloseTimer = useCallback(
    (key: PlayerPopoverKey | null) => {
      clearTimer();
      if (!key) return;
      const shouldClose = shouldAutoClosePopover({
        isOpen: activeRef.current === key,
        isHovered: hoveredKeyRef.current === key,
        isDraggingInside: draggingKeyRef.current === key,
        isTextEditing: editingKeyRef.current === key,
      });
      if (!shouldClose) return;
      timerRef.current = setTimeout(() => {
        timerRef.current = null;
        if (
          shouldAutoClosePopover({
            isOpen: activeRef.current === key,
            isHovered: hoveredKeyRef.current === key,
            isDraggingInside: draggingKeyRef.current === key,
            isTextEditing: editingKeyRef.current === key,
          })
        ) {
          onCloseRef.current(key);
        }
      }, POPOVER_CLOSE_DELAYS[key]);
    },
    [clearTimer]
  );

  // Reset transient guards when the active popover changes or closes.
  useEffect(() => {
    activeRef.current = activePopover;
    clearTimer();
    if (draggingKeyRef.current && draggingKeyRef.current !== activePopover) {
      draggingKeyRef.current = null;
    }
    if (editingKeyRef.current && editingKeyRef.current !== activePopover) {
      editingKeyRef.current = null;
    }
  }, [activePopover, clearTimer]);

  // Clear drag guard on global pointer release even when pointer left the panel mid-drag.
  useEffect(() => {
    const releaseDrag = () => {
      const draggedKey = draggingKeyRef.current;
      if (!draggedKey) return;
      draggingKeyRef.current = null;
      syncCloseTimer(draggedKey);
    };
    window.addEventListener("pointerup", releaseDrag, true);
    window.addEventListener("pointercancel", releaseDrag, true);
    return () => {
      clearTimer();
      window.removeEventListener("pointerup", releaseDrag, true);
      window.removeEventListener("pointercancel", releaseDrag, true);
    };
  }, [clearTimer, syncCloseTimer]);

  const getWrapperProps = useCallback(
    (key: PlayerPopoverKey) => ({
      onMouseEnter: (_e: MouseEvent<HTMLDivElement>) => {
        hoveredKeyRef.current = key;
        if (activeRef.current === key) clearTimer();
      },
      onMouseLeave: (_e: MouseEvent<HTMLDivElement>) => {
        if (hoveredKeyRef.current === key) {
          hoveredKeyRef.current = null;
        }
        syncCloseTimer(key);
      },
      onPointerDownCapture: (e: PointerEvent<HTMLDivElement>) => {
        if (e.button !== 0 || activeRef.current !== key) return;
        draggingKeyRef.current = key;
        clearTimer();
      },
      onFocusCapture: (e: FocusEvent<HTMLDivElement>) => {
        if (activeRef.current !== key) return;
        if (isTextEditingTarget(e.target as HTMLElement | null)) {
          editingKeyRef.current = key;
          clearTimer();
        }
      },
      onBlurCapture: (e: FocusEvent<HTMLDivElement>) => {
        if (editingKeyRef.current !== key) return;
        const nextFocused = e.relatedTarget as HTMLElement | null;
        if (nextFocused && e.currentTarget.contains(nextFocused) && isTextEditingTarget(nextFocused)) {
          return;
        }
        editingKeyRef.current = null;
        syncCloseTimer(key);
      },
    }),
    [clearTimer, syncCloseTimer]
  );

  return { getWrapperProps };
}
