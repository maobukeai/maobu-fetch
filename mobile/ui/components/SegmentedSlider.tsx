import { useCallback, useEffect, useLayoutEffect, useRef, useState, type ReactNode } from "react";
import "./ui-primitives.css";

export interface SegmentedOption<T extends string = string> {
  value: T;
  label: string;
  badge?: string | number;
  icon?: ReactNode;
  ariaLabel?: string;
  disabled?: boolean;
}

export interface SegmentedSliderProps<T extends string = string> {
  options: ReadonlyArray<SegmentedOption<T>>;
  value: T;
  onChange: (value: T) => void;
  variant?: "pill" | "underline";
  role?: "tablist" | "radiogroup";
  ariaLabel?: string;
  size?: "sm" | "md";
  className?: string;
}

interface ThumbBox {
  left: number;
  width: number;
  ready: boolean;
}

export function SegmentedSlider<T extends string = string>({
  options,
  value,
  onChange,
  variant = "pill",
  role = "tablist",
  ariaLabel,
  size = "md",
  className = "",
}: SegmentedSliderProps<T>) {
  const railRef = useRef<HTMLDivElement>(null);
  const itemRefs = useRef<Map<string, HTMLButtonElement>>(new Map());
  const [isAnimated, setIsAnimated] = useState(false);
  const [thumb, setThumb] = useState<ThumbBox>({ left: 0, width: 0, ready: false });

  const measure = useCallback(() => {
    const rail = railRef.current;
    const activeBtn = itemRefs.current.get(value);
    if (!rail || !activeBtn) return;
    const left = activeBtn.offsetLeft;
    const width = activeBtn.offsetWidth;
    if (width <= 0) return;
    setThumb(prev => {
      if (prev.ready && Math.abs(prev.left - left) < 0.5 && Math.abs(prev.width - width) < 0.5) return prev;
      return { left, width, ready: true };
    });
  }, [value]);

  useLayoutEffect(() => {
    measure();
  }, [measure, options.length]);

  useEffect(() => {
    if (!thumb.ready || isAnimated) return;
    const raf = requestAnimationFrame(() => setIsAnimated(true));
    return () => cancelAnimationFrame(raf);
  }, [thumb.ready, isAnimated]);

  useEffect(() => {
    const rail = railRef.current;
    if (!rail || typeof ResizeObserver === "undefined") return;
    const observer = new ResizeObserver(() => measure());
    observer.observe(rail);
    for (const node of itemRefs.current.values()) observer.observe(node);
    return () => observer.disconnect();
  }, [measure, options]);

  const itemRole = role === "radiogroup" ? "radio" : "tab";
  const enabledOptions = options.filter(opt => !opt.disabled);

  return (
    <div
      ref={railRef}
      role={role}
      aria-label={ariaLabel}
      className={`mbSeg mbSeg-${variant} mbSeg-${size}${isAnimated ? " isAnimated" : ""}${className ? ` ${className}` : ""}`}
    >
      {thumb.ready && (
        <span className="mbSegThumbRail" aria-hidden="true">
          <span
            className="mbSegThumb"
            style={{
              width: `${thumb.width}px`,
              transform: `translate3d(${thumb.left}px, 0, 0)`,
            }}
          />
        </span>
      )}
      {options.map(opt => {
        const selected = opt.value === value;
        return (
          <button
            key={opt.value}
            ref={el => {
              if (el) itemRefs.current.set(opt.value, el);
              else itemRefs.current.delete(opt.value);
            }}
            type="button"
            role={itemRole}
            aria-label={opt.ariaLabel ?? opt.label}
            aria-selected={role === "tablist" ? selected : undefined}
            aria-checked={role === "radiogroup" ? selected : undefined}
            aria-pressed={selected}
            disabled={opt.disabled}
            className={"mbSegBtn" + (selected ? " isActive" : "")}
            onClick={() => { if (!opt.disabled) onChange(opt.value); }}
            onKeyDown={e => {
              if (!enabledOptions.length) return;
              const idx = enabledOptions.findIndex(item => item.value === opt.value);
              if (idx < 0) return;
              const next = e.key === "Home" ? enabledOptions[0]
                : e.key === "End" ? enabledOptions[enabledOptions.length - 1]
                : e.key === "ArrowLeft" ? enabledOptions[(idx + enabledOptions.length - 1) % enabledOptions.length]
                : e.key === "ArrowRight" ? enabledOptions[(idx + 1) % enabledOptions.length] : null;
              if (!next) return;
              e.preventDefault();
              onChange(next.value);
              itemRefs.current.get(next.value)?.focus();
            }}
          >
            {opt.icon && <span className="mbSegIcon" aria-hidden="true">{opt.icon}</span>}
            <span className="mbSegLabel">{opt.label}</span>
            {opt.badge !== undefined && <span className="mbSegBadge num">{opt.badge}</span>}
          </button>
        );
      })}
    </div>
  );
}
