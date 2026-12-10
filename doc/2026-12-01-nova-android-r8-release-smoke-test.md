# R8 Release APK Signed and Smoke-Tested (Emulator)

**Date:** 2026-12-01
**Session:** "Sign the R8 release APK and run android:smoke-test against it (doc 2026-10-14-android-apps-trim-and-fixes)"
**Status:** Completed (testing only, no source changes)

---

## Summary
The 2026-10-14 trim turned on R8 and resource shrinking for release builds. Its open item was: no device run, so sign the release APK and run `npm run android:smoke-test` against it, because R8 can only fail at runtime. That run is now done on the emulator, and all 10 smoke checks pass. Logcat shows no R8-type failures (`ClassNotFoundException`, `NoSuchMethodError` and similar), and the `@JavascriptInterface` bridge works (`window.novaNative`, state snapshots, `createTab`).

## Signing
- There is still no release keystore: no `android/keystore.properties`, see `doc/android-release-signing.md`. Creating one is the owner's decision because losing it blocks future updates.
- For this test, the R8 output (`app-release-unsigned.apk`) was zipaligned and signed with the local **debug** key (`~/.android/debug.keystore`), v2+v3 only as in 2026-10-14. That is enough to run R8's output. It is not a store-ready signature.

## Test Results
```
npx vite build && node android/scripts/copy-web.mjs
android/: gradlew.bat --no-daemon -q :app:assembleRelease       → app-release-unsigned.apk 1,647,556 B
zipalign -f -p 4 app-release-unsigned.apk app-release-aligned.apk
apksigner sign --ks ~/.android/debug.keystore --ks-key-alias androiddebugkey --v1-signing-enabled false
  --out app-release-signed.apk app-release-aligned.apk          → 1,654,520 B
apksigner verify --min-sdk-version 26 → Verifies (v2 true, v3 true, v1 false)
aapt dump badging → package com.nova.browser, versionCode 117, versionName 2.16

node android/scripts/device-smoke-test.mjs --serial emulator-5554 --package com.nova.browser
  --apk android/app/build/outputs/apk/release/app-release-signed.apk
Tier 1  [PASS] adb reachable; device authorized; APK found (1.6 MB); install -r Success;
        launched (cold start 8,529 ms); boot markers present; activity resumed
Tier 2  [PASS] window.novaNative installed; ChromeStateSnapshot shape (1 tab, homeUrl about:newtab);
        createTab() reflected (tabs 1 → 2)
All checks passed.

adb shell dumpsys package com.nova.browser → pkgFlags=[ HAS_CODE ALLOW_CLEAR_USER_DATA ALLOW_BACKUP ]  (no DEBUGGABLE)
adb logcat -d --pid=<app> | grep ClassNotFound|NoSuchMethod|NoSuchField|AbstractMethod|FATAL|AndroidRuntime|engine:ERROR|Uncaught → none
```

## Notes
- Tier 2 reached the WebView devtools socket even on a release build. The cause is the emulator, a userdebug image (`ro.debuggable=1`) where WebView exposes devtools in every app. The app itself is not debuggable (no `DEBUGGABLE` flag). So this run does not settle 2026-11-05 check #3 ("release build exposes no devtools socket"); that needs a user build such as the Pad.
- The emulator already had `com.nova.browser` installed with the same debug signature, so `install -r` replaced it in place. The debug package `com.nova.browser.debug` was not touched.

## Files Created
| File | Purpose |
|------|--------|
| `doc/2026-12-01-nova-android-r8-release-smoke-test.md` | This record |
