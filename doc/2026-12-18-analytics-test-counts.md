# Analytics Dashboard — Every Session's Test Count Checked

**Date:** 2026-12-18
**Session:** "Add all the test case number": fill in every session's `tests` count in `doc/analytics.html` (main checkout `E:\nova_1`)
**Status:** Completed

---

## Summary
I checked every session's `tests` value logged as 0 (155) and every one at suite size (7). Tests Added is now **12,234** (this checkout showed 90,510).
- **The zeros were almost all right.** Only `2026-08-01-gap-implementations.md` had added tests (11). The other 154 sessions added none: they fixed or ran existing tests, or were plans, audits, merges or device checks.
- **Suite-sized counts:** the 7 are back to their real counts.
- **Broken page:** a comma dropped in a merge had stopped the whole dashboard script from running. It's restored.
- **Lost entries:** 4 docs whose `DOCS` entries had been lost are registered again, which adds the BBC fix's 3 tests.
- **Suite total:** the line under the title used to show Tests Added under a "Total Suite Tests" label. It now shows the real number of tests in the project, **11,702**, from the latest full `npx vitest run`.

## Root Causes
### 1. Fixes to `analytics.html` keep getting overwritten
**File:** `doc/analytics.html`
**Problem:** The 2026-12-13 and 2026-12-17 sessions both corrected the suite-sized counts. Each left `analytics.html` uncommitted in the shared main checkout and committed only its change log. The 2026-12-17 merges of PRs #13, #15 and #18 (ending at `a598fa9`) brought the older file back, which:
- undid both fixes;
- dropped 4 `DOCS` entries;
- put Tests Added back above 90,000.

**Fix:** Re-applied the counts and the entries (below). The fix only lasts once it's committed on `main`.

### 2. A merge resolution dropped a comma in `DOCS`
**File:** `doc/analytics.html`, committed in `a598fa9`, which is also `origin/main`
**Problem:** One entry ran straight into the next with no comma. `DOCS` threw `SyntaxError: Unexpected token '{'`, so none of the dashboard's script ran. Every chart and table was empty, and the KPIs showed stale static numbers.
**Fix:**
```js
-{file:"2026-11-29-analytics-fallback-stats-sync.md",…,filesModified:2,filesCreated:1}
+{file:"2026-11-29-analytics-fallback-stats-sync.md",…,filesModified:2,filesCreated:1},
 {file:"2026-10-13-native-http-client-gaps-closed.md",…
```

## Changes
### 1. The 155 sessions logged as 0
Method:
1. A script (`count-tests.cjs`) took the test files each doc names, preferring its Files Created/Modified tables.
2. It counted net added `it(`/`test(`/`@Test` lines in git commits from the doc's date (±1 day).
3. I calibrated it against the 294 sessions that already have counts. It matched only **58% exactly**: early sessions shared large batch commits, so one commit's tests got credited to several docs.

So the git count was only a lead. Each session was decided from its own doc's Files Created/Modified rows and test-result lines:

| Group | Sessions | `tests` |
|---|---|---|
| Added tests that were never counted | 1 | `2026-08-01-gap-implementations.md` → **11**. The doc lists WebP decode ×3, sticky ×2, will-change ×4 and page-renderer ×2, and git agrees (11). |
| Plans (status Planned) that name tests they intend to write | 18 | 0 |
| Completed plans whose tests are counted on the implementing doc | 2 | 0. `quic-wire-correctness-plan.md` → `2026-09-06-quic-wire-correctness.md` (24); `2026-10-18-nova-element-dom-apis-plan.md` → `2026-10-18-nova-android-1.15-element-dom-apis-find-focus.md` (11) |
| Fixed failing tests, updated assertions or imports, ran suites; audits, merges; scratch tests later deleted | 61 | 0 |
| Name no test file: device checks, docs, tooling, in progress | 73 | 0 |

### 2. Suite-sized counts set back
| Entry | Was | Now | Evidence |
|---|---|---|---|
| `2026-11-22-full-test-sweep-open-root-causes.md` | 11,647 | 0 | Sweep only, see `2026-12-13-analytics-refresh.md` |
| `2026-12-01-nova-bigint-and-dialog-element.md` | 11,543 | 4 | ″ |
| `2026-12-01-nova-document-queryselector-head.md` | 11,539 | 1 | ″ |
| `2026-12-01-nova-ad-blocker-first-party-path-rules.md` | 11,538 | 2 | ″ |
| `2026-11-30-nova-media-query-em-units.md` | 11,520 | 1 | ″ |
| `2026-11-04-main-reconciliation.md` | 10,255 | 0 | ″ |
| `2026-12-01-tsc-service-worker-idb-dead-code.md` | 10,256 | 0 | Its "Tests 10256 passed" is the whole suite; it wrote no tests |

### 3. Lost `DOCS` entries restored
| Doc | `tests` |
|---|---|
| `2026-12-17-nova-inline-image-aspect-ratio-and-floated-grid.md` | 3: one per bug, two in `grid-layout-176`, one in `bing-scripts-221` |
| `2026-12-17-e2e-dropdown-history-row-retry.md` | 0: an existing e2e test was hardened |
| `2026-12-17-analytics-data-refresh.md` | 0 |
| `2026-12-13-analytics-refresh.md` | 0. Its first registration said 1, but that session added no test cases. |

### 4. Fallbacks and stamps
The static KPI and stat-line fallbacks now match what the page renders:

| KPI | Value |
|---|---|
| Docs | 509 |
| Tests Added | 12,234 |
| Root causes | 1,284 |
| Files touched | 3,315 |
| Avg tests / session | 35 |
| Days | 108 |

The Generated stamp and the footer both read `2026-12-18 20:52:59`.

**Cross-check:** the 2026-12-17 session got 12,221 for 507 docs on its own. 12,221 + 11 (gap-implementations) + 2 (`2026-12-18-nova-google-header-tabs.md`) = **12,234**.

### 5. The stat line shows the real suite total
The line under the title said "12,234 Total Suite Tests", but 12,234 is Tests Added. It now shows **11,702**, the latest full `npx vitest run`, logged in `2026-12-18-nova-google-header-tabs.md`.
- **New optional `DOCS` field `suite`:** a session that runs the full suite records its pass count there. This gives the number a proper home; until now sessions were putting it in `tests`.
- **What the page shows:** the newest entry's `suite`, with a tooltip naming the run and its doc.

```js
-  animateCount(document.getElementById('statTests'),totalTests);
+  const suiteRun=DOCS.filter(d=>d.suite).sort((a,b)=>a.date.localeCompare(b.date)||a.suite-b.suite).pop();
+  if(suiteRun){const el=document.getElementById('statTests');animateCount(el,suiteRun.suite);el.parentNode.title=…;}
```
The project's other tests are not in that number: the Electron end-to-end tests (48), which have their own section, and the Android tests (57).

## Files Modified
| File | Change |
|------|--------|
| `doc/analytics.html` | 8 `tests` values, missing `DOCS` comma, 5 `DOCS` entries, `suite` field and stat-line script, static fallbacks, Generated stamp, footer |
| `doc/README.md` | Indexed this log; Conventions note for `suite` |

## Files Created
| File | Purpose |
|------|---------|
| `doc/2026-12-18-analytics-test-counts.md` | This change log |

## Test Results
```
Headless Chromium (Playwright 1.61.1), file:///E:/nova_1/doc/analytics.html
before: DOCS SyntaxError: Unexpected token '{'   (same at HEAD and origin/main, a598fa9)
after:  errors: 0 | Chart.js loaded | churn table rows: 114
        kpiDocs 509 | kpiTests 12,234 | kpiRootCauses 1,284 | kpiFiles 3,315 | kpiAvgTests 35
        statDocs 509 | statDays 108 | statGenerated 2026-12-18 20:52:59
        footer: "Auto-generated from doc/ — 2026-12-18 20:52:59 (refreshed)"
suite total (after section 5):
        errors: 0 | statTests 11,702 | kpiTests 12,234 (unchanged)
        statTests tooltip: "Tests in the latest full npx vitest run logged in doc/: 11,702 on 2026-12-18 (2026-12-18-nova-google-header-tabs.md)"

DOCS: 509 entries, 0 duplicates | 489 dated docs on disk, 0 unregistered
      0 entries >= 5,000 tests (largest: 1,741, the CSS5 rewrite)

git counter calibration: 294 sessions with logged counts -> exact 170 (58%), within 1: 188 (64%)
```

## Verification Steps
1. Parsed `DOCS` line by line to find the missing comma, and confirmed HEAD and `origin/main` have it too.
2. Ran the git counter over the 155 zero and 7 suite-sized sessions. Because its calibration was weak (58%), its numbers were used only as leads.
3. Read each candidate doc's Files Created/Modified rows and test-result lines, and decided each session from them (table above).
4. Applied all edits in one script that aborts if the file changes mid-edit. Set the fallbacks from the rendered page.
5. Loaded the page in headless Chromium: 0 errors, all dated docs registered, no suite-sized counts left.

## Still Open
- These fixes are uncommitted in the shared main checkout. That is how the 12-13 and 12-17 fixes were lost. GitHub `main` (`a598fa9`) still has the broken comma.
- Commit `06f1950` on `claude/android-2.17` also registers the BBC doc. When that branch merges, check `DOCS` for a duplicate entry.
