export type PlayerPopoverKey = "volume" | "aspect" | "speed" | "skip" | "subtitle";

export const POPOVER_CLOSE_DELAYS: Record<PlayerPopoverKey, number> = {
  aspect: 500,
  speed: 500,
  volume: 600,
  subtitle: 600,
  skip: 600,
};

export interface PopoverAutoCloseState {
  isOpen: boolean;
  isHovered: boolean;
  isDraggingInside: boolean;
  isTextEditing: boolean;
}

/**
 * Returns true only when an open popover has no active pointer hover,
 * slider/pointer drag, or focused text input holding it open.
 */
export function shouldAutoClosePopover(state: PopoverAutoCloseState): boolean {
  return (
    state.isOpen &&
    !state.isHovered &&
    !state.isDraggingInside &&
    !state.isTextEditing
  );
}

const NON_TEXT_INPUT_TYPES = new Set([
  "range",
  "checkbox",
  "radio",
  "button",
  "submit",
  "reset",
  "color",
  "file",
]);

/**
 * Checks whether an event target is an editable text control where auto-closing
 * on mouseleave would discard mid-typed user input. Range sliders are excluded
 * because they are guarded by pointer-drag tracking instead.
 */
export function isTextEditingTarget(target: {
  tagName?: string;
  type?: string;
  isContentEditable?: boolean;
} | null): boolean {
  if (!target) return false;
  if (target.isContentEditable) return true;
  const tag = (target.tagName || "").toUpperCase();
  if (tag === "TEXTAREA") return true;
  if (tag === "INPUT") {
    const inputType = (target.type || "text").toLowerCase();
    return !NON_TEXT_INPUT_TYPES.has(inputType);
  }
  return false;
}
