# OnePlus Pad Smoke Test After ES Modules and Custom Elements

**Date:** 2026-11-25
**Session:** "do smoke testing on the device connected"
**Status:** Completed (testing only, no source changes)

---

## Summary
The OnePlus Pad (IZ9HSSBUYHG6G6AU, unlocked) was connected. The Pad had the 2026-11-22 build, so a fresh debug APK was built from the current branch: 2.16 with the memory fixes, ES modules, page APIs and custom elements. It was installed with `install -r`, which keeps data. The smoke test passed 10/10, and five live sites loaded with fewer errors and flat memory.

## Test Results

### Smoke test
```
node android/scripts/device-smoke-test.mjs --serial IZ9HSSBUYHG6G6AU
  [PASS] adb is reachable
  [PASS] device connected and authorized — IZ9HSSBUYHG6G6AU
  [PASS] debug APK found (15.9 MB)
  [PASS] APK installed — adb install -r → Success
  [PASS] app launched — cold start 2739ms
  [PASS] boot log markers present
  [PASS] activity is resumed (foreground)
  [PASS] window.novaNative bridge is installed
  [PASS] ChromeStateSnapshot shape looks right — 79 tab(s)
  [PASS] createTab() is reflected in state — tabs 79 → 80
  All checks passed.
```

### Live sites on the Pad (ready time, script errors, app memory after load)
| Site | Ready | Script errors now | Before (2026-11-22 sweep) | Nova PSS |
|---|---|---|---|---|
| MDN | 4.6 s | **0** | 1 (`e.C is not a function`, ES modules) | 224 MB |
| GitHub | 59.0 s | **0** | 3 (`reading 'C'`, ES modules) | 216 MB |
| Google | 8.1 s | **0** | 3 (XHR constructor, `document.fonts`) | 220 MB |
| Wikipedia | 7.8 s | 0 | 0 (19.2 s ready) | 223 MB |
| BBC | 7.3 s | 1 (`Couldn't find a style target`, dotcom-bootstrap) | 0–1; 38.5 s ready | 228 MB |

## Observations
- **Memory stays flat** across the five loads: 216 to 228 MB for the app process. On 2026-11-22 it grew to 1.65 GB and pages stopped loading.
- **Error fixes hold on the device:** MDN, GitHub and Google now load with no script errors. These were the ES-module, XHR-constructor and `document.fonts` failures.
- **GitHub is slower** (59 s to ready, against 30–40 s before). It now runs its whole module bundle and custom elements instead of failing early. Not investigated this session; it is the next performance item.
- **BBC** still reports "Couldn't find a style target" from its bootstrap, a style-insertion target lookup; it was seen in the 2026-11-22 sweep too.
- **Tabs:** the smoke test adds one tab per run and never closes it (79 tabs). This is a known harness gap.

## Files Created
| File | Purpose |
|---|---|
| `doc/2026-11-25-nova-android-pad-smoke-after-modules.md` | this record |
