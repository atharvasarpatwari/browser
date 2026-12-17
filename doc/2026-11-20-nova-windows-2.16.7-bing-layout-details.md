# Nova for Windows 2.16.7: Bing's Remaining Layout Details (Search Box, Seam, Menu, Logo)

**Date:** 2026-11-20
**Session:** "fix the remaining bing issues too" (follows `2026-11-20-nova-windows-2.16.6-bing-logo-and-image-of-the-day.md`)
**Status:** Completed. 2.16.7 built, installed on this PC (2.16.6 removed) and tested.

---

## Summary
Four engine layout/paint bugs left visible marks on Bing. All four are fixed, and each one applies to every site:
- The search box sat left of centre.
- A seam crossed the picture.
- The "…" menu item wrapped to a second line.
- The logo sat lower than the menu.

They were found by rendering Bing's full page (the 59 KB page with its three inline stylesheets) at the installed app's content size, 1280×691, and reading the boxes.

## Root Causes
### 1. Search box off centre: `max-width` did not cap a positioned box's width
**File:** `src/browser/rendering/layout-engine.ts` (`layoutSinglePositioned`)
**Problem:**
- Bing's container is `position: fixed; left: 0; right: 0; margin: 0 auto; width: fit-content; max-width: 975px`.
- Its content measured 1023 px, and `max-width` was never applied to positioned boxes. So it was centred as a 1023 px box at x = 129.
- The 975 px form inside started 24 px left of centre.

**Fix:** `min-width`/`max-width` cap the width found for a positioned box, as they already did in the flow. A box stretched between `left` and `right` is excluded, since `resolveOutOfFlow` sizes it. The container is now 975 px at x = 153, which is (1280 − 975) / 2.

### 2. The seam, part 1: a positioned box's percentage height was of the containing block's width
**File:** `src/browser/rendering/layout-engine.ts`
**Problem:**
- Bing's corner shades (`.shaders .topLeft/.topRight { position:absolute; height:28% }`) sit inside a 691 px layer within the 240 px top band.
- `height: 28%` resolved against the width (1280), giving 358 px instead of 193.
- So the shades reached the band's clipped bottom edge and drew a line across the picture.

**Fix:** a percentage height is of the containing block's height, or the viewport's when there is no containing block (CSS 2.2 §10.5).

### 3. The seam, part 2: `to <corner>` gradients used fixed 45° angles
**File:** `src/browser/rendering/css-gradients.ts`
**Problem:**
- `to bottom left` was always 225°. CSS Images 3 §3.1.1 makes the gradient line perpendicular to the line through the two neighbouring corners, so its angle depends on the box.
- On Bing's 1280×193 shades, `linear-gradient(to bottom left, rgba(0,0,0,.5) -20%, transparent 30%)` should be fully transparent along the whole bottom edge.
- With 225° the shades were still dark there (alpha 0.28 at the bottom-right corner), so a softer edge remained after fix 2.

**Fix:**
- The parser records the corner (`corner: {x, y}`).
- The gradient is evaluated at `atan2(x·h, −y·w)` for the box's size.
- Squares are unchanged (45° steps).

### 4. "…" on a second line: inline blocks wrapped under `white-space: nowrap`
**Files:** `src/browser/rendering/formatting/inline-context.ts`, `src/browser/rendering/layout-engine.ts`
**Problem:**
- `addBox` started a new line whenever an inline-level box did not fit, whatever the `white-space`. Text runs already honoured `nowrap`.
- Bing's menu items are `display: inline-block` in a `white-space: nowrap` list.
- With the app's real font metrics the row came out a little wider than the list's measured width, and "…" dropped to a second line. Offline, with fallback metrics, it fit.

**Fix:** `addBox(box, noWrap)`. Where the parent's `white-space` is `nowrap` or `pre`, the line overflows instead of wrapping.

### 5. The logo sat low: a positioned `<svg>` grew to its shapes laid out as text
**File:** `src/browser/rendering/layout-engine.ts`
**Problem:** Bing's logo `<svg style="position:absolute; height:24px">` got a 39 px box: the line height of its `<g>`/`<path>` children laid out as inline content. It was drawn centred in that box, 7.5 px lower than the menu text.
**Fix:** a positioned `<svg>` keeps its specified height. Its shapes are drawn as its image and never stretch it.

## Not changed (recorded)
- An intermittent `expression is not a function` from one of Bing's scripts was seen once, in one of three live loads. It has no visible effect.
- IndexedDB `open()` never answers, and `img.decode()` is missing. Bing falls back for both.

## Files Modified
| File | Change |
|------|--------|
| `src/browser/rendering/layout-engine.ts` | `min/max-width` on positioned boxes; percentage `height` of the containing block's height; positioned `<svg>` keeps its height; `noWrap` passed for inline-level boxes |
| `src/browser/rendering/formatting/inline-context.ts` | `addBox(box, noWrap)`: no wrap where `white-space` forbids it |
| `src/browser/rendering/css-gradients.ts` | `to <corner>` angle from the box size |
| `tests/windows-chrome-221.test.ts` | 6 cases: fit-content capped by max-width and centred; 28 % height of a 691 px block = 193; `nowrap` inline blocks on one line; positioned svg 24 px; corner gradient transparent along a wide box's bottom edge, square unchanged |
| `package.json` | 2.16.6 → 2.16.7 |

## Files Created
| File | Purpose |
|------|--------|
| `doc/2026-11-20-nova-windows-2.16.7-bing-layout-details.md` | this change log |
| `Nova Browser Setup 2.16.7.exe` (worktree root, untracked) | the installer |

## Test Results
```
npx tsc --noEmit -p .                            -> exit 0
npx vitest run tests/windows-chrome-221.test.ts  -> 15 passed
  layout-engine.ts + inline-context.ts at HEAD   -> the 3 layout cases fail (max-width, % height, nowrap)
  css-gradients.ts at HEAD                       -> the wide-box corner case fails (alpha 0.28 at the bottom-right)
  svg rule removed                               -> the positioned-svg case fails
gradient tests (example-domain-render, paint-pixels-169, render-paint-enhanced, …) -> 6 files, 196 passed
npx vitest run                                   -> Test Files 361 passed (361); Tests 11602 passed (11602)

Offline, Bing's full page at 1280x691:
  search box container 1023 px at x 129 -> 975 px at x 153; .shaders .topLeft/.topRight 358 -> 193 px tall;
  svg#bLogo 24x39 -> 24x24
Installed 2.16.7 (Playwright, fresh profile): bing.com with the picture seamless, the search box centred,
  "…" on the menu row, the logo level with the menu; the window/new tab/Nova Search/full width/YouTube
  compatibility/download checks unchanged.
```
