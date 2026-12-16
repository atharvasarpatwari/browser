# Images with no size until they load: observed, loaded, and sized by their natural ratio

**Date:** 2026-12-13
**Session:** Finish fixing NPR's blank photos on the OnePlus Pad (follow-up to 2026-12-12-nova-images-set-after-load-and-npr-dom-apis.md)
**Status:** Completed

---

## Summary
NPR's photos are `<img loading="lazy" style="width:100%">` with no height attribute, so they lay out 0 px tall until they load. Three engine bugs kept such an image from showing: the IntersectionObserver never counted it as visible, layout ignored the loaded image's natural aspect ratio, and a load did not trigger a re-layout. All three are fixed and each has a test that fails without its fix. On the OnePlus Pad, NPR's logo, lead photo and story photos now draw.

## Root Causes

### 1. A zero-area target never intersected
**File:** `src/browser/rendering/intersection-observer.ts`
**Problem:** `intersectionRatio = area(intersection) / area(target)`, so a 0 px tall target always got ratio 0 and was never visible. Lazy images 0 px tall were never loaded.
**Fix:** As the spec requires (edge-inclusive), a zero-area target that touches the root has ratio 1. A target with no layout box (`display: none`) never intersects.
```ts
const touches = !!target.layoutBox && targetRect.x <= expandedRoot.x + expandedRoot.width && /* … */;
const intersectionRatio = targetArea > 0 ? rectArea(intersection) / targetArea : touches ? 1 : 0;
```

### 2. Layout ignored a loaded image's natural aspect ratio
**File:** `src/browser/rendering/layout-engine.ts` (block layout, where `aspect-ratio` is parsed)
**Problem:** Only CSS `aspect-ratio` or width/height attributes gave an auto height. An image sized only by `width` stayed 0 px tall after it decoded.
**Fix:**
```ts
if (aspectRatio == null && node.tagName.toLowerCase() === 'img' && node.loadingState === 'loaded'
  && (node.naturalWidth ?? 0) > 0 && (node.naturalHeight ?? 0) > 0) aspectRatio = node.naturalWidth! / node.naturalHeight!;
```

### 3. A load only repainted
**File:** `src/browser/engine/page-renderer.ts` (`lazyLoader.onAnyLoad`)
**Problem:** A finished load called only `invalidatePaint`, so a 0-px box was repainted at 0 px.
**Fix:** A load into a zero-width or zero-height box also calls `invalidateLayout(el)`. A box that already has a size keeps it (a `ponytail:` note marks that limit).

## Device check
APK installed on the OnePlus Pad and NPR loaded. Temporary logging (removed) showed each story photo loaded (300×169 or 300×300) and laid out at its ratio inside its `.imagewrap` (344×194, 99×99, 160×90). The screenshot shows the NPR logo, the lead photo and the teaser photos. An earlier blank screenshot this session came from a build raced by a second install.

Still open, not investigated:
- A small striped tile (NPR's audio/play badge) draws over each photo's corner.
- One earlier load showed serif words run together (probably the web font arriving after layout). It did not happen on the final load.

## Files Modified
| File | Change |
|------|--------|
| `src/browser/rendering/intersection-observer.ts` | Zero-area target touching the root intersects (ratio 1) |
| `src/browser/rendering/layout-engine.ts` | Loaded `<img>` uses its natural aspect ratio for an auto height |
| `src/browser/engine/page-renderer.ts` | Load into a zero-sized box re-lays it out |
| `tests/lazy-loading.test.ts` | Zero-area target on screen intersects; off screen or with no box does not |
| `tests/bing-scripts-221.test.ts` | Block image laid out 0 px tall is 30 px tall after its 1×1 image loads at `width: 30px` |

## Files Created
| File | Purpose |
|------|--------|
| `doc/2026-12-13-nova-zero-height-images-load-and-size.md` | This change log |

## Test Results
Each new test was checked against its source reverted:
```
npx vitest run tests/lazy-loading.test.ts   (intersection-observer.ts reverted)
AssertionError: expected { on: false, off: false, none: false } to deeply equal { on: true, off: false, none: false }

npx vitest run tests/bing-scripts-221.test.ts   (layout-engine.ts reverted, or page-renderer.ts reverted)
AssertionError: expected 'before:0;h:0;' to be 'before:0;h:30;'

npx vitest run tests/bing-scripts-221.test.ts tests/lazy-loading.test.ts tests/letter-spacing-glyph-positions-216.test.ts
      Tests  56 passed (56)

npx vitest run
 Test Files  1 failed | 381 passed (382)
      Tests  1 failed | 11613 passed (11614)
 FAIL tests/bytecode-vm.test.ts > recursive fibonacci(20) within timeout   (timing under full-suite load)
npx vitest run tests/bytecode-vm.test.ts
      Tests  141 passed (141)

npx tsc --noEmit -p .   → 19 errors, all in src/browser/service-worker/* (already there; none in changed files)
```
Device: NPR's photos draw on the OnePlus Pad (see Device check).
