# Critical Security Fixes: Nova's Page Frame, JWT Checks and the Pure-JS SHA Behind SRI

**Date:** 2026-12-19
**Session:** Fix the critical holes in `2026-12-19-security-attack-catalog.md`.
**Status:** Completed. Not checked on a device.

---

## Summary

- **Fixed:**
  - the UI XSS that let a web page run script in Nova's own frame (VULN-06, and VULN-07 in the same function);
  - the JWT forgeries (VULN-21 `alg: none` / RS256 unchecked; VULN-42 an XOR stand-in for HMAC that never signed the payload);
  - VULN-22 (missing `iss`/`aud` skipped the checks), because it sits in the same `verify()`.
- **Found and fixed on the way:** the engine's pure-JS SHA-512 skipped every block after the first, and its SHA-384 was SHA-512 cut short. That code is what Android uses (its WebView has no Node crypto). So on Android every `integrity="sha384-…"` script, the usual CDN form, failed Subresource Integrity and never ran, and HS512 was wrong.
- **VULN-01** (built-ins shared across pages) **is not exploitable in the app as shipped**:
  - The single `PageRenderer` puts built-ins back when a page is replaced (`snapshotSharedPrototypes`).
  - It drops the old page's event loop before the next page's scripts run.
  - A new test drives two pages through one real `PageRenderer` and confirms it.
  - VULN-01 is downgraded to latent / Low. It only matters if two pages ever run scripts at once.

## Root Causes

### 1. A web page's address written as markup into Nova's script-enabled frame (VULN-06, VULN-07)
**File:** `src/ui/pages/browser-window.ts`

**Problem:**
- `handleContentForUrl()` and the fallback branch of `renderSpecialPage()` built their pages with `${url}` / `${page}` / `${parsed.hostname}` interpolated raw.
- `ContentRenderer.renderHtml()` writes that HTML into an iframe sandboxed `allow-same-origin allow-scripts`.
- A page running `location.href = 'about:<img src=x onerror=…>'` therefore ran script with Nova's own origin:
  - on Android, with `NovaCookies` / `NovaFetchBridge` in reach;
  - on desktop, with `parent.nova.require('fs')` in reach.

**Fix:** every interpolation in those templates goes through the existing `escapeHtml()` (`src/browser/devtools/devtools-page.ts`):
```ts
<h2 style="margin:0 0 8px;">${escapeHtml(parsed.protocol.replace(':', '').toUpperCase())} Protocol</h2>
<p style="margin:0;word-break:break-all;max-width:500px;">${escapeHtml(url)}</p>
…
<p style="margin:0;">${escapeHtml(page)}</p>
```
The rest of the file writes only static markup through `innerHTML`; `renderError()` already uses `textContent`.

### 2. JWT signatures: unknown algorithms passed, and the "HMAC" signed only the header (VULN-21, VULN-42)
**File:** `src/browser/auth/jwt-manager.ts`

**Problem:**
- `verifySignature()` returned `true` for any `alg` other than HS256/HS512, so `none` and RS256 passed. The token picks its own `alg`.
- `hmacSign()` was `key[i] ^ data[i]` over 32/64 bytes. The base64 header alone fills those bytes, so:
  - the payload was never signed;
  - one token revealed the key's first 32 bytes.

**Fix:** a real HMAC (RFC 2104) on the engine's synchronous SHA. Web Crypto's is async, and `verify()` is sync. Only HS256 and HS512 are accepted, both for verifying and for signing:
```ts
function hmac(hash: 'sha256' | 'sha512', key: Uint8Array, data: Uint8Array): Uint8Array {
  const block = hash === 'sha512' ? 128 : 64;
  const k = new Uint8Array(block);
  k.set(key.length > block ? shaDigest(hash, key) : key);
  … // (k ^ 0x36) || data, then (k ^ 0x5c) || inner digest
}
…
if (algorithm !== 'HS256' && algorithm !== 'HS512') return false;
return this.timingSafeEqual(this.hmacSign(signingInput, secret, algorithm), jwt.rawSignature);
```
`sign()` with another algorithm now throws. It used to sign with HS256 under the requested header.

### 3. A token without `iss` / `aud` passed issuer and audience checks (VULN-22)
**File:** `src/browser/auth/jwt-manager.ts`

**Problem:** the checks ran only `if (… && jwt.payload.iss !== undefined)`, so leaving the claim out skipped them.

**Fix:** when the caller asks for an issuer or audience, a missing claim is a mismatch:
```ts
if (options?.issuer && jwt.payload.iss !== options.issuer) return { valid: false, … };
const audiences = aud === undefined ? [] : Array.isArray(aud) ? aud : [aud];
```

### 4. Pure-JS SHA-512 dropped every block after the first; SHA-384 used SHA-512's starting values
**File:** `src/browser/media/subresource-integrity.ts`

**Problem:**
- `sha512Core` stepped through the message by 80 words per block instead of 16, so inputs of 112 bytes or more were hashed from their first block only.
- `shaDigest('sha384')` was SHA-512 cut to 48 bytes.
- Against `node:crypto` over 0–299-byte inputs: SHA-384 was wrong for all 300 lengths and SHA-512 for 188. This only shows where there is no Node crypto, i.e. the Android WebView.

**Fix:** the loop steps by 16 words, SHA-384 starts from its own starting values (FIPS 180-4 §5.3.4), and the duplicated fallback in `shaDigest` is one path:
```ts
for (let chunk = 0; chunk < words.length; chunk += 16) { // 16 words per 128-byte block
…
if (algorithm === 'sha256') return sha256Core(content);
return algorithm === 'sha384' ? sha512Core(content, IV384).slice(0, 48) : sha512Core(content, IV512);
```
`shaDigest` is now exported for the JWT HMAC.

### VULN-01: investigated, not changed
- **What it was:** built-in prototypes are one set per engine. The catalog's test created two global environments that were alive at once, and one poisoned `Object.prototype.toString` for the other.
- **What the app does:**
  - `main.ts` builds one `PageRenderer`.
  - Its `executeAllScripts` disposes the previous page's environment first. That disposal runs the restore that `snapshotSharedPrototypes()` registered.
  - It also sets `pageEventLoop = null`, so the old page's timers and callbacks are never pumped again.
  - Only then does it create the next page's environment.
- **New test A8:** one real `PageRenderer`, evil page then bank page. The evil page re-poisons from `setTimeout`, `setInterval`, a `requestAnimationFrame` loop, a delayed promise chain, a `MutationObserver` and `pagehide`/`unload` listeners. The bank page sees pristine built-ins, and so does a fresh context 400 ms later.
- **What's left:** the VULN-01 tests stay as `it.fails` with the label **latent**. They will matter if pages ever run scripts at the same time, for example live background tabs.

## Still open from the catalog
- **VULN-04:** a page can navigate to `about:` / `nova:` / `file:`.
- **VULN-08:** Nova's frame still has `allow-scripts` with `allow-same-origin`.

Both are High. Chain 1 now stops at the escaping step, but closing 04 and 08 would remove the next variant. The other open items are unchanged; see the catalog's severity index.

## Files Modified

| File | Change |
|------|--------|
| `src/ui/pages/browser-window.ts` | `escapeHtml()` on every interpolation in `handleContentForUrl()` and the `renderSpecialPage()` fallback |
| `src/browser/auth/jwt-manager.ts` | Real HMAC-SHA256/512; unknown `alg` refused when verifying and signing; required `iss`/`aud` when asked for |
| `src/browser/media/subresource-integrity.ts` | SHA-512 block step 80 → 16; SHA-384 starting values; one fallback path; `shaDigest` exported |
| `tests/security-attacks.test.ts` | VULN-06/07/21/21b/22/22b/42 flipped from `it.fails` to `it`. New tests: A8 (two pages through one `PageRenderer`), J10 (pure-JS SHA-256/384/512 vs `node:crypto`), L3 (HS256/HS512 equal `createHmac`, including a 200-byte key), L4 (signing RS256 refused). VULN-01 relabelled latent. |
| `android/app/src/main/assets/**` | Engine bundle rebuilt (`npx vite build`, `node android/scripts/copy-web.mjs`). The new `main-Dmf46aOb.js` contains the escaped templates and the SHA-384 starting values. `JwtManager` is not in the Android bundle (the app does not import it). |
| `doc/2026-12-19-security-attack-catalog.md` | Status, counts and severity index updated for the fixes |
| `doc/README.md`, `doc/analytics.html` | Index row and DOCS entry |

## Files Created

| File | Purpose |
|------|--------|
| `doc/2026-12-19-critical-security-fixes.md` | This change log |

## Test Results

```
npx vitest run tests/security-attacks.test.ts tests/jwt-manager.test.ts tests/openid-connect-provider.test.ts
  tests/browser-window-native-tablet.test.ts tests/saved-pages-236.test.ts tests/security-protocols.test.ts
  tests/security-layer.test.ts tests/android-native-bridge.test.ts
  first run: L3 failed. Cause: the pure-JS SHA-512 bug (root cause 4), reached because the attack
    tests' fake window.nova makes loadNodeBuiltin fall back.
  after fixing it: Test Files 8 passed (8); Tests 501 passed | 87 expected fail (588)

The 3 source files swapped back to HEAD, tests/security-attacks.test.ts run, then restored:
  10 failed | 270 passed | 87 expected fail (367)
  The 10 failures: VULN-06, VULN-07, J10, VULN-21, VULN-21b, VULN-22, VULN-22b, L3, L4, VULN-42.
  So each fixed-hole test fails on the old code.

Pure-JS digests vs node:crypto, inputs of 0–299 bytes, window.nova.require stubbed to return null:
  before: sha256 0/300 wrong, sha384 300/300 wrong, sha512 188/300 wrong (from 112 bytes up)
  after:  0/300 wrong for all three

tests/security-attacks.test.ts: 280 passed | 87 expected fail (367)
npx tsc --noEmit -p .  → 0 errors
npx eslint (the 3 sources + the test file) → 0 errors
  (3 warnings in browser-window.ts at lines 445 and 1147, which this change did not touch)
npx vite build → built in 5.57 s; node android/scripts/copy-web.mjs → "Bridge injected"
npx vitest run (full suite, exit 0)
  Test Files  393 passed (393)
       Tests  11977 passed | 87 expected fail (12064)
    Duration  362.89s
```

### Full test run, 2026-12-20 (every suite in the repo, on this branch)

Two other sessions shared this 4-core, 11.8 GB machine during the vitest run. Worktree `ecstatic-fermi-f08bd5` was running its own full vitest suite, and another worktree was running a Gradle build. Suites that measure time ran after that load ended, or were re-run alone.

```
npx vitest run (full suite)
  Test Files  1 failed | 392 passed (393)
       Tests  1 failed | 11976 passed | 87 expected fail (12064)
    Duration  783.52s (about twice the usual, because of the other sessions' load)
  The 1 failure: tests/search-performance.test.ts, "keeps every kind of index query within the index
    budget": Bm25Index 3-char prefix p95 35.02 ms > 30 ms. The test's own calibration measured x2.9
    contention, just under its x3.0 skip threshold. This branch does not touch the search code.
npx vitest run tests/search-performance.test.ts (alone)  → 16 passed (16)

npx tsc --noEmit -p .   → 0 errors
npx eslint src/ tests/  → 0 errors, 816 warnings
  (the 3 in files this branch touches are on lines it did not change)

cd android; gradlew.bat :app:testDebugUnitTest --rerun :app:assembleDebug
  BUILD SUCCESSFUL in 1m 46s; 68 tests in 11 classes, 0 failures, 0 errors (AttackSurfaceTest: 11)
  app-debug.apk (15.5 MB) contains assets/assets/main-Dmf46aOb.js, the fixed engine bundle

emulator -avd NovaEmu -no-snapshot-load -no-snapshot-save -no-audio -no-boot-anim
  -gpu swiftshader_indirect -no-window   → booted in 112 s
  (the OnePlus Pad stayed attached but was not used, because the feature test uninstalls the app first)
node android/scripts/device-smoke-test.mjs --serial emulator-5554 --package com.nova.browser.debug
  10/10 passed, cold start 5648 ms
node android/scripts/emulator-feature-test.mjs --serial emulator-5554 --package com.nova.browser.debug --ui
  Summary: 17 passed, 2 failed, 1 skipped (the same totals as 2026-11-05)
  FAIL #5 geolocation: "3: Timeout expired" (the emulator never produces a fix; same as 2026-11-05)
  FAIL #13 launch window colour (the software GPU cannot paint in time; same as 2026-11-05)
  SKIP #3 release build has no devtools socket (needs a signed release APK)
  Passed, among others: #2 a javascript: link from another app is ignored; #15 cookies survive a
    restart and incognito cookies are isolated; #16 NovaCookies hides HttpOnly cookies from scripts.
  Without --package, both scripts drive com.nova.browser, which is not the debug build
    (com.nova.browser.debug). The first runs here did that: the smoke test checked an older install,
    and the feature test's reset uninstalled that install from the emulator. The results above are
    the re-runs with --package.

npx playwright test -c playwright.config.cjs --reporter=list --output <scratchpad>
  50 passed (1.1m): tests/Compatibility_spec.cjs in chromium, firefox, webkit, mobile-safari, mobile-chrome
npm run build:web && npx playwright test -c playwright-electron.config.cjs --reporter=list --output <scratchpad>
  21 passed (2.6m)
  (--output and the list reporter keep the tracked test-results/.last-run.json unchanged)

cd native; PATH=/c/mingw64/bin:$PATH cargo test -p nova-net --features http
  lib: 20 passed; integration: 11 passed; doc tests: 0
  (`npm run test:native` as written fails here: it finds C:\MinGW's 32-bit dlltool first and stops
  in windows-sys; see 2026-07-27-native-build-backbone.md. nova-bindings has no tests of its own.)
```

## Verification Steps
1. Probe before changing VULN-01: two pages through one real `PageRenderer`. Bank saw `[object Object]|1-2` while the page loaded, and so did an independent fresh context after 1.5 s, with the evil page's interval, frame, promise, observer and unload hooks all set. That became test A8.
2. Each fixed-hole test fails against the HEAD sources (the revert check above).
3. The Android bundle was rebuilt. It contains `${ha(t.protocol…)} Protocol` and `<p style="margin:0;">${ha(e)}`, where `ha` is `escapeHtml` after minification, and the SHA-384 starting value (14680500436340154072n).
4. Full vitest suite: 393 files green, 12,064 tests (the analytics entry's `suite` value).
5. Device run (2026-12-20): the debug APK was built and run on NovaEmu. Smoke test 10/10; feature test 17 passed, 2 failed, 1 skipped, the same as 2026-11-05. Not done: a run on the OnePlus Pad (left alone because the feature test uninstalls the app first), and feature check #3 (needs a signed release APK).
