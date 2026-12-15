# Same Download Link Works Again (Android)

**Date:** 2026-12-15
**Session:** Fix the re-download bug found in `2026-12-13-nova-android-download-device-check.md`: once a link had downloaded, tapping it again did nothing.
**Status:** Completed

---

## Summary

After an attachment download, the empty stand-in page that `NovaFetchBridge` returns to the engine is now marked `Cache-Control: no-store`. The engine's ResourceLoader no longer keeps that page under the file's URL, so every tap on the same link reaches the server and downloads a new copy. Checked on the OnePlus Pad: 2 repeat navigations and 3 tap → Back → tap rounds each downloaded, giving `report (3).pdf` … `report (8).pdf`.

## Root Causes

### 1. The download stand-in page was cached under the file's URL
**File:** `android/app/src/main/java/com/nova/browser/NovaFetchBridge.kt`
**Problem:** On a `Content-Disposition: attachment` response, the bridge gives the connection to `NativeDownloader` and answers the engine's fetch with an empty `200 text/html` page. That answer had no `Cache-Control`, so ResourceLoader stored it with its 5-minute default lifetime. The next navigation to the same URL was answered from that cache (`[render] html 0 ms`), and no request reached the bridge or the server. A different URL (`?n=2`) worked.
**Fix:** ResourceLoader already skips `no-store` responses (`resource-loader.ts`, "no-store is never kept"), so the stand-in page says so:
```kotlin
val respHeaders = JSONObject()
respHeaders.put("Content-Type", "text/html; charset=utf-8")
// Without this the engine's ResourceLoader keeps the stand-in page for 5 minutes
// under the file's URL, so tapping the same download link again does nothing.
respHeaders.put("Cache-Control", "no-store")
```

The 2026-12-13 device check of this build reported that a second tap after Back still failed. Three rounds today all downloaded, and the server and logcat show each request. That day's failure was most likely the scripted tap that missed (no `bc` in Git Bash, as noted then). It does not reproduce.

## Files Modified
| File | Change |
|------|--------|
| `android/app/src/main/java/com/nova/browser/NovaFetchBridge.kt` | `Cache-Control: no-store` on the download-handoff stand-in page |
| `doc/README.md` | index row |
| `doc/analytics.html` | DOCS entry + fallback stats |

## Files Created
| File | Purpose |
|------|--------|
| `doc/2026-12-15-nova-android-redownload-same-link.md` | This change log |

## Test Results
```
# Build (2026-12-13, same change)
./gradlew assembleRelease testDebugUnitTest      BUILD SUCCESSFUL; 57 tests, 10 classes, 0 failures

# Device: OnePlus Pad, com.nova.browser 2.16 / versionCode 117, installed 2026-12-13 09:22 with this change
# Server: python -I serve.py (127.0.0.1:8765, /report.pdf = attachment), adb reverse tcp:8765

VIEW http://localhost:8765/report.pdf  x2
  NovaBridge: result[35] download handoff ... NativeDownloader: completed report (3).pdf (13264 bytes)
  NovaBridge: result[36] download handoff ... NativeDownloader: completed report (4).pdf (13264 bytes)
  server: GET /report.pdf 200  x2

links.html: tap "ATTACHMENT report.pdf" -> Back -> tap   (3 rounds)
  completed report (5).pdf, report (6).pdf, report (7).pdf, report (8).pdf
  server: one GET /report.pdf per tap

sha256 report (5..8).pdf = 3df79d34abbca99308e79cb94461c1893582604d68329a41fd4bec1885e6adb4 (= source)   PASS
```

## Verification Steps
- For every tap, checked that logcat had a `NovaBridge fetch` → `download handoff` → `NativeDownloader completed` sequence, and that the server logged a matching `GET`.
- Pulled SHA-256 of each new file on the device; all match the served PDF.
- No new unit test. The change is one response header. The behaviour it depends on is ResourceLoader's existing no-store rule, and the device check covers the whole path.
- Test files left in the app's Downloads folder: `report (3).pdf` … `report (8).pdf`.
