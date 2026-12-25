import {
  classifyPointerZone,
  clampPercentage,
  resolvePlayerChromeVisibility,
  type PlayerChromeInput,
} from "./player-chrome-visibility";

const assert = {
  equal<T>(actual: T, expected: T, message?: string) {
    if (actual !== expected) {
      throw new Error(
        `${message ? `${message}: ` : ""}expected ${String(expected)}, got ${String(actual)}`
      );
    }
  },
  deepEqual(actual: unknown, expected: unknown, message?: string) {
    if (JSON.stringify(actual) !== JSON.stringify(expected)) {
      throw new Error(
        `${message ? `${message}: ` : ""}expected ${JSON.stringify(expected)}, got ${JSON.stringify(actual)}`
      );
    }
  },
};

function makeInput(overrides: Partial<PlayerChromeInput> = {}): PlayerChromeInput {
  return {
    isPlaying: true,
    pointerZone: "middle",
    pointerActive: false,
    pointerInsideWindow: true,
    isOverDock: false,
    isOverTitlebar: false,
    isFocusInsideControls: false,
    isScrubbing: false,
    isPlaylistOpen: false,
    isAnyMenuOpen: false,
    holdOpen: false,
    ...overrides,
  };
}

function runTests() {
  // 1. clampPercentage bounds
  assert.equal(clampPercentage(-5), 0, "negative clamped to 0");
  assert.equal(clampPercentage(Number.NaN), 0, "NaN clamped to 0");
  assert.equal(clampPercentage(42.5), 42.5, "in-range preserved");
  assert.equal(clampPercentage(140), 100, "over 100 clamped to 100");

  // 2. Hot zone classification (720p normal window: top=64, bottom=115)
  assert.equal(classifyPointerZone(20, 0, 720, false), "top", "top zone 720p");
  assert.equal(classifyPointerZone(360, 0, 720, false), "middle", "middle zone 720p");
  assert.equal(classifyPointerZone(604, 0, 720, false), "middle", "just above bottom zone 720p");
  assert.equal(classifyPointerZone(605, 0, 720, false), "bottom", "bottom zone boundary 720p");
  assert.equal(classifyPointerZone(719, 0, 720, false), "bottom", "near bottom edge 720p");
  assert.equal(classifyPointerZone(-1, 0, 720, false), "outside", "above window");
  assert.equal(classifyPointerZone(721, 0, 720, false), "outside", "below window");
  assert.equal(classifyPointerZone(100, 100, 720, false), "top", "respects non-zero rectTop");
  assert.equal(classifyPointerZone(10, 0, 0, false), "outside", "zero height safe");

  // 3. Mini-mode hot zones (180px tall window: no overlap)
  assert.equal(classifyPointerZone(10, 0, 180, true), "top", "mini-mode top");
  assert.equal(classifyPointerZone(90, 0, 180, true), "middle", "mini-mode middle");
  assert.equal(classifyPointerZone(150, 0, 180, true), "bottom", "mini-mode bottom");

  // 4. Playing idle in middle -> completely hidden + cursor hidden
  assert.deepEqual(
    resolvePlayerChromeVisibility(makeInput()),
    { dockMode: "hidden", showTitlebar: false, hideCursor: true },
    "idle playing hides everything and cursor"
  );

  // 5. Playing + moving mouse in middle -> slim peek progress bar only (subtitle safe)
  assert.deepEqual(
    resolvePlayerChromeVisibility(makeInput({ pointerActive: true, pointerZone: "middle" })),
    { dockMode: "peek", showTitlebar: false, hideCursor: false },
    "middle movement shows only slim peek bar"
  );

  // 6. Playing + hovering top edge -> titlebar + slim peek bar (no full dock blocking subtitles)
  assert.deepEqual(
    resolvePlayerChromeVisibility(makeInput({ pointerActive: true, pointerZone: "top" })),
    { dockMode: "peek", showTitlebar: true, hideCursor: false },
    "top hover reveals titlebar without full bottom dock"
  );

  // 7. Playing + hovering directly on titlebar stays visible even after idle timer
  assert.deepEqual(
    resolvePlayerChromeVisibility(
      makeInput({ pointerActive: false, pointerZone: "top", isOverTitlebar: true })
    ),
    { dockMode: "hidden", showTitlebar: true, hideCursor: false },
    "resting pointer on titlebar keeps titlebar visible"
  );

  // 8. Playing + hovering bottom hot zone or dock -> full dock + titlebar, never auto-hides
  assert.deepEqual(
    resolvePlayerChromeVisibility(makeInput({ pointerZone: "bottom", pointerActive: false })),
    { dockMode: "full", showTitlebar: true, hideCursor: false },
    "bottom zone expands full dock even if pointer stopped moving"
  );
  assert.deepEqual(
    resolvePlayerChromeVisibility(makeInput({ pointerZone: "middle", isOverDock: true })),
    { dockMode: "full", showTitlebar: true, hideCursor: false },
    "direct hover over dock locks full dock open"
  );

  // 9. Leaving bottom dock keeps full dock open during brief grace period
  assert.deepEqual(
    resolvePlayerChromeVisibility(makeInput({ pointerZone: "middle", holdOpen: true })),
    { dockMode: "full", showTitlebar: true, hideCursor: false },
    "grace period keeps full dock open briefly"
  );

  // 10. Paused with pointer inside window -> full dock + titlebar
  assert.deepEqual(
    resolvePlayerChromeVisibility(makeInput({ isPlaying: false, pointerInsideWindow: true })),
    { dockMode: "full", showTitlebar: true, hideCursor: false },
    "paused inside window keeps controls visible"
  );

  // 11. Paused with pointer outside window -> hides everything for unobstructed screenshot
  assert.deepEqual(
    resolvePlayerChromeVisibility(
      makeInput({ isPlaying: false, pointerInsideWindow: false, pointerZone: "outside" })
    ),
    { dockMode: "hidden", showTitlebar: false, hideCursor: false },
    "paused outside window hides chrome cleanly"
  );

  // 12. Locks (menu, playlist, scrubbing, keyboard focus-visible) keep full dock even outside window
  for (const key of [
    "isAnyMenuOpen",
    "isPlaylistOpen",
    "isScrubbing",
    "isFocusInsideControls",
  ] as const) {
    assert.deepEqual(
      resolvePlayerChromeVisibility(
        makeInput({
          pointerInsideWindow: false,
          pointerZone: "outside",
          [key]: true,
        })
      ),
      { dockMode: "full", showTitlebar: true, hideCursor: false },
      `${key} locks controls open`
    );
  }

  console.log("player-chrome-visibility.test.ts: all assertions passed");
}

runTests();
