import { useCallback, useEffect, useId, useLayoutEffect, useRef, useState } from "react";
import { createPortal } from "react-dom";
import { Check, ChevronDown } from "lucide-react";
import "./ui-primitives.css";

export interface CustomSelectOption<T extends string | number = string> {
  value: T;
  label: string;
  disabled?: boolean;
}

export interface CustomSelectProps<T extends string | number = string> {
  value: T;
  onChange: (value: T) => void;
  options: readonly CustomSelectOption<T>[];
  placeholder?: string;
  disabled?: boolean;
  ariaLabel?: string;
  className?: string;
  tone?: "default" | "dark";
}

interface MenuCoords {
  top: number;
  bottom: number;
  left: number;
  minWidth: number;
  maxHeight: number;
  flipUp: boolean;
}

function nextEnabledIndex<T extends string | number>(
  options: readonly CustomSelectOption<T>[],
  start: number,
  step: 1 | -1,
): number {
  const len = options.length;
  if (len === 0) return -1;
  for (let offset = 1; offset <= len; offset += 1) {
    const idx = ((start + step * offset) % len + len) % len;
    if (!options[idx]?.disabled) return idx;
  }
  return -1;
}

export function CustomSelect<T extends string | number = string>({
  value,
  onChange,
  options,
  placeholder,
  disabled = false,
  ariaLabel,
  className = "",
  tone = "default",
}: CustomSelectProps<T>) {
  const [isOpen, setIsOpen] = useState(false);
  const [activeIndex, setActiveIndex] = useState(-1);
  const listId = useId();
  const triggerRef = useRef<HTMLButtonElement>(null);
  const dropdownRef = useRef<HTMLDivElement>(null);
  const [coords, setCoords] = useState<MenuCoords>({
    top: 0,
    bottom: 0,
    left: 8,
    minWidth: 132,
    maxHeight: 240,
    flipUp: false,
  });

  const valueKey = String(value);
  const selectedOption = options.find(opt => String(opt.value) === valueKey);

  const openMenu = useCallback(() => {
    if (disabled) return;
    const selectedIdx = options.findIndex(opt => String(opt.value) === valueKey && !opt.disabled);
    setActiveIndex(selectedIdx >= 0 ? selectedIdx : nextEnabledIndex(options, -1, 1));
    setIsOpen(true);
  }, [disabled, options, valueKey]);

  const updateCoords = useCallback(() => {
    const trigger = triggerRef.current;
    if (!trigger) return;
    const rect = trigger.getBoundingClientRect();
    if (rect.bottom < 0 || rect.top > window.innerHeight) {
      setIsOpen(false);
      return;
    }
    const menuEl = dropdownRef.current;
    const estHeight = menuEl
      ? Math.min(menuEl.scrollHeight + 10, 248)
      : Math.min(options.length * 36 + 12, 248);
    const spaceBelow = window.innerHeight - rect.bottom - 10;
    const spaceAbove = rect.top - 10;
    const flipUp = spaceBelow < estHeight && spaceAbove > spaceBelow;
    const maxHeight = Math.max(112, Math.min(240, Math.floor((flipUp ? spaceAbove : spaceBelow) - 10)));
    const minWidth = Math.min(Math.max(Math.round(rect.width), 132), window.innerWidth - 16);
    const measuredWidth = Math.max(minWidth, Math.round(menuEl?.getBoundingClientRect().width ?? minWidth));
    const maxLeft = Math.max(8, window.innerWidth - measuredWidth - 8);
    const left = Math.max(8, Math.min(Math.round(rect.left), maxLeft));
    const top = Math.round(rect.bottom + 5);
    const bottom = Math.round(window.innerHeight - rect.top + 5);

    setCoords(prev =>
      prev.top === top
      && prev.bottom === bottom
      && prev.left === left
      && prev.minWidth === minWidth
      && prev.maxHeight === maxHeight
      && prev.flipUp === flipUp
        ? prev
        : { top, bottom, left, minWidth, maxHeight, flipUp },
    );
  }, [options.length]);

  useLayoutEffect(() => {
    if (!isOpen) return;
    updateCoords();
    const raf = requestAnimationFrame(updateCoords);
    return () => cancelAnimationFrame(raf);
  }, [isOpen, updateCoords]);

  useEffect(() => {
    if (!isOpen) return;
    if (activeIndex >= 0) {
      document.getElementById(`${listId}-${activeIndex}`)?.scrollIntoView({ block: "nearest" });
    }
  }, [activeIndex, isOpen, listId]);

  useEffect(() => {
    if (disabled && isOpen) setIsOpen(false);
  }, [disabled, isOpen]);

  useEffect(() => {
    if (!isOpen) return;
    const onPointerDown = (event: PointerEvent) => {
      const target = event.target as Node | null;
      if (!target) return;
      if (dropdownRef.current?.contains(target)) return;
      if (triggerRef.current?.contains(target)) return;
      if (triggerRef.current?.closest("label")?.contains(target)) return;
      setIsOpen(false);
    };
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === "Escape") {
        event.preventDefault();
        event.stopPropagation();
        setIsOpen(false);
        triggerRef.current?.focus();
      }
    };
    const onRelayout = () => updateCoords();
    document.addEventListener("pointerdown", onPointerDown, true);
    window.addEventListener("keydown", onKeyDown, true);
    window.addEventListener("resize", onRelayout);
    window.addEventListener("scroll", onRelayout, true);
    return () => {
      document.removeEventListener("pointerdown", onPointerDown, true);
      window.removeEventListener("keydown", onKeyDown, true);
      window.removeEventListener("resize", onRelayout);
      window.removeEventListener("scroll", onRelayout, true);
    };
  }, [isOpen, updateCoords]);

  const handleSelect = (opt: CustomSelectOption<T>) => {
    if (opt.disabled) return;
    onChange(opt.value);
    setIsOpen(false);
    triggerRef.current?.focus();
  };

  return (
    <>
      <button
        ref={triggerRef}
        type="button"
        role="combobox"
        aria-haspopup="listbox"
        aria-expanded={isOpen}
        aria-controls={isOpen ? listId : undefined}
        aria-activedescendant={isOpen && activeIndex >= 0 ? `${listId}-${activeIndex}` : undefined}
        aria-label={ariaLabel}
        data-value={valueKey}
        disabled={disabled}
        className={`mbSelectTrigger${isOpen ? " isOpen" : ""}${className ? ` ${className}` : ""}`}
        onClick={() => (isOpen ? setIsOpen(false) : openMenu())}
        onKeyDown={event => {
          if (event.key === "ArrowDown" || event.key === "ArrowUp") {
            event.preventDefault();
            if (!isOpen) openMenu();
            else setActiveIndex(nextEnabledIndex(options, activeIndex, event.key === "ArrowDown" ? 1 : -1));
          } else if (isOpen && (event.key === "Home" || event.key === "End")) {
            event.preventDefault();
            setActiveIndex(
              event.key === "Home" ? nextEnabledIndex(options, -1, 1) : nextEnabledIndex(options, 0, -1),
            );
          } else if (event.key === "Enter" || event.key === " ") {
            event.preventDefault();
            if (!isOpen) openMenu();
            else if (activeIndex >= 0 && options[activeIndex]) handleSelect(options[activeIndex]);
          } else if (isOpen && event.key === "Escape") {
            event.preventDefault();
            event.stopPropagation();
            setIsOpen(false);
          } else if (event.key === "Tab") {
            setIsOpen(false);
          }
        }}
      >
        <span className="mbSelectLabel">{selectedOption ? selectedOption.label : placeholder ?? ""}</span>
        <ChevronDown size={14} strokeWidth={1.85} className={`mbSelectChevron${isOpen ? " isOpen" : ""}`} aria-hidden="true" />
      </button>

      {isOpen && typeof document !== "undefined" && createPortal(
        <div
          ref={dropdownRef}
          id={listId}
          role="listbox"
          aria-label={ariaLabel}
          data-state="open"
          className={`mbSelectMenu${coords.flipUp ? " isFlipUp" : ""}${tone === "dark" ? " isDarkTone" : ""}`}
          style={{
            position: "fixed",
            left: `${coords.left}px`,
            top: coords.flipUp ? "auto" : `${coords.top}px`,
            bottom: coords.flipUp ? `${coords.bottom}px` : "auto",
            minWidth: `${coords.minWidth}px`,
            maxWidth: "calc(100vw - 16px)",
            zIndex: 60,
          }}
          onMouseDown={e => e.stopPropagation()}
          onPointerDown={e => e.stopPropagation()}
        >
          <div className="mbSelectOptions" style={{ maxHeight: `${coords.maxHeight}px` }}>
            {options.map((opt, index) => {
              const optKey = String(opt.value);
              const isSelected = optKey === valueKey;
              return (
                <div
                  key={optKey}
                  id={`${listId}-${index}`}
                  role="option"
                  data-value={optKey}
                  aria-selected={isSelected}
                  aria-disabled={opt.disabled ? "true" : undefined}
                  title={opt.label}
                  className={`mbSelectOption${isSelected ? " isSelected" : ""}${
                    opt.disabled ? " isDisabled" : activeIndex === index ? " isActive" : ""
                  }`}
                  onClick={e => {
                    e.stopPropagation();
                    handleSelect(opt);
                  }}
                  onMouseEnter={() => {
                    if (!opt.disabled) setActiveIndex(index);
                  }}
                >
                  <span className="mbSelectOptionLabel">{opt.label}</span>
                  {isSelected && <Check size={14} strokeWidth={2.2} className="mbSelectCheck" aria-hidden="true" />}
                </div>
              );
            })}
          </div>
        </div>,
        document.body,
      )}
    </>
  );
}
