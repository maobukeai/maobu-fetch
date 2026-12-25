import { useCallback, useEffect, useId, useRef, useState, type CSSProperties, type PointerEvent, type ReactNode } from "react";
import { X } from "lucide-react";
import { useMobileText } from "./locale";
import "./components/ui-primitives.css";

export interface SheetProps {
  title: string;
  titleIcon?: ReactNode;
  titleBadge?: ReactNode;
  subtitle?: ReactNode;
  subheader?: ReactNode;
  close: () => void;
  closeLabel?: string;
  children: ReactNode;
  footer?: ReactNode;
  dismissible?: boolean;
  className?: string;
  variant?: "sheet" | "dialog";
}

const EXIT_MS = 160;
const DIALOG_EXIT_MS = 140;
const DISMISS_DRAG_PX = 84;
const DISMISS_VELOCITY = 0.65;

function prefersReducedMotion(): boolean {
  return typeof window !== "undefined" && !!window.matchMedia?.("(prefers-reduced-motion: reduce)").matches;
}

export function Sheet({
  title,
  titleIcon,
  titleBadge,
  subtitle,
  subheader,
  close,
  closeLabel,
  children,
  footer,
  dismissible = true,
  className = "",
  variant = "sheet",
}: SheetProps) {
  const text = useMobileText();
  const id = useId();
  const isDialog = variant === "dialog";
  const content = useRef<HTMLElement>(null);
  const closeTimer = useRef(0);
  const closingRef = useRef(false);
  const dragStartY = useRef<number | null>(null);
  const dragStartAt = useRef(0);
  const [entered, setEntered] = useState(false);
  const [closing, setClosing] = useState(false);
  const [dragY, setDragY] = useState(0);
  const [dragging, setDragging] = useState(false);

  const mountedRef = useRef(true);
  useEffect(() => {
    mountedRef.current = true;
    return () => { mountedRef.current = false; };
  }, []);

  const requestClose = useCallback(() => {
    if (!dismissible || closingRef.current) return;
    closingRef.current = true;
    setDragY(0);
    setDragging(false);
    const finish = () => {
      close();
      // 若父组件因 busy 拒绝关闭导致当前弹窗仍挂载，立即复位关闭态防止透明遮罩永久锁死屏幕
      window.setTimeout(() => {
        if (mountedRef.current) {
          closingRef.current = false;
          setClosing(false);
        }
      }, 0);
    };
    if (prefersReducedMotion()) {
      finish();
      return;
    }
    setClosing(true);
    closeTimer.current = window.setTimeout(finish, isDialog ? DIALOG_EXIT_MS : EXIT_MS);
  }, [close, dismissible, isDialog]);

  useEffect(() => {
    const previous = document.activeElement as HTMLElement | null;
    content.current?.focus();
    const raf = requestAnimationFrame(() => setEntered(true));
    return () => {
      cancelAnimationFrame(raf);
      window.clearTimeout(closeTimer.current);
      previous?.focus();
    };
  }, []);

  function onHandleDown(e: PointerEvent<HTMLDivElement>) {
    if (!dismissible || closingRef.current) return;
    if ((e.target as HTMLElement)?.closest("button")) return;
    dragStartY.current = e.clientY;
    dragStartAt.current = performance.now();
    setDragging(true);
    try { e.currentTarget.setPointerCapture(e.pointerId); } catch { /* ignore */ }
  }

  function onHandleMove(e: PointerEvent<HTMLDivElement>) {
    if (dragStartY.current === null) return;
    const dy = e.clientY - dragStartY.current;
    if (dy >= 0) setDragY(dy);
    else setDragY(-18 * (1 - Math.exp(dy / 70)));
  }

  function onHandleUp(e: PointerEvent<HTMLDivElement>) {
    if (dragStartY.current === null) return;
    const dy = e.clientY - dragStartY.current;
    const dt = Math.max(1, performance.now() - dragStartAt.current);
    const velocity = dy / dt;
    dragStartY.current = null;
    setDragging(false);
    if (dy > DISMISS_DRAG_PX || (dy > 28 && velocity > DISMISS_VELOCITY)) {
      requestClose();
    } else {
      setDragY(0);
    }
  }

  function onHandleCancel() {
    if (dragStartY.current === null) return;
    dragStartY.current = null;
    setDragging(false);
    setDragY(0);
  }

  const state = closing ? "closing" : entered ? "open" : "entering";
  const dragRatio = !isDialog && dragging && dragY > 0 ? Math.min(1, dragY / 240) : 0;
  const veilStyle = dragRatio > 0 ? ({ "--mb-drag-ratio": dragRatio.toFixed(3) } as CSSProperties) : undefined;

  return (
    <div
      className={"veil" + (isDialog ? " veilDialog" : "") + (dragging ? " isDragging" : "")}
      data-state={state}
      style={veilStyle}
      onMouseDown={e => { if (e.target === e.currentTarget) requestClose(); }}
    >
      <section
        className={"sheet" + (isDialog ? " sheetDialog" : "") + (dragging ? " isDragging" : "") + (className ? ` ${className}` : "")}
        data-state={state}
        style={!isDialog && dragY !== 0 ? { transform: `translate3d(0, ${Math.round(dragY)}px, 0)` } : undefined}
        role="dialog"
        aria-modal="true"
        aria-labelledby={id}
        ref={content}
        tabIndex={-1}
        onKeyDown={e => {
          if (e.key === "Escape") {
            e.preventDefault();
            e.stopPropagation();
            requestClose();
            return;
          }
          if (e.key !== "Tab") return;
          const nodes = Array.from(content.current!.querySelectorAll<HTMLElement>(
            "button:not(:disabled),input:not(:disabled),textarea:not(:disabled),select:not(:disabled),a[href],summary,[tabindex='0']"
          ));
          if (!nodes.length) return;
          const first = nodes[0];
          const last = nodes[nodes.length - 1];
          const active = document.activeElement;
          if (e.shiftKey && (active === first || active === content.current)) {
            e.preventDefault();
            last?.focus();
          } else if (!e.shiftKey && (active === last || !content.current!.contains(active))) {
            e.preventDefault();
            first?.focus();
          }
        }}
      >
        <div
          className="sheetHandleArea"
          onPointerDown={isDialog ? undefined : onHandleDown}
          onPointerMove={isDialog ? undefined : onHandleMove}
          onPointerUp={isDialog ? undefined : onHandleUp}
          onPointerCancel={isDialog ? undefined : onHandleCancel}
        >
          {!isDialog && <span className="sheetGrabber" aria-hidden="true" />}
          <header className="sheetHead">
            {titleIcon && <span className="sheetTitleIcon" aria-hidden="true">{titleIcon}</span>}
            <div className="sheetTitles">
              {titleBadge ? <div className="sheetTitleRow"><h2 id={id}>{title}</h2>{titleBadge}</div> : <h2 id={id}>{title}</h2>}
              {subtitle && (typeof subtitle === "string"
                ? <p className="sheetSubtitle">{subtitle}</p>
                : <div className="sheetSubtitleCustom">{subtitle}</div>)}
            </div>
            <button type="button" className="icon sheetClose" aria-label={closeLabel ?? text("common.close")} disabled={!dismissible} onClick={requestClose}>
              <X />
            </button>
          </header>
        </div>
        {subheader && <div className="sheetSubheader">{subheader}</div>}
        <div className="sheetBody">{children}</div>
        {footer && <footer className="sheetFooter">{footer}</footer>}
      </section>
    </div>
  );
}
