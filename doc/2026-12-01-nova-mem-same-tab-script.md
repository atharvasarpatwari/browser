# Memory Check Script `mem-same-tab.mjs` Restored (Pad Re-run Pending)

**Date:** 2026-12-01
**Session:** "Confirm memory fixes on the Pad: re-run mem-same-tab.mjs on the new APK (docs 2026-11-22/2026-11-23 memory)"
**Status:** In Progress. The script is restored and verified on the emulator. The Pad was not connected (adb listed no device), so the Pad run is still to do.

---

## Summary
`mem-same-tab.mjs`, the measurement behind the 2026-11-22 memory fixes (Wikipedia↔BBC in one tab: 234 MB → 3.6 GB before, ~235 MB flat after), had been a scratchpad file and was gone. It now lives in `android/scripts/mem-same-tab.mjs`. It was verified on the emulator with today's debug build: PSS stayed at 150–159 MB over 6 loads.

## The Script
`node android/scripts/mem-same-tab.mjs --adb <adb> --serial <id> [--package com.nova.browser.debug] [--loads 6] [--settle 20] [--url … --url …]`
- Attaches to the running app's WebView devtools socket, so it needs a debuggable build. It navigates the **current** tab with `window.novaNative.navigate(url)`, alternating the URLs (default Wikipedia, BBC).
- **Ready time:** the script waits for the load to start (`loading` true, up to 10 s), then for `loading` false with the tab on the target host. It then waits `--settle` seconds and reads `TOTAL PSS` and `GL mtrack` from `dumpsys meminfo`.
- **Robustness:**
  - `navigate` is retried with a 30 s timeout, since the page thread can be busy in a script or style phase;
  - the run stops with a message if the app process ends;
  - the adb forward is removed at the end.
- **Device state:** it changes nothing beyond navigating the open tab. No install, no force-stop, no data clearing.

### Problems found while verifying (fixed in the script)
| Problem | Fix |
|---|---|
| "ready" reported before the navigation had started (BBC "0.4 s") | wait to see `loading` true, then false on the target host |
| `navigate` timed out while the previous page's thread was busy | 30 s timeout, 3 attempts |
| emulator: the app was killed when a Google Play Services process it depended on died (`depends on provider … in dying proc com.google.android.gms.persistent`), giving PSS NaN, then a socket error | the script checks the pid before each load and stops with a message |
| emulator `dumpsys` has no `GL mtrack` line | GL is shown as NaN there (documented in the output) |

## Test Results
```
node --check android/scripts/mem-same-tab.mjs → ok
node android/scripts/mem-same-tab.mjs --adb <adb> --serial emulator-5554 --loads 6 --settle 10
  (emulator NovaEmu, com.nova.browser.debug 2.16-debug built 2026-12-01 from this branch)
pid 4461, start: PSS 150 MB
load 1 wikipedia: ready 22.3 s, PSS 150 MB
load 2 bbc:       ready 39.7 s, PSS 159 MB
load 3 wikipedia: ready 23.9 s, PSS 150 MB
load 4 bbc:       ready 48.4 s, PSS 156 MB
load 5 wikipedia: ready 19.5 s, PSS 151 MB
load 6 bbc:       ready 46.4 s, PSS 158 MB
PSS after loads: min 150 MB, max 159 MB, last − first 8 MB
```
The emulator has no GL mtrack accounting, which is where the Pad's leak showed. So this run confirms the script works and that PSS is flat. It is not a substitute for the Pad.

## Files Created
| File | Purpose |
|------|--------|
| `android/scripts/mem-same-tab.mjs` | same-tab page-replacement memory check (PSS + GL per load) |
| `doc/2026-12-01-nova-mem-same-tab-script.md` | This record |

## Next
- On the Pad (debug build installed and open): `node android/scripts/mem-same-tab.mjs --adb <adb> --serial IZ9HSSBUYHG6G6AU`. Pass means PSS stays near ~235 MB and GL near ~22 MB across the 6 loads.
