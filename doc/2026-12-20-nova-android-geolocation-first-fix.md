# Geolocation Returns a Position for the First Time (OnePlus Pad); Check #5 Asks for High Accuracy

**Date:** 2026-12-20
**Session:** On the tablet: relax the `isEmulator` gate on feature-test check #5 and confirm that `getCurrentPosition` returns a fix. Until now geolocation had never returned a position anywhere (`2026-11-05-nova-android-emulator-test-results.md` #5).
**Status:** Completed. Check #5's steps PASS on the Pad: a fresh GPS fix in 37 s, then 23 s.

---

## Summary
- **Gate:** already relaxed on 2026-12-15 (`67009d2`, `2026-12-15-nova-android-pad-cnn-timing-checkerboards-geo-gate.md`). On a device the check skips `emu geo fix` and accepts any real coordinate.
- **Why it still failed on the Pad:** low accuracy, the Geolocation API default, never turns the GPS on. The Pad has network location off. See root cause #1.
- **With `enableHighAccuracy: true`:** `getCurrentPosition` returned a fresh position, the first ever from Nova:
  - first run: 37.0 s, accuracy 10.9 m, fix 0.17 s old;
  - repeat with the check's new options: 23.3 s, accuracy 8.1 m.
- **The check now:**
  - asks for high accuracy;
  - allows 60 s on a device (25 s on the emulator).

## Root Causes

### 1. Low accuracy never turns on the GPS
**File:** `android/scripts/emulator-feature-test.mjs` (check 5)
**Problem:** the check called `getCurrentPosition` with `{ timeout: 25000, maximumAge: 0 }`, which means low accuracy.
- Android WebView, not Nova, picks the provider. Nova only answers the permission prompt.
- WebView turns low accuracy into a fused-provider **BALANCED** request (`dumpsys location`: `fused provider +registration …/com.nova.browser.debug -> Request[@0 BALANCED]`).
- BALANCED uses network location. That is off on the Pad (Google Location Accuracy off, `network provider enabled=false`), and BALANCED never starts the GPS (`gps provider request = ProviderRequest[OFF]` throughout).
- Result: `3: Timeout expired` at 25 s, and again at 120 s.

With high accuracy, WebView sends a HIGH_ACCURACY request. The GPS turns on (`gps provider request = ProviderRequest[@0, HIGH_ACCURACY, WorkSource{… com.nova.browser.debug}]`), receives a fix, and the fused provider delivers it to Nova.

**Fix:**
```js
    // WebView maps the default low accuracy to a fused BALANCED request, which never turns the GPS on: a device
    // with network location off then times out. Ask for high accuracy, and give a real GPS fix time (~20-40 s).
    const geoTimeout = isEmulator ? 25000 : 60000;
    await js(`window.__geo = null; navigator.geolocation.getCurrentPosition(
      ...
      { timeout: ${geoTimeout}, maximumAge: 0, enableHighAccuracy: true }); 'started'`);
    ...
    }, geoTimeout + 5000, 1000);
```
The 12-15 "no position indoors" result had the same cause. The GPS was capable of a fix (TTFF about 17 s in `dumpsys location`), but nothing asked for one.

## Findings (not fixed)
- **Low-accuracy pages get no position on such a device.** On a device with network location off, a page that calls `getCurrentPosition` without `enableHighAccuracy` gets no position from Nova. This is WebView and Android behaviour, not a Nova bug. The fix on the device is to turn Google Location Accuracy on.

## Files Modified
| File | Change |
|------|--------|
| `android/scripts/emulator-feature-test.mjs` | check #5: `enableHighAccuracy: true`; 60 s timeout on a device |
| `doc/README.md` | index row |
| `doc/analytics.html` | DOCS entry, stats synced |

## Files Created
| File | Purpose |
|------|--------|
| `doc/2026-12-20-nova-android-geolocation-first-fix.md` | This change log |

## Test Results
```
Device: OnePlus Pad (OPD2305, user build), com.nova.browser.debug 2.17-debug, Location on (location_mode 3),
network location off. Run by hand over the devtools socket (adb forward tcp:9333 ->
webview_devtools_remote_<pid>, cdp-client.mjs), because the script's setup uninstalls the app and wipes its downloads.

getCurrentPosition {timeout 25000, maximumAge 0}            -> Android prompt, "Only this time" -> 3: Timeout expired (38.1 s incl. prompt)
getCurrentPosition {timeout 120000, maximumAge 0}           -> 3: Timeout expired (120.0 s); fused BALANCED request, GPS OFF
getCurrentPosition {timeout 90000, maximumAge 0, high acc.} -> position, 37.0 s, acc 10.9 m, age 171 ms; GPS HIGH_ACCURACY request
getCurrentPosition {timeout 60000, maximumAge 0, high acc.} -> position, 23.3 s, acc 8.1 m, age 151 ms
(coordinates not recorded here)

node --check android/scripts/emulator-feature-test.mjs -> OK
```

## Verification Steps
- `dumpsys location` was read after each attempt to see which provider and priority the request reached.
- The same options as the edited check were run once (high accuracy, 60 s): PASS.
- **Not done:**
  - The full script, whose setup is destructive.
  - The emulator path. It is unchanged apart from adding `enableHighAccuracy`, and `geo fix` feeds the GPS provider that high accuracy uses.
