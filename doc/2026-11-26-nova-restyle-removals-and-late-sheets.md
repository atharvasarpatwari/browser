# Restyle: Removals Mark Their Siblings, Sheets Added After Load Restyle Only Their Matches

**Date:** 2026-11-26
**Session:** "next": the two open items of [2026-11-26-nova-style-after-scripts.md](2026-11-26-nova-style-after-scripts.md)
**Status:** Completed (offline; on the Pad 2026-11-27 with the previous round: GitHub style2 1.2 s, CNN 60 ms, BBC 4 ms; see [2026-11-26-nova-style-after-scripts.md](2026-11-26-nova-style-after-scripts.md))

---

## Summary
Last round, two cases still took a full restyle:
- a node removed by the page's scripts;
- a `<style>` added once the page had loaded.

Removals now mark exactly the elements they can change, and a sheet added after load goes through the same added-rules path as one added by the start-up scripts. Marking removals also fixed a real bug. After load, removing a node never restyled its siblings. When the last `<li>` was removed, the new last one kept its old style.

## Root Causes
### 1. A removal marked nothing
**File:** `src/browser/rendering/dom-tree.ts`
**Problem:** `removeChild` changed no style flags.
- After scripts, the renderer guarded this by taking the full path whenever `removalCount` changed.
- After load, nothing did, so `+`, `~`, `:nth-child`, `:last-child` and `:empty` matches went stale.

**Fix:** `removeChild` marks the element before the removed one (`:last-child`), and that element's later siblings, via `markStyleDirtyFrom`. With no element before it, it marks the first element after it. It also marks the parent when the parent is left empty (`:empty`). An already-marked sibling is skipped, so emptying a long list one child at a time stays linear.
- `ponytail:` `:has()` on ancestors and `:nth-last-child` further back are not marked.

### 2. The removal guard after scripts
**File:** `src/browser/engine/page-renderer.ts`
**Fix:** The `removalCount` check is gone. After scripts, the signature check (or `markForAddedStyles`) plus the cost-based `restyleDirtyElements` decide.

### 3. Sheets added after load restyled the whole page
**File:** `src/browser/engine/page-renderer.ts` (`recalcStylesIncremental`)
**Problem:** Any `<style>` mutation (`stylesheetsChanged`) re-read every sheet and ran a full pass. That included a `<style>` added inside a shadow root, which changes no page CSS.
**Fix:**
- If the document's own `<style>` texts are unchanged, nothing is re-read.
- If only new sheets were added, `markForAddedStyles()` + `restyleDirtyElements()` handle them.
- Otherwise the full path runs, as before.
- CSS images are loaded after either path, as before.

## Measurements (offline probe, node, 1280×800, style2 ms)
| Site | before this round | after |
|---|---|---|
| GitHub | 1,006 | 1,015 |
| CNN | 6,056 | 4,319 (a full pass either way: its scripts mark 3,795 elements, so the full pass is the cheaper choice) |
| BBC | 7 | 8 |
| MDN | 0 | 0 |

## Files Modified
| File | Change |
|---|---|
| `src/browser/rendering/dom-tree.ts` | `removeChild` marks the previous/next sibling onward and an emptied parent |
| `src/browser/engine/page-renderer.ts` | no full restyle on removals after scripts; `stylesheetsChanged` uses `markForAddedStyles` and ignores shadow-root `<style>`s |

## Files Created
None. Three tests were added to `tests/style-after-scripts-226.test.ts`:
- **removal after scripts:** siblings and the emptied parent are restyled, with no second full pass;
- **removal after load:** the new last child is restyled (this one fails on the previous code with stale styles);
- **`<style>` added after load:** it styles its match only, with no full pass.

## Test Results
```
npx vitest run tests/style-after-scripts-226.test.ts → 5 passed (the 3 new ones fail with the source reverted)
npx tsc --noEmit -p .  → exit 0
npx vitest run         → 376 files, 11,694 tests passed
```

## Next
- CNN: its scripts mark 3,795 elements, likely by changing an ancestor's class or attribute. Checking whether any rule actually depends on that change would let it skip most of them.
