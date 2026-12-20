# LinkedIn's Stylesheet in Nova: an Attachment Header Is a Download Only for a Page

**Date:** 2026-12-20
**Session:** Fix LinkedIn's stylesheets in Nova (the page came out unstyled with compatibility mode off)
**Status:** Completed (stylesheet delivery); LinkedIn's layout still needs work

---

## Summary
With compatibility mode off, linkedin.com rendered in Nova as unstyled HTML with no hero illustration. The engine was fine: offline, the tablet's exact HTML and CSS render styled. The cause was the Android fetch bridge. static.licdn.com serves LinkedIn's stylesheet and SVGs with `Content-Disposition: attachment`, and the bridge handed every such response to the downloader, giving the engine a 121-character empty page in its place. Now only a request for a page (the engine asks for documents with `Accept: text/html,…`) becomes a download, as in other browsers. Stylesheets, images and scripts are delivered to the page.

## Root Causes
### 1. Every `Content-Disposition: attachment` response became a download, subresources included
**File:** `android/app/src/main/java/com/nova/browser/NovaFetchBridge.kt`
**Problem:** The download interception looked only at the response:
```kotlin
if (code in 200..399 && contentDisposition.contains("attachment", ignoreCase = true)) { /* hand off to downloader, return a stand-in page */ }
```
static.licdn.com answers with `Content-Type: text/css` plus `Content-Disposition: attachment` for `aero-v1/sc/h/6sa4tom6mjygp7ipfrt8crz04` (the 356 KB stylesheet), and the same for the hero SVG. The tablet's log showed both resolving with `textLen=121`, the stand-in page.
**Fix:** A download needs both the attachment header and a request for a page. The engine's resource loader sends `Accept: text/html,application/xhtml+xml,…` for documents and `*/*` for stylesheets, images and scripts. A request with no Accept header keeps the old behaviour.
```kotlin
internal fun isDownload(contentDisposition: String, accept: String?): Boolean =
    contentDisposition.contains("attachment", ignoreCase = true) &&
        (accept == null || accept.contains("text/html", ignoreCase = true))
```
The request's Accept is read from the headers JSON the page sent (`requestHeadersMap`). `HttpURLConnection.getRequestProperty` can't be used once the connection is open.

## Diagnosis
- An offline render of my curl copy of linkedin.com (newer variant, `assets/CJzwowza.css`, `@layer` throughout) and of the tablet's exact HTML (fetched over CDP from the engine page, 138 KB) with its 47 KB stylesheet both came out styled (`h1` 48px, `nav` flex). So the engine's CSS handling was not the problem.
- The device log showed `resolve#154 … textLen=121` for the stylesheet. `curl -D -` showed the attachment header.

## Files Modified
| File | Change |
|------|--------|
| `android/app/src/main/java/com/nova/browser/NovaFetchBridge.kt` | `isDownload(contentDisposition, accept)`; the download handoff only for page requests |
| `android/app/src/test/java/com/nova/browser/FetchBodyEncodingTest.kt` | `attachmentIsADownloadOnlyForAPage` |

## Files Created
| File | Purpose |
|------|--------|
| `doc/2026-12-20-nova-linkedin-stylesheets.md` | This change log |

## Test Results
```
gradlew :app:testDebugUnitTest --tests com.nova.browser.FetchBodyEncodingTest
  tests="3" failures="0" errors="0"   (attachmentIsADownloadOnlyForAPage, plus the 2 existing)
gradlew :app:testDebugUnitTest
  10 files, 58 tests, 0 failures, 0 errors
```
No TypeScript changed. A temporary render probe in `tests/grid-layout-176.test.ts` was removed and the file restored.

## Verification
- Built the debug APK and installed it on the OnePlus Pad.
- With the user's go-ahead, I turned compatibility mode off for linkedin.com from the app menu and loaded the page.
- The log shows the stylesheet resolving with `textLen=356417` (was 121) and the hero SVG with 35 KB of image data. Ready in 2.4 s.
- The page is now styled: LinkedIn's fonts, outlined topic buttons and the hero illustration.
- I switched compatibility mode back on afterwards; the menu reads "Compatibility mode: on".
- `/sdcard/Download` holds no LinkedIn files from the earlier handoffs.

## Still open
- LinkedIn's layout in Nova is wrong: the page draws shifted left and its sections overlap (the "Explore top LinkedIn content" and "Find the right job" blocks sit over the hero). LinkedIn stays in compatibility mode until that is fixed.
