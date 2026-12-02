import { useCallback, useLayoutEffect, useRef, useState } from "react";
import { canSkipIntro, canSkipOutro } from "../../../src/components/player/skip/SkipIntroOutroManager";
import type { ResolvedSkipSettings } from "../../../src/components/player/skip/SkipTypes";

const NOTICE_SECONDS = 5;
type OutroDecision = "available" | "shown" | "retry";

export type PlayerSkipNotice =
  | { type: "intro"; seconds: number }
  | { type: "outro"; countdown: number; nextId: string };

export function usePlayerSkipControls(sourceId: string, isPreview: boolean) {
  const [notice, setNotice] = useState<PlayerSkipNotice | null>(null);
  const liveNotice = useRef<PlayerSkipNotice | null>(null);
  const timer = useRef<number | undefined>(undefined);
  const skipped = useRef<{ intro: boolean; outro: OutroDecision }>({ intro: false, outro: "available" });

  const showNotice = useCallback((value: PlayerSkipNotice | null) => {
    liveNotice.current = value;
    setNotice(value);
  }, []);

  const clearNotice = useCallback(() => {
    window.clearTimeout(timer.current);
    if (skipped.current.outro === "retry") skipped.current.outro = "shown";
    if (liveNotice.current) showNotice(null);
  }, [showNotice]);

  const stopOutro = useCallback((allowNewCountdown = false) => {
    if (liveNotice.current?.type !== "outro") {
      if (!allowNewCountdown && skipped.current.outro === "retry") skipped.current.outro = "shown";
      return;
    }
    clearNotice();
    if (allowNewCountdown) skipped.current.outro = "retry";
  }, [clearNotice]);

  useLayoutEffect(() => {
    clearNotice();
    skipped.current = { intro: false, outro: "available" };
    return () => window.clearTimeout(timer.current);
  }, [sourceId, isPreview, clearNotice]);

  function undoIntro(seek: (seconds: number) => void) {
    if (liveNotice.current?.type !== "intro") return;
    clearNotice();
    seek(0);
  }

  function finishOutro(advance: (id: string) => void) {
    const pending = liveNotice.current;
    if (pending?.type !== "outro") return;
    clearNotice();
    advance(pending.nextId);
  }

  function observePlayback(
    now: number,
    duration: number,
    settings: ResolvedSkipSettings,
    seek: (seconds: number) => void,
    findNext: () => string | undefined,
    advance: (id: string) => void,
  ) {
    if (isPreview || !settings.enabled) return;
    if (canSkipIntro(now, settings.introSeconds, duration, skipped.current.intro)) {
      skipped.current.intro = true;
      seek(settings.introSeconds);
      showNotice({ type: "intro", seconds: settings.introSeconds });
      timer.current = window.setTimeout(clearNotice, NOTICE_SECONDS * 1000);
      return;
    }
    if (!settings.autoPlayNextOnOutro || !canSkipOutro(now, settings.outroSeconds, duration, skipped.current.outro === "shown")) return;
    const nextId = findNext();
    if (!nextId) return;
    skipped.current.outro = "shown";
    clearNotice();
    const deadline = performance.now() + NOTICE_SECONDS * 1000;
    const tick = () => {
      const remaining = deadline - performance.now();
      const countdown = Math.ceil(remaining / 1000);
      if (countdown <= 0) finishOutro(advance);
      else {
        showNotice({ type: "outro", countdown, nextId });
        timer.current = window.setTimeout(tick, remaining - (countdown - 1) * 1000);
      }
    };
    tick();
  }

  return { notice, clearNotice, stopOutro, undoIntro, finishOutro, observePlayback };
}
