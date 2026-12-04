import { useSettingsPageText } from "./settings-sub-text";
import { useMemo, useState } from "react";
import { ArrowLeft, BarChart3, CalendarClock, Copy, Pause, Play } from "lucide-react";
import { call, copyToClipboard, message, type DownloadTask } from "../bridge";
import { bytes, matchesFileType, taskName, type FileTypeTab } from "../model";
import { SegmentedSlider } from "../components/SegmentedSlider";
import { useMobileLocale } from "../locale";
import type { SettingsPageText } from "./settings-sub-text";
import "../about/about.css";
import "./settings-sub.css";

type TabKey = "schedule" | "stats";
type PlanAction = "start" | "resume" | "pause";

const TABS = [
  { value: "schedule", label: "scheduleTab" },
  { value: "stats", label: "scheduleTrend" },
] as const;

type TypeBucketKey = Exclude<FileTypeTab, "全部"> | "其他";
const TYPE_ORDER: TypeBucketKey[] = ["视频", "图片", "音频", "压缩包", "BT", "其他"];
const TYPE_LABELS = { "视频": "typeVideo", "图片": "typeImage", "音频": "typeAudio", "压缩包": "typeArchive",
  "BT": "typeBt", "其他": "typeOther" } as const satisfies Record<TypeBucketKey, string>;
const TYPE_COLORS: Record<TypeBucketKey, string> = {
  "视频": "var(--blue)",
  "图片": "var(--ok)",
  "音频": "var(--sched-audio)",
  "压缩包": "var(--amber)",
  "BT": "var(--indigo)",
  "其他": "var(--muted)",
};

function formatClockParts(ts: number): { hm: string; day: string } {
  if (ts <= 0) return { hm: "--:--", day: "" };
  const d = new Date(ts);
  const hh = String(d.getHours()).padStart(2, "0");
  const mm = String(d.getMinutes()).padStart(2, "0");
  return { hm: `${hh}:${mm}`, day: `${d.getMonth() + 1}/${d.getDate()}` };
}

function classifyTaskType(t: DownloadTask): TypeBucketKey {
  if (t.task_kind === "bt") return "BT";
  if (matchesFileType(t, "视频")) return "视频";
  if (matchesFileType(t, "图片")) return "图片";
  if (matchesFileType(t, "音频")) return "音频";
  if (matchesFileType(t, "压缩包")) return "压缩包";
  return "其他";
}

function formatCountdown(targetMs: number, nowMs: number, text: SettingsPageText): string {
  const diff = targetMs - nowMs;
  if (diff <= 0) return text("scheduledSoon");
  const mins = Math.ceil(diff / 60_000);
  if (mins < 60) return text("soonMinutes", { minutes: mins });
  const hours = Math.floor(mins / 60);
  const remMins = mins % 60;
  if (hours < 24) return remMins > 0 ? text("soonHourMinutes", { hours, minutes: remMins }) : text("soonHours", { hours });
  const days = Math.floor(hours / 24);
  const remHours = hours % 24;
  return remHours > 0 ? text("soonDayHours", { days, hours: remHours }) : text("soonDays", { days });
}

function dayStartMs(ts: number): number {
  const d = new Date(ts);
  return new Date(d.getFullYear(), d.getMonth(), d.getDate()).getTime();
}

function formatShortDay(ts: number): string {
  const d = new Date(ts);
  return `${d.getMonth() + 1}/${d.getDate()}`;
}

export function ScheduleAndStatsPage({
  tasks,
  onBack,
  onNotify,
}: {
  tasks: DownloadTask[];
  onBack: () => void;
  onNotify: (msg: string) => void;
}) {
  const text = useSettingsPageText();
  const [tab, setTab] = useState<TabKey>("schedule");
  const [selectedDay, setSelectedDay] = useState<number | null>(null);
  const [busyId, setBusyId] = useState("");
  const [copying, setCopying] = useState(false);
  const [error, setError] = useState("");
  const locale = useMobileLocale();
  const now = Date.now();

  const scheduledTasks = useMemo(() => (
    tasks
      .filter(t => typeof t.scheduled_at === "number"
        && (t.status === "scheduled" || (t.status === "paused" && t.scheduled_at > now)))
      .sort((a, b) => (a.scheduled_at || 0) - (b.scheduled_at || 0))
  ), [tasks, now]);

  const stats = useMemo(() => {
    const completed = tasks.filter(t => t.status === "completed");
    const todayStart = dayStartMs(now);
    const days = Array.from({ length: 7 }, (_, i) => {
      const start = todayStart - (6 - i) * 86_400_000;
      return { start, label: formatShortDay(start), count: 0, bytes: 0 };
    });
    const earliest = days[0].start;
    let weekCount = 0;
    let weekBytes = 0;
    let totalBytes = 0;
    const buckets: Record<TypeBucketKey, { count: number; bytes: number }> = {
      "视频": { count: 0, bytes: 0 }, "图片": { count: 0, bytes: 0 },
      "音频": { count: 0, bytes: 0 }, "压缩包": { count: 0, bytes: 0 },
      "BT": { count: 0, bytes: 0 }, "其他": { count: 0, bytes: 0 },
    };

    for (const t of completed) {
      const sz = Math.max(0, t.total_bytes || t.downloaded_bytes || 0);
      totalBytes += sz;
      const kind = classifyTaskType(t);
      buckets[kind].count += 1;
      buckets[kind].bytes += sz;
      const ts = t.completed_at || t.created_at || 0;
      if (ts >= earliest) {
        const idx = Math.floor((dayStartMs(ts) - earliest) / 86_400_000);
        if (idx >= 0 && idx < 7) {
          days[idx].count += 1;
          days[idx].bytes += sz;
          weekCount += 1;
          weekBytes += sz;
        }
      }
    }

    const maxDayBytes = Math.max(1, ...days.map(d => d.bytes));
    const maxDayCount = Math.max(1, ...days.map(d => d.count));
    const useCountScale = weekBytes === 0;
    const typeRows = TYPE_ORDER
      .map(key => ({ key, ...buckets[key] }))
      .filter(row => row.count > 0);
    const totalCount = completed.length;
    const avgBytes = totalCount > 0 ? Math.round(totalBytes / totalCount) : 0;
    const topTypes = [...typeRows]
      .sort((a, b) => b.bytes - a.bytes || b.count - a.count)
      .slice(0, 3);

    return { days, weekCount, weekBytes, totalCount, totalBytes, avgBytes, maxDayBytes, maxDayCount, useCountScale, typeRows, topTypes };
  }, [tasks, now]);

  async function runAction(id: string, action: PlanAction) {
    if (busyId) return;
    setBusyId(id);
    setError("");
    try {
      if (action === "start") {
        await call("task_start_scheduled_now", { id });
        onNotify(text("addedToQueue"));
      } else {
        await call("task_action", { id, action });
        onNotify(action === "pause" ? text("schedulePauseNotice") : text("taskResumed"));
      }
    } catch (e) {
      setError(message(e));
    } finally {
      setBusyId("");
    }
  }

  async function runStartAll() {
    if (busyId || scheduledTasks.length < 2) return;
    const targetIds = scheduledTasks.map(item => item.id);
    setBusyId("__all__");
    setError("");
    let started = 0;
    let failed = 0;
    let lastErr = "";
    try {
      for (const id of targetIds) {
        try {
          await call("task_start_scheduled_now", { id });
          started += 1;
        } catch (e) {
          failed += 1;
          lastErr = message(e);
        }
      }
      if (started > 0 && failed === 0) {
        onNotify(text("startedAllScheduled", { count: started }));
      } else if (started > 0 && failed > 0) {
        onNotify(text("startedScheduledPartial", { started, failed }));
        if (lastErr) setError(lastErr);
      } else if (lastErr) {
        setError(lastErr);
      }
    } finally {
      setBusyId("");
    }
  }

  async function copyStatsSummary() {
    if (copying) return;
    setCopying(true);
    setError("");
    try {
      const lines = [
        text("statsSummaryTitle"),
        text("statsSummaryCompleted", { count: stats.totalCount }),
        text("statsSummaryTotalVolume", { size: bytes(stats.totalBytes) }),
        text("statsSummaryAvgSize", { size: bytes(stats.avgBytes) }),
        text("statsSummaryWeek", { count: stats.weekCount, size: bytes(stats.weekBytes) }),
      ];
      if (stats.topTypes.length > 0) {
        const types = stats.topTypes
          .map(row => text("statsSummaryTypeItem", {
            label: text(TYPE_LABELS[row.key]),
            count: row.count,
            size: bytes(row.bytes),
          }))
          .join(text("statsListSep"));
        lines.push(text("statsSummaryTopTypes", { types }));
      }
      await copyToClipboard(text("statsSummaryTitle"), lines.join("\n"));
      onNotify(text("statsSummaryCopied"));
    } catch (e) {
      setError(message(e));
    } finally {
      setCopying(false);
    }
  }

  const activeDayIdx = useMemo(() => {
    if (selectedDay !== null && selectedDay >= 0 && selectedDay < stats.days.length) return selectedDay;
    let bestIdx = 6;
    let bestVal = -1;
    stats.days.forEach((d, idx) => {
      const val = stats.useCountScale ? d.count : d.bytes;
      if (val > bestVal) { bestVal = val; bestIdx = idx; }
    });
    return bestVal > 0 ? bestIdx : 6;
  }, [selectedDay, stats]);
  const activeDay = stats.days[activeDayIdx] ?? stats.days[6];

  return (
    <section className="subPage schedPage" aria-label={text("scheduleTitle")}>
      <header className="subBar">
        <button type="button" className="icon" aria-label={text("back")} onClick={onBack}><ArrowLeft /></button>
        <h2>{text("scheduleTitle")}</h2>
      </header>
      <div className="schedSegBar">
        <SegmentedSlider
          options={TABS.map(item => ({
            ...item,
            label: text(item.label),
            badge: item.value === "schedule" ? scheduledTasks.length : undefined,
          }))}
          value={tab}
          onChange={setTab}
          variant="pill"
          size="sm"
          role="tablist"
          ariaLabel={text("scheduleViews")}
        />
      </div>

      <div className="subScroll">
        {error && <p className="error" role="alert">{error}</p>}

        {tab === "schedule" && (
          <div className="subSectionCard schedSection" aria-label={text("scheduleQueue")}>
            <div className="schedSecHead">
              <div className="schedSecTitle">
                <h3>{text("scheduleTasks")}</h3>
                <small className="subHint num">{text("scheduleCount", { count: scheduledTasks.length })}</small>
              </div>
              {scheduledTasks.length >= 2 && (
                <button
                  type="button"
                  className="primary schedStartAllBtn"
                  disabled={!!busyId}
                  onClick={() => void runStartAll()}
                >
                  <Play size={12} aria-hidden="true" />
                  {busyId === "__all__" ? text("scheduleBusy") : text("startAllScheduled")}
                </button>
              )}
            </div>
            {scheduledTasks.length > 0 ? (
              <div className="ruleList schedTimeline">
                {scheduledTasks.map(t => {
                  const target = t.scheduled_at || 0;
                  const busy = busyId === t.id;
                  const paused = t.status === "paused";
                  const clock = formatClockParts(target);
                  return (
                    <div key={t.id} className="schedTimelineItem">
                      <span className={"schedTimelineDot" + (paused ? " isPaused" : "")} aria-hidden="true" />
                      <div className="ruleRow scheduledTaskRow schedTimelineCard">
                        <div className="schedCardTop">
                          <div className={"schedClockTile" + (paused ? " isPaused" : "")}>
                            <span className="schedClockHm num">{clock.hm}</span>
                            {clock.day && <span className="schedClockDay num">{clock.day}</span>}
                          </div>
                          <div className="ruleMeta">
                            <div className="ruleTitle">
                              <strong>{taskName(t)}</strong>
                              {target > 0 && <span className={"ruleBuiltin num schedStatusPill" + (paused ? " isPaused" : "")}>
                                {paused ? text("schedulePaused") : formatCountdown(target, now, text)}
                              </span>}
                            </div>
                            <small className="subHint num">
                              {target > 0 ? text("scheduledAt", { time: new Date(target).toLocaleString(locale) }) : text("scheduleWaiting")}
                            </small>
                          </div>
                        </div>
                        <div className="sessionActions schedCardActions">
                          <button type="button" className="primary schedActBtn" disabled={!!busyId} onClick={() => void runAction(t.id, "start")}>
                            <Play size={13} />{busy ? text("scheduleBusy") : text("startNow")}
                          </button>
                          <button type="button" className="schedActBtn" disabled={!!busyId} onClick={() => void runAction(t.id, paused ? "resume" : "pause")}>
                            {paused ? <Play size={13} /> : <Pause size={13} />}{paused ? text("resumeSchedule") : text("pauseSchedule")}
                          </button>
                        </div>
                      </div>
                    </div>
                  );
                })}
              </div>
            ) : (
              <div className="empty schedEmptyCard">
                <span className="emptyIcon"><CalendarClock strokeWidth={1.4} /></span>
                <h2>{text("noScheduled")}</h2>
                <p>{text("scheduleHint")}</p>
              </div>
            )}
          </div>
        )}

        {tab === "stats" && (
          <>
            <div className="schedStatsHead">
              <div className="schedSecTitle">
                <h3>{text("statsOverview")}</h3>
                <small className="subHint num">{text("completedWeek")} · {text("statCount", { count: stats.weekCount })}</small>
              </div>
              <button
                type="button"
                className="schedCopyBtn"
                disabled={copying}
                onClick={() => void copyStatsSummary()}
              >
                <Copy size={12} aria-hidden="true" />
                {text("copyStatsSummary")}
              </button>
            </div>

            <div className="statsSummary schedKpiStrip" aria-label={text("weeklySummary")}>
              <div className="statCard"><small>{text("completedTotal")}</small><strong className="num">{text("statCount", { count: stats.totalCount })}</strong></div>
              <div className="statCard"><small>{text("trafficTotal")}</small><strong className="num">{bytes(stats.totalBytes)}</strong></div>
              <div className="statCard"><small>{text("trafficWeek")}</small><strong className="num">{bytes(stats.weekBytes)}</strong></div>
              <div className="statCard"><small>{text("avgFileSize")}</small><strong className="num">{bytes(stats.avgBytes)}</strong></div>
            </div>

            <div className="subSectionCard schedCard" aria-label={text("weeklyTrend")}>
              <div className="between">
                <h3>{text("weeklyTrend")}</h3>
                {stats.weekCount > 0 ? (
                  <span className="schedDayTip num">
                    {activeDay.label} · {text("statCount", { count: activeDay.count })} · {bytes(activeDay.bytes)}
                  </span>
                ) : (
                  <small className="subHint">{text("localCompletionRecords")}</small>
                )}
              </div>
              <svg className="schedChartSvg" viewBox="0 0 280 110" role="img" aria-label={text("downloadChart")}>
                <defs>
                  <linearGradient id="schedBarActiveGrad" x1="0" y1="0" x2="0" y2="1">
                    <stop offset="0%" stopColor="var(--blue)" stopOpacity="1" />
                    <stop offset="100%" stopColor="var(--blue)" stopOpacity="0.72" />
                  </linearGradient>
                </defs>
                <line x1="8" y1="22" x2="272" y2="22" stroke="var(--line)" strokeWidth="0.75" strokeDasharray="3 3" />
                <line x1="8" y1="51" x2="272" y2="51" stroke="var(--line)" strokeWidth="0.75" strokeDasharray="3 3" />
                <line x1="8" y1="80" x2="272" y2="80" stroke="var(--line)" strokeWidth="1" />
                {stats.days.map((d, i) => {
                  const x = 14 + i * 38;
                  const ratio = stats.useCountScale ? d.count / stats.maxDayCount : d.bytes / stats.maxDayBytes;
                  const h = d.count > 0 ? Math.max(8, Math.round(ratio * 56)) : 3;
                  const y = 80 - h;
                  const isSel = i === activeDayIdx && stats.weekCount > 0;
                  return (
                    <g
                      key={d.start}
                      className={`schedBarHit${isSel ? " isSelected" : ""}`}
                      role="button"
                      tabIndex={0}
                      aria-pressed={isSel}
                      aria-label={text("statsChartDayAria", { day: d.label, count: d.count, size: bytes(d.bytes) })}
                      onClick={() => setSelectedDay(i)}
                      onKeyDown={e => {
                        if (e.key === "Enter" || e.key === " ") {
                          e.preventDefault();
                          setSelectedDay(i);
                        }
                      }}
                    >
                      <rect
                        className="schedBarBackdrop"
                        x={x - 5}
                        y="6"
                        width="34"
                        height="100"
                        rx="8"
                        opacity={isSel ? 1 : 0}
                      />
                      <rect
                        className="schedBarRect"
                        x={x}
                        y={y}
                        width="24"
                        height={h}
                        rx="5"
                        fill={d.count > 0 ? (isSel ? "url(#schedBarActiveGrad)" : "var(--blue)") : "var(--soft)"}
                        stroke={isSel && d.count > 0 ? "var(--blue)" : "none"}
                        strokeWidth={isSel && d.count > 0 ? "1.25" : "0"}
                        opacity={stats.weekCount > 0 && d.count > 0 && !isSel ? 0.34 : 1}
                      />
                      {d.count > 0 && (
                        <text x={x + 12} y={Math.max(15, y - 5)} textAnchor="middle"
                          fontSize="9.5" fontWeight={isSel ? "750" : "500"}
                          fill={isSel ? "var(--blue)" : "var(--muted)"}>{d.count}</text>
                      )}
                      <text x={x + 12} y="96" textAnchor="middle" fontSize="9.5"
                        fontWeight={isSel ? "750" : "500"}
                        fill={isSel ? "var(--ink)" : "var(--muted)"}>{d.label}</text>
                      {isSel && <circle cx={x + 12} cy="102.5" r="2.2" fill="var(--blue)" />}
                    </g>
                  );
                })}
              </svg>
            </div>

            <div className="subSectionCard schedCard" aria-label={text("fileShare")}>
              <div className="between">
                <h3>{text("fileTypeDistribution")}</h3>
                <small className="subHint num">{stats.totalBytes > 0 ? bytes(stats.totalBytes) : "0 B"}</small>
              </div>
              {stats.typeRows.length > 0 ? (
                <>
                  <div className="schedStackBar" aria-hidden="true">
                    {stats.typeRows.map(row => {
                      const pct = stats.totalBytes > 0
                        ? (row.bytes * 100) / stats.totalBytes
                        : (row.count * 100) / Math.max(1, stats.totalCount);
                      return <span key={row.key} style={{ width: `${Math.max(2, pct)}%`, background: TYPE_COLORS[row.key] }} />;
                    })}
                  </div>
                  <div className="schedTypeGrid">
                    {stats.typeRows.map(row => {
                      const exactPct = stats.totalBytes > 0
                        ? (row.bytes * 100) / stats.totalBytes
                        : (row.count * 100) / Math.max(1, stats.totalCount);
                      const pctLabel = exactPct > 0 && exactPct < 1 ? "<1%" : `${Math.round(exactPct)}%`;
                      const barWidth = Math.min(100, Math.max(2, Math.round(exactPct)));
                      const color = TYPE_COLORS[row.key];
                      return (
                        <div key={row.key} className="schedTypeCell">
                          <div className="between">
                            <strong className="schedTypeName">
                              <i className="schedTypeDot" style={{ background: color }} aria-hidden="true" />
                              {text(TYPE_LABELS[row.key])}
                            </strong>
                            <span className="schedTypePct num">{pctLabel}</span>
                          </div>
                          <small className="subHint num">{text("fileTypeRow", { count: row.count, size: bytes(row.bytes), percent: pctLabel })}</small>
                          <span className="schedBarTrack"><i className="schedBarFill" style={{ width: `${barWidth}%`, background: color }} /></span>
                        </div>
                      );
                    })}
                  </div>
                </>
              ) : (
                <div className="subEmptyCard">
                  <span className="subEmptyIcon"><BarChart3 /></span>
                  <p className="mutedSmall">{text("noCompletedStats")}</p>
                </div>
              )}
            </div>
          </>
        )}
      </div>
    </section>
  );
}
