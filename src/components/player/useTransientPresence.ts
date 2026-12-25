import { useEffect, useRef, useState } from "react";

/**
 * Keeps the last non-null value mounted during a short exit window so
 * transient player HUD overlays can animate out smoothly on dismissal.
 */
export function useTransientPresence<T>(
  value: T | null,
  exitMs = 180,
): { shown: T | null; leaving: boolean } {
  const [leavingValue, setLeavingValue] = useState<T | null>(null);
  const lastActiveRef = useRef<T | null>(value);

  useEffect(() => {
    if (value !== null) {
      lastActiveRef.current = value;
      setLeavingValue((prev) => (prev === null ? prev : null));
      return;
    }
    const snapshot = lastActiveRef.current;
    if (snapshot === null) return;
    setLeavingValue(snapshot);
    const timer = setTimeout(() => {
      lastActiveRef.current = null;
      setLeavingValue(null);
    }, exitMs);
    return () => clearTimeout(timer);
  }, [value, exitMs]);

  if (value !== null) {
    return { shown: value, leaving: false };
  }
  const activeLeaving = lastActiveRef.current ?? leavingValue;
  return {
    shown: activeLeaving,
    leaving: activeLeaving !== null,
  };
}
