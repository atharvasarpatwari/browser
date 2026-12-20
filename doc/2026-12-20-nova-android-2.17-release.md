# Nova Android 2.17 Release

**Date:** 2026-12-20
**Session:** Android 2.17 round, phase 4: version bump, release build, install on the OnePlus Pad, smoke test
**Status:** Completed

---

## Summary

Nova 2.17 (versionCode 118) was built as a release APK. It is signed with the same local Android Debug key as 2.16 and saved as `Nova-2.17.apk` in the repo root (untracked). It is installed over `com.nova.browser` on the OnePlus Pad with its data kept. The smoke test passed its install and launch tier. Its CDP tier can't run on a release build on a user device, by design; NPR was loaded in the release app instead.

## What 2.17 contains (since 2.16)

| Change | Doc |
|------|------|
| BBC's lead card: inline images keep their aspect ratio; floated grids shrink to content | `2026-12-17-nova-inline-image-aspect-ratio-and-floated-grid.md` |
| Google's tabs: flex items and right floats measured correctly; out-of-flow boxes don't widen a shrink-to-fit parent | `2026-12-20-nova-google-tabs-stale-absolute-boxes.md` |
| Wikipedia's infobox: floats obey min-width / max-width | `2026-12-20-nova-float-min-max-width.md` |
| NPR and BBC: background shorthand resets, no UA `color-scheme` default, a time budget per host callback, stale paint after a move | `2026-12-20-nova-npr-bbc-tablet-fixes.md` |
| Faster style pass (Wikipedia style step −28% on the tablet) | `2026-12-20-nova-faster-style-pass.md` |
| BBC's empty ad slot hidden while the ad blocker is on | `2026-12-20-nova-bbc-empty-ad-slot.md` |
| Text centred in its line; NPR's Donate button; SVG sprite icons; flex/grid min-height | `2026-12-20-nova-text-centring-npr-icons.md` |

## Steps and results

### 1. Version
**File:** `android/app/build.gradle`: `versionCode 117 → 118`, `versionName "2.16" → "2.17"`.

### 2. Release build and Android unit tests
```
npx vite build && node android/scripts/copy-web.mjs && (cd android && ./gradlew.bat --no-daemon -q :app:assembleRelease :app:testDebugUnitTest)
-> exit 0; app-release-unsigned.apk 1,660,220 bytes (2.16: 1,613,560); assets/assets/main-DnOEW8RV.js bundled
-> testDebugUnitTest: 57 tests, 0 failures, 0 errors
```
The build's copy of the web bundle in `android/app/src/main/assets` was restored afterwards.

### 3. Signing
No `android/keystore.properties` exists, so `assembleRelease` is unsigned. As for 2.16, the APK was checked with `zipalign -c -p 4` (already aligned) and signed with `apksigner` using `~/.android/debug.keystore` (alias `androiddebugkey`).
```
apksigner verify --print-certs Nova-2.17.apk
Signer #1 certificate DN: C=US, O=Android, CN=Android Debug
Signer #1 certificate SHA-256 digest: 57ef071a9d0d2ab6d7e4e8068464debb0349bfef966e18919d4f64985e53b88a   (same as Nova-2.16.apk)
```

### 4. Install on the OnePlus Pad (IZ9HSSBUYHG6G6AU)
```
before: com.nova.browser versionCode=117 versionName=2.16
adb install -r Nova-2.17.apk -> Success
after:  com.nova.browser versionCode=118 versionName=2.17 lastUpdateTime=2026-12-20 09:54:50
```
`install -r` keeps the app's data; nothing was cleared.

### 5. Smoke test
```
node android/scripts/device-smoke-test.mjs --adb <sdk>/platform-tools/adb.exe --package com.nova.browser --serial IZ9HSSBUYHG6G6AU
Tier 1: [PASS] adb, device, APK installed, app launched (cold start 1232ms), boot log markers, activity resumed
Tier 2: [FAIL] window.novaNative bridge is installed (no CDP socket)
```
- Tier 2 drives the engine page over the WebView devtools socket. The Pad is a user build (`ro.debuggable=0`), and the release app isn't debuggable (`pkgFlags=[ HAS_CODE ALLOW_CLEAR_USER_DATA ALLOW_BACKUP ]`). So no `webview_devtools_remote_*` socket exists while it runs (`/proc/net/unix` has none). This is the expected behaviour. It settles the 2026-11-05 check #3, "release build exposes no devtools socket", on real hardware. The 2026-12-01 emulator run couldn't settle it because the emulator is a userdebug image.
- Instead, NPR was loaded from the release app's own address bar: Donate button, sprite icons and header render as in the debug build.
- Note: with `--package com.nova.browser`, Tier 1 still installs the *debug* APK (`com.nova.browser.debug`, `install -r`). It re-installed the same debug build and did not touch the release app.
- Without `--adb`, the script can't find adb unless platform-tools is on `PATH`.

## Branch state
PR #21 merged the earlier 2.17 commits into `main` (`33e2c79`) during this session. The remote `claude/android-2.17` also has `56cd106` (merge of main) and `b0e2514` (test margin, change log). This branch's newer commits (682bb2c, 558fc0f, e691ade and this one) are not pushed. Pushing them will need a merge of `origin/claude/android-2.17` first (doc/README.md and doc/analytics.html will conflict). `main`'s extra commits change no `src/` file, so the 2.17 APK has the same app code.

## Files Modified
| File | Change |
|------|--------|
| `android/app/build.gradle` | versionCode 118, versionName "2.17" |

## Files Created
| File | Purpose |
|------|---------|
| `Nova-2.17.apk` (repo root, untracked) | Signed 2.17 release APK |
| `Nova-2.17.apk.idsig` (repo root, untracked) | v4 signature written by apksigner |
| `doc/2026-12-20-nova-android-2.17-release.md` | This change log |

## Test Results
```
npx vitest run (before the release build, idle machine): Test Files 392 passed (392), Tests 11721 passed (11721)
gradlew :app:testDebugUnitTest: 57 tests, 0 failures, 0 errors
device-smoke-test Tier 1: 7 PASS, 1 WARN (dist/ newer than the debug APK); Tier 2: no devtools socket on a user build (expected)
```
