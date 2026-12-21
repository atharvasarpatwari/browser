# The Guardian's Header: Grid Self-Alignment, Relative Offsets, SVG var(), Flex max-width %

**Date:** 2026-12-20
**Session:** Fix the Guardian's front-page header on the OnePlus Pad (2.17 sweep leftover)
**Status:** Completed

---

## Summary
On the tablet, the Guardian's logo was drawn black at the left over the section links, the menu button sat on "Lifestyle", the edition switcher was missing and the "News" section title broke into "Ne / ws". Four engine fixes make the header match Chrome: white logo at the right, menu button after the links, "Int" switcher at the top right, title on one line.

## How the real page was examined
The Guardian was loaded in the debug app on the Pad and captured with the app's save-page snapshot (`window.novaNative.savePage()` with `window.NovaSavedPages` stubbed in the page, so nothing was saved). Its header is a CSS grid (`.dcr-lypmm`) with named lines; at the tablet's ~1133 px CSS width the 980–1139 px rules apply:
```css
grid-template-columns: [viewport-start] minmax(0,1fr) [content-start main-column-start] repeat(12,60px) [content-end main-column-end] minmax(0,1fr) [viewport-end];
.logo   { grid-column: main-column-start/main-column-end; grid-row: 1; display: flex; justify-self: end; align-self: end }
.menu   { grid-column: content-start/content-end; grid-row: 1/3; display: flex; justify-self: end; position: relative; right: 354px }
.switch { grid-column: main-column-start/main-column-end; grid-row: 1; width: fit-content; justify-self: end }
```
The rules were reproduced offline (probe in `tests/grid-layout-176.test.ts`, then turned into test cases).

## Root Causes
### 1. A grid item with justify-self other than stretch filled its area
**File:** `src/browser/rendering/layout-engine.ts` (`layoutGridContainer`)
**Problem:** Items were laid out at the area's width; only `stretch` set a width. An auto-width block or flex item with `justify-self: end` filled the 940 px area, so the logo (291 px of SVG) started at the left and covered the section links. CSS Grid §11.3: any other value sizes the item to fit its content.
**Fix:** `origStyle.set('width', 'fit-content')` for the layout (restored with the stretch overrides).

### 2. `width: fit-content` on a grid item was 0
**Problem:** An explicit width was resolved as a length for the item's available width; `fit-content` resolved to 0, so the edition switcher had no width.
**Fix:** intrinsic keywords (`INTRINSIC_WIDTH`) are left to `layoutNode`, which sizes them against the area.

### 3. Relative offsets of grid items were lost; flex items lost right/bottom
**Problem:** The grid repositioning step overwrote the offset `layoutNode` applied, so the menu button's `right: 354px` was ignored. The flex step re-applied only `left` / `top`.
**Fix:** both call `applyInFlowOffset()` (all four sides) after placing the item. In the grid, the new box is copied after `translateContent()`, which replaces the item's own text runs (a first version copied it before and a grid `<span>`'s text stayed at x 0, caught by `tests/switcher-details-158.test.ts`).

### 4. Flex item max-width % applied twice, against the item itself
**Problem:** The flex algorithm clamps the main size with `max-width` resolved against the container (§9.7), then lays the item out with that size as its available width. The block path applied `max-width: 74%` again, now 74% of the item's own width, so the section title shrank to 74% of "News" and `overflow-wrap: break-word` split it.
**Fix:** min-width / max-width are removed from the item's style for that final layout of a row item and restored after.

### 5. var() in an SVG presentation attribute drew black
**File:** `src/browser/rendering/inline-svg.ts`
**Problem:** The logo is `<svg fill="var(--masthead-nav-link-text)">`. Inline SVG is rasterized as a standalone image with no page variables, so the fill was invalid and fell back to black.
**Fix:** attribute values containing `var(` are resolved with the element's computed custom properties (`resolveVarReferences`) when serialized.

## Files Modified
| File | Change |
|------|--------|
| `src/browser/rendering/layout-engine.ts` | Grid: fit-content for non-stretch justify-self, intrinsic widths not resolved as lengths, relative offsets after placement; flex: all-side relative offsets, min/max-width not re-applied in the final item layout |
| `src/browser/rendering/inline-svg.ts` | var() in attributes resolved against the element's custom properties |
| `tests/grid-layout-176.test.ts` | 4 cases: justify-self end flex item, fit-content grid item, relative right in a grid item, flex max-width % |
| `tests/inline-svg-143.test.ts` | var() in a presentation attribute |

## Files Created
| File | Purpose |
|------|--------|
| `doc/2026-12-20-nova-guardian-header.md` | This change log |

## Test Results
```
npx vitest run tests/grid-layout-176.test.ts tests/inline-svg-143.test.ts  -> all pass
  (fixes reverted: 5 failed | 48 passed — the 5 new cases)
npx tsc --noEmit -p .   -> 0 errors outside src/browser/service-worker
npx vitest run          -> first run: 1 failed (switcher-details-158 grid span text at x 0, root cause 3's copy order), fixed;
                           Test Files 392 passed (392), Tests 11728 passed (11728)
```

## Verification
Debug build on the OnePlus Pad (`adb install -r`, data kept):
- The Guardian (international front), warm load ready in 29.5 s (26.8 s before; layout 5.1 s vs 7.7 s): white "The Guardian" logo at the right, News · Opinion · Sport · Culture · Lifestyle then the yellow menu button, "Int" switcher at the top right, "News" title on one line.
- NPR on the same build: unchanged (logo, Donate, icons, audio buttons centred) once loaded.
