# TODO.md In-Flight Items Re-Verified

**Date:** 2026-12-10
**Session:** Checked whether TODO.md's in-flight list (last updated 2026-10-12) is still true
**Status:** Completed

---

## Summary
Checked the six in-flight claims against the main checkout (`main`, HEAD 4e252d6), git history and later docs. Two are stale (uncommitted Android work, Rust networking wiring). The other four still hold, and auto-update is worse than the TODO said. TODO.md updated to match. No source code changed.

## Findings
| Claim | Verdict | Evidence |
|---|---|---|
| Large uncommitted Android cleanup | Stale | `git status -- android` shows nothing. The only uncommitted files are under `doc/` plus `test-results/.last-run.json`. |
| Android manual checklist open | Still true, partly covered | No full run recorded (gap audit 2026-11-04 agrees). The emulator plan (`8736805`) ran 21 pass / 2 fail (emulator limits) / 2 skip. |
| Two permission managers | True | `src/browser/media/permission-manager.ts` (imported by media/index, security-layer, privacy-gate) and `src/browser/security/permission-manager.ts`. |
| Extensions load but don't run | True | Nothing outside `src/browser/extensions/` imports `messaging.ts`, `content-scripts.ts`, `background-scripts.ts` or `storage-api.ts`. |
| Rust networking half done | Mostly stale | Native HTTP has been wired since 2026-10-11, with a JS fallback (`src/app/main.ts`: `isNativeAvailable() ? NativeHttpClient : RawSocketHttpClient`). Still open: the win/arm64 jobs commented out in `native-build.yml`. |
| No code signing | True | `electron-builder.yml` has no certificate config. |
| Auto-update untested | True, and worse | 2026-12-06 Windows smoke test: `AUTO_UPDATE_UNAVAILABLE (electron-updater not bundled)`. Gap audit 7.3: `applyUpdate()` reports a fake install. |
| No Android release key | True | There is no `android/keystore.properties` or `.jks`. The R8 smoke test (2026-12-01) used the debug key. |

## Files Modified
| File | Change |
|------|--------|
| TODO.md | Last-updated bumped; Android-uncommitted and native-HTTP items ticked; notes on manual checklist and auto-update |
| doc/README.md | Index entry |
| doc/analytics.html | DOCS entry |

## Files Created
| File | Purpose |
|------|--------|
| doc/2026-12-10-todo-inflight-verification.md | This log |

## Test Results
```
No source code changed, so no test run. Verification used read-only commands: git status / git log / git ls-files, plus grep over src/, native/, android/ and doc/.
```
