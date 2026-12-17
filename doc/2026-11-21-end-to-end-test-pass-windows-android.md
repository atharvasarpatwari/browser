# End-to-End Test Pass: Windows App (Playwright) and Android App (Emulator)

**Date:** 2026-11-21
**Session:** "do end to end testing of the software and update the analysis page" (follows `2026-11-21-nova-android-function-names-primitive-members.md`)
**Status:** Completed. The Windows E2E suite passes in full. The Android smoke, feature and live-site runs are in; the remaining Android failures are known open items or come from the emulator setup, as listed below. Results are in the new "End-to-End Test Runs" card on `doc/analytics.html`.

---

## Summary
All end-to-end suites the project has were run against the real apps:
- the Windows app (Electron, this PC), driven by Playwright;
- the Android app on the emulator (NovaEmu): the smoke test, the feature test with its UI checks, and live sites.

The Pad was not connected.

The first runs failed in many places. Most failures were tests written before the 2.16.x Windows changes (full-width 1:1 pages, search words in the address bar, the new home page). Two were real bugs, both fixed:
- **Windows, compatibility mode:** the tab was titled "127.0.0.1" instead of the page title.
- **Android:** finished downloads disappeared from the Downloads sheet after a restart.

| Suite | First run | Final run |
|---|---|---|
| Windows: Playwright Electron E2E (21 tests) | 4 passed, 1 failed, 16 not run (serial) | **21 passed** (3.0 min) |
| Android: smoke test (10 checks) | launch check failed (`am start -W` timeout) | **10 passed** (cold start 6.7 s) |
| Android: feature test + UI checks (20) | 13 passed, 6 failed, 1 skipped | **16 passed**, 3 failed (open, see below), 1 skipped |
| Android: live sites | network down after the emulator restart (DNS) | Wikipedia, Bing, DuckDuckGo: 0 script errors; Yahoo: 1 |
| Unit tests (vitest) | — | **11,622 passed** (365 files) |
| Android unit tests (Gradle) | — | **55 passed** |

## Root Causes
### 1. Compatibility mode titled the tab with the host name (Windows, regression from 2.16.5)
**File:** `src/ui/components/navigation-bridge.ts`
**Problem:**
- 2.16.5 made compatibility mode stop Nova's own load of the page ("Stop that stops").
- That stopped load still completes in `navigate()` as a success, with no title. `_titleFor` then falls back to the host name.
- It overwrote the title the compatibility view had just set: "Tracked page" became "127.0.0.1". E2E test 21 caught it.

**Fix:** the host-name fallback never replaces a real title the tab already has for the same address.
```ts
const before = { url: tab.url, title: tab.title };
tab.setUrl(result.entry.url);
const title = this._titleFor(result.entry);
const fallback = title === (result.entry.parsedUrl?.hostname || result.entry.url);
if (!(fallback && before.url === result.entry.url && before.title)) tab.setTitle(title);
```

### 2. Finished downloads vanished from the Downloads sheet after a restart (Android)
**Files:** `android/app/src/main/java/com/nova/browser/NativeDownloader.kt`, `BrowserViewModel.kt`
**Problem:**
- The downloads list lived only in memory (the downloader's states and the view model's list).
- In the full feature run, the app restarts after the download checks (renderer kill, launch colour). U4 then opened Downloads to "No downloads yet", while `report.bin` and `report (1).bin` were still in the app's Downloads folder.
- In a short run without a restart, the sheet listed them.

**Fix:**
- On start, the view model calls `restoreCompleted()`, which lists the files in the Downloads folder as completed downloads. `.part` files of interrupted downloads are skipped.
- The folder is the record: removing a download or "Clear completed" already deletes the file.
- A restored item has no source URL (nothing stored it); open, share and delete work.

### 3. The Windows E2E tests assumed the old 1920-px letterboxed page (tests only)
**Files:** `tests/e2e/helpers/electron-app.ts`, `tests/e2e/search-electron.spec.ts`
**Problem:**
- Since 2.16.5 the desktop lays a page out at the window's width and draws it 1:1, so the page bitmap is the content area (1280×691 in the 1280×800 test window). The test points were for a 1920-px page scaled down:
  - `PAST_TEXT_END` (x 1800) and `EMPTY_AT` (1500, 900) were outside the window;
  - `IMAGE_AT` (y 740) and the link on `/tall` (y 1000) were below the bitmap;
  - `TEXT_AT` (y 452) was below the glyphs, which are at y 391–429. A double-click there still snapped to the line. A right-click there is off the selection, so the menu rightly cleared it and offered no "Search Nova for …".
- Other assertions predated 2.16.5 and the phase-1 home page:
  - the address bar shows the search words, not `nova://search?q=…`, and is empty on a new tab;
  - the New Tab page has the Nova heading and search box, not the text "Nova Browser".

**Fix:**
- Points inside the bitmap: `TEXT_AT` (40, 410), `PAST_TEXT_END` (1200, 410), `IMAGE_AT` (150, 640), `EMPTY_AT` (1000, 650), link (400, 600).
- The address-bar expectations follow 2.16.5.
- The New Tab check looks for the "Search Nova or type a web address" box.
- Found with a temporary instrumented build, with the page console recorded in Playwright: the selection was intact until the right-click, and its rectangles were at y 391–429.

### 4. The Android test scripts did not match the current app or the emulator (tests only)
**Files:** `android/scripts/device-smoke-test.mjs`, `android/scripts/emulator-feature-test.mjs`
**Problem:**
- **Smoke test:** `am start -W` reports "Status: timeout" when the first frame takes more than about 10 s. That happens on a busy software-rendered emulator, and the script treated it as a failed launch.
- **Feature test U2–U4** (never run before) looked for toolbar buttons "Bookmark", "Incognito" and "Downloads". Since the 2.x bottom bar these are items of the ⋮ menu.
- **U4:** after `pm clear`, the first download's notification-permission dialog covers the sheet.
- **#5:** my earlier edit called `.trim()` on the `adb()` result object.

**Fix:**
- **Smoke test:** a timeout on Nova's own Activity counts as a slow launch, and the boot markers decide.
- **U2–U4** go through the menu ("Add bookmark", "Bookmarks", "New incognito tab", "Downloads"). U3 leaves incognito through the tab switcher's "Tabs" chip.
- **U4** declines the notification prompt (least privilege; the next run clears it again).
- **#5** reads `location_mode` with `sh()`.

## Not changed (recorded)
- **#5 geolocation:**
  - permission granted, location services on (`location_mode=3`), and `adb emu geo fix` sent, but the page gets "Timeout expired";
  - open since 2026-10-15; it needs the Pad with real GPS to tell the emulator from the app.
- **#6 camera + mic:**
  - with the mic denied, the combined `getUserMedia` rejects the camera too: the WebView treats the request as all or nothing (open since 2026-10-15);
  - the second ask's `NotReadableError` is the emulator, started with `-no-audio`.
- **#13 launch colour:** passes in steady state; the very first frame is the system colour (known since 2026-10-15).
- **#3:** needs a release APK (`Nova-release.apk`); none was built.
- **Intermittent on Windows** (1 failure each in 5 runs):
  - test 9: the archive save on a fast close did not finish once, so the backfill fetched the page again;
  - the fidelity audit's "overflow" fixture errored once.
- **The emulator** needed `-dns-server 8.8.8.8,1.1.1.1` after a restart: the PC's resolver was not reachable from it, so page loads failed.

## Files Modified
| File | Change |
|------|--------|
| `src/ui/components/navigation-bridge.ts` | the host-name fallback does not replace the tab's real title for the same page |
| `android/app/src/main/java/com/nova/browser/NativeDownloader.kt` | `finishedDownloadFiles`; `restoreCompleted()` lists finished files as completed downloads |
| `android/app/src/main/java/com/nova/browser/BrowserViewModel.kt` | restores finished downloads on start |
| `android/app/src/test/java/com/nova/browser/DownloadFilenameTest.kt` | finished files listed oldest first, `.part` files and folders skipped, missing folder empty |
| `tests/navigation-bridge.test.ts` | 2 cases: a stopped load keeps the tab's title; an untitled new page is still named after its host |
| `tests/e2e/helpers/electron-app.ts` | page points inside the 1:1 bitmap |
| `tests/e2e/search-electron.spec.ts` | address-bar values since 2.16.5; New Tab page check; link point on `/tall` |
| `android/scripts/device-smoke-test.mjs` | a slow first frame is a slow launch |
| `android/scripts/emulator-feature-test.mjs` | U2–U4 through the ⋮ menu; U4 declines the notification prompt; #5 `location_mode` read fixed (and the earlier uncommitted #5 runs-on-a-device change) |
| `doc/analytics.html` | new "End-to-End Test Runs" card (table from an `e2eData` block, filter, totals); DOCS entry |

## Files Created
| File | Purpose |
|------|--------|
| `doc/2026-11-21-end-to-end-test-pass-windows-android.md` | this change log |

## Test Results
```
Windows — npx playwright test --config=playwright-electron.config.cjs  (Electron, this PC, 1280×800 @125%)
  run 1: 4 passed, 1 failed (#5 address bar 'nova://search?q=hello%20world' vs 'hello world'), 16 did not run (serial)
  run 2: 11 passed, 1 failed (#12 right-click menu without "Copy": TEXT_AT below the glyphs), 9 did not run
  run 3: 7 passed, 2 failed (#2 fidelity 'overflow' fixture, #9 archive refetched after a fast close: both intermittent), 12 did not run
  run 4: 11 passed, 1 failed (#12 again, after moving PAST_TEXT_END only), 9 did not run
  run 5: 12 passed, 1 failed (#13 link at y 1000, below the 691 px bitmap), 8 did not run
  run 6: 14 passed, 1 failed (#15 "Nova Browser" text on the New Tab page), 6 did not run
  tests 15–21 alone: 6 passed, 1 failed (#21 tab titled "127.0.0.1" in compatibility mode: the regression)
  final: 21 passed (3.0m)

Android — emulator NovaEmu (Android 14, swiftshader, Vulkan off, -dns-server 8.8.8.8,1.1.1.1)
  node android/scripts/device-smoke-test.mjs --serial emulator-5554
    before: app launch FAIL (am start -W "Status: timeout", WaitTime 11191)
    after:  All checks passed (10): cold start 6676ms, boot markers, resumed, novaNative, snapshot shape, createTab 22 → 23
  node android/scripts/emulator-feature-test.mjs --serial emulator-5554 --ui
    run 1: 13 passed, 6 failed (#5 script error, #6, #13, U2, U3, U4 no toolbar buttons), 1 skipped (#3)
    run 2 (U2–U4 through the menu): 16 passed, 3 failed (#5, #6, U4 "No downloads yet" after the restarts), 1 skipped
    run 3 (downloads restored): 15 passed, 4 failed (#5, #6, #13 first frame, U3 tabs button looked up while the menu closed), 1 skipped
    final: 16 passed, 3 failed (#5 "3: Timeout expired", #6 NotAllowedError / NotReadableError, #13 first frame only), 1 skipped (#3 no release APK)
  live sites ([nova-timing] ready, NovaEngine script errors):
    en.m.wikipedia.org  39,953 ms, 0 errors (previous build: 1, the "function set" parse error)
    www.yahoo.com       29,567 ms, 1 error ("TypeError: Incorrect invocation", core-js, open)
    www.bing.com         4,747 ms, 0 errors
    duckduckgo.com       7,460 ms, 0 errors

npx tsc --noEmit -p .                              -> exit 0
npx vitest run tests/navigation-bridge.test.ts     -> 34 passed (the new case fails with navigation-bridge.ts at HEAD)
npx vitest run                                     -> Test Files 365 passed (365); Tests 11622 passed (11622)
gradlew :app:testDebugUnitTest :app:assembleDebug  -> exit 0; 55 unit tests, 0 failures (DownloadFilenameTest 2)
analytics.html: all inline scripts parse; the E2E card rendered in happy-dom: 7 rows, "86 passed, 11 failed"; filter "smoke" -> 1 row
```
