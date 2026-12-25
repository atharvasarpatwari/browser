# Images Without a Size of Their Own

**Date:** 2026-12-23
**Session:** Follow-up to [floated images](2026-12-22-nova-floated-replaced-elements.md): "Fix unsized images first".
**Status:** Completed. Checked in the app in a desktop browser, not on the OnePlus Pad or the emulator.

---

## Summary
An `<img>` with no width or height is as big as its picture. Nova stretched it to the whole line, or made it 0 px wide as a flex item or an inline-block. A positioned image, icon or video with no CSS height was 0 px tall, even with `width` and `height` attributes. All of them now get their size from one function.

| A loaded 120 × 80 picture, on a 600 px page | Before | Now | Chrome |
|---|---|---|---|
| in text, as a block, in a grid | 600 × 400 | 120 × 80 | 120 × 80 |
| as an inline-block | 0 × 0 | 120 × 80 | 120 × 80 |
| in a flex row | 0 × 20 | 120 × 80 | 120 × 80 |
| `max-width: 60px` in text | 600 × 400 | 60 × 40 | 60 × 40 |
| only `height="40"` | 600 × 40 | 60 × 40 | 60 × 40 |
| `position: absolute; width: 100%` in a 400 px box | 400 × 0 | 400 × 267 | 400 × 267 |
| 1200 × 800 with attributes, `max-width: 100%; height: auto` | 1200 × 800 | 600 × 400 | 600 × 400 |
| an `<iframe>` or `<svg>` with no size, in text | 600 × 24 | 300 × 150 | 300 × 150 |

**One deliberate difference:** a picture with no size of its own that is wider than the screen shrinks to fit. A browser lets it run off the right edge and scrolls sideways. Nova can't scroll sideways, so the rest of the picture could never be seen. A size given by the page is kept.

## Root Causes

### 1. Every kind of layout had its own guess
**File:** `src/browser/rendering/layout-engine.ts`
**Problem:** Blocks, text lines, inline-blocks, flex items, grid items, floats, positioned boxes and shrink-to-fit widths each worked out a replaced element's size in their own way. None used a loaded picture's own size, and most ignored `min-` and `max-width`.
**Fix:** `replacedSize()` (it replaces yesterday's `ownSize()`) holds the rules once, and all eight ask it: CSS, else the attributes, else the picture's own size, else 300 × 150. A missing side follows the ratio, and `min-`/`max-` sizes keep it (CSS 2.2 §10.3.2, §10.4, §10.6.2).
```ts
const own = MEASURED_AS_REPLACED.has(tag) ? this.replacedSize(el, availableWidth, fontSize) : null;
// …
if (own) borderWidthBox = own.width;   // and own.height for the content height
```
A stretched flex or grid item's size counts as given (Flexbox §9.8). A percentage of something that isn't known yet counts as auto, or lets the box shrink to nothing while its container is being measured (CSS Sizing §5.2.2). The copies of these rules in the inline, block and flex code are gone.

### 2. A positioned one took its height from its children
**File:** `src/browser/rendering/layout-engine.ts` (`layoutSinglePositioned`, `percentHeightBase`), `src/browser/rendering/positioning.ts`
**Problem:** An image has no children, so it was 0 px tall. With `inset: 0` it was stretched to the box instead.
**Fix:** It uses `replacedSize()`, and `resolveOutOfFlow(…, sized)` places a sized box without stretching it (§10.3.8). A percentage height is of its containing block's padding box.

### 3. `width="100%"` was ignored
**File:** `src/browser/rendering/css5/cascade.ts` (`presentationalHints`)
**Problem:** It looked right only because an image with no size filled the line anyway.
**Fix:** Percentages in the `width` and `height` attributes of `img`, `video`, `iframe`, `embed` and `object` are now CSS sizes (HTML §15.4.3).

### 4. A size Nova can't compute became 0
**File:** `src/browser/rendering/layout-engine.ts` (new `lengthOrNull`)
**Problem:** Wikipedia writes `width: round(250px * 1,10px)`. Nova doesn't know `round()` and read it as 0.
**Fix:** Such a value counts as "not set", so the attribute decides.
```ts
return n !== 0 || parseFloat(value) === 0 || (base === 0 && value.endsWith('%')) ? n : null;
```

### 5. Percentages counted as unknown where the width was known
**File:** `src/browser/rendering/layout-engine.ts` (`measureLayout`, `layoutGrid`)
**Problem:** Flex columns and grid rows measure an item's height at a known width, but `width: 100%` was treated as auto there. In a grid, the percentage was also taken of the whole grid instead of the item's column.
**Fix:** `measureLayout(…, false)` when only the height is read. A grid item's percentage width is resolved against its area (CSS Grid §6.1).

### 6. A picture swapped in later kept the first one's size
**File:** `src/browser/engine/page-renderer.ts` (`onAnyLoad`)
**Problem:** After a load, the page was laid out again only if the box had another shape than the picture. A 1 × 1 stand-in replaced by a square photo has the same shape.
**Fix:** An image without a size is always laid out again when it loads.

### 7. A picture that arrived early was never laid out again
**File:** `src/browser/engine/page-renderer.ts` (`render`)
**Problem:** While a page waits for its iframes, icons and CSS pictures it has no redraw controller, so `this.reflowController?.invalidateLayout(el)` did nothing. A picture that loaded in that time kept the box it had before: 0 × 0 without a size of its own, 0 px tall for NPR's `width: 100%` photos. The Pad test of 2.18 lists this as the cause of its bug 4, "NPR's photos can stay missing".
**Fix:** These pictures are remembered and laid out as soon as the controller exists.
```ts
if (this.reflowController) this.reflowController.invalidateLayout(el); else early.push(el);
// … after initReflowController(doc):
for (const el of early) this.reflowController?.invalidateLayout(el);
```

### 8. An SVG file can have a shape without a size
**File:** `src/browser/image/decoder.ts`, `src/browser/rendering/lazy-loader.ts`, `src/browser/rendering/dom-tree.ts`
**Problem:** An SVG with only a `viewBox` fills the room it has, in every browser. Nova saw 300 × 150. The SVG is also drawn at its box's size, and that is now 0 × 0 until it has loaded.
**Fix:** The decoder reports `ratioOnly`, and gets the `room` the picture can take, to draw it sharply.

## Compared With Real Browsers
The same markup was measured in Chromium 149 and Firefox 151 (Playwright) and in Nova's test renderer, on a 600 px page.

| What was compared | Cases | Match Chrome before | Match Chrome now |
|---|---|---|---|
| Size of images in text, blocks, flex, grids, tables (within 1 px) | 209 | 70 | 199 |
| Size of positioned ones, `calc()` and odd values (within 1 px) | 109 | 18 | 106 |
| Size of the 96 elements of the floats session, in the flow | 96 | 32 | 69 |
| Box after the image (within 8 px) | 99 | 58 | 85 |

The 13 of the first 318 that still differ:
- 4 are pictures wider than the page, and 3 have such a picture beside other items, which changes how they share the row. This is the deliberate difference above.
- 3 are missing pictures. A browser draws a 16 px icon or the `alt` text there; Nova draws nothing.
- A positioned `width: 100%` video without attributes is 400 × 200, as in Firefox. Chrome gives it 150 px until its metadata loads.
- An image with `width` and `height: 100%` inside a box pinned with `inset: 0` is 400 × 267, not 400 × 300. Not changed.
- An image whose attributes don't match its picture's shape, too wide for its flex row, stays 800 px wide (Chrome: 750). Not changed.

### Saved real pages
The 14 pages in `tests/fixtures/*-2026` were laid out at 424 and 928 px with the old and the new source and compared box by box. Every picture was replaced by a 120 × 80 one, in Chrome too.

| Page | Before | Now | Chrome |
|---|---|---|---|
| IANA, logo at 928 px | 878 × 585 | 120 × 80 | 120 × 80 |
| IANA, page height at 928 px | 1262 | 716 | 752 |
| W3C, sidebar picture at 928 px | 500 × 333 | 120 × 80 | 120 × 80 |
| Hacker News, logo | 14 × 20 | 20 × 20 | 20 × 20 |
| Python docs, search icon | 20 × 24 | 20 × 20 | 20 × 20 |
| MDN, footer art at 424 px | 72 × 28 | 72 × 72 | 69 × 69 |
| Wikipedia, a picture not loaded yet | 75 × 20 | 75 × 0 | 75 × 0 |

The other pages did not change.

## Not Fixed
None of these changed in this session.
- **Pictures with `loading="lazy"` below the first screen never load,** however far the page is scrolled. `LazyLoader.setScroll` has no caller, and its observer looks once and then stops (`IntersectionObserver.ensureRunning` returns while the old scheduler is still set). Tried in the app: a lazy picture at y = 3000 stays a grey box and its file is never requested. W3C's three news pictures and two icons stay empty too. Page scripts' own `IntersectionObserver` uses the same class, with a fixed 1920 × 1080 screen (`js/index.ts`), so what a site loads or reveals by script on scroll never appears either.
- **A slow memory leak on pages that keep animating.** `PaintEngine.paintIncremental` adds one entry per element to `this.layers` on every frame, and only `paint()`, for the next page, empties the list. In the app, a page with 1,000 paragraphs and one endless animation adds 1,004 entries per frame, which is roughly 10 MB a minute at the one frame per second it manages. `buildFlatLayers()`, the only place that fills the list, could empty it first.
- **A flex row wraps too late.** It adds up `flexBasis` and ignores `min-width` (`flex-context.ts`, `resolveMainSizes`; CSS Flexbox §9.3 uses the clamped size). On W3C's home page at 928 px the sidebar stays beside the text and ends 36 px past the right edge of the screen; in Chrome it goes below.
- When a script swaps an image's picture, the old one disappears until the new one has loaded, and an image without a size takes no room meanwhile (it was one line tall before). A browser keeps the old picture until then.
- Text beside an image sits at its top edge, not its bottom, and vertical margins of images in text are ignored.
- No `alt` text or broken-image icon; `srcset` is ignored.
- `clear` on a float itself is ignored.
- `round()` isn't computed. It falls back to the attribute.
- `calc()` heights with a percentage, on boxes other than images.
- An image stretched on purpose by a grid's `align-items: stretch`: Nova can't tell it from the default.
- `width="50px"` (with a unit) in an attribute is read as before. No saved page has one.

## Files Modified
| File | Change |
|------|--------|
| `src/browser/rendering/layout-engine.ts` | `replacedSize`, asked by every kind of layout; `lengthOrNull`; percentages in flex columns and grids |
| `src/browser/rendering/positioning.ts` | A box that has its size is placed by its insets, not stretched |
| `src/browser/rendering/css5/cascade.ts` | Percentage `width` and `height` attributes |
| `src/browser/engine/page-renderer.ts` | An image without a size is laid out again when it loads, also when it loads before the page is ready |
| `src/browser/image/decoder.ts`, `src/browser/rendering/lazy-loader.ts`, `src/browser/rendering/dom-tree.ts` | SVG files with a shape but no size (`ratioOnly`, `room`) |
| `tests/video-default-size-239.test.ts` | 37 new tests |
| `tests/inline-svg-143.test.ts` | The SVG decoder test also checks `room` and `ratioOnly` |
| `doc/2026-12-22-nova-floated-replaced-elements.md` | Its "Not Fixed" list points here |
| `doc/README.md`, `doc/analytics.html` | This doc registered |

## Files Created
| File | Purpose |
|------|--------|
| `doc/2026-12-23-nova-unsized-images.md` | This change log |

## Test Results
```
npx vitest run tests/video-default-size-239.test.ts tests/inline-svg-143.test.ts   → 89 passed (37 new)
  the first of them with all seven source files of 734b5ad                       → 30 failed | 51 passed (30 of the 37 new)
npx tsc --noEmit -p .                                                            → 0 errors
npx vitest run --shard=n/3 --maxWorkers=1, before cause 7 was fixed              → Test Files  395 passed (395)
                                                                                   Tests  12094 passed | 87 expected fail (12181)
npx vitest related src/browser/engine/page-renderer.ts, after it                 → Test Files  86 passed (86)
                                                                                   Tests  1656 passed | 87 expected fail (1743)
7 related test files on a trial merge with main (9819e8c), before it             → 209 passed

For the pull request, with main (c89385c: PRs #26, #27, #28 and #30) merged in, 2026-12-24:
npx vitest run --shard=n/6 --maxWorkers=1                                        → Test Files  395 passed (395)
                                                                                   Tests  12153 passed | 85 expected fail (12238)
npx tsc --noEmit -p .                                                            → 0 errors
```

## Verification
- **In the app** (`npm run dev`, a real browser, made-up pages): pictures in text, in a flex row, positioned and with `max-width`, an SVG file with only a shape and one with a size are all as big as in Chromium, and the SVG files are sharp. A 2000 × 800 picture fits the window. On a page whose CSS picture comes 3 seconds late, the pictures that were there before it get their size too (cause 7). This ran the real picture decoder, which the tests replace.
- Cause 7 changed only `page-renderer.ts`, after the full run. Every test file that imports it, directly or not, was run again, and no box moved on the 14 saved pages.
- The other 7 of the 37 new tests pass on the old source too. They guard cases that already worked.
- The comparison with Chromium and Firefox was repeated on the final source, with the same numbers. Of the 96 floated elements, two changed: a `box-sizing: border-box` image with attributes is now right (100 × 50, was 100 × 55), and a picture wider than the page shrinks to fit. No line of text beside a float moved (47 cases).
- The runs on old source used a build hook that loads the files from 734b5ad. Nothing was reverted on disk.
- The third part of the suite was stopped once and run again: four other sessions were working on the computer and its memory ran low. The setup of `search-performance` had passed its time limit there. It passed in the second run.
- A trial merge with main, with `claude/focused-nobel-38dac1` (PR #28) and with `claude/quizzical-satoshi-464790` conflicts only in the two indexes, `doc/README.md` and `doc/analytics.html`.
- Main now loads a video's `poster` through the image loader. It does not change the video's size, as main's own test expects.
- Not checked on a device: Android needs a rebuilt web bundle.
