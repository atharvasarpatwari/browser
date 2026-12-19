# Google's header tabs: flex items keep their right margin; right floats pack at the start while measuring

**Date:** 2026-12-18
**Session:** 2.17 "fix broken pages", item 1 of the approved plan (`C:\Users\athar\.claude\plans\replicated-tickling-ember.md`). Branch `claude/android-2.17`. Checked on the emulator, since the OnePlus Pad was not connected.
**Status:** Completed

---

## Summary
- **The symptom:** on google.com (phone width), the "ALL" and "IMAGES" tabs were stacked vertically below the header line. The apps grid was cut off at the right edge.
- **The cause:** two errors in shrink-to-fit measurement.
- **Now:** the tabs share one row, and the apps grid and "Sign in" are fully visible.

## Root Causes

### 1. A flex item's right margin was dropped when its container was measured
**File:** `src/browser/rendering/layout-engine.ts` (`contentExtent()`)
**Problem:**
- The tab strip `#SBmmZd { display: flex; flex-wrap: wrap }` holds `a { display: block; flex: 0 0 auto; margin-right: 8px }`.
- `contentExtent()` treated a `display: block` box with auto width as filling the line, so it counted the box's content plus padding but not its right margin.
- A flex item is sized to its content, as a grid item is, and grid items were already exempt.
- So the strip measured 92.43 px instead of 100.43 px, and "Images" wrapped under "All".

**Fix:**
```ts
&& !REPLACED_TAGS.has(node.tagName.toLowerCase()) && !['grid', 'inline-grid', 'flex', 'inline-flex'].includes(parentDisplay ?? '');
```

### 2. A right float made its container measure the whole available width
**File:** `src/browser/rendering/layout-engine.ts` (the float call site in `layoutBlockChildren`)
**Problem:**
- Google's account bar `#gb` is a block holding `.gb_oe { float: right }`.
- A shrink-to-fit width is measured by laying the content out at the full available width. The right float landed at the far edge, so the bar measured 412 px, the whole header.
- The tab strip (`flex-shrink: 1`) was then squeezed to its min-content width, one tab per line.
- Text alignment, flex and grid already pack at the start while measuring.

**Fix:** Right floats pack at the start too:
```ts
this.layoutFloatElement(childEl, this.measuringShrinkToFit ? 'left' : floatVal as 'left' | 'right', contentX, childY, availableWidth, parentFontSize, domTree);
```

### Checked and ruled out
- Google's scripts insert hidden `position: absolute/fixed` panels (370 px and 420 px wide) into `.gb_oe`.
- A test of a flex item holding a 370 px absolute child already passed without changes: out-of-flow boxes don't count toward the measured width. The test was dropped.

## How it was found
- **Offline:** the page as the app fetches it (`fetch()` through the app's bridge), rendered at 412 px. A temporary probe printed the header's boxes:
  - `#SBmmZd` was 92.4 px wide; the second tab was at y 48.
  - `#vLkmZd` was 412 px.
- **On the emulator:** temporary `[GDBG]`/`[GDBG2]` logging in `page-renderer.ts` dumped the account bar's boxes and styles, 15 s after load. It was removed afterwards, and the clean APK was reinstalled.
- **One unexplained run:** on the first emulator run of a build with both fixes, the tabs were still stacked (`.gb_oe` 412 px). On two later runs of the same fixes, `.gb_oe` was 153 px and the header was correct. I couldn't reproduce the bad run, so its cause is unconfirmed. Re-check on the tablet.

## Files Modified
| File | Change |
|------|--------|
| `src/browser/rendering/layout-engine.ts` | Flex items are exempt from "fills the line" in `contentExtent()`; right floats pack at the start while `measuringShrinkToFit` |
| `tests/grid-layout-176.test.ts` | "wrapping flex strip of block items with margins keeps them on one row"; "flex item holding a right float is as wide as the float" |
| `doc/README.md`, `doc/analytics.html` | This doc registered |

## Files Created
| File | Purpose |
|------|--------|
| `doc/2026-12-18-nova-google-header-tabs.md` | This change log |

## Test Results
With `layout-engine.ts` reverted:
```
× wrapping flex strip of block items with margins keeps them on one row
× flex item holding a right float is as wide as the float
Tests  2 failed | 34 passed (36)
```
With the fixes:
```
npx vitest run tests/grid-layout-176.test.ts   → Tests 36 passed (36)
npx vitest run (machine idle)                  → Test Files 392 passed (392); Tests 11702 passed (11702)
npx tsc --noEmit -p .                          → 0 errors outside src/browser/service-worker/* (19 already there)
```
A full run made while the emulator and Gradle were busy had two timing failures, each running 455–501 s (search-performance p95, selectors nth-child). That run started fewer files than usual. The idle re-run above passed everything.

Device: emulator NovaEmu (412 px, software GPU). Google loaded twice, ready in 14.7 s and 16.6 s. Both times the header showed hamburger, ALL, IMAGES, apps grid and Sign in on one line.
