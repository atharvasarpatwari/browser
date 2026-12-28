# Sharp, Fast Pages: Nova Draws on the Browser's Own Canvas

**Date:** 2026-12-24
**Session:** "Big implementation on the app"; chosen: sharp, fast pages
**Status:** Completed. Checked on the tablet on 2026-12-25.

---

## Summary
Nova used to paint each page pixel by pixel in JavaScript, into one picture of the whole page at one pixel per CSS px. Its paint commands now go to a real 2D canvas, with every pixel the screen has and only for the part on screen. Text is sharp, a change or a scroll step costs what is visible, and pages have no length limit any more. The desktop app uses the same code.

## Root Causes
### 1. Soft text
**File:** `src/browser/rendering/rasterizer.ts`, `src/ui/components/content-renderer/content-renderer.ts`
**Problem:** The page was painted 1070 px wide and stretched to the tablet's 2408. `devicePixelRatio` was passed on but never used. On a screenshot of the tablet, 0.0% of the edges in page text are hard, against 31.5% in the app's own toolbar.
**Fix:** `renderPage()` gives the canvas exactly the device pixels its place on the screen has, and `drawTo(ctx, density)` draws at that density. Box edges and text baselines land on whole device pixels, as in Chrome.

### 2. Every change repainted the whole page
**File:** `src/browser/rendering/paint-engine.ts`
**Problem:** `rasterize()` filled in every pixel of the page again: 1.1 s of the 1.7 s a redraw took on NPR.
**Fix:** `toDrawList()` works out colour, font, clip, opacity and rows of every command once per change. `drawList()` draws the entries that are on screen. A scroll step only does the second part.

Two more costs per redraw are gone: the flat layer list (0.1 s on NPR, and only tests read it) and a search through all stacking contexts for each element.

### 3. Long pages were cut off or never appeared
**File:** `src/browser/rendering/formatting/stacking.ts`, `paint-engine.ts`
**Problem:** The bitmap ended at 16,384 px. From about 120,000 paint commands on, there was no page at all, because each stacking context spread its commands into its parent's list:
```ts
commands.push(...renderStackingContext(child, paintElement, include)); // RangeError: Maximum call stack size exceeded
```
**Fix:** All contexts append to one list. The limit of 16,384 px now applies only where there is no canvas to draw on, as in the tests.

### 4. Memory grew with every change
**File:** `src/browser/rendering/paint-engine.ts`
**Problem:** `paintIncremental()` added the page's layers to `this.layers` again after every change and never emptied it.
**Fix:** The list is made when somebody asks for it, and thrown away with the next change.

### 5. Square pictures and shadows
**File:** `src/browser/rendering/clip.ts`, `paint-engine.ts`
**Problem:** A picture ignored its own `border-radius` (The Guardian's round portraits were square), and `object-fit: cover` spilled over its box. The shadow of a rounded card had square corners, because the radius was sent after it.
**Fix:** `overflowClipRect()` keeps every picture in its own rounded box. `setBorderRadius` is sent before the shadow.

### 6. Embedded frames
**File:** `src/browser/engine/page-renderer.ts`, `renderNestedDocument()`
**Problem:** They were painted at one pixel per CSS px too, and at the size of the box including its border, then squeezed into the room inside it.
**Fix:** They are drawn at the screen's density and at the size of that room. A very tall frame is limited to 16 million pixels (64 MB).

## Decisions
- **The JavaScript painter stays.** Tests have no canvas, and both painters read the same commands, so the tests still cover what is drawn.
- **Taps, find, selection and menus** now divide the canvas size by its density: `pageFrame(canvas)` in `find-overlay.ts`, used in nine places.
- **Pictures** are kept as canvases, up to 64 MB, those drawn longest ago dropped first. A picture larger than its place is shrunk once and kept that size.
- **A command that fails** is logged once and left out. It can't blank the page.
- **Shadows** come from the canvas: the shape is drawn beside the screen, so only its shadow shows.

## In a Real Browser
Chromium on the PC, without a graphics chip, 1070 × 659 CSS px. "Old" is the JavaScript painter.

| Page, density | Old | New | One scroll step |
|---|---|---|---|
| Wikipedia article, 2.25 | 215 ms | 16 ms | 7.5 ms |
| Hacker News, 2.25 | 158 ms | 17 ms | 10 ms |
| One page with every kind of drawing, 1 | 275 ms | 104 ms | 101 ms |
| The same, 2.25 | 288 ms | 416 ms | 420 ms (many shadows and a blur, all on the processor) |

Compared picture by picture with the old painter and with Chrome itself, the new one is closer to Chrome wherever the two differ: emoji in colour, rounded shadows, fades to transparent without a grey veil, thinner text. Letters and line breaks match Chrome's on the Wikipedia article.

## Found, Not Fixed
- Bold and italic tags had no default style, and one-sided borders (`border-bottom: 1px solid`) didn't show. Fixed since: [2026-12-24-nova-bold-italic-borders.md](2026-12-24-nova-bold-italic-borders.md).
- A picture in a line of text gets no room for its top and bottom border, so it covers them. Separate task.
- The opacity of a group applies to each of its parts, not to the group as a whole: white text on a black, half see-through box is greyer than in Chrome. The old painter did the same.
- `translate`, `drop-shadow()`, masks and blend modes are left out, as in the old painter. A `clip-path: polygon()` reads percentages as px.
- Pictures inside embedded frames are not loaded.

## Files Modified
| File | Change |
|------|--------|
| `src/browser/rendering/paint-engine.ts` | `drawTo()`; layers on demand; radius before the shadow; border sides know their box |
| `src/browser/rendering/formatting/stacking.ts` | One command list for all contexts |
| `src/browser/rendering/css-gradients.ts` | `gradientGeometry()` split out, shared by both painters |
| `src/browser/rendering/clip.ts` | Pictures stay in their own rounded box |
| `src/browser/rendering/text-raster.ts` | `hasCanvas()` |
| `src/browser/engine/page-renderer.ts` | Embedded frames at the screen's density |
| `src/ui/components/content-renderer/content-renderer.ts` | `renderPage()` |
| `src/ui/components/navigation-fetcher.ts` | Uses `renderPage()` where there is a canvas |
| `src/ui/components/find-bar/find-overlay.ts` | `pageFrame()` |
| `browser-window.ts`, `search-integration.ts`, `page-context-menu.ts`, `page-scroll-controller.ts`, `page-selection-controller.ts` | `pageFrame()` in place of the canvas size |
| `doc/README.md`, `doc/analytics.html` | This doc registered |

## Files Created
| File | Purpose |
|------|--------|
| `src/browser/rendering/canvas-painter.ts` | `toDrawList()` and `drawList()` |
| `doc/2026-12-24-nova-sharp-pages.md` | This change log |

## On the Tablet, 2026-12-25
Drawing directly is fast enough: 10.5 ms per redraw on NPR (was about 1,100), and scrolling runs at 60 frames a second. A quarter of the edges in page text are hard (Hacker News 23.8 %, BBC 26.7 %, Wikipedia 25.2 %; were 0 %; Chrome on the PC: 22.7 %). Canvas strips and a pause between redraws aren't needed.

Pages still appeared late, and scrolling stopped while photos arrived. The drawing wasn't the reason: [2026-12-25-nova-faster-pages.md](2026-12-25-nova-faster-pages.md), which also has all the numbers.

The test run below was on the code just before the last two small fixes (width of what throws a shadow; pictures made anew after Android took the graphics memory). Later full runs cover them.

## Test Results
```
full suite (npx vitest run, three parts)      -> 395 files, 12,190 of 12,191 tests pass
  the one failure: memory-leaks-224 "resize and config changes dispose the GpuRasterizer they replace"; the painter is
  now made on first use, the test uses it first and passes
new tests without their change                -> each fails (stacking, layers, picture corners, tap at density 2.25, shadow, pictures)
Electron, hidden window (6 tests)             -> pass, one of them new: at density 2 the canvas has every pixel, and find,
                                                 a selection and a click land on what is shown
fidelity audit (12 pages)                     -> all drawn, no errors
npx tsc --noEmit -p .                         -> 0 errors
npx eslint <changed files>                    -> 0 errors, no new warnings
```
