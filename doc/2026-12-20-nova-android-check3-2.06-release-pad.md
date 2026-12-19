# Feature-Test Check #3 on the Rebuilt 2.06 Release (OnePlus Pad)

**Date:** 2026-12-20
**Session:** Run feature-test check #3 ("release build exposes no WebView devtools socket", `2026-11-05-nova-android-emulator-test-results.md` #3) on the 2.06 release APK.
**Status:** Completed. PASS on the Pad (user build).

---

## Summary

`Nova-2.06.apk` was built on 2026-11-10 but not kept. It was rebuilt from `a9f4ffb` (the commit that set 2.06 / versionCode 107) and signed with the debug key. The check ran on the OnePlus Pad, not on the emulator. NovaEmu is a `userdebug` image (`ro.debuggable=1`), where WebView opens a devtools socket for every app, so there the check can only SKIP (`2026-12-18-nova-android-check3-release-apk-emulator.md`).

On the Pad (`ro.debuggable=0`):
- The debug app had a devtools socket.
- The 2.06 release had none, even with a page (`https://example.com`) rendered in its engine WebView.

**PASS.**

## Root Causes
None (no bug).

## Files Modified
| File | Change |
|------|--------|
| `doc/README.md` | index row |
| `doc/analytics.html` | DOCS entry + fallback stats |

## Files Created
| File | Purpose |
|------|--------|
| `doc/2026-12-20-nova-android-check3-2.06-release-pad.md` | This report |
| `doc/img/2026-12-20-nova-2.06-release-pad-example.png` | 2.06 release on the Pad with example.com rendered while the socket was checked |

## Test Results
```
git worktree add --detach <scratchpad>/nova206 a9f4ffb   (web bundle is checked in at 2.06)
gradlew assembleRelease                                   BUILD SUCCESSFUL in 4m 36s
zipalign -p 4; apksigner sign (debug.keystore, v1 off)
apksigner verify --print-certs Nova-2.06.apk  -> CN=Android Debug (SHA-256 57ef071a…)
aapt dump badging -> com.nova.browser versionCode 107 / 2.06; manifest has no android:debuggable

Pad IZ9HSSBUYHG6G6AU: ro.debuggable=0
com.nova.browser.debug (2.16-debug)  pid 6936  webview_devtools_remote_6936 present (1)
adb uninstall com.nova.browser (2.16, needed: no downgrade on a user build); adb install Nova-2.06.apk -> Success
com.nova.browser 2.06  pkgFlags=[ HAS_CODE ALLOW_CLEAR_USER_DATA ALLOW_BACKUP ]
  home screen (native UI)          pid 7996  socket 0
  VIEW https://example.com         [render] ... — https://example.com   socket 0
  sockets on device: webview_devtools_remote_6936 only (the debug app)
check #3: debug socket=true, release socket=false, pid=7996 -> PASS
```

## Verification Steps
- Checked the release socket a second time after a page had rendered, so a WebView certainly existed in the 2.06 process. A socket opened only on WebView creation would have shown there.
- Afterwards the 2.16 release (versionCode 117, same signer) was reinstalled: `adb install -r` → Success. Uninstalling for the downgrade cleared the release app's data on the Pad (tabs, history). The debug app was not touched.
- The temporary worktree was unregistered (`git worktree list` no longer shows it). Some of its files are left in the scratchpad because Windows refused to delete them.
