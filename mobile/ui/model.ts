import type { DownloadTask, EngineEvent, MobileAppSettings, UpdateProgressEvent } from "./bridge";
import { settingsText } from "./settings-text";

export type SortKey = "最新添加" | "文件名" | "文件大小" | "下载速度" | "完成时间" | "队列顺序";
export type SortDirection = "default" | "asc" | "desc";

export type StatusTab = "全部" | "进行中" | "已完成" | "未完成" | "历史";
export const STATUS_TABS: StatusTab[] = ["全部", "进行中", "已完成", "未完成", "历史"];
export type FileTypeTab = "全部" | "视频" | "图片" | "音频" | "压缩包" | "BT";
export const FILE_TYPE_TABS: FileTypeTab[] = ["全部", "视频", "图片", "音频", "压缩包", "BT"];
export const SPEED_PRESETS: ReadonlyArray<{ label: string; kbps: number }> = [
  { label: "不限速", kbps: 0 },
  { label: "1 MB/s", kbps: 1024 },
  { label: "5 MB/s", kbps: 5120 },
  { label: "10 MB/s", kbps: 10240 },
];

export function sortTasksByKey(list: DownloadTask[], sort: SortKey, direction: SortDirection): DownloadTask[] {
  if (sort === "队列顺序") return [...list].sort((a, b) => a.priority - b.priority || compareQueuePosition(a, b));
  const descending = direction === "desc" || (direction === "default" && sort !== "文件名");
  return [...list].sort((a, b) => {
    if (sort === "完成时间" && Boolean(a.completed_at) !== Boolean(b.completed_at)) return a.completed_at ? -1 : 1;
    if (sort === "文件大小" && (a.total_bytes > 0) !== (b.total_bytes > 0)) return a.total_bytes > 0 ? -1 : 1;
    const comparison = sort === "文件名" ? taskName(a).localeCompare(taskName(b), "zh", { numeric: true })
      : sort === "文件大小" ? a.total_bytes - b.total_bytes
      : sort === "下载速度" ? a.speed - b.speed
      : sort === "完成时间" ? (a.completed_at ?? 0) - (b.completed_at ?? 0)
      : a.created_at - b.created_at;
    return (descending ? -comparison : comparison) || b.created_at - a.created_at || a.id.localeCompare(b.id);
  });
}

export type QueueDirection = "up" | "down";

function compareQueuePosition(a: DownloadTask, b: DownloadTask): number {
  return a.queue_position - b.queue_position || b.created_at - a.created_at || a.id.localeCompare(b.id);
}

export function queueMoveAvailability(tasks: DownloadTask[], current: DownloadTask): { up: boolean; down: boolean; position: number; count: number } | null {
  if (!waitingInQueue(current)) return null;
  const group = samePriorityWaitingQueue(tasks, current.priority);
  const index = group.findIndex(task => task.id === current.id);
  return index < 0 ? null : { up: index > 0, down: index + 1 < group.length, position: index + 1, count: group.length };
}

export function samePriorityWaitingQueue(tasks: readonly DownloadTask[], priority: number): DownloadTask[] {
  return tasks.filter(task => task.priority === priority && waitingInQueue(task))
    .sort(compareQueuePosition);
}

function waitingInQueue(task: DownloadTask): boolean {
  return task.status === "queued" || task.status === "scheduled";
}

export function isTaskEvent(e: EngineEvent): boolean {
  return e.name === "snapshot" || e.name === "task-removed" || e.name === "queue-updated"
    || e.name === "queue-priority-updated" || e.name === "queue-position-updated"
    || Boolean(e.payload && typeof e.payload === "object" && "task" in e.payload);
}

export const labels: Record<string, string> = {
  queued: "排队中", downloading: "下载中", paused: "已暂停", completed: "已完成", failed: "失败",
  cancelled: "已取消", scheduled: "已计划", verifying: "校验中", interrupted: "已中断",
  "waiting-network": "等待网络", "remote-changed": "资源已变更", "paused-by-low-disk": "存储空间不足",
  "paused-by-metered": "流量暂停",
};

export const active = (task: DownloadTask) => ["queued", "downloading", "verifying", "waiting-network"].includes(task.status);
export const canPauseTask = (task: DownloadTask) => ["queued", "downloading", "waiting-network", "scheduled"].includes(task.status);
export const canResumeTask = (task: DownloadTask) => ["paused", "failed", "interrupted", "paused-by-low-disk", "paused-by-metered"].includes(task.status);

export type RecoverTaskAction = "resume" | "retry";
export const recoverTaskAction = (task: DownloadTask): RecoverTaskAction => task.status === "failed" ? "retry" : "resume";
export type TaskControlAction = "pause" | "redownload" | RecoverTaskAction;

export function taskControl(task: DownloadTask): { action: TaskControlAction; label: string } | undefined {
  switch (task.status) {
    case "completed":
    case "verifying": return;
    case "remote-changed": return { action: "redownload", label: "从头下载" };
    case "cancelled": return { action: "redownload", label: "重新下载" };
    case "scheduled": return { action: "pause", label: "暂停计划" };
    case "failed": return { action: "retry", label: "重试下载" };
    default: return canPauseTask(task) ? { action: "pause", label: "暂停下载" } : { action: "resume", label: "继续下载" };
  }
}

export const canRedownloadCompletedTask = (task: DownloadTask) => task.status === "completed"
  && task.task_kind !== "bt" && task.source !== "telegram-authorized";
export const taskName = (t: DownloadTask) => t.task_kind === "bt" && !t.bt_meta?.metadata_ready ? "待获取" : t.file_name;
export const isMagnetUrl = (url: string) => /^magnet:/i.test(url.trim());
export const isBtMetadataFetching = (t: DownloadTask) =>
  t.task_kind === "bt"
  && t.status === "downloading"
  && (Boolean(t.bt_runtime?.fetching_metadata) || (t.total_bytes === 0 && !t.bt_meta?.metadata_ready));

export function taskSavedLocation(t: DownloadTask): string {
  const extra = t as DownloadTask & { saved_location?: string; save_dir_label?: string };
  return extra.saved_location || extra.save_dir_label || "";
}

export function taskDomain(t: DownloadTask): string {
  try { return new URL(t.url).hostname.toLowerCase(); } catch { return ""; }
}

export function taskSearchTerm(query: string): string {
  const text = query.trim();
  if (/^https?:\/\//i.test(text)) {
    try {
      const url = new URL(text);
      // Compare with the redacted link in the task snapshot.
      return (url.origin + url.pathname).toLowerCase();
    } catch { /* Keep partial URLs searchable as ordinary text. */ }
  }
  return text.toLowerCase();
}

export function matchesStatusTab(t: DownloadTask, tab: StatusTab, archived?: ReadonlySet<string>): boolean {
  const history = t.status === "cancelled" || archived?.has(t.id) === true;
  if (tab === "历史") return history;
  if (history) return false;
  if (tab === "全部") return true;
  if (tab === "进行中") return active(t);
  if (tab === "已完成") return t.status === "completed";
  return !active(t) && t.status !== "completed";
}

export function computeStatusCounts(tasks: DownloadTask[], archived?: ReadonlySet<string>): Record<StatusTab, number> {
  const result: Record<StatusTab, number> = { "全部": 0, "进行中": 0, "已完成": 0, "未完成": 0, "历史": 0 };
  for (const task of tasks) {
    if (matchesStatusTab(task, "历史", archived)) { result["历史"]++; continue; }
    result["全部"]++;
    result[active(task) ? "进行中" : task.status === "completed" ? "已完成" : "未完成"]++;
  }
  return result;
}

export function matchesFileType(t: DownloadTask, type: FileTypeTab): boolean {
  if (type === "全部") return true;
  if (type === "BT") return t.task_kind === "bt";
  const name = taskName(t);
  if (type === "视频") return !!t.media?.is_live || /\.(mp4|mkv|webm|ts|mov|flv|m4v|avi)$/i.test(name);
  if (type === "图片") return /\.(png|jpg|jpeg|webp|gif|bmp|avif)$/i.test(name);
  if (type === "音频") return /\.(mp3|m4a|ogg|opus|wav|aac|flac)$/i.test(name);
  if (type === "压缩包") return /\.(zip|rar|7z|tar|gz|xz|bz2|iso|apk)$/i.test(name);
  return true;
}

export function bytes(n: number) {
  if (!Number.isFinite(n) || n <= 0) return "0 B";
  const i = Math.min(4, Math.floor(Math.log(n) / Math.log(1024)));
  return (n / 1024 ** i).toFixed(i === 0 ? 0 : 1) + " " + ["B", "KB", "MB", "GB", "TB"][i];
}

export function previewKind(name: string): "image" | "video" | "audio" | null {
  const ext = name.split(".").pop()?.toLowerCase() || "";
  if (["jpg", "jpeg", "png", "webp", "gif", "bmp", "avif"].includes(ext)) return "image";
  if (["mp4", "m4v", "webm", "mkv", "flv", "ts", "mov"].includes(ext)) return "video";
  if (["mp3", "m4a", "ogg", "opus", "wav", "aac", "flac"].includes(ext)) return "audio";
  return null;
}

const PROXY_URL_ERRORS = {
  AddressInvalid: "请输入含协议和端口的代理地址",
  SchemeInvalid: "代理地址应使用 HTTP、HTTPS 或 SOCKS5，且不含账号密码",
} as const;

export function validateProxyUrl(
  raw: string,
  errorText = (reason: keyof typeof PROXY_URL_ERRORS): string => PROXY_URL_ERRORS[reason],
): string {
  const trimmed = raw.trim();
  let parsed: URL;
  try { parsed = new URL(trimmed); }
  catch { throw new Error(errorText("AddressInvalid")); }
  if (!["http:", "https:", "socks5:", "socks5h:"].includes(parsed.protocol) || parsed.username || parsed.password) {
    throw new Error(errorText("SchemeInvalid"));
  }
  return trimmed;
}

export function retryPolicyFromSettings(value: MobileAppSettings): NonNullable<MobileAppSettings["default_retry_policy"]> {
  return value.default_retry_policy ?? {
    connection_timeout_secs: 60,
    task_timeout_secs: null,
    backoff: "exponential",
    max_retries: value.default_retry_max ?? 5,
    initial_backoff_ms: value.default_retry_base_ms ?? 1000,
    max_backoff_ms: value.default_retry_max_ms ?? 60000,
  };
}

export function buildSettingsSavePayload(value: MobileAppSettings, proxyPasswordInput: string, clearProxyPwd: boolean) {
  if (value.proxy_mode === "manual") validateProxyUrl(value.proxy_url || "", reason => settingsText(`proxy${reason}`));
  const seedRatio = value.bt_seed_ratio ?? 1;
  if (!Number.isFinite(seedRatio) || seedRatio < 0) throw new Error(settingsText("invalidSeedRatio"));
  const listenPort = value.bt_listen_port ?? 0;
  if (!Number.isInteger(listenPort) || (listenPort !== 0 && (listenPort < 1024 || listenPort > 65535 || listenPort === 17433))) {
    throw new Error(settingsText("invalidBtPort"));
  }
  const retryPolicy = retryPolicyFromSettings(value);
  return {
    concurrent_downloads: value.concurrent_downloads,
    connections_per_download: value.connections_per_download,
    speed_limit_kbps: value.speed_limit_kbps,
    scheduled_limit: value.scheduled_limit,
    default_collision_policy: value.default_collision_policy,
    open_file_action: value.open_file_action === "system" ? "system" : "builtin",
    low_memory_mode: value.low_memory_mode,
    verify_after_download: value.verify_after_download,
    bt_seed_enabled: value.bt_seed_enabled,
    bt_seed_ratio: seedRatio,
    bt_upload_limit_kbps: value.bt_upload_limit_kbps,
    bt_tracker_subscribe_url: value.bt_tracker_subscribe_url?.trim(),
    bt_extra_trackers: value.bt_extra_trackers,
    bt_dht_enabled: value.bt_dht_enabled !== false,
    bt_listen_port: listenPort,
    live_remux_mp4: value.live_remux_mp4 !== false,
    proxy_mode: value.proxy_mode,
    proxy_url: value.proxy_url,
    proxy_username: value.proxy_username || "",
    proxy_password: proxyPasswordInput || undefined,
    proxy_clear_password: clearProxyPwd || undefined,
    metered_auto_pause: value.metered_auto_pause !== false,
    notifications: value.notifications !== false,
    notify_on_complete: value.notify_on_complete !== false,
    notify_on_failure: value.notify_on_failure !== false,
    completion_sound_enabled: value.notify_sound_enabled ?? value.completion_sound_enabled ?? true,
    notify_failure_sound_enabled: value.notify_failure_sound_enabled === true,
    max_retries: retryPolicy.max_retries,
    default_retry_policy: retryPolicy,
  };
}

export function parseUpdateProgress(payload: unknown): UpdateProgressEvent | null {
  if (!payload || typeof payload !== "object") return null;
  const p = payload as Record<string, unknown>;
  const downloaded = Number(p.downloaded);
  const total = Number(p.total);
  if (!Number.isFinite(downloaded) || !Number.isFinite(total)) return null;
  const percent = typeof p.percent === "number" ? p.percent : total > 0 ? Math.min(100, Math.round((downloaded * 100) / total)) : 0;
  const stage = p.stage === "verifying" || p.stage === "ready" ? p.stage : "downloading";
  return { kind: p.kind === "extension" ? "extension" : "app", downloaded, total, percent, stage };
}

export function applyEvents(current: DownloadTask[], events: EngineEvent[]) {
  const map = new Map(current.map(t => [t.id, t]));
  for (const { name, payload } of events) {
    if (name === "snapshot" && Array.isArray(payload)) { map.clear(); for (const t of payload) map.set(t.id, t); }
    else if (name === "task-removed") map.delete(typeof payload === "string" ? payload : (payload as { id: string }).id);
    else if (name === "queue-updated" && Array.isArray(payload)) {
      payload.forEach((id, index) => {
        const task = typeof id === "string" ? map.get(id) : undefined;
        if (task && task.queue_position !== index) map.set(id, { ...task, queue_position: index });
      });
    }
    else if (name === "queue-priority-updated" && Array.isArray(payload)) {
      for (const { id, priority, queue_position } of payload) {
        const task = map.get(id);
        if (task) map.set(id, { ...task, priority, queue_position });
      }
    }
    else if (name === "queue-position-updated" && Array.isArray(payload)) {
      for (const patch of payload) {
        const task = typeof patch?.id === "string" ? map.get(patch.id) : undefined;
        if (task && Number.isSafeInteger(patch.queue_position) && task.queue_position !== patch.queue_position) {
          map.set(task.id, { ...task, queue_position: patch.queue_position });
        }
      }
    }
    else if (payload && typeof payload === "object" && "task" in payload) {
      const task = payload.task as DownloadTask;
      map.set(task.id, task);
    }
  }
  return Array.from(map.values());
}

const LINK_TOKEN_RE = /(?:https?:\/\/|magnet:\?|tg:\/\/(?:resolve|privatepost)\?)[^\s<>"'“”‘’《》，。；、！？：【】（）「」『』]+/gi;
const TRAILING_PUNCTUATION_RE = /[.,;:!?，。；、！？：）】》」』’”'"`]+$/;
const BARE_LINK_PREFIX_RE = /^(?:https?:\/\/|magnet:\?|tg:\/\/(?:resolve|privatepost)\?)$/i;

function countOccurrences(text: string, target: string): number {
  let count = 0;
  for (let i = 0; i < text.length; i++) {
    if (text[i] === target) count++;
  }
  return count;
}

function trimTrailingUrlPunctuation(raw: string): string {
  let value = raw;
  while (value.length > 0) {
    const stripped = value.replace(TRAILING_PUNCTUATION_RE, "");
    if (stripped !== value) {
      value = stripped;
      continue;
    }
    const last = value[value.length - 1];
    if (last === ")" && countOccurrences(value, ")") > countOccurrences(value, "(")) {
      value = value.slice(0, -1);
      continue;
    }
    if (last === "]" && countOccurrences(value, "]") > countOccurrences(value, "[")) {
      value = value.slice(0, -1);
      continue;
    }
    if (last === "}" && countOccurrences(value, "}") > countOccurrences(value, "{")) {
      value = value.slice(0, -1);
      continue;
    }
    break;
  }
  return value;
}

export function links(text: string) {
  const matches = text.match(LINK_TOKEN_RE) || [];
  const extracted = matches
    .map(trimTrailingUrlPunctuation)
    .filter(value => value.length > 0 && !BARE_LINK_PREFIX_RE.test(value));
  return [...new Set(extracted)];
}

export function platform(url: string) {
  if (/^tg:\/\/(?:resolve|privatepost)\?/i.test(url)) return "Telegram";
  let host = "";
  let pikPakShare = false;
  try {
    const parsed = new URL(url);
    host = parsed.hostname.toLowerCase();
    if (
      host === "t.me" || host === "www.t.me"
      || host === "telegram.me" || host === "www.telegram.me"
      || host === "telegram.dog" || host === "www.telegram.dog"
    ) return "Telegram";
    if (/\.(mp4|mp3|mov|m4a|webm|m3u8|mpd|zip|apk|pdf|torrent|jpg|png|webp)$/i.test(parsed.pathname)) return "";
    pikPakShare = /^\/s\/[a-z0-9_-]+(?:\/|$)/i.test(parsed.pathname);
    if (/(^|\.)(x|twitter)\.com$/.test(host) && parsed.pathname.startsWith("/i/spaces/")) return "X Spaces";
  } catch { return ""; }
  const domain = (suffix: string) => host === suffix || host.endsWith("." + suffix);
  if ([
    "x.com", "twitter.com", "t.co",
    "fxtwitter.com", "vxtwitter.com", "fixupx.com", "fixvx.com", "twittpr.com",
  ].some(domain)) return "X / Twitter";
  if (domain("douyin.com") || domain("iesdouyin.com") || domain("douyinliving.com") || host === "webcast.amemv.com") return "抖音";
  if (domain("pan.quark.cn") || domain("drive.quark.cn")) return "quark";
  if (domain("pan.baidu.com") || domain("yun.baidu.com")) return "baidupan";
  if ((pikPakShare && (domain("mypikpak.com") || domain("mypikpak.net"))) || domain("pikpak.me")) return "pikpak";
  if (["123pan.com", "123pan.cn", "123592.com", "123684.com", "123685.com", "123865.com", "123912.com", "123952.com"].some(domain)) return "pan123";
  if (domain("ilanzou.com") || /(^|\.)lanzou[a-z]?\.(?:com|cn|net)$/.test(host) || /(^|\.)lanzo[a-z]?\.(?:com|cn|net)$/.test(host)) return "lanzou";
  if (["bilibili.com", "b23.tv", "bili2233.cn", "youtube.com", "youtu.be", "tiktok.com", "kuaishou.com", "gifshow.com", "kwai.com", "chenzhongtech.com",
    "xiaohongshu.com", "rednote.com", "redbook.com", "xhslink.com", "xhslink.cn", "ixigua.com", "instagram.com",
    "video.weibo.com", "weibo.com", "weibo.cn", "t.cn", "vimeo.com", "facebook.com", "twitch.tv"
  ].some(domain)) return "网页媒体";
  return "";
}
export const drives = ["baidupan", "quark", "pikpak", "lanzou", "pan123"];
