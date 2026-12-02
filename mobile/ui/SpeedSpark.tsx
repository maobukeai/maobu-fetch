import { useEffect, useRef, useState } from "react";
import { bytes } from "./model";
import { useTaskText } from "./task-list-text";

const MAX_SAMPLES = 20;

export function SpeedSpark({
  speed,
  active,
  variant = "inline",
}: {
  speed: number;
  active: boolean;
  variant?: "inline" | "panel";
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
  const h = variant === "panel" ? 36 : 16;
  const pad = 2;
  const points = samples
    .map((v, idx) => {
      const x = pad + (idx / (MAX_SAMPLES - 1)) * (w - pad * 2);
      const y = h - pad - (v / peak) * (h - pad * 2);
      return `${x.toFixed(1)},${y.toFixed(1)}`;
    })
    .join(" ");

  if (variant === "inline") {
    return <svg className="sparkInline" viewBox={`0 0 ${w} ${h}`} width={w} height={h} aria-hidden="true">
      <polyline fill="none" stroke="currentColor" strokeWidth="1.6" strokeLinecap="round" strokeLinejoin="round" points={points} />
    </svg>;
  }

  return <div className="sparkPanel" aria-label={text("speed.currentAria", { speed: bytes(speed) })}>
    <div className="between sparkMeta">
      <span>{text("speed.chart")}</span>
      <small className="num">{text("speed.currentAndPeak", { speed: bytes(speed), peak: bytes(Math.max(0, ...samples)) })}</small>
    </div>
    <svg className="sparkChart" viewBox={`0 0 ${w} ${h}`} preserveAspectRatio="none" aria-hidden="true">
      <polyline fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round" points={points} />
    </svg>
  </div>;
}
