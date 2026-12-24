/**
 * 猫步播放器（Maobu Player）跳过片头片尾与剧集看剧助手类型定义
 */

export interface MediaChapterItem {
  title: string;
  start_seconds: number;
  end_seconds: number | null;
}

export interface SeriesSkipSetting {
  introSeconds: number;
  outroSeconds: number;
  updatedAt: number;
}

export interface SkipIntroOutroConfig {
  /** 是否总开启跳过功能 */
  enabled: boolean;
  /** 是否优先自动识别容器内嵌章节（开启时无章节绝不盲跳；关闭时使用手动固定时长） */
  autoDetect: boolean;
  /** 手动固定模式下的默认片头跳过时长（秒，默认 90） */
  defaultIntroSeconds: number;
  /** 手动固定模式下的默认片尾跳过时长（秒，默认 90） */
  defaultOutroSeconds: number;
  /** 到达片尾时是否自动播放下一集 */
  autoPlayNextOnOutro: boolean;
  /** 按剧集目录/系列专属记忆的跳过设置 */
  seriesSettings: Record<string, SeriesSkipSetting>;
}

export type SkipSourceType = "chapter" | "series" | "manual" | "none" | "disabled";

export interface ResolvedSkipSettings {
  /** 片头跳过起始秒（普通片头为 0；带冷开场的章节 OP 可为非 0，如 95s） */
  introStartSeconds: number;
  /** 片头跳过目标落点秒（= introStartSeconds + introSeconds） */
  introEndSeconds: number;
  /** 片头跳过时长（秒） */
  introSeconds: number;
  /** 片尾区间起始秒（容器章节识别时精确提供；否则由 duration - outroSeconds 推算） */
  outroStartSeconds: number | null;
  /** 片尾跳过时长（秒，距离结尾） */
  outroSeconds: number;
  enabled: boolean;
  autoDetect: boolean;
  autoPlayNextOnOutro: boolean;
  source: SkipSourceType;
  sourceLabel: string;
  seriesKey: string;
  isEpisode: boolean;
  introTitle?: string;
  outroTitle?: string;
}

export interface ChapterMatch {
  introStartSeconds?: number;
  introEndSeconds?: number;
  introSeconds?: number;
  outroStartSeconds?: number;
  outroEndSeconds?: number;
  outroSeconds?: number;
  introTitle?: string;
  outroTitle?: string;
  chapterCount?: number;
}
