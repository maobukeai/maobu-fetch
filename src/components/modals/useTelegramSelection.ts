import { useState } from "react";
import { api } from "../../api";
import { mergeTelegramPosts, TELEGRAM_MESSAGE_LIMIT, telegramFiles, type TelegramScanResult } from "../../telegram-downloads";

function localDaysAgo(days: number) {
  const now = new Date();
  const target = new Date(now.valueOf() - days * 86_400_000 - now.getTimezoneOffset() * 60_000);
  return target.toISOString().slice(0, 10);
}

export function useTelegramSelection() {
  const [dateFrom, setDateFrom] = useState(() => localDaysAgo(7));
  const [dateTo, setDateTo] = useState(() => localDaysAgo(0));
  const [history, setHistory] = useState<TelegramScanResult>();
  const [preview, setPreview] = useState<TelegramScanResult>();
  const [messages, setMessages] = useState(new Set<string>());
  const [selected, setSelected] = useState(new Set<string>());
  const [queued, setQueued] = useState(new Set<string>());
  const files = telegramFiles(preview?.posts || []).filter(file => !queued.has(file.url));

  function reset() {
    setHistory(undefined);
    setPreview(undefined);
    setMessages(new Set());
    setSelected(new Set());
    setQueued(new Set());
  }

  function changeDate(start: boolean, value: string) {
    if (start) setDateFrom(value);
    else setDateTo(value);
    reset();
  }

  function applyDatePreset(days: number) {
    setDateFrom(localDaysAgo(days));
    setDateTo(localDaysAgo(0));
    reset();
  }

  async function findMessages(scope: string, before?: number) {
    if (!dateFrom || !dateTo || dateFrom > dateTo) throw new Error("请选择有效的起止日期");
    const response = await api.telegramScan({
      scope_url: scope, date_from: dateFrom, date_to: dateTo,
      utc_offset_minutes: -new Date().getTimezoneOffset(), before,
    });
    setHistory(current => ({ ...response, posts: mergeTelegramPosts(before ? current?.posts || [] : [], response.posts) }));
    setMessages(current => new Set([...(before ? current : []), ...response.posts.map(post => post.url)]));
    setPreview(undefined);
    setSelected(new Set());
  }

  async function inspect(urls: string[]) {
    if (!urls.length) throw new Error("请至少勾选一条消息");
    let posts: TelegramScanResult["posts"] = [];
    let truncated = false;
    for (let offset = 0; offset < urls.length; offset += TELEGRAM_MESSAGE_LIMIT) {
      const result = await api.telegramScan({ urls: urls.slice(offset, offset + TELEGRAM_MESSAGE_LIMIT) });
      posts = mergeTelegramPosts(posts, result.posts);
      truncated ||= Boolean(result.truncated);
      setPreview({ posts, truncated });
      setSelected(new Set(telegramFiles(posts).map(file => file.key)));
    }
  }

  function selectMessage(url: string, active: boolean) {
    setMessages(current => withSelection(current, url, active));
    clearPreview();
  }

  function clearPreview() {
    setPreview(undefined);
    setSelected(new Set());
  }

  function selectFile(key: string, active: boolean) {
    setSelected(current => withSelection(current, key, active));
  }

  function markQueued(urls: string[]) {
    setQueued(current => new Set([...current, ...urls]));
  }

  return {
    dateFrom, dateTo, changeDate, applyDatePreset, messages, selectMessage,
    history, preview, files, selected, selectFile, setSelected, markQueued,
    findMessages, inspect, reset, clearPreview,
  };
}

function withSelection(current: Set<string>, value: string, active: boolean) {
  const next = new Set(current);
  if (active) next.add(value);
  else next.delete(value);
  return next;
}
