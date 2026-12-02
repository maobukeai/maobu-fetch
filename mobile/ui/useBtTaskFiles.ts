import { useEffect, useRef, useState, type RefObject } from "react";
import { call, type BtFileEntry } from "./bridge";

const REFRESH_MS = 900;

interface FileReading {
  key: string;
  rows: BtFileEntry[] | null;
  failed: boolean;
}

export function useBtTaskFiles(taskId: string, requestKey: string, enabled: boolean, progressRevision: string,
  panel?: RefObject<HTMLDetailsElement | null>) {
  const [reading, setReading] = useState<FileReading | null>(null);
  const inFlight = useRef(false);
  const lastReadAt = useRef(-Infinity);
  const controls = useRef<{ request: () => void; drain: () => void } | null>(null);

  useEffect(() => {
    if (!requestKey) { setReading(null); return; }
    if (!enabled) return;
    let stopped = false;
    let requested = false;
    let timer: number | undefined;

    function visible() {
      if (document.hidden) return false;
      if (!panel) return true;
      const node = panel.current;
      return node?.open === true && node.closest(".sheet")?.getAttribute("data-state") !== "closing";
    }

    function drain() {
      if (stopped || !requested || inFlight.current || timer !== undefined || !visible()) return;
      const delay = REFRESH_MS - (performance.now() - lastReadAt.current);
      if (delay > 0) {
        timer = window.setTimeout(() => { timer = undefined; drain(); }, delay);
        return;
      }
      requested = false;
      inFlight.current = true;
      lastReadAt.current = performance.now();
      void read();
    }

    async function read() {
      try {
        const rows = await call<BtFileEntry[]>("bt_task_files", { id: taskId });
        if (!stopped && visible()) setReading({ key: requestKey, rows, failed: false });
      } catch {
        if (!stopped && visible()) {
          setReading(previous => ({ key: requestKey, rows: previous?.key === requestKey ? previous.rows : null, failed: true }));
        }
      } finally {
        inFlight.current = false;
        controls.current?.drain();
      }
    }

    function request() {
      requested = true;
      drain();
    }

    controls.current = { request, drain };
    document.addEventListener("visibilitychange", request);
    return () => {
      stopped = true;
      window.clearTimeout(timer);
      document.removeEventListener("visibilitychange", request);
      controls.current = null;
    };
  }, [taskId, requestKey, enabled, panel]);

  useEffect(() => { controls.current?.request(); }, [taskId, requestKey, enabled, progressRevision]);

  const current = reading?.key === requestKey ? reading : null;
  return {
    rows: current?.rows ?? null,
    failed: current?.failed === true,
    refresh: () => controls.current?.request(),
  };
}
