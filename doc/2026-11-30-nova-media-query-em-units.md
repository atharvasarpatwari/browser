# Media Queries in em/rem (Plan Items 2.17 Gauge, 2.18 "See the Tested Setups")

**Date:** 2026-11-30
**Session:** "Fix gauge liquid clip and 'See the tested setups' offset, items 2.17/2.18 (doc 2026-11-14-nova-android-2.16)"
**Status:** Completed offline. Device check pending (neither the realme nor the Pad was connected).

---

## Summary
adblock.turtlecute.org puts all its phone rules in `@media(max-width:40em)`. The engine read `40em` as 40 px, so no phone ever matched those rules:
- the gauge stayed at the desktop size (200 px, not 168 px);
- "See the tested setups" kept the desktop rule `flex:0 0 auto; margin-left:auto`, so it sat at the right edge, 100 px wide. The phone rule puts it on its own line, indented to the text.

Media features now convert `em` and `rem` to 16 px each.

## Root Causes
### 1. Media-feature lengths ignored their unit
**File:** `src/browser/rendering/css5/cascade.ts`
**Problem:** `evaluateMediaFeature` used `parseInt(feature.value, 10)` for width and height (and for the lower bound of range syntax), so `40em` became 40. A rule written with an em length therefore never matched below its px equivalent. The JS `matchMedia` already converted em, so the page's scripts and its stylesheet disagreed. `evaluateContainerQuery` had the same gap (`parseFloat`).
**Fix:**
```ts
function mediaLength(value: string): number {
  const n = parseFloat(value);
  return /r?em\s*$/i.test(value) ? n * 16 : n;   // em/rem in a media query = initial font size (MQ4 §1.3)
}
```
`mediaLength` is used for `width`/`height` (plain, min-/max- and range bounds) and in `evaluateContainerQuery`.

The saved page, rendered offline at 423x822 (the realme's CSS size), before and after the fix:

| | Before | After |
|---|---|---|
| `.lt_circle` | 200x200 | 168x168 |
| `.i_cta` box | x=294, w=100 (right edge) | x=58.6, w=335.4 (own line, under the text) |
| `.i_cta` flex / margin-left | `0 0 auto` / `auto` | `1 1 100%` / `1.85rem` |

## Gauge clip (2.17): not reproduced
The realme's "trapezoid above the circle" was reported from 2.14 screenshots. It was not re-checked on 2.15/2.16, which fixed that page's flex layout. Offline, the circle is clipped correctly in every state tried: I sampled each pixel of the gauge and the 100 px above it and found nothing drawn outside the circle. The states:
- DPR 1, 2 and 3;
- after 2.5 s of the wave animation;
- with and without the variables the script sets (`--liquid-percentage:-55%` at a 100% score).

I also checked:
- `clip-path:border-box` on `.lt_circle`: it pushes `beginClipShape` with no matching `applyClipShape`, because the keyword parses to no shape. The snapshot is left unused and changes nothing on this page.
- The GPU rasterizer, which ignores `clip`: it is never used for drawing. `rasterizeAsync` has no callers, and the sync path uses its software fallback.

If the realme still shows the trapezoid with this build, it is a device-only cause that needs an on-device dump.

## Files Modified
| File | Change |
|------|--------|
| `src/browser/rendering/css5/cascade.ts` | `mediaLength()`; media width/height and container queries convert em/rem |

## Files Created
| File | Purpose |
|------|--------|
| `tests/media-em-units-228.test.ts` | `max-width:40em`, `min-width:25rem`, `width <= 40em` at 390/423/700 px (fails with the fix reverted) |
| `doc/2026-11-30-nova-media-query-em-units.md` | This change log |

## Test Results
```
npx vitest run tests/media-em-units-228.test.ts → 1 passed; with cascade.ts reverted → 1 failed
npx tsc --noEmit -p .  → 0 errors outside src/browser/service-worker (the known idb errors)
npx vitest run         → 373 files: 372 passed; 11,520 tests passed, 16 skipped. The one failed file, search-performance,
                         is a timing benchmark that failed under full-suite load; alone: 16/16 passed
offline render of the saved page (throwaway probe, deleted) → table above
```

## Next
- On the realme: install a build with this and confirm the gauge (168 px, clipped) and the "See the tested setups" line.
