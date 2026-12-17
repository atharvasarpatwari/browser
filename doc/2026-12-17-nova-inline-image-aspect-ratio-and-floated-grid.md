# BBC's lead card: inline images take their aspect ratio; a floated grid shrinks to its content

**Date:** 2026-12-17
**Session:** 2.17 round, "fix broken pages", on the emulator (the OnePlus Pad was not connected). Branch `claude/android-2.17`, cut from `origin/main` after PR #13 merged.
**Status:** Completed

---

## Summary
BBC News on a phone drew its lead headline on top of the lead photo, starting halfway across the line. Three engine bugs caused this, and all three are fixed, each with a test that fails without it:
1. Inline images ignored `aspect-ratio`, and also the loaded image's natural ratio.
2. A loaded image was re-laid out only if its box was 0 px.
3. A floated `display: grid` measured its width with `justify-content` applied.

## Root Causes

### 1. Inline images ignored their aspect ratio
**File:** `src/browser/rendering/layout-engine.ts` (`layoutInlineElement`)
**Problem:**
- BBC styles the photo `.jqvHMb img { aspect-ratio: 16/9 }`, and it is an inline `<img>`.
- The inline path gave an image without a height attribute one line's height (19 px).
- Only the block path read `aspect-ratio`, plus the natural-ratio fix from 2026-12-13.
- So the grid row holding the photo was 19 px tall. The photo was drawn 214 px tall when it loaded, and the headline in the next row was laid over it.

**Fix:**
- The ratio logic moved into one helper, `aspectRatioOf(node)`: CSS `aspect-ratio` (a leading or trailing `auto` is accepted), else a loaded image's natural ratio.
- The block path and the inline path both use it:
```ts
height: intrinsic.height ?? (REPLACED_TAGS.has(el.tagName.toLowerCase()) && this.aspectRatioOf(el) ? contentW / this.aspectRatioOf(el)! : lineHeight),
```

### 2. A load re-laid out only 0-px boxes
**File:** `src/browser/engine/page-renderer.ts` (`lazyLoader.onAnyLoad`)
**Problem:** The 2026-12-13 change re-laid out a loaded image only if its box was 0 px. A `ponytail:` note recorded that limit. An inline image laid out one line tall kept that height after it loaded.
**Fix:** Re-lay out when the box is 0 px, or when its width/height ratio differs from the image's by more than 2%:
```ts
if (event.type === 'load' && box && (box.width === 0 || box.height === 0 || (nw > 0 && nh > 0 && Math.abs(box.width / box.height - nw / nh) > 0.02))) {
  this.reflowController?.invalidateLayout(el);
}
```

### 3. A floated grid measured to the middle of the line
**File:** `src/browser/rendering/layout-engine.ts` (`layoutGridContainer`)
**Problem:**
- BBC's LIVE badge (`.dylRna`) is `float: left; display: grid; grid-template-columns: auto auto`, and it also gets `justify-content: center` from `.exlEHU`.
- A shrink-to-fit width is measured by laying the content out at the full width. The grid centred its tracks there, so its right edge (about half the line) became its width.
- So the headline's first lines started mid-screen.
- Flex containers already pack their items at the start while measuring.

**Fix:** Grid does the same:
```ts
justifyContent: this.measuringShrinkToFit ? 'start' : style.get('justify-content'),
```

## Found, not fixed
| Site | What | Note |
|------|------|------|
| npr.org | "Access Denied" (Akamai) | Only from the emulator's network. Not circumvented. |
| en.wikipedia.org/wiki/Moon | Stays on the loading placeholder after 75 s | Emulator is on a software GPU (`swiftshader_indirect`; it stalled on the default GPU) and very slow. Re-check on the tablet. |
| google.com | "ALL" and "IMAGES" header tabs stacked vertically, below the header line | Next candidate |

## Also fixed: analytics dashboard data
`doc/analytics.html` on main had a `DOCS` entry (2026-11-29-analytics-fallback-stats-sync.md) without its trailing comma, a leftover from a merge. That made `const DOCS = [...]` a syntax error, so the dashboard loaded no data. The comma was added in both checkouts, and the array parses again.

## Files Modified
| File | Change |
|------|--------|
| `src/browser/rendering/layout-engine.ts` | `aspectRatioOf()` helper used by block and inline layout; grid packs at start while measuring shrink-to-fit |
| `src/browser/engine/page-renderer.ts` | Loaded image re-laid out when its box's shape is not the image's |
| `tests/grid-layout-176.test.ts` | Inline image sized by width + `aspect-ratio`; floated grid with auto columns shrinks to content |
| `doc/analytics.html`, `doc/README.md` | Missing DOCS comma added; this doc registered |
| `tests/bing-scripts-221.test.ts` | Inline image laid out one line tall takes its own shape after load |

## Files Created
| File | Purpose |
|------|--------|
| `doc/2026-12-17-nova-inline-image-aspect-ratio-and-floated-grid.md` | This change log |

## Test Results
Each new test failed with its source reverted:
```
layout-engine.ts reverted:
  × inline image sized by width and aspect-ratio
  × an inline image laid out one line tall takes its own shape once it loads
page-renderer.ts reverted:
  × an inline image laid out one line tall takes its own shape once it loads
before the grid change:
  × floated grid with auto columns shrinks to its content
```
After:
```
npx vitest run tests/grid-layout-176.test.ts tests/bing-scripts-221.test.ts   → 43 passed, then 34 passed (grid file alone after case 3)
npx vitest run           → Test Files 392 passed (392); Tests 11700 passed (11700)
npx tsc --noEmit -p .    → 0 errors outside src/browser/service-worker/* (those 19 were already there)
```
Device (emulator NovaEmu, 412 px wide, debug APK built from this branch): BBC News draws its lead photo at its full 16:9 size, with the headline and summary below it. Before, the headline was laid over the photo. The LIVE card had left the page by the time of the re-check, so fix 3 is verified by its test only.
