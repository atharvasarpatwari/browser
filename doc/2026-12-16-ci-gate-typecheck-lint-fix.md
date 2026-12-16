# CI Gate Green Again: Unused Service-Worker Files Removed, Lint Errors Fixed

**Date:** 2026-12-16
**Session:** "check the CI results" → "Fix them here" (after PR #16 merged into `main`)
**Status:** Completed

---

## Summary
The `typecheck + vitest` job had failed on `main` since at least 2026-11-29. Typecheck stopped on 19 errors in four unused `src/browser/service-worker/*.ts` files, and the lint step after it would also have failed (6 errors and 1,030 warnings against `--max-warnings 1000`). Removing the four files, fixing the 6 lint errors and pruning 215 unused named imports in `tests/` makes all three CI steps pass locally.

## Root Causes
### 1. Unused, non-compiling service-worker files on `main`
**Files:** `src/browser/service-worker/{background-sync,cache-strategies,push-notifications,registration}.ts`
**Problem:** These were untracked leftovers swept onto `main` by `801563c` ("save pending working-tree changes before merge"). They import `idb`, which is neither a dependency nor installed, use IndexedDB and Push APIs with the wrong types, and import a `CacheStrategy` that `cache-strategies.ts` does not export, which gives 19 `tsc` errors. Nothing imports them. The working service-worker support is in `src/browser/media/service-workers.ts`. `doc/2026-11-04-project-gap-audit.md` already flagged them as "finish or remove".
**Fix:** Deleted all four files with `git rm`.

### 2. Six lint errors
| File | Rule | Fix |
|------|------|-----|
| `src/browser/omnibox/opensearch-parser.ts:8,13` | `no-inner-declarations` | inner `function` declarations → `const` arrow functions |
| `tests/history-api.test.ts:123` | `prefer-const` | `let popState` → `const` |
| `tests/ipc-advanced.test.ts:232` | `require-yield` | disable comment: the stream handler throws before yielding on purpose |
| `tests/ipc.test.ts:169,172` | `no-loss-of-precision` | `BigInt(9007199254740993)` → `9007199254740993n` |

The last one was a real test bug. The number literal rounds to `…992` before `BigInt()` sees it, so the round-trip test never checked the value it names. With the `n` literal it checks `…993` and still passes.

### 3. Lint warnings over the CI limit (1,030 > 1,000)
**Fix:** A one-off script (not committed) removed the `@typescript-eslint/no-unused-vars` named import specifiers that ESLint reported in `tests/` (215 names in 75 files). Import statements left with no specifiers were dropped. Only test files were touched, and `tsc` plus the full vitest run confirm nothing that is still used was removed. Warnings are now 815.

## Files Modified
| File | Change |
|------|--------|
| `src/browser/omnibox/opensearch-parser.ts` | inner functions → arrow consts |
| `tests/history-api.test.ts`, `tests/ipc-advanced.test.ts`, `tests/ipc.test.ts` | lint error fixes (plus unused imports) |
| 72 other `tests/*.test.ts` files | unused named imports removed |
| `doc/README.md`, `doc/analytics.html` | index this doc |

## Files Deleted
| File | Reason |
|------|--------|
| `src/browser/service-worker/background-sync.ts` | unused, does not compile |
| `src/browser/service-worker/cache-strategies.ts` | unused, does not compile |
| `src/browser/service-worker/push-notifications.ts` | unused, does not compile |
| `src/browser/service-worker/registration.ts` | unused, does not compile |

## Files Created
| File | Purpose |
|------|--------|
| `doc/2026-12-16-ci-gate-typecheck-lint-fix.md` | This record |

## Test Results
```
Before (main @ 3e5b22f, CI run 49728557093):
  typecheck + vitest (ubuntu/macos/windows): failure (TS2307 'idb', …, all in src/browser/service-worker/)
  vite build: success   electron e2e: success
  local: npx tsc --noEmit → 19 errors; npm run lint -- --max-warnings 1000 → 6 errors, 1030 warnings, exit 1

After (local, this branch):
  npm run typecheck                      → exit 0
  npm run lint -- --max-warnings 1000    → 0 errors, 815 warnings, exit 0
  npx vitest run                         → Test Files 261 passed (261), Tests 10257 passed (10257)
```

## Verification Steps
1. Read the failing check annotations on the PR #16 run; matched them to the 2026-12-01 `main` failure.
2. Confirmed nothing imports `src/browser/service-worker/*` (grep over `src`, `tests`, `electron`, `vite.config.ts`, `public`).
3. Ran the CI steps (`typecheck`, `lint --max-warnings 1000`, `npm test`) locally after each change.

## Follow-up: flaky `electron e2e` (dropdown rows copy their link and remove history entries)
This e2e test also failed on main in runs 44437951883, 46219264354 and 46571197604, and failed again on this PR.
The cause was not timing in the test. The omnibox keeps one row per page (`canonicalDedupe`). A page indexed by the archive right after the visit
gets an archive row scored 74, which beats a one-visit history row (~62), so the history row, and with it the
"Remove from history" action, vanished whenever indexing finished before the user typed (or re-rendered it away mid-hover).

Fix (`src/browser/omnibox/omnibox.ts`, `merge`): an archive row is dropped when any other navigable row
(history, bookmark, tab, URL) offers the same page; archive rows for pages nothing else offers are unchanged.
Unit test added in `tests/omnibox-async.test.ts`. Local: typecheck exit 0, vitest 261 files / 10258 tests passed.
