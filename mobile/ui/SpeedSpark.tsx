import { useEffect, useRef, useState } from "react";
import { bytes } from "./model";
import { useTaskText } from "./task-list-text";

const MAX_SAMPLES = 20;

interface SparkPoint {
  x: number;
  y: number;
}

function clamp(value: number, min: number, max: number): number {
  return Math.max(min, Math.min(max, value));
}

function buildSmoothSparkPath(pts: SparkPoint[], minY: number, maxY: number): string {
  if (!pts.length) return "";
  if (pts.length === 1) return `M${pts[0].x.toFixed(1)},${pts[0].y.toFixed(1)}`;
  let d = `M${pts[0].x.toFixed(1)},${pts[0].y.toFixed(1)}`;
  for (let i = 0; i < pts.length - 1; i++) {
    const p0 = pts[Math.max(0, i - 1)];
    const p1 = pts[i];
    const p2 = pts[i + 1];
    const p3 = pts[Math.min(pts.length - 1, i + 2)];
    const cp1x = p1.x + (p2.x - p0.x) / 6;
    const cp1y = clamp(p1.y + (p2.y - p0.y) / 6, minY, maxY);
    const cp2x = p2.x - (p3.x - p1.x) / 6;
    const cp2y = clamp(p2.y - (p3.y - p1.y) / 6, minY, maxY);
    d += ` C${cp1x.toFixed(1)},${cp1y.toFixed(1)} ${cp2x.toFixed(1)},${cp2y.toFixed(1)} ${p2.x.toFixed(1)},${p2.y.toFixed(1)}`;
  }
  return d;
}

export function SpeedSpark({
  speed,
  active,
  variant = "inline",
  peakOnly = false,
}: {
  speed: number;
  active: boolean;
  variant?: "inline" | "panel";
  peakOnly?: boolean;
}) {
  const text = useTaskText();
  const [samples, setSamples] = useState<number[]>(() => Array(MAX_SAMPLES).fill(0));
  const speedRef = useRef(0);
  speedRef.current = Number.isFinite(speed) && speed > 0 ? speed : 0;

  useEffect(() => {
    if (!active && speedRef.current <= 0) {
      setSamples(prev => prev.every(v => v === 0) ? prev : Array(MAX_SAMPLES).fill(0));
      return;
    }
    const next = speedRef.current;
    setSamples(prev => [...prev.slice(1), next]);
  }, [speed, active]);

  useEffect(() => {
    if (!active) return;
    const timer = window.setInterval(() => {
      setSamples(prev => [...prev.slice(1), speedRef.current]);
    }, 1000);
    return () => window.clearInterval(timer);
  }, [active]);

  const peak = Math.max(1, ...samples);
  const w = variant === "panel" ? 260 : 48;
  const h = variant === "panel" ? 40 : 16;
  const pad = variant === "panel" ? 3 : 2;
  const baseline = h - pad;
  const pts: SparkPoint[] = samples.map((v, idx) => ({
    x: pad + (idx / (MAX_SAMPLES - 1)) * (w - pad * 2),
    y: baseline - (v / peak) * (h - pad * 2),
  }));
  const strokePath = buildSmoothSparkPath(pts, pad, baseline);
  const last = pts[pts.length - 1];
  const areaPath = pts.length >= 2
    ? `${strokePath} L${last.x.toFixed(1)},${baseline.toFixed(1)} L${pts[0].x.toFixed(1)},${baseline.toFixed(1)} Z`
    : "";

  if (variant === "inline") {
    return <svg className="sparkInline" viewBox={`0 0 ${w} ${h}`} width={w} height={h} aria-hidden="true">
      <path fill="none" stroke="currentColor" strokeWidth="1.65" strokeLinecap="round" strokeLinejoin="round" d={strokePath} />
    </svg>;
  }

  const hasSignal = samples.some(v => v > 0);
  return <div className="sparkPanel" aria-label={text("speed.currentAria", { speed: bytes(speed) })}>
    <div className="between sparkMeta">
      <span>{text("speed.chart")}</span>
      <small className="num">
        {peakOnly
          ? text("speed.peakOnly", { peak: bytes(Math.max(0, ...samples)) })
          : text("speed.currentAndPeak", { speed: bytes(speed), peak: bytes(Math.max(0, ...samples)) })}
      </small>
    </div>
    <svg className="sparkChart" viewBox={`0 0 ${w} ${h}`} preserveAspectRatio="none" aria-hidden="true">
      {hasSignal && areaPath && <path fill="currentColor" fillOpacity="0.11" d={areaPath} />}
      <path fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round" vectorEffect="non-scaling-stroke" d={strokePath} />
      {active && speed > 0 && last && <circle cx={last.x.toFixed(1)} cy={last.y.toFixed(1)} r="2.2" fill="currentColor" />}
    </svg>
  </div>;
}
