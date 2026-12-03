import { useCallback, useEffect, useId, useRef, useState, type CSSProperties, type PointerEvent, type ReactNode } from "react";
import { X } from "lucide-react";
import { useMobileText } from "./locale";
import "./components/ui-primitives.css";

export interface SheetProps {
  title: string;
  subtitle?: string;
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
  subtitle,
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

  const requestClose = useCallback(() => {
    if (!dismissible || closingRef.current) return;
    closingRef.current = true;
    setDragY(0);
    setDragging(false);
    if (prefersReducedMotion()) {
      close();
      return;
    }
    setClosing(true);
    closeTimer.current = window.setTimeout(() => {
      close();
    }, isDialog ? DIALOG_EXIT_MS : EXIT_MS);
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
          if (e.key === "Escape") { requestClose(); return; }
          if (e.key !== "Tab") return;
          const nodes = Array.from(content.current!.querySelectorAll<HTMLElement>(
            "button:not(:disabled),input:not(:disabled),textarea:not(:disabled),select:not(:disabled),summary,[tabindex='0']"
          ));
          if (!nodes.length) return;
          const end = e.shiftKey ? nodes[0] : nodes[nodes.length - 1];
          if (document.activeElement === end) {
            e.preventDefault();
            (e.shiftKey ? nodes[nodes.length - 1] : nodes[0])?.focus();
          }
        }}
      >
        <div
          className="sheetHandleArea"
          onPointerDown={isDialog ? undefined : onHandleDown}
          onPointerMove={isDialog ? undefined : onHandleMove}
          onPointerUp={isDialog ? undefined : onHandleUp}
          onPointerCancel={isDialog ? undefined : onHandleUp}
        >
          {!isDialog && <span className="sheetGrabber" aria-hidden="true" />}
          <header className="sheetHead">
            <div className="sheetTitles">
              <h2 id={id}>{title}</h2>
              {subtitle && <p className="sheetSubtitle">{subtitle}</p>}
            </div>
            <button type="button" className="icon sheetClose" aria-label={closeLabel ?? text("common.close")} disabled={!dismissible} onClick={requestClose}>
              <X />
            </button>
          </header>
        </div>
        <div className="sheetBody">{children}</div>
        {footer && <footer className="sheetFooter">{footer}</footer>}
      </section>
    </div>
  );
}
