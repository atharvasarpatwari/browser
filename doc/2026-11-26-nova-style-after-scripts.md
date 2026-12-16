# Style After Scripts: Added Sheets Restyle Only What They Match, Shadow CSS Kept Out, Cost-Based Pass Choice

**Date:** 2026-11-26
**Session:** "next": GitHub's style2 phase (8.6–9.6 s on the OnePlus Pad on a first load, 2 ms on some second loads)
**Status:** Completed (GitHub style2 on the Pad 8.6 s → 1.2 s; ready 38 s → 28.9 s first load, 25.1 s second; identical computed styles)

---

## Summary
After the page scripts run, Nova restyles what they changed ("style2"). On GitHub that pass restyled the whole page (2,135 elements, 34,000 rules) on every load: 7–9 s offline, 8.6 s on the Pad. Three causes, all in `src/browser/engine/page-renderer.ts`:
1. Any change to `<style>` text took the full path: every `<style>` was re-parsed and every element restyled. GitHub's Turbo adds one `.turbo-progress-bar` sheet, which matches no element at load.
2. A `<style>` inside a shadow root (GitHub's tool-tip element puts its `:host { … }` CSS there) counted as page CSS. That changed the signature, and its rules were applied to the document.
3. With the sheets fixed, the scripts' own changes dirtied 163 elements (7.6%). A fixed 5% cut-off, measured on a 4,004-element page where a full pass costs 0.4 s, still chose the full pass. On GitHub a full pass costs 8 s, and restyling those 163 elements costs 1.4 s.

The offline probe needed a `NavigationController`, for `location`. Without one GitHub's core script failed on `location.hash`, nothing was restyled, and style2 looked like 6 ms. Earlier probes had the same blind spot.

## Root Causes
### 1. Added sheets restyled the whole page
**Problem:** `styleSignature()` changed → `rulesFromDomStyles()` + `applyComputedStyles()` over every element.
**Fix:** `markForAddedStyles()`. When the earlier `<style>` texts are all still there, in order, and only new ones were added, it does three things:
- parses just the new sheets (cached by text in `parsedStyle()`);
- marks the elements their selectors match (`domTree.querySelectorAll`; for pseudo-element rules, the element itself) with `markStyleDirtyFrom`;
- takes the new rule list.

`restyleDirtyElements()` then restyles those elements and their subtrees, which covers inheritance. It falls back to the full path for removed or edited sheets, for `@keyframes` or `@layer` order rules, and for selectors the matcher can't read.
```ts
const noRemovals = removalsBefore !== undefined && domTree.removalCount === removalsBefore;
if (noRemovals && (this.styleSignature() === styleSignature || this.markForAddedStyles())) {
  this.restyleDirtyElements();
```

### 2. Shadow-root CSS read as page CSS
**Problem:** `getElementsByTagName('style')` includes `<style>`s under a `#document-fragment` (a shadow root).
**Fix:** `documentStyleTexts()` skips them. `styleSignature()` and `rulesFromDomStyles()` both use it.

### 3. Fixed 5% cut-off between the incremental and full passes
**Problem:** The crossover depends on the page. It was about 3% on the 4,004-element page and about 44% on GitHub.
**Fix:** The choice now uses measured costs:
- `applyComputedStyles` records `fullStyleMs`, the time of its cascade without building the stylesheet;
- the incremental pass keeps a running `incrementalMsPerElement` (starts at 3 ms, updated when 20 or more elements were dirty);
- the full pass is taken when `dirty × incrementalMsPerElement > fullStyleMs`.

## Measurements (offline probe, GitHub, node, 1280×800)
| | style2 |
|---|---|
| before | 7,045–8,594 ms (full pass) |
| after, first load | 1,346–1,730 ms |
| after, second load | 1,234–1,913 ms |
| forced full pass, same build | 8,030 ms |

Correctness: computed styles of all 2,135 elements were compared, incremental result against forced full pass: **0 differences**.

## On the OnePlus Pad (2026-11-27, debug APK with this and the next round, `install -r`)
| | css | style | scripts | style2 | ready |
|---|---|---|---|---|---|
| GitHub before (after prefetch) | 4,319 | 10,008 | 3,959 | 9,641 | 38.1 s |
| **GitHub, first load** | 5,549 | 10,159 | 3,578 | **1,237** | **28.9 s** |
| **GitHub, second load** | 4,215 | 8,560 | 5,455 | 1 | **25.1 s** |
| CNN | 1,191 | 6,630 | 34,353 | 60 | 58.8 s |
| BBC | 61 | 516 | 4,818 | 4 | 13.9 s |

## Files Modified
| File | Change |
|---|---|
| `src/browser/engine/page-renderer.ts` | `documentStyleTexts`, `parsedStyle` (cache), `markForAddedStyles`, `styleTexts` baseline; `styleSignature`/`rulesFromDomStyles` skip shadow-root styles; `restyleDirtyElements` chooses by measured cost (`fullStyleMs`, `incrementalMsPerElement`) |

## Files Created
| File | Purpose |
|---|---|
| `tests/style-after-scripts-226.test.ts` | a script-added sheet styles its match (and not its neighbour) with no second full pass; shadow-root CSS does not style the page (both fail with the change reverted) |

## Test Results
```
npx vitest run tests/style-after-scripts-226.test.ts → 2 passed (2 failed with page-renderer.ts reverted)
npx tsc --noEmit -p .  → exit 0
npx vitest run         → 376 files, 11,691 tests passed
```

## Next
- Sheets added after load (`stylesheetsChanged` in `recalcStylesIncremental`, Bing's image of the day) still take the full path; `markForAddedStyles` could serve that path too.
- A node removal still forces the full path; marking the removed node's siblings would let it go incremental.
- Shadow trees are still not rendered; their CSS is now kept out of the page rather than applied to it.
