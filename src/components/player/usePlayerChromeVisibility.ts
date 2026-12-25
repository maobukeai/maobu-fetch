import {
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
  type FocusEvent,
  type MouseEvent,
  type RefObject,
} from "react";
import {
  CHROME_TIMINGS,
  classifyPointerZone,
  resolvePlayerChromeVisibility,
  type PointerZone,
} from "./player-chrome-visibility";

interface UsePlayerChromeVisibilityOptions {
  containerRef: RefObject<HTMLDivElement | null>;
  isPlaying: boolean;
  isMiniMode: boolean;
  isScrubbing: boolean;
  isPlaylistOpen: boolean;
  isAnyMenuOpen: boolean;
}

function isElementFocusVisible(target: EventTarget | null): boolean {
  if (!(target instanceof HTMLElement)) return false;
  try {
    return target.matches(":focus-visible");
  } catch {
    return false;
  }
}

export function usePlayerChromeVisibility({
  containerRef,
  isPlaying,
  isMiniMode,
  isScrubbing,
  isPlaylistOpen,
  isAnyMenuOpen,
}: UsePlayerChromeVisibilityOptions) {
  const [pointerZone, setPointerZone] = useState<PointerZone>("middle");
  const [pointerInsideWindow, setPointerInsideWindow] = useState<boolean>(true);
  const [pointerActive, setPointerActive] = useState<boolean>(false);
  const [isOverDock, setIsOverDock] = useState<boolean>(false);
  const [isOverTitlebar, setIsOverTitlebar] = useState<boolean>(false);
  const [isFocusInsideControls, setIsFocusInsideControls] = useState<boolean>(false);
  const [holdOpen, setHoldOpen] = useState<boolean>(false);

  const holdTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const idleTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const lastClientYRef = useRef<number | null>(null);
  const lastZoneRef = useRef<PointerZone>("middle");
  const wasPlayingRef = useRef<boolean>(isPlaying);

  const clearHoldTimer = useCallback(() => {
    if (holdTimerRef.current) {
      clearTimeout(holdTimerRef.current);
      holdTimerRef.current = null;
    }
  }, []);

  const clearIdleTimer = useCallback(() => {
    if (idleTimerRef.current) {
      clearTimeout(idleTimerRef.current);
      idleTimerRef.current = null;
    }
  }, []);

  const startHoldGrace = useCallback(
    (delayMs: number) => {
      clearHoldTimer();
      setHoldOpen(true);
      holdTimerRef.current = setTimeout(() => {
        holdTimerRef.current = null;
        setHoldOpen(false);
      }, delayMs);
    },
    [clearHoldTimer]
  );

  const notifyActivity = useCallback(() => {
    setPointerInsideWindow(true);
    setPointerActive(true);
    clearIdleTimer();
    idleTimerRef.current = setTimeout(() => {
      idleTimerRef.current = null;
      setPointerActive(false);
    }, CHROME_TIMINGS.peekIdleMs);
  }, [clearIdleTimer]);

  const updateZoneFromClientY = useCallback(
    (clientY: number): PointerZone => {
      lastClientYRef.current = clientY;
      const el = containerRef.current;
      if (!el) return "middle";
      const rect = el.getBoundingClientRect();
      return classifyPointerZone(clientY, rect.top, rect.height, isMiniMode);
    },
    [containerRef, isMiniMode]
  );

  useEffect(() => {
    return () => {
      clearHoldTimer();
      clearIdleTimer();
    };
  }, [clearHoldTimer, clearIdleTimer]);

  // Fix startup/spacebar stuck bar: auto-start grace countdown whenever playback begins.
  useEffect(() => {
    const justStarted = isPlaying && !wasPlayingRef.current;
    wasPlayingRef.current = isPlaying;
    if (justStarted) {
      if (pointerInsideWindow && !isOverDock && pointerZone !== "bottom") {
        startHoldGrace(CHROME_TIMINGS.playStartGraceMs);
      }
    } else if (!isPlaying) {
      clearHoldTimer();
      setHoldOpen(false);
    }
  }, [
    isPlaying,
    pointerInsideWindow,
    isOverDock,
    pointerZone,
    startHoldGrace,
    clearHoldTimer,
  ]);

  // Re-classify last pointer position on window resize / fullscreen / mini-mode changes.
  useEffect(() => {
    const handleResize = () => {
      if (!pointerInsideWindow || lastClientYRef.current === null) return;
      const nextZone = updateZoneFromClientY(lastClientYRef.current);
      lastZoneRef.current = nextZone;
      setPointerZone(nextZone);
    };
    window.addEventListener("resize", handleResize);
    return () => window.removeEventListener("resize", handleResize);
  }, [pointerInsideWindow, updateZoneFromClientY]);

  const handleRootMouseMove = useCallback(
    (e: MouseEvent<HTMLDivElement>) => {
      const nextZone = updateZoneFromClientY(e.clientY);
      const prevZone = lastZoneRef.current;
      lastZoneRef.current = nextZone;
      setPointerZone(nextZone);
      if (
        isPlaying &&
        prevZone === "bottom" &&
        nextZone !== "bottom" &&
        nextZone !== "outside"
      ) {
        startHoldGrace(CHROME_TIMINGS.dockLeaveDelayMs);
      }
      if (nextZone === "bottom") {
        clearHoldTimer();
        setHoldOpen(false);
      }
      notifyActivity();
    },
    [clearHoldTimer, isPlaying, notifyActivity, startHoldGrace, updateZoneFromClientY]
  );

  const handleRootMouseLeave = useCallback(() => {
    lastClientYRef.current = null;
    lastZoneRef.current = "outside";
    clearHoldTimer();
    clearIdleTimer();
    setPointerInsideWindow(false);
    setPointerZone("outside");
    setIsOverDock(false);
    setIsOverTitlebar(false);
    setPointerActive(false);
    setHoldOpen(false);
  }, [clearHoldTimer, clearIdleTimer]);

  // Treat window blur / tab hidden as pointer leaving so paused chrome hides cleanly when switching apps.
  useEffect(() => {
    const handleWindowLeave = () => {
      handleRootMouseLeave();
    };
    const handleVisibility = () => {
      if (document.hidden) handleRootMouseLeave();
    };
    window.addEventListener("blur", handleWindowLeave);
    document.addEventListener("visibilitychange", handleVisibility);
    return () => {
      window.removeEventListener("blur", handleWindowLeave);
      document.removeEventListener("visibilitychange", handleVisibility);
    };
  }, [handleRootMouseLeave]);

  const handleDockMouseEnter = useCallback(() => {
    clearHoldTimer();
    setHoldOpen(false);
    setPointerInsideWindow(true);
    setIsOverDock(true);
  }, [clearHoldTimer]);

  const handleDockMouseLeave = useCallback(
    (e: MouseEvent<HTMLDivElement>) => {
      setIsOverDock(false);
      const nextZone = updateZoneFromClientY(e.clientY);
      lastZoneRef.current = nextZone;
      setPointerZone(nextZone);
      if (nextZone === "outside") {
        clearHoldTimer();
        clearIdleTimer();
        setPointerInsideWindow(false);
        setPointerActive(false);
        setHoldOpen(false);
        return;
      }
      if (isPlaying && nextZone !== "bottom") {
        startHoldGrace(CHROME_TIMINGS.dockLeaveDelayMs);
      }
      notifyActivity();
    },
    [clearHoldTimer, clearIdleTimer, isPlaying, notifyActivity, startHoldGrace, updateZoneFromClientY]
  );

  const handleTitlebarMouseEnter = useCallback(() => {
    setPointerInsideWindow(true);
    setIsOverTitlebar(true);
  }, []);

  const handleTitlebarMouseLeave = useCallback(
    (e: MouseEvent<HTMLDivElement>) => {
      setIsOverTitlebar(false);
      const nextZone = updateZoneFromClientY(e.clientY);
      lastZoneRef.current = nextZone;
      setPointerZone(nextZone);
      if (nextZone === "outside") {
        setPointerInsideWindow(false);
        setPointerActive(false);
        return;
      }
      notifyActivity();
    },
    [notifyActivity, updateZoneFromClientY]
  );

  const handleDockFocusCapture = useCallback((e: FocusEvent<HTMLDivElement>) => {
    if (isElementFocusVisible(e.target)) {
      setIsFocusInsideControls(true);
    }
  }, []);

  const handleDockBlurCapture = useCallback((e: FocusEvent<HTMLDivElement>) => {
    if (!e.currentTarget.contains(e.relatedTarget as Node | null)) {
      setIsFocusInsideControls(false);
    }
  }, []);

  const visibility = useMemo(
    () =>
      resolvePlayerChromeVisibility({
        isPlaying,
        pointerZone,
        pointerActive,
        pointerInsideWindow,
        isOverDock,
        isOverTitlebar,
        isFocusInsideControls,
        isScrubbing,
        isPlaylistOpen,
        isAnyMenuOpen,
        holdOpen,
      }),
    [
      isPlaying,
      pointerZone,
      pointerActive,
      pointerInsideWindow,
      isOverDock,
      isOverTitlebar,
      isFocusInsideControls,
      isScrubbing,
      isPlaylistOpen,
      isAnyMenuOpen,
      holdOpen,
    ]
  );

  return {
    ...visibility,
    notifyActivity,
    handleRootMouseMove,
    handleRootMouseLeave,
    handleDockMouseEnter,
    handleDockMouseLeave,
    handleTitlebarMouseEnter,
    handleTitlebarMouseLeave,
    handleDockFocusCapture,
    handleDockBlurCapture,
  };
}
