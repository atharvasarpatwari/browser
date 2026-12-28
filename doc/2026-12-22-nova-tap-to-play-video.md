# Android: Tap a Video to Play It

**Date:** 2026-12-22
**Session:** Approved plan "Tap-to-play video": a real player on tap, and the poster with a play mark in place of the blank box.
**Status:** Completed. The final build is checked in desktop Chromium and, for the most part, on the Android emulator (see Verification).

---

## Summary
Nova painted a `<video>` as a blank box. It now shows the poster with a ▶ mark, and a tap plays the video in place, with sound, seeking, volume and fullscreen.

The page is a bitmap, so the player is the WebView's own `<video controls>` laid over the video's box. Nova has no media code of its own to maintain for this. Taps on anything floated, on Hacker News' top menu, and on text fields in a fixed bar work now too.

## How It Works
| Step | Where |
|------|-------|
| The poster loads like an image and is drawn inside the box, keeping its shape | `lazy-loader.ts` (`imageSrc`), `paint-engine.ts` |
| ▶ is drawn where a tap plays something: a video with a usable address that isn't an autoplaying backdrop | `paint-engine.ts`, `videoSources` in `form-controls.ts` |
| A tap that did nothing else looks for a video under it | `activateAt` in `browser-window.ts`, `videoAt` in `form-controls.ts` |
| The player opens on the box, follows the page as it scrolls, and closes on a navigation, a tab switch, or when the video is scrolled away, hidden or removed | `openVideoPlayer` in `browser-window.ts` |
| It plays on when the page finishes loading, and when the device is turned: the page scrolls to the video if the new layout moved it out of view | `renderFromImageData` in `content-renderer.ts`, `openVideoPlayer` |
| Fullscreen: the WebView's fullscreen view in a dialog (since 2026-12-23 in the app's own window, `2026-12-23-nova-fullscreen-video.md`), system bars hidden; Back leaves it | `EngineWebView.kt` |

## Decisions
- **Which video a tap means.** Custom players lay a button over the video, so the tap rarely lands on the `<video>` itself. `videoAt` goes up from the tapped element to the first ancestor with a video at that point. If that ancestor is more than twice as tall as the video, it is the page, and the tapped element is a header or menu that happens to cover the video: nothing plays.
- **A click the page's scripts cancelled still plays.** It is usually a custom player's own button, and Nova's script media is simulated, so nothing else would happen.
- **All of the page's sources are offered, sure ones first.** The WebView answers "maybe" for Wikipedia's HLS stream, picks it, and hangs at 0:00 without an error. Formats it answers "probably" for now go first (Wikipedia's WebM).
- **A strip stays free.** Chrome keeps every touch on a player's controls, so a swipe on the player can't scroll the page. A tall video leaves 64 px that can.

## Root Causes
### 1. Fallback text was painted over the video
**File:** `src/browser/rendering/form-controls.ts` (`skipsChildLayout`)
**Problem:** What is inside a `<video>` is for browsers without video. Nova laid it out as page content: MDN's demo showed "Your browser doesn't support HTML5 video. Here is a link to the video instead." on top of the video, and that link took the taps.
**Fix:** `video` joins `textarea`, `select`, `input` and `svg`, whose children are not page content.
```ts
return tag === 'textarea' || tag === 'select' || tag === 'input' || tag === 'svg' || tag === 'video';
```
`<audio>` is unchanged: Nova can't play it on a tap, so its fallback link is still useful.

### 2. Taps missed floats, and landed on ghosts
**File:** `src/browser/rendering/layout-engine.ts` (`getElementAtPoint`, `paintLayerOf`)
**Problem:** Two faults in the hit test, both older than this change:
- A block of text beside a float runs on behind it, and the tap went to the text. Wikipedia floats its videos, pictures and info boxes, so with text beside them they took no taps.
- An element that was laid out more than once was also found where an earlier pass had put it. On Hacker News this made the whole top menu dead (9 links, `login` among them), and the first story.

**Fix:** A float ranks above the blocks around it and below anything positioned, as it is painted. Each element is looked for in its current box only.
```ts
if (layer < 1 && (style?.get('float') ?? 'none') !== 'none') layer += 0.01;
…
const box = this.layoutBoxes.get(element.domId);
```
Aiming at the centre of every link on 16 saved pages, at 1000 and 412 px: no link lost its tap, 39 gained it.

### 3. A hidden or removed element keeps its old box
**File:** `src/browser/rendering/form-controls.ts` (new `isShown`)
**Problem:** Layout skips what is hidden and never clears its last box. A tap could have found a video in a closed pop-up, and a player would have stayed open over the page after its pop-up closed.
**Fix:** `isShown` checks `visibility`, `display` up the ancestors, and that the element is still in the document. The tap search and the open player both use it.

### 4. The video host saw the app's internal address
**File:** `src/app/android-native-bridge.ts`
**Problem:** The player is the one thing the WebView downloads by itself, and it sent `Referer: https://appassets.androidplatform.net/`. A site with ordinary hotlink protection refuses that.
**Fix:** The app page now has `<meta name="referrer" content="no-referrer">`. The usual rule lets a request without a referrer through.

### 5. Private mode left video files on disk
**Files:** `BrowserViewModel.kt` (`applySnapshot`), `Settings.kt` (`privateCache`), `browser-window.ts` (`setIncognitoExternal`)
**Problem:** Nova's own downloads don't touch the WebView's disk cache, but the player's do. A video watched in private mode stayed in it.
**Fix:** Switching private mode closes the player, and the cache is cleared when private mode ends. The app remembers that private mode was on, so if it is killed there, the next start clears the cache.

### 6. Compatibility mode left the video playing underneath
**File:** `BrowserViewModel.kt` (`openCompat`)
**Problem:** The compatibility page covers Nova's page, which stays loaded. The hidden player went on, with sound.
**Fix:** Opening compatibility mode pauses it. On Windows the same step closes the player.

### 7. A field or a video in a fixed box opened off the screen
**File:** `src/ui/pages/browser-window.ts` (new `scrollOf`)
**Problem:** What is laid over the page was placed as if a `position: fixed` box scrolled along. On a page scrolled 200 px, the text field for a search box in a fixed bar opened 199 px above the screen (older than this change). ▶ in a video pop-up did nothing.
**Fix:** A fixed box, and anything in one, counts as unscrolled. The tap, the text field and the player use the same helper.
```ts
return inFixedBox(el) ? 0 : this.paintEngine?.getScroll().y ?? 0;
```

## Not Covered
- **Script-fed players (YouTube, CNN):** they have no plain address (`blob:` or none). They get no ▶ and still need compatibility mode, where fullscreen is not offered either (`CompatWebView.kt` has no fullscreen hook).
- **Videos that need a sign-in:** the player sends no cookies to the video's host.
- **`http://` videos on a bare IP address** (a camera on the home network): the WebView refuses them as mixed content. Ordinary `http://` hosts play.
- **Fixed headers:** the player lies over the painted page, so a video scrolled under a fixed header passes over it instead.
- **Jumping ahead in Wikipedia's videos is slow:** 27 s to the middle of "Big Buck Bunny" (30 MB). Chrome then asks for the middle of a file it already holds part of. Wikimedia's server doesn't recognise its own ETag (sent without quotes) in that request, and sends the whole file. A plain `<video>` page without Nova takes just as long, with or without a referrer.
- **Windows:** the poster and ▶ are painted there too, but clicks on a page aren't wired in the Windows app, so ▶ does nothing there yet.

## Found, Not Fixed
All four are older than this change.
- **An old page can paint over the new one:** seen once, after a cold start of the app: the video played over Google's page while the address bar showed the test page. Five tries on a running app didn't repeat it. From reading the code: `render()` in `page-renderer.ts` goes on after its waits (stylesheets, scripts, CSS images) without checking whether another page has taken over, then paints and replaces the frame loop. A site could show itself under another site's address this way, so fix this one first. The check has to be "has another document replaced this one", not "was the load aborted": Stop aborts too, and that page has to stay usable.
- **Pages that can't be scrolled on a phone:** (fixed the same day, `2026-12-22-page-height-scrollable-overflow.md`) any page with `html, body { height: 100% }` at a phone's width, which includes every Wikipedia article. `measureDocumentHeight` (`paint-engine.ts`) uses only the html and body boxes: 781 px for 5,994 px of content. The layout code from `907827c` and `a55aa69` gives the same.
- **Whatever is floated itself is 0 px tall:** `<img width="100" height="50" style="float:left">` is laid out 100×0. So are floated videos, canvases, iframes, SVGs and form fields. `layoutFloatElement` takes the height from children only. Inside a floated box they are fine.
- **A new page keeps the old page's scroll offset until its load ends:** the reset to the top is in `pageLoadReady` (`navigation-fetcher.ts`), but a page is painted long before that. Following a link from halfway down a page shows the next one scrolled down, and it jumps to the top when the load ends. Scrolling done during the load is lost the same way. If a video is playing, the page returns to it.

## Files Modified
| File | Change |
|------|--------|
| `src/ui/pages/browser-window.ts` | The player (`openVideoPlayer`), the tap that opens it, and what closes it; `scrollOf` for boxes that don't scroll |
| `src/browser/rendering/form-controls.ts` | `videoSources`, `videoAt`, `isShown`; a video's fallback content is not laid out |
| `src/browser/rendering/layout-engine.ts` | Hit test: floats above the blocks around them; current boxes only. `inFixedBox` exported |
| `src/ui/components/content-renderer/content-renderer.ts` | The fresh canvas at the end of a load leaves a playing video in place |
| `src/browser/rendering/lazy-loader.ts` | Loads a video's poster |
| `src/browser/rendering/paint-engine.ts` | Draws the poster (`object-fit: contain`) and the ▶ mark |
| `src/app/android-native-bridge.ts` | No referrer on requests the WebView makes itself |
| `android/app/src/main/java/com/nova/browser/ui/components/EngineWebView.kt` | Fullscreen view |
| `android/app/src/main/java/com/nova/browser/BrowserViewModel.kt` | Pause under compatibility mode; clear the cache after private mode |
| `android/app/src/main/java/com/nova/browser/Settings.kt` | `privateCache` marker |
| `tests/video-default-size-239.test.ts` | 12 new cases: what a tap on or over a video means, posters, fallback text, floats |
| `tests/hn-tables-180.test.ts` | Every link on the saved Hacker News page takes its own tap |
| `tests/page-tap-activation.test.ts` | The page follows a playing video when the layout moves it; scrolling past closes it. Fields and videos in a fixed box open where they are painted |
| `tests/content-renderer.test.ts` | A fresh canvas leaves a playing video in place |
| `doc/2026-12-21-nova-video-default-size.md` | Its "No video painting" note points here |
| `doc/README.md`, `doc/analytics.html` | This doc registered |

## Files Created
| File | Purpose |
|------|--------|
| `doc/2026-12-22-nova-tap-to-play-video.md` | This change log |

## Test Results
Each new test was run with and without its fix:
```
main's form-controls, lazy-loader and paint-engine, new tests   → the first 11 video cases fail
npx vitest run tests/video-default-size-239.test.ts tests/hn-tables-180.test.ts
  without the hit-test fix   → 2 failed (the floated video; 11 dead links on Hacker News)   with it → all pass
npx vitest run tests/page-tap-activation.test.ts tests/content-renderer.test.ts
  without the load-end and rotation fixes   → 2 failed | 20 passed   with them → 22 passed
npx vitest run tests/page-tap-activation.test.ts
  without the fixed-box fix   → 1 failed ('-649px' instead of '51px') | 6 passed   with it → 7 passed
```
The final code:
```
npx tsc --noEmit -p .   → 0 errors
npx vitest run (in 3 parts)   → Test Files 395 passed (395); Tests 12130 passed (12130)
cd android && ./gradlew --no-daemon -q --max-workers=2 :app:testDebugUnitTest :app:assembleDebug   → 69 passed; APK built
```

## Verification
**In desktop Chromium, with the engine bundle the app ships and a stand-in for the Android side** (final code, real taps):

| Check | Result |
|-------|--------|
| Tap plays in place, with sound; the player follows scrolling and closes when scrolled past | Pass |
| A script hides or removes the video | The player closes and lets go of the file |
| A header lying over a video | A tap on it plays nothing |
| MDN `multiple-video-formats` and `extra-video-features` | ▶, poster, no fallback text; both play; seeking on the timeline works |
| A jump to a part that isn't loaded yet (own 10-minute clip, served at 100 KB/s; first view, and again with part of it cached) | Plays from there at once |
| Wikipedia, "Big Buck Bunny" | Poster with ▶; plays the 240p WebM; the info box's links open |
| Tap while the page still loads (a script that takes 7 s) | Plays through the end of the load. Before the fix it stopped there |
| A video in a fixed pop-up, opened halfway down the page | Plays in place, stays put as the page scrolls behind it, ends when the pop-up closes. Before the fix ▶ did nothing |
| Turned to landscape and back while playing | Plays on, page scrolled to it. Before the fix it closed |
| Turned in fullscreen (simulated) | Untouched until fullscreen ends, then placed in the new layout |

**On the Android emulator, final code** (own clip):

| Check | Result |
|-------|--------|
| Tap plays in place; the screen stays on while it plays | Pass |
| Touch on the timeline jumps to a part that isn't loaded yet | Pass |
| Turned to landscape and back while playing | Plays on, in view |
| Turned in fullscreen | Stays fullscreen, plays on |
| Back leaves fullscreen (portrait) | Plays on, in view. Android's one-time "Viewing full screen" notice swallows Back until "Got it" is tapped |
| A video watched in private mode: its files in the WebView's cache | 2 while playing, 0 after leaving private mode, 0 on the next start after the app was killed |

**On the Android emulator**, with builds from before the last fixes (fallback text, floats, fixed boxes, load end, rotation):
- A tap plays, and the player follows scrolling. Switching tabs closes it, compatibility mode pauses it.
- Fullscreen covers the screen, and Back returns with the video still playing. Home pauses it, coming back resumes it.
- An autoplaying backdrop has no ▶, and its link works.
- The video's host gets no referrer.

**Not checked yet on Android with the final code:** Wikipedia's source list (HLS before WebM), leaving fullscreen while the device is turned, and whether the video stops for a moment on entering fullscreen: a reading right after showed it paused and the screen black, and it was playing again at the next reading about 10 s later. The emulator quit by itself twice during these checks (exit code 0, no error). The OnePlus Pad was in use.
