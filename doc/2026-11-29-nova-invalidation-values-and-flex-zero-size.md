# Invalidation by Attribute Values, Decoded Class Escapes, Flex Zero-Size Leak; Regression Run

**Date:** 2026-11-29
**Session:** "improvise the android app" + "run a regression test": finishing [2026-11-27-nova-attribute-invalidation.md](2026-11-27-nova-attribute-invalidation.md)
**Status:** Completed (offline; the Pad was not connected)

---

## Summary
A comparison of the incremental style path against a forced full pass on the same DOM still showed 31–101 elements per site with `width: 0px` written by layout. On a larger CNN variant (3,915 elements) the consent class on `<html>` still restyled the whole page (style2 4.3 s). Both are fixed:
- **CNN offline:** style2 4.3 s → **83 ms** (dirty 3,915 → 17).
- **Same-DOM comparison:** **0** differing elements on CNN, GitHub, BBC and MDN, widths and heights included.

## Root Causes
### 1. A zero flex main size stayed in the item's style
**File:** `src/browser/rendering/layout-engine.ts`
**Problem:** The flex main-size override is set when `item.mainSize >= 0` but was restored only when `> 0`. Every flex item that came out 0 wide (empty spans, icons, collapsed ad slots) kept `width: 0px` as if authored. Once it got content it stayed 0 wide, unless a full restyle happened to rebuild its style.
**Fix:** It is restored on the same `>= 0` condition.

### 2. `[class…]` compounds counted however the class changed
**File:** `src/browser/engine/page-renderer.ts`
**Problem:**
- `[class*="__section"]`-style compounds have no tag, so they "matched" `<html>`.
- So did compounds whose class test sits in `:not(…)`/`:is(…)`.

Any class change on `<html>` therefore restyled everything.
**Fix:**
- `compoundNeeds()` now also returns the compound's attribute tests (operator, value, `i` flag), including those inside its parenthesized arguments.
- `attributeTestPasses()` evaluates `=`, `~=`, `|=`, `^=`, `$=`, `*=` and presence.
- A compound whose tests of the changed attribute give the same result for the old and new value is skipped.
- `ponytail:` a test inside `:has()` is of a descendant, which would restyle an ancestor. No attribute change marks ancestors (as before).

### 3. Hex-escaped class selectors made every class change count
**Problem:** `.\31 0` wasn't decoded, so last round treated any such selector as naming every class.
**Fix:** `cssUnescape()` decodes `\XX ` hex and `\c` escapes. Class and id names in selectors are read with an escape-aware identifier pattern (`IDENT`).

## Measurements (offline probe, node, 1280×800)
| Site | elements | style2 before | style2 after | same-DOM differences vs full pass |
|---|---|---|---|---|
| CNN | 3,915 | 4,291–4,417 ms | 83 ms | 0 |
| GitHub | 2,138 | 686–1,425 ms | 836 ms | 0 |
| BBC | 2,785 | 6–7 ms | 7 ms | 0 |
| MDN | 832 | 1–2 ms | 2 ms | 0 |

## Files Modified
| File | Change |
|---|---|
| `src/browser/rendering/layout-engine.ts` | flex main-size override restored when the main size is 0 |
| `src/browser/engine/page-renderer.ts` | `cssUnescape`, `IDENT`/`CLASS_RE`/`ID_RE`, `attributeTestPasses`; `compoundNeeds` returns tests; compounds whose tests can't change are skipped |
| `tests/attribute-invalidation-227.test.ts` | +2 tests: an empty flex item keeps `width: auto`; value tests, `:not()` arguments and a hex-escaped class (`.\31 0`) |

## Files Created
None.

## Test Results (regression run)
```
npx tsc --noEmit -p .  → exit 0
npx vitest run         → 378 files; 11,701 passed, 1 failed: compat-mode-219 "steps aside while a menu of the window is open"
                         (a timing flake under load: 12/12 passed in each of 3 runs on its own; it doesn't touch the changed code)
npx vitest run tests/attribute-invalidation-227.test.ts → 6 passed (the flex test fails with layout-engine.ts reverted)
npx playwright test --config=playwright-electron.config.cjs (fresh vite build)
  → 18 of 21 passed. The 3 failures are the tests that read the OS clipboard ("dropdown rows copy their link…",
    "text on a rendered page can be selected, copied…", "right-clicking a rendered page offers its links…"):
    each got "" from clipboard.readText(). The Windows clipboard was unavailable system-wide at the time
    (PowerShell Set-Clipboard / Get-Clipboard: "Requested Clipboard operation did not succeed").
```

## Next
- A Pad run of CNN/GitHub/BBC with this and the previous round (not connected this session).
- ~~Re-run the three clipboard E2E tests once the clipboard works again.~~ Done 2026-11-30: clipboard working again; fresh `npx vite build`, then `npx playwright test --config=playwright-electron.config.cjs -g "<the 3 titles>"` → 3 passed (40.5s).
