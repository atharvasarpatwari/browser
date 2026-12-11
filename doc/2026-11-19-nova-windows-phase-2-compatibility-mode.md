# Nova for Windows, Phase 2 (Part 2): Compatibility Mode

**Date:** 2026-11-19
**Session:** "yes, go ahead with compatibility mode" (Windows plan phase 2)
**Status:** Completed. Verified in the real Electron app.

---

## Summary
Sites Nova's engine cannot run (Gmail and Google's apps, Google sign-in, Google results, YouTube, Reddit, Facebook, Instagram, Amazon, LinkedIn, X) now open in a Chromium view laid over the page area, as the Android app opens them in the system WebView. The ☰ menu switches any site in or out, remembered per site. Ads and trackers are blocked in that view and counted in the status bar. Also fixed: the status bar's "N blocked" never counted anything.

## How it works
- **Rules** (`electron/compat-sites.cjs`): generated from Android's `CompatSites.kt` and `AdHosts.kt` (same 21 sites, Google `/search`, sign-in hops that stay, the same ad and tracker lists). They live in the main process because a compatibility page's own link clicks and form posts (Google sign-in) must be decided synchronously there.
- **View** (`electron/compat-view.cjs`): one `WebContentsView` per window (Android shows one compatibility page at a time). Own persistent session `persist:nova-compat` (sign-ins kept, separate from the app's), `sandbox`, `contextIsolation`, no Node; every permission denied except fullscreen and clipboard write (Electron grants all when no handler is set); requests classified as ad or tracker cancelled while the shield is on; popups load in the view (or go to Nova when they leave the site); downloads go through the app's downloader (`downloads.watch`). A link to an ordinary site goes back to Nova's engine. Per-site switches are saved in `userData/compat-sites.json`.
- **Window** (`src/ui/components/compat-controller.ts`, `browser-window.ts`): every navigation of the active tab passes `navigationStarted` (typed addresses, links in engine pages, redirects, back/forward, restored tabs); a compatibility site stops the engine load and opens the view over the content area. The page belongs to its tab: hidden on another tab, closed with its tab, never used in incognito. Back goes back in the page, then out of it onto the engine page below (Android does the same). The tab title, address bar, history and the blocked count follow the page. The view follows the content area's size and steps aside while one of the window's menus or suggestion lists is open (a native view draws above every web overlay).

## Root Causes
### 1. The status bar's blocked count was never set
**File:** `src/ui/pages/browser-window.ts` (`emitChromeState`)
**Problem:** `StatusBar.setBlockedCount` had no caller; Windows always showed "0 blocked" although the window kept per-tab counts (`tabBlocked`) for the Android shell.
**Fix:** the active tab's count goes to the status bar whenever the chrome state is pushed.

### 2. A compatibility page's count included the engine's stopped load of the same page
**File:** `src/ui/pages/browser-window.ts` (`recordBlocked`)
**Problem:** found in the full Electron run: "2 blocked" for a page with one tracker; the engine's load (stopped when the view opened) had already requested the image and its blocker counted it too.
**Fix:** while the active tab shows its compatibility page, engine block counts are ignored (the page reports its own).

## Files Modified
| File | Change |
|------|--------|
| `electron/main.cjs` | installs compatibility mode |
| `electron/preload.cjs` | `nova.compat` bridge |
| `electron/downloads.cjs` | `watch(session)` for the compatibility session |
| `src/ui/pages/browser-window.ts` | controller wiring; compat-aware Back/Forward/Reload/Stop; ☰ "Compatibility mode: on/off"; tab/address/history/count sync; status bar count (#1, #2) |
| `tests/search-integration.test.ts` | status bar count |
| `tests/e2e/helpers/electron-app.ts`, `tests/e2e/search-electron.spec.ts` | `/tracked` page; compatibility scenario |

## Files Created
| File | Purpose |
|------|--------|
| `electron/compat-sites.cjs` | site rules and ad/tracker lists (from the Android sources) |
| `electron/compat-view.cjs` | the view, its session, blocking, IPC |
| `src/ui/components/compat-controller.ts` | when to open/close/hide, placement, Back |
| `tests/compat-mode-219.test.ts` | rules (default, on/off, Google search, stays, classify) and controller (open/close, incognito, tabs, Back, leave, toggle, overlays) |
| `doc/2026-11-19-nova-windows-phase-2-compatibility-mode.md` | this change log |

## Test Results
```
node --check electron/*.cjs                       -> OK
npx tsc --noEmit -p .                             -> exit 0
npx vitest run tests/compat-mode-219.test.ts      -> 10 passed
npx vitest run                                    -> Test Files 356 passed (356); Tests 11557 passed (11557)

npm run build:web, then npx playwright test --config=playwright-electron.config.cjs (real Electron app),
excluding the selection test (separate task) and the DNS test (public hosts):
  19 passed (2.3m)
  new: "compatibility mode: the ☰ switch shows the site in a Chromium view over the page area, blocking trackers, and back"
       (view shown at the page's address; tab title "Tracked page"; "1 blocked" for the analytics image, cancelled in
        the view before any request left; view hidden while the menu is open; switching off returns to Nova's engine)
Whole-window capture (main process capturePage): the view covers exactly the content area (under the toolbar, above
the status bar), the same centred column engine pages use.
```

## Installer 2.16.2 (phases 1 and 2)
`package.json` 2.16.1 → **2.16.2** (desktop-only patch; Android stays 2.16).
```
npx vite build                                                                  -> exit 0
npx electron-builder --win --dir -c.directories.output=%TEMP%\nova-win-2162     -> win-unpacked\Nova Browser.exe (electron 41.7.1)
  (a first attempt exited 1 before writing any output; the re-run succeeded unchanged)
npx electron-builder --win nsis --prepackaged <win-unpacked> -c.directories.output=%TEMP%\nova-win-2162
                                                                                -> Nova Browser Setup 2.16.2.exe, 97,892,675 bytes
SHA-256 272fa361ee4f36deb1d6dc91316ffd699b9fb7915da90ccc2e4f4128d3774d49
Get-AuthenticodeSignature -> NotSigned (SmartScreen will warn); ProductVersion 2.16.2.0
Packaged app, fresh profile, local page (Playwright, executablePath = win-unpacked\Nova Browser.exe):
  {"home":true,
   "menu":"＋ New tab 🕶 New incognito tab ★ Bookmarks 🕘 History ⬇ Downloads 🔎 Find in page… ⧉ Copy page address ☐ Compatibility mode: off ⚙ Settings",
   "compat":"http://127.0.0.1:<port>/",   (the view opened at the page's address after the ☰ switch)
   "download":1000}                        (file.bin saved, 1,000 bytes, into NOVA_DOWNLOAD_DIR)
```
Copied to the worktree root. Not installed on this machine. Also contains the earlier uncommitted engine changes in this worktree (see the 2.16.1 note in `2026-11-18-nova-windows-phase-1-indexing-default-backfill.md`).

## Not done (recorded)
- Real Gmail / YouTube / Google sign-in were not opened in this session (the scenario uses a local page through the ☰ switch); the default list and rules are unit-tested.
- Find in page (Ctrl+F) on a compatibility page searches the engine's page, not the view. Zoom does not apply to the view.
- Camera and microphone are denied in the view (Google Meet cannot use them); there is no permission prompt.
- The view's own right-click menu is Chromium's default (none).
- Downloads in the view go through the app's downloader but are not tested end to end.
- No new installer for this part.
