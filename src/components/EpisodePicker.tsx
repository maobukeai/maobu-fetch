import React, { useMemo, useState } from "react";
import { CheckSquare, Square, Clock, Search, X } from "lucide-react";
import { MediaEpisode } from "../types";
import { Select } from "./Select";

const QUALITY_OPTIONS = [
  { value: "best", label: "最佳可用画质" },
  { value: "720p", label: "高清 (720P)" },
  { value: "480p", label: "标清 (480P)" },
  { value: "360p", label: "流畅 (360P)" },
];

export interface EpisodePickerProps {
  episodes: MediaEpisode[];
  selectedIndices: Set<number>;
  onChange: (newSelected: Set<number>) => void;
  qualityPreference: string;
  onQualityChange: (quality: string) => void;
  ffmpegAvailable?: boolean;
}

export function formatDuration(seconds?: number): string {
  if (!seconds || seconds <= 0) return "";
  const mins = Math.floor(seconds / 60);
  const secs = Math.floor(seconds % 60);
  if (mins >= 60) {
    const hrs = Math.floor(mins / 60);
    const remMins = mins % 60;
    return `${hrs}:${remMins.toString().padStart(2, "0")}:${secs.toString().padStart(2, "0")}`;
  }
  return `${mins}:${secs.toString().padStart(2, "0")}`;
}

export const EpisodePicker: React.FC<EpisodePickerProps> = ({
  episodes,
  selectedIndices,
  onChange,
  qualityPreference,
  onQualityChange,
  ffmpegAvailable = false,
}) => {
  const [search, setSearch] = useState("");

  const filteredEpisodes = useMemo(() => {
    const query = search.trim().toLowerCase();
    if (!query) return episodes;
    return episodes.filter(
      (ep) =>
        ep.title.toLowerCase().includes(query) ||
        `p${ep.index}`.includes(query) ||
        String(ep.index).includes(query)
    );
  }, [episodes, search]);

  const allSelected =
    filteredEpisodes.length > 0 &&
    filteredEpisodes.every((ep) => selectedIndices.has(ep.index));

  const firstTenIndices = useMemo(
    () => filteredEpisodes.slice(0, 10).map((ep) => ep.index),
    [filteredEpisodes]
  );

  const firstTenActive =
    firstTenIndices.length > 0 &&
    selectedIndices.size === firstTenIndices.length &&
    firstTenIndices.every((idx) => selectedIndices.has(idx));

  const handleToggleAll = () => {
    const next = new Set(selectedIndices);
    for (const ep of filteredEpisodes) {
      if (allSelected) next.delete(ep.index);
      else next.add(ep.index);
    }
    onChange(next);
  };

  const handleInvert = () => {
    const next = new Set(selectedIndices);
    for (const ep of filteredEpisodes) {
      if (next.has(ep.index)) next.delete(ep.index);
      else next.add(ep.index);
    }
    onChange(next);
  };

  const handleSelectFirstTen = () => {
    if (firstTenActive) {
      onChange(new Set());
      return;
    }
    onChange(new Set(firstTenIndices));
  };

  const isDraggingRef = React.useRef(false);
  const dragTargetStateRef = React.useRef<boolean>(true);
  const listRef = React.useRef<HTMLDivElement>(null);

  React.useEffect(() => {
    const list = listRef.current;
    const current = list?.querySelector('[aria-current="true"]');
    if (list && current) {
      list.scrollTop += current.getBoundingClientRect().top - list.getBoundingClientRect().top;
    }
  }, [episodes]);

  React.useEffect(() => {
    const handleMouseUp = () => {
      isDraggingRef.current = false;
    };
    window.addEventListener("mouseup", handleMouseUp);
    return () => window.removeEventListener("mouseup", handleMouseUp);
  }, []);

  const handleMouseDownItem = (e: React.MouseEvent, index: number) => {
    if (e.button !== 0) return; // 仅限鼠标左键
    isDraggingRef.current = true;
    const willSelect = !selectedIndices.has(index);
    dragTargetStateRef.current = willSelect;
    const next = new Set(selectedIndices);
    if (willSelect) {
      next.add(index);
    } else {
      next.delete(index);
    }
    onChange(next);
  };

  const handleMouseEnterItem = (index: number) => {
    if (!isDraggingRef.current) return;
    const targetState = dragTargetStateRef.current;
    if (selectedIndices.has(index) !== targetState) {
      const next = new Set(selectedIndices);
      if (targetState) {
        next.add(index);
      } else {
        next.delete(index);
      }
      onChange(next);
    }
  };

  return (
    <div className="episode-picker-container" style={{ display: "flex", flexDirection: "column", gap: "8px", marginTop: "4px" }}>
      <div
        className="episode-picker-toolbar"
        style={{
          display: "flex",
          alignItems: "center",
          justifyContent: "space-between",
          flexWrap: "wrap",
          gap: "6px 8px",
          padding: "5px 8px",
          background: "var(--card-bg)",
          borderRadius: "6px",
          border: "1px solid var(--border-color)",
          fontSize: "11.5px",
        }}
      >
        <div style={{ display: "flex", alignItems: "center", gap: "6px", flexWrap: "wrap" }}>
          <span
            style={{
              fontWeight: 600,
              color: "var(--text-primary)",
              whiteSpace: "nowrap",
              fontSize: "11px",
              fontVariantNumeric: "tabular-nums",
            }}
          >
            已选 <span style={{ color: "var(--accent)" }}>{selectedIndices.size}</span> / {episodes.length} 集
            {search.trim() ? (
              <span style={{ color: "var(--text-secondary)", fontWeight: 400 }}>
                {" "}· 显示 {filteredEpisodes.length}
              </span>
            ) : null}
          </span>
          <div style={{ display: "flex", gap: "4px", flexWrap: "wrap" }}>
            <button
              type="button"
              className="input-button compact"
              onClick={handleToggleAll}
              disabled={filteredEpisodes.length === 0}
              style={{
                padding: "0 6px",
                fontSize: "11px",
                whiteSpace: "nowrap",
                height: "22px",
                minHeight: "22px",
                lineHeight: "20px",
                cursor: filteredEpisodes.length === 0 ? "not-allowed" : "pointer",
                opacity: filteredEpisodes.length === 0 ? 0.45 : 1,
              }}
            >
              {allSelected ? "取消全选" : "全选"}
            </button>
            <button
              type="button"
              className="input-button compact"
              onClick={handleInvert}
              disabled={filteredEpisodes.length === 0}
              title="反选当前显示的分集"
              style={{
                padding: "0 6px",
                fontSize: "11px",
                whiteSpace: "nowrap",
                height: "22px",
                minHeight: "22px",
                lineHeight: "20px",
                cursor: filteredEpisodes.length === 0 ? "not-allowed" : "pointer",
                opacity: filteredEpisodes.length === 0 ? 0.45 : 1,
              }}
            >
              反选
            </button>
            {episodes.length > 10 && (
              <button
                type="button"
                className="input-button compact"
                aria-pressed={firstTenActive}
                onClick={handleSelectFirstTen}
                disabled={filteredEpisodes.length === 0}
                title="快速选中当前列表前 10 项"
                style={{
                  padding: "0 6px",
                  fontSize: "11px",
                  whiteSpace: "nowrap",
                  height: "22px",
                  minHeight: "22px",
                  lineHeight: "20px",
                  cursor: filteredEpisodes.length === 0 ? "not-allowed" : "pointer",
                  opacity: filteredEpisodes.length === 0 ? 0.45 : 1,
                  borderColor: firstTenActive ? "var(--accent)" : undefined,
                  background: firstTenActive ? "var(--accent-bg-subtle)" : undefined,
                  color: firstTenActive ? "var(--accent)" : undefined,
                }}
              >
                前 10 项
              </button>
            )}
          </div>
        </div>

        <div style={{ display: "flex", alignItems: "center", gap: "4px", flexWrap: "nowrap", flexShrink: 0, marginLeft: "auto" }}>
          <span style={{ color: "var(--text-secondary)", fontSize: "11px", whiteSpace: "nowrap" }}>画质偏好：</span>
          <Select
            value={qualityPreference}
            onChange={(nextQ) => onQualityChange(nextQ)}
            options={QUALITY_OPTIONS}
            style={{ height: "22px", padding: "0 6px", fontSize: "11px" }}
            ariaLabel="画质偏好"
          />
        </div>
      </div>

      {episodes.length > 6 && (
        <div style={{ position: "relative", display: "flex", alignItems: "center" }}>
          <Search
            size={13}
            style={{
              position: "absolute",
              left: "8px",
              color: "var(--text-secondary)",
              pointerEvents: "none",
            }}
          />
          <input
            type="text"
            className="input-text"
            placeholder="快速筛选分集标题或序号 (如 P12)..."
            aria-label="筛选分集"
            value={search}
            onChange={(e) => setSearch(e.target.value)}
            onKeyDown={(e) => {
              if (e.key === "Escape" && search) {
                e.stopPropagation();
                setSearch("");
              }
            }}
            style={{
              paddingLeft: "26px",
              paddingRight: search ? "24px" : "8px",
              paddingTop: "3px",
              paddingBottom: "3px",
              fontSize: "11.5px",
              height: "26px",
              width: "100%",
            }}
          />
          {search && (
            <button
              type="button"
              aria-label="清空分集筛选"
              title="清空筛选"
              onClick={() => setSearch("")}
              style={{
                position: "absolute",
                right: "5px",
                display: "inline-flex",
                alignItems: "center",
                justifyContent: "center",
                width: "16px",
                height: "16px",
                padding: 0,
                border: "none",
                borderRadius: "3px",
                background: "transparent",
                color: "var(--text-secondary)",
                cursor: "pointer",
              }}
            >
              <X size={11} />
            </button>
          )}
        </div>
      )}

      {!ffmpegAvailable && (
        <div className="media-empty-hint">当前仅下载带音轨的单文件画质；更高清的分离音视频需要安装 FFmpeg。</div>
      )}

      <div
        className="episode-picker-list"
        ref={listRef}
        style={{
          maxHeight: "180px",
          overflowY: "auto",
          display: "flex",
          flexDirection: "column",
          gap: "4px",
          paddingRight: "4px",
          userSelect: "none",
          WebkitUserSelect: "none",
        }}
      >
        {filteredEpisodes.map((ep) => {
          const isSelected = selectedIndices.has(ep.index);
          return (
            <div
              key={ep.index}
              role="checkbox"
              aria-checked={isSelected}
              aria-current={ep.current || undefined}
              aria-label={`P${ep.index} ${ep.title}`}
              tabIndex={0}
              onKeyDown={(event) => {
                if (event.key !== " " && event.key !== "Enter") return;
                event.preventDefault();
                const next = new Set(selectedIndices);
                if (next.has(ep.index)) next.delete(ep.index);
                else next.add(ep.index);
                onChange(next);
              }}
              onMouseDown={(e) => handleMouseDownItem(e, ep.index)}
              onMouseEnter={() => handleMouseEnterItem(ep.index)}
              style={{
                display: "flex",
                alignItems: "center",
                gap: "8px",
                padding: "6px 10px",
                borderRadius: "5px",
                background: isSelected ? "var(--accent-bg-subtle)" : "var(--item-bg)",
                border: isSelected ? "1px solid var(--accent)" : "1px solid var(--border-color)",
                cursor: "pointer",
                transition: "background-color 0.12s ease, border-color 0.12s ease",
                userSelect: "none",
              }}
            >
              <div style={{ color: isSelected ? "var(--accent)" : "var(--text-tertiary)", display: "flex", alignItems: "center" }}>
                {isSelected ? <CheckSquare size={14} /> : <Square size={14} />}
              </div>
              <span
                style={{
                  padding: "1px 6px",
                  borderRadius: "3px",
                  fontSize: "10px",
                  fontWeight: 600,
                  fontVariantNumeric: "tabular-nums",
                  background: isSelected ? "var(--accent)" : "var(--control)",
                  border: isSelected ? "1px solid transparent" : "1px solid var(--border-color)",
                  color: isSelected ? "#fff" : "var(--text-secondary)",
                }}
              >
                P{ep.index}
              </span>
              <span
                style={{
                  flex: 1,
                  fontSize: "12px",
                  color: isSelected ? "var(--text-primary)" : "var(--text-secondary)",
                  fontWeight: isSelected ? 500 : 400,
                  overflow: "hidden",
                  textOverflow: "ellipsis",
                  whiteSpace: "nowrap",
                }}
                title={ep.title}
              >
                {ep.title}
              </span>
              {ep.duration && (
                <span style={{ fontSize: "11px", color: "var(--text-tertiary)", fontVariantNumeric: "tabular-nums", display: "flex", alignItems: "center", gap: "3px" }}>
                  <Clock size={11} />
                  {formatDuration(ep.duration)}
                </span>
              )}
            </div>
          );
        })}
        {filteredEpisodes.length === 0 && (
          <div
            style={{
              padding: "14px",
              textAlign: "center",
              fontSize: "12px",
              color: "var(--text-secondary)",
              display: "flex",
              flexDirection: "column",
              alignItems: "center",
              gap: "6px",
            }}
          >
            <span>没有匹配的分集</span>
            {search && (
              <button
                type="button"
                className="input-button compact"
                onClick={() => setSearch("")}
                style={{ padding: "0 8px", height: "22px", fontSize: "11px", cursor: "pointer" }}
              >
                清空筛选
              </button>
            )}
          </div>
        )}
      </div>
    </div>
  );
};
