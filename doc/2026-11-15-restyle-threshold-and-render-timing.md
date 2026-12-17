# Restyle Threshold and Always-On Render Timing

**Date:** 2026-11-15
**Session:** Follow-up to `doc/2026-11-12-nova-android-2.13*.md` (frames cost 1.8–3.2 s; "the 40% full-pass threshold is the next thing to look at") and the CNN timing gap from `doc/2026-11-09-nova-android-2.02-render-speed-style-pass.md`.
**Status:** Completed for the threshold (measured offline, unit-tested, full suite green). The device end-to-end number did not move. Per-frame device cost not measured.

---

## Summary
The incremental style pass ran whenever ≤40% of elements were dirty. Measured on a 4,004-element page (CNN is about that size), the incremental pass is far slower than the full pass once more than ~3% is dirty. The threshold is now 5%. A second change always logs `[nova-timing] ready <url> <ms>` so device timing can be read from logcat.

## Requested vs done
The request was to avoid the full pass above 40% dirty. The measurements show the opposite: above 40% the full pass is the cheaper path (~0.4 s), and the incremental pass costs 3–9 s there. Removing the full-pass fallback would make frames slower. The user chose to lower the threshold to 5% instead.

## Root Causes (performance)
### 1. Incremental restyle is far slower than the full pass at CNN scale
**File:** `src/browser/engine/page-renderer.ts` (`restyleDirtyElements`)
**Problem:** the full pass is used only above 40% dirty. Measured with `recalcStylesIncremental` vs `applyComputedStyles` on the same dirty set (temporary benchmark, removed):

| Dirty fraction | Full pass | Incremental pass |
|---|---|---|
| 1% | 0.36–0.43 s | 0.12 s (after warm-up; first run 0.51 s) |
| 3% | 0.34–0.36 s | 0.35–0.45 s (crossover) |
| 10% | 0.37–0.40 s | 1.09–1.19 s |
| 20% | 0.34–0.35 s | 2.19–2.38 s |
| 30% | 0.35–0.45 s | 3.10–3.74 s |
| 50% | 0.35–0.41 s | 5.79–7.01 s |
| 80% | 0.37–0.38 s | 9.05–9.39 s |

Page: 4,004 elements (500 repeated blocks), viewport 800×1200. The 2.13 doc's frame cost (1.8–3.2 s) falls in the range where the incremental pass runs.

**Fix:**
```ts
- if (total > 0 && dirty / total > 0.4) this.applyComputedStyles(this._lastRules);
+ if (total > 0 && dirty / total > 0.05) this.applyComputedStyles(this._lastRules);
```

### 2. No visible timing for a page render on device
**File:** `src/browser/engine/browser-engine.ts` (after `Page ready`)
**Problem:** the "Page ready (Nms)" line exists only when `config.debug` is on, which release and debug builds don't set. The device could not be timed reliably (the earlier CNN run stopped at a blank page with no end signal).
**Fix:** one `console.info` per load, always on. The Android `EngineWebView` forwards it to logcat (tag `NovaEngine`).
```ts
console.info(`[nova-timing] ready ${session.entry.url} ${elapsedMs}ms`);
```

## Files Modified
| File | Change |
|------|--------|
| `src/browser/engine/page-renderer.ts` | full-pass threshold 40% → 5%, with the measured reason in a comment |
| `src/browser/engine/browser-engine.ts` | always-on `[nova-timing] ready` line |

## Files Created
| File | Purpose |
|------|--------|
| `tests/restyle-threshold-213.test.ts` | 10% dirty → full pass; a single dirty element → incremental pass |
| `doc/2026-11-15-restyle-threshold-and-render-timing.md` | this change log |

## Test Results
```
npx vitest run tests/restyle-threshold-213.test.ts   -> 2 passed (2)
npx tsc --noEmit -p .                                -> exit 0
npx vitest run                                       -> Test Files 351 passed (351); Tests 11507 passed (11507)
```
Temporary benchmark (`tests/zz-bench-restyle.test.ts`, deleted after measuring): numbers in the table above.

## Device (OnePlus Pad Go, Nova debug build, CNN)
| Build | Engine `[nova-timing] ready` (ms) |
|---|---|
| 40% threshold, with timing line | 48,814 |
| 5% threshold | 47,916 |

The end-to-end time barely changed (~1 s, within run-to-run noise). The total includes network fetch and CNN's scripts, so it does not isolate the restyle cost. Per-frame style time on the Pad was not measured. Next: measure per-frame restyle time on the device (a frame counter or trace inside the engine) before claiming a frame-time gain.

## Verification steps
- Measured both style paths on the same dirty sets at 484 and 4,004 elements (temporary benchmark).
- Ran the new threshold tests (they fail if the threshold reverts to 40%: a 10% dirty case would then take the incremental path).
- Rebuilt the debug APK, installed on the Pad (`install -r`, Success), navigated to CNN, and read `[nova-timing] ready` from logcat.
