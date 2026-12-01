# Nova for Windows 2.16.3: Built, Old 1.0.0 Removed, Installed on This PC and Tested

**Date:** 2026-11-20
**Session:** "install the windows application in this device and test / remove the old one if present"
**Status:** Completed.

---

## Summary
- This PC had **Nova Browser 1.0.0** installed per-user (from July–September 2026). It was removed with its own uninstaller (`/currentuser /S`).
- The newest installer in the repo (2.16.2) predated today's engine fixes, so **2.16.3** was built (`package.json` 2.16.2 → 2.16.3), installed silently, and tested on a throw-away profile.
- Today's fixes in this build: the selector-parser freeze, escaped quotes in class names, Tailwind translates, nested `@media`, DataDome to compatibility mode, indexing on by default, and the same-page dedupe in Nova Search.
- The user's data folder `%APPDATA%\Nova Browser` (from 1.0.0) was kept.

## Steps
| Step | Result |
|---|---|
| Find existing install (HKCU/HKLM uninstall keys) | `Nova Browser 1.0.0`, `C:\Users\athar\AppData\Local\Programs\Nova Browser`, not running |
| Build | `vite build`; `electron-builder --win --dir` then `--win nsis --prepackaged`, output `%TEMP%\nova-win-2163`; `Nova Browser Setup 2.16.3.exe` 97,893,105 bytes, copied to the worktree root |
| Uninstall 1.0.0 | `Uninstall Nova Browser.exe /currentuser /S`: program folder, uninstall entry, Start menu shortcut gone; `%APPDATA%\Nova Browser` kept |
| Install 2.16.3 | `Nova Browser Setup 2.16.3.exe /S /currentuser`: uninstall entry "Nova Browser 2.16.3", `Nova Browser.exe` 223,101,952 bytes, Start menu shortcut; no desktop shortcut on a silent install |

## Test of the installed app
Playwright on `%LOCALAPPDATA%\Programs\Nova Browser\Nova Browser.exe`, fresh `--user-data-dir` (the real profile untouched):

| Check | Result |
|---|---|
| Version | `app.getVersion()` = 2.16.3 |
| Home page | Nova logo, "Search Nova or type a web address", indexing notice (Got it / Turn off), quick links |
| Nova Search | local page visited, then "quasars pulsars" typed in the address bar: "About 1 result (0.00 seconds) · 1 page in your Nova index", snippet with both words highlighted, "Search elsewhere" row |
| A site in Nova's engine | bing.com drawn in about 10 s (nav, "Search the web" box; logo and background picture missing) |
| Compatibility mode | youtube.com opened in the compatibility view (`webContents` URL youtube.com, title "YouTube", visible, bounds 1266×559), which shows YouTube's real page |
| Download | a local `attachment` file saved to disk, 1,000 bytes |

## Found (not changed here)
- **The Windows address bar shows `nova://search?q=quasars%20pulsars`.** Android shows the search words since today (`2026-11-20-nova-android-nova-search-default.md`). The tab title is just "search".
- **The new-tab page shows "about:blank"** in the tab and in the address bar.
- **The window has macOS-style red/yellow/green buttons** at the top left. A Windows app normally has minimize, maximize and close at the top right.
- **Nova's engine draws YouTube's inline script text as page content** underneath the compatibility view. It is hidden once the view covers the page.
- **Bing in Nova's engine** lacks its logo and background picture.

## Files Modified
| File | Change |
|------|--------|
| `package.json` | version 2.16.2 → 2.16.3 |

## Files Created
| File | Purpose |
|------|--------|
| `doc/2026-11-20-nova-windows-2.16.3-installed-on-this-pc.md` | this record |
| `Nova Browser Setup 2.16.3.exe` (worktree root, untracked like the earlier installers) | the installer that was installed |

## Test Results
```
npx vite build                                                    -> exit 0
npx electron-builder --win --dir -c.directories.output=%TEMP%\nova-win-2163           -> exit 0
npx electron-builder --win nsis --prepackaged <win-unpacked> -c.directories.output=...  -> exit 0, Setup 2.16.3.exe 97,893,105 bytes
Installed app, Playwright (scratchpad installed-2163.cjs, installed-compat.cjs):
  {"version":"2.16.3","home":{"logo":true,"searchBox":true},
   "search":{"address":"nova://search?q=quasars%20pulsars","text":"Nova Search → All Bookmarks & history About 1 result (0.00 seconds) · 1 page in your Nova index 127.0.0.1 Nova installed check ..."},
   "bing":{"title":"Nova Browser","seconds":10},"compat":"https://www.youtube.com/","download":1000}
  compatibility view: {"view":true,"url":"https://www.youtube.com/","title":"YouTube","visible":true,"bounds":{"x":0,"y":157,"width":1266,"height":559}}
No source code beyond the version changed; the unit suite is as in the previous round (359 files, 11,582 tests).
```
