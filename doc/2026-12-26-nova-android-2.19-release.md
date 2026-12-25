# Nova Android 2.19 Release

**Date:** 2026-12-26
**Session:** Merge PR #33, build the signed 2.19 APK from `main`, check it on the tablet, fix what the checks found, install it (2026-12-25 and 26)
**Status:** Completed

---

## Summary
`Nova-2.19.apk` (versionCode 122) was built from `main` at 9fac8ed, the merge of PR #33, plus four fixes. The first build of it, checked on the tablet as the test app, showed two broken pages: a grey block over BBC's lead photo, and the Guardian three times as long as it should be. Both are fixed in this build. It runs on the OnePlus Pad since 2026-12-26, 00:45. It is signed with the same debug key as the versions before it, so it installs over 2.18 (build 121 or 120) as an update and keeps the app's data.

## What 2.19 contains
New since 2.18 build 121:

| Change | PR | Doc |
|--------|----|-----|
| Sharp text and fast drawing: pages are drawn on a real canvas with every pixel of the screen; very long pages appear | #33 | `2026-12-24-nova-sharp-pages.md` |
| Pages appear earlier (Guardian 5 to 10 s instead of 22 to 25, CNN 30 instead of 52, NPR 28 instead of 45) | #33 | `2026-12-25-nova-faster-pages.md` |
| Bold, italic, one-sided and collapsed borders; tables written with line breaks show all their rows | #33 | `2026-12-24-nova-bold-italic-borders.md` |
| Fullscreen no longer freezes a video, and the screen stays on afterwards | #33 | `2026-12-23-nova-fullscreen-video.md` |
| NPR's photos: a page's changes are followed from its first drawing on; `loading="lazy"` pictures load when they come near the screen | #33 | `2026-12-23-nova-changes-during-load.md`, `2026-12-24-nova-sharp-pages.md` |
| Pictures, videos and form fields have their right size, also floated ones and those without `width` and `height` | #32 | `2026-12-22-nova-floated-replaced-elements.md`, `2026-12-23-nova-unsized-images.md` |
| `#section` links and `scrollTo()` work, Back returns to the link. **Security:** a cached redirect no longer runs as the first site | #29 | `2026-12-23-nova-page-scrolls-itself.md` |
| The place in a page is kept after a tab switch and `history.replaceState`. **Security:** a page can't show another site's address (VULN-05) | #30 | `2026-12-23-nova-keep-place-on-tab-switch.md` |

PR #31 (busy window) is for the desktop app only.

The only Kotlin change is the fullscreen fix in `EngineWebView.kt`; everything else is in the web bundle. Permissions, features and Android versions are the same as in build 121.

## Root Causes
Found by opening the same stored pages in the first 2.19 build, in the version before the merge (94ce30f), in 2.18's own web files and in Chrome.

### 1. BBC: a grey block over the lead photo and the first column
**File:** `src/browser/rendering/layout-engine.ts` (`translateContent`)
**Problem:** BBC lays a grey placeholder over each photo (`position: absolute; width: 100%`, no `left` or `top`). Such a box stays where it would have been in the text. That place was noted before the grid put its columns in place, so the lead photo's placeholder was drawn in the first column. An old mistake: until PR #32 gave such pictures their height, they were 0 px high and could not be seen.
**Fix:** Moving a box's content now also moves the noted place of the positioned boxes in it. The same lines are in PR #34, word for word, so both merge cleanly.
```ts
if (/^(absolute|fixed)$/.test(node.computedStyle?.get('position') ?? '')) {
  const later = node !== el && this.positionedQueue.find((q) => q.element === node);
  if (later) { later.staticX += dx; later.staticY += dy; }
}
```

### 2. BBC: the grey placeholders then covered every photo
**File:** `src/browser/security/ad-blocker.ts` (`adHidingCss`)
**Problem:** In Chrome, BBC's scripts (React) take the placeholder away once the photo has loaded. In Nova they don't get that far, so it stays. 2.18 only looked right because the placeholders were 0 px high.
**Fix:** BBC's page has a rule for browsers without scripts, `.hide-when-no-script { visibility: hidden }`. Nova applies that rule on bbc.com and bbc.co.uk, with the ad blocker on or off. To be removed once BBC's React starts up in Nova.

### 3. The Guardian: a screen of blank below each card (61,000 px instead of 23,000)
**File:** `src/browser/rendering/layout-engine.ts` (flex items' basis)
**Problem:** `flex-basis: 100%` in a column is a share of the column's height, and simply the content's height when the column has none. Nova took it of the width, so each card was as tall as its column is wide. 2.18 has this too.
**Fix:**
```ts
if (!isHorizontal && basis.includes('%')) {
  if (columnMainSize === null) autoBasis = true;
  else item.flexBasis = this.resolveLength(basis, fontSize, columnMainSize);
}
```

### 4. The Guardian: logo and menu icon 150 px high
**File:** `src/browser/js/dom-bindings.ts`
**Problem:** HTML attribute names don't depend on upper or lower case, and Nova's parser stores them in lower case. `setAttribute('viewBox', …)` from a script kept the capital B, so the layout, which looks for `viewbox`, found no shape and used the default height.
**Fix:** `getAttribute`, `setAttribute`, `removeAttribute`, `hasAttribute` and `toggleAttribute` lower-case the name, as the DOM standard says for HTML pages.

## Steps and results
### 1. Branch and version
`claude/android-2.19-release` is `main` (9fac8ed) plus the fixes above, this version change and this doc. `android/app/build.gradle`: `versionCode 118 → 122`, `versionName "2.17" → "2.19"`. `main` still had 2.17's numbers: 119 to 121 were used by 2.17.1 and the two builds of 2.18, whose version changes were never merged.

### 2. Build and unit tests
**First build** (2026-12-25, without the fixes; never installed as the release):
```
npx vite build                       -> main-Bo3jKU_4.js
node android/scripts/copy-web.mjs     -> bundle + bridge copied into android/app/src/main/assets
gradlew --no-daemon -q --max-workers=2 -Pkotlin.compiler.execution.strategy=in-process :app:assembleRelease :app:assembleDebug :app:testDebugUnitTest
                                      -> exit 0 in 10 min
  unit tests: 69 run, 0 failures, 0 errors
```
**Second build** (2026-12-26, with the fixes; this is the release):
```
npx vite build                       -> main-DeuX6fCb.js
node android/scripts/copy-web.mjs     -> bundle + bridge copied into android/app/src/main/assets
gradlew (as above)                    -> exit 0 in 3 min
  unit tests: 69 run, 0 failures, 0 errors
```
Gradle and `apksigner` need Java, and the Temurin JDK 21 was uninstalled from the computer on 2026-12-25 at 16:41. With the user's yes, the portable Temurin 21.0.13.1+2 was downloaded from Adoptium's GitHub releases into the git-ignored `android/app/build/jdk/` (sha256 checked against Adoptium's). It is used through `JAVA_HOME` for this command only and is not installed in Windows.

The checked-in `assets/` bundle was restored after both builds.

### 3. Signing
Checked with `zipalign -c -p 4` and signed with `~/.android/debug.keystore`, like the builds before it.
```
apksigner verify --print-certs Nova-2.19.apk
  Signer #1 SHA-256: 57ef071a9d0d2ab6d7e4e8068464debb0349bfef966e18919d4f64985e53b88a   (same as 2.18)
aapt dump badging: package name='com.nova.browser' versionCode='122' versionName='2.19'; not debuggable
1,687,487 bytes; sha256 0feb29d8d31d99b29cef28302c2c23e6fac1be3d8db21cdeb3a509b3be542773
```

### 4. What is inside the APK
The 9 files in `dist/assets` are packed byte for byte. `index.html` is the built one plus the `nova-bridge.js` tag, and the bridge is the one in the repo. The debug app from the same build holds the same files.

### 5. On the tablet (OnePlus Pad, Android 14), with the test app
The first build was checked on 2026-12-25 and showed the two broken pages. The fixes were then checked in the same test app: its packed main web file was kept from loading and the new one (`main-DeuX6fCb.js`) started in its place over the debug connection, because no APK could be built at that time (see 2).

| Page | First build | With the fixes |
|------|-------------|----------------|
| BBC | ready after 8.4 and 9 s; grey block over the lead photo and the first column | 8.5 s, 10,288 px, end reached, all 33 pictures there, nothing covered |
| The Guardian | 15.9 and 16.7 s; 61,514 px, up to 900 px of blank below the cards; logo and menu icon too tall | 14.9 s, 34,367 px, end reached, no gaps, logo and icon right |
| CNN | 30 s, 21,318 px | 28.4 s, 21,316 px, end reached, no picture missing |
| NPR | 27.3 s, 13,479 px | 28 s, 14,783 px, end reached, all 43 pictures there |
| Hacker News | 3.8 s | 2.7 s, end reached |
| Wikipedia (Big Buck Bunny) | 4.6 s | 4.3 s, end reached |
| MDN (flex-basis) | not checked | 10.5 s, 12,109 px, end reached |
| DuckDuckGo results | not checked | empty page, **also with 2.18's web files** (see Known problems) |

Also checked with the first build, in parts the fixes don't touch: a tapped link opens at the top and Back returns to the place; a tab switch keeps the place; a `#section` link and Back (docs.python.org); scrolling (180 steps, frames 16.7 ms, one over 17 ms); a video played, went to fullscreen, paused, played on and came back, and the screen stayed on. No script errors of Nova's own and no crash; about 300 to 340 MB of memory after a round.

### 6. Loading times against the version before the merge
The Guardian's "ready" came later than before PR #32 was merged (15 to 17 s instead of 5 to 10). Two profiles of the same stored page show the same work in the same order, done at the same time (19 to 20 s on a busy PC). Only the moment of "ready" moves: a script of the page now often arrives just before the last loading step instead of just after it. BBC takes as long as before on the PC (6.4 and 6.7 s). Nothing was changed.

### 7. The release on the tablet (2026-12-26)
`adb install -r Nova-2.19.apk` over 2.18 build 121:

| Check | Result |
|-------|--------|
| Update | Success; versionCode 121 -> 122, first-install date kept (2026-12-20 00:40:23); the installed file has the hash from step 3 |
| First start | 990 ms (cold, right after the update); both open tabs are back, NPR in front |
| NPR | Logo, icons, photos and audio buttons there |
| BBC, opened as a link from outside | Ready in 8.8 s, no photo covered; real swipes scroll it to its end |
| The Guardian, the same way | Ready in 15.2 s, layout right, no blank screens. The photos follow about 10 s after that, while the page's scripts run; they load without a touch (watched in the test app) |
| MDN's video page | A tap plays the clip. In fullscreen it runs on and the screen is kept on, where 2.18 froze; Back returns to the page |
| Crashes, memory | None; 286 MB for the app |

The four tabs opened for this were closed again. The test app on the tablet has the same build now.

## Known problems, not new in 2.19
- **DuckDuckGo's results page is empty.** Its scripts now use template strings with backslashes, and a regular expression right after a `}`. Nova reads both wrong. Both are fixed on the branch `claude/verge-github-scripts`, which is not merged yet.
- **The Guardian:** the header appears twice, the list of editions is open, and two texts overlap in the footer. The same in 2.18.
- **CNN:** the photos in its lists cover the start of the headlines.
- **Videos:** Nova's player ignores `loop` and `muted`: MDN's muted, looping clip plays once and with sound.
- Page scripts' `requestAnimationFrame` and `IntersectionObserver`, `<canvas>` drawings by scripts, and script-fed video players.

## Finished on local branches, not in 2.19
`8a7b322` second scrollbar at the end of some pages, `707424f` a left page's picture and scripts, `18de492` and `0c7ba82` XMLHttpRequest and relative addresses, `9dbf283` the previous site's cookies (VULN-44), `437344a` `pushState` pages, `1f27a42` page scripts' scroll observers, `a2902c0` hanging page loads, `097a1c3` borders of pictures in a line, and PR #34 (tables like Chrome, open). VULN-45 is still open.

## Files Modified
| File | Change |
|------|--------|
| `android/app/build.gradle` | versionCode 122, versionName "2.19" |
| `src/browser/rendering/layout-engine.ts` | Positioned boxes move with their column; percentage `flex-basis` in columns |
| `src/browser/js/dom-bindings.ts` | Attribute names from scripts are lower-cased |
| `src/browser/security/ad-blocker.ts` | BBC's own no-script rule for its photo placeholders |
| `tests/static-position-140.test.ts` | A positioned picture in a grid column and in a flex item |
| `tests/cnn-blank-top-238.test.ts` | Percentage `flex-basis` in columns with and without a height |
| `tests/replaced-measure-222.test.ts` | An svg whose `viewBox` a script sets |
| `tests/ad-blocking-network-192.test.ts` | BBC's placeholders are hidden, blocker on or off, and only on BBC |
| `doc/README.md`, `doc/analytics.html` | This doc registered |

## Files Created
| File | Purpose |
|------|---------|
| `Nova-2.19.apk` (worktree root, untracked) | Signed release APK |
| `Nova-2.19.apk.idsig` (worktree root, untracked) | v4 signature written by apksigner |
| `doc/2026-12-26-nova-android-2.19-release.md` | This change log |

## Test Results
```
npx vitest run --shard=1/8 … 8/8 --maxWorkers=1                          -> 395 files, 12,395 tests: 12,310 passed, 85 expected failures
the four changed test files against the old sources                      -> 4 failed, 20 passed (each new check fails without its fix)
npx tsc --noEmit                                                         -> exit 0
npx eslint (7 changed files)                                             -> 0 errors, 23 warnings
gradlew :app:assembleRelease :app:assembleDebug :app:testDebugUnitTest   -> 69 unit tests, 0 failures, 0 errors (both builds)
APK contents against dist/, index.html and nova-bridge.js                -> 11 of 11 files identical
adb install -r Nova-2.19.apk                                             -> Success (OnePlus Pad, 121 -> 122)
CI on the code of main (PR #33, 1e2d989)                                 -> all five checks green: Linux and Windows 395 files, 12,392 tests; macOS; web build; Electron end-to-end 22 passed
```
