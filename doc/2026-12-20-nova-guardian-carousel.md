# The Guardian's Highlights Carousel: fr Columns Keep Their Content Width

**Date:** 2026-12-20
**Session:** Fix the Guardian carousel headlines (cut off at the card edges on the tablet)
**Status:** Completed

---

## Summary
The Guardian's highlights carousel at the top of the front page is a grid of 300 px cards. Nova squeezed its `1fr` columns to about 170 px, so the cards overlapped and each card covered the end of the headline before it ("Why Christmas carc…"). A bare `fr` column now keeps at least its item's min-content width, as in Chrome, so the row overflows and scrolls. `minmax(0, 1fr)` columns can still shrink below their content.

## Root Causes
### 1. A bare `fr` column could be narrower than its content
**File:** `src/browser/rendering/formatting/grid-context.ts`
**Problem:** The highlights list is `display: grid; grid-template-columns: repeat(6, 1fr); overflow-x: auto`, and each card is `width: 300px` (≥ 980 px). In CSS, `1fr` means `minmax(auto, 1fr)`: a column is never narrower than its item's min-content. Nova split the 1133 px row six ways (≈ 170 px per column) without that floor. The 300 px cards overflowed their columns, each later card painted over the previous one's headline, and the round photo was pushed out of view. Separately, `simplifyTrack` turned `minmax(0, 1fr)` into plain `1fr`, so the two forms couldn't be told apart.
**Fix:**
- `simplifyTrack` keeps a definite minimum: `minmax(0,1fr)` stays `minmax(0,1fr)`, and its minimum becomes the track's base size.
- The new `flexOf(def)` reads the flex factor of either form. It replaces `endsWith('fr')` and `parseFloat(def)` in the sizing code.
- In `sizeAxis`, a single-span item in a bare fr column (width axis) raises the column's base size to the item's min-content contribution. A scroll container's contribution is 0. The existing fr loop then freezes columns that are too small for their share.
```ts
} else if (isFr(t)) {
  const st = it.element.computedStyle;
  const scrolls = !['visible', 'clip', undefined].includes(st?.get('overflow-x') ?? st?.get('overflow'));
  if (axis === 'width' && !t.def.startsWith('minmax') && !scrolls) {
    const raw = st?.get('width');
    const min = raw && /^[\d.]+(px|r?em)$/.test(raw) ? contribution(it) : this.options.measureMinWidth?.(it) ?? 0;
    t.baseSize = Math.max(t.baseSize, min);
  }
}
```
**File:** `src/browser/rendering/layout-engine.ts`
- A new grid option, `measureMinWidth`, measures an item laid out in 1 px (`measureContentWidth(el, 1, …, uncapped)`) plus its padding, border and margins. Table cells already measure their min-content this way.

## Files Modified
| File | Change |
|------|--------|
| `src/browser/rendering/formatting/grid-context.ts` | `flexOf`; `minmax(<length>, fr)` kept as is; bare fr columns get a min-content floor; `measureMinWidth` option |
| `src/browser/rendering/layout-engine.ts` | `measureMinWidth` for grid items |
| `tests/grid-layout-176.test.ts` | 2 cases: a bare `1fr` column keeps a 300 px item's width; a `minmax(0,1fr)` column doesn't |
| `tests/css-layout-165.test.ts` | Track-list expectations: `minmax(0, 1fr)` now expands to `minmax(0,1fr)`, not `1fr` |

## Files Created
| File | Purpose |
|------|--------|
| `doc/2026-12-20-nova-guardian-carousel.md` | This change log |

## Test Results
```
npx vitest run tests/grid-layout-176.test.ts   (fix reverted)
 × 1fr column is never narrower than its content
 Tests  1 failed | 46 passed (47)

npx vitest run tests/grid-layout-176.test.ts
 Tests  47 passed (47)

npx tsc --noEmit -p .        → 0 errors outside src/browser/service-worker
npx vitest run
 Test Files  392 passed (392)
      Tests  11730 passed (11730)
```
The first full run failed one case in `tests/css-layout-165.test.ts`: it pinned the old flattening of `minmax(0, 1fr)` to `1fr`. That flattening is exactly what this change keeps apart, so I updated the expectation.

## Verification
- Built the debug APK (`npx vite build && node android/scripts/copy-web.mjs && gradlew :app:assembleDebug`), installed it on the OnePlus Pad (`install -r`) and loaded theguardian.com/international.
- Before: six overlapping cards about 170 px wide, headlines cut off ("Calls for South Kore…").
- After: three full 300 px cards per screen. Each headline wraps whole, the photo sits at the right, and the arrow scrolls the row. Ready in 28.6 s (29.5 s before).
- An early load attempt hit a DNS failure on the tablet's network. The Pad reached IPs but couldn't resolve names; it recovered on its own without any setting changes.

## Not fixed (separate issues)
- The photos are square. Chrome draws them round (`border-radius: 100%` on the `<picture>`, whose image is absolutely positioned inside it).
- After the Guardian's scripts start, the top bar shows "Print subscriptions" twice and a plain blue "Sign in". The hydrated island appends a second top-bar copy whose styles never arrive. The page saved from the previous build already had both copies, so this change didn't cause it.
