# Android: Save Pages for Offline Reading

**Date:** 2026-12-11
**Session:** New feature in the Android app: saved pages for offline reading
**Status:** Completed (checked on the OnePlus Pad)

---

## Summary
⋮ menu → **Save page** keeps a self-contained copy of the page on screen. **Saved pages** (⋮ menu, a new "Saved" tab in the Bookmarks/History sheet, and a "Saved" tile on the new-tab page) lists them with site, date and size. Tapping one opens it with no network; the trash icon deletes it. Settings → Clear browsing data has a "Saved pages" option, off by default.

The copy is taken from the engine's live DOM, after the page's scripts ran, so it shows what was on screen. Scripts are removed, and the copy is drawn with scripts off.

## Root Causes
### 1. "Save page" refused every page on the device
**File:** `src/ui/pages/browser-window.ts`
**Problem:** On the tablet, Save page showed the failure toast 0.1 s after the tap and wrote no file. `savablePageExternal()` read `this.currentUrl`, a field that is declared (`private currentUrl = ''`) but never assigned. Every page looked like a non-web page. The unit tests had used a fake page, so they missed it.
**Fix:** read the address from the navigation bridge, as the rest of the class does:
```ts
// The navigation bridge has the page's address; this.currentUrl is never set.
const url = this.navigationBridge?.currentUrl ?? '';
```
A new test builds the real `BrowserWindowPage`. It fails with the old line and passes with the fix.

## Design
### Engine: `src/browser/offline/saved-pages.ts`
`snapshotPage(doc, pageUrl, loader)` writes the DOM out as HTML in one pass, after loading what gets inlined in parallel:
- **Dropped:** `script`, `noscript`, `iframe`/`frame`, `object`/`embed`, `base`, `template`, `<meta http-equiv>` (refresh, CSP), `on*` attributes, `javascript:` links, and `<link>` other than stylesheets (preload, icons, manifest).
- **Kept as-is:** inline `<style>`.
- **Made absolute:** `href`/`src`/`action`/`poster`/`cite`/`formaction` (against `<base href>` if there is one), and `url()` in `style` attributes.
- **Stylesheets:** `<link rel=stylesheet>` becomes `<style>`, with the text from the resource loader. That is normally a cache hit, since the page just loaded it. `url()` inside is made absolute against the stylesheet's address.
- **Images:** `<img>` (`src`, else the first `srcset` candidate, else `data-src`) becomes a `data:` URL.
  - Limits: 300 KB per image and 8 MB per page.
  - Above the limits the image keeps its address and shows only when online.
  - `srcset`/`sizes` are dropped, so the inlined copy is the one used.
- **Banner:** "Saved page · date · original address" at the top of `<body>`, plus `<meta charset="utf-8">`.

### Engine: drawing a saved page
- `nova://saved?id=<id>` is a new internal page in `browser-window.ts`.
  - It asks `setSavedPageSource(fn)` for `{url, title, html}`.
  - It draws through `contentRenderer.renderHtml(html, { noScripts: true, onLinkClick })`.
- **`noScripts`:** the iframe sandbox is just `allow-same-origin`, without `allow-scripts`, `allow-forms` or `allow-popups`. A leftover handler can't run.
  - Same-origin is kept so the renderer can listen for link taps.
- **Links:** a tap on a link (other than `#anchor`) navigates the tab to the link's address.
- `savablePageExternal()` returns the page's address and DOM, or null for anything that isn't http(s).

### Bridge: `src/app/android-native-bridge.ts`
- `novaNative.savePage()` builds the snapshot and hands the JSON to `NovaSavedPages.onPageSaved`.
  - It refuses in incognito, on a non-web page, and when there's no resource loader, through `onPageSaveFailed`.
- `installAndroidNativeBridge(page, loader)` gets the resource loader from `main.ts` and wires `setSavedPageSource` to `NovaSavedPages.read(id)`.

### Android
- **`SavedPages.kt`:**
  - `SavedPagesStore` keeps one file per page in `filesDir/saved/<uuid>.html`, plus `index.json` (newest first).
  - `NovaSavedPagesBridge` is the `@JavascriptInterface`. It writes on the WebView's bridge thread and reports to the view model on the main thread.
  - Ids that arrive from JS must be our own UUID format, so a page can't name another file such as `../shared_prefs/nova`.
- **`BrowserViewModel`:**
  - `savedPages` list, plus `savePage()`, `onPageSaved()` (a Toast: "Page saved" or the reason it failed), `openSavedPage(id)` (→ `nova://saved?id=`) and `removeSavedPage(id)`.
  - `clearBrowsingData(…, savedPages)`.
- **`EngineWebView`:** registers `NovaSavedPages` before the engine page loads.
- **UI:**
  - **⋮ menu:** "Save page" shows only for engine http(s) pages (not compatibility mode) and is disabled in incognito. "Saved pages" is always there.
  - **`LibrarySheet`:** a "Saved" tab showing title, host, date and KB.
  - **New-tab page:** a "Saved" tile.
  - **Settings:** "Saved pages" checkbox under Clear browsing data.

### Deviation from the plan
The plan stored pages in IndexedDB on the engine side. They are files on the Kotlin side instead.
- A page with inlined images can be several MB, and the engine's other stores (bookmarks) sit in WebView storage, which is meant for small records.
- Files also survive an engine reset.
- The list is native, so the sheet opens without asking the engine.

## Files Modified
| File | Change |
|------|--------|
| `src/ui/components/content-renderer/content-renderer.ts` | `noScripts` / `onLinkClick` options in `ContentRenderOptions` (sandbox without scripts; link taps to the tab) |
| `src/ui/pages/browser-window.ts` | `nova://saved?id=` page, `savablePageExternal()`, `setSavedPageSource()` |
| `src/app/android-native-bridge.ts` | `novaNative.savePage()`, `NovaSavedPages` host interface, saved-page source |
| `src/app/main.ts` | Passes the resource loader to `installAndroidNativeBridge` |
| `android/.../BrowserViewModel.kt` | Saved-pages list, save/open/remove, Toast, clear-data option |
| `android/.../ui/BrowserScreen.kt` | ⋮ "Save page" and "Saved pages", Saved tab wiring, Saved tile |
| `android/.../ui/components/BookmarksSheet.kt` | "Saved" tab and list |
| `android/.../ui/components/EngineWebView.kt` | Registers `NovaSavedPages` |
| `android/.../ui/components/NewTabPage.kt` | "Saved" shortcut tile |
| `android/.../ui/components/SettingsScreen.kt` | "Saved pages" in Clear browsing data |
| `tests/android-native-bridge.test.ts` | Fake page gets the two new page methods |

## Files Created
| File | Purpose |
|------|--------|
| `src/browser/offline/saved-pages.ts` | `snapshotPage()`: the offline copy |
| `android/.../SavedPages.kt` | `SavedPagesStore` (files + index) and `NovaSavedPagesBridge` |
| `tests/saved-pages-236.test.ts` | 9 tests (incl. the real page's `savablePageExternal`): stripping, absolute links, inlined CSS/images, caps, scripts-off drawing, bridge |
| `android/app/src/test/.../SavedPagesTest.kt` | Ids from JS can't name other files |

## Limits
- A page that builds content later (infinite scroll, lazy images without `src`/`srcset`/`data-src`) saves what was there at the time.
- CSS background images and web fonts keep their addresses: they show only when online.
- Forms in a saved page don't submit (no `allow-forms`).

## Test Results
```
npx vitest run tests/saved-pages-236.test.ts → 8 passed
  with content-renderer.ts and android-native-bridge.ts from HEAD → 4 failed (scripts-off drawing, 3 bridge tests), 4 passed (snapshot tests need only the new module)
npx tsc --noEmit -p . → 0 errors outside src/browser/service-worker
npx vitest run → first run: 10 failed in tests/android-native-bridge.test.ts ("page.setSavedPageSource is not a function": the test's fake page lacked the new methods; added)
npx vitest run → Test Files 382 passed (382); Tests 11608 passed (11608)

cd android; gradlew :app:testDebugUnitTest --tests com.nova.browser.SavedPagesTest → 1 passed
gradlew :app:testDebugUnitTest → 57 tests, 0 failures
npx vite build; node android/scripts/copy-web.mjs; gradlew :app:assembleDebug → app-debug.apk 16,754,507 B (no Kotlin errors)

After the device found root cause 1:
npx vitest run tests/saved-pages-236.test.ts → 9 passed; with the old `this.currentUrl` line → 1 failed
npx tsc --noEmit -p . → 0 errors outside src/browser/service-worker
npx vitest run tests/saved-pages-236.test.ts tests/android-native-bridge.test.ts tests/browser-window-native-tablet.test.ts → 65 passed

Device: OnePlus Pad (IZ9HSSBUYHG6G6AU), adb install -r (app data kept)
https://en.wikipedia.org/wiki/Lighthouse → ⋮ → Save page
  before the fix: failure toast, no files/saved/
  after the fix: files/saved/<uuid>.html 1,318,330 B + index.json; the copy has 0 <script>, 13 <style>, 29 data: images, 0 remote <img>
⋮ → Saved pages → Saved tab lists "Lighthouse - Wikipedia · en.wikipedia.org · 11 Dec 2026 17:54 · 1288 KB"
Tap → nova://saved?id=… draws with the banner, text, layout and the inlined lead image
  log: only CSS url() icons were requested (skins.minerva.icons, a known limit), no page or image requests
force-stop + relaunch → the Saved list is still there (and the tab reopened the saved copy)
Not done: airplane mode (a system setting on your tablet); the log check above stands in for it.
```
