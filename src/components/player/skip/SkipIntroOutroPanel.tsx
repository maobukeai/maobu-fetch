import React, { useCallback, useEffect, useState } from "react";
import {
  Bookmark,
  FastForward,
  RotateCcw,
  Sparkles,
  Tv,
} from "lucide-react";
import { formatPlayerTime } from "../player-ui-model";
import { clampSkipSeconds, parseSkipDurationInput } from "./SkipIntroOutroManager";
import type { ResolvedSkipSettings, SkipIntroOutroConfig } from "./SkipTypes";

interface SkipIntroOutroPanelProps {
  config: SkipIntroOutroConfig;
  resolved: ResolvedSkipSettings;
  currentTime: number;
  duration: number;
  onUpdateConfig: (updater: (prev: SkipIntroOutroConfig) => SkipIntroOutroConfig) => void;
  onApplyToSeries: (introSeconds: number, outroSeconds: number) => void;
  onClearSeriesSetting: () => void;
  onToast: (msg: string) => void;
}

const PRESET_SECONDS = [0, 30, 60, 90, 120];

export const SkipIntroOutroPanel: React.FC<SkipIntroOutroPanelProps> = ({
  config,
  resolved,
  currentTime,
  duration,
  onUpdateConfig,
  onApplyToSeries,
  onClearSeriesSetting,
  onToast,
}) => {
  const effectiveIntro = config.enabled ? resolved.introSeconds : 0;
  const effectiveOutro = config.enabled ? resolved.outroSeconds : 0;
  const isAutoNoMatch =
    config.enabled &&
    config.autoDetect &&
    resolved.source !== "chapter" &&
    resolved.source !== "series" &&
    resolved.introSeconds === 0 &&
    resolved.outroSeconds === 0;
  const [introDraft, setIntroDraft] = useState(String(effectiveIntro));
  const [outroDraft, setOutroDraft] = useState(String(effectiveOutro));

  useEffect(() => {
    setIntroDraft(String(effectiveIntro));
  }, [effectiveIntro]);

  useEffect(() => {
    setOutroDraft(String(effectiveOutro));
  }, [effectiveOutro]);

  const applyIntro = useCallback(
    (nextIntro: number) => {
      const safeIntro = clampSkipSeconds(nextIntro);
      onApplyToSeries(safeIntro, effectiveOutro);
    },
    [effectiveOutro, onApplyToSeries]
  );

  const applyOutro = useCallback(
    (nextOutro: number) => {
      const safeOutro = clampSkipSeconds(nextOutro);
      onApplyToSeries(effectiveIntro, safeOutro);
    },
    [effectiveIntro, onApplyToSeries]
  );

  const adjustIntro = useCallback(
    (delta: number) => {
      applyIntro(effectiveIntro + delta);
    },
    [applyIntro, effectiveIntro]
  );

  const adjustOutro = useCallback(
    (delta: number) => {
      applyOutro(effectiveOutro + delta);
    },
    [applyOutro, effectiveOutro]
  );

  const commitIntroDraft = useCallback(() => {
    const parsed = parseSkipDurationInput(introDraft);
    if (parsed === null) {
      setIntroDraft(String(effectiveIntro));
      onToast("请输入秒数（如 90）或分:秒（如 1:30）");
      return;
    }
    setIntroDraft(String(parsed));
    if (parsed !== effectiveIntro || !config.enabled) {
      applyIntro(parsed);
      onToast(parsed === 0 ? "已关闭片头跳过（0s）" : `片头跳过已设为 ${formatPlayerTime(parsed)}`);
    }
  }, [applyIntro, config.enabled, effectiveIntro, introDraft, onToast]);

  const commitOutroDraft = useCallback(() => {
    const parsed = parseSkipDurationInput(outroDraft);
    if (parsed === null) {
      setOutroDraft(String(effectiveOutro));
      onToast("请输入秒数（如 90）或分:秒（如 1:30）");
      return;
    }
    setOutroDraft(String(parsed));
    if (parsed !== effectiveOutro || !config.enabled) {
      applyOutro(parsed);
      onToast(parsed === 0 ? "已关闭片尾跳过（0s）" : `片尾跳过已设为 ${formatPlayerTime(parsed)}`);
    }
  }, [applyOutro, config.enabled, effectiveOutro, onToast, outroDraft]);

  const markCurrentAsIntro = useCallback(() => {
    if (currentTime <= 0 || (duration > 0 && currentTime > duration * 0.5)) {
      onToast("当前播放位置不适合作为片头（需位于前50%）");
      return;
    }
    const secs = clampSkipSeconds(currentTime);
    onApplyToSeries(secs, effectiveOutro);
    onToast(`已将当前位置 ${formatPlayerTime(secs)} 标记为本剧片头`);
  }, [currentTime, duration, effectiveOutro, onApplyToSeries, onToast]);

  const markCurrentAsOutro = useCallback(() => {
    if (duration <= 0 || currentTime < duration * 0.5) {
      onToast("当前播放位置不适合作为片尾（需位于后50%）");
      return;
    }
    const secs = clampSkipSeconds(duration - currentTime);
    onApplyToSeries(effectiveIntro, secs);
    onToast(`已将剩余时长 ${formatPlayerTime(secs)} 标记为本剧片尾`);
  }, [currentTime, duration, effectiveIntro, onApplyToSeries, onToast]);

  const hasSeriesCustom = Boolean(config.seriesSettings[resolved.seriesKey]);

  return (
    <div
      className="maobu-player-popup-menu maobu-player-subtitle-panel maobu-player-skip-panel"
      onClick={(e) => e.stopPropagation()}
      onMouseDown={(e) => e.stopPropagation()}
    >
      <div className="maobu-player-subtitle-header">
        <div className="maobu-player-sub-title-row">
          <FastForward size={14} className="maobu-player-accent-icon" />
          <span className="maobu-player-sub-heading">跳过片头片尾</span>
        </div>
        <button
          type="button"
          onClick={() => {
            onUpdateConfig((prev) => ({ ...prev, enabled: !prev.enabled }));
            onToast(!config.enabled ? "已开启跳过片头片尾" : "已关闭跳过片头片尾");
          }}
          className={`maobu-player-chip-btn ${config.enabled ? "active" : ""}`}
        >
          {config.enabled ? "已开启" : "已关闭"}
        </button>
      </div>

      {config.enabled && (
        <div className="maobu-player-skip-status-bar">
          <div className="maobu-player-skip-status-left">
            {resolved.source === "chapter" ? (
              <Sparkles size={12} className="maobu-player-accent-icon" />
            ) : (
              <Tv size={12} className="maobu-player-accent-icon" />
            )}
            <span className="maobu-player-skip-status-text" title={resolved.sourceLabel}>
              {resolved.sourceLabel}
              {isAutoNoMatch ? ` · 全局预设 ${formatPlayerTime(config.defaultIntroSeconds)} / ${formatPlayerTime(config.defaultOutroSeconds)}` : ""}
            </span>
          </div>
          {hasSeriesCustom && (
            <button
              type="button"
              onClick={onClearSeriesSetting}
              className="maobu-player-skip-reset-btn"
              title="清除本剧专属记忆"
            >
              <RotateCcw size={10} />
              重置
            </button>
          )}
        </div>
      )}

      <div className="maobu-player-subtitle-section">
        <div className="maobu-player-subtitle-section-title">
          <span>内嵌章节识别</span>
          <button
            type="button"
            disabled={!config.enabled}
            onClick={() =>
              onUpdateConfig((prev) => ({ ...prev, autoDetect: !prev.autoDetect }))
            }
            className={`maobu-player-chip-btn ${config.autoDetect && config.enabled ? "active" : ""}`}
            title="自动章节：仅跳过 MKV/MP4 真实内嵌章节或本剧手动标记，绝不盲跳；手动固定：套用下方固定秒数"
          >
            {config.autoDetect ? "自动章节" : "手动固定"}
          </button>
        </div>
      </div>

      <div className="maobu-player-subtitle-section">
        <div className="maobu-player-subtitle-section-title">
          <span>片头（秒或分:秒）</span>
          <div className="maobu-player-skip-input-group">
            <label className="maobu-player-skip-input-wrap">
              <input
                type="text"
                inputMode="numeric"
                aria-label="手动设置片头跳过时长"
                className="maobu-player-skip-input"
                value={introDraft}
                disabled={!config.enabled}
                placeholder="如 90 或 1:30"
                onChange={(e) => setIntroDraft(e.target.value)}
                onFocus={(e) => e.currentTarget.select()}
                onBlur={commitIntroDraft}
                onKeyDown={(e) => {
                  if (e.key === "Enter") {
                    e.preventDefault();
                    commitIntroDraft();
                    e.currentTarget.blur();
                  } else if (e.key === "Escape") {
                    e.stopPropagation();
                    setIntroDraft(String(effectiveIntro));
                    e.currentTarget.blur();
                  }
                }}
              />
              <span className="maobu-player-skip-input-unit">s</span>
            </label>
            <span className="maobu-player-val-mono">
              {resolved.source === "chapter" && resolved.introStartSeconds > 0
                ? `${formatPlayerTime(resolved.introStartSeconds)}–${formatPlayerTime(resolved.introEndSeconds)}`
                : formatPlayerTime(effectiveIntro)}
            </span>
          </div>
        </div>
        <div className="maobu-player-skip-presets">
          {PRESET_SECONDS.map((sec) => (
            <button
              key={sec}
              type="button"
              disabled={!config.enabled}
              onClick={() => applyIntro(sec)}
              className={`maobu-player-skip-preset-chip ${effectiveIntro === sec ? "active" : ""}`}
            >
              {sec === 0 ? "不跳" : `${sec}s`}
            </button>
          ))}
          <div className="maobu-player-skip-step-group">
            <button
              type="button"
              disabled={!config.enabled}
              onClick={() => adjustIntro(-5)}
              className="maobu-player-offset-btn"
            >
              -5s
            </button>
            <button
              type="button"
              disabled={!config.enabled}
              onClick={() => adjustIntro(5)}
              className="maobu-player-offset-btn"
            >
              +5s
            </button>
          </div>
        </div>
        <button
          type="button"
          disabled={!config.enabled || duration <= 0}
          onClick={markCurrentAsIntro}
          className="maobu-player-skip-mark-btn"
        >
          <Bookmark size={11} />
          <span>设为片头 ({formatPlayerTime(Math.round(currentTime))})</span>
        </button>
      </div>

      <div className="maobu-player-subtitle-section">
        <div className="maobu-player-subtitle-section-title">
          <span>片尾（秒或分:秒）</span>
          <div className="maobu-player-skip-input-group">
            <label className="maobu-player-skip-input-wrap">
              <input
                type="text"
                inputMode="numeric"
                aria-label="手动设置片尾跳过时长"
                className="maobu-player-skip-input"
                value={outroDraft}
                disabled={!config.enabled}
                placeholder="如 90 或 1:30"
                onChange={(e) => setOutroDraft(e.target.value)}
                onFocus={(e) => e.currentTarget.select()}
                onBlur={commitOutroDraft}
                onKeyDown={(e) => {
                  if (e.key === "Enter") {
                    e.preventDefault();
                    commitOutroDraft();
                    e.currentTarget.blur();
                  } else if (e.key === "Escape") {
                    e.stopPropagation();
                    setOutroDraft(String(effectiveOutro));
                    e.currentTarget.blur();
                  }
                }}
              />
              <span className="maobu-player-skip-input-unit">s</span>
            </label>
            <span className="maobu-player-val-mono">
              {formatPlayerTime(effectiveOutro)}
            </span>
          </div>
        </div>
        <div className="maobu-player-skip-presets">
          {PRESET_SECONDS.map((sec) => (
            <button
              key={sec}
              type="button"
              disabled={!config.enabled}
              onClick={() => applyOutro(sec)}
              className={`maobu-player-skip-preset-chip ${effectiveOutro === sec ? "active" : ""}`}
            >
              {sec === 0 ? "不跳" : `${sec}s`}
            </button>
          ))}
          <div className="maobu-player-skip-step-group">
            <button
              type="button"
              disabled={!config.enabled}
              onClick={() => adjustOutro(-5)}
              className="maobu-player-offset-btn"
            >
              -5s
            </button>
            <button
              type="button"
              disabled={!config.enabled}
              onClick={() => adjustOutro(5)}
              className="maobu-player-offset-btn"
            >
              +5s
            </button>
          </div>
        </div>
        <button
          type="button"
          disabled={!config.enabled || duration <= 0}
          onClick={markCurrentAsOutro}
          className="maobu-player-skip-mark-btn"
        >
          <Bookmark size={11} />
          <span>
            设为片尾 (余{" "}
            {formatPlayerTime(Math.max(0, Math.round(duration - currentTime)))})
          </span>
        </button>
      </div>

      <div className="maobu-player-subtitle-section maobu-player-subtitle-section-last">
        <div className="maobu-player-subtitle-section-title">
          <span>片尾自动播下一集</span>
          <button
            type="button"
            disabled={!config.enabled}
            onClick={() =>
              onUpdateConfig((prev) => ({
                ...prev,
                autoPlayNextOnOutro: !prev.autoPlayNextOnOutro,
              }))
            }
            className={`maobu-player-chip-btn ${config.autoPlayNextOnOutro && config.enabled ? "active" : ""}`}
          >
            {config.autoPlayNextOnOutro ? "自动连播" : "仅跳过"}
          </button>
        </div>
      </div>
    </div>
  );
};
