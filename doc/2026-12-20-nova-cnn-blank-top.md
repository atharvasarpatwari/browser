# CNN's Blank Top: fit-content Heights, Column Percentage Heights, the Header Ad Slot

**Date:** 2026-12-20
**Session:** Fix the CNN item from the tablet sweep (`2026-12-20-nova-text-centring-npr-icons.md`: "Top ~400 px blank, no ready within 45 s").
**Status:** Completed offline. Not yet checked on the OnePlus Pad: it isn't connected to this cloud session.

---

## Summary
CNN's home page (edition.cnn.com, fetched with an Android WebView user agent, rendered offline at the Pad's 1400 px CSS width) had nothing painted above y ≈ 512, with or without scripts. There were three causes:
- The sticky header was 40 px tall instead of 318 px, so the page started under it.
- The header's 276 px ad slot was reserved for an ad that Nova blocks, so it stayed as a black band.
- The lead story's video was a 442 px square.

After the fixes, the header is 318 px and the stories start right under it. With the ad blocker on, the empty ad slot is hidden.

## Root Causes

### 1. `height: fit-content` resolved to 0
**File:** `src/browser/rendering/css5/cascade.ts` (`computeComputedStyles`)
**Problem:** CNN's header is `.header__wrapper-outer{position:sticky;top:0;height:auto}` around `.header__wrapper-inner{height:fit-content;min-height:40px;position:sticky}`. The inner box holds the 276 px ad slot and the 42 px nav.

Layout compares heights against `'auto'` in many places. Anything else is resolved as a length, so `fit-content` was 0 and then clamped to 40 px. The content wrapper started at y = 40, under the sticky header (z-index 9998), whose black ad slot covered 40–276 px.
**Fix:** CSS Sizing 3 §3.2. In the block axis, `min-content` / `max-content` / `fit-content` (with `-webkit-`/`-moz-` and the `fit-content()` form) behave as the initial value. They are now computed that way once, after the cascade:
```ts
for (const [prop, initial] of BLOCK_AXIS_SIZES) {   // height auto, min-height auto, max-height none
  const v = computed.get(prop);
  if (v !== undefined && INTRINSIC_SIZE_KEYWORD.test(v)) computed.set(prop, initial);
}
```
Widths are unchanged: layout already handles the width keywords (`INTRINSIC_WIDTH`).

### 2. A column flex item's percentage height resolved against the width
**File:** `src/browser/rendering/layout-engine.ts` (`layoutFlexContainer`, flex basis)
**Problem:** CNN's lead story is a muted autoplay `<video class="interactive-video__player">` (`width:100%; height:100%`) in `.interactive-video__container{display:flex; flex-direction:column}` with an auto height. The `flex-basis: auto` path resolved `height: 100%` with `rc('height')`, which takes percentages of the available *width*. The video was 442 × 442, a blank square above the headline. The horizontal case already guarded percentages (`cyclicPercentage`). The column case had no guard.
**Fix:** CSS 2.2 §10.5. A column item's percentage height resolves against the column's definite content height (`columnMainSize`), and is auto (content-sized basis) when there is none:
```ts
const pctColumn = !isHorizontal && !!rawMain && rawMain.includes('%');
if (pctColumn && columnMainSize !== null && /^[\d.]+%$/.test(rawMain!.trim())) item.flexBasis = columnMainSize * parseFloat(rawMain!) / 100;
else if (rawMain && rawMain !== 'auto' && !pctColumn && !(isHorizontal && this.cyclicPercentage(rawMain))) item.flexBasis = rc(...);
else autoBasis = true;
```
`height: 50%` in a 200 px column was 221 px (50% of the 442 px width). It is now 100 px.

Nova's engine does not paint `<video>`, so the unplayable clip now has no height and the headline sits under the header. Chrome would play the clip there.

*Update 2026-12-21:* with the default object size (`2026-12-21-nova-video-default-size.md`), the clip is now 442 × 221, as in Chrome. It is still blank, because Nova paints no video.

### 3. The blocked ad's reserved box stayed
**File:** `src/browser/security/ad-blocker.ts` (`SITE_HIDING_SELECTORS`)
**Problem:** CNN reserves the top ad's space: `.ad-slot-header__wrapper{min-height:276px}` and a `#0c0c0c` background at 1024 px and wider. Nova blocks the ad, so the box stayed as a black band at the top of the page. This is the same pattern as BBC's slot (`2026-12-20-nova-bbc-empty-ad-slot.md`).
**Fix:** `['cnn.com', ['.ad-slot-header__wrapper']]`. It applies only on cnn.com and its subdomains, and only while the ad blocker is on. CNN's sticky-header script only reads and clears inline styles on that element, so `display:none !important` is safe.

## Not Fixed / Found
- **The menu needs CNN's script:** `.header__nav{visibility:hidden}` until an inline script fits the items and shows them. In the probe, CNN's external bundles were not fetched through `loadScript`, so the scripted state wasn't seen offline. The tablet will show whether the menu appears.
- **Bare `<video>` size:** Nova sizes a `<video>` with no attributes as 600 × 24 (a line). Chrome uses the 300 × 150 default object size. This didn't matter here, because Nova paints no video.
- **"Never finished loading":** the probe rendered in 6 s without scripts and 11 s with inline scripts. The device's missing "ready" event within 45 s needs the tablet.

## Files Modified
| File | Change |
|------|--------|
| `src/browser/rendering/css5/cascade.ts` | Block-axis intrinsic size keywords computed as `auto` / `none` |
| `src/browser/rendering/layout-engine.ts` | Column flex basis: a percentage height uses the definite column height, else auto |
| `src/browser/security/ad-blocker.ts` | `cnn.com` → `.ad-slot-header__wrapper` in the per-site hiding list |
| `tests/ad-blocking-network-192.test.ts` | CNN's header slot hidden, its nav kept; the same class on another site untouched |
| `doc/README.md`, `doc/analytics.html` | This doc registered |

## Files Created
| File | Purpose |
|------|--------|
| `tests/cnn-blank-top-238.test.ts` | 4 cases: fit-content header (318 px, content at 318), min/max-content keywords, `height:100%` in an auto column, `height:50%` in a 200 px column |
| `doc/2026-12-20-nova-cnn-blank-top.md` | This change log |

## Test Results
Each new case failed before its fix (source stashed, tests kept):
```
× sponsored search results are hidden on Google, Bing and DuckDuckGo; organic results stay   (CNN slot: 'block')
× a fit-content height is the content height (CNN sticky header)
× min-content / max-content heights are auto, max-height max-content is none
× a percentage height in an auto-height column is auto, not the width (CNN lead video)
× a percentage height in a definite-height column still resolves against it
Tests  5 failed | 6 passed (11)
```
After:
```
npx vitest run tests/cnn-blank-top-238.test.ts tests/ad-blocking-network-192.test.ts  → 2 files, 11 passed
npx tsc --noEmit -p .  → 0 errors
npx vitest run  → Test Files 393 passed (393); Tests 11734 passed (11734)
```

## Verification
- Fetched `https://edition.cnn.com/` (6.7 MB) with an Android WebView user agent and rendered it offline through `PageRenderer` at 1400 × 900, using CNN's inline CSS, without and then with scripts (throwaway probe, not committed).
- Before: header 1400 × 40, content at y = 40, first painted text at y = 512.
- After fix 1: header 1400 × 318 (ad slot 0–276, nav 276–318), content at y = 318. After fix 2, the lead video is no longer a 442 px square. Fix 3 hides the 276 px slot on the device, where the ad blocker is on.
- Tablet check pending: the OnePlus Pad isn't reachable from this cloud session.
