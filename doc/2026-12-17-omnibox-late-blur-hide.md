# Omnibox Dropdown Hidden by a Stale Blur Timer (Flaky "dropdown rows" E2E)

**Date:** 2026-12-17
**Session:** "Debug it here": the `electron e2e` failure on `main` after PR #17
**Status:** Completed

---

## Summary
The e2e test "dropdown rows copy their link and remove history entries" failed intermittently on CI (hover timed out because the history row vanished). The cause was a real UI bug: leaving the address bar schedules a hide 150 ms later, and that hide ran even if the user had clicked back in and typed by then, wiping the new rows. The delayed hide now skips when the input has focus again.

## Root Causes
### 1. Delayed hide after blur ignores refocus
**File:** `src/ui/components/address-bar/address-bar.view.ts`
**Problem:** The input's blur handler ran `setTimeout(() => this.hideSuggestions(), 150)` unconditionally. `openPage` in the e2e helpers ends with Enter, which blurs the input. On a fast runner, the page loaded, the test focused the omnibox, typed `quasar` and the rows rendered, all inside those 150 ms. Then the old timer hid the dropdown while focus was still in the input. Nothing re-typed, so the history row never came back and `row.hover()` timed out. A slow runner passed (the timer fired before the typing), which is why it was flaky and never reproduced locally or under CPU throttling.

CI evidence (temporary instrumentation, removed):
```
42ms mut display=block input=quasar focus=nova-addressbar-input rows=[search:quasar | history:…/quasar]
62ms mut display=none  input=quasar focus=nova-addressbar-input rows=[]
```
On the same fast runner, 8 of 10 repeated samples of the same flow lost the row the same way. On an earlier, slower runner, 10 of 10 kept it.

**Fix:**
```ts
setTimeout(() => { if (document.activeElement !== this.inputElement) this.hideSuggestions(); }, 150);
```

### Ruled out on the way
- Late online suggestions re-rendering the dropdown: the profile's `enableSearchSuggestions: false` was intact and no request left 127.0.0.1.
- Window losing OS focus: the dropdown survives `BrowserWindow.blur()`.
- The engine-offer chip from `/quasar`'s OpenSearch link: it does not re-query the dropdown.

## Files Modified
| File | Change |
|------|--------|
| `src/ui/components/address-bar/address-bar.view.ts` | delayed blur hide skips when the input is focused again |
| `tests/address-bar-omnibox.test.ts` | +1 regression test (fails without the fix) |
| `doc/README.md`, `doc/analytics.html` | index this doc |

## Files Created
| File | Purpose |
|------|--------|
| `doc/2026-12-17-omnibox-late-blur-hide.md` | This record |

## Test Results
```
npx vitest run tests/address-bar-omnibox.test.ts   → 48 passed
  same, with the view fix reverted                  → 1 failed (expected 'none' to be 'block')
npm run typecheck                                   → exit 0
npm run lint -- --max-warnings 1000                 → 0 errors, 815 warnings
npx vitest run                                      → 261 files, 10259 tests passed
npx playwright test --config=playwright-electron.config.cjs → 16 passed (local)
```

## Verification Steps
1. Reproduced on CI with temporary logging of every dropdown render, plus a 10× repeat spec, on draft PR #18. Both were removed before the final commit.
2. Confirmed the regression unit test fails without the fix.
3. Full local e2e suite; CI on PR #18 for the final check.
