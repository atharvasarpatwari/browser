# E2E: Dropdown History-Row Test Retries the Hover (PR #6 CI)

**Date:** 2026-12-17
**Session:** PR #6 electron e2e red: "dropdown rows copy their link and remove history entries"
**Status:** Completed (test hardened; app-side cause not confirmed)

---

## Summary
PR #6 (f94822c) failed `electron e2e` twice (run 49960822938 and its re-run, job 154007303166) on the dropdown history-row test. The same test failed on main itself at 37c7c32 (run 49960641094), so it is not caused by the crawler work in this PR. The hover is now inside the test's retry block, which re-types if the row went away.

## Root Cause (partial)
**File:** tests/e2e/search-electron.spec.ts
**Problem:** The CI log shows the history row found (`id="address-bar-suggestion-1"`, second row), then "element was detached from the DOM" during `row.hover()`, and no row for the next 30 s. Reproduced in a unit setup (history entry without a title, page indexed in the archive): the remote search suggestions come from a slow provider (DuckDuckGo, scores 70–50). When they arrive the dropdown re-renders and the one-visit history row moves from second to last place, so the hovered element is replaced. Locally (no outbound network, no remote rows) the test always passes. Why the row never came back on the Windows runner is not confirmed. Possibly the input lost focus there; blur hides the dropdown after 150 ms.
**Fix:** The type → visible → hover → copy-button-visible sequence is one `toPass` block (45 s), with a 500 ms wait for slow providers before hovering. If the row is lost, the test types again.

## Files Modified
| File | Change |
|------|--------|
| tests/e2e/search-electron.spec.ts | hover and copy-button check moved inside the retry |
| doc/README.md | index entry |

## Files Created
| File | Purpose |
|------|--------|
| doc/2026-12-17-e2e-dropdown-history-row-retry.md | this change log |

## Test Results
```
npx eslint tests/e2e/search-electron.spec.ts → 0 errors
npm run build:web; xvfb-run npx playwright test --config=playwright-electron.config.cjs -g "remove history" (Linux) → passed 3/3 (2.3–2.5 s)
```
The same change belongs on main, which has the same failing test.
