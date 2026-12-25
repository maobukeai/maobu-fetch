import { useCallback, useEffect, useLayoutEffect, useRef, useState } from "react";
import { ArrowDownToLine, Settings } from "lucide-react";
import { useTaskText } from "./task-list-text";

export type MainTab = "tasks" | "media" | "settings";
const tabs: MainTab[] = ["tasks", "media", "settings"];
export const tabId = (tab: MainTab) => `main-tab-${tab}`;
export const panelId = (tab: MainTab) => `main-panel-${tab}`;

function MediaPlayIcon({ strokeWidth, selected }: { strokeWidth: number; selected: boolean }) {
  return (
    <svg width="17" height="17" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth={strokeWidth} strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
      <rect width="18" height="18" x="3" y="3" rx="4" />
      <polygon points="10 8.5 16 12 10 15.5 10 8.5" fill={selected ? "currentColor" : "none"} fillOpacity={selected ? 0.2 : 0} />
    </svg>
  );
}

export function BottomNav({
  current,
  onSelect,
  activeCount,
}: {
  current: MainTab;
  onSelect: (tab: MainTab) => void;
  activeCount: number;
  mediaCount?: number;
}) {
  const text = useTaskText();
  const navRef = useRef<HTMLElement>(null);
  const buttonRefs = useRef(new Map<MainTab, HTMLButtonElement>());
  const [isAnimated, setIsAnimated] = useState(false);
  const [slider, setSlider] = useState({ left: 0, top: 0, width: 0, height: 0, ready: false });

  const items: Array<{ id: MainTab; label: string; aria: string; badge?: number }> = [
    { id: "tasks", label: text("nav.tasks"), aria: text("nav.tasksAria"), badge: activeCount > 0 ? activeCount : undefined },
    { id: "media", label: text("nav.media"), aria: text("nav.mediaAria") },
    { id: "settings", label: text("nav.settings"), aria: text("nav.settingsAria") },
  ];

  const measure = useCallback(() => {
    const nav = navRef.current;
    const target = buttonRefs.current.get(current);
    if (!nav || !target) return;
    const navRect = nav.getBoundingClientRect();
    const targetRect = target.getBoundingClientRect();
    if (targetRect.width <= 0 || targetRect.height <= 0) return;
    const left = targetRect.left - navRect.left - nav.clientLeft;
    const top = targetRect.top - navRect.top - nav.clientTop;
    const width = targetRect.width;
    const height = targetRect.height;
    setSlider(prev => (
      prev.ready
      && Math.abs(prev.left - left) < 0.5
      && Math.abs(prev.top - top) < 0.5
      && Math.abs(prev.width - width) < 0.5
      && Math.abs(prev.height - height) < 0.5
    ) ? prev : { left, top, width, height, ready: true });
  }, [current]);

  useLayoutEffect(() => {
    measure();
  }, [measure, text, activeCount]);

  useEffect(() => {
    if (!slider.ready || isAnimated) return;
    const raf = requestAnimationFrame(() => setIsAnimated(true));
    return () => cancelAnimationFrame(raf);
  }, [slider.ready, isAnimated]);

  useEffect(() => {
    const nav = navRef.current;
    if (!nav || typeof ResizeObserver === "undefined") return;
    const ro = new ResizeObserver(() => measure());
    ro.observe(nav);
    const activeBtn = buttonRefs.current.get(current);
    if (activeBtn) ro.observe(activeBtn);
    return () => ro.disconnect();
  }, [measure, current]);

  return (
    <nav ref={navRef} className={"bottomNav" + (isAnimated ? " isAnimated" : "")} role="tablist" aria-label={text("nav.main")}>
      {slider.ready && (
        <span
          className="navSlider"
          aria-hidden="true"
          style={{
            width: `${slider.width}px`,
            height: `${slider.height}px`,
            transform: `translate3d(${slider.left}px, ${slider.top}px, 0)`,
          }}
        />
      )}
      {items.map(({ id, label, aria, badge }) => {
        const selected = current === id;
        const strokeWidth = selected ? 2.15 : 1.8;
        return (
          <button
            key={id}
            id={tabId(id)}
            type="button"
            role="tab"
            aria-selected={selected}
            aria-controls={selected ? panelId(id) : undefined}
            aria-label={aria}
            aria-describedby={badge !== undefined ? `${tabId(id)}-count` : undefined}
            tabIndex={selected ? 0 : -1}
            ref={node => {
              if (node) buttonRefs.current.set(id, node);
              else buttonRefs.current.delete(id);
            }}
            className={"navItem" + (selected ? " active" : "")}
            onClick={() => onSelect(id)}
            onKeyDown={e => {
              const index = tabs.indexOf(id);
              const next = e.key === "Home" ? tabs[0] : e.key === "End" ? tabs[tabs.length - 1]
                : e.key === "ArrowLeft" ? tabs[(index + tabs.length - 1) % tabs.length]
                : e.key === "ArrowRight" ? tabs[(index + 1) % tabs.length] : null;
              if (!next) return;
              e.preventDefault();
              onSelect(next);
              buttonRefs.current.get(next)?.focus();
            }}
          >
            <span className="navIcon">
              {id === "tasks" ? <ArrowDownToLine strokeWidth={strokeWidth} aria-hidden="true" />
                : id === "media" ? <MediaPlayIcon strokeWidth={strokeWidth} selected={selected} />
                : <Settings strokeWidth={strokeWidth} aria-hidden="true" />}
            </span>
            <span className="navLabel">{label}</span>
            {badge !== undefined && <em id={`${tabId(id)}-count`} className="navCount num">{badge > 99 ? "99+" : badge}</em>}
          </button>
        );
      })}
    </nav>
  );
}
