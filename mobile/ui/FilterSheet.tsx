import { useState } from "react";
import { Bookmark, Check, Plus, Trash2, X } from "lucide-react";
import type { SavedFilterView, Tag } from "./bridge";
import { SegmentedSlider } from "./components/SegmentedSlider";
import { bytes } from "./model";
import { Sheet } from "./Sheet";
import { applySizePreset, countActiveFilters, DATE_RANGES, EMPTY_FILTER, hasDateFilter, hasInvertedDateRange,
  isSizePresetSelected, isSmartPresetActive, MIB, MOBILE_SIZE_PRESETS, MOBILE_SMART_PRESETS, normalizeSavedFilter,
  sameFilter, SORTS, TASK_STATUSES, toggleFilterValue, toggleSmartPreset,
  type MobileFilter, type MobileSizePresetId, type MobileSmartPresetId, type TaskDateField } from "./task-filter-model";
import { taskStatusLabel, useTaskText } from "./task-list-text";
import { DATE_LABELS, DIRECTION_LABELS, SORT_LABELS, useWorkspaceText, workspaceSourceLabel } from "./workspace-text";

const directions = ["default", "asc", "desc"] as const;
const dateFieldLabels = { created_at: "dateAdded", completed_at: "dateCompleted" } as const;
const smartPresetLabels: Record<MobileSmartPresetId, "smartPreset.today" | "smartPreset.large" | "smartPreset.attention" | "smartPreset.active"> = {
  today: "smartPreset.today",
  large: "smartPreset.large",
  attention: "smartPreset.attention",
  active: "smartPreset.active",
};
const sizePresetLabels: Record<MobileSizePresetId, "sizePreset.all" | "sizePreset.lt10m" | "sizePreset.10m100m" | "sizePreset.100m1g" | "sizePreset.ge1g"> = {
  all: "sizePreset.all",
  lt10m: "sizePreset.lt10m",
  "10m-100m": "sizePreset.10m100m",
  "100m-1g": "sizePreset.100m1g",
  ge1g: "sizePreset.ge1g",
};
type FilterTab = "basic" | "advanced";

function megabytesToBytes(value: number): number | null {
  const valueBytes = value * MIB;
  return Number.isFinite(valueBytes) ? Math.max(0, valueBytes) : null;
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
    <span className="savedViewsLabel"><Bookmark />{t("views")}</span>
    {views.map(v => {
      const activeView = sameFilter(filter, normalizeSavedFilter(v.filter));
      return <button key={v.id} type="button" className={"savedViewPill" + (activeView ? " active" : "")}
        aria-pressed={activeView} onClick={() => onApply(v)}>{v.name}</button>;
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

function TaskDateControls({ filter, dateField, onChange }: {
  filter: MobileFilter;
  dateField: TaskDateField;
  onChange: (next: MobileFilter) => void;
}) {
  const t = useWorkspaceText();
  return <section className="filterSection filterBlock">
    <h3>{t(dateFieldLabels[dateField])}</h3>
    <div className="chipWrap">
      {DATE_RANGES.map(key => <button key={key} type="button" className={"chipBtn" + (filter.date === key ? " active" : "")}
        aria-pressed={filter.date === key} onClick={() => onChange({ ...filter, date: key })}>{t(DATE_LABELS[key])}</button>)}
    </div>
    {filter.date === "custom" && <div className="sortGrid">
      <label className="field">{t("startDate")}
        <input type="date" min="0001-01-01" max={filter.dateEnd || "9999-12-31"} value={filter.dateStart}
          onChange={event => onChange({ ...filter, dateStart: event.currentTarget.value })} />
      </label>
      <label className="field">{t("endDate")}
        <input type="date" min={filter.dateStart || "0001-01-01"} max="9999-12-31" value={filter.dateEnd}
          onChange={event => onChange({ ...filter, dateEnd: event.currentTarget.value })} />
      </label>
    </div>}
    {hasInvertedDateRange(filter) && <p className="badText" role="status">{t("dateInverted")}</p>}
    {dateField === "completed_at" && hasDateFilter(filter) && <small className="mutedSmall">{t("completionDatesOnly")}</small>}
  </section>;
}

export function FilterSheet({
  filter,
  dateField,
  tags,
  domains,
  sources,
  savedViews,
  onChange,
  onClear,
  onSaveView,
  onDeleteView,
  close,
}: {
  filter: MobileFilter;
  dateField: TaskDateField;
  tags: Tag[];
  domains: string[];
  sources: string[];
  savedViews: SavedFilterView[];
  onChange: (next: MobileFilter) => void;
  onClear: () => void;
  onSaveView: (name: string, filter: MobileFilter) => Promise<void>;
  onDeleteView: (id: string, name: string) => Promise<void>;
  close: () => void;
}) {
  const t = useWorkspaceText();
  const taskText = useTaskText();
  const [viewName, setViewName] = useState("");
  const [saving, setSaving] = useState(false);
  const hasAdvanced = Boolean(filter.statuses.length || filter.sources.length
    || filter.domain || filter.sizeMin !== null || filter.sizeMax !== null);
  const [tab, setTab] = useState<FilterTab>(() => (hasAdvanced ? "advanced" : "basic"));
  const invalidSizeRange = filter.sizeMin !== null && filter.sizeMax !== null && filter.sizeMin > filter.sizeMax;
  const invalidFilter = invalidSizeRange || hasInvertedDateRange(filter);

  const advCount = filter.statuses.length + filter.sources.length + (filter.domain ? 1 : 0)
    + (filter.sizeMin !== null || filter.sizeMax !== null ? 1 : 0);

  async function saveCurrentView() {
    const trimmed = viewName.trim();
    if (!trimmed || saving || invalidFilter) return;
    setSaving(true);
    try {
      await onSaveView(trimmed, normalizeSavedFilter(filter));
      setViewName("");
    } finally { setSaving(false); }
  }

  return <Sheet
    variant="dialog"
    title={t("filterTitle")}
    close={close}
    className="taskFilterSheet"
    footer={<div className="tools between">
      <button type="button" disabled={countActiveFilters(filter) === 0} onClick={onClear}>{t("resetAll")}</button>
      <button type="button" className="primary" disabled={invalidFilter} onClick={close}>{t("done")}</button>
    </div>}
  >
    <SegmentedSlider
      variant="pill"
      size="sm"
      ariaLabel={t("filterTitle")}
      value={tab}
      onChange={setTab}
      options={[
        { value: "basic", label: t("filterTabBasic") },
        { value: "advanced", label: t("filterTabAdvanced"), badge: advCount > 0 ? advCount : undefined },
      ]}
    />

    {tab === "basic" && <>
      <section className="filterSection filterBlock">
        <h3>{t("smartPresets")}</h3>
        <div className="chipWrap" role="group" aria-label={t("smartPresets")}>
          {MOBILE_SMART_PRESETS.map(preset => {
            const active = isSmartPresetActive(filter, preset);
            return <button key={preset.id} type="button" className={"chipBtn" + (active ? " active" : "")}
              aria-pressed={active} onClick={() => onChange(toggleSmartPreset(filter, preset))}>
              {t(smartPresetLabels[preset.id])}{active && <Check aria-hidden="true" />}
            </button>;
          })}
        </div>
      </section>

      <section className="filterSection filterBlock">
        <h3>{t("savedViews")}</h3>
        {savedViews.length > 0 ? <div className="savedViewList">
          {savedViews.map(v => {
            const parsed = normalizeSavedFilter(v.filter);
            const isCurrent = sameFilter(filter, parsed);
            return <div key={v.id} className="savedViewItem">
              <button type="button" className={"chipBtn" + (isCurrent ? " active" : "")}
                aria-pressed={isCurrent} onClick={() => onChange(parsed)}>
                <Bookmark />{v.name}{isCurrent && <Check />}
              </button>
              <button type="button" className="icon" aria-label={t("deleteView", { name: v.name })} disabled={saving}
                onClick={() => void onDeleteView(v.id, v.name)}><Trash2 /></button>
            </div>;
          })}
        </div> : <p className="wsSheetHint">{t("savedViewsHint")}</p>}
        <div className="tagCreateRow">
          <input value={viewName} onChange={e => setViewName(e.target.value)} placeholder={t("viewNamePlaceholder")} aria-label={t("viewName")} />
          <button type="button" disabled={saving || invalidFilter || !viewName.trim() || countActiveFilters(filter) === 0}
            onClick={() => void saveCurrentView()}><Plus />{t("saveView")}</button>
        </div>
      </section>

      <section className="filterSection filterBlock">
        <h3>{t("taskSort")}</h3>
        <div className="sortGrid">
          {SORTS.map(s => <button key={s} type="button" className={"chipBtn" + (filter.sort === s ? " active" : "")}
            aria-pressed={filter.sort === s}
            onClick={() => onChange({ ...filter, sort: s, sortDirection: s === "队列顺序" ? "default" : filter.sortDirection })}>{t(SORT_LABELS[s])}{filter.sort === s && <Check />}</button>)}
        </div>
        {filter.sort !== "队列顺序" && <div className="chipWrap" role="group" aria-label={t("sortDirection")}>
          {directions.map(direction => <button key={direction} type="button" className={"chipBtn" + (filter.sortDirection === direction ? " active" : "")}
            aria-pressed={filter.sortDirection === direction} onClick={() => onChange({ ...filter, sortDirection: direction })}>{t(DIRECTION_LABELS[direction])}</button>)}
        </div>}
      </section>

      <TaskDateControls filter={filter} dateField={dateField} onChange={onChange} />

      {tags.length > 0 && <section className="filterSection filterBlock">
        <h3>{t("taskTags")}</h3>
        <div className="chipWrap">
          <button type="button" className={"chipBtn" + (!filter.tagIds.length ? " active" : "")}
            aria-pressed={!filter.tagIds.length} onClick={() => onChange({ ...filter, tagIds: [] })}>{t("allTags")}</button>
          {tags.map(tag => <button key={tag.id} type="button" className={"chipBtn" + (filter.tagIds.includes(tag.id) ? " active" : "")}
            aria-pressed={filter.tagIds.includes(tag.id)}
            onClick={() => onChange({ ...filter, tagIds: toggleFilterValue(filter.tagIds, tag.id) })}>
            <i className="tagDot" style={{ background: tag.color || "var(--blue)" }} />{tag.name}</button>)}
        </div>
      </section>}
    </>}

    <details className="taskFilterAdvanced" open={tab === "advanced"}>
      <summary onClick={e => { e.preventDefault(); setTab(prev => (prev === "advanced" ? "basic" : "advanced")); }}>
        {t("advanced")}
      </summary>
      <div className="filterSection">
        <h3>{t("taskStatus")}</h3>
        <div className="chipWrap">
          {TASK_STATUSES.map(status => {
            const label = taskStatusLabel(status, taskText);
            return <button key={status} type="button" className={"chipBtn" + (filter.statuses.includes(status) ? " active" : "")}
              aria-pressed={filter.statuses.includes(status)} aria-label={t("filterStatus", { status: label })}
              onClick={() => onChange({ ...filter, statuses: toggleFilterValue(filter.statuses, status) })}>{label}</button>;
          })}
        </div>
      </div>
      {sources.length > 0 && <div className="filterSection">
        <h3>{t("taskSource")}</h3>
        <div className="chipWrap">
          {sources.map(source => <button key={source} type="button" className={"chipBtn" + (filter.sources.includes(source) ? " active" : "")}
            aria-pressed={filter.sources.includes(source)} onClick={() => onChange({ ...filter, sources: toggleFilterValue(filter.sources, source) })}>
            {workspaceSourceLabel(source, t)}</button>)}
        </div>
      </div>}
      {(domains.length > 0 || filter.domain) && <label className="field">{t("sourceDomain")}
        <select value={filter.domain} onChange={e => onChange({ ...filter, domain: e.target.value })}>
          <option value="">{t("allDomains")}</option>
          {filter.domain && !domains.includes(filter.domain) && <option>{filter.domain}</option>}
          {domains.map(host => <option key={host}>{host}</option>)}
        </select>
      </label>}
      <section className="filterSection">
        <h3>{t("fileSize")}</h3>
        <div className="chipWrap" role="group" aria-label={t("sizePresets")}>
          {MOBILE_SIZE_PRESETS.map(preset => {
            const selected = isSizePresetSelected(filter, preset);
            return <button key={preset.id} type="button" className={"chipBtn" + (selected ? " active" : "")}
              aria-pressed={selected} onClick={() => onChange(applySizePreset(filter, preset))}>
              {t(sizePresetLabels[preset.id])}
            </button>;
          })}
        </div>
        <div className="sortGrid">
          <label className="field">{t("minSize")}
            <input inputMode="decimal" type="number" min={0} step="any" value={filter.sizeMin === null ? "" : filter.sizeMin / MIB}
              onChange={e => onChange({ ...filter, sizeMin: megabytesToBytes(e.target.valueAsNumber) })} />
          </label>
          <label className="field">{t("maxSize")}
            <input inputMode="decimal" type="number" min={0} step="any" value={filter.sizeMax === null ? "" : filter.sizeMax / MIB}
              onChange={e => onChange({ ...filter, sizeMax: megabytesToBytes(e.target.valueAsNumber) })} />
          </label>
        </div>
        {invalidSizeRange && <p className="badText" role="status">{t("sizeInverted")}</p>}
      </section>
    </details>
  </Sheet>;
}
