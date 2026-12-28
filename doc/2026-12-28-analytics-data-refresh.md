# Analytics Dashboard: Data Refresh to 2026-12-28

**Date:** 2026-12-28
**Session:** Bring doc/analytics.html up to date
**Status:** Completed

---

## Summary
Three docs that exist only on other branches were added, 16 branch labels corrected, and the root-cause tracker, end-to-end runs, git graph and churn data brought to 2026-12-28.

## Root Causes
None (data refresh).

## What Changed
- `DOCS`: 676 to 679 entries, plus this doc. Added content width, script scroll observers and table placement.
- `2026-12-25-nova-content-width.md` is listed as "In Progress": the doc says Completed, but its results are still the placeholders `RESULTS` and `OLDRUN`.
- Branch labels now point to `claude/nova-2.21` or to main on GitHub where the work has moved there.
- Root-cause tracker: 734 to 809 rows, from docs dated 2026-12-20 and later that had none.
- End-to-end runs: 22 to 23 (2026-12-26, Electron, 18 passed; three clipboard tests and the fidelity audit left out).
- Git graph (687 to 710 commits), git totals and churn: `node doc/gen-analytics-churn.mjs`.

## Known Gaps
`2026-12-20-nova-bbc-empty-ad-slot.md` and `2026-12-20-nova-faster-style-pass.md` have no tracker rows, and `2026-12-26-nova-2.20.md` has 10 of 13: the parser could not read those causes.

## Files Modified
| File | Change |
|------|--------|
| doc/analytics.html | Entries, labels, tracker, runs, git data, totals and stamp |
| doc/analytics-churn.js | Regenerated |
| doc/README.md | Index entry |

## Files Created
| File | Purpose |
|------|--------|
| doc/2026-12-28-analytics-data-refresh.md | This change log |

## Test Results
```
node doc/gen-analytics-churn.mjs -> 125 days, +554956 / -110144 lines
Coverage: every doc on disk, on a branch or in a worktree has exactly one entry
Browser (before this entry was added): 679 docs, 13,760 tests, 1,754 root causes, 809 tracker rows, 23 runs, 710 commits; 0 console errors
```

## Verification Steps
- Node: no duplicate `file`, totals recomputed, inline scripts compile.
- Page served on 127.0.0.1 and loaded in the browser pane, before and after this entry was added.
