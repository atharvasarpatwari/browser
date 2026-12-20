# NPR Audio Buttons: Button Content Centred in Its Height

**Date:** 2026-12-20
**Session:** Fix NPR's audio-button labels sitting at the top of their buttons (2.17 leftover)
**Status:** Completed

---

## Summary
A `<button>` now centres its content vertically when it is taller than that content, as Chrome does. NPR's "▶ 7:34" and "+ PLAYLIST" buttons (`min-height: 30px`) drew their label at the top; they are centred on the OnePlus Pad.

## How the real markup was found
NPR's HTML can't be fetched from the PC (Akamai), so the page was loaded in the debug app on the Pad and captured with the app's own save-page snapshot (`window.novaNative.savePage()`, with `window.NovaSavedPages` replaced in the page by a JS stub so nothing was saved). The snapshot's markup:
```html
<div class="audio-module-controls"> <!-- display:flex; align-items:center -->
  <button class="audio-module-listen"> <!-- min-height:30px; padding:0 10px; line-height:1.5 -->
    <b class="audio-module-listen-inner"> <!-- display:flex; align-items:center; height:100% -->
      <b class="audio-module-listen-icon icn-play">…svg…</b>
      <b class="audio-module-listen-text">…<b class="audio-module-listen-duration">· 7:34</b></b>
```
The `display: inline-grid` rule assumed in `2026-12-20-nova-text-centring-npr-icons.md` (fix 7) applies only under `.localization`, so it is not what the home page uses. The buttons are ordinary block-flow buttons, blockified as flex items.

## Root Cause
### 1. A button's content was not centred in its height
**File:** `src/browser/rendering/layout-engine.ts`
**Problem:** The engine laid a button's content out from the top of its content box. Browsers centre it (HTML §15.5.13; Chrome's anonymous button content box behaves as `align-content: safe center`). The inner `height: 100%` resolves against the button's auto height and is therefore auto, so nothing else centred the 21 px label in the 30 px button.
**Fix:** `centreButtonContent()` moves a button's laid-out content down by half the spare height. It is called after the height is clamped in both the block path (`layoutBlockElement`, used for flex items) and the inline-block path. Flex and grid buttons are skipped because they align their own items; form controls whose children are data (`skipsChildLayout`) are skipped too.
```ts
private centreButtonContent(el: DomElement, contentHeight: number, laid: number): void {
  if (el.tagName.toLowerCase() === 'button' && !skipsChildLayout(el) && contentHeight > laid) this.translateContent(el, 0, (contentHeight - laid) / 2);
}
```

## Files Modified
| File | Change |
|------|--------|
| `src/browser/rendering/layout-engine.ts` | `centreButtonContent()`; called from the block and inline-block paths |
| `tests/inline-text-168.test.ts` | 2 cases from NPR's markup: inline-block button, and button as a flex item |

## Files Created
| File | Purpose |
|------|--------|
| `doc/2026-12-20-nova-npr-audio-buttons.md` | This change log |

## Test Results
```
npx vitest run tests/inline-text-168.test.ts            -> 40 passed
  (fix reverted: 2 failed | 38 passed — both new cases)
npx tsc --noEmit -p .                                   -> 0 errors outside src/browser/service-worker
npx vitest run                                          -> Test Files 392 passed (392), Tests 11723 passed (11723)
```

## Verification
Debug build installed on the OnePlus Pad (`adb install -r`, data kept), NPR home page loaded (ready in 21.5 s): "▶ 7:34" and "▶ 3:55" are centred in their blue buttons and "+ PLAYLIST" in its outlined button; icons drawn. The first run's screenshot (45 s) caught the icons before their sprites loaded; at 75 s they are all drawn.
