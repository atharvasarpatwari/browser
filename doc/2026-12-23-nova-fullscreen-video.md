# Android: Fullscreen Video No Longer Freezes, and the Screen Stays On

**Date:** 2026-12-23
**Session:** Fix the two fullscreen bugs found while testing Nova 2.18 on the OnePlus Pad
**Status:** Completed. The final build was checked on the tablet on 2026-12-25: a film goes on after pause and play in fullscreen and after leaving with Back; if the page crashes in fullscreen, it is back after 4 s and complete after 8 s.

---

## Summary
Going fullscreen stopped a video and restarted it, which took from 1.5 s to more than 13 s. After leaving fullscreen, the screen was no longer kept on while the video played. Both came from showing WebView's fullscreen view in a dialog that opens a moment later. The view now goes into the app's window at once.

Both bugs are new in 2.18 (tap-to-play video) and were found in its test: `2026-12-22-nova-android-2.18-release.md`, bugs 2 and 3.

## Root Causes
### 1. For a moment, the page had no window
**File:** `android/app/src/main/java/com/nova/browser/ui/components/EngineWebView.kt`
**Problem:** WebView takes the page out of its window and hands the app a fullscreen view to show. Nova only stored that view, and a Compose `Dialog` showed it in a later frame:
```kotlin
override fun onShowCustomView(view: View, callback: CustomViewCallback) {
    fullscreen = view to callback
}
```
In between, the page counted as hidden. The log on the tablet shows page hidden, pause, page visible, play, all within 0.1 s. WebView stops a hidden page's video and has to load it again from the current position, however much of it is already there (23 to 37 s in the tests).

Restarting the video also moved the "keep the screen on" setting to the fullscreen view, so it was lost with that view.

**Fix:** The view is added inside the call itself, so WebView never sees the page without a window. The dialog is gone:
```kotlin
override fun onShowCustomView(view: View, callback: CustomViewCallback) {
    (rootView as ViewGroup).addView(view, ViewGroup.LayoutParams.MATCH_PARENT, ViewGroup.LayoutParams.MATCH_PARENT)
    fullscreen = view to callback
    coverApp(true)
}
```
Two things the dialog did are now done by hand. `coverApp` hides the system bars and takes the app behind the video out of a screen reader's reach. A `BackHandler` makes Back leave fullscreen.

### 2. A video started in fullscreen loses "keep the screen on" when it leaves
**File:** `src/ui/pages/browser-window.ts`, `openVideoPlayer()`
**Problem:** WebView keeps the screen on through the view a video was started in. A video that was paused and played again in fullscreen is tied to the fullscreen view, so leaving it had the same result even with fix 1.
**Fix:** A video that is still playing when it leaves fullscreen is started anew in the page:
```ts
if (document.fullscreenElement !== player && !player.paused) { player.pause(); player.play().catch(() => {}); }
```
On the tablet, the longest gap in the film's clock was 22 ms.

## Before and After on the OnePlus Pad
Films on Wikimedia Commons, each seen for the first time, timed inside the page.

| | 2.18 | With the fix |
|--|------|--------------|
| Entering fullscreen | Pause and restart: 1.6 s (Cosmos Laundromat), more than 12.8 s (Sintel), more than 12.9 s (Tears of Steel) | No pause, the film runs on (Spring, Charge, Coffee Run) |
| Screen kept on: in the page, in fullscreen | Yes, yes | Yes, yes |
| Screen kept on after Back | No | Yes |
| The same after a pause and play in fullscreen | No | Yes |

System bars are hidden in fullscreen and come back with the page and the address bar.

## Files Modified
| File | Change |
|------|--------|
| `android/app/src/main/java/com/nova/browser/ui/components/EngineWebView.kt` | Fullscreen view added to the window in `onShowCustomView`; the dialog removed |
| `src/ui/pages/browser-window.ts` | A video playing on when it leaves fullscreen is started anew |
| `tests/page-tap-activation.test.ts` | 1 test for that |
| `doc/2026-12-22-nova-tap-to-play-video.md` | Points here |
| `doc/README.md`, `doc/analytics.html` | This doc registered |

## Files Created
| File | Purpose |
|------|--------|
| `doc/2026-12-23-nova-fullscreen-video.md` | This change log |

## Test Results
```
npx vitest run tests/page-tap-activation.test.ts tests/content-renderer.test.ts   -> 25 passed
  without the change in browser-window.ts: the new test fails ([[], [], []] instead of [[], [], ['pause', 'play']])
npx tsc --noEmit -p .                                                             -> 0 errors
gradlew :app:assembleDebug                                                        -> exit 0
full suite                                                                        -> see 2026-12-23-nova-changes-during-load.md
```
