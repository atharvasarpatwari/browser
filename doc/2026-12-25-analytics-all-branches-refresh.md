# Analytics Dashboard: Every Branch's Docs, Root Causes and Churn

**Date:** 2026-12-25
**Session:** Bring doc/analytics.html up to date with the whole project
**Status:** Completed

---

## Summary
The dashboard only knew the docs in the main checkout. 127 docs that exist only on other branches (or uncommitted in a worktree) are now in `DOCS`, the root-cause tracker runs to 2026-12-25 and the churn data is regenerated.

## Root Causes
### 1. Running total recorded as tests added
**File:** doc/analytics.html
**Problem:** the entry for `2026-10-07-titlebar-chrome-wiring.md` (from its worktree) had `tests:9198`, the size of the whole suite.
**Fix:** `tests:0,suite:9198`; the doc lists no new tests.

## What Changed
- `DOCS`: 540 to 667 entries, plus this doc. The 127 entries were copied from each branch's own analytics.html and carry a `branch` field, shown in the document window. Many are from the old ponytail-folder-browser branch, so not all of that work is in the current app.
- Root-cause tracker (`rcData`): 357 to 733 rows, parsed by script from the "Root Causes" sections of docs dated 2026-11-15 and later. Some rows have no Fix text, and a few docs give more or fewer rows than their own count. Rows whose doc is on another branch show the branch instead of a link.
- End-to-end runs (`e2eData`): 20 to 22 rows (2026-12-20 emulator smoke test 10/10; feature test 17 passed, 2 failed, 1 skipped).
- "In Progress" has a filter option, a badge style and its own pie color.
- `analytics-churn.js` regenerated with `node doc/gen-analytics-churn.mjs`.

## Files Modified
| File | Change |
|------|--------|
| doc/analytics.html | Entries, tracker, E2E rows, status support, totals and stamp |
| doc/analytics-churn.js | Regenerated |
| doc/README.md | Index entry |

## Files Created
| File | Purpose |
|------|--------|
| doc/2026-12-25-analytics-all-branches-refresh.md | This change log |

## Test Results
```
node doc/gen-analytics-churn.mjs -> 122 days, +550579 / -112305 lines
Browser: 668 docs, 13,490 tests, 1,678 root causes, 4,290 files, 734 tracker rows, 22 E2E runs, churn to 2026-12-25; 0 console errors
```

## Verification Steps
- Node: no duplicate `file` in `DOCS`; totals recomputed; inline scripts compile.
- Page served on 127.0.0.1 and loaded in the browser pane: rendered totals compared with the data, console checked for errors.
