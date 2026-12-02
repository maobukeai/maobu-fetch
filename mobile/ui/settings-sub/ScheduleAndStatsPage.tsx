import { useSettingsPageText } from "./settings-sub-text";
import { useMemo, useState } from "react";
import { ArrowLeft, CalendarClock, Pause, Play } from "lucide-react";
import { call, message, type DownloadTask } from "../bridge";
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
  const [busyId, setBusyId] = useState("");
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

    return { days, weekCount, weekBytes, totalCount, totalBytes, maxDayBytes, maxDayCount, useCountScale, typeRows };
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

  return (
    <section className="subPage" aria-label={text("scheduleTitle")}>
      <header className="subBar">
        <button type="button" className="icon" aria-label={text("back")} onClick={onBack}><ArrowLeft /></button>
        <h2>{text("scheduleTitle")}</h2>
      </header>

      <div className="subScroll">
        <SegmentedSlider options={TABS.map(item => ({ ...item, label: text(item.label) }))} value={tab} onChange={setTab} variant="pill" role="tablist" ariaLabel={text("scheduleViews")} />
        {error && <p className="error" role="alert">{error}</p>}

        {tab === "schedule" && (
          <div className="subSectionCard" aria-label={text("scheduleQueue")}>
            <div className="between">
              <h3>{text("scheduleTasks")}</h3>
              <small className="subHint num">{text("scheduleCount", { count: scheduledTasks.length })}</small>
            </div>
            {scheduledTasks.length > 0 ? (
              <div className="ruleList">
                {scheduledTasks.map(t => {
                  const target = t.scheduled_at || 0;
                  const busy = busyId === t.id;
                  const paused = t.status === "paused";
                  return (
                    <div key={t.id} className="ruleRow scheduledTaskRow">
                      <div className="ruleMeta">
                        <div className="ruleTitle">
                          <strong>{taskName(t)}</strong>
                          {target > 0 && <span className="ruleBuiltin num">{paused ? text("schedulePaused") : formatCountdown(target, now, text)}</span>}
                        </div>
                        <small className="subHint num">
                          {target > 0 ? text("scheduledAt", { time: new Date(target).toLocaleString(locale) }) : text("scheduleWaiting")}
                        </small>
                      </div>
                      <div className="sessionActions">
                        <button type="button" disabled={!!busyId} onClick={() => void runAction(t.id, "start")}>
                          <Play size={13} />{busy ? text("scheduleBusy") : text("startNow")}
                        </button>
                        <button type="button" disabled={!!busyId} onClick={() => void runAction(t.id, paused ? "resume" : "pause")}>
                          {paused ? <Play size={13} /> : <Pause size={13} />}{paused ? text("resumeSchedule") : text("pauseSchedule")}
                        </button>
                      </div>
                    </div>
                  );
                })}
              </div>
            ) : (
              <div className="empty" style={{ paddingBlock: 18 }}>
                <span className="emptyIcon"><CalendarClock strokeWidth={1.4} /></span>
                <h2>{text("noScheduled")}</h2>
                <p>{text("scheduleHint")}</p>
              </div>
            )}
          </div>
        )}

        {tab === "stats" && (
          <>
            <div className="statsSummary" aria-label={text("weeklySummary")}>
              <div className="statCard"><small>{text("completedWeek")}</small><strong className="num">{text("statCount", { count: stats.weekCount })}</strong></div>
              <div className="statCard"><small>{text("trafficWeek")}</small><strong className="num">{bytes(stats.weekBytes)}</strong></div>
              <div className="statCard"><small>{text("completedTotal")}</small><strong className="num">{text("statCount", { count: stats.totalCount })}</strong></div>
            </div>

            <div className="subSectionCard" aria-label={text("weeklyTrend")}>
              <div className="between">
                <h3>{text("weeklyTrend")}</h3>
                <small className="subHint">{text("localCompletionRecords")}</small>
              </div>
              <svg className="schedChartSvg" viewBox="0 0 280 116" role="img" aria-label={text("downloadChart")}>
                <line x1="8" y1="88" x2="272" y2="88" stroke="var(--line)" strokeWidth="1" />
                {stats.days.map((d, i) => {
                  const x = 14 + i * 38;
                  const ratio = stats.useCountScale ? d.count / stats.maxDayCount : d.bytes / stats.maxDayBytes;
                  const h = d.count > 0 ? Math.max(6, Math.round(ratio * 58)) : 2;
                  const y = 88 - h;
                  return (
                    <g key={d.start}>
                      <rect x={x} y={y} width="24" height={h} rx="4"
                        fill={d.count > 0 ? "var(--blue)" : "var(--soft)"} />
                      {d.count > 0 && (
                        <text x={x + 12} y={Math.max(12, y - 4)} textAnchor="middle"
                          fontSize="9.5" fill="var(--muted)">{d.count}</text>
                      )}
                      <text x={x + 12} y="104" textAnchor="middle" fontSize="9.5" fill="var(--muted)">{d.label}</text>
                    </g>
                  );
                })}
              </svg>
            </div>

            <div className="subSectionCard" aria-label={text("fileShare")}>
              <div className="between">
                <h3>{text("fileTypeDistribution")}</h3>
                <small className="subHint num">{stats.totalBytes > 0 ? bytes(stats.totalBytes) : "0 B"}</small>
              </div>
              {stats.typeRows.length > 0 ? (
                <div className="schedBarList">
                  {stats.typeRows.map(row => {
                    const exactPct = stats.totalBytes > 0
                      ? (row.bytes * 100) / stats.totalBytes
                      : (row.count * 100) / Math.max(1, stats.totalCount);
                    const pctLabel = exactPct > 0 && exactPct < 1 ? "<1%" : `${Math.round(exactPct)}%`;
                    const barWidth = Math.min(100, Math.max(2, Math.round(exactPct)));
                    return (
                      <div key={row.key} className="schedBarRow">
                        <div className="between">
                          <strong>{text(TYPE_LABELS[row.key])}</strong>
                          <small className="subHint num">{text("fileTypeRow", { count: row.count, size: bytes(row.bytes), percent: pctLabel })}</small>
                        </div>
                        <span className="schedBarTrack"><i className="schedBarFill" style={{ width: `${barWidth}%` }} /></span>
                      </div>
                    );
                  })}
                </div>
              ) : (
                <p className="muted">{text("noCompletedStats")}</p>
              )}
            </div>
          </>
        )}
      </div>
    </section>
  );
}
