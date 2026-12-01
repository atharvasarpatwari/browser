# Analytics Dashboard: Static Fallback Stats Synced to DOCS

**Date:** 2026-11-29
**Session:** Refresh doc/analytics.html hardcoded numbers
**Status:** Completed

---

## Summary
`DOCS` already covered every `doc/*.md`, but the pre-JS fallback numbers and the generated stamp were stale (2026-11-14: 419 docs). Synced them to what the inline script computes and registered this doc.

## Root Causes
None (data-only refresh). Stat-line, KPI fallbacks, footer and `GEN_DATE`/`GEN_TIME` had not been bumped as entries were appended.

| Field | Before | After |
|---|---|---|
| statDocs / kpiDocs | 419 | 439 |
| statDays | 83 | 92 |
| statTests / kpiTests | 22,013 | 33,727 |
| kpiRootCauses | 1,048 | 1,118 |
| kpiFiles | 2,701 | 2,799 |
| Generated stamp | 2026-11-14 15:19:11 | 2026-11-29 |

## Files Modified
| File | Change |
|------|--------|
| doc/analytics.html | Fallback stats, footer, GEN_DATE/GEN_TIME; DOCS entry for this doc |
| doc/README.md | Index entry |

## Files Created
| File | Purpose |
|------|--------|
| doc/2026-11-29-analytics-fallback-stats-sync.md | This change log |

## Test Results
See Verification Steps.

## Verification Steps
- Node: extract `DOCS`, check count, no duplicate `file`, two-way disk coverage, recompute totals vs HTML fallbacks.
- `node --check` on the extracted inline script.
