import { useMemo, useState } from "react";
import { Save, X } from "lucide-react";
import { t } from "../../i18n";
import type { AdvancedFilter, QuickView, Tag, TaskStatus } from "../../types";
import { isAdvancedFilterEmpty } from "../../formatters";
import {
  EXTRA_FILTER_STATUSES,
  FILTER_STATUS_TONES,
  PRIMARY_FILTER_STATUSES,
  SIZE_PRESETS_MB,
  SMART_FILTER_PRESETS,
  countExtraSelectedStatuses,
  isSizePresetActive,
  isSmartPresetActive,
  toggleSizePreset,
  toggleSmartPreset,
} from "./advanced-filter-model";

const SOURCE_KEYS: Record<string, string> = {
  manual: "advancedFilter.sourceManual",
  extension: "advancedFilter.sourceExtension",
  "deep-link": "advancedFilter.sourceDeepLink",
  desktop: "advancedFilter.sourceDesktop",
  clipboard: "advancedFilter.sourceClipboard",
};

export function AdvancedFilterPanel({
  value,
  onChange,
  tags,
  quickViews,
  onApplyQuickView,
  onSaveQuickView,
  onDeleteQuickView,
  onClear,
  matchedCount,
  totalCount,
  domains,
}: {
  value: AdvancedFilter;
  onChange: (next: AdvancedFilter) => void;
  tags: Tag[];
  quickViews: QuickView[];
  onApplyQuickView: (view: QuickView) => void;
  onSaveQuickView: (name: string) => void;
  onDeleteQuickView: (id: string) => void;
  onClear: () => void;
  matchedCount?: number;
  totalCount?: number;
  domains?: string[];
}) {
  const [saveName, setSaveName] = useState("");
  const [showSaveInput, setShowSaveInput] = useState(false);
  const [showMoreStatuses, setShowMoreStatuses] = useState(
    () => countExtraSelectedStatuses(value) > 0
  );

  const uniqueDomains = useMemo(() => {
    if (!domains || domains.length === 0) return [];
    const seen = new Set<string>();
    const result: string[] = [];
    for (const raw of domains) {
      const normalized = raw.trim();
      if (!normalized) continue;
      const key = normalized.toLowerCase();
      if (seen.has(key)) continue;
      seen.add(key);
      result.push(normalized);
      if (result.length >= 8) break;
    }
    return result;
  }, [domains]);

  const visibleStatuses = showMoreStatuses
    ? [...PRIMARY_FILTER_STATUSES, ...EXTRA_FILTER_STATUSES]
    : PRIMARY_FILTER_STATUSES;
  const extraSelectedCount = countExtraSelectedStatuses(value);

  const toggleStatus = (status: TaskStatus) => {
    onChange({
      ...value,
      statuses: value.statuses.includes(status)
        ? value.statuses.filter((s) => s !== status)
        : [...value.statuses, status],
    });
  };
  const toggleTag = (id: string) => {
    onChange({
      ...value,
      tagIds: value.tagIds.includes(id)
        ? value.tagIds.filter((item) => item !== id)
        : [...value.tagIds, id],
    });
  };
  const toggleSource = (src: string) => {
    onChange({
      ...value,
      sources: value.sources.includes(src)
        ? value.sources.filter((s) => s !== src)
        : [...value.sources, src],
    });
  };

  const isEmpty = isAdvancedFilterEmpty(value);

  return (
    <div
      className="advanced-filter-panel"
      role="region"
      aria-label={t("advancedFilter.title")}
    >
      {/* 统一紧凑顶栏：智能快筛 + 已保存快捷视图 + 命中统计与保存/清除 */}
      <div className="af-top-strip">
        <div className="af-presets-group" role="group" aria-label="智能快筛">
          <span className="af-eyebrow">智能快筛</span>
          <div className="advanced-filter-chips af-strip-chips">
            {SMART_FILTER_PRESETS.map((preset) => {
              const active = isSmartPresetActive(value, preset);
              return (
                <button
                  key={preset.id}
                  type="button"
                  className={`filter-chip af-smart-chip${active ? " active" : ""}`}
                  aria-pressed={active}
                  title={preset.description}
                  onClick={() => onChange(toggleSmartPreset(value, preset))}
                >
                  <i
                    className="af-dot"
                    data-tone={preset.tone}
                    aria-hidden="true"
                  />
                  <span>{preset.label}</span>
                </button>
              );
            })}
          </div>
        </div>

        {quickViews.length > 0 && (
          <div className="af-quickviews-wrap">
            <span className="af-strip-divider" aria-hidden="true" />
            <span className="af-eyebrow">{t("advancedFilter.quickViews")}</span>
            <div className="advanced-filter-chips af-strip-chips">
              {quickViews.map((qv) => (
                <span key={qv.id} className="quick-view-chip">
                  <button
                    className="filter-chip"
                    onClick={() => onApplyQuickView(qv)}
                    type="button"
                    title={t("advancedFilter.applyQuickView", {
                      name: qv.name,
                    })}
                  >
                    {qv.name}
                  </button>
                  <button
                    className="quick-view-delete"
                    onClick={() => onDeleteQuickView(qv.id)}
                    type="button"
                    title={t("advancedFilter.deleteQuickView")}
                    aria-label={t("advancedFilter.deleteQuickView")}
                  >
                    <X size={10} />
                  </button>
                </span>
              ))}
            </div>
          </div>
        )}

        <div className="af-strip-actions">
          {matchedCount != null && totalCount != null && (
            <span className={isEmpty ? "af-match-count" : "af-match-count active"}>
              {isEmpty
                ? t("advancedFilter.totalCount", { total: totalCount })
                : t("advancedFilter.matchedCount", {
                    matched: matchedCount,
                    total: totalCount,
                  })}
            </span>
          )}
          {showSaveInput ? (
            <div className="af-save-inline">
              <input
                autoFocus
                type="text"
                placeholder={t("advancedFilter.quickViewName")}
                value={saveName}
                onChange={(e) => setSaveName(e.target.value)}
                onKeyDown={(e) => {
                  if (e.key === "Enter" && saveName.trim() && !isEmpty) {
                    e.preventDefault();
                    onSaveQuickView(saveName.trim());
                    setSaveName("");
                    setShowSaveInput(false);
                  } else if (e.key === "Escape") {
                    e.preventDefault();
                    e.stopPropagation();
                    setShowSaveInput(false);
                    setSaveName("");
                  }
                }}
                maxLength={20}
                aria-label={t("advancedFilter.quickViewName")}
              />
              <button
                className="af-inline-btn primary"
                onClick={() => {
                  if (saveName.trim()) {
                    onSaveQuickView(saveName.trim());
                    setSaveName("");
                    setShowSaveInput(false);
                  }
                }}
                disabled={!saveName.trim() || isEmpty}
                type="button"
              >
                {t("common.save")}
              </button>
              <button
                className="af-inline-btn"
                onClick={() => {
                  setShowSaveInput(false);
                  setSaveName("");
                }}
                type="button"
              >
                {t("common.cancel")}
              </button>
            </div>
          ) : (
            <button
              className="af-inline-btn"
              onClick={() => setShowSaveInput(true)}
              disabled={isEmpty}
              type="button"
              title={t("advancedFilter.saveAsQuickView")}
            >
              <Save size={11} />
              <span>{t("advancedFilter.saveShort")}</span>
            </button>
          )}
          <button
            className="af-inline-btn"
            onClick={onClear}
            disabled={isEmpty}
            type="button"
          >
            {t("advancedFilter.clearFilter")}
          </button>
        </div>
      </div>

      {/* 均衡双栏紧凑矩阵 */}
      <div className="af-matrix">
        <div className="af-col">
          <div className="af-row">
            <span className="af-eyebrow">{t("advancedFilter.status")}</span>
            <div className="advanced-filter-chips">
              {visibleStatuses.map((status) => (
                <button
                  key={status}
                  className={`filter-chip${
                    value.statuses.includes(status) ? " active" : ""
                  }`}
                  onClick={() => toggleStatus(status)}
                  type="button"
                  aria-pressed={value.statuses.includes(status)}
                >
                  <i
                    className="af-dot"
                    data-tone={FILTER_STATUS_TONES[status]}
                    aria-hidden="true"
                  />
                  <span>{t("statusFilter." + status)}</span>
                </button>
              ))}
              <button
                type="button"
                className="filter-chip af-more-toggle"
                onClick={() => setShowMoreStatuses((prev) => !prev)}
                aria-expanded={showMoreStatuses}
              >
                {showMoreStatuses
                  ? t("advancedFilter.collapseStatuses")
                  : extraSelectedCount > 0
                  ? t("advancedFilter.moreStatusesActive", {
                      count: EXTRA_FILTER_STATUSES.length,
                      selected: extraSelectedCount,
                    })
                  : t("advancedFilter.moreStatuses", {
                      count: EXTRA_FILTER_STATUSES.length,
                    })}
              </button>
            </div>
          </div>

          <div className="af-row">
            <span className="af-eyebrow">{t("advancedFilter.source")}</span>
            <div className="advanced-filter-chips">
              {Object.keys(SOURCE_KEYS).map((src) => (
                <button
                  key={src}
                  className={`filter-chip${
                    value.sources.includes(src) ? " active" : ""
                  }`}
                  onClick={() => toggleSource(src)}
                  type="button"
                  aria-pressed={value.sources.includes(src)}
                >
                  {t(SOURCE_KEYS[src])}
                </button>
              ))}
            </div>
          </div>

          <div className="af-row">
            <span className="af-eyebrow">{t("advancedFilter.addedDate")}</span>
            <div className="af-inputs-pair">
              <input
                type="date"
                aria-label={t("advancedFilter.startDate")}
                value={
                  value.dateFrom
                    ? new Date(value.dateFrom).toISOString().slice(0, 10)
                    : ""
                }
                onChange={(e) => {
                  const v = e.target.value;
                  onChange({
                    ...value,
                    dateFrom: v ? new Date(v + "T00:00:00").getTime() : null,
                  });
                }}
              />
              <span className="af-range-sep">{t("historyFilter.to")}</span>
              <input
                type="date"
                aria-label={t("advancedFilter.endDate")}
                value={
                  value.dateTo
                    ? new Date(value.dateTo).toISOString().slice(0, 10)
                    : ""
                }
                onChange={(e) => {
                  const v = e.target.value;
                  onChange({
                    ...value,
                    dateTo: v
                      ? new Date(v + "T23:59:59.999").getTime()
                      : null,
                  });
                }}
              />
            </div>
          </div>
        </div>

        <div className="af-col">
          <div className="af-row af-row-domain">
            <span className="af-eyebrow">{t("advancedFilter.domain")}</span>
            <div className="af-domain-control">
              <div className="af-domain-input-wrap">
                <input
                  type="text"
                  className="af-domain-input"
                  placeholder={t("advancedFilter.domainPlaceholder")}
                  value={value.domain}
                  onChange={(e) =>
                    onChange({ ...value, domain: e.target.value })
                  }
                  aria-label={t("advancedFilter.domain")}
                />
                {value.domain.length > 0 && (
                  <button
                    type="button"
                    className="af-input-clear"
                    onClick={() => onChange({ ...value, domain: "" })}
                    title="清空域名筛选"
                    aria-label="清空域名筛选"
                  >
                    <X size={11} />
                  </button>
                )}
              </div>
              {uniqueDomains.length > 0 && (
                <div
                  className="af-domain-chips"
                  role="group"
                  aria-label="常用域名快选"
                >
                  {uniqueDomains.map((domain) => {
                    const active =
                      value.domain.trim().toLowerCase() ===
                      domain.toLowerCase();
                    return (
                      <button
                        key={domain}
                        type="button"
                        className={`filter-chip af-domain-chip${
                          active ? " active" : ""
                        }`}
                        aria-pressed={active}
                        title={domain}
                        onClick={() =>
                          onChange({
                            ...value,
                            domain: active ? "" : domain,
                          })
                        }
                      >
                        {domain}
                      </button>
                    );
                  })}
                </div>
              )}
            </div>
          </div>

          <div className="af-row">
            <span className="af-eyebrow">{t("advancedFilter.sizeRange")}</span>
            <div className="af-inputs-pair">
              <input
                type="number"
                min={0}
                placeholder={t("advancedFilter.sizeMinPlaceholder")}
                value={
                  value.sizeMin != null
                    ? (value.sizeMin / (1024 * 1024)).toString()
                    : ""
                }
                onChange={(e) => {
                  const v = e.target.value
                    ? Number(e.target.value) * 1024 * 1024
                    : null;
                  onChange({
                    ...value,
                    sizeMin:
                      v != null && Number.isFinite(v) ? Math.max(0, v) : null,
                  });
                }}
                aria-label={t("advancedFilter.sizeMinPlaceholder")}
              />
              <span className="af-range-sep">{t("historyFilter.to")}</span>
              <input
                type="number"
                min={0}
                placeholder={t("advancedFilter.sizeMaxPlaceholder")}
                value={
                  value.sizeMax != null
                    ? (value.sizeMax / (1024 * 1024)).toString()
                    : ""
                }
                onChange={(e) => {
                  const v = e.target.value
                    ? Number(e.target.value) * 1024 * 1024
                    : null;
                  onChange({
                    ...value,
                    sizeMax:
                      v != null && Number.isFinite(v) ? Math.max(0, v) : null,
                  });
                }}
                aria-label={t("advancedFilter.sizeMaxPlaceholder")}
              />
              {SIZE_PRESETS_MB.map((preset) => {
                const active = isSizePresetActive(value, preset.minMb);
                return (
                  <button
                    key={preset.minMb}
                    type="button"
                    className={active ? "filter-chip active" : "filter-chip"}
                    aria-pressed={active}
                    onClick={() =>
                      onChange(toggleSizePreset(value, preset.minMb))
                    }
                  >
                    {preset.label}
                  </button>
                );
              })}
            </div>
          </div>

          {tags.length > 0 && (
            <div className="af-row">
              <span className="af-eyebrow">{t("advancedFilter.tags")}</span>
              <div className="advanced-filter-chips">
                {tags.map((tag) => (
                  <button
                    key={tag.id}
                    className={`filter-chip with-color${
                      value.tagIds.includes(tag.id) ? " active" : ""
                    }`}
                    style={
                      value.tagIds.includes(tag.id)
                        ? { background: tag.color, borderColor: tag.color }
                        : undefined
                    }
                    onClick={() => toggleTag(tag.id)}
                    type="button"
                    aria-pressed={value.tagIds.includes(tag.id)}
                    title={tag.name}
                  >
                    {tag.name}
                  </button>
                ))}
              </div>
            </div>
          )}
        </div>
      </div>
    </div>
  );
}
