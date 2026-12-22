# Wikipedia's infobox on the tablet: floats obey min-width / max-width

**Date:** 2026-12-20
**Session:** 2.17 "fix broken pages", tablet round, item 2 of 4 (the user chose: all four, Google first). Branch `claude/android-2.17`.
**Status:** Completed

---

## Summary
On the OnePlus Pad, Wikipedia's Moon article laid its infobox out almost full width, so the paragraph beside it was squeezed into a column one word wide. Floats now apply `min-width` and `max-width`.

## Root Cause
**File:** `src/browser/rendering/layout-engine.ts` (`layoutFloatElement`)
**Problem:**
- At tablet width, Minerva styles the infobox `table.infobox { display: flex; float: right; max-width: 320px }`.
- A float's width came from its specified width or its shrink-to-fit width. `max-width` and `min-width` were never read for floats, although block layout, inline-blocks and positioned boxes all apply them.
- The infobox measured 928 px of its 963 px column.

**Fix:** The same clamp positioned boxes use, after the float's width is found:
```ts
const extras = boxSizing === 'border-box' ? 0 : paddingLeft + paddingRight + borderLeft + borderRight;
const maxW = elStyle.get('max-width');
if (maxW && maxW !== 'none' && !maxW.includes('content')) borderWidthBox = Math.min(borderWidthBox, resolve('max-width', '0') + extras);
const minW = elStyle.get('min-width');
if (minW && minW !== 'auto' && !minW.includes('content')) borderWidthBox = Math.max(borderWidthBox, resolve('min-width', '0') + extras);
```

## How it was found
- **Data:** the article HTML and its two stylesheets, fetched through the app's own bridge on the tablet.
- **Render:** offline at the tablet's viewport (1070×658, dpr 2.25).
- **Before:** `table.infobox` was 89,388,928×2598, `float: right`, `max-width: 320px`.
- **After:** 697,388,320×2653.

## Files Modified
| File | Change |
|------|--------|
| `src/browser/rendering/layout-engine.ts` | Floats are clamped by `min-width` / `max-width` |
| `tests/grid-layout-176.test.ts` | "floated flex box is capped by max-width" |
| `doc/README.md`, `doc/analytics.html` | This doc registered |

## Files Created
| File | Purpose |
|------|--------|
| `doc/2026-12-20-nova-float-min-max-width.md` | This change log |

## Test Results
```
layout-engine.ts reverted:  × floated flex box is capped by max-width   (1 failed | 36 passed)
with the fix:               npx vitest run tests/grid-layout-176.test.ts → 37 passed
npx vitest run (idle)       → Test Files 392 passed (392); Tests 11704 passed (11704)
npx tsc --noEmit -p .       → 0 errors outside src/browser/service-worker/* (19 already there)
```
Device (OnePlus Pad, after a force-stop): the Moon article was ready in 17.8 s. The infobox is 320 px at the right, and the paragraph beside it wraps at full width.
