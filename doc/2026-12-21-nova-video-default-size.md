# Video and Canvas Default Size; Percentage Widths on Replaced Elements

**Date:** 2026-12-21
**Session:** Follow-up from the CNN fix (`2026-12-20-nova-cnn-blank-top.md`, "Bare `<video>` size"): give `<video>` Chrome's default object size.
**Status:** Completed offline. Not checked on the OnePlus Pad (not reachable from this cloud session).

---

## Summary
A `<video>` with no size was 600 × 24 in Nova (page-wide, one line tall). In Chrome it is 300 × 150. `<video>` and `<canvas>` now have the 300 × 150 default object size and its 2:1 ratio. A canvas takes its ratio from its own width/height attributes.

Fixing this showed that a replaced element with a percentage width kept its intrinsic size in two layout paths. Those are fixed too: `width: 100%` on a video, canvas or unloaded `<img>` now fills its container, and the height follows the ratio.

## Root Causes

### 1. No default object size for video and canvas
**File:** `src/browser/rendering/layout-engine.ts` (`resolveIntrinsicSize`, `aspectRatioOf`, new `canvasSize`)
**Problem:** `resolveIntrinsicSize` read only width/height attributes and CSS lengths. A bare `<video>` had no intrinsic size, so its inline box was as wide as the line and one line tall.
**Fix:** HTML §15.4.1 (video: 300 × 150 until its metadata loads) and §4.12.5 (canvas: its attributes, else 300 × 150).
- Video: the ratio is 2:1. Its width/height attributes only set the box size, so `<video width="600">` is 600 × 300.
- Canvas: the ratio comes from its bitmap size, so `<canvas width=100 height=100 style="width:50px">` is 50 × 50.
- For both, a CSS length on one side sets the other by the ratio.

### 2. An inline replaced element ignored a percentage width
**File:** `src/browser/rendering/layout-engine.ts` (`layoutInlineElement`)
**Problem:** `resolveIntrinsicSize` skips percentages (it doesn't know the containing width). The inline path used its result as is, so a default `display: inline` video or unloaded image with `width: 100%` kept 300 × 150. The inline-block path already resolved percentages.
**Fix:** CSS 2.2 §10.3.2 / §10.6.2. In the inline path, a percentage width on a replaced element is that share of the line's width (box-sizing aware). An auto or percentage height follows the ratio: `aspect-ratio`, else the natural ratio, else the intrinsic size.

### 3. A replaced item in a column took its height from its intrinsic width
**Files:** `src/browser/rendering/layout-engine.ts` (block height in `layoutNode`, column flex basis, new `replacedRatio`)
**Problem:** A column measures each auto-basis item in shrink-to-fit mode, where percentage widths count as cyclic. A `width: 100%` video in a 442 px column was measured at its 300 px intrinsic width (150 tall), and the 150 px basis stuck after the width was stretched to 442 px. The block path also used the intrinsic height even when a percentage width changed the used width.
**Fix:**
- In a column, a replaced item with a percentage width gets the basis `(pct × column width) / ratio`, plus vertical padding and border.
- In the block path, a replaced element with a percentage width and an auto height gets `used content width / ratio`.

## Not Fixed
- **Stretched replaced items:** a video with an auto width in a column (default `align-items: stretch`) stays 300 × 150. Chrome stretches it to the column's width and sizes its height by the ratio.
- **No video painting:** Nova's engine still draws no video. CNN's lead clip, which had no height after the CNN fix, is now 442 × 221 as in Chrome, and that box is blank. Since 2026-12-22 a video shows its poster and plays on a tap: `2026-12-22-nova-tap-to-play-video.md`.

## Files Modified
| File | Change |
|------|--------|
| `src/browser/rendering/layout-engine.ts` | Video/canvas default object size and ratio; percentage widths on inline replaced elements; block and column-basis heights follow the ratio at a percentage width |
| `doc/2026-12-20-nova-cnn-blank-top.md` | Note that CNN's lead video is now 442 × 221 |
| `doc/README.md`, `doc/analytics.html` | This doc registered |

## Files Created
| File | Purpose |
|------|--------|
| `tests/video-default-size-239.test.ts` | 13 cases with Chrome's sizes: bare video and canvas, attributes, CSS height, `width: 100%` in a block, flex row and column, canvas ratio, unloaded img |
| `doc/2026-12-21-nova-video-default-size.md` | This change log |

## Test Results
Before the fix (source stashed, test kept):
```
× bare video is 300x150 · × bare video in a line · × video width attribute keeps the 2:1 ratio · × video CSS height sets the width by ratio
× video width:100% in a block · × in a flex row · × in an auto column (CNN lead video) · × bare canvas is 300x150 · × canvas width:100%
× unloaded img width:100% follows its attributes · × unloaded img width:100% in a column
Tests  11 failed | 2 passed (13)
```
After:
```
npx vitest run tests/video-default-size-239.test.ts  → 13 passed
npx tsc --noEmit -p .  → 0 errors
npx vitest run  → Test Files 394 passed (394); Tests 11747 passed (11747)
```

## Verification
- A throwaway probe rendered each case through `PageRenderer` at 600 px. Sizes before → after: bare video 600×24 → 300×150; `width:100%` video in a 442 px block 442×24 → 442×221; in a column 442×442 (before the CNN fix) → 442×221; unloaded `<img width=300 height=150 style="width:100%">` 300×150 → 442×221.
- Expected sizes are Chrome's default-sizing results for these cases. They were not measured in a browser here.
