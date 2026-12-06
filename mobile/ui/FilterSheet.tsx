import { Bookmark, X } from "lucide-react";
import type { SavedFilterView, Tag } from "./bridge";
import { bytes } from "./model";
import {
  countActiveFilters, EMPTY_FILTER, hasDateFilter, isSmartPresetActive, MOBILE_SMART_PRESETS,
  normalizeSavedFilter, sameFilter, SORTS, toggleFilterValue, toggleSmartPreset,
  type MobileFilter, type TaskDateField,
} from "./task-filter-model";
import { taskStatusLabel, useTaskText } from "./task-list-text";
import { DATE_LABELS, DIRECTION_LABELS, SHORT_SORT_LABELS, SORT_LABELS, useWorkspaceText, workspaceSourceLabel } from "./workspace-text";

const dateFieldLabels = { created_at: "dateAdded", completed_at: "dateCompleted" } as const;
const largePreset = MOBILE_SMART_PRESETS.find(preset => preset.id === "large")!;
const attentionPreset = MOBILE_SMART_PRESETS.find(preset => preset.id === "attention")!;

function sortIsDescending(filter: MobileFilter): boolean {
  return filter.sortDirection === "desc" || (filter.sortDirection === "default" && filter.sort !== "文件名");
}

export function SavedViewsStrip({
  views,
  filter,
  onApply,
}: {
  views: SavedFilterView[];
  filter: MobileFilter;
  onApply: (view: SavedFilterView) => void;
}) {
  const t = useWorkspaceText();
  if (!views.length) return null;
  return <div className="savedViewsStrip" role="group" aria-label={t("viewGroup")}>
    {views.map(v => {
      const activeView = sameFilter(filter, normalizeSavedFilter(v.filter));
      return <button key={v.id} type="button" className={"savedViewPill" + (activeView ? " active" : "")}
        aria-pressed={activeView} onClick={() => onApply(v)}><Bookmark aria-hidden="true" /><span>{v.name}</span></button>;
    })}
  </div>;
}

export function ActiveFilterBar({
  filter,
  dateField,
  tags,
  onChange,
  onClear,
}: {
  filter: MobileFilter;
  dateField: TaskDateField;
  tags: Tag[];
  onChange: (next: MobileFilter) => void;
  onClear: () => void;
}) {
  const t = useWorkspaceText();
  const taskText = useTaskText();
  if (!countActiveFilters(filter)) return null;
  const dateLabel = filter.date === "custom" ? t("dateSpan", { start: filter.dateStart || t("unlimited"), end: filter.dateEnd || t("unlimited") })
    : t(DATE_LABELS[filter.date]);

  return <div className="filterSummary" aria-label={t("filtersApplied")}>
    <div className="filterChips">
      {(filter.sort !== EMPTY_FILTER.sort || filter.sortDirection !== "default") &&
        <button type="button" className="filterChip" onClick={() => onChange({ ...filter, sort: EMPTY_FILTER.sort, sortDirection: "default" })}>
          {t("sortChip", { label: t(SORT_LABELS[filter.sort]) })}{filter.sortDirection !== "default" && ` · ${t(DIRECTION_LABELS[filter.sortDirection])}`}<X />
        </button>}
      {filter.tagIds.map(id => <button key={id} type="button" className="filterChip" onClick={() => onChange({ ...filter, tagIds: toggleFilterValue(filter.tagIds, id) })}>
        {t("tagChip", { label: tags.find(tag => tag.id === id)?.name || id })}<X /></button>)}
      {filter.statuses.map(status => <button key={status} type="button" className="filterChip" onClick={() => onChange({ ...filter, statuses: toggleFilterValue(filter.statuses, status) })}>
        {taskStatusLabel(status, taskText)}<X /></button>)}
      {filter.sources.map(source => <button key={source} type="button" className="filterChip" onClick={() => onChange({ ...filter, sources: toggleFilterValue(filter.sources, source) })}>
        {workspaceSourceLabel(source, t)}<X /></button>)}
      {(filter.sizeMin !== null || filter.sizeMax !== null) && <button type="button" className="filterChip" onClick={() => onChange({ ...filter, sizeMin: null, sizeMax: null })}>
        {filter.sizeMin === null ? t("unlimited") : bytes(filter.sizeMin)} – {filter.sizeMax === null ? t("unlimited") : bytes(filter.sizeMax)}<X /></button>}
      {hasDateFilter(filter) && <button type="button" className="filterChip" onClick={() => onChange({ ...filter, date: "all", dateStart: "", dateEnd: "" })}>
        {t(dateFieldLabels[dateField])} · {dateLabel}<X /></button>}
      {filter.domain && <button type="button" className="filterChip" onClick={() => onChange({ ...filter, domain: "" })}>
        {t("domainChip", { host: filter.domain })}<X /></button>}
    </div>
    <button type="button" className="textBtn compactBtn" onClick={onClear}>{t("clearFilters")}</button>
  </div>;
}

export function InlineFilterDrawer({
  filter,
  onChange,
  onClear,
}: {
  filter: MobileFilter;
  onChange: (next: MobileFilter) => void;
  onClear: () => void;
}) {
  const t = useWorkspaceText();
  const isDesc = sortIsDescending(filter);
  const largeActive = isSmartPresetActive(filter, largePreset);
  const attentionActive = isSmartPresetActive(filter, attentionPreset);
  const activeCount = countActiveFilters(filter);

  function selectSort(sort: (typeof SORTS)[number]) {
    if (filter.sort !== sort) {
      onChange({ ...filter, sort, sortDirection: "default" });
    } else if (sort !== "队列顺序") {
      onChange({ ...filter, sortDirection: isDesc ? "asc" : "desc" });
    }
  }

  function toggleDate(range: "today" | "7d") {
    onChange({ ...filter, date: filter.date === range ? "all" : range, dateStart: "", dateEnd: "" });
  }

  return <section className="inlineFilterDrawer" aria-label={t("filterTitle")}>
    <div className="inlineDrawerRow" role="group" aria-label={t("taskSort")}>
      <span className="inlineDrawerLabel">{t("inlineSortLabel")}</span>
      <div className="inlineDrawerPills">
        {SORTS.map(s => {
          const active = filter.sort === s;
          const dirMark = active && s !== "队列顺序" ? (isDesc ? " ↓" : " ↑") : "";
          return <button key={s} type="button" className={"inlineDrawerPill" + (active ? " active" : "")}
            aria-pressed={active} aria-label={t(SORT_LABELS[s])} onClick={() => selectSort(s)}>
            {t(SHORT_SORT_LABELS[s])}{dirMark && <span className="inlineDrawerArrow" aria-hidden="true">{dirMark}</span>}
          </button>;
        })}
      </div>
    </div>
    <div className="inlineDrawerRow" role="group" aria-label={t("smartPresets")}>
      <span className="inlineDrawerLabel">{t("inlineFilterLabel")}</span>
      <div className="inlineDrawerPills">
        <button type="button" className={"inlineDrawerPill" + (filter.date === "today" ? " active" : "")}
          aria-pressed={filter.date === "today"} onClick={() => toggleDate("today")}>{t("date.today")}</button>
        <button type="button" className={"inlineDrawerPill" + (filter.date === "7d" ? " active" : "")}
          aria-pressed={filter.date === "7d"} onClick={() => toggleDate("7d")}>{t("date.7d")}</button>
        <button type="button" className={"inlineDrawerPill" + (largeActive ? " active" : "")}
          aria-pressed={largeActive} aria-label={t("smartPreset.large")}
          onClick={() => onChange(toggleSmartPreset(filter, largePreset))}>{t("inlineLarge")}</button>
        <button type="button" className={"inlineDrawerPill" + (attentionActive ? " active" : "")}
          aria-pressed={attentionActive}
          onClick={() => onChange(toggleSmartPreset(filter, attentionPreset))}>{t("smartPreset.attention")}</button>
        {activeCount > 0 && <button type="button" className="inlineDrawerReset" onClick={onClear}>{t("clearFilters")}</button>}
      </div>
    </div>
  </section>;
}
