# Site Check After ES Modules / XHR / DOM API Fixes (Emulator; Pad Pending)

**Date:** 2026-12-01
**Session:** "Confirm ES modules/XHR/DOM API fixes on the Pad: rebuild APK, load GitHub, MDN, Google, CNN (docs 2026-11-24, 2026-11-25)"
**Status:** In Progress (testing only, no source changes). The Pad was not connected (adb listed only the emulator).

---

## Summary
A fresh debug APK was built from the branch (commit e1cc3e4 plus the rebuilt bundles). It includes today's fixes for media-query em units, first-party ad paths and `document.querySelector`. It was installed on the emulator, and the four sites were loaded one at a time in the same tab with `android/scripts/mem-same-tab.mjs`, counting `engine:ERROR`/`Uncaught` lines in logcat per site.

- GitHub and CNN: 0 script errors.
- MDN and Google each show one error that the 2026-11-25 Pad run did not have. Both are missing globals, not module or XHR regressions:
  - **MDN:** `"closedBy" in HTMLDialogElement.prototype` (`static/client/index.fe3f9c51ebad8551.js`, line 296): Nova has no `HTMLDialogElement` global, so the module bundle throws. MDN also took 142 s to be ready.
  - **Google:** `BigInt is not a function` in an inserted `xjs` script: Nova has no `BigInt`.

Earlier Pad confirmation (2026-11-25): MDN, GitHub and Google had 0 errors, so the module, XHR-constructor and `document.fonts` fixes held. The two errors above come from code paths those runs didn't reach (MDN's current bundle; Google's `en_GB` xjs variant).

## Test Results
```
npx vite build && node android/scripts/copy-web.mjs && gradlew :app:assembleDebug → app-debug.apk (16.7 MB)
adb -s emulator-5554 install -r app-debug.apk → Success
node android/scripts/mem-same-tab.mjs --loads 1 --settle 15 --timeout 150 --url <site>   (one site at a time)
| Site   | Ready   | Script errors | PSS    |
|--------|---------|---------------|--------|
| GitHub | 15.0 s  | 0             | 156 MB |
| MDN    | 142.4 s | 1 (HTMLDialogElement undefined) | 179 MB |
| Google | 12.3 s  | 1 (BigInt is not a function)    | 162 MB |
| CNN    | 11.7 s  | 0             | 199 MB |
```

## Files Created
| File | Purpose |
|------|--------|
| `doc/2026-12-01-nova-emulator-site-check-modules-xhr.md` | This record |

## Next
- Pad: install `android/app/build/outputs/apk/debug/app-debug.apk` with `install -r` and repeat the four loads.
- Add the `HTMLDialogElement` global (MDN) and `BigInt` (Google), then re-check MDN's 142 s ready time.
