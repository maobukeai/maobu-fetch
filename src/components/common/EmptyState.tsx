import { useId } from "react";
import { Archive, Download, File, FileAudio, FileImage, FileText, Film, SearchX } from "lucide-react";
import { t, useLocale } from "../../i18n";
import type { FilterKey, Tag } from "../../types";

export function CatDownloadMark() {
  const plateId = useId();
  return (
    <svg viewBox="0 0 1024 1024" aria-hidden="true">
      <defs>
        <linearGradient id={plateId} x1="0" y1="0" x2="0" y2="1">
          <stop offset="0%" stopColor="#fbfbfd" />
          <stop offset="100%" stopColor="#eceef2" />
        </linearGradient>
      </defs>
      <rect x="48" y="48" width="928" height="928" rx="220" fill={`url(#${plateId})`} />
      <rect x="50" y="50" width="924" height="924" rx="218" fill="none" stroke="#d4d6dc" strokeWidth="4" />
      <path
        d="M512 822C356 822 244 714 244 554V444C244 366 258 292 284 242C298 216 328 216 354 238C384 264 408 294 434 292C460 290 486 284 512 284C538 284 564 290 590 292C616 294 640 264 670 238C696 216 726 216 740 242C766 292 780 366 780 444V554C780 714 668 822 512 822Z"
        fill="#1d1d1f"
      />
      <path
        d="M512 384v220m-86-84 86 86 86-86"
        fill="none"
        stroke="#f5f5f7"
        strokeWidth="60"
        strokeLinecap="round"
        strokeLinejoin="round"
      />
      <path
        d="M398 692h228"
        fill="none"
        stroke="#0a84ff"
        strokeWidth="60"
        strokeLinecap="round"
      />
      <circle cx="374" cy="426" r="24" fill="#f5f5f7" />
      <circle cx="650" cy="426" r="24" fill="#f5f5f7" />
    </svg>
  );
}

export function inferCategory(fileName?: string, explicitCategory?: string): string {
  const ext = String(fileName || "").split(".").pop()?.toLowerCase() || "";
  if (["mp4", "mkv", "mov", "webm", "m3u8", "flv", "avi", "wmv", "ts", "rmvb"].includes(ext)) {
    return "video";
  }
  if (["mp3", "wav", "flac", "aac", "m4a", "ogg", "wma", "opus"].includes(ext)) {
    return "audio";
  }
  if (["jpg", "jpeg", "png", "gif", "webp", "svg", "bmp", "ico", "avif"].includes(ext)) {
    return "images";
  }
  if (["zip", "rar", "7z", "tar", "gz", "bz2", "xz", "iso"].includes(ext)) {
    return "archives";
  }
  if (["exe", "msi", "dmg", "pkg", "appimage", "apk", "deb", "rpm"].includes(ext)) {
    return "apps";
  }
  if (["pdf", "doc", "docx", "xls", "xlsx", "ppt", "pptx", "txt", "md", "csv"].includes(ext)) {
    return "documents";
  }
  return explicitCategory || "other";
}

export function FileIcon({ category, fileName }: { category?: string; fileName?: string }) {
  const cat = inferCategory(fileName, category);
  const Icon =
    cat === "video"
      ? Film
      : cat === "audio"
      ? FileAudio
      : cat === "images"
      ? FileImage
      : cat === "archives"
      ? Archive
      : cat === "apps"
      ? File
      : FileText;
  return (
    <span className={`file-type ${cat}`} aria-hidden="true">
      <Icon size={16} aria-hidden="true" />
    </span>
  );
}

function tagContrastColor(hex: string): string {
  const clean = hex.trim().replace(/^#/, "");
  if (!/^[0-9a-fA-F]{6}$/.test(clean)) return "#ffffff";
  const r = parseInt(clean.slice(0, 2), 16);
  const g = parseInt(clean.slice(2, 4), 16);
  const b = parseInt(clean.slice(4, 6), 16);
  const luminance = (0.299 * r + 0.587 * g + 0.114 * b) / 255;
  return luminance > 0.62 ? "#111827" : "#ffffff";
}

export function TaskTagChips({ tags, max }: { tags: Tag[]; max: number }) {
  if (tags.length === 0) return null;
  const shown = tags.slice(0, max);
  const overflow = tags.length - shown.length;
  return (
    <div
      className="task-tag-chips"
      aria-label={`标签：${tags.map((t) => t.name).join(", ")}`}
    >
      {shown.map((tag) => (
        <span
          key={tag.id}
          className="task-tag-chip"
          style={{ background: tag.color, color: tagContrastColor(tag.color) }}
          title={tag.name}
        >
          {tag.name}
        </span>
      ))}
      {overflow > 0 && <span className="task-tag-chip overflow">+{overflow}</span>}
    </div>
  );
}

export function EmptyState({
  filter,
  view,
  onAdd,
  onResetFilters,
}: {
  filter: FilterKey;
  view: "main" | "history";
  onAdd: () => void;
  onResetFilters?: () => void;
}) {
  useLocale();
  if (onResetFilters) {
    return (
      <div className="empty-state" role="status">
        <SearchX size={34} aria-hidden="true" />
        <h2>{t("empty.noMatches")}</h2>
        <button type="button" onClick={onResetFilters}>
          {t("historyFilter.reset")}
        </button>
      </div>
    );
  }
  if (view === "history") {
    return (
      <div className="empty-state" role="status">
        <Archive size={36} aria-hidden="true" />
        <h2>{t("empty.noHistoryTasks")}</h2>
        <p>{t("empty.noHistoryTasksDesc")}</p>
      </div>
    );
  }
  return (
    <div className="empty-state" role="status">
      <Download size={36} aria-hidden="true" />
      <h2>{filter === "all" ? t("empty.noTasks") : t("empty.noTasksInCategory")}</h2>
      <p>{t("empty.noTasksDesc")}</p>
      <button type="button" onClick={onAdd}>
        {t("nav.newTask")}
      </button>
    </div>
  );
}
