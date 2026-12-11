# Nova for Windows, Phase 2 (Part 1): Working Toolbar, the Android Main Menu, Downloads Saved to Disk

**Date:** 2026-11-18
**Session:** "yes, start phase 2" (Windows plan phase 2: Android parity)
**Status:** Completed for this part. Next in phase 2: the compatibility renderer (Gmail, Google sign-in, YouTube, Reddit) with blocking for those pages.

---

## Parity audit (Android app vs Windows app)
| Android | Windows before | Now |
|---|---|---|
| Main menu: new tab, new incognito tab, bookmarks, history, downloads, find, copy link, settings | ☰ did nothing | ☰ opens the same menu (#1) |
| Toolbar back / forward / reload | toolbar buttons did nothing (#1) | work |
| Downloads saved to the Downloads folder, numbered names, listed | nothing downloaded: an attachment was drawn as a page; `DownloadManager` never wrote a file | saved by Chromium's downloader, listed, Open / Show in folder (#2) |
| Compatibility mode (sites the engine cannot run) | missing | next |
| "Blocked here" count in the menu | status bar already shows "N blocked" | unchanged |
| Share page / share link | no Windows share sheet | copy covers it (not added) |
| Long-press menu (link, image, page) | right-click menu has these | unchanged |
| Settings: search engine, clear data | Settings page has both | unchanged |

## Root Causes
### 1. The toolbar view was never connected to the toolbar
**File:** `src/ui/pages/browser-window.ts`
**Problem:** `ToolbarView` reports clicks through `setEventHandler`, which the window never called; the navigation bridge and the window listen to the toolbar model's events. Back, Forward, Reload, the shield button, the star and ☰ did nothing (☰ also had no handler at all).
**Fix:** the window relays the view's clicks to the model (`goBack`, `goForward`, `reload`, `stop`, `toggleShield`, `addBookmark`, `showMenu`; added to `IToolbar`), and `menuClick` opens `showMainMenu()`: the Android main menu, built with the existing `ContextMenu` (page items only on a web page).

### 2. Nothing was ever downloaded
**Files:** `electron/downloads.cjs` (new), `electron/main.cjs`, `electron/preload.cjs`, `src/browser/downloads/native-downloads.ts` (new), `src/browser/engine/page-loader.ts`, `src/browser/downloads/download-manager.ts`, `src/app/main.ts`, `src/ui/pages/browser-window.ts`
**Problem:** the response parser computed `isDownload` but nothing read it; a `Content-Disposition: attachment` page load was fetched in full and drawn as a page. `DownloadManager.download()` (called by nothing) kept the bytes in memory and reported a made-up path.
**Fix (Android's contract):** the main process marks the engine's page fetches (`accept: text/html…`, `onBeforeSendHeaders`); when one gets an attachment response it is cancelled before its body is read and `webContents.downloadURL` hands it to Chromium's downloader, which streams it to the Downloads folder under a free name (`report (1).bin`). The page loader, seeing its fetch fail right after a handoff, returns an empty page (Android returns the same). Progress events are mirrored into `DownloadManager`, so `nova://downloads` lists the files; Cancel goes back to the downloader; Open / Show in folder use `shell`, only for files this app saved.

```js
// electron/main.cjs, onHeadersReceived
if (downloads.takeAttachment(details)) return callback({ cancel: true })
```

## Files Modified
| File | Change |
|------|--------|
| `src/ui/pages/browser-window.ts` | toolbar relay; `showMainMenu()`; Open / Show in folder |
| `src/ui/components/toolbar/toolbar.ts` | `IToolbar` lists the methods the class already had |
| `electron/main.cjs` | `onBeforeSendHeaders` + attachment handoff in `onHeadersReceived` |
| `electron/preload.cjs` | `nova.downloads` bridge |
| `src/browser/engine/page-loader.ts` | empty page after a handoff |
| `src/browser/downloads/download-manager.ts` | `mirror()`; cancel via the downloader; pause refused for native items |
| `src/app/main.ts` | mirrors native download events into the manager |
| `tests/search-integration.test.ts` | ☰ menu items, Settings, incognito tab, toolbar Back |
| `tests/e2e/helpers/electron-app.ts`, `tests/e2e/search-electron.spec.ts` | `/report.bin` endpoint; download and toolbar scenarios |

## Files Created
| File | Purpose |
|------|--------|
| `electron/downloads.cjs` | attachment handoff, free names, progress events, open / show / cancel |
| `src/browser/downloads/native-downloads.ts` | the preload bridge's types and getter; the empty page |
| `tests/native-downloads-218.test.ts` | free names (and no path escape), mirror lifecycle, cancel/pause, empty page vs real failure |
| `doc/2026-11-18-nova-windows-phase-2-toolbar-menu-downloads.md` | this change log |

## Test Results
```
node --check electron/main.cjs electron/downloads.cjs electron/preload.cjs -> OK
npx tsc --noEmit -p .                    -> exit 0
npx vitest run tests/native-downloads-218.test.ts -> 6 passed
npx vitest run                           -> Test Files 355 passed (355); Tests 11546 passed (11546)

npm run build:web, then npx playwright test --config=playwright-electron.config.cjs (real Electron app),
excluding the selection test (separate task) and the DNS test (public hosts):
  17 passed, 1 failed: fidelity audit ("forms: fixture must produce a canvas") under full-suite load;
  re-run alone twice -> passed both times (timing, not this change)
  new: "a download link saves the file in the Downloads folder under a free name and lists it" -> passed
       (512 bytes identical; second download "report (1).bin"; both on nova://downloads)
  new: "the toolbar works: Back goes back, and ☰ opens the main menu" -> passed
```

## Not done (recorded)
- After a download the tab shows an empty page at the file's address (Android does the same); Chrome would keep the previous page.
- `handedOffRecently` is a 10 s window, not tied to the exact request: a page load that fails for another reason within 10 s of a download also shows an empty page instead of the error. ponytail: tie it to the request id if this shows up.
- A download that is not a page load (a POST form result, a link with `download`, a blob) is not handled.
- Pause / resume for these downloads (Chromium supports it) is not wired; cancel is.
- `DownloadManager.download()` still keeps bytes in memory; nothing calls it.
- No new installer for this part.
