import {
  classifyDoubleClickZone,
  classifyWheelGesture,
  computeHoldSpeedTarget,
  formatSeekDelta,
  snapVolumeDetent,
} from "./player-gestures";

function assert(condition: boolean, message: string) {
  if (!condition) {
    throw new Error(`断言失败: ${message}`);
  }
}

function runTests() {
  // 1. Wheel gestures
  const volUp = classifyWheelGesture({ deltaX: 0, deltaY: -100, shiftKey: false });
  assert(volUp?.kind === "volume" && volUp.delta === 0.05, "wheel up should raise volume by 5%");

  const volDown = classifyWheelGesture({ deltaX: 0, deltaY: 100, shiftKey: false });
  assert(volDown?.kind === "volume" && volDown.delta === -0.05, "wheel down should lower volume by 5%");

  const shiftFwd = classifyWheelGesture({ deltaX: 0, deltaY: 100, shiftKey: true });
  assert(shiftFwd?.kind === "seek" && shiftFwd.seconds === 5, "shift+wheel down should seek +5s");

  const shiftBack = classifyWheelGesture({ deltaX: 0, deltaY: -100, shiftKey: true });
  assert(shiftBack?.kind === "seek" && shiftBack.seconds === -5, "shift+wheel up should seek -5s");

  const horizRight = classifyWheelGesture({ deltaX: 30, deltaY: 5, shiftKey: false });
  assert(horizRight?.kind === "seek" && horizRight.seconds === 5, "horizontal right swipe should seek +5s");

  const horizLeft = classifyWheelGesture({ deltaX: -30, deltaY: 5, shiftKey: false });
  assert(horizLeft?.kind === "seek" && horizLeft.seconds === -5, "horizontal left swipe should seek -5s");

  assert(
    classifyWheelGesture({ deltaX: 0.2, deltaY: 0.3, shiftKey: false }) === null,
    "tiny trackpad jitter should be ignored",
  );

  // 2. Volume detent snapping at 100%
  assert(snapVolumeDetent(0.97, 0.05) === 1.0, "crossing 100% upward should snap to 1.0");
  assert(snapVolumeDetent(1.03, -0.05) === 1.0, "crossing 100% downward should snap to 1.0");
  assert(snapVolumeDetent(1.0, 0.05) === 1.05, "from 1.0 upward should enter boost");
  assert(snapVolumeDetent(1.98, 0.05) === 2.0, "volume should clamp at 2.0");
  assert(snapVolumeDetent(0.02, -0.05) === 0, "volume should clamp at 0");

  // 3. Double-click zones
  assert(classifyDoubleClickZone(100, 0, 1000) === "rewind", "left 25% should rewind");
  assert(classifyDoubleClickZone(249, 0, 1000) === "rewind", "just before 25% should rewind");
  assert(classifyDoubleClickZone(250, 0, 1000) === "fullscreen", "25% boundary should fullscreen");
  assert(classifyDoubleClickZone(500, 0, 1000) === "fullscreen", "center should fullscreen");
  assert(classifyDoubleClickZone(751, 0, 1000) === "forward", "past 75% should forward");
  assert(classifyDoubleClickZone(50, 0, 0) === "fullscreen", "zero width should safely fullscreen");

  // 4. Hold-speed target
  assert(computeHoldSpeedTarget(1.0) === 2.0, "normal speed holds at 2x");
  assert(computeHoldSpeedTarget(1.5) === 2.0, "1.5x holds at 2x");
  assert(computeHoldSpeedTarget(2.0) === 3.0, "2.0x holds at 3x");
  assert(computeHoldSpeedTarget(2.5) === 3.0, "2.5x holds at 3x");

  // 5. Seek delta formatting
  assert(formatSeekDelta(35) === "+00:35", "positive seconds format");
  assert(formatSeekDelta(-10) === "-00:10", "negative seconds format");
  assert(formatSeekDelta(3665) === "+1:01:05", "hour+ delta format");

  console.log("player-gestures tests passed");
}

runTests();
