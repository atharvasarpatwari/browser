# Faster style pass: resolve only an element's own values, cheap structural pseudo-classes

**Date:** 2026-12-20
**Session:** 2.17 round, phase 1 of the approved plan ("speed up page loads"). Branch `claude/android-2.17`. Measured on the OnePlus Pad.
**Status:** Completed

---

## Summary
On the tablet, Wikipedia's Moon article spent ~6 s in its first style pass and ~4.3 s in the second, and NPR ~3.9 s and ~3.7 s. Three changes cut the per-element cost. They change no results, and every cascade and selector test passes unchanged. Tablet medians over three cold loads each:

| Site | Style, first pass | Second pass (after scripts) | Ready |
|------|-------------------|-----------------------------|-------|
| Wikipedia, Moon | 5,992 → 4,308 ms (−28%) | 4,262 → 3,903 ms (−8%) | 14.5 → 11.8 s (−19%) |
| NPR | 3,925 → 3,838 ms | 3,743 → 3,426 ms (−8%) | network-bound: 21.7–33.5 s on both builds |

Offline (the Wikipedia page fetched through the tablet, rendered at 1070×658, fastest of four renders, old and new interleaved): style went from 4.34 s to 2.58–3.17 s.

## What changed
### 1. Only an element's own values are resolved
**Files:** `src/browser/rendering/css5/cascade.ts` (`computeComputedStyles`, `setInitialValues`), `src/browser/rendering/css5/computed-value-resolver.ts` (`resolveAllComputedValues`)
**Problem:**
- After the cascade, each element's map also holds about 50 inherited values (the parent's computed values) and about 100 initial values.
- `resolveAllComputedValues` ran `resolveComputedValue` over all of them, for every element: about 3.7 million calls on Wikipedia.
- The inherited values were already computed by the parent. The initial values are the same constants for every element.

**Fix:**
- A Map keeps insertion order, so `computeComputedStyles` records `ownEnd` before `applyInheritance` and `inheritedEnd` after it.
- `resolveAllComputedValues(computed, ctx, ownEnd, inheritedEnd)` resolves only the entries before `ownEnd`. Of the initial entries after `inheritedEnd`, it resolves only `currentcolor` values and values containing a function.
- `setInitialValues` inserts initial values already resolved, through `resolvedInitial(prop)`: once per property; `font-size` and `currentcolor` values stay as written.
- Other callers keep the old behaviour: by default the bounds are `Infinity`.

### 2. `setInitialValues` no longer copies every key
**Problem:** it built a 150-name array literal on every call, and copied all of the element's ~350 keys into an array that an empty loop then ignored.
**Fix:** the list is a module constant (`ALL_PROPERTIES`), and the dead copy is deleted.

### 3. Structural pseudo-classes work out only what they need
**File:** `src/browser/rendering/css5/selector.ts` (`matchesStructuralPseudoClass`)
**Problem:**
- Every check (`:first-child`, `:last-child`, `:lang`, `:empty`…) filtered the whole sibling list by tag, lower-casing each sibling's tag, then searched it twice.
- That's O(siblings) per check and O(n²) over a long list. On the tablet it was 1.25 s, plus 0.78 s in its filter callback, of Wikipedia's load (its references are one list of hundreds).

**Fix:**
- `:first-child` / `:last-child` compare one sibling.
- `-of-type` cases search for or filter same-type siblings only when they need to.
- The existing results are kept, including for an element with no parent.

## Tried and dropped
- **Caching `resolveComputedValue` results** by property and value: no gain. Building the key costs about as much as resolving.
- **Not copying the ~200 inherited custom properties into each element's map:** worth about 20% in an offline experiment, but three readers rely on them being there:
  - the incremental restyle check (`page-renderer.ts`);
  - `getComputedStyle().getPropertyValue()`;
  - anonymous flex items' styles.

  Changing all three risks stale styles. Left for later.
- **What remains on the tablet's Wikipedia profile:** selector matching (~3 s, mostly descendant combinators and compound tests), garbage collection (~2.4 s), layout (~2.4 s).

## How it was found
- **Offline CPU profiles:** `node:inspector` `Profiler` inside a vitest probe, on the real page.
- **A tablet CPU profile:** the CDP `Profiler` domain against an unminified debug build (`vite build --minify false`), driven by a script in the scratchpad.

## Files Modified
| File | Change |
|------|--------|
| `src/browser/rendering/css5/cascade.ts` | `ownEnd` / `inheritedEnd`; `ALL_PROPERTIES` constant; `resolvedInitial` |
| `src/browser/rendering/css5/computed-value-resolver.ts` | `resolveAllComputedValues` skips inherited and pre-resolved initial entries |
| `src/browser/rendering/css5/selector.ts` | `matchesStructuralPseudoClass` computes only what each case needs |
| `tests/selectors-cascade-166.test.ts` | 5 cases: `last-of-type` not an earlier one, `only-of-type` both ways, `nth-last-of-type(2)`, `first-child` not the second |
| `doc/README.md`, `doc/analytics.html` | This doc registered |

## Files Created
| File | Purpose |
|------|--------|
| `doc/2026-12-20-nova-faster-style-pass.md` | This change log |

## Test Results
```
npx vitest run tests/selectors-cascade-166.test.ts   → 82 passed with the new matcher, and 82 with the old one
                                                       (the new cases guard that the rewrite gives the same results)
npx vitest run tests/css5*.test.ts tests/selectors-cascade-166.test.ts tests/cascade-values-175.test.ts → 652 passed
npx vitest run (idle)   → Test Files 392 passed (392); Tests 11713 passed (11713)
npx tsc --noEmit -p .   → 0 errors outside src/browser/service-worker/* (19 already there)
```
