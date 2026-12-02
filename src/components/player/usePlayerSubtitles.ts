import { useCallback, useRef, useState } from "react";
import { api } from "../../api";
import type { SubtitleItem } from "../../types";
import { parseAnySubtitles, type SubtitleCue } from "./SubtitleParser";

export function usePlayerSubtitles(toast: (message: string) => void) {
  const [subtitles, setSubtitles] = useState<SubtitleCue[]>([]);
  const [subtitleName, setSubtitleName] = useState("");
  const [activeSubtitlePath, setActiveSubtitlePath] = useState("");
  const [matchedSubtitles, setMatchedSubtitles] = useState<SubtitleItem[]>([]);
  const files = useRef(new Map<string, File>());
  const selection = useRef(0);
  const video = useRef(0);

  const clearSubtitle = useCallback(() => {
    selection.current++;
    setSubtitles([]);
    setSubtitleName("");
    setActiveSubtitlePath("");
  }, []);

  const resetSubtitles = useCallback(() => {
    video.current++;
    files.current.clear();
    setMatchedSubtitles([]);
    clearSubtitle();
  }, [clearSubtitle]);

  const loadSubtitleFile = useCallback(async (item: SubtitleItem, notify = true) => {
    const request = ++selection.current;
    try {
      const local = files.current.get(item.path);
      const content = local ? await local.text() : await api.playerReadSubtitleContent(item.path);
      if (selection.current !== request) return;
      const cues = parseAnySubtitles(content, item.ext);
      if (!cues.length) {
        if (notify) toast("字幕文件中没有可识别的时间轴");
        return;
      }
      setSubtitles(cues);
      setSubtitleName(item.name);
      setActiveSubtitlePath(item.path);
      if (notify) toast(`已加载外挂字幕：${item.name}（${cues.length} 条）`);
    } catch {
      if (selection.current === request && notify) toast("无法读取字幕，请重新选择文件");
    }
  }, [toast]);

  const importSubtitle = useCallback((file: File) => {
    const item = { path: "local:" + file.name, name: file.name, ext: file.name.split(".").pop() || "srt" };
    files.current.set(item.path, file);
    setMatchedSubtitles(previous => [item, ...previous.filter(sub => sub.path !== item.path)]);
    void loadSubtitleFile(item);
  }, [loadSubtitleFile]);

  const scanSubtitles = useCallback(async (path: string) => {
    const owner = video.current, beforeScan = selection.current;
    try {
      const list = await api.playerGetMatchedSubtitles(path);
      if (video.current !== owner) return;
      setMatchedSubtitles(previous => [...previous.filter(item => files.current.has(item.path)), ...list]);
      if (list.length && selection.current === beforeScan) await loadSubtitleFile(list[0], false);
    } catch {
      if (video.current === owner) toast("无法扫描同目录字幕，可手动导入");
    }
  }, [loadSubtitleFile, toast]);

  return { subtitles, subtitleName, activeSubtitlePath, matchedSubtitles, loadSubtitleFile,
    importSubtitle, scanSubtitles, clearSubtitle, resetSubtitles };
}
