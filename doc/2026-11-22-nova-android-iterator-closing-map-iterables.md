# Nova Android: Iterators Closed When Their Consumer Stops; `new Map(iterable)`; `Array.from` Maps As It Goes

**Date:** 2026-11-22
**Session:** "keep improving the nova app and update analytics.html and test on device" (follows `2026-11-22-nova-android-symbol-keys-yahoo-desktop.md`)
**Status:** Completed. Tested on the OnePlus Pad.

---

## Summary
These are the two iterator gaps left open from the core-js work. core-js checks both before trusting a native Map or Set:
- an iterator was never closed when its consumer stopped early;
- `new Map()` took arrays only.

Both are fixed. On the Pad, BBC's last script error is gone. Yahoo, DuckDuckGo and Wikipedia stay at 0.

The "line off by one" item from last round was checked: CRLF and LF scripts report the right line. Bing's `inline:4:6076` comes from HTML the device receives that differs from what we fetch; not a counting bug.

## Root Causes
### 1. An iterator was not closed when its consumer stopped early
**Files:** `src/browser/js/values.ts`, `src/browser/js/index.ts`
**Problem:**
- `iterateJS` (for…of, spread, destructuring, Array.from, Set) never called the iterator's `return()` when the consumer stopped before the end (`break`, `return`, or a throw).
- `Array.from(it, fn)` collected every value first and only then ran `fn`, so a throw in `fn` came after the iteration had finished.
- core-js's `checkCorrectnessOfIteration` requires `Array.from(iterable, () => { throw })` to close the iterator.

**Fix:**
- `iterateJS` wraps its loop in `try/finally`: if the loop did not finish, it calls the iterator's `return()`. The consumer's error wins over one from `return()`.
- `Array.from` runs the map function as it iterates.

### 2. `new Map(iterable)` took arrays only
**File:** `src/browser/js/index.ts`
**Problem:** `new Map(otherMap)`, `new Map(map.entries())` and a generator of entries all gave an empty Map. core-js tests `new Map(customIterable)`.
**Fix:** any iterable of `[key, value]` entries, through `iterateJS`.

## Tested on the OnePlus Pad
| Site | Ready | Script errors |
|---|---|---|
| www.yahoo.com | 7,255 ms | 0 |
| www.bbc.com | 39,517 ms | **0** (was 1, "Couldn't find a style target"); the 3 s budget skipped 60 scripts |
| duckduckgo.com | 2,090 ms | 0 |
| en.m.wikipedia.org | 12,290 ms | 0 |
| www.bing.com | 5,119 ms | 2 (unchanged: `sj_be` missing at VuUiPkhxyhkJ6kGLssrxts3Uwf0.js:1:240; "reading 'BM'" at inline:4:6076) |
| github.com | 31,663 ms | 3 (unchanged "reading 'C'", now located in its landing-pages, core and marketing-essentials bundles) |

BBC's style-target error may have gone because of the budget: more of its scripts were skipped this time (60 vs 57). Not proven fixed.

## Not changed (recorded)
- **Bing on the Pad:** 2 errors, not reproduced offline.
- **GitHub:** 3 errors.
- **BBC:** the 3 s script budget skips about 60 scripts even on the Pad.

## Files Modified
| File | Change |
|------|--------|
| `src/browser/js/values.ts` | `iterateJS` closes the iterator when the consumer stops early |
| `src/browser/js/index.ts` | `new Map(iterable)` takes any iterable; `Array.from` maps as it iterates |

## Files Created
| File | Purpose |
|------|--------|
| `tests/iterator-close-222.test.ts` | 3 cases: Array.from closes on a throwing map function; for…of closes on break, not on finishing; Map from a Map, entries() and a custom iterable |
| `doc/2026-11-22-nova-android-iterator-closing-map-iterables.md` | this change log |

## Test Results
```
npx tsc --noEmit -p .                              -> exit 0
npx vitest run tests/iterator-close-222.test.ts    -> 3 passed (all 3 fail with index.ts and values.ts at HEAD)
npx vitest run                                     -> Test Files 369 passed (369); Tests 11641 passed (11641)
gradlew :app:assembleDebug                         -> exit 0
OnePlus Pad: see the table above.
```
