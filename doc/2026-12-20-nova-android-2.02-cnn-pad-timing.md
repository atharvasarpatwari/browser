# CNN on the OnePlus Pad: 2.01 vs 2.02, Screen Awake

**Date:** 2026-12-20
**Session:** Re-time CNN on 2.02 on the Pad to check whether the ~3x render speedup in `2026-11-09-nova-android-2.02-render-speed-style-pass.md` holds on a device. That doc's tablet run was invalid because the Pad was asleep.
**Status:** Completed. On the device 2.02 is about **1.23x** faster than 2.01 on CNN, not 3x.

---

## Summary
2.01 and 2.02 were rebuilt and timed on the Pad, alternating cold runs, three of each, with the screen awake throughout.

| Build | Run 1 | Run 2 | Run 3 | Mean |
|---|---|---|---|---|
| 2.01 | 71.8 s | 73.7 s | 72.1 s | 72.5 s |
| 2.02 | 60.3 s | 58.4 s | 57.7 s | 58.8 s |

Times are from request to rendered. The speedup is 1.23x.

The ~3x figure was the offline render **with CNN's scripts removed** (63.3 s → 19–22 s). With scripts, the same doc measured 47.7 → 42.6 s offline (1.12x). The Pad runs CNN with scripts, so the device result matches the with-scripts number, not the 3x headline.

Where 2.02 gained, averaged over the cold runs:

| Phase | 2.01 | 2.02 | Change |
|---|---|---|---|
| style | 22.2 s | 16.3 s | −27% |
| style2 (restyle after scripts change the DOM) | 20.3 s | 13.7 s | −32% |
| paint2 | 0.75 s | 0.21 s | −72% |

Layout, at about 11.5 s plus 8.0 s, is unchanged. That is the share 2.02 did not touch.

For comparison, 2.16 rendered CNN in about 33 s on the same Pad (`2026-12-15-nova-android-pad-cnn-timing-checkerboards-geo-gate.md`).

## Method
- **Builds:**
  - 2.01 from `0b2e113` (versionCode 102); 2.02 from `27b5343` (versionCode 103). Both have their web bundle checked in.
  - Built with `gradlew assembleRelease` in detached scratch worktrees, then zipaligned and signed with the debug key.
  - At the user's choice they were built under temporary package names (`com.nova.browser.t201`, `.t202`), so the installed 2.17 and its data were never touched. Android won't downgrade an app on a user build.
- **Each run** (scratch script `time-cnn.sh`):
  1. Wake the screen.
  2. Uninstall and reinstall the throwaway package, for a cold app with no tabs and no cache. ColorOS refuses `pm clear` from the shell (`CLEAR_APP_USER_DATA`).
  3. `logcat -c`.
  4. `am start -a VIEW -d https://edition.cnn.com/?nt=N -p <pkg>`.
  5. Every 2 s: send `KEYCODE_WAKEUP`, read `mWakefulness`, and look for the `[render] … ?nt=N` line from `NovaEngine`.
  6. The elapsed time is wall-clock from `am start` to that line.
- **Screen:** `not-awake-samples=0` on every run, meaning every 2-s poll saw `mWakefulness=Awake`.
- **Discarded runs:** a first warm batch, where runs were sent while the app was still busy with the previous CNN page. 2.01's wall time grew from 74 s to 117 s to 145 s, so that batch was redone cold. Its first-run figures (2.01 74.0 s vs 2.02 58.8 s) agree with the cold set.

## Findings (not fixed)
- 2.02 still draws CNN with solid black tiles over parts of the page. This is the same thing seen on 2.16 (12-15 doc).

## Files Modified
| File | Change |
|------|--------|
| `doc/README.md` | index row |
| `doc/analytics.html` | DOCS entry, stats synced |

## Files Created
| File | Purpose |
|------|--------|
| `doc/2026-12-20-nova-android-2.02-cnn-pad-timing.md` | This report |

No source code was changed.

## Test Results
```
Device: OnePlus Pad (OPD2305, user build, ColorOS), Wi-Fi, on charger. Installed com.nova.browser 2.17 untouched.
aapt: com.nova.browser.t201 versionCode 102 / 2.01; com.nova.browser.t202 versionCode 103 / 2.02 (debug key, SHA-256 57ef071a…)

Cold runs (reinstall before each), [render] phases in ms:
2.01 nt=11  71.8 s  html 1326 · css 1214 · style 22081 · layout 11519 · paint 271 · frame 1719 · scripts 556 · style2 19980 · layout2 8044 · paint2 757
2.02 nt=11  60.3 s  html 1293 · css 1252 · style 16273 · layout 11057 · paint 270 · frame 1646 · scripts 631 · style2 13767 · layout2 7885 · paint2 206
2.01 nt=12  73.7 s  html 1170 · css 1231 · style 22025 · layout 11406 · paint 279 · frame 1777 · scripts 488 · style2 20231 · layout2 7911 · paint2 744
2.02 nt=12  58.4 s  html 1282 · css 1266 · style 16263 · layout 11210 · paint 266 · frame 1718 · scripts 495 · style2 13837 · layout2 8014 · paint2 204
2.01 nt=13  72.1 s  html 1089 · css 1406 · style 22504 · layout 11473 · paint 351 · frame 1810 · scripts 488 · style2 20602 · layout2 7945 · paint2 749
2.02 nt=13  57.7 s  html 1279 · css 1301 · style 16243 · layout 11138 · paint 268 · frame 1612 · scripts 549 · style2 13505 · layout2 7917 · paint2 215
not-awake-samples=0 on all six runs.

Cleanup: adb uninstall com.nova.browser.t201 / .t202 → Success; com.nova.browser still 2.17.
```

## Verification Steps
- Each `[render]` line was matched to its own URL (`?nt=N`) and to the build's bundle name (`main-DCcw9syt.js` for 2.01, `main-3JT89HYt.js` for 2.02).
- A screenshot after a 2.02 run showed CNN rendered, including the known black tiles.
- The scratch worktrees were unregistered. As before, Windows left some files in the scratchpad.
