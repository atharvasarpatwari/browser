# Restore the Nightly Auto-To-Do Merge the main Reconciliation Dropped

**Date:** 2026-11-08
**Session:** "add to the to-do part whether or not I click on the code; make sure all the to-do list is updated till now"
**Status:** Completed

---

## Summary
The nightly scheduled task writes `doc/analytics-todos.js` (`window.AUTO_TODOS`), but `analytics.html` had stopped loading and merging it, so **none** of the generated tasks ever appeared in "Tomorrow's To-Do List" regardless of interaction. Restored the `<script src="analytics-todos.js">` tag and the `mergeAutoTodos()` function/call that commit `e08aced` originally added and the 2026-11-04 main-reconciliation union-merge silently dropped (the same merge that broke the DOCS array and left `analytics.html.pre-repair.bak`).

## Root Causes
### 1. The AUTO_TODOS merge code was lost in the union-merge
**File:** `doc/analytics.html`
**Problem:** `loadTodos()` only reads localStorage; nothing referenced `window.AUTO_TODOS` or loaded `analytics-todos.js` (`grep AUTO_TODOS doc/analytics.html` → no match). The scheduled task's output was written nightly but never displayed.
**Root cause:** commit `e08aced` ("Feed nightly 22:00 auto-generated tasks into analytics.html to-do list") added a script tag and a `mergeAutoTodos()` step after `loadTodos()`. The 2026-11-04 reconciliation of the two diverged `main` histories was done with a union merge that dropped both hunks.
**Fix:** re-added, verbatim from `e08aced`:
- `<script src="analytics-todos.js"></script>` after the Chart.js tag.
- `mergeAutoTodos()` — merges each `AUTO_TODOS` key once (tracked in `nova_todos_auto_seen`), so ticking/deleting a task keeps it from coming back — called between `loadTodos()` and `renderTodos()`.

## Files Modified
| File | Change |
|------|--------|
| `doc/analytics.html` | re-add analytics-todos.js script tag + `mergeAutoTodos()` and its call; add DOCS index entry |

## Files Created
| File | Purpose |
|------|--------|
| `doc/2026-11-08-restore-auto-todos-merge.md` | this change log |

## Test Results
```
Headless check of the recovered mergeAutoTodos() against the real feed (doc/analytics-todos.js, 6 tasks):
  first open merged: 6 | second open merged: 0 | list size: 6
  priorities: high,high,high,high,medium,medium
  OK: 6 tasks merge once, re-open adds none
```
Live browser render not captured: `file://` access was declined and a local static server is blocked in this environment. Logic is a verbatim recovery of the previously-shipped `e08aced` code; the merge step was verified headlessly.

## Verification Steps
1. `grep AUTO_TODOS doc/analytics.html` before → no match (confirmed the regression).
2. `git show e08aced -- doc/analytics.html` → recovered the exact lost hunks.
3. Re-applied both hunks; node harness mirrored the page globals and ran `mergeAutoTodos()` twice against the current feed (result above).
