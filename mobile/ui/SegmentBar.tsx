import { useEffect, useState } from "react";
import type { ConnectionState, SegmentStatus, TaskConnectionsEvent } from "../../src/types";
import type { DownloadSegment, DownloadTask } from "./bridge";
import { bytes } from "./model";
import { useTaskDetailText } from "./task-detail-text";

type SegmentState = ConnectionState | "pending";
const SEGMENT_STATES = new Set<SegmentState>(["connecting", "downloading", "retrying", "completed", "failed", "paused", "pending"]);

type ConnectionReading = Pick<SegmentStatus, "start_offset" | "total_bytes" | "downloaded_bytes" | "state" | "speed" | "retry_count">;
interface ConnectionSample {
  taskId: string;
  timestamp: number;
  readings: Map<number, ConnectionReading>;
}

function useConnectionReadings(taskId: string, active: boolean) {
  const [sample, setSample] = useState<ConnectionSample>();

  useEffect(() => {
    setSample(undefined);
    if (!active) return;

    const receive = (event: Event) => {
      const payload = (event as CustomEvent<TaskConnectionsEvent>).detail;
      if (payload?.task_id !== taskId || !Number.isFinite(payload.timestamp) || !Array.isArray(payload.segments)) return;
      const readings = new Map<number, ConnectionReading>();
      for (const segment of payload.segments) {
        if (!segment || !SEGMENT_STATES.has(segment.state)) continue;
        const { segment_id, start_offset, total_bytes, downloaded_bytes, state, speed, retry_count } = segment;
        readings.set(Number(segment_id), { start_offset, total_bytes, downloaded_bytes, state, speed, retry_count });
      }
      setSample(previous => previous?.taskId === taskId && previous.timestamp > payload.timestamp
        ? previous : { taskId, timestamp: payload.timestamp, readings });
    };

    window.addEventListener("maobu-task-connections", receive);
    return () => window.removeEventListener("maobu-task-connections", receive);
  }, [taskId, active]);

  return active && sample?.taskId === taskId ? sample.readings : undefined;
}

function describeSegment(segment: DownloadSegment, active: boolean, reading?: ConnectionReading) {
  const total = Math.max(0, segment.end_byte - segment.start_byte + 1);
  const sample = reading?.start_offset === segment.start_byte && reading.total_bytes === total ? reading : undefined;
  const done = Math.min(total, Math.max(0, segment.downloaded_bytes, sample?.downloaded_bytes ?? 0));
  const widthPercent = total > 0 ? Math.min(100, Number(((done * 100) / total).toFixed(1))) : 0;
  const percent = total > 0 ? Math.round((done * 100) / total) : 0;
  const state: SegmentState = segment.status === "completed" || (total > 0 && done >= total) ? "completed"
    : segment.status === "failed" ? "failed"
    : sample?.state ?? (!active || segment.status === "paused" ? "paused"
      : segment.status === "downloading" ? "downloading" : "pending");
  return {
    index: segment.index, done, total, percent, widthPercent, state,
    speed: state === "downloading" ? sample?.speed : undefined,
    retries: sample?.retry_count ?? 0,
  };
}

export function SegmentBar({ task }: { task: DownloadTask }) {
  const detailText = useTaskDetailText();
  const active = task.status === "downloading";
  const readings = useConnectionReadings(task.id, active);
  const segments = task.segments || [];
  if (!segments.length) return null;
  const items = segments.map(segment => describeSegment(segment, active, readings?.get(segment.index)));
  const completedCount = items.filter(s => s.state === "completed").length;
  const activeCount = active ? task.active_connections : 0;
  const failedCount = items.filter(s => s.state === "failed").length;

  const summary = [detailText("segment.completeCount", { completed: completedCount, total: items.length })];
  if (activeCount > 0) summary.push(detailText("segment.activeCount", { count: activeCount }));
  if (failedCount > 0) summary.push(detailText("segment.failCount", { count: failedCount }));

  return <section className="segBox" aria-label={detailText("segment.aria")}>
    <details className="segDetails">
      <summary className="segCompactSummary">
        <span className="segSummaryTitle">
          {detailText("segment.title")}（{summary.join(" · ")}）
        </span>
        <span className="segSummaryMore">{detailText("segment.detailsShort")}</span>
      </summary>
      <ul className="segList" role="list" aria-label={detailText("segment.list")}>{items.map(seg => <li className="segItem" key={seg.index}>
        <div className="segItemHead">
          <span className="segIdx">#{seg.index + 1}</span>
          <span>{detailText(`segment.${seg.state}`)}</span>
          <small className="segBytes">{bytes(seg.done)} / {bytes(seg.total)} · {seg.percent}%</small>
        </div>
        <span className="segMini" aria-hidden="true"><i className={`seg-${seg.state}`} style={{ width: `${seg.widthPercent}%` }} /></span>
        {(seg.speed !== undefined || seg.retries > 0) && <small className="segMeta">
          {seg.speed !== undefined && <span>{detailText("segment.rate", { rate: bytes(seg.speed) })}</span>}
          {seg.retries > 0 && <span>{detailText("segment.retries", { count: seg.retries })}</span>}
        </small>}
      </li>)}</ul>
    </details>
    <div className="segStrip" role="img" aria-label={detailText("segment.chart", { total: items.length, completed: completedCount })}>
      {items.map(seg => <span key={seg.index} className={`segCell seg-${seg.state}`}
        style={{ flexGrow: Math.max(1, seg.total) }}>
        <i style={{ width: `${seg.widthPercent}%` }} />
      </span>)}
    </div>
  </section>;
}
