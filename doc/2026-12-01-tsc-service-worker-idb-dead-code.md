# Remove dead `src/browser/service-worker/` (phantom `idb` dependency) — 19 tsc errors fixed

**Date:** 2026-12-01
**Session:** Gap-audit tooling fix on `main` — `tsc --noEmit` failing on uninstalled `idb` import
**Status:** Completed

---

## Summary
`src/browser/service-worker/*` imported `idb` (not in `package.json`), producing 19 `tsc --noEmit` errors. The directory is dead/speculative code — nothing in `src/`, the Electron desktop build, or the Android/Capacitor web bundle imports it. Deleted the directory; `tsc` is now clean and the vitest suite still passes.

## Root Cause
**File:** `src/browser/service-worker/{background-sync,cache-strategies,push-notifications,registration}.ts`
**Problem:** The four files were added speculatively (PWA service-worker support) but never wired into any code path. `background-sync.ts` imports `idb`, which was never added to `package.json`, so `tsc` reported `TS2307: Cannot find module 'idb'` plus 18 cascading type errors (implicit `any`, `null` checks, missing DOM SW types, a bad `CacheStrategy` export, etc.).

**Evidence it is dead code:**
- The only references to `service-worker/` anywhere in the repo are the files' own `@file` header comments. No barrel/`index.ts`, no import from `src/app/main.ts`, no Electron (`desktop/`) or Android (`android/`) entry point.
- The separate, live module is `src/browser/media/service-workers` (plural) — a different implementation, re-exported from `src/browser/media/index.ts` and tested in `tests/web-apis.test.ts`. Unaffected.
- `idb` appears nowhere else in `src/`. The `'idb-open'`/`'idb-transaction'` strings in `src/common/ipc/capability-gate.ts` are capability-name literals, not the npm package.
- The 2026-11-29 merge change log already flagged this: *"tsc clean except src/browser/service-worker (idb not installed)."*

## Add-vs-Remove Decision
**Removed.** Ponytail/YAGNI: deleting four unused files is a smaller, lower-risk diff than adding a new runtime dependency (`idb`) plus fixing the remaining 18 type errors to prop up code no one calls. Removing it also eliminates the phantom dependency entirely. If PWA background-sync is wanted later, it can be reintroduced with `idb` installed and actually wired in.

## Files Modified
| File | Change |
|------|--------|
| `doc/README.md` | Added index row for this change log |
| `doc/analytics.html` | Added DOCS entry for this change log |

## Files Created
| File | Purpose |
|------|---------|
| `doc/2026-12-01-tsc-service-worker-idb-dead-code.md` | This change log |

## Files Deleted
| File | Reason |
|------|--------|
| `src/browser/service-worker/background-sync.ts` | Dead code; imported uninstalled `idb` |
| `src/browser/service-worker/cache-strategies.ts` | Dead code |
| `src/browser/service-worker/push-notifications.ts` | Dead code |
| `src/browser/service-worker/registration.ts` | Dead code |

## Test Results

`npx tsc --noEmit` (before, on `main`): 19 errors across the 4 files.

`npx tsc --noEmit` (after delete):
```
(no output — exit code 0)
```

`npx vitest run` (after delete):
```
Test Files  261 passed (261)
      Tests  10256 passed (10256)
   Duration  292.00s
```

## Verification Steps
1. Ran `npx tsc --noEmit` on the branch — reproduced the 19 errors, all in `src/browser/service-worker/*`.
2. Grepped the whole repo (`*.ts/js/tsx/jsx/html/json`) for imports of `service-worker/` — only self-referencing `@file` comments; confirmed `media/service-workers` (plural) is the live, separate module.
3. Confirmed `idb` is absent from `package.json` and unused elsewhere in `src/`.
4. `git rm -r src/browser/service-worker/`, re-ran `npx tsc --noEmit` → 0 errors.
5. Ran `npx vitest run` → 261 files / 10256 tests pass.
