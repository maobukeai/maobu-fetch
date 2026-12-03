import { useMemo, useState } from "react";
import {
  BarChart3,
  CalendarClock,
  CheckCircle2,
  HardDrive,
  Pause,
  Play,
  TrendingUp,
} from "lucide-react";
import { api } from "../../api";
import { getLocale, t, useLocale } from "../../i18n";
import type { DownloadTask } from "../../types";
import { formatBytes, formatScheduleTime } from "../../formatters";
import { inferCategory } from "../common/EmptyState";
import { Modal } from "../common/Modal";
import {
  buildWorkspaceInsights,
  type InsightCategoryKey,
} from "./workspace-hub-model";

const CATEGORY_LABEL_KEYS: Record<InsightCategoryKey, string> = {
  video: "insights.catVideo",
  images: "insights.catImages",
  audio: "insights.catAudio",
  archives: "insights.catArchives",
  bt: "insights.catBt",
  other: "insights.catOther",
};

export function WorkspaceInsightsModal({
  tasks,
  onClose,
  onFocusTask,
  notify,
}: {
  tasks: DownloadTask[];
  onClose: () => void;
  onFocusTask: (taskId: string) => void;
  notify: (text: string, kind?: "ok" | "error") => void;
}) {
  useLocale();
  const locale = getLocale();
  const [activeTab, setActiveTab] = useState<"overview" | "schedule">("overview");
  const [selectedDayIdx, setSelectedDayIdx] = useState<number>(6);
  const [busyTaskId, setBusyTaskId] = useState<string | null>(null);

  const insights = useMemo(
    () => buildWorkspaceInsights(tasks, Date.now(), locale, inferCategory),
    [tasks, locale]
  );

  const maxDayBytes = useMemo(
    () => Math.max(...insights.days.map((d) => d.bytes), 0),
    [insights.days]
  );
  const maxDayCount = useMemo(
    () => Math.max(...insights.days.map((d) => d.count), 0),
    [insights.days]
  );

  const selectedDay = insights.days[selectedDayIdx] ?? insights.days[6];
  const nonZeroCategories = insights.categoryBreakdown.filter((c) => c.count > 0);

  const runScheduledAction = async (
    taskId: string,
    action: "resume" | "pause"
  ) => {
    setBusyTaskId(taskId);
    try {
      await api.action(taskId, action);
      notify(
        action === "resume"
          ? t("toasts.scheduledTaskStarted")
          : t("toasts.scheduledTaskPaused")
      );
    } catch (error) {
      notify(String(error), "error");
    } finally {
      setBusyTaskId(null);
    }
  };

  return (
    <Modal
      title={t("insights.title")}
      onClose={onClose}
      wide
      dialogClassName="lm-dialog ws-insights-dialog"
      headerAction={
        <div className="ws-insights-tabs" role="tablist">
          <button
            type="button"
            role="tab"
            aria-selected={activeTab === "overview"}
            className={
              activeTab === "overview"
                ? "ws-tab-btn active"
                : "ws-tab-btn"
            }
            onClick={() => setActiveTab("overview")}
          >
            <BarChart3 size={13} />
            <span>{t("insights.tabOverview")}</span>
          </button>
          <button
            type="button"
            role="tab"
            aria-selected={activeTab === "schedule"}
            className={
              activeTab === "schedule"
                ? "ws-tab-btn active"
                : "ws-tab-btn"
            }
            onClick={() => setActiveTab("schedule")}
          >
            <CalendarClock size={13} />
            <span>{t("insights.tabSchedule")}</span>
            {insights.scheduledTasks.length > 0 && (
              <span className="ws-tab-count">
                {insights.scheduledTasks.length}
              </span>
            )}
          </button>
        </div>
      }
    >
      <div className="ws-insights-body">
        <div className="ws-kpi-grid">
          <div className="ws-kpi-pill">
            <span className="ws-kpi-label">
              <CheckCircle2 size={12} />
              {t("insights.kpiTotalCompleted")}
            </span>
            <strong className="ws-kpi-value">
              {t("insights.unitTasks", { count: insights.totalCompletedCount })}
            </strong>
          </div>
          <div className="ws-kpi-pill">
            <span className="ws-kpi-label">
              <HardDrive size={12} />
              {t("insights.kpiTotalVolume")}
            </span>
            <strong className="ws-kpi-value">
              {formatBytes(insights.totalCompletedBytes)}
            </strong>
          </div>
          <div className="ws-kpi-pill">
            <span className="ws-kpi-label">
              <TrendingUp size={12} />
              {t("insights.kpiLast7Days")}
            </span>
            <strong className="ws-kpi-value">
              {t("insights.unitTasks", { count: insights.last7DaysCompletedCount })}
              <small> · {formatBytes(insights.last7DaysCompletedBytes)}</small>
            </strong>
          </div>
          <div className="ws-kpi-pill">
            <span className="ws-kpi-label">
              <CalendarClock size={12} />
              {t("insights.kpiScheduled")}
            </span>
            <strong className="ws-kpi-value">
              {t("insights.unitTasks", { count: insights.scheduledTasks.length })}
            </strong>
          </div>
        </div>

        {activeTab === "overview" ? (
          <div className="ws-insights-overview">
            <section className="ws-insights-section">
              <div className="ws-section-head">
                <h3>{t("insights.chart7dTitle")}</h3>
                <span className="ws-section-hint">
                  {t("insights.chart7dHint")}
                </span>
              </div>
              <div className="ws-bar-chart" role="list">
                {insights.days.map((day, index) => {
                  const ratio =
                    maxDayBytes > 0
                      ? day.bytes / maxDayBytes
                      : maxDayCount > 0
                      ? day.count / maxDayCount
                      : 0;
                  const heightPct = day.count > 0 ? Math.max(12, Math.round(ratio * 100)) : 4;
                  const isSelected = index === selectedDayIdx;
                  return (
                    <button
                      key={day.dateKey}
                      type="button"
                      className={
                        isSelected
                          ? "ws-bar-col selected"
                          : "ws-bar-col"
                      }
                      onClick={() => setSelectedDayIdx(index)}
                      aria-pressed={isSelected}
                      title={`${day.dateKey} · ${day.count} · ${formatBytes(day.bytes)}`}
                    >
                      <span className="ws-bar-count">
                        {day.count > 0 ? day.count : ""}
                      </span>
                      <span className="ws-bar-track">
                        <span
                          className={
                            day.count > 0
                              ? "ws-bar-fill has-data"
                              : "ws-bar-fill"
                          }
                          style={{ height: `${heightPct}%` }}
                        />
                      </span>
                      <span className="ws-bar-label">{day.label}</span>
                    </button>
                  );
                })}
              </div>

              {selectedDay && (
                <div className="ws-day-detail">
                  <div className="ws-day-detail-summary">
                    {t("insights.dayDetailSummary", {
                      date: selectedDay.dateKey,
                      count: selectedDay.count,
                      size: formatBytes(selectedDay.bytes),
                    })}
                  </div>
                  {selectedDay.tasks.length === 0 ? (
                    <div className="ws-day-detail-empty">
                      {t("insights.dayDetailEmpty")}
                    </div>
                  ) : (
                    <div className="ws-day-task-list">
                      {selectedDay.tasks.slice(0, 4).map((task) => (
                        <button
                          key={task.id}
                          type="button"
                          className="ws-day-task-row"
                          onClick={() => {
                            onClose();
                            onFocusTask(task.id);
                          }}
                        >
                          <span className="ws-day-task-name">
                            {task.file_name}
                          </span>
                          <span className="ws-day-task-size">
                            {formatBytes(
                              Math.max(task.total_bytes, task.downloaded_bytes)
                            )}
                          </span>
                        </button>
                      ))}
                    </div>
                  )}
                </div>
              )}
            </section>

            <section className="ws-insights-section">
              <div className="ws-section-head">
                <h3>{t("insights.categoryTitle")}</h3>
              </div>
              {nonZeroCategories.length === 0 ? (
                <div className="ws-empty-note">{t("insights.categoryEmpty")}</div>
              ) : (
                <div className="ws-cat-list">
                  {nonZeroCategories.map((cat) => {
                    const pct = Math.max(2, Math.round(cat.share * 100));
                    return (
                      <div key={cat.key} className="ws-cat-row">
                        <div className="ws-cat-meta">
                          <span className={`ws-cat-dot cat-${cat.key}`} />
                          <span className="ws-cat-name">
                            {t(CATEGORY_LABEL_KEYS[cat.key])}
                          </span>
                          <span className="ws-cat-stats">
                            {t("insights.unitTasks", { count: cat.count })} ·{" "}
                            {formatBytes(cat.bytes)} ({Math.round(cat.share * 100)}%)
                          </span>
                        </div>
                        <div className="ws-cat-bar-track">
                          <div
                            className={`ws-cat-bar-fill cat-${cat.key}`}
                            style={{ width: `${pct}%` }}
                          />
                        </div>
                      </div>
                    );
                  })}
                </div>
              )}
            </section>
          </div>
        ) : (
          <section className="ws-insights-section">
            <div className="ws-section-head">
              <h3>{t("insights.scheduleTitle")}</h3>
            </div>
            {insights.scheduledTasks.length === 0 ? (
              <div className="ws-empty-note">{t("insights.scheduleEmpty")}</div>
            ) : (
              <div className="ws-schedule-list">
                {insights.scheduledTasks.map((item) => {
                  const isBusy = busyTaskId === item.task.id;
                  return (
                    <div key={item.task.id} className="ws-schedule-row">
                      <button
                        type="button"
                        className="ws-schedule-main"
                        onClick={() => {
                          onClose();
                          onFocusTask(item.task.id);
                        }}
                      >
                        <strong className="ws-schedule-name">
                          {item.task.file_name || item.task.url}
                        </strong>
                        <span className="ws-schedule-meta">
                          {item.scheduledAt
                            ? t("insights.scheduleAt", {
                                time: formatScheduleTime(String(item.scheduledAt)),
                              })
                            : t("status.scheduled")}
                        </span>
                      </button>
                      <span className="ws-countdown-badge">
                        {item.countdownText}
                      </span>
                      <div className="ws-schedule-actions">
                        <button
                          type="button"
                          className="ws-schedule-btn primary"
                          disabled={isBusy}
                          onClick={() =>
                            void runScheduledAction(item.task.id, "resume")
                          }
                        >
                          <Play size={11} />
                          <span>{t("insights.scheduleStartNow")}</span>
                        </button>
                        <button
                          type="button"
                          className="ws-schedule-btn"
                          disabled={isBusy}
                          onClick={() =>
                            void runScheduledAction(item.task.id, "pause")
                          }
                        >
                          <Pause size={11} />
                          <span>{t("insights.schedulePause")}</span>
                        </button>
                      </div>
                    </div>
                  );
                })}
              </div>
            )}
          </section>
        )}

        <div className="dialog-actions">
          <button type="button" onClick={onClose}>
            {t("common.close")}
          </button>
        </div>
      </div>
    </Modal>
  );
}
