import React, { useEffect, useMemo, useRef, useState } from "react";
import {
  Archive,
  File,
  FileAudio,
  FileImage,
  FileText,
  Film,
  Folder,
  KeyRound,
  Loader2,
  Search,
  X,
} from "lucide-react";
import { formatBytes } from "../../formatters";

export interface GenericShareFileItem {
  id: string;
  name: string;
  kind: "drive#file" | "drive#folder" | string;
  size: number;
  path: string;
  extension?: string;
  category?: number | string | null;
  mimeType?: string;
}

export interface GenericShareInfo {
  title: string;
  files: GenericShareFileItem[];
  fileCount?: number;
  folderCount?: number;
  totalSize?: number;
  passCodeRequired?: boolean;
}

export interface CloudSharePickerProps {
  platform: "quark" | "pikpak" | "baidu" | string;
  platformDisplayName: string;
  themeColor?: string;
  shareInfo: GenericShareInfo;
  selectedIds: Set<string>;
  onChange: (next: Set<string>) => void;
  onVerifyPassCode?: (passCode: string) => void;
  initialPassCode?: string;
  verifyingPassCode?: boolean;
  passCodeError?: string;
  individualSelection?: boolean;
  tipText?: React.ReactNode;
}

const DEFAULT_THEME_COLORS: Record<string, string> = {
  quark: "#d97706",
  pikpak: "#6366f1",
  baidu: "#2563eb",
};

export type ShareFileCategoryKey =
  | "video"
  | "archive"
  | "image"
  | "audio"
  | "document"
  | "other";

export type ShareFileTypeFilter = "all" | ShareFileCategoryKey;
export type ShareFileSortMode = "default" | "name" | "size";

const FILE_TYPE_META: ReadonlyArray<{
  key: ShareFileCategoryKey;
  label: string;
}> = [
  { key: "video", label: "视频" },
  { key: "archive", label: "压缩包" },
  { key: "image", label: "图片" },
  { key: "audio", label: "音频" },
  { key: "document", label: "文档" },
  { key: "other", label: "其他" },
];

const SORT_OPTIONS: ReadonlyArray<{ key: ShareFileSortMode; label: string }> = [
  { key: "default", label: "默认" },
  { key: "name", label: "名称" },
  { key: "size", label: "大小↓" },
];

const VIDEO_EXTS = new Set([
  "mp4", "mkv", "avi", "mov", "wmv", "flv", "webm", "ts", "m4v", "rmvb", "mpg", "mpeg", "m2ts",
]);
const AUDIO_EXTS = new Set([
  "mp3", "flac", "wav", "aac", "ogg", "m4a", "ape", "wma", "opus",
]);
const IMAGE_EXTS = new Set([
  "jpg", "jpeg", "png", "gif", "webp", "bmp", "svg", "avif", "heic", "tiff", "ico",
]);
const ARCHIVE_EXTS = new Set([
  "zip", "rar", "7z", "tar", "gz", "bz2", "xz", "iso", "7-zip", "tgz", "zst", "cab", "dmg",
]);
const DOCUMENT_EXTS = new Set([
  "txt", "pdf", "doc", "docx", "xls", "xlsx", "ppt", "pptx", "md", "csv", "epub", "rtf", "odt", "json", "xml", "log",
]);

function extractFileExtension(item: GenericShareFileItem): string {
  if (item.extension && item.extension.trim()) {
    return item.extension.trim().replace(/^\./, "").toLowerCase();
  }
  const dotIdx = item.name.lastIndexOf(".");
  if (dotIdx > 0 && dotIdx < item.name.length - 1) {
    return item.name.slice(dotIdx + 1).toLowerCase();
  }
  return "";
}

export function classifyShareFileType(
  item: GenericShareFileItem
): ShareFileCategoryKey {
  const ext = extractFileExtension(item);
  const mime = (item.mimeType || "").toLowerCase();
  const category = Number(item.category);

  if (
    category === 1 ||
    mime.startsWith("video/") ||
    mime.includes("matroska") ||
    VIDEO_EXTS.has(ext)
  ) {
    return "video";
  }
  if (category === 2 || mime.startsWith("audio/") || AUDIO_EXTS.has(ext)) {
    return "audio";
  }
  if (category === 3 || mime.startsWith("image/") || IMAGE_EXTS.has(ext)) {
    return "image";
  }
  if (ARCHIVE_EXTS.has(ext)) {
    return "archive";
  }
  if (DOCUMENT_EXTS.has(ext)) {
    return "document";
  }
  return "other";
}

function sortShareFiles(
  files: GenericShareFileItem[],
  sortMode: ShareFileSortMode
): GenericShareFileItem[] {
  if (sortMode === "default") return files;
  const copy = [...files];
  if (sortMode === "name") {
    copy.sort((a, b) =>
      a.name.localeCompare(b.name, "zh-Hans-CN", {
        numeric: true,
        sensitivity: "base",
      })
    );
  } else {
    copy.sort(
      (a, b) =>
        (b.size || 0) - (a.size || 0) ||
        a.name.localeCompare(b.name, "zh-Hans-CN", {
          numeric: true,
          sensitivity: "base",
        })
    );
  }
  return copy;
}

export function getGenericFileIcon(item: GenericShareFileItem) {
  if (item.kind === "drive#folder" || item.kind === "folder") {
    return <Folder size={14} style={{ color: "#f59e0b", flexShrink: 0 }} />;
  }

  switch (classifyShareFileType(item)) {
    case "video":
      return <Film size={14} style={{ color: "#3b82f6", flexShrink: 0 }} />;
    case "audio":
      return <FileAudio size={14} style={{ color: "#10b981", flexShrink: 0 }} />;
    case "image":
      return <FileImage size={14} style={{ color: "#a855f7", flexShrink: 0 }} />;
    case "archive":
      return <Archive size={14} style={{ color: "#f97316", flexShrink: 0 }} />;
    case "document":
      return (
        <FileText
          size={14}
          style={{ color: "var(--text-secondary)", flexShrink: 0 }}
        />
      );
    default:
      return (
        <File
          size={14}
          style={{ color: "var(--text-secondary)", flexShrink: 0 }}
        />
      );
  }
}

export function CloudSharePicker({
  platform,
  platformDisplayName,
  themeColor,
  shareInfo,
  selectedIds,
  onChange,
  onVerifyPassCode,
  initialPassCode,
  verifyingPassCode,
  passCodeError,
  individualSelection,
  tipText,
}: CloudSharePickerProps) {
  const [search, setSearch] = useState("");
  const [activeType, setActiveType] = useState<ShareFileTypeFilter>("all");
  const [sortMode, setSortMode] = useState<ShareFileSortMode>("default");
  const [inputPassCode, setInputPassCode] = useState(initialPassCode ?? "");
  const lastAutoPassCodeRef = useRef(initialPassCode ?? "");

  useEffect(() => {
    const nextAuto = initialPassCode ?? "";
    setInputPassCode((current) =>
      !current || current === lastAutoPassCodeRef.current ? nextAuto : current
    );
    lastAutoPassCodeRef.current = nextAuto;
  }, [initialPassCode]);

  const brandColor = themeColor || DEFAULT_THEME_COLORS[platform] || "#3b82f6";

  const onlyFiles = useMemo(
    () =>
      shareInfo.files.filter(
        (item) => item.kind !== "drive#folder" && item.kind !== "folder"
      ),
    [shareInfo.files]
  );

  const typeCounts = useMemo(() => {
    const counts: Record<ShareFileCategoryKey, number> = {
      video: 0,
      archive: 0,
      image: 0,
      audio: 0,
      document: 0,
      other: 0,
    };
    for (const file of onlyFiles) {
      counts[classifyShareFileType(file)] += 1;
    }
    return counts;
  }, [onlyFiles]);

  const presentTypes = useMemo(
    () => FILE_TYPE_META.filter((meta) => typeCounts[meta.key] > 0),
    [typeCounts]
  );

  useEffect(() => {
    if (activeType !== "all" && typeCounts[activeType] === 0) {
      setActiveType("all");
    }
  }, [activeType, typeCounts]);

  const filteredFiles = useMemo(() => {
    const query = search.trim().toLowerCase();
    const matched = onlyFiles.filter((file) => {
      if (activeType !== "all" && classifyShareFileType(file) !== activeType) {
        return false;
      }
      if (!query) return true;
      return (
        file.name.toLowerCase().includes(query) ||
        file.path.toLowerCase().includes(query)
      );
    });
    return sortShareFiles(matched, sortMode);
  }, [onlyFiles, activeType, search, sortMode]);

  const selectedFiles = useMemo(
    () => onlyFiles.filter((f) => selectedIds.has(f.id)),
    [onlyFiles, selectedIds]
  );

  const selectedBytes = useMemo(
    () => selectedFiles.reduce((sum, f) => sum + (f.size || 0), 0),
    [selectedFiles]
  );

  const allSelected =
    filteredFiles.length > 0 &&
    filteredFiles.every((file) => selectedIds.has(file.id));

  const toggle = (id: string) => {
    const next = new Set(selectedIds);
    if (next.has(id)) next.delete(id);
    else next.add(id);
    onChange(next);
  };

  const selectVisible = (invert: boolean) => {
    const next = new Set(selectedIds);
    for (const file of filteredFiles) {
      if (invert ? next.has(file.id) : allSelected) next.delete(file.id);
      else next.add(file.id);
    }
    onChange(next);
  };

  const hasActiveFilter = search.trim().length > 0 || activeType !== "all";

  // 1. 若需要提取码/密码保护
  if (shareInfo.passCodeRequired) {
    return (
      <div
        className="cloud-share-passcode-box"
        style={{
          display: "flex",
          flexDirection: "column",
          gap: "12px",
          padding: "16px",
          background: "var(--card-bg, rgba(255, 255, 255, 0.04))",
          borderRadius: "8px",
          border: `1px solid ${brandColor}40`,
          marginTop: "6px",
        }}
      >
        <div style={{ display: "flex", alignItems: "center", gap: "8px", fontWeight: 600 }}>
          <KeyRound size={16} style={{ color: brandColor }} />
          <span style={{ color: "var(--text-primary)" }}>
            该 {platformDisplayName} 分享受密码保护，请输入提取码
          </span>
        </div>
        <div style={{ display: "flex", gap: "8px" }}>
          <input
            type="text"
            className="input-text"
            placeholder="输入提取码 / 访问密码..."
            value={inputPassCode}
            onChange={(e) => setInputPassCode(e.target.value.trim())}
            onKeyDown={(e) => {
              if (e.key === "Enter" && inputPassCode.trim() && !verifyingPassCode) {
                onVerifyPassCode?.(inputPassCode.trim());
              }
            }}
            style={{
              flex: 1,
              letterSpacing: platform === "baidu" ? "3px" : "normal",
              fontSize: "13px",
              fontWeight: 600,
            }}
          />
          <button
            type="button"
            className="btn btn-primary"
            disabled={!inputPassCode.trim() || verifyingPassCode}
            onClick={() => onVerifyPassCode?.(inputPassCode.trim())}
            style={{
              background: brandColor,
              borderColor: brandColor,
              color: "#fff",
            }}
          >
            {verifyingPassCode ? (
              <>
                <Loader2 size={13} className="spin" /> 验证中...
              </>
            ) : (
              "确定并解析"
            )}
          </button>
        </div>
        {passCodeError && (
          <div style={{ color: "var(--danger, #ef4444)", fontSize: "12px" }}>
            {passCodeError}
          </div>
        )}
      </div>
    );
  }

  // 2. 主列表视图
  return (
    <div
      className="cloud-share-picker-container"
      style={{
        display: "flex",
        flexDirection: "column",
        gap: "8px",
        marginTop: "6px",
      }}
    >
      {/* 顶部工具栏与统计 */}
      <div
        className="cloud-share-picker-toolbar"
        style={{
          display: "flex",
          alignItems: "center",
          justifyContent: "space-between",
          flexWrap: "wrap",
          gap: "6px 10px",
          padding: "6px 10px",
          background: "var(--card-bg)",
          borderRadius: "6px",
          border: "1px solid var(--border-color)",
          fontSize: "12px",
        }}
      >
        <div
          style={{
            display: "flex",
            alignItems: "center",
            gap: "6px",
            minWidth: 0,
            overflow: "hidden",
          }}
        >
          <span
            style={{
              fontWeight: 600,
              color: "var(--text-primary)",
              overflow: "hidden",
              textOverflow: "ellipsis",
              whiteSpace: "nowrap",
              maxWidth: "220px",
            }}
            title={shareInfo.title}
          >
            {shareInfo.title}
          </span>
          <span
            style={{
              color: "var(--text-secondary)",
              fontSize: "11px",
              whiteSpace: "nowrap",
              fontVariantNumeric: "tabular-nums",
            }}
          >
            ({shareInfo.fileCount ?? onlyFiles.length} 个文件
            {shareInfo.folderCount ? ` · ${shareInfo.folderCount} 个文件夹` : ""})
          </span>
        </div>

        <div
          style={{
            display: "flex",
            alignItems: "center",
            gap: "8px",
            flexShrink: 0,
            marginLeft: "auto",
          }}
        >
          <span
            style={{
              color: "var(--text-secondary)",
              fontSize: "11.5px",
              fontVariantNumeric: "tabular-nums",
              whiteSpace: "nowrap",
            }}
          >
            已选{" "}
            <strong style={{ color: "var(--text-primary)", fontWeight: 600 }}>
              {selectedFiles.length}
            </strong>{" "}
            / {onlyFiles.length} 项 · 合计{" "}
            <strong style={{ color: "var(--text-primary)", fontWeight: 600 }}>
              {formatBytes(selectedBytes)}
            </strong>
          </span>
          {!individualSelection && (
            <div style={{ display: "flex", alignItems: "center", gap: "4px" }}>
              <button
                type="button"
                className="input-button compact"
                style={{
                  padding: "0 7px",
                  fontSize: "11px",
                  whiteSpace: "nowrap",
                  height: "22px",
                  minHeight: "22px",
                  lineHeight: "20px",
                  cursor: filteredFiles.length === 0 ? "not-allowed" : "pointer",
                  opacity: filteredFiles.length === 0 ? 0.45 : 1,
                }}
                disabled={filteredFiles.length === 0}
                title="选择或取消选择当前显示的文件"
                onClick={() => selectVisible(false)}
              >
                {allSelected ? "取消全选" : "全选"}
              </button>
              <button
                type="button"
                className="input-button compact"
                style={{
                  padding: "0 7px",
                  fontSize: "11px",
                  whiteSpace: "nowrap",
                  height: "22px",
                  minHeight: "22px",
                  lineHeight: "20px",
                  cursor: filteredFiles.length === 0 ? "not-allowed" : "pointer",
                  opacity: filteredFiles.length === 0 ? 0.45 : 1,
                }}
                disabled={filteredFiles.length === 0}
                title="反选当前显示的文件"
                onClick={() => selectVisible(true)}
              >
                反选
              </button>
            </div>
          )}
        </div>
      </div>

      {/* 文件类型快捷筛选 + 排序切换 */}
      {onlyFiles.length > 0 && (
        <div
          style={{
            display: "flex",
            alignItems: "center",
            justifyContent: "space-between",
            flexWrap: "wrap",
            gap: "6px",
          }}
        >
          <div
            role="group"
            aria-label="按文件类型筛选"
            style={{
              display: "flex",
              alignItems: "center",
              flexWrap: "wrap",
              gap: "4px",
              minWidth: 0,
            }}
          >
            <button
              type="button"
              aria-pressed={activeType === "all"}
              onClick={() => setActiveType("all")}
              style={{
                display: "inline-flex",
                alignItems: "center",
                gap: "4px",
                height: "22px",
                padding: "0 8px",
                borderRadius: "11px",
                fontSize: "11px",
                fontWeight: activeType === "all" ? 600 : 500,
                fontVariantNumeric: "tabular-nums",
                border:
                  activeType === "all"
                    ? `1px solid ${brandColor}`
                    : "1px solid var(--border-strong, var(--border-color))",
                background:
                  activeType === "all" ? `${brandColor}1f` : "var(--control)",
                color:
                  activeType === "all"
                    ? "var(--text-primary)"
                    : "var(--text-secondary)",
                cursor: "pointer",
                whiteSpace: "nowrap",
              }}
            >
              <span>全部</span>
              <span style={{ opacity: 0.78 }}>{onlyFiles.length}</span>
            </button>
            {presentTypes.map((meta) => {
              const active = activeType === meta.key;
              return (
                <button
                  key={meta.key}
                  type="button"
                  aria-pressed={active}
                  onClick={() => setActiveType(active ? "all" : meta.key)}
                  style={{
                    display: "inline-flex",
                    alignItems: "center",
                    gap: "4px",
                    height: "22px",
                    padding: "0 8px",
                    borderRadius: "11px",
                    fontSize: "11px",
                    fontWeight: active ? 600 : 500,
                    fontVariantNumeric: "tabular-nums",
                    border: active
                      ? `1px solid ${brandColor}`
                      : "1px solid var(--border-strong, var(--border-color))",
                    background: active ? `${brandColor}1f` : "var(--control)",
                    color: active
                      ? "var(--text-primary)"
                      : "var(--text-secondary)",
                    cursor: "pointer",
                    whiteSpace: "nowrap",
                  }}
                >
                  <span>{meta.label}</span>
                  <span style={{ opacity: 0.78 }}>{typeCounts[meta.key]}</span>
                </button>
              );
            })}
          </div>

          {onlyFiles.length > 1 && (
            <div
              role="group"
              aria-label="文件排序方式"
              style={{
                display: "inline-flex",
                alignItems: "center",
                borderRadius: "5px",
                border: "1px solid var(--border-strong, var(--border-color))",
                background: "var(--control)",
                overflow: "hidden",
                flexShrink: 0,
                marginLeft: "auto",
              }}
            >
              {SORT_OPTIONS.map((opt, idx) => {
                const active = sortMode === opt.key;
                return (
                  <button
                    key={opt.key}
                    type="button"
                    aria-pressed={active}
                    onClick={() => setSortMode(opt.key)}
                    style={{
                      height: "20px",
                      padding: "0 7px",
                      fontSize: "10.5px",
                      fontWeight: active ? 600 : 400,
                      border: "none",
                      borderLeft:
                        idx > 0
                          ? "1px solid var(--border-color)"
                          : "none",
                      background: active ? `${brandColor}24` : "transparent",
                      color: active
                        ? "var(--text-primary)"
                        : "var(--text-secondary)",
                      cursor: "pointer",
                      whiteSpace: "nowrap",
                    }}
                  >
                    {opt.label}
                  </button>
                );
              })}
            </div>
          )}
        </div>
      )}

      {/* 搜索框（文件较多时显示） */}
      {onlyFiles.length > 5 && (
        <div
          style={{
            position: "relative",
            display: "flex",
            alignItems: "center",
          }}
        >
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
            placeholder="搜索文件或路径..."
            value={search}
            onChange={(e) => setSearch(e.target.value)}
            onKeyDown={(e) => {
              if (e.key === "Escape" && search) {
                e.stopPropagation();
                setSearch("");
              }
            }}
            aria-label="搜索分享文件"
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
              aria-label="清空搜索"
              title="清空搜索"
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

      {/* 文件列表 */}
      <div
        className="cloud-share-file-list"
        style={{
          maxHeight: "220px",
          overflowY: "auto",
          display: "flex",
          flexDirection: "column",
          gap: "2px",
          padding: "4px",
          background: "var(--card-bg)",
          borderRadius: "6px",
          border: "1px solid var(--border-color)",
        }}
      >
        {filteredFiles.map((file) => {
          const isChecked = selectedIds.has(file.id);
          return (
            <label
              key={file.id}
              style={{
                display: "flex",
                alignItems: "center",
                gap: "8px",
                padding: "5px 8px",
                borderRadius: "4px",
                cursor: "pointer",
                userSelect: "none",
                fontSize: "12px",
                background: isChecked ? `${brandColor}1a` : "transparent",
                border: isChecked
                  ? `1px solid ${brandColor}4d`
                  : "1px solid transparent",
                transition: "background 0.1s ease, border-color 0.1s ease",
              }}
            >
              <input
                type="checkbox"
                checked={isChecked}
                onChange={() => toggle(file.id)}
                style={{ cursor: "pointer", accentColor: brandColor }}
              />
              {getGenericFileIcon(file)}
              <span
                style={{
                  flex: 1,
                  overflow: "hidden",
                  textOverflow: "ellipsis",
                  whiteSpace: "nowrap",
                  color: isChecked
                    ? "var(--text-primary)"
                    : "var(--text-secondary)",
                  fontWeight: isChecked ? 600 : 400,
                }}
                title={file.path || file.name}
              >
                {file.path || file.name}
              </span>
              <span
                style={{
                  fontSize: "11px",
                  color: "var(--text-secondary)",
                  fontVariantNumeric: "tabular-nums",
                  whiteSpace: "nowrap",
                }}
              >
                {formatBytes(file.size)}
              </span>
            </label>
          );
        })}
        {filteredFiles.length === 0 && (
          <div
            style={{
              padding: "16px",
              textAlign: "center",
              fontSize: "12px",
              color: "var(--text-secondary)",
              display: "flex",
              flexDirection: "column",
              alignItems: "center",
              gap: "6px",
            }}
          >
            <span>
              {hasActiveFilter ? "当前筛选条件下没有匹配的文件" : "该分享暂无可用文件"}
            </span>
            {hasActiveFilter && (
              <button
                type="button"
                className="input-button compact"
                onClick={() => {
                  setSearch("");
                  setActiveType("all");
                }}
                style={{
                  padding: "0 8px",
                  height: "22px",
                  fontSize: "11px",
                  cursor: "pointer",
                }}
              >
                重置筛选
              </button>
            )}
          </div>
        )}
      </div>

      {/* 底部提示 */}
      {tipText && (
        <div
          style={{
            display: "flex",
            alignItems: "center",
            justifyContent: "space-between",
            fontSize: "11px",
            color: "var(--text-secondary)",
            padding: "2px 4px",
          }}
        >
          <span>{tipText}</span>
        </div>
      )}
    </div>
  );
}
