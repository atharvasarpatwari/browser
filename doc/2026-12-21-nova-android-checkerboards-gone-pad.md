# Checkerboard Placeholders Are Gone on the Pad, Including for Failed Images

**Date:** 2026-12-21
**Session:** On the OnePlus Pad, re-check LinkedIn and image-heavy pages to confirm that the green/orange checkerboard placeholders are gone. 2.02 #4 removed them, but that was verified only offline (`2026-11-09-nova-android-2.02-render-speed-style-pass.md` #4).
**Status:** Completed. No checkerboard anywhere. No code changed.

---

## Summary
The 12-15 check (`2026-12-15-nova-android-pad-cnn-timing-checkerboards-geo-gate.md`) never exercised the actual bug: CNN's images loaded, and LinkedIn drew no images at all.

This run used a local page whose images **fail** in each way the bug covered, plus real sites. All of it ran in the engine in `com.nova.browser.debug` 2.17-debug.

| Page | Result |
|---|---|
| Test page: ok / 404 / not-an-image / slow 10 s / dead host | ok and slow draw the image. 404, corrupt and dead host stay blank inside their border. No checkerboard before, during or after the slow load. |
| Same page, events | `2:error 3:error 5:error`, `1:load 4:load`. Failures fire `error`, not `load`, as 2.02 #4 intended. |
| The Verge | photos drawn, no checkerboard |
| Wikipedia main page | map and photo drawn, no checkerboard |
| LinkedIn, engine (compatibility mode switched off from the menu) | illustration drawn (12-15: no images), no checkerboard |
| LinkedIn, default | opens in compatibility mode, the system WebView: real images, nothing from the engine |

## Findings (not fixed)
1. **LinkedIn layout in the engine is broken.** "Explore top content", "Find the right job" and their topic pills are drawn on top of each other and over the illustration, and the first section is shifted off the left edge. Compatibility mode remains the right default for LinkedIn.
2. **Unsplash is blocked in the engine.** Its Anubis proof-of-work bot check shows "missing_feature Cookies" / "cookies_error". The engine's page context fails the check's cookie test. Not investigated.
3. **`img.complete` is true while an image is still loading.** All five images reported `complete` at script time, including the one still 10 s from arriving. In Chrome it is false until the image settles.
4. **Element ids aren't globals.** `<p id=r>` then `r.textContent` threw before any output (no error was logged). Chrome exposes named elements on `window`.
5. **The first navigation on a cold start was lost.** The VIEW intent's `imgs.html` fetch returned 200 natively (`NovaBridge result[2]`), but the engine never got it: there was no `resolve#2`, and the engine was still bootstrapping (`TabProcessManager wired` 0.1 s later). The tab stayed on "Loading localhost…". The same intent sent again while the app was warm rendered at once. Seen once. On 12-20, cold CNN starts by VIEW intent did render, so this may be a timing race.

## Files Modified
| File | Change |
|------|--------|
| `doc/README.md` | index row |
| `doc/analytics.html` | DOCS entry, stats synced |

## Files Created
| File | Purpose |
|------|--------|
| `doc/2026-12-21-nova-android-checkerboards-gone-pad.md` | This report |

## Test Results
```
Device: OnePlus Pad (OPD2305), com.nova.browser.debug 2.17-debug, engine mode, Wi-Fi.
Test page served from the host (python http.server, adb reverse tcp:8765), Cache-Control: no-store:
  /ok.png 300x200 PNG · /missing.png 404 · /bad.png 200 image/png with text body · /slow.png after 10 s · http://127.0.0.1:9/x.png (refused)
NovaBridge: result[6] 404 missing.png · result[7] 200 bad.png · result[5] 200 ok.png · result[8] 200 slow.png (+10 s)
            resolve#9 ERROR ConnectException 127.0.0.1:9
Screens at +4 s, +16 s, scrolled: 1 and 4 blue, 2/3/5 blank, no checkerboard.
events: js-ran 1:complete 2:complete 3:complete 4:complete 5:complete 5:E 5:error 3:E 3:error 2:E 2:error 1:L 1:load 4:L 4:load

[render] lines:  theverge  html 330 · css 11974 · style 2861 · layout 2442 · ... · scripts 15512 ms
                 wikipedia html 76 · css 729 · style 722 · layout 286 ...
                 linkedin (compat off) html 27 · css 588 · style 396 · layout 149 ...
Screens: no checkerboard on any page (top + one scroll each).
```

## Verification Steps
- Each site was confirmed to be in the engine by its `[render]` line. LinkedIn by default had none, because it opens in compatibility mode.
- The debug app's LinkedIn setting was put back to "Compatibility mode: on", and the menu was checked to confirm it.
- The test server was stopped and `adb reverse tcp:8765` removed.
