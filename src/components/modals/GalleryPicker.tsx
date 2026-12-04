import { useEffect, useMemo, useRef, useState } from "react";
import { CheckSquare, FileImage, Search, Square, X } from "lucide-react";
import type { MediaFormat } from "../../types";
import { formatBytes } from "../../formatters";

export function GalleryPicker({
  formats,
  thumbnail,
  selectedIds,
  onChange,
}: {
  formats: MediaFormat[];
  thumbnail?: string;
  selectedIds: Set<string>;
  onChange: (next: Set<string>) => void;
}) {
  const [search, setSearch] = useState("");

  const imageItems = useMemo(
    () =>
      formats
        .filter((item) => item.image_url)
        .map((item, index) => ({ item, order: index + 1 })),
    [formats]
  );

  const filteredItems = useMemo(() => {
    const query = search.trim().toLowerCase();
    if (!query) return imageItems;
    return imageItems.filter(({ item, order }) => {
      const label = (item.label || `图片 ${order}`).toLowerCase();
      const ext = (item.extension || "").toLowerCase();
      return (
        label.includes(query) ||
        ext.includes(query) ||
        `#${order}`.includes(query) ||
        String(order).includes(query)
      );
    });
  }, [imageItems, search]);

  const selectedBytes = useMemo(
    () =>
      imageItems.reduce(
        (sum, { item }) =>
          selectedIds.has(item.id) ? sum + (item.file_size || 0) : sum,
        0
      ),
    [imageItems, selectedIds]
  );

  const allSelected =
    filteredItems.length > 0 &&
    filteredItems.every(({ item }) => selectedIds.has(item.id));

  const firstTenIds = useMemo(
    () => filteredItems.slice(0, 10).map(({ item }) => item.id),
    [filteredItems]
  );

  const firstTenActive =
    firstTenIds.length > 0 &&
    selectedIds.size === firstTenIds.length &&
    firstTenIds.every((id) => selectedIds.has(id));

  const toggle = (id: string) => {
    const next = new Set(selectedIds);
    if (next.has(id)) next.delete(id);
    else next.add(id);
    onChange(next);
  };
  const toggleAll = () => {
    const next = new Set(selectedIds);
    for (const { item } of filteredItems) {
      if (allSelected) next.delete(item.id);
      else next.add(item.id);
    }
    onChange(next);
  };
  const invert = () => {
    const next = new Set(selectedIds);
    for (const { item } of filteredItems) {
      if (next.has(item.id)) next.delete(item.id);
      else next.add(item.id);
    }
    onChange(next);
  };
  const selectFirstTen = () => {
    if (firstTenActive) {
      onChange(new Set());
      return;
    }
    onChange(new Set(firstTenIds));
  };

  const isDraggingRef = useRef(false);
  const dragTargetStateRef = useRef(true);
  useEffect(() => {
    const handleMouseUp = () => {
      isDraggingRef.current = false;
    };
    window.addEventListener("mouseup", handleMouseUp);
    return () => window.removeEventListener("mouseup", handleMouseUp);
  }, []);

  const handleMouseDownItem = (e: React.MouseEvent, id: string) => {
    if (e.button !== 0) return;
    isDraggingRef.current = true;
    const willSelect = !selectedIds.has(id);
    dragTargetStateRef.current = willSelect;
    toggle(id);
  };

  const handleMouseEnterItem = (id: string) => {
    if (!isDraggingRef.current) return;
    const targetState = dragTargetStateRef.current;
    if (selectedIds.has(id) !== targetState) {
      toggle(id);
    }
  };

  if (imageItems.length === 0) {
    return (
      <div className="media-empty-hint">
        未识别到图片直链。该图集可能需要登录态或受到平台限制，可尝试填写 Cookie 后重新分析。
      </div>
    );
  }

  return (
    <div
      className="episode-picker-container"
      style={{
        display: "flex",
        flexDirection: "column",
        gap: "8px",
        marginTop: "4px",
      }}
    >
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
        <div
          style={{
            display: "flex",
            alignItems: "center",
            gap: "6px",
            flexWrap: "wrap",
          }}
        >
          <span
            style={{
              fontWeight: 600,
              color: "var(--text-primary)",
              whiteSpace: "nowrap",
              fontSize: "11px",
              fontVariantNumeric: "tabular-nums",
            }}
          >
            已选{" "}
            <span style={{ color: "var(--accent)" }}>
              {selectedIds.size}
            </span>{" "}
            / {imageItems.length} 张
            {selectedBytes > 0 ? (
              <span style={{ color: "var(--text-secondary)", fontWeight: 400 }}>
                {" "}· 合计 {formatBytes(selectedBytes)}
              </span>
            ) : null}
            {search.trim() ? (
              <span style={{ color: "var(--text-secondary)", fontWeight: 400 }}>
                {" "}· 显示 {filteredItems.length}
              </span>
            ) : null}
          </span>
          <div style={{ display: "flex", gap: "4px", flexWrap: "wrap" }}>
            <button
              type="button"
              className="input-button compact"
              onClick={toggleAll}
              disabled={filteredItems.length === 0}
              style={{
                padding: "0 6px",
                fontSize: "11px",
                whiteSpace: "nowrap",
                height: "22px",
                minHeight: "22px",
                lineHeight: "20px",
                cursor: filteredItems.length === 0 ? "not-allowed" : "pointer",
                opacity: filteredItems.length === 0 ? 0.45 : 1,
              }}
            >
              {allSelected ? "取消全选" : "全选"}
            </button>
            <button
              type="button"
              className="input-button compact"
              onClick={invert}
              disabled={filteredItems.length === 0}
              title="反选当前显示的图片"
              style={{
                padding: "0 6px",
                fontSize: "11px",
                whiteSpace: "nowrap",
                height: "22px",
                minHeight: "22px",
                lineHeight: "20px",
                cursor: filteredItems.length === 0 ? "not-allowed" : "pointer",
                opacity: filteredItems.length === 0 ? 0.45 : 1,
              }}
            >
              反选
            </button>
            {imageItems.length > 10 && (
              <button
                type="button"
                className="input-button compact"
                aria-pressed={firstTenActive}
                onClick={selectFirstTen}
                disabled={filteredItems.length === 0}
                title="快速选中当前列表前 10 项"
                style={{
                  padding: "0 6px",
                  fontSize: "11px",
                  whiteSpace: "nowrap",
                  height: "22px",
                  minHeight: "22px",
                  lineHeight: "20px",
                  cursor: filteredItems.length === 0 ? "not-allowed" : "pointer",
                  opacity: filteredItems.length === 0 ? 0.45 : 1,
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
      </div>

      {imageItems.length > 6 && (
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
            placeholder="快速筛选图片名称、格式或序号 (如 #5 / png)..."
            aria-label="筛选图集图片"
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
              aria-label="清空图片筛选"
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

      <div
        className="episode-picker-list"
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
        role="group"
        aria-label="图集图片选择"
      >
        {filteredItems.map(({ item, order }) => {
          const selected = selectedIds.has(item.id);
          const thumbSrc = item.image_url ?? thumbnail ?? "";
          return (
            <div
              key={item.id}
              role="checkbox"
              tabIndex={0}
              aria-checked={selected}
              aria-label={`图片 ${order}`}
              onKeyDown={event => {
                if (event.key === " " || event.key === "Enter") {
                  event.preventDefault();
                  toggle(item.id);
                }
              }}
              onMouseDown={(e) => handleMouseDownItem(e, item.id)}
              onMouseEnter={() => handleMouseEnterItem(item.id)}
              title={item.label || `图片 ${order}`}
              style={{
                display: "flex",
                alignItems: "center",
                gap: "8px",
                padding: "6px 10px",
                borderRadius: "5px",
                background: selected
                  ? "var(--accent-bg-subtle)"
                  : "var(--item-bg)",
                border: selected
                  ? "1px solid var(--accent)"
                  : "1px solid var(--border-color)",
                cursor: "pointer",
                transition: "background-color 0.12s ease, border-color 0.12s ease",
                userSelect: "none",
              }}
            >
              <div
                style={{
                  color: selected
                    ? "var(--accent)"
                    : "var(--text-tertiary)",
                  display: "flex",
                  alignItems: "center",
                }}
              >
                {selected ? <CheckSquare size={14} /> : <Square size={14} />}
              </div>
              <span
                style={{
                  padding: "1px 6px",
                  borderRadius: "3px",
                  fontSize: "10px",
                  fontWeight: 600,
                  fontVariantNumeric: "tabular-nums",
                  background: selected
                    ? "var(--accent)"
                    : "var(--control)",
                  border: selected
                    ? "1px solid transparent"
                    : "1px solid var(--border-color)",
                  color: selected ? "#fff" : "var(--text-secondary)",
                }}
              >
                #{order}
              </span>
              {thumbSrc ? (
                <img
                  src={thumbSrc}
                  alt={item.label || `图片 ${order}`}
                  loading="lazy"
                  referrerPolicy="no-referrer"
                  style={{
                    width: "32px",
                    height: "32px",
                    objectFit: "cover",
                    borderRadius: "3px",
                    flexShrink: 0,
                    background: "var(--bg-alt)",
                  }}
                  onError={(e) => {
                    const target = e.currentTarget;
                    target.style.visibility = "hidden";
                  }}
                />
              ) : (
                <div
                  style={{
                    width: "32px",
                    height: "32px",
                    display: "flex",
                    alignItems: "center",
                    justifyContent: "center",
                    borderRadius: "3px",
                    background: "var(--bg-alt)",
                    color: "var(--text-tertiary)",
                    flexShrink: 0,
                  }}
                >
                  <FileImage size={14} />
                </div>
              )}
              <span
                style={{
                  flex: 1,
                  fontSize: "12px",
                  color: selected
                    ? "var(--text-primary)"
                    : "var(--text-secondary)",
                  fontWeight: selected ? 500 : 400,
                  overflow: "hidden",
                  textOverflow: "ellipsis",
                  whiteSpace: "nowrap",
                }}
              >
                {item.label || `图片 ${order}`}
              </span>
              <span
                style={{
                  fontSize: "11px",
                  color: "var(--text-tertiary)",
                  fontVariantNumeric: "tabular-nums",
                  whiteSpace: "nowrap",
                }}
              >
                {item.extension ? `${item.extension.toUpperCase()}` : ""}
                {item.file_size ? ` · ${formatBytes(item.file_size)}` : ""}
              </span>
            </div>
          );
        })}
        {filteredItems.length === 0 && (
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
            <span>没有匹配的图片</span>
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
}
