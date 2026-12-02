import { useEffect, useRef } from "react";
import { listen } from "@tauri-apps/api/event";
import { isDesktop } from "../api";

/** A reused window can receive a newer file while its startup snapshot is in flight. */
export function useFileWindow(
  eventName: string,
  currentFile: () => Promise<[string, string | null] | null>,
  openFile: (file: string, title?: string) => void,
  reportError: (message: string) => void,
  revision: { current: number },
  initialFile?: string,
  initialTitle?: string,
) {
  const initial = useRef({ file: initialFile, title: initialTitle });
  useEffect(() => {
    let disposed = false;
    let stop: (() => void) | undefined;
    let request = 0;
    const params = new URLSearchParams(window.location.search);
    const file = initial.current.file || params.get("file");
    const title = initial.current.title || params.get("title") || undefined;
    const startingRevision = revision.current;
    const openInitial = () => { if (file) openFile(file, title); };
    if (!isDesktop()) {
      openInitial();
      return;
    }
    const readCurrentFile = async (startup: boolean) => {
      const ticket = ++request;
      const beforeRead = revision.current;
      const stale = () => disposed || request !== ticket || revision.current !== beforeRead;
      try {
        const latest = await currentFile();
        if (stale()) return;
        if (latest?.[0]) openFile(latest[0], latest[1] || undefined);
        else if (startup) openInitial();
      } catch {
        if (stale()) return;
        if (startup && file) openInitial();
        else reportError("无法读取当前文件，请重新打开文件");
      }
    };
    void (async () => {
      try {
        const unsubscribe = await listen<{ file?: string; title?: string; refresh?: boolean }>(eventName, ({ payload }) => {
          if (disposed) return;
          if (payload?.refresh === true) void readCurrentFile(false);
          else if (payload?.file) openFile(payload.file, payload.title);
        });
        if (disposed) { unsubscribe(); return; }
        stop = unsubscribe;
      } catch {
        if (!disposed) reportError("无法接收打开文件通知，请重新打开窗口");
      }
      if (!disposed && request === 0 && revision.current === startingRevision) await readCurrentFile(true);
    })();
    return () => { disposed = true; stop?.(); };
  }, [eventName, currentFile, openFile, reportError, revision]);
}
