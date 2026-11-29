# Attribute Invalidation: Class and Inline-Style Changes Restyle Only What They Can Affect; Grid Stretch Sizes Restored

**Date:** 2026-11-27
**Session:** "next": CNN's 6 s style pass after scripts on the Pad
**Status:** Completed (offline; the Pad was not connected for a device run)

---

## Summary
An offline probe logged every attribute change made by CNN's scripts on an element with more than 100 descendants. Two kinds each marked the whole page (about 3,300 elements) for restyling:
- **The consent class on `<html>`:** `userconsent-cntry-us userconsent-state- userconsent-reg-global`, which no rule names.
- **OneTrust's six inline-style edits on `<body>`:** `height`, `width`, `overflow`, none of them inherited.

Browsers avoid this with invalidation:
- a class change restyles a subtree only when some selector can see it;
- an inline style restyles its own element, and its children only when an inherited value changes.

Nova now does the same.

Comparing incremental results against a full pass on the same DOM exposed a layout bug. Grid items kept the stretch `width`/`height` that layout wrote into their computed style, so the next layout treated them as specified sizes. That was invisible while every style2 was a full pass, which rebuilt the styles. Fixing it then broke `inline-grid` shrink-to-fit, which had depended on the leaked sizes.

## Root Causes
### 1. Every attribute change marked the element's subtree and later siblings
**File:** `src/browser/rendering/dom-tree.ts`
**Problem:** `setAttribute`/`removeAttribute` always called `markStyleDirtyFrom`.
**Fix:** `invalidateAttribute()` asks `styleScope(el, name, old, new)` (set by the renderer) for one of three answers:
- `'none'`: nothing is marked;
- `'self'`: the element alone, flagged `_styleSelf`;
- `'subtree'`: the subtree and later siblings, as before.

With no `styleScope` set it is always `'subtree'`. `markStyleDirtyFrom`, `markDirty`, `markSubtreeDirty` and the clear functions reset `_styleSelf`.

### 2. The renderer's scope rules
**File:** `src/browser/engine/page-renderer.ts` (`attributeStyleScope`)
- **Other attributes:** `'subtree'`, as before.
- **`class`:** `'subtree'` if a selector names an added or removed class, or tests `[class…]` in a compound the element can match. Otherwise `'none'`.
- **`style`:** `'subtree'` if a compound the element can match tests `[style…]`. Otherwise `'self'`.

"A compound the element can match" means:
- `compoundsOf()` splits each selector into compounds, keeping `:not(…)`/`:is(…)`/`:has(…)` arguments inside their compound;
- `compoundNeeds()` reads what the compound requires outside those arguments (tag, id, classes, attribute names);
- the element must have all of it.

CNN's `body[class*="cnna"]`, `div[style]:empty` and `*[data-testid=…][style*=…]` therefore no longer apply to a class change on `<html>` or a style change on `<body>`. The rules are indexed once per rule list.
- `ponytail:` a hex-escaped class selector (`.\31 0`) makes every class change count.

### 3. A self-only restyle must pass inherited changes down
**File:** `src/browser/engine/page-renderer.ts`
- **`recalcStylesIncremental`:** after restyling a `_styleSelf` element whose inherited or custom-property values changed (`passesDownChange`), it adds the element's children to the pass, also as self-only.
- **`restyleDirtyElements`:** no longer expands `_styleSelf` elements to their subtree.

### 4. Grid stretch sizes stayed in item styles
**File:** `src/browser/rendering/layout-engine.ts`
**Problem:** `layoutGridContainer` "temporarily" set a stretched item's `width`/`height` in its computed style and never restored them. After a full restyle the values were gone again. After an incremental one they stayed, so the item no longer stretched and stayed fixed at its old size.
**Fix:** The item's original values are saved and restored after its layout, as the table-cell code already did.

### 5. `inline-grid` shrink-to-fit relied on the leaked sizes
**File:** `src/browser/rendering/layout-engine.ts`
**Problem:** `contentExtent` counted an auto-width grid item as filling the line, by its content only, so empty items measured 0. `measureContentWidthUncached` also laid a grid out as plain blocks.
**Fix:** A grid item counts by its box, since it fills its track. A grid is measured with `layoutGridContainer`.

## Measurements (offline probe, node, 1280×800)
- **Computed styles after the incremental path vs a forced full pass on the same DOM, just before layout2:**
  - **CNN:** 0 differences apart from width/height (101 of 3,349 elements, layout-written widths, the same before this round).
  - **GitHub:** 504 → 31 differing elements after the grid fix.
  - **BBC:** 510 → 34 after the grid fix.
  - **What's left:** the remaining differences are `width: 0px` on inline elements (spans, icons, labels), written by another layout path that hasn't been found yet.
- **CNN style2:** 4.2–4.5 s before → 41–47 ms in runs where only the `<html>` class changed. OneTrust's `<body>` edits vary by run and didn't occur in the runs measured after the change, so the `'self'` path is covered by the unit tests rather than a CNN timing.

## Files Modified
| File | Change |
|---|---|
| `src/browser/rendering/dom-tree.ts` | `StyleScope`, `styleScope` hook, `invalidateAttribute`, `_styleSelf` flag and its resets |
| `src/browser/engine/page-renderer.ts` | `attributeStyleScope`, `compoundsOf`, `compoundNeeds`, `passesDownChange`; self-only restyles pass inherited changes to children; `restyleDirtyElements` keeps self-only elements self-only |
| `src/browser/rendering/layout-engine.ts` | grid stretch sizes restored after each item; grid items count by their box in `contentExtent`; grids measured as grids |
| `tests/frame-loop-during-load-227.test.ts` | its class toggle now has a rule that names the class (an unnamed class correctly restyles nothing) |

## Files Created
| File | Purpose |
|---|---|
| `tests/attribute-invalidation-227.test.ts` | unnamed class marks nothing / named class restyles; inline style restyles its element and passes inherited changes down; `[style]`/`[class]` compounds the element matches still restyle; grid stretch sizes don't stay (3 of 4 fail with the source reverted; the compound test guards the narrowing) |

## Test Results
```
npx vitest run tests/attribute-invalidation-227.test.ts → 4 passed (3 failed with the source reverted)
npx vitest run <21 grid-related files> tests/frame-loop-during-load-227.test.ts → 747 passed
npx tsc --noEmit -p .  → exit 0
npx vitest run         → 378 files, 11,700 tests passed
```

## Next
- Find the layout path that writes `width: 0px` into inline elements' computed styles (31–101 elements per site).
- A Pad run of CNN once the device is connected.
- `:has()` on ancestors is still not invalidated by any change (as before).
