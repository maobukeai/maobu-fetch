import { useEffect, useState } from "react";
import { listen } from "@tauri-apps/api/event";
import { api, isDesktop } from "../../api";
import type { DownloadTask } from "../../types";

export function isHttpDownloadPreviewSource(source: string): boolean {
  return /^maobu-http-preview-[0-9a-f]{32}$/.test(source);
}

export function useHttpDownloadPreview(task: DownloadTask | undefined): boolean {
  const [availableId, setAvailableId] = useState("");
  const id = task?.id ?? "";
  const candidate = isDesktop() && task?.status === "downloading" && task.task_kind !== "bt"
    && task.accepts_ranges !== false && !task.media?.is_live
    && /\.(mp4|m4v|mov|webm|mkv|mp3|m4a|aac|flac|ogg|opus|wav)$/i.test(task.file_name);

  useEffect(() => {
    if (!candidate) { setAvailableId(""); return; }
    let active = true;
    let changed = 0;
    let stop: (() => void) | undefined;
    void (async () => {
      try {
        const unsubscribe = await listen<{ id: string; ready: boolean }>("http-preview-availability", ({ payload }) => {
          if (!active || payload?.id !== id) return;
          changed++;
          setAvailableId(payload.ready === true ? id : "");
        });
        if (!active) { unsubscribe(); return; }
        stop = unsubscribe;
      } catch { /* The initial capability query works without events. */ }
      if (!active) return;
      const revision = changed;
      try {
        const available = await api.httpDownloadPreviewAvailable(id);
        if (active && changed === revision) setAvailableId(available === true ? id : "");
      } catch { /* Older engines leave the playback action unavailable. */ }
    })();
    return () => { active = false; stop?.(); };
  }, [id, candidate]);

  return candidate && availableId === id;
}
