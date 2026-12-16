# Merge origin/main into claude/ecstatic-fermi-f08bd5 (PR #13 Reconciliation)

**Date:** 2026-11-29
**Session:** "go ahead, merge main and push" (PR [atharvasarpatwari/browser#13](https://github.com/atharvasarpatwari/browser/pull/13) reported conflicts)
**Status:** Completed

---

## Summary
Before the merge the branch was 157 commits ahead of `origin/main` and 46 behind, and GitHub reported PR #13 as conflicting. `origin/main` was merged in with `--no-ff`:
- 18 files conflicted;
- the rest merged automatically: `electron/main.cjs`, `package.json`, `page-renderer.ts`, the address and bookmark bar views, `settings-page.ts`, `styles.css` and three test files.

The Android web bundles were regenerated from the merged source, not hand-merged.

## Conflict Resolutions
| File | Resolution |
|---|---|
| `src/browser/navigation/router.ts` | both route lists: `nova://devtools` (this branch) and `nova://offline`, `research`, `dashboard`, `privacy` (main) |
| `src/browser/networking/resource-loader.ts` | this branch's document `accept` header, form POST body and content type, conditional revalidation (`if-none-match`/`if-modified-since`) and POST→GET on 303; main's own timeout controller (`signal = timeoutController.signal`, `timeoutMs`) |
| `src/app/main.ts` | both: `page.setDocumentLoader(...)` (Nova Search backfill) and `page.setExtensions(...)` (main) |
| `src/ui/pages/browser-window.ts` | `setSettingsService` runs `refreshIndexNotice()` and main's keyboard-navigation wiring; `refreshIndexNotice` stays its own method; both `setDocumentLoader` and `setExtensions` |
| `src/ui/layout/desktop-layout.ts` | this branch's frameless layout (no in-page title bar: the Windows frame draws one, and `buildTitleBar` was removed here) with main's `tab-strip` class on the tab row |
| `electron/preload.cjs` | both bridges: `app`, `downloads`, `compat` (this branch) and `secureStorage` (main); all are already in the exposed object |
| `android/scripts/emulator-feature-test.mjs` | this branch's U2–U4 and geolocation checks (the ones run against the current app). The automatic merge had declared `menuItem` twice: main's copy (with waits) was kept. main's `dismissDialog`, which could tap "Allow" on a permission dialog, was unused after that and was removed (the kept U4 declines the dialog) |
| `doc/2026-11-08-nova-android-1.96-…md` | this branch's device re-run section (main had none) |
| `doc/README.md` | union of the rows, then de-duplicated by doc file across the whole table: 450 rows (this branch 427 unique, main 421, 23 only on main); 102 duplicate rows dropped |
| `doc/analytics.html` | `DOCS` entries union by `file` (464, no duplicates); this branch's E2E-runs card plus main's cadence card; the header and KPI counters are this branch's (both are recomputed from `DOCS` when the page loads); `rcData` is this branch's line verbatim (main had no root cause this branch lacked) |
| `android/app/src/main/assets/**` | all old hashed bundles removed; `npx vite build` and `node android/scripts/copy-web.mjs` regenerated the bundles and the bridge-injected `index.html` |

### A mistake caught during the merge
The first `rcData` resolution re-serialized the JSON. That turned `<\/script>` back into `</script>`, which ended the inline script early. A parse check of each analytics script caught it, and the original line was restored. All 6 scripts parse afterwards.

## Known Issue Carried In From main (not changed here)
`src/browser/service-worker/*.ts` arrived on main in 801563c ("chore(doc): save pending working-tree changes before merge"). The files:
- import `idb`, which is not a dependency and not installed;
- are imported by nothing;
- give 19 `tsc` errors, on main as well.

Every other file type-checks. The options are to add `idb` and finish the files, or to exclude or remove the directory. That's a decision for whoever owns that work.

## Removed by main's Dead-Code Cleanup (9f965ba), Taken As Is
The merge deletes 16 source files and their 11 test files that main removed as dead code: the shadow render `pipeline/`, `pdf-viewer`, `web-apis-permissions`, `dom-token-list`, `native/http-client` and a few others. That's why the suite drops from 378 files / 11,702 tests before the merge to 372 / 11,535. Nothing on this branch imported them, and `tsc` reports no missing module for them. `src/browser/omnibox/`, also on main's list, stays: this branch's search work changed it, so git kept it.

## Files Modified
All the conflicted files above. Created: this change log.

## Test Results
```
npx tsc --noEmit -p .  → only the 19 errors in src/browser/service-worker/* (present on main; see above)
npx vitest run         → 372 files, 11,535 tests passed
node --check electron/preload.cjs android/scripts/emulator-feature-test.mjs → ok
analytics.html inline scripts (6) → node --check ok
cd android && gradlew :app:assembleDebug → app-debug.apk built (16.2 MB)
```
