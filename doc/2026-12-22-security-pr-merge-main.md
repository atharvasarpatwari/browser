# Security PR: Merge main, macOS-Only Attack Test Failure Fixed

**Date:** 2026-12-22
**Session:** Open a PR for `claude/test-cases-security-hacks-bbd647` (the 19 December security fixes) and fix its first CI failure
**Status:** Completed

---

## Summary
The code of the 19 December security fixes (`2026-12-19-critical-security-fixes.md`) had never left a local branch, although its change logs reached `main` in PR #22. Merged `origin/main` into the branch and opened PR #25. One new attack test then failed on macOS CI only, because it relied on the operating system to refuse a 1 TB buffer. It now asks for a size V8 itself refuses.

The merge conflicted only in `doc/README.md` and `doc/analytics.html`. `main`'s version was kept: it already had every row and entry the branch adds.

## Root Causes
### 1. Huge-allocation test depended on the operating system
**File:** `tests/security-attacks.test.ts` (A6)
**Problem:** The test expects `new ArrayBuffer(2 ** 40)` to throw. Node passes that size to the OS. Windows and Linux refuse it, but macOS only reserves address space and grants it, so the script returned `'no error'`. This was the branch's first run on macOS.

The app is not affected. Its hosts are Chromium-based and have a limit of their own, so they refuse 1 TB on every OS:

| Host | `2 ** 40` bytes | Refused by |
|------|-----------------|------------|
| Electron 41.7.1 (the desktop app) | `Invalid array buffer length` | V8's limit (32 GB) |
| Chromium 149 (what Android WebView is built on) | `Invalid array buffer length` | V8's limit |
| Node 20 on Windows (tests) | `Array buffer allocation failed` | the OS |
| Node 22 on macOS (tests) | granted | nothing |

**Fix:** Ask for `2 ** 53` bytes, which is past V8's limit in Node too, so the OS is never asked. The test still checks what it was written for: an oversized request fails inside the page, not in the engine.
```ts
expect(p.run(iife(`try { new ArrayBuffer(2 ** 53); return 'no error'; } catch (e) { return 'caught'; }`))).toMatch(/^(caught|ERR)/);
```

## Files Modified
| File | Change |
|------|--------|
| `tests/security-attacks.test.ts` | A6 asks for `2 ** 53` bytes |
| `doc/README.md` | Merge resolution; indexed this log |
| `doc/analytics.html` | Merge resolution; this log's DOCS entry; fallback stats |

## Files Created
| File | Purpose |
|------|---------|
| `doc/2026-12-22-security-pr-merge-main.md` | This change log |

## Test Results
```
CI on 5343549 (the merge, before the test fix), full suite, 395 files:
  ubuntu-latest   12027 passed | 87 expected fail (12114)
  windows-latest  12027 passed | 87 expected fail (12114)
  macos-latest    1 failed | 12026 passed | 87 expected fail (12114)
  electron e2e and vite build: pass
npx tsc --noEmit → exit 0
npx vitest run tests/security-attacks.test.ts (after the fix) → 280 passed | 87 expected fail (367)
gradlew :app:testDebugUnitTest → 69 tests, 0 failures
```

## Verification Steps
- The attack tests against `main` without the security fixes: 10 fail. All of them pass on the branch.
- A6 with `ArrayBuffer` patched to grant `2 ** 40`, as macOS does: the old test fails with CI's error at the same line, the new one passes.
- `new ArrayBuffer(2 ** 53)` in Node 20 and Electron 41: `Invalid array buffer length`, V8's own refusal.
- The macOS run after the fix is in PR #25's CI. Nothing here was checked on a device.
