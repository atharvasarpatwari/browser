# Analytics Dashboard: Unregistered Docs Added, Test Counts Fixed Again, Churn and E2E Refreshed

**Date:** 2026-12-17
**Session:** "add all the new data to the analysis page" (main checkout `E:\nova_1`)
**Status:** Completed

---

## Summary
`doc/analytics.html` now has every change log in `doc/`, the right `tests` counts, Code Churn through 2026-12-17 and the latest e2e runs. Tests Added drops from 90,508 to **12,221** because the suite-sized `tests` values are fixed again. No layout or style changes.

## Root Causes
### 1. The 2026-12-13 test-count fix never reached main
**File:** `doc/analytics.html` (`DOCS`)
**Problem:** `2026-12-13-analytics-refresh.md` corrected six entries that had logged the whole `npx vitest run` total as `tests`. Only its change log was committed. The `analytics.html` edits were lost, and the doc itself was never added to `DOCS`. A seventh entry, `2026-12-01-tsc-service-worker-idb-dead-code.md`, has the same mistake: 10,256 is the suite size, and that session deleted dead code and added no tests.
**Fix:** The same values as on 2026-12-13, plus the new one:

| Entry | Was | Now |
|---|---|---|
| `2026-11-22-full-test-sweep-open-root-causes.md` | 11,647 | 0 |
| `2026-12-01-nova-bigint-and-dialog-element.md` | 11,543 | 4 |
| `2026-12-01-nova-document-queryselector-head.md` | 11,539 | 1 |
| `2026-12-01-nova-ad-blocker-first-party-path-rules.md` | 11,538 | 2 |
| `2026-11-30-nova-media-query-em-units.md` | 11,520 | 1 |
| `2026-11-04-main-reconciliation.md` | 10,255 | 0 |
| `2026-12-01-tsc-service-worker-idb-dead-code.md` | 10,256 | 0 |

### 2. Docs missing from `DOCS`
`2026-12-13-analytics-refresh.md` and `2026-12-17-e2e-dropdown-history-row-retry.md` were indexed in `README.md` but not registered on the page. Both are added, along with this log.

## Changes
- **E2E Runs** (`e2eData`): added the 2026-12-17 Electron runs: 16/16 for the omnibox blur fix (PR #18), and 21/21 after `npm audit fix`.
- **Code Churn:** `node doc/gen-analytics-churn.mjs` regenerated `analytics-churn.js` with 114 days through 2026-12-17 (+534,269 / −109,758 lines). It had ended on 2026-12-12.
- **Static fallbacks** resynced to `DOCS`:

| Field | Before | After |
|---|---|---|
| Docs | 503 | 507 |
| Days | 107 | 107 |
| Tests Added | 90,508 | 12,221 |
| Root Causes | 1,274 | 1,281 |
| Files Touched | 3,290 | 3,306 |

- **Stamps:** `GEN_DATE`, `GEN_TIME`, `statGenerated` and the footer now show the refresh time.

## Files Modified
| File | Change |
|------|--------|
| `doc/analytics.html` | 3 DOCS entries, 7 `tests` corrections, 2 e2e rows, resynced fallbacks and stamps |
| `doc/analytics-churn.js` | Regenerated (114 days through 2026-12-17) |
| `doc/README.md` | Indexed this log |

## Files Created
| File | Purpose |
|------|---------|
| `doc/2026-12-17-analytics-data-refresh.md` | This change log |

## Test Results
```
every doc/*.md except README.md is in DOCS → 0 missing
DOCS entries with tests >= 5000 → 0
page opened in the browser: 0 console errors; KPIs 507 docs, 12,221 tests, 1,281 root causes, 3,306 files
```
