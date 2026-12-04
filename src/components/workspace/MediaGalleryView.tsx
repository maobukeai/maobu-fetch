import { useEffect, useMemo, useState, type MouseEvent } from "react";
import { convertFileSrc } from "@tauri-apps/api/core";
import {
  ArrowLeft,
  Disc3,
  Eye,
  Film,
  FolderOpen,
  Image as ImageIcon,
  Info,
  Play,
  RotateCcw,
  Smartphone,
} from "lucide-react";
import { isDesktop } from "../../api";
import { formatBytes, formatDate } from "../../formatters";
import { t, useLocale } from "../../i18n";
import type { DownloadTask } from "../../types";
import { collectSendableTaskLinks } from "../modals/lan-drop-links";
import {
  filterAndSortGalleryItems,
  summarizeGalleryItems,
  type GalleryItem,
  type GalleryKindFilter,
  type GallerySortKey,
} from "./media-gallery-model";

export interface MediaGalleryViewProps {
  tasks: readonly DownloadTask[];
  query: string;
  kind: GalleryKindFilter;
  onKindChange: (kind: GalleryKindFilter) => void;
  selectedIds: ReadonlySet<string>;
  onSelectTask: (task: DownloadTask) => void;
  onOpenTask: (task: DownloadTask) => void;
  onOpenFolder: (task: DownloadTask) => void;
  onInspectDetails: (task: DownloadTask) => void;
  onSendToPhone: (task: DownloadTask) => void;
  onContextMenu: (task: DownloadTask, event: MouseEvent) => void;
  onClearSearch: () => void;
  onBackToAllTasks: () => void;
}

function resolveDesktopPreviewUrl(filePath: string): string | null {
  if (!filePath || !isDesktop()) return null;
  try {
    return convertFileSrc(filePath);
  } catch {
    return null;
  }
}

function MediaGalleryCard({
  item,
  selected,
  onSelect,
  onOpen,
  onOpenFolder,
  onInspectDetails,
  onSendToPhone,
  onContextMenu,
}: {
  item: GalleryItem;
  selected: boolean;
  onSelect: () => void;
  onOpen: () => void;
  onOpenFolder: () => void;
  onInspectDetails: () => void;
  onSendToPhone: () => void;
  onContextMenu: (event: MouseEvent) => void;
}) {
  const { task, kind, filePath, extension, sizeBytes, host, completedAt } = item;
  const [previewFailed, setPreviewFailed] = useState(false);

  useEffect(() => {
    setPreviewFailed(false);
  }, [filePath]);

  const previewUrl = useMemo(
    () => (kind === "audio" ? null : resolveDesktopPreviewUrl(filePath)),
    [filePath, kind]
  );

  const canSendToPhone = useMemo(
    () => collectSendableTaskLinks([task]).length > 0,
    [task]
  );

  const primaryActionLabel =
    kind === "image"
      ? t("mediaGallery.actionView")
      : t("mediaGallery.actionPlay");
  const kindLabel =
    kind === "video"
      ? t("mediaGallery.badgeVideo")
      : kind === "image"
      ? t("mediaGallery.badgeImage")
      : t("mediaGallery.badgeAudio");
  const sourceLabel =
    host ||
    (task.task_kind === "bt"
      ? t("table.btSourceLabel")
      : t("mediaGallery.localSource"));
  const badgeExt = extension || kindLabel;

  return (
    <article
      className={selected ? "mg-card selected" : "mg-card"}
      data-gallery-task-id={task.id}
      data-media-kind={kind}
      tabIndex={0}
      aria-label={task.file_name}
      aria-selected={selected}
      onClick={onSelect}
      onDoubleClick={onOpen}
      onContextMenu={onContextMenu}
      onKeyDown={(event) => {
        if (event.target !== event.currentTarget) return;
        if (event.key === "Enter") {
          event.preventDefault();
          onOpen();
        } else if (event.key === " ") {
          event.preventDefault();
          onSelect();
        }
      }}
    >
      <div className={`mg-card-stage is-${kind}`}>
        {kind === "image" && previewUrl && !previewFailed ? (
          <img
            className="mg-thumb-media"
            src={previewUrl}
            alt={task.file_name}
            loading="lazy"
            decoding="async"
            onError={() => setPreviewFailed(true)}
          />
        ) : kind === "video" && previewUrl && !previewFailed ? (
          <>
            <video
              className="mg-thumb-media"
              src={previewUrl}
              preload="metadata"
              muted
              playsInline
              onError={() => setPreviewFailed(true)}
            />
            <span className="mg-video-play-indicator" aria-hidden="true">
              <Play size={14} />
            </span>
          </>
        ) : kind === "audio" ? (
          <div className="mg-fallback-surface is-audio" aria-hidden="true">
            <div className="mg-audio-disc">
              <Disc3 size={22} strokeWidth={1.75} />
            </div>
            <div className="mg-audio-bars">
              <span className="mg-bar-1" />
              <span className="mg-bar-2" />
              <span className="mg-bar-3" />
              <span className="mg-bar-4" />
              <span className="mg-bar-5" />
            </div>
          </div>
        ) : (
          <div className={`mg-fallback-surface is-${kind}`} aria-hidden="true">
            <div className="mg-fallback-icon">
              {kind === "video" ? (
                <Film size={22} strokeWidth={1.75} />
              ) : (
                <ImageIcon size={22} strokeWidth={1.75} />
              )}
            </div>
            <span className="mg-fallback-ext">{badgeExt}</span>
          </div>
        )}

        <div className="mg-stage-badges" aria-hidden="true">
          <span className={`mg-badge mg-badge-kind is-${kind}`}>
            {badgeExt}
          </span>
          <span className="mg-badge mg-badge-size">
            {formatBytes(sizeBytes)}
          </span>
        </div>

        <div
          className="mg-card-actions"
          role="toolbar"
          aria-label={task.file_name}
        >
          <button
            type="button"
            className="mg-action-btn mg-action-primary"
            title={primaryActionLabel}
            aria-label={primaryActionLabel}
            onClick={(event) => {
              event.stopPropagation();
              onOpen();
            }}
          >
            {kind === "image" ? <Eye size={13} /> : <Play size={13} />}
            <span>{primaryActionLabel}</span>
          </button>
          <button
            type="button"
            className="mg-action-btn"
            title={t("mediaGallery.actionOpenFolder")}
            aria-label={t("mediaGallery.actionOpenFolder")}
            onClick={(event) => {
              event.stopPropagation();
              onOpenFolder();
            }}
          >
            <FolderOpen size={13} />
          </button>
          <button
            type="button"
            className="mg-action-btn"
            title={t("mediaGallery.actionDetails")}
            aria-label={t("mediaGallery.actionDetails")}
            onClick={(event) => {
              event.stopPropagation();
              onInspectDetails();
            }}
          >
            <Info size={13} />
          </button>
          {canSendToPhone && (
            <button
              type="button"
              className="mg-action-btn"
              title={t("mediaGallery.actionSendToPhone")}
              aria-label={t("mediaGallery.actionSendToPhone")}
              onClick={(event) => {
                event.stopPropagation();
                onSendToPhone();
              }}
            >
              <Smartphone size={13} />
            </button>
          )}
        </div>
      </div>

      <div className="mg-card-meta">
        <div className="mg-card-name" title={task.file_name}>
          {task.file_name}
        </div>
        <div className="mg-card-sub">
          <span className="mg-card-host" title={sourceLabel}>
            {sourceLabel}
          </span>
          <span className="mg-card-dot" aria-hidden="true">
            ·
          </span>
          <span className="mg-card-date">
            {completedAt > 0 ? formatDate(completedAt) : "—"}
          </span>
        </div>
      </div>
    </article>
  );
}

export function MediaGalleryView({
  tasks,
  query,
  kind,
  onKindChange,
  selectedIds,
  onSelectTask,
  onOpenTask,
  onOpenFolder,
  onInspectDetails,
  onSendToPhone,
  onContextMenu,
  onClearSearch,
  onBackToAllTasks,
}: MediaGalleryViewProps) {
  useLocale();
  const [sort, setSort] = useState<GallerySortKey>("newest");

  const allMatchedByQuery = useMemo(
    () => filterAndSortGalleryItems(tasks, { kind: "all", sort, query }),
    [tasks, sort, query]
  );

  const querySummary = useMemo(
    () => summarizeGalleryItems(allMatchedByQuery),
    [allMatchedByQuery]
  );

  const items = useMemo(
    () =>
      kind === "all"
        ? allMatchedByQuery
        : allMatchedByQuery.filter((item) => item.kind === kind),
    [allMatchedByQuery, kind]
  );

  const activeSummary = useMemo(() => summarizeGalleryItems(items), [items]);
  const hasFilters = Boolean(query.trim()) || kind !== "all";

  const kindOptions: ReadonlyArray<{
    key: GalleryKindFilter;
    label: string;
    count: number;
  }> = [
    {
      key: "all",
      label: t("mediaGallery.filterAll"),
      count: querySummary.count,
    },
    {
      key: "video",
      label: t("mediaGallery.filterVideo"),
      count: querySummary.countsByKind.video,
    },
    {
      key: "image",
      label: t("mediaGallery.filterImage"),
      count: querySummary.countsByKind.image,
    },
    {
      key: "audio",
      label: t("mediaGallery.filterAudio"),
      count: querySummary.countsByKind.audio,
    },
  ];

  const sortOptions: ReadonlyArray<{ key: GallerySortKey; label: string }> = [
    { key: "newest", label: t("mediaGallery.sortNewest") },
    { key: "name", label: t("mediaGallery.sortName") },
    { key: "size", label: t("mediaGallery.sortSize") },
  ];

  return (
    <div className="mg-pane" data-view="gallery">
      <div className="mg-toolbar">
        <div
          className="mg-pills"
          role="tablist"
          data-magnetic-group="pill"
          aria-label={t("mediaGallery.kindFilterAria")}
        >
          {kindOptions.map((opt) => (
            <button
              key={opt.key}
              type="button"
              role="tab"
              className={kind === opt.key ? "mg-pill active" : "mg-pill"}
              aria-selected={kind === opt.key}
              onClick={() => onKindChange(opt.key)}
            >
              <span>{opt.label}</span>
              <small className="mg-pill-count">{opt.count}</small>
            </button>
          ))}
        </div>

        <div className="mg-toolbar-right">
          <span className="mg-telemetry" title={t("mediaGallery.summary", {
            count: activeSummary.count,
            size: formatBytes(activeSummary.totalBytes),
          })}>
            {t("mediaGallery.summary", {
              count: activeSummary.count,
              size: formatBytes(activeSummary.totalBytes),
            })}
          </span>

          <div
            className="mg-sort-group"
            role="tablist"
            data-magnetic-group="pill"
            aria-label={t("mediaGallery.sortAria")}
          >
            {sortOptions.map((opt) => (
              <button
                key={opt.key}
                type="button"
                role="tab"
                className={sort === opt.key ? "mg-sort-btn active" : "mg-sort-btn"}
                aria-selected={sort === opt.key}
                onClick={() => setSort(opt.key)}
              >
                {opt.label}
              </button>
            ))}
          </div>
        </div>
      </div>

      <div className="mg-scroll">
        {items.length === 0 ? (
          <div className="mg-empty">
            <div className="mg-empty-icon" aria-hidden="true">
              <Film size={24} strokeWidth={1.6} />
            </div>
            <h2 className="mg-empty-title">
              {hasFilters
                ? t("mediaGallery.emptyFilteredTitle")
                : t("mediaGallery.emptyTitle")}
            </h2>
            <p className="mg-empty-desc">
              {hasFilters
                ? t("mediaGallery.emptyFilteredDesc")
                : t("mediaGallery.emptyDesc")}
            </p>
            <div className="mg-empty-actions">
              {hasFilters && (
                <button
                  type="button"
                  className="mg-empty-btn primary"
                  onClick={() => {
                    onKindChange("all");
                    onClearSearch();
                  }}
                >
                  <RotateCcw size={13} />
                  <span>{t("mediaGallery.clearFilters")}</span>
                </button>
              )}
              <button
                type="button"
                className="mg-empty-btn"
                onClick={onBackToAllTasks}
              >
                <ArrowLeft size={13} />
                <span>{t("mediaGallery.backToAllTasks")}</span>
              </button>
            </div>
          </div>
        ) : (
          <div
            className="mg-grid"
            role="list"
            aria-label={t("mediaGallery.gridAria")}
          >
            {items.map((item) => (
              <MediaGalleryCard
                key={item.task.id}
                item={item}
                selected={selectedIds.has(item.task.id)}
                onSelect={() => onSelectTask(item.task)}
                onOpen={() => onOpenTask(item.task)}
                onOpenFolder={() => onOpenFolder(item.task)}
                onInspectDetails={() => onInspectDetails(item.task)}
                onSendToPhone={() => onSendToPhone(item.task)}
                onContextMenu={(event) => onContextMenu(item.task, event)}
              />
            ))}
          </div>
        )}
      </div>
    </div>
  );
}
