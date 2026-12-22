# Feature-Test Check #3 on the Emulator With a Signed Release APK

**Date:** 2026-12-18
**Session:** Re-run emulator feature-test check #3 ("release build exposes no WebView devtools socket") now that a signed release APK exists. It was SKIP in `2026-11-05-nova-android-emulator-test-results.md` #3 for lack of one.
**Status:** Completed. Still SKIP on the emulator, now for the image (debuggable), not the APK. Answered on a user build instead: PASS on the OnePlus Pad (2026-12-15).

---

## Summary

The requested `Nova-2.02.apk` was not on disk. It was built and signed on 2026-11-09 but not kept, and a search of `E:\nova_1`, Downloads, Desktop and Documents found nothing. The user chose the current signed release instead: `app-release-signed.apk`, 2.16 / versionCode 117, signed with the Android Debug key, built 2026-12-13.

On NovaEmu the release app opens a `webview_devtools_remote_<pid>` socket just like the debug app. This is the image, not Nova:
- NovaEmu is `sdk_gphone64_x86_64`, `ro.build.type=userdebug`, `ro.debuggable=1`. On such builds WebView turns devtools on for every app.
- Nova never calls `WebView.setWebContentsDebuggingEnabled` (no match in `android/app/src/main/java`).
- The release package has no DEBUGGABLE flag (`flags=[ HAS_CODE ALLOW_CLEAR_USER_DATA ALLOW_BACKUP ]`).

Check #3 already handles this case and reports SKIP ("device build is debuggable"). An emulator can only answer it with a `user` image (a Play Store system image).

The question itself is answered on a user build. On 2026-12-15, the same release build on the OnePlus Pad (`ro.debuggable=0`) had no devtools socket, while the debug build had one: **PASS** (`2026-12-13-nova-android-r8-release-smoke-test-pad.md`, addendum).

## Root Causes
None (no bug). The earlier SKIP reason "no release APK" is replaced by "debuggable emulator image".

## Files Modified
| File | Change |
|------|--------|
| `doc/README.md` | index row |
| `doc/analytics.html` | DOCS entry + fallback stats |

## Files Created
| File | Purpose |
|------|--------|
| `doc/2026-12-18-nova-android-check3-release-apk-emulator.md` | This report |

## Test Results
```
emulator-5554 (NovaEmu): ro.debuggable=1, ro.build.type=userdebug, ro.build.tags=dev-keys
apksigner verify --print-certs app-release-signed.apk -> CN=Android Debug; aapt: com.nova.browser 117 / 2.16

com.nova.browser.debug  pid 6071  webview_devtools_remote_6071 present (1)
adb install -r app-release-signed.apk -> Success
com.nova.browser        pid 6305  webview_devtools_remote_6305 present (1)   flags: no DEBUGGABLE
grep setWebContentsDebuggingEnabled android/app/src/main/java -> no matches

check #3 logic (emulator-feature-test.mjs): releaseSocket && ro.debuggable=1 -> SKIP
Reference, user build (OnePlus Pad, 2026-12-15): debug socket=1, release socket=0 -> PASS
```

## Verification Steps
- Ran the check's steps by hand rather than the script. The script's setup uninstalls and reinstalls from `android/app/build/outputs/apk/debug/app-debug.apk`, which this checkout hasn't built. Its check #3 branch for this outcome is a fixed SKIP.
- Emulator state afterwards: `com.nova.browser` is now the 2026-12-13 release build. Before, it was the 2026-12-01 build, which has the same version and signer. `com.nova.browser.debug` is unchanged.
