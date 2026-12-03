import { useCallback, useEffect, useLayoutEffect, useRef, useState } from "react";
import { ArrowDownToLine, Film, Settings } from "lucide-react";
import { useTaskText } from "./task-list-text";

export type MainTab = "tasks" | "media" | "settings";
const tabs: MainTab[] = ["tasks", "media", "settings"];
export const tabId = (tab: MainTab) => `main-tab-${tab}`;
export const panelId = (tab: MainTab) => `main-panel-${tab}`;

export function BottomNav({
  current,
  onSelect,
  activeCount,
  mediaCount,
}: {
  current: MainTab;
  onSelect: (tab: MainTab) => void;
  activeCount: number;
  mediaCount: number;
}) {
  const text = useTaskText();
  const navRef = useRef<HTMLElement>(null);
  const buttonRefs = useRef(new Map<MainTab, HTMLButtonElement>());
  const iconRefs = useRef<Map<MainTab, HTMLSpanElement>>(new Map());
  const [isAnimated, setIsAnimated] = useState(false);
  const [slider, setSlider] = useState({ left: 0, width: 0, top: 0, ready: false });

  const items: Array<{ id: MainTab; label: string; aria: string; Icon: typeof ArrowDownToLine; badge?: number }> = [
    { id: "tasks", label: text("nav.tasks"), aria: text("nav.tasksAria"), Icon: ArrowDownToLine, badge: activeCount > 0 ? activeCount : undefined },
    { id: "media", label: text("nav.media"), aria: text("nav.mediaAria"), Icon: Film, badge: mediaCount > 0 ? mediaCount : undefined },
    { id: "settings", label: text("nav.settings"), aria: text("nav.settingsAria"), Icon: Settings },
  ];

  const measure = useCallback(() => {
    const nav = navRef.current;
    const target = iconRefs.current.get(current);
    if (!nav || !target) return;
    const navRect = nav.getBoundingClientRect();
    const targetRect = target.getBoundingClientRect();
    if (targetRect.width <= 0) return;
    const left = targetRect.left - navRect.left;
    const top = targetRect.top - navRect.top;
    const width = targetRect.width;
    setSlider(prev => (prev.ready && Math.abs(prev.left - left) < 0.5 && Math.abs(prev.width - width) < 0.5 && Math.abs(prev.top - top) < 0.5)
      ? prev : { left, top, width, ready: true });
  }, [current]);

  useLayoutEffect(() => {
    measure();
  }, [measure, text]);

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
    return () => ro.disconnect();
  }, [measure]);

  return (
    <nav ref={navRef} className={"bottomNav" + (isAnimated ? " isAnimated" : "")} role="tablist" aria-label={text("nav.main")}>
      {slider.ready && (
        <span
          className="navSlider"
          aria-hidden="true"
          style={{
            width: `${slider.width}px`,
            transform: `translate3d(${slider.left}px, ${slider.top}px, 0)`,
          }}
        />
      )}
      {items.map(({ id, label, aria, Icon, badge }) => {
        const selected = current === id;
        return (
          <button
            key={id}
            id={tabId(id)}
            type="button"
            role="tab"
            aria-selected={selected}
            aria-controls={selected ? panelId(id) : undefined}
            aria-label={aria}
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
            <span
              className="navIcon"
              ref={el => {
                if (el) iconRefs.current.set(id, el);
                else iconRefs.current.delete(id);
              }}
            >
              <Icon strokeWidth={selected ? 2.2 : 1.85} />
              {badge !== undefined && <em className="navBadge num">{badge > 99 ? "99+" : badge}</em>}
            </span>
            <span className="navLabel">{label}</span>
          </button>
        );
      })}
    </nav>
  );
}
