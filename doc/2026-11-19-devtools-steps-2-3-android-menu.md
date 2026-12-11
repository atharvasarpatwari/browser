# DevTools Steps 2–3: `nova://devtools` Shown on Android, and a "Developer tools" Menu Entry

**Date:** 2026-11-19
**Session:** "keep improving the nova app and update analytics.html and test on device" (continues `doc/2026-11-15-devtools-step-1-engine-wiring.md`)
**Status:** Completed. Verified on the Android emulator (the OnePlus Pad was not connected).

---

## Summary
Step 2 (2026-11-15) made the engine render `nova://devtools`, a snapshot of its Elements tree and Console log, but the tablet showed a "Nova Browser / nova://devtools" placeholder instead. That is fixed, and the Android menu now opens it: ⋮ → **Developer tools** on any web page.

## Root Cause
### 1. The window treated every `nova://` page as one it draws itself
**Files:** `src/ui/components/navigation-fetcher.ts` (`rendersBitmap`), `src/ui/pages/browser-window.ts` (`renderSpecialPage`)
**Problem:** the navigation fetcher never paints the engine's bitmap for internal pages, and `renderSpecialPage` draws a "Nova Browser / <address>" placeholder for any `nova://` page it does not know. `nova://devtools` is the one internal page the engine renders, so its drawing was dropped and the placeholder shown.
**Fix:**
```ts
// navigation-fetcher.ts
return !session.routeResult || isEngineRendered(session.routeResult.type) || session.routeResult.pageId === 'devtools';
// browser-window.ts renderSpecialPage
case 'about:blank':
case 'nova://devtools': // drawn by the engine (its DevTools snapshot), like a web page
  break;
```

## Step 3: the menu entry
`android/.../ui/BrowserScreen.kt`: "Developer tools" (Code icon) under Find in page / Share / Copy link, on web pages, not on a compatibility page (the snapshot is of Nova's engine). It navigates to `nova://devtools`; the snapshot is taken before the inspector page replaces the inspected one, so it shows the page you were on. Back returns to it.

## Files Modified
| File | Change |
|------|--------|
| `src/ui/components/navigation-fetcher.ts` | paints `nova://devtools` |
| `src/ui/pages/browser-window.ts` | no placeholder for `nova://devtools` |
| `android/app/src/main/java/com/nova/browser/ui/BrowserScreen.kt` | "Developer tools" menu entry |
| `tests/builtin-pages-engine.test.ts` | the fetcher paints `nova://devtools` |

Also committed with this (written 2026-11-15, verified since in the unit suite, the Electron suite and installers 2.16.1/2.16.2): DevTools steps 1–2 (`src/browser/js/index.ts`, `src/browser/engine/browser-engine.ts`, `src/browser/engine/page-renderer.ts`, `src/browser/navigation/router.ts`, `src/browser/devtools/devtools-page.ts`, their tests and docs), the 5% restyle threshold and the `[nova-timing]` line (`doc/2026-11-15-restyle-threshold-and-render-timing.md`), which share those files.

## Files Created
| File | Purpose |
|------|--------|
| `doc/2026-11-19-devtools-steps-2-3-android-menu.md` | this change log |

## Test Results
```
npx tsc --noEmit -p .                                   -> exit 0
npx vitest run tests/builtin-pages-engine.test.ts tests/devtools-page-214.test.ts tests/devtools-wiring-214.test.ts -> 32 passed
npx vitest run (before this round's 1 new test)        -> Test Files 356 passed; Tests 11557 passed
gradlew :app:testDebugUnitTest :app:assembleDebug      -> exit 0 (app-debug.apk 16.7 MB)

Android emulator (NovaEmu, android-34), debug build:
  example.com rendered by Nova; ⋮ menu lists "Developer tools" (between Copy link and Compatibility mode);
  tapping it: "Developer tools" page with the Elements tree of example.com (html, head/meta/link/title/style,
  body/svg/path/g/use, p ×6, a, script) and "Console: No console messages yet."
```

## Not done (recorded)
- Not checked on the OnePlus Pad (not connected); the earlier failure was seen there.
- The page is a snapshot: it does not update while open; the console log is not cleared between pages.
- Network, Performance, Memory, Sources, Storage, Security and Accessibility panels are not wired (step 4 of the plan).
