# Check #3 on the Signed 2.02 Release: No Devtools Socket (OnePlus Pad)

**Date:** 2026-12-22
**Session:** Run feature-test check #3 ("release build exposes no WebView devtools socket", `2026-11-05-nova-android-emulator-test-results.md` #3) with the signed Nova-2.02 release APK. It had been SKIP for lack of a release APK.
**Status:** Completed. **PASS** on the Pad. Two other items from the same request were already done (see Notes).

---

## Summary
- **Device:** the Pad, not the emulator. NovaEmu is a `userdebug` image (`ro.debuggable=1`), where WebView opens a devtools socket for every app, release builds included. On it the check can only SKIP (`2026-12-18-nova-android-check3-release-apk-emulator.md`). The Pad is a user build (`ro.debuggable=0`).
- **APK:** the 2.02 release build from 2026-12-20 (`27b5343`, versionCode 103, R8 release, debug-key signed, no `android:debuggable`). It was built under the temporary package `com.nova.browser.t202` (`2026-12-20-nova-android-2.02-cnn-pad-timing.md`), so it installed next to 2.17 without touching the user's app or data.
- **Result:**
  - the debug app (control) has its socket;
  - the 2.02 release has none on its home screen;
  - the 2.02 release has none after rendering https://example.com in its WebView.

## Notes: the other two items in the request
- **"Finish Nova Android 2.07: ad-block test still scores 0%":** already done. WIP `0a0cf4b` was finished as `b3ccbc6` with its change log (`2026-11-11-nova-android-2.07-ad-block-test-hosts-fetch-rejects.md`). Later scores: 2.08 97%; 2.09 100% on the OnePlus Pad in compatibility mode; 2.11 100% in the engine. All of it is in `origin/main`.
- **"Fix stored XSS in research-page.ts:440":** already fixed in `92d961b` (`2026-12-15-research-report-ordered-list-xss.md`). Line 440 on `main` reads `${this.inlineMarkdown(num[1])}`.

## Files Modified
| File | Change |
|------|--------|
| `doc/README.md` | index row |
| `doc/analytics.html` | DOCS entry, stats synced |

## Files Created
| File | Purpose |
|------|--------|
| `doc/2026-12-22-nova-android-check3-2.02-release-pad.md` | This report |

No source code was changed.

## Test Results
```
Pad: IZ9HSSBUYHG6G6AU, ro.debuggable=0
aapt: com.nova.browser.t202 versionCode 103 / 2.02; manifest 'debuggable' matches: 0
apksigner: SHA-256 57ef071a… (debug key)
adb install Nova-t202.apk -> Success

control  com.nova.browser.debug  pid 21881  webview_devtools_remote_21881: 1
2.02     com.nova.browser.t202    pid 7618   home screen:              0
2.02     com.nova.browser.t202    pid 7618   after rendering example.com ([render] html 8 · css 7 · style 19 ...): 0
sockets on the device: webview_devtools_remote_21881 only
-> PASS

adb uninstall com.nova.browser.t202 -> Success; com.nova.browser still 2.17
```
