# Page Height Counts What Sticks Out of html and body

**Date:** 2026-12-22
**Session:** Pages with `html, body { height: 100% }` could not be scrolled at a phone's width (every Wikipedia article)
**Status:** Completed

---

## Summary
The page height came from the boxes of `<html>` and `<body>` alone. Wikipedia's phone skin holds both at one viewport, so its articles had nothing to scroll. The height is now the scrollable overflow (CSS Overflow 3 §2.2): whatever sticks out of the two boxes counts, except what could never be scrolled into view. Only `measureDocumentHeight()` changed.

Found in `2026-12-22-nova-tap-to-play-video.md`, "Found, Not Fixed".

## Root Causes
### 1. Content outside the html and body boxes did not count
**File:** `src/browser/rendering/paint-engine.ts`, `measureDocumentHeight()`
**Problem:** Only two boxes were looked at:
```ts
for (const el of [document.htmlElement, document.bodyElement]) {
  const box = el?.layoutBox;
  if (box) bottom = Math.max(bottom, box.y + box.height);
}
```
The full trigger is `height: 100%` on both **and** an `overflow-y` other than `visible` on body. Wikipedia's Minerva skin has `body { overflow-y: scroll }`. Without it the layout engine lets the box grow with its content, which is why other pages with `height: 100%` did scroll. The width does not matter (800 and 1280 px fail too); phones are hit because they are sent that skin.

**Fix:** Walk the laid-out elements and take the lowest edge. Each element is handed `limit`, how far down the clipping boxes around it let it show:
```ts
const visit = (el: DomElement, limit: number): void => {
  if (display === 'none' || (position === 'fixed' && !findContainingBlock(el, 'fixed'))) return;
  if (position === 'absolute' || position === 'fixed') { // only the boxes that contain it clip it
    const clip = clipFromAncestors(el);
    limit = clip ? clip.y + clip.h : Infinity;
  }
  const own = overflowClipRect(el);
  // … end = the lower edge of the box, or of bare text below it
  end = Math.min(end, limit);
  if (end > bottom && /* visible, not left of the page, not a table row */) bottom = end;
  if (own) limit = Math.min(limit, own.y + own.h);
  for (const child of boxChildren(el)) if (child.nodeType === 'element') visit(child as DomElement, limit);
};
```

| Box | Counts |
|-----|--------|
| Clipped by an ancestor's `overflow` (hidden, auto, scroll) or by `clip: rect()` | As far as the clip |
| Absolute, and its containing block is outside the clipping box | In full |
| Anything, with `overflow: hidden` on html or body (a dialog is open) | Nothing past the two boxes, so the page stays locked |
| `position: fixed`, and everything in it | No, unless a transformed ancestor contains it |
| `display: none` (such subtrees keep the boxes of their last layout) | No |
| `visibility: hidden` | No, but a visible child does |
| Entirely left of the page (a closed slide-in menu), or without width or height | No |
| Table rows and row groups | No, their cells do |

Table rows are left out because table layout places only the cells. A responsive table (`tr { display: block }` in portrait) therefore keeps its old row boxes when the phone is turned; 20 rows would have added about 2,500 px of blank page.

**Cost:** at most 5.6% of a paint on the saved pages. With 20,000 elements the median is 14 ms, and 8 ms when they sit in an inner scroller. Looking up the clip for each element instead of handing down `limit` took 51 ms there.

## Page Heights Before and After
13 saved pages from `tests/`, each at 412×781, 800×1280 and 1280×800. 33 of the 39 heights are identical. The 6 that changed are the pages that could not be scrolled:

| Page | Size | Before | After |
|------|------|--------|-------|
| wikipedia-article-2026 | 412×781 | 781 | 1847.5 |
| | 800×1280 | 1280 | 1674.8 |
| | 1280×800 | 800 | 1410.6 |
| wikipedia-results-2026 | 412×781 | 781 | 3967.1 |
| | 800×1280 | 1280 | 2989.1 |
| | 1280×800 | 800 | 2444.0 |

Unchanged: wikipedia-search (fits the screen), example-com, example-domain, hn, httpbin-form, httpforever, iana, iana-home, mdn-html, pydoc-tutorial, w3c-home. The saved article is shorter than the live one because its sections are collapsed.

## Known Limits
- While a dialog locks a page whose height is pinned, a page that was scrolled shows its top: the position is limited to the page height, which is one screen then. When the lock ends, the page is back where it was. A browser keeps the position in view.
- `overflow: hidden` on html or body does not stop the scrolling of a page whose height is not pinned. That was so before.
- App shells (`html { overflow: hidden }` and a body or box that scrolls inside itself) still cannot be scrolled: Nova has no scrolling inside boxes.

## Files Modified
| File | Change |
|------|--------|
| `src/browser/rendering/paint-engine.ts` | `measureDocumentHeight()` returns the scrollable overflow |
| `tests/page-scroll-engine.test.ts` | 19 new cases |
| `doc/2026-12-22-nova-tap-to-play-video.md` | Its finding is marked as fixed |
| `doc/README.md` | Indexed this log |
| `doc/analytics.html` | This log's DOCS entry; fallback stats |

## Files Created
| File | Purpose |
|------|---------|
| `doc/2026-12-22-page-height-scrollable-overflow.md` | This change log |

## Test Results
```
npx tsc --noEmit -p .                                  → exit 0
npx vitest run --shard=1/8 (… 8/8) --maxWorkers=1      → 395 files passed; 12062 passed | 87 expected fail (12149)
```
On the change rebased onto `main` (be9c1e6), in 8 parts. The first pass ran at low priority on a busy computer, and parts 2, 4 and 6 were not clean:

- `device-findings-137`: rasterizing a frame took 4.3 s, the limit is 2.5 s. The page height is already calculated at that point.
- `media`: a flag checked 100 ms after an append was not set yet. The test does not load the paint code.
- `text-paint-fit`: its worker process did not start in time, so its 5 tests did not run.

Run again in full on the idle computer, the three parts passed (part 2 in 153 s instead of 452 s).

## Verification Steps
- The new cases against `main`'s `paint-engine.ts`: 16 of 19 fail, with the reported symptom (`max: 0`; the Wikipedia article 781 px). The two scroll locks and the turned table pass there too: they guard what already worked.
- Every condition in the function removed in turn (14 variants): each one makes a new case fail.
- The small test pages in Chromium give the expected heights, except where the task asks for something else: Chromium also counts `visibility: hidden` boxes and text cut to nothing by `clip: rect(0,0,0,0)`. With `overflow: hidden` on body it reports the full height, but does not scroll either.
- A script that locks a page scrolled to 500 px and unlocks it a second later: position 0 while locked, 500 after.
- Not checked on a phone or tablet.
