import type {
  ChapterMatch,
  MediaChapterItem,
  ResolvedSkipSettings,
  SkipIntroOutroConfig,
} from "./SkipTypes";

export const SKIP_CONFIG_STORAGE_KEY = "maobu_player_skip_intro_outro_config";
export const MAX_SKIP_SECONDS = 600;

/** 将秒数限制在允许范围内（0 ~ 600 秒） */
export function clampSkipSeconds(seconds: number): number {
  if (!Number.isFinite(seconds)) return 0;
  return Math.max(0, Math.min(MAX_SKIP_SECONDS, Math.round(seconds)));
}

/**
 * 解析手动输入的片头/片尾跳过时长：
 * 支持纯秒数（如 "90"、"0"、"105s"）以及分:秒格式（如 "1:30"、"02:15"）。
 * 无效输入返回 null。
 */
export function parseSkipDurationInput(raw: string): number | null {
  const text = raw.trim().replace(/[：]/g, ":");
  if (!text) return null;

  if (/^\d+$/.test(text)) {
    return clampSkipSeconds(Number(text));
  }

  const secSuffix = text.match(/^(\d+)\s*[sS秒]$/);
  if (secSuffix) {
    return clampSkipSeconds(Number(secSuffix[1]));
  }

  const mmss = text.match(/^(\d{1,2}):(\d{1,2})$/);
  if (mmss) {
    const mins = Number(mmss[1]);
    const secs = Number(mmss[2]);
    if (secs >= 60) return null;
    return clampSkipSeconds(mins * 60 + secs);
  }

  return null;
}

/** 默认跳过配置：动漫与电视剧的黄金 OP/ED 长度普遍为 90 秒 (01:30) */
export const DEFAULT_SKIP_CONFIG: SkipIntroOutroConfig = {
  enabled: true,
  autoDetect: true,
  defaultIntroSeconds: 90,
  defaultOutroSeconds: 90,
  autoPlayNextOnOutro: true,
  seriesSettings: {},
};

/** 从 localStorage 读取跳过配置 */
export function loadSkipConfig(): SkipIntroOutroConfig {
  try {
    const raw = localStorage.getItem(SKIP_CONFIG_STORAGE_KEY);
    if (!raw) return { ...DEFAULT_SKIP_CONFIG };
    const parsed = JSON.parse(raw) as Partial<SkipIntroOutroConfig>;
    return {
      enabled: typeof parsed.enabled === "boolean" ? parsed.enabled : DEFAULT_SKIP_CONFIG.enabled,
      autoDetect: typeof parsed.autoDetect === "boolean" ? parsed.autoDetect : DEFAULT_SKIP_CONFIG.autoDetect,
      defaultIntroSeconds:
        typeof parsed.defaultIntroSeconds === "number" && parsed.defaultIntroSeconds >= 0
          ? parsed.defaultIntroSeconds
          : DEFAULT_SKIP_CONFIG.defaultIntroSeconds,
      defaultOutroSeconds:
        typeof parsed.defaultOutroSeconds === "number" && parsed.defaultOutroSeconds >= 0
          ? parsed.defaultOutroSeconds
          : DEFAULT_SKIP_CONFIG.defaultOutroSeconds,
      autoPlayNextOnOutro:
        typeof parsed.autoPlayNextOnOutro === "boolean"
          ? parsed.autoPlayNextOnOutro
          : DEFAULT_SKIP_CONFIG.autoPlayNextOnOutro,
      seriesSettings: parsed.seriesSettings && typeof parsed.seriesSettings === "object"
        ? parsed.seriesSettings
        : {},
    };
  } catch {
    return { ...DEFAULT_SKIP_CONFIG };
  }
}

/** 持久化保存跳过配置 */
export function saveSkipConfig(config: SkipIntroOutroConfig): void {
  try {
    localStorage.setItem(SKIP_CONFIG_STORAGE_KEY, JSON.stringify(config));
  } catch (err) {
    console.error("Failed to save skip intro outro config to localStorage:", err);
  }
}

/**
 * 从文件路径与文件名推导剧集归属 Key（Series Key）。
 * 优先采用所在父文件夹名称，次优剥离文件名中的集数后缀。
 */
export function getSeriesKey(filePath: string, fileName?: string): string {
  if (!filePath) return "default_series";

  // 规范化路径分隔符为正斜杠
  const normalized = filePath.replace(/\\/g, "/");
  const parts = normalized.split("/").filter(Boolean);

  // 如果有父目录，且父目录不是驱动器根目录（如 C: 或 /）
  if (parts.length >= 2) {
    const parent = parts[parts.length - 2];
    if (parent && !parent.endsWith(":") && parent !== "Downloads" && parent !== "下载") {
      return `folder:${parent.trim()}`;
    }
  }

  // 若无可用父目录，从文件名提取剧集公共名
  const name = fileName || parts[parts.length - 1] || "";
  const cleaned = name
    .replace(/\.[a-zA-Z0-9]+$/, "") // 去掉扩展名
    .replace(/(\[.*?\]|\(.*?\))/g, "") // 去掉中括号小括号压制组信息
    .replace(/(?:S\d+E\d+|EP\d+|第\d+集|\bE\d+\b|\b\d{1,3}\b)/i, "") // 去除集数标记
    .trim();

  return cleaned ? `series:${cleaned}` : "default_series";
}

/**
 * 判断文件名是否具有明确剧集编号特征（不因普通多视频目录误判为连续剧）。
 */
export function isEpisodeLike(fileName: string, _playlistCount = 0): boolean {
  if (!fileName) return false;
  // 先剥离常见年份、分辨率、编码标记，避免 2026 / 1080p / x264 / 10bit 触发误判
  const cleaned = fileName
    .replace(/\.[a-zA-Z0-9]+$/, "")
    .replace(/\b(?:19|20)\d{2}\b/g, " ")
    .replace(/\b(?:480p|540p|720p|1080p|1440p|2160p|4k|8k|x264|x265|h\.?264|h\.?265|hevc|av1|10bit|8bit|60fps|30fps)\b/gi, " ");

  const episodePatterns = [
    /S\d{1,2}\s*E\d{1,3}/i,
    /(?:^|[\s._\-\[\(])EP?\s*\d{1,3}(?:$|[\s._\-\]\)])/i,
    /第\s*\d{1,4}\s*[集话回期]/,
    /[\[\(]\s*\d{1,3}\s*[\]\)]/,
    /(?:^|[\s_\-])\d{1,3}(?:[\s_\-]|$)/,
  ];

  return episodePatterns.some((pattern) => pattern.test(cleaned));
}

/** 片头章节关键词匹配（排除 Prologue / Cold Open / Recap 等正片序章） */
const INTRO_REGEX =
  /(?:^|[\s_\-\[\(·•:：/])(?:op\d*|opening(?:\s+(?:credits|theme|song))?|intro|title\s+sequence|main\s+title|片头曲?|主题曲|导视|オープニング)(?:$|[\s_\-\]\)）·•:：/])/i;
const INTRO_EXCLUDE_REGEX = /(?:prologue|cold\s*open|recap|前情提要|正片|part\s*[ab12])/i;
/** 片尾章节关键词匹配 */
const OUTRO_REGEX =
  /(?:^|[\s_\-\[\(·•:：/])(?:ed\d*|ending(?:\s+(?:credits|theme|song))?|outro|end\s+credits|credits|staff|next\s+episode|preview|片尾曲?|演职员表?|尾声|下[集回]预告|预告|エンディング)(?:$|[\s_\-\]\)）·•:：/])/i;

const MIN_CHAPTER_SKIP_SECONDS = 10;
const MAX_INTRO_CHAPTER_SECONDS = 360;
const MAX_OUTRO_CHAPTER_SECONDS = 420;

function formatCompactMmSs(seconds: number): string {
  const s = Math.max(0, Math.round(seconds));
  const mins = Math.floor(s / 60);
  const secs = s % 60;
  return `${String(mins).padStart(2, "0")}:${String(secs).padStart(2, "0")}`;
}

/**
 * 从容器原生章节列表（Rust 解析的 MKV / MP4 章节）精确匹配片头/片尾区间。
 * 完整支持“先播冷开场/前情提要，随后再进 OP”的非零起点片头区间。
 */
export function matchChaptersFromList(
  chapters: readonly MediaChapterItem[],
  duration: number
): ChapterMatch | null {
  if (!chapters || chapters.length === 0) return null;

  const valid = chapters
    .filter((c) => Number.isFinite(c.start_seconds) && c.start_seconds >= 0)
    .slice()
    .sort((a, b) => a.start_seconds - b.start_seconds);
  if (valid.length === 0) return null;

  const hasDuration = Number.isFinite(duration) && duration > 0;
  let introStartSeconds: number | undefined;
  let introEndSeconds: number | undefined;
  let introTitle: string | undefined;
  let outroStartSeconds: number | undefined;
  let outroEndSeconds: number | undefined;
  let outroTitle: string | undefined;

  for (let i = 0; i < valid.length; i++) {
    const cur = valid[i];
    const text = (cur.title || "").trim();
    if (!text) continue;
    const nextStart = i + 1 < valid.length ? valid[i + 1].start_seconds : undefined;
    const rawEnd =
      cur.end_seconds !== null && Number.isFinite(cur.end_seconds) && cur.end_seconds > cur.start_seconds
        ? cur.end_seconds
        : nextStart !== undefined && nextStart > cur.start_seconds
        ? nextStart
        : hasDuration && duration > cur.start_seconds
        ? duration
        : undefined;
    if (rawEnd === undefined) continue;

    const span = rawEnd - cur.start_seconds;

    // 匹配片头：位于前 35%（未知时长时前 10 分钟），时长在 10s~360s 之间
    const inIntroZone = hasDuration ? cur.start_seconds < duration * 0.35 : cur.start_seconds < 600;
    if (
      introEndSeconds === undefined &&
      inIntroZone &&
      span >= MIN_CHAPTER_SKIP_SECONDS &&
      span <= MAX_INTRO_CHAPTER_SECONDS &&
      INTRO_REGEX.test(text) &&
      !INTRO_EXCLUDE_REGEX.test(text)
    ) {
      introStartSeconds = Math.round(cur.start_seconds);
      introEndSeconds = Math.round(rawEnd);
      introTitle = text;
    }

    // 匹配片尾：位于后 35%（未知时长时 >= 5 分钟），时长在 10s~420s 之间
    const inOutroZone = hasDuration ? cur.start_seconds >= duration * 0.65 : cur.start_seconds >= 300;
    if (
      outroStartSeconds === undefined &&
      inOutroZone &&
      span >= MIN_CHAPTER_SKIP_SECONDS &&
      span <= MAX_OUTRO_CHAPTER_SECONDS &&
      OUTRO_REGEX.test(text)
    ) {
      outroStartSeconds = Math.round(cur.start_seconds);
      outroEndSeconds = Math.round(rawEnd);
      outroTitle = text;
    }
  }

  if (introEndSeconds === undefined && outroStartSeconds === undefined) {
    return null;
  }

  const introSeconds =
    introStartSeconds !== undefined && introEndSeconds !== undefined
      ? Math.max(0, introEndSeconds - introStartSeconds)
      : undefined;
  const outroSeconds =
    outroStartSeconds !== undefined
      ? hasDuration
        ? Math.max(1, Math.round(duration - outroStartSeconds))
        : outroEndSeconds !== undefined
        ? Math.max(1, outroEndSeconds - outroStartSeconds)
        : undefined
      : undefined;

  return {
    introStartSeconds,
    introEndSeconds,
    introSeconds,
    outroStartSeconds,
    outroEndSeconds,
    outroSeconds,
    introTitle,
    outroTitle,
    chapterCount: valid.length,
  };
}

/**
 * 兼容兜底：从 HTMLVideoElement 内嵌的 textTracks 解析章节信息并交由统一匹配器判定。
 */
export function detectChaptersFromVideo(video: HTMLVideoElement | null): ChapterMatch | null {
  if (!video || !video.textTracks || video.textTracks.length === 0) {
    return null;
  }

  const duration = video.duration;
  if (!duration || isNaN(duration) || duration <= 0) return null;

  for (let i = 0; i < video.textTracks.length; i++) {
    const track = video.textTracks[i];
    if (track.kind === "chapters" && track.cues && track.cues.length > 0) {
      const items: MediaChapterItem[] = [];
      for (let j = 0; j < track.cues.length; j++) {
        const cue = track.cues[j] as VTTCue;
        items.push({
          title: cue.text || "",
          start_seconds: cue.startTime,
          end_seconds: Number.isFinite(cue.endTime) ? cue.endTime : null,
        });
      }
      const matched = matchChaptersFromList(items, duration);
      if (matched) return matched;
    }
  }

  return null;
}

/**
 * 决策当前视频生效的片头片尾区间：
 * 1. 容器/视频真实内嵌章节（最精准，支持冷开场非零起点，未匹配到片尾时绝不硬塞假 90s）；
 * 2. 本剧集专属手动记忆配置；
 * 3. 若处于“自动识别”模式且无真实章节/无专属记忆：不自动盲跳（0s），提示用户可一键标记；
 * 4. 若用户主动切换为“手动固定”模式：使用全局手动默认时长。
 */
export function resolveSkipSettings(
  filePath: string,
  fileName: string,
  config: SkipIntroOutroConfig,
  playlistCount = 0,
  chapterMatch?: ChapterMatch | null
): ResolvedSkipSettings {
  const isEpisode = isEpisodeLike(fileName, playlistCount);
  const seriesKey = getSeriesKey(filePath, fileName);

  if (!config.enabled) {
    return {
      introStartSeconds: 0,
      introEndSeconds: 0,
      introSeconds: 0,
      outroStartSeconds: null,
      outroSeconds: 0,
      enabled: false,
      autoDetect: config.autoDetect,
      autoPlayNextOnOutro: false,
      source: "disabled",
      sourceLabel: "已关闭跳过",
      seriesKey,
      isEpisode,
    };
  }

  // 1. 优先：真实内嵌章节匹配识别（最精准，不混入未匹配的假 90s 默认值）
  const chapterIntroEnd =
    chapterMatch?.introEndSeconds ?? chapterMatch?.introSeconds;
  const chapterIntroStart = chapterMatch?.introStartSeconds ?? 0;
  const chapterIntroLen =
    chapterIntroEnd !== undefined && chapterIntroEnd > chapterIntroStart
      ? chapterIntroEnd - chapterIntroStart
      : 0;
  const chapterOutroLen = chapterMatch?.outroSeconds ?? 0;

  if (config.autoDetect && chapterMatch && (chapterIntroLen > 0 || chapterOutroLen > 0)) {
    const parts: string[] = [];
    if (chapterIntroLen > 0 && chapterIntroEnd !== undefined) {
      const rangeText = `${formatCompactMmSs(chapterIntroStart)}–${formatCompactMmSs(chapterIntroEnd)}`;
      parts.push(
        chapterMatch.introTitle
          ? `片头 ${chapterMatch.introTitle} (${rangeText})`
          : `片头 ${rangeText}`
      );
    }
    if (chapterOutroLen > 0) {
      parts.push(chapterMatch.outroTitle ? `片尾 ${chapterMatch.outroTitle}` : `片尾 ${chapterOutroLen}s`);
    }
    return {
      introStartSeconds: chapterIntroLen > 0 ? chapterIntroStart : 0,
      introEndSeconds: chapterIntroLen > 0 && chapterIntroEnd !== undefined ? chapterIntroEnd : 0,
      introSeconds: chapterIntroLen,
      outroStartSeconds: chapterOutroLen > 0 ? (chapterMatch.outroStartSeconds ?? null) : null,
      outroSeconds: chapterOutroLen,
      enabled: true,
      autoDetect: true,
      autoPlayNextOnOutro: config.autoPlayNextOnOutro,
      source: "chapter",
      sourceLabel: `内嵌章节 · ${parts.join(" / ")}`,
      seriesKey,
      isEpisode,
      introTitle: chapterMatch.introTitle,
      outroTitle: chapterMatch.outroTitle,
    };
  }

  // 2. 次优：用户手动设置的本剧专属记忆配置
  const seriesSetting = config.seriesSettings[seriesKey];
  if (seriesSetting) {
    return {
      introStartSeconds: 0,
      introEndSeconds: seriesSetting.introSeconds,
      introSeconds: seriesSetting.introSeconds,
      outroStartSeconds: null,
      outroSeconds: seriesSetting.outroSeconds,
      enabled: true,
      autoDetect: config.autoDetect,
      autoPlayNextOnOutro: config.autoPlayNextOnOutro,
      source: "series",
      sourceLabel: `本剧专属记忆 (${seriesKey.replace(/^(folder|series):/, "")})`,
      seriesKey,
      isEpisode,
    };
  }

  // 3. 自动模式且无章节、无本剧记忆：绝不盲跳 90 秒，避免切掉正片
  if (config.autoDetect) {
    return {
      introStartSeconds: 0,
      introEndSeconds: 0,
      introSeconds: 0,
      outroStartSeconds: null,
      outroSeconds: 0,
      enabled: true,
      autoDetect: true,
      autoPlayNextOnOutro: config.autoPlayNextOnOutro,
      source: "none",
      sourceLabel: "未检测到内嵌章节（不自动盲跳，可标记本剧时长）",
      seriesKey,
      isEpisode,
    };
  }

  // 4. 手动固定模式：明确套用用户配置的全局固定时长
  return {
    introStartSeconds: 0,
    introEndSeconds: config.defaultIntroSeconds,
    introSeconds: config.defaultIntroSeconds,
    outroStartSeconds: null,
    outroSeconds: config.defaultOutroSeconds,
    enabled: true,
    autoDetect: false,
    autoPlayNextOnOutro: config.autoPlayNextOnOutro,
    source: "manual",
    sourceLabel: "手动固定时长",
    seriesKey,
    isEpisode,
  };
}

/**
 * 判定是否满足跳过片头条件：
 * - 视频总时长大于（片头终点 + 30 秒）且大于 180 秒（防止短视频误跳）；
 * - 片头时长有效 (> 0)；
 * - 当前播放时间刚进入片头起点后 3 秒内（支持 0s 起点与冷开场非零起点），避免手动拖回时反复触发；
 * - 本轮未曾跳过。
 */
export function canSkipIntro(
  currentTime: number,
  introSeconds: number,
  duration: number,
  alreadySkippedIntro: boolean,
  introStartSeconds = 0
): boolean {
  if (alreadySkippedIntro) return false;
  if (!introSeconds || introSeconds <= 0) return false;
  const start = Math.max(0, introStartSeconds);
  const end = start + introSeconds;
  if (!duration || isNaN(duration) || duration < Math.max(180, end + 30)) return false;

  return currentTime >= start && currentTime < start + 3;
}

/**
 * 判定是否满足跳过片尾条件：
 * - 视频总时长足够；
 * - 片尾时长有效 (> 0)；
 * - 当前播放时间已进入片尾区间（优先按精确章节起点，否则按剩余时长 <= outroSeconds），且距离结尾 > 1 秒；
 * - 本轮未曾跳过片尾。
 */
export function canSkipOutro(
  currentTime: number,
  outroSeconds: number,
  duration: number,
  alreadySkippedOutro: boolean,
  outroStartSeconds: number | null = null
): boolean {
  if (alreadySkippedOutro) return false;
  if (!outroSeconds || outroSeconds <= 0) return false;
  if (!duration || isNaN(duration) || duration < Math.max(180, outroSeconds + 30)) return false;

  const remaining = duration - currentTime;
  if (remaining <= 1) return false;

  if (outroStartSeconds !== null && Number.isFinite(outroStartSeconds) && outroStartSeconds > 0) {
    return currentTime >= outroStartSeconds;
  }
  return remaining <= outroSeconds;
}
