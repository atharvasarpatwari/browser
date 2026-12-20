# Google's header tabs on the tablet: out-of-flow boxes no longer widen a shrink-to-fit parent

**Date:** 2026-12-20
**Session:** 2.17 "fix broken pages", tablet round. The user asked to fix all four sites found on the OnePlus Pad, Google first. Branch `claude/android-2.17`.
**Status:** Completed

---

## Summary
- **The symptom:** on the OnePlus Pad, google.com sometimes still showed "ALL" and "IMAGES" stacked, with "Sign in" missing. This was after the 2026-12-18 fixes (`doc/2026-12-18-nova-google-header-tabs.md`).
- **Pattern:** it happened on some cold starts and not others. The emulator's "one unexplained run" from 2026-12-18 was the same bug.
- **The cause:** stale boxes of out-of-flow children were counted when a shrink-to-fit width was measured.
- **Now:** three cold starts in a row draw the header correctly.

## Root Cause
**File:** `src/browser/rendering/layout-engine.ts` (`contentExtent()`)
**Problem:**
- Google's scripts add three hidden `position: absolute` panels (370, 424 and 420 px wide) to the account group `.gb_oe`, which is `float: right` in the flex header.
- A measuring pass doesn't lay out positioned boxes; they wait in the positioned queue. So during measurement each panel still had its box from the last full layout, in page coordinates (x 820, width 370).
- `contentExtent()` counted those boxes. Once one full layout had run after the panels were inserted, the group measured the whole viewport (1,070 px), and the tab strip was squeezed into a column.
- Whether a layout ran in that window depended on timing, so only some loads went wrong.

**Fix:** Out-of-flow descendants don't count, the same rule as the existing `display: none` skip:
```ts
const pos = node !== el ? node.computedStyle?.get('position') : undefined;
if (pos === 'absolute' || pos === 'fixed') return 0;
```

## How it was found
- **Bad state dumped on the tablet:** temporary logging, since removed, of the `#gb` subtree 8 s after a cold load.
  - `.gb_oe` was 124,0,1070,48. `.gb_1d` sat at x 1031, past the viewport.
  - The three hidden absolute panels were at x 820, 766 and 749.
- **Good load, same build:** `#gb` was 163 px wide, with the same children.
- **Why the 2026-12-18 test missed it:** that test had a single layout pass, so the panels had no stale box yet. The new test adds the panels after load, then forces another layout.

## Files Modified
| File | Change |
|------|--------|
| `src/browser/rendering/layout-engine.ts` | `contentExtent()` skips `position: absolute/fixed` descendants |
| `tests/bing-scripts-221.test.ts` | "absolute children laid out once do not widen a shrink-to-fit parent on the next layout" |
| `doc/README.md`, `doc/analytics.html` | This doc registered |

## Files Created
| File | Purpose |
|------|--------|
| `doc/2026-12-20-nova-google-tabs-stale-absolute-boxes.md` | This change log |

## Test Results
```
layout-engine.ts reverted:  AssertionError: expected 'w:780;' to be 'w:60;'   (1 failed)
with the fix:               npx vitest run tests/bing-scripts-221.test.ts tests/grid-layout-176.test.ts → 46 passed
npx vitest run (idle)       → Test Files 392 passed (392); Tests 11703 passed (11703)
npx tsc --noEmit -p .       → 0 errors outside src/browser/service-worker/* (19 already there)
```
Device (OnePlus Pad, viewport 1070×658 at dpr 2.25):
- Before the fix: the first cold load reproduced the stacked tabs (`#gb` 1070 px).
- After: three cold loads (force-stop, then load), each ready in about 2.9 s.
- A pixel check of each screenshot found "IMAGES" on the first row and nothing on the second, with "Sign in" drawn every time.
