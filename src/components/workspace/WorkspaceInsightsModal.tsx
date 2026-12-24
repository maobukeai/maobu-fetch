import { useEffect, useMemo, useState } from "react";
import {
  BarChart3,
  CalendarClock,
  CheckCircle2,
  ChevronRight,
  Clock,
  HardDrive,
  PieChart,
  Play,
  TrendingUp,
  XCircle,
} from "lucide-react";
import { api } from "../../api";
import { getLocale, t, useLocale } from "../../i18n";
import type { DownloadTask } from "../../types";
import { formatBytes, formatScheduleTime } from "../../formatters";
import { inferCategory } from "../common/EmptyState";
import {
  buildWorkspaceInsights,
  type CategoryStorageBreakdown,
  type DailyCompletionBucket,
  type InsightCategoryKey,
  type ScheduledTaskInsight,
  type WorkspaceInsights,
} from "./workspace-hub-model";
import "../../styles/workspace-insights.css";

const CATEGORY_LABEL_KEYS: Record<InsightCategoryKey, string> = {
  video: "insights.catVideo",
  images: "insights.catImages",
  audio: "insights.catAudio",
  archives: "insights.catArchives",
  bt: "insights.catBt",
  other: "insights.catOther",
};

export interface WorkspaceInsightsViewProps {
  tasks: DownloadTask[];
  onClose?: () => void;
  onFocusTask: (taskId: string) => void;
  notify: (text: string, kind?: "ok" | "error") => void;
}

function InsightsKpiStrip({ insights }: { insights: WorkspaceInsights }) {
  return (
    <div className="wsi-kpi-grid">
      <div className="wsi-kpi-card">
        <span className="wsi-kpi-label">
          <CheckCircle2 size={13} />
          {t("insights.kpiTotalCompleted")}
        </span>
        <strong className="wsi-kpi-main">
          {t("insights.unitTasks", { count: insights.totalCompletedCount })}
        </strong>
        <span className="wsi-kpi-sub">{t("insights.kpiCompletedHint")}</span>
      </div>

      <div className="wsi-kpi-card">
        <span className="wsi-kpi-label">
          <HardDrive size={13} />
          {t("insights.kpiTotalVolume")}
        </span>
        <strong className="wsi-kpi-main">
          {formatBytes(insights.totalCompletedBytes)}
        </strong>
        <span className="wsi-kpi-sub">{t("insights.kpiVolumeHint")}</span>
      </div>

      <div className="wsi-kpi-card">
        <span className="wsi-kpi-label">
          <TrendingUp size={13} />
          {t("insights.kpiLast7Days")}
        </span>
        <strong className="wsi-kpi-main">
          {t("insights.unitTasks", { count: insights.last7DaysCompletedCount })}
        </strong>
        <span className="wsi-kpi-sub">
          {formatBytes(insights.last7DaysCompletedBytes)}
        </span>
      </div>

      <div className="wsi-kpi-card">
        <span className="wsi-kpi-label">
          <CalendarClock size={13} />
          {t("insights.kpiScheduled")}
        </span>
        <strong className="wsi-kpi-main">
          {t("insights.unitTasks", { count: insights.scheduledTasks.length })}
        </strong>
        <span className="wsi-kpi-sub">{t("insights.kpiScheduledHint")}</span>
      </div>
    </div>
  );
}

function InsightsTrendCard({
  days,
  selectedDayIdx,
  onSelectDay,
  onFocusTask,
}: {
  days: DailyCompletionBucket[];
  selectedDayIdx: number;
  onSelectDay: (idx: number) => void;
  onFocusTask: (taskId: string) => void;
}) {
  const maxDayBytes = useMemo(
    () => Math.max(...days.map((d) => d.bytes), 0),
    [days]
  );
  const maxDayCount = useMemo(
    () => Math.max(...days.map((d) => d.count), 0),
    [days]
  );
  const selectedDay = days[selectedDayIdx] ?? days[days.length - 1];

  return (
    <section className="wsi-card wsi-trend-card">
      <div className="wsi-card-head">
        <h3 className="wsi-card-title">{t("insights.chart7dTitle")}</h3>
        <span className="wsi-card-hint">{t("insights.chart7dHint")}</span>
      </div>

      <div className="wsi-chart" role="list">
        {days.map((day, index) => {
          const ratio =
            maxDayBytes > 0
              ? day.bytes / maxDayBytes
              : maxDayCount > 0
              ? day.count / maxDayCount
              : 0;
          const heightPct =
            day.count > 0 ? Math.max(12, Math.round(ratio * 100)) : 4;
          const isSelected = index === selectedDayIdx;
          return (
            <button
              key={day.dateKey}
              type="button"
              className={isSelected ? "wsi-bar-col selected" : "wsi-bar-col"}
              onClick={() => onSelectDay(index)}
              aria-pressed={isSelected}
              title={`${day.dateKey} · ${day.count} · ${formatBytes(day.bytes)}`}
            >
              <span className="wsi-bar-count">
                {day.count > 0 ? day.count : ""}
              </span>
              <span className="wsi-bar-track">
                <span
                  className={
                    day.count > 0 ? "wsi-bar-fill has-data" : "wsi-bar-fill"
                  }
                  style={{ height: `${heightPct}%` }}
                />
              </span>
              <span className="wsi-bar-label">{day.label}</span>
            </button>
          );
        })}
      </div>

      {selectedDay && (
        <div className="wsi-day-panel">
          <div className="wsi-day-summary">
            <span>
              {t("insights.dayDetailSummary", {
                date: selectedDay.dateKey,
                count: selectedDay.count,
                size: formatBytes(selectedDay.bytes),
              })}
            </span>
          </div>
          {selectedDay.tasks.length === 0 ? (
            <div className="wsi-day-empty">{t("insights.dayDetailEmpty")}</div>
          ) : (
            <div className="wsi-day-list">
              {selectedDay.tasks.slice(0, 8).map((task) => (
                <button
                  key={task.id}
                  type="button"
                  className="wsi-day-row"
                  onClick={() => onFocusTask(task.id)}
                >
                  <span className="wsi-day-row-name" title={task.file_name}>
                    {task.file_name}
                  </span>
                  <span className="wsi-day-row-right">
                    <span>
                      {formatBytes(
                        Math.max(task.total_bytes, task.downloaded_bytes)
                      )}
                    </span>
                    <ChevronRight size={13} className="wsi-day-row-chevron" />
                  </span>
                </button>
              ))}
            </div>
          )}
        </div>
      )}
    </section>
  );
}

function InsightsCategoryCard({
  categories,
  totalBytes,
}: {
  categories: CategoryStorageBreakdown[];
  totalBytes: number;
}) {
  const nonZeroCategories = categories.filter((c) => c.count > 0);

  return (
    <section className="wsi-card wsi-category-card">
      <div className="wsi-card-head">
        <h3 className="wsi-card-title">{t("insights.categoryTitle")}</h3>
        {nonZeroCategories.length > 0 && (
          <span className="wsi-card-hint">{formatBytes(totalBytes)}</span>
        )}
      </div>

      {nonZeroCategories.length === 0 ? (
        <div className="wsi-empty-state">
          <div className="wsi-empty-icon" aria-hidden="true">
            <PieChart size={20} strokeWidth={1.7} />
          </div>
          <p className="wsi-empty-title">{t("insights.categoryEmpty")}</p>
        </div>
      ) : (
        <div className="wsi-cat-list">
          {nonZeroCategories.map((cat) => {
            const pct = Math.max(2, Math.round(cat.share * 100));
            return (
              <div key={cat.key} className="wsi-cat-row">
                <div className="wsi-cat-meta">
                  <span className={`wsi-cat-dot wsi-cat-${cat.key}`} />
                  <span className="wsi-cat-name">
                    {t(CATEGORY_LABEL_KEYS[cat.key])}
                  </span>
                  <span className="wsi-cat-stats">
                    {t("insights.unitTasks", { count: cat.count })} ·{" "}
                    {formatBytes(cat.bytes)} ({Math.round(cat.share * 100)}%)
                  </span>
                </div>
                <div className="wsi-cat-track">
                  <div
                    className={`wsi-cat-fill wsi-cat-${cat.key}`}
                    style={{ width: `${pct}%` }}
                  />
                </div>
              </div>
            );
          })}
        </div>
      )}
    </section>
  );
}

function InsightsScheduleCard({
  scheduledTasks,
  busyTaskId,
  onFocusTask,
  onRunAction,
}: {
  scheduledTasks: ScheduledTaskInsight[];
  busyTaskId: string | null;
  onFocusTask: (taskId: string) => void;
  onRunAction: (taskId: string, action: "resume" | "pause") => void;
}) {
  return (
    <section className="wsi-card wsi-schedule-card">
      <div className="wsi-card-head">
        <h3 className="wsi-card-title">{t("insights.scheduleTitle")}</h3>
        <span className="wsi-card-hint">
          {t("insights.unitTasks", { count: scheduledTasks.length })}
        </span>
      </div>

      {scheduledTasks.length === 0 ? (
        <div className="wsi-empty-state">
          <div className="wsi-empty-icon" aria-hidden="true">
            <CalendarClock size={22} strokeWidth={1.65} />
          </div>
          <h4 className="wsi-empty-title">{t("insights.scheduleEmpty")}</h4>
          <p className="wsi-empty-desc">{t("insights.scheduleEmptyHint")}</p>
        </div>
      ) : (
        <div className="wsi-schedule-list">
          {scheduledTasks.map((item) => {
            const isBusy = busyTaskId === item.task.id;
            return (
              <div key={item.task.id} className="wsi-schedule-row">
                <button
                  type="button"
                  className="wsi-schedule-main"
                  onClick={() => onFocusTask(item.task.id)}
                >
                  <strong
                    className="wsi-schedule-name"
                    title={item.task.file_name || item.task.url}
                  >
                    {item.task.file_name || item.task.url}
                  </strong>
                  <span className="wsi-schedule-meta">
                    {item.scheduledAt
                      ? t("insights.scheduleAt", {
                          time: formatScheduleTime(String(item.scheduledAt)),
                        })
                      : t("status.scheduled")}
                  </span>
                </button>
                <span className="wsi-countdown-badge">
                  <Clock size={11} />
                  <span>{item.countdownText}</span>
                </span>
                <div className="wsi-schedule-actions">
                  <button
                    type="button"
                    className="wsi-schedule-btn primary"
                    disabled={isBusy}
                    onClick={() => onRunAction(item.task.id, "resume")}
                  >
                    <Play size={11} />
                    <span>{t("insights.scheduleStartNow")}</span>
                  </button>
                  <button
                    type="button"
                    className="wsi-schedule-btn"
                    disabled={isBusy}
                    onClick={() => onRunAction(item.task.id, "pause")}
                  >
                    <XCircle size={12} />
                    <span>{t("insights.scheduleCancel")}</span>
                  </button>
                </div>
              </div>
            );
          })}
        </div>
      )}
    </section>
  );
}

export function WorkspaceInsightsView({
  tasks,
  onClose,
  onFocusTask,
  notify,
}: WorkspaceInsightsViewProps) {
  useLocale();
  const locale = getLocale();
  const [activeTab, setActiveTab] = useState<"overview" | "schedule">(
    "overview"
  );
  const [selectedDayIdx, setSelectedDayIdx] = useState<number>(6);
  const [busyTaskId, setBusyTaskId] = useState<string | null>(null);
  const [nowMs, setNowMs] = useState<number>(() => Date.now());

  useEffect(() => {
    let timer: number | undefined;
    const start = () => {
      if (timer !== undefined || document.hidden) return;
      timer = window.setInterval(() => {
        if (!document.hidden) setNowMs(Date.now());
      }, 15_000);
    };
    const stop = () => {
      if (timer !== undefined) {
        window.clearInterval(timer);
        timer = undefined;
      }
    };
    const onVisibility = () => {
      if (document.hidden) stop();
      else {
        setNowMs(Date.now());
        start();
      }
    };
    start();
    document.addEventListener("visibilitychange", onVisibility);
    return () => {
      stop();
      document.removeEventListener("visibilitychange", onVisibility);
    };
  }, []);

  const insights = useMemo(
    () => buildWorkspaceInsights(tasks, nowMs, locale, inferCategory),
    [tasks, nowMs, locale]
  );

  const handleFocusTask = (taskId: string) => {
    onClose?.();
    onFocusTask(taskId);
  };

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
    <div className="ws-insights-pane" data-view="insights">
      <div className="wsi-header">
        <div className="wsi-header-title-group">
          <h2 className="wsi-title">{t("insights.title")}</h2>
          <p className="wsi-subtitle">{t("insights.subtitle")}</p>
        </div>

        <div
          className="wsi-tabs"
          role="tablist"
          data-magnetic-group="pill"
          aria-label={t("insights.title")}
        >
          <button
            type="button"
            role="tab"
            aria-selected={activeTab === "overview"}
            className={activeTab === "overview" ? "wsi-tab active" : "wsi-tab"}
            onClick={() => setActiveTab("overview")}
          >
            <BarChart3 size={13} />
            <span>{t("insights.tabOverview")}</span>
          </button>
          <button
            type="button"
            role="tab"
            aria-selected={activeTab === "schedule"}
            className={activeTab === "schedule" ? "wsi-tab active" : "wsi-tab"}
            onClick={() => setActiveTab("schedule")}
          >
            <CalendarClock size={13} />
            <span>{t("insights.tabSchedule")}</span>
            {insights.scheduledTasks.length > 0 && (
              <span className="wsi-tab-badge">
                {insights.scheduledTasks.length}
              </span>
            )}
          </button>
        </div>
      </div>

      <div className="wsi-scroll">
        <div className="wsi-canvas">
          <InsightsKpiStrip insights={insights} />

          {activeTab === "overview" ? (
            <div className="wsi-dashboard-grid">
              <InsightsTrendCard
                days={insights.days}
                selectedDayIdx={selectedDayIdx}
                onSelectDay={setSelectedDayIdx}
                onFocusTask={handleFocusTask}
              />
              <InsightsCategoryCard
                categories={insights.categoryBreakdown}
                totalBytes={insights.totalCompletedBytes}
              />
            </div>
          ) : (
            <InsightsScheduleCard
              scheduledTasks={insights.scheduledTasks}
              busyTaskId={busyTaskId}
              onFocusTask={handleFocusTask}
              onRunAction={(id, action) => void runScheduledAction(id, action)}
            />
          )}
        </div>
      </div>
    </div>
  );
}

export const WorkspaceInsightsModal = WorkspaceInsightsView;
