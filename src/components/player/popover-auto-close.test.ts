import {
  POPOVER_CLOSE_DELAYS,
  isTextEditingTarget,
  shouldAutoClosePopover,
} from "./popover-auto-close";

function assert(condition: boolean, message: string) {
  if (!condition) {
    throw new Error(`断言失败: ${message}`);
  }
}

function runTests() {
  // 1. Delay configuration
  assert(POPOVER_CLOSE_DELAYS.speed === 500, "speed delay should be 500ms");
  assert(POPOVER_CLOSE_DELAYS.aspect === 500, "aspect delay should be 500ms");
  assert(POPOVER_CLOSE_DELAYS.volume === 600, "volume delay should be 600ms");
  assert(POPOVER_CLOSE_DELAYS.subtitle === 600, "subtitle delay should be 600ms");
  assert(POPOVER_CLOSE_DELAYS.skip === 600, "skip delay should be 600ms");

  // 2. Auto-close decision matrix
  assert(
    shouldAutoClosePopover({
      isOpen: true,
      isHovered: false,
      isDraggingInside: false,
      isTextEditing: false,
    }) === true,
    "open popover with no hover/drag/typing should auto-close"
  );
  assert(
    shouldAutoClosePopover({
      isOpen: false,
      isHovered: false,
      isDraggingInside: false,
      isTextEditing: false,
    }) === false,
    "closed popover should not trigger auto-close"
  );
  assert(
    shouldAutoClosePopover({
      isOpen: true,
      isHovered: true,
      isDraggingInside: false,
      isTextEditing: false,
    }) === false,
    "hovered popover must stay open"
  );
  assert(
    shouldAutoClosePopover({
      isOpen: true,
      isHovered: false,
      isDraggingInside: true,
      isTextEditing: false,
    }) === false,
    "popover must stay open while dragging a slider even if pointer moved outside"
  );
  assert(
    shouldAutoClosePopover({
      isOpen: true,
      isHovered: false,
      isDraggingInside: false,
      isTextEditing: true,
    }) === false,
    "popover must stay open while user is typing in a text input"
  );

  // 3. Editable text target detection
  assert(isTextEditingTarget({ tagName: "INPUT", type: "text" }) === true, "text input counts as editing");
  assert(isTextEditingTarget({ tagName: "INPUT", type: "number" }) === true, "number input counts as editing");
  assert(isTextEditingTarget({ tagName: "INPUT" }) === true, "default input counts as editing");
  assert(isTextEditingTarget({ tagName: "TEXTAREA" }) === true, "textarea counts as editing");
  assert(isTextEditingTarget({ tagName: "DIV", isContentEditable: true }) === true, "contenteditable counts as editing");
  assert(isTextEditingTarget({ tagName: "INPUT", type: "range" }) === false, "range slider must not lock permanently as text edit");
  assert(isTextEditingTarget({ tagName: "BUTTON" }) === false, "button does not count as text editing");
  assert(isTextEditingTarget(null) === false, "null target is safe");

  console.log("popover-auto-close.test.ts: all assertions passed");
}

runTests();
