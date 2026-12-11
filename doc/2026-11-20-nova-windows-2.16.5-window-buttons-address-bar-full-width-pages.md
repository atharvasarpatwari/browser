# Nova for Windows 2.16.5: Real Window Buttons, Search Words in the Address Bar, "New Tab", Full-Width Pages, Stop That Stops

**Date:** 2026-11-20
**Session:** "fix the address bar, new tab text and window buttons and all other things" (follows `2026-11-20-nova-windows-2.16.3-installed-on-this-pc.md`)
**Status:** Completed. 2.16.5 built, installed on this PC (2.16.4 and 2.16.3 removed in turn) and tested.

---

## Summary
The installed 2.16.3 had these problems:
- The address bar showed `nova://search?q=…`.
- The new tab was titled "about:blank".
- There were decorative macOS-style window dots under the real Windows title bar.
- Pages were drawn at 78% of the window width.
- Nova's engine drew YouTube's script text under the compatibility view.
- Bing showed a black block for its logo, and its search box ran off the page.

All of these are fixed except Bing's logo and background picture, recorded below. Bing's search box, the empty bookmarks row and the monospace address font were found while testing 2.16.4.

## Root Causes and Fixes
### 1. Window buttons: a decorative in-page title bar under the real one
**Files:** `src/ui/layout/desktop-layout.ts`, `styles.css`, `electron/main.cjs`
**Problem:** the window has the normal Windows frame (real title bar, minimize/maximize/close at the right). The layout added a second, in-page bar below it: macOS-style red/yellow/green dots with no click handlers, and "Nova Browser".
**Fix:**
- The in-page bar is gone, along with its CSS.
- On Windows the window uses `titleBarStyle: 'hidden'` with `titleBarOverlay`. The system's own minimize/maximize/close (with snap layouts) sit over the right end of the tab row, as in Edge and Chrome.
- The tab row is the drag region (`app-region: drag`; tabs and buttons `no-drag`). Its right padding comes from `env(titlebar-area-*)`, so the "+" stays clear of the buttons.
- Overlay colours follow `nativeTheme`: dark `#0a0d17`/`#ebebeb`, light `#ffffff`/`#1f1f1f` (the tab row's `--bg-chrome`/`--tx-primary`). They update on `nativeTheme` `updated`.

### 2. Address bar and tab titles for Nova's own pages
**Files:** `src/browser/omnibox/omnibox.ts`, `src/ui/components/address-bar/address-bar.view.ts`, `src/ui/components/navigation-bridge.ts`, `src/ui/components/tab-strip/tab-strip.ts`
**Problem:** a tab's title fell back to the address's host name ("search" for `nova://search?q=…`) or to the address itself ("about:blank"). The address box showed the raw address, with a green lock on internal pages.
**Fix:**
- New helpers: `novaSearchWords`, `isNewTabUrl`, `shownAddress`, `internalPageTitle`.
- The address view shows `shownAddress(state.value)`: the search words on a Nova Search page, empty on the new-tab page (the placeholder shows). A search glyph replaces the lock on internal pages.
- The model, and what Android receives, keep the real address.
- Tab titles: "New Tab", "<words> - Nova Search", "Settings", …

### 3. Pages laid out at 1920×1080 and letterboxed into the window
**File:** `src/app/main.ts`
**Problem:** "desktop keeps the 1920-wide layout scaled into the window". The engine laid every page out at 1920×1080 and drew it into the content area with `object-fit: contain`. In a 1266×559 area the page was 993 px wide, with white bands at the sides and text about 35% smaller.
**Fix:** the desktop viewport is the content area's size and the device pixel ratio, as on Android. It refits 150 ms after a resize (window, devtools, sidebar) and on a move to a screen with another density.

### 4. Stop did not stop the page load
**File:** `src/browser/engine/browser-engine.ts`
**Problem:** the toolbar's Stop, and compatibility mode (which stops the engine before opening its view), call `NavigationController.stop()`. Only `BrowserEngine.stop()` aborted the engine's load, so the page went on downloading, running scripts and drawing. Under the YouTube compatibility view, Nova's engine rendered all of YouTube, its inline script text on show. On Android the Stop button was affected the same way.
**Fix:** the engine listens for `navigationStopped` and aborts its current load. A new navigation stops the previous one before it commits; hash changes and `pushState`/`replaceState` do not stop at all. So this only ever ends a load that is being cancelled or replaced.

### 5. Unknown media features matched
**File:** `src/browser/rendering/css5/cascade.ts`
**Problem:** an unknown media feature evaluated to true, so Bing's `@media screen and (-ms-high-contrast:black-on-white), …` block applied and gave its logo `background-color:#000`. In a boolean context (`(forced-colors)`, `(prefers-reduced-motion)`) every feature was true.
**Fix:**
- Unknown features are false (Media Queries 4 §3.2).
- In a boolean context, only features that are true on a colour, mouse-driven screen match (`TRUE_IN_BOOLEAN_CONTEXT`).
- Chromium's `-webkit-*device-pixel-ratio` and `-webkit-transform-3d` keep matching. `ponytail:` the pixel ratio is not compared.

### 6. `width: fit-content` on positioned and floated boxes was 0
**File:** `src/browser/rendering/layout-engine.ts`
**Problem:** only in-flow blocks sized `fit-content`/`max-content`/`min-content` to their content. Positioned and floated boxes resolved the keyword as a length, which gives 0. Bing's search box is `position: fixed; left: 0; right: 0; margin: 0 auto; width: fit-content`; it got width 0, so it started at the middle of the page and ran off the right edge.
**Fix:**
- Positioned boxes measure their content for these keywords (shared `INTRINSIC_WIDTH`).
- Floats take the shrink-to-fit branch.

### 7. Smaller things
- **Bookmarks row:** with no bookmarks it was a whole row holding a lone "+". It is now hidden until there is a bookmark (`bookmark-bar.view.ts`). Pages are still bookmarked from the toolbar star and the menu.
- **Address font:** the address field used the monospace font. It now uses the interface font (`styles.css`).

## Not changed (recorded)
- **Bing's logo** (four coloured squares, an inline SVG with `filter: drop-shadow`, inside a fixed header) is not visible. Its colours compute correctly (`fill:#f26522` …). The likely suspects are the fixed header's paint order or the filter.
- **Bing's background picture** comes from its "image of the day" script (`iotd-lite`), which adds a `<style>` after a fetch.
- **`matchMedia` reports a touch screen** (`hover: none`, `pointer: coarse`) while CSS reports a mouse. Both should follow the platform: Android touch, Windows mouse.
- **Desktop canvas density:** the canvas is drawn at CSS pixels (1280 wide on a 125% screen), so text is slightly soft.
- **Android:** the Pad was not connected this round. The Android build and its unit tests pass. The engine changes (Stop, media queries, `fit-content`) and the tab titles apply there too.

## Files Modified
| File | Change |
|------|--------|
| `electron/main.cjs` | Windows `titleBarStyle: 'hidden'` + `titleBarOverlay`, colours follow `nativeTheme` |
| `styles.css` | in-page title bar rules removed; tab row is the drag region and stops short of the system buttons; address field in the interface font |
| `src/ui/layout/desktop-layout.ts` | no in-page title bar |
| `src/browser/omnibox/omnibox.ts` | `novaSearchWords`, `isNewTabUrl`, `shownAddress`, `internalPageTitle` |
| `src/ui/components/address-bar/address-bar.view.ts` | shows search words / empty new tab; search glyph on internal pages |
| `src/ui/components/navigation-bridge.ts` | internal page titles first |
| `src/ui/components/tab-strip/tab-strip.ts` | fallback title uses `internalPageTitle` |
| `src/browser/engine/browser-engine.ts` | `navigationStopped` aborts the current load |
| `src/app/main.ts` | desktop viewport = content area × DPR, refit on resize |
| `src/browser/rendering/css5/cascade.ts` | unknown media features false; boolean context |
| `src/browser/rendering/layout-engine.ts` | `fit-content` & co. on positioned and floated boxes |
| `src/ui/components/bookmark-bar/bookmark-bar.view.ts` | hidden while empty |
| `tests/search-integration.test.ts` | address bar shows the search words; tab "hello world - Nova Search" |
| `package.json` | 2.16.3 → 2.16.4 → 2.16.5 |

## Files Created
| File | Purpose |
|------|--------|
| `tests/windows-chrome-221.test.ts` | 9 cases: address/title helpers; Bing's high-contrast block and boolean media features; fit-content on a fixed and a floated box; the controller's stop aborts the engine's render |
| `doc/2026-11-20-nova-windows-2.16.5-window-buttons-address-bar-full-width-pages.md` | this change log |
| `Nova Browser Setup 2.16.4.exe`, `Nova Browser Setup 2.16.5.exe` (worktree root, untracked) | installers |

## Test Results
```
npx tsc --noEmit -p .                          -> exit 0
npx vitest run tests/windows-chrome-221.test.ts -> 9 passed
  browser-engine.ts without the navigationStopped subscription -> the stop case fails
  css5/cascade.ts at HEAD                      -> both media-query cases fail
  layout-engine.ts at HEAD                     -> both fit-content cases fail
npx vitest run                                 -> Test Files 360 passed (360); Tests 11591 passed (11591)
gradlew :app:testDebugUnitTest :app:assembleDebug -> exit 0 (Pad not connected)
electron-builder --win --dir / nsis --prepackaged -> Nova Browser Setup 2.16.5.exe 97,893,278 bytes

Installed 2.16.5 on this PC (silent uninstall of 2.16.4, silent install), Playwright on a fresh profile:
  {"version":"2.16.5",
   "window":{"fakeTitleBar":false,"bookmarkBarShown":false,"addressFont":"\"DM Sans\", system-ui, sans-serif",
             "overlayVisible":true,"titlebarArea":[0,1143,38],"innerWidth":1280,"tabbarDrag":"drag"},
   "newTab":{"address":"","placeholder":"Search or enter URL","tab":"New Tab"},
   "localPage":{"canvas":[1280,691],"area":[1280,691],"dpr":1.25},
   "search":{"address":"quasars pulsars","tab":"quasars pulsars - Nova Search", ...},
   "bing":{"tab":"Search - Microsoft Bing","seconds":11},
   "compat":{"url":"https://www.youtube.com/","visible":true},"engineUnderCompat":"Stopped ...","download":1000}
  Real screen capture (dark mode, as this PC is set): the system minimize / maximize / close on the dark tab row.
  Bing: full width, search box centred; no black logo block (logo and background picture still missing).
  YouTube: Nova's page under the compatibility view shows "Loading www.youtube.com…", no script text.
```
