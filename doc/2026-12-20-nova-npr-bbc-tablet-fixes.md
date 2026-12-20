# NPR and BBC on the tablet: background shorthand, color-scheme default, script time budget, stale paint after a move

**Date:** 2026-12-20
**Session:** 2.17 "fix broken pages", tablet round, items 3–4 of 4 (the user chose: all four, Google first). Branch `claude/android-2.17`. Checked on the OnePlus Pad.
**Status:** Completed

---

## Summary
Four engine bugs, each with a test that fails without its fix:
1. **NPR's striped squares:** each photo had a striped square in its corner. It was the caption button's 3-px "i" icon, tiled.
2. **BBC's invisible header:** white text on a white bar while the tablet is in dark mode.
3. **NPR's script timeouts:** dozens of "Script execution timed out" errors at once, so NPR's handlers never ran.
4. **NPR's overlapping header:** once those handlers did run, "Newsletters" stayed painted where it had been and "Sign In" was drawn over it.

## Root Causes

### 1. `background` shorthand left the longhands it omits untouched
**File:** `src/browser/rendering/css5/cascade.ts` (`expandBackgroundShorthand`)
**Problem:**
- The shorthand resets every longhand it leaves out to its initial value (CSS Backgrounds §3.10). The expansion only set the longhands it found.
- NPR has two matching rules:
  - `.c-promo-card .credit-caption .toggle-caption{background:var(--blue-300) url(i.svg) no-repeat center center;background-size:3px}`
  - The more specific `.c-promo-card .bucketwrap.image .credit-caption .toggle-caption{background:transparent;…}`
- The second rule kept the icon, its 3px size and its position, and reset only colour and repeat to `repeat`. So the icon was tiled across the 36px button.

**Fix:**
- Omitted longhands get their initial values: `transparent`, `none`, `0% 0%`, `auto`, `repeat`, `scroll`.
- `none` is the image, not a colour.
- CSS-wide keywords (`inherit`, `initial`, `unset`, `revert`) apply to every longhand.

### 2. Every element had a UA `color-scheme: light dark`
**File:** `src/browser/rendering/css5/cascade.ts` (`getUserAgentDefaults`)
**Problem:**
- `color-scheme` is inherited, with initial value `normal` (light only). The UA defaults set `light dark` on every element.
- So every page counted as opting into dark mode, and `applyDarkCanvasText` gave pages with no colour of their own white default text in dark mode.
- BBC declares no `color-scheme`. Its header (`background: #fff`, no `color`) got white text, so the logo, menu and search icons were invisible.
- A per-element UA value would also override a page's own `:root { color-scheme: … }`, which is why the default can't just be changed to `normal`.

**Fix:** The shared default is removed, so the property inherits from what the page declares. Form controls keep their own value. `light-dark()` doesn't read the property (it follows the user's preference), so it's unaffected.

### 3. Callbacks were timed from the last script's start
**File:** `src/browser/js/interpreter.ts`
**Problem:**
- The 5 s execution limit counted from `executionStartTime`, which was reset only when a script started (`run()`), a module started, or an async function resumed.
- Timer, listener and frame callbacks called from the host (`callFunction` with no JS running) kept the old start time.
- So once 5 s had passed since a script started, every callback with real work threw at its first check (every 1000 ops). NPR logged 32–48 timeouts within about 60 ms on 3 of 5 loads, and its header and audio scripts never finished.
- It was timing-dependent, so it came and went. It first showed up after fix 2 changed timing (0 of ~6 loads before, 3 of 5 after), but the bug was in the interpreter.

**Fix:**
- A depth counter across `run()`, `callFunction` and the async resume steps.
- A `callFunction` entered at depth 0 is a new host task, so its limit counts from then.
- Nested calls keep the running task's deadline, so endless loops, including inside resumed async code, still time out.

### 4. Paint reused the old commands of an element layout had moved
**File:** `src/browser/rendering/paint-engine.ts` (`paintIncremental`)
**Problem:**
- Each element's recorded commands (absolute coordinates) were reused unless the element was `_dirtyPaint`.
- When NPR's script inserted "Sign In" and "Donate" into its top nav, the flex layout moved "Newsletters" and "Get NPR+" left, but they weren't paint-dirty.
- Their text was painted at the old x (e.g. "Newsletters" at about 439 instead of 245), under the new items.

**Fix:**
- Remember the box geometry and text-run list each element's commands came from.
- If either changed, re-record the commands and damage both the old and the new area.

## Not fixed
- **BBC's grey block** under the menu is its top ad slot (`.eUnTEB{background-color:#f6f6f6;height:278px}` at ≥1008 px). The engine draws it as specified. Nova blocks the ad requests but doesn't hide empty ad slots; hiding them would be a new feature.
- **NPR's photos** sometimes take longer than 45 s to appear (seen with and without these fixes). Not investigated this round.

## Files Modified
| File | Change |
|------|--------|
| `src/browser/rendering/css5/cascade.ts` | `background` shorthand resets omitted longhands and handles CSS-wide keywords; no per-element UA `color-scheme` |
| `src/browser/js/interpreter.ts` | `jsDepth`; host-invoked `callFunction` starts a fresh time budget; async resumes count as running |
| `src/browser/rendering/paint-engine.ts` | `recordedGeometry`; moved or resized elements are re-recorded in `paintIncremental` |
| `tests/css5.test.ts` | "background shorthand resets the longhands it leaves out" |
| `tests/device-findings-137.test.ts` | "a page that declares no color-scheme keeps black text in dark mode, and inherits a declared one" |
| `tests/xss-mitigations.test.ts` | "a callback run later by the host gets its own time budget; an endless one still times out" |
| `tests/anonymous-flex-text-reflow-215.test.ts` | "text of a flex item moved by a sibling inserted before it is painted at its new place" |
| `doc/README.md`, `doc/analytics.html` | This doc registered |

## Files Created
| File | Purpose |
|------|--------|
| `doc/2026-12-20-nova-npr-bbc-tablet-fixes.md` | This change log |

## How it was found
- **Temporary logging on the tablet**, removed afterwards:
  - the computed styles of NPR's `button.toggle-caption`;
  - BBC's header subtree;
  - NPR's header items with their ancestors.
- **NPR's four stylesheets**, downloaded to find the rules involved.
- **A/B builds on the tablet** with and without the `color-scheme` change, two to four NPR loads each, counting timeouts.

## Test Results
Each new test, run with its source file reverted:
```
cascade.ts reverted        × background shorthand resets the longhands it leaves out
cascade.ts reverted        × a page that declares no color-scheme … (expected '#ffffff' to match black)
interpreter.ts reverted    × a callback run later by the host … (TimeoutError: Script execution timed out after 100ms)
paint-engine.ts reverted   × text of a flex item moved … (expected 724 to be 424)
```

## Device and suite
```
npx tsc --noEmit -p .   → 0 errors outside src/browser/service-worker/* (19 already there)
npx vitest run          → Test Files 392 passed (392); Tests 11708 passed (11708)   (machine idle)
```
Final debug APK on the OnePlus Pad (viewport 1070×658, dpr 2.25), each load after a force-stop:
| Site | Ready | Result |
|------|-------|--------|
| NPR, three loads, 75 s each | 22–24 s | 0 script timeouts on every load. Header in one row (NEWSLETTERS, SIGN IN, GET NPR+, DONATE). Photos drawn, each with NPR's circled "i" caption button (no stripes). |
| BBC News | 12.7 s | BBC logo, menu and search icons drawn. The grey ad slot remains (see Not fixed). |
| Google | 1.3 s | ALL and IMAGES on one row, Sign in visible (fixes from 2026-12-18 and 2026-12-20). |
| Wikipedia, Moon | 18.8 s | Infobox 320 px at the right, paragraph wraps beside it. |

**Still visible on NPR, not investigated:**
- The DONATE label sits high in its red button.
- The audio buttons ("3:46") have no play icon.
- One teaser thumbnail had not drawn at 75 s.
