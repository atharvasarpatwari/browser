# Floated Images, Videos and Form Fields Keep Their Height

**Date:** 2026-12-22
**Session:** Engine bug found while making videos tappable: a replaced element that is floated itself is laid out 0 px tall.
**Status:** Completed offline. Not checked on the OnePlus Pad or the emulator.

---

## Summary
`<img width="100" height="50" style="float:left">` was laid out 100 × 0. Floated `<video>`, `<canvas>`, `<iframe>`, `<svg>` and form fields had the same bug, so text ran through them and `clear` did not move below them. They now get their size from the code that sizes them in the flow. Text that has no room beside a float now starts below it.

| Floated, on a 600 px page | Before | Now | Chrome |
|---|---|---|---|
| `<img width="100" height="50">` | 100 × 0 | 100 × 50 | 100 × 50 |
| loaded 120 × 80 image, no size | 0 × 0 | 120 × 80 | 120 × 80 |
| the same image, `width: 50%` of 400 px | 200 × 0 | 200 × 133 | 200 × 133 |
| 1200 × 800 image, `max-width: 100%; height: auto` | 600 × 0 | 600 × 400 | 600 × 400 |
| `<video>`, no size | 300 × 0 | 300 × 150 | 300 × 150 |
| `<input type="checkbox">` | 2 × 2 | 13 × 13 | 13 × 13 |

## Root Causes

### 1. A float took its height only from CSS or its children
**File:** `src/browser/rendering/layout-engine.ts` (`layoutFloatElement`, new `ownSize`)
**Problem:** With an auto height, a float was as tall as its children. A replaced element has none to lay out. Its auto width came from its children too, so a floated `<input>` was 6 px wide: its padding and border.
**Fix:** `ownSize()` asks what the flow already uses (`resolveIntrinsicSize`, `replacedRatio`, `MEASURED_AS_REPLACED`). It adds only the last step for a box of its own: a missing side by the ratio, else a loaded image's size, else 300 × 150.
```ts
const own = this.ownSize(el, this.measuringShrinkToFit ? 0 : room, cssHeight);
// …the width: CSS, else own.width; then min/max-width as before…
if (cssHeight === null) specifiedContentHeight = own.ratio && Math.abs(w - own.width) > 0.01 ? w / own.ratio : own.height;
```

### 2. A line with no room beside a float stayed there
**File:** `src/browser/rendering/formatting/inline-context.ts` (new `fitBesideFloats`)
**Problem:** The first words beside a full-width float were laid out past the right edge (x = 600 on a 600 px page), where nobody sees them. Floated divs already did this. Floated images would have started to, now that they have a height: `img { float: left; max-width: 100% }` on a phone.
**Fix:** CSS 2.2 §9.5. The line moves down until its first word or box fits, or no float is left beside it. Text that may not wrap (`white-space: nowrap`) stays, as in Chrome and Firefox.
```ts
while (line.boxes.length === 0 && this.getAvailableWidthAt(0) + 1 < Math.min(line.usedWidth + width, this.availableWidth)) {
  line.y = /* the nearest bottom edge of a float beside the line */;
}
```
The `+ 1` takes a shortfall under a pixel as rounding. Without it, a column with one long word could drop below a tall sidebar because of a rounding error.

### 3. A float wider than its container went to the top of the page
**File:** `src/browser/rendering/formatting/float-context.ts` (`placeFloat`)
**Problem:** When no position fits, the float goes to the bottom of the float area. With no float before it, that was 0, the top of the page.
**Fix:** `this.currentBottom = Math.max(this.currentBottom, startY);`

### 4. A video's own attributes did not set its ratio
**File:** `src/browser/rendering/layout-engine.ts` (`aspectRatioOf`, `resolveIntrinsicSize`, `replacedRatio`)
**Problem:** `aspectRatioOf` returned 2 for every video before its attributes were looked at. `<video width="640" height="360" style="width:100%">` in a 400 px box was 400 × 200, in the flow too.
**Fix:** The ratio is the CSS `aspect-ratio`, else the attributes', else 2:1, which gives 400 × 225. An `<svg>`'s viewBox ratio now reaches `replacedRatio` as well.

### 5. A hidden float took room
**File:** `src/browser/rendering/layout-engine.ts` (`layoutBlockChildren`)
**Problem:** Floats were handled before the `display: none` check, so a hidden one still pushed text aside.
**Fix:** A float with `display: none` is skipped.

Causes 2, 3 and 5 apply to every float, not only to replaced elements.

## Compared With Real Browsers
The same markup was measured in Chromium 149 and Firefox 151 (Playwright) and in Nova's test renderer, on a 600 px page.

| What was compared | Cases | Match Chrome before | Match Chrome now |
|---|---|---|---|
| Size of the floated element (within 1 px) | 96 | 5 | 69 |
| Position of text, `clear`, galleries, wide floats (within 2 px) | 34 | 11 | 32 |
| Lines with no room beside a float (within 2 px) | 47 | 3 | 37 |

Sizes that still differ from Chrome (27):
- 10 match Firefox; the two browsers disagree. Most are videos without both attributes: before the metadata loads, Chrome gives them no ratio, and Firefox and Nova use 2:1.
- 9 are text controls, whose size follows the font. They are the same size as in the flow.
- 5 have attributes and a changed width but no `height: auto`. Chrome keeps the attribute height; Nova follows the ratio, as it does in the flow, because its computed style can't tell `auto` from "not set".
- 3 have no default in Nova: `<progress>`, `<meter>`, and the 2 px border of an `<iframe>`.

Positions that still differ (2): an absolutely positioned image and `clear` on a float itself, both under "Not Fixed".

Lines that still differ (10): 7 only because of the narrower test font or where a word breaks in a narrow gap, 2 are the fallback position of an absolutely positioned box, and 1 is the one-pixel tolerance above.

### Saved real pages
The 14 pages in `tests/fixtures/*-2026` were laid out at 424 and 928 px with the old and the new source, and every box compared. 12 pages are unchanged. The other two are now right:
- **Wikipedia's search results** (928 px): the results from its sister projects were laid out at x = 874, off the right edge of the page. They are now below the main results, as in Chrome (cause 2).
- **Python docs:** the header bar was 54 px tall because of links hidden at this width. It is 34 px, as in Chrome (cause 5). At 424 px Chrome wraps the bar to two lines; the narrower test font fits it on one.

## Not Fixed
Found while measuring. None of these changed in this session. The first three were fixed the next day: see [images without a size](2026-12-23-nova-unsized-images.md).
- **Absolutely positioned** replaced elements have the same bug (`layoutSinglePositioned`): image with attributes 100 × 0, loaded image 0 × 0, video 300 × 0, input 6 × 4.
- **In the flow, a loaded image with no size fills the line:** 600 × 400; Chrome gives 120 × 80. `max-width` and `min-width` are ignored on it too, and an image with attributes and `max-width: 100%; height: auto` stays 1200 × 800 (Chrome 600 × 400).
- **In the flow,** an `<iframe>` or `<svg>` with no size, or with only a width, is one line tall (600 × 24; Chrome 300 × 150).
- `clear` on a float itself is ignored.
- The older video cases in `tests/video-default-size-239.test.ts` are labelled "Chrome's size" but were never measured. Where a video has only one attribute, or only a CSS width or height, their 2:1 is Firefox's result; Chrome uses no ratio before the metadata loads.

## Files Modified
| File | Change |
|------|--------|
| `src/browser/rendering/layout-engine.ts` | Floated replaced elements sized by `ownSize`; a video's ratio from its attributes; hidden floats skipped |
| `src/browser/rendering/formatting/inline-context.ts` | A line with no room beside a float moves below it |
| `src/browser/rendering/formatting/float-context.ts` | A float wider than its container stays where it is in the page |
| `tests/video-default-size-239.test.ts` | 31 new cases |
| `doc/README.md`, `doc/analytics.html` | This doc registered |

## Files Created
| File | Purpose |
|------|--------|
| `doc/2026-12-22-nova-floated-replaced-elements.md` | This change log |

## Test Results
```
npx vitest run tests/video-default-size-239.test.ts    → 44 passed (31 new)
  all three source files as on origin/main             → 31 failed | 13 passed (every new case fails)
  only the line fix taken out (cause 2)                → 1 failed | 43 passed
  only the wide-float fix taken out (cause 3)          → 1 failed | 43 passed
npx tsc --noEmit -p .                                  → 0 errors
npx vitest run --shard=n/3 --maxWorkers=1 (3 at once)  → Test Files  2 failed | 393 passed (395)
                                                         Tests  2 failed | 12047 passed | 87 expected fail | 9 skipped (12145)
```

## Verification
- **The two failures are time limits.** Another test suite was using the computer at the same time. `bytecode-vm` "recursive fibonacci(20)" took 2,178 ms (limit 2,000) and `search-performance` "typing renders the dropdown" 17.9 ms (limit 16). That file's benchmark setup also passed its 300 s limit, which skipped its 9 checks. All imports of both files were followed (22 and 71 files): neither can reach the code changed here.
- **Run again by themselves, with the computer still busy:** fibonacci passed and the dropdown failed (22.3 ms). `device-findings-137` "rasterizes a frame quickly" also failed (3.9 s, limit 2.5), though it passed in the full run. The frame it draws is byte-for-byte the same with the old and the new source, so this change can't affect its time. They have not been run on an idle computer.
- The runs on old source used a build hook that loads the files from `origin/main`. Nothing was reverted on disk.
- In the flow, the 96 size cases are the same before and after except two videos, which now equal Chrome: 400 × 200 → 400 × 225, and with `aspect-ratio: 16/9` at 160 px wide, 160 × 80 → 160 × 90.
- A trial merge with `claude/android-2.18-video`, which edits the same layout file and test file, has no conflicts in code or tests.
- Not checked on a device.
