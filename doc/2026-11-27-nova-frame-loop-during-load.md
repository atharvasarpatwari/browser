# Frame Loop During Load: the Previous Page's Reflow Frames Stopped, One Selector Tree per Restyle

**Date:** 2026-11-27
**Session:** "next": Pad run of the style rounds, then CNN's 26–36 s script phase
**Status:** Completed (OnePlus Pad: CNN scripts 26–36 s → 2.4 s, ready 48–58 s → 24–28 s; BBC 13.9 s → 7.6 s; GitHub 27.3 s)

---

## Summary
On the Pad, CNN's script phase took 15 s as the app's first page but 26–36 s after another page had been open. There was a 25.7 s silent gap after the script budget was already used up. A CPU profile of the WebView during the load (an unminified diagnostic build over CDP) showed **47%** of the load in reflow frames (`processFrame`):
- incremental restyles (27%), more than half of it rebuilding selector wrapper trees;
- full software rasterization (27.5%, mostly text shadows).

These frames belonged to the **previous page's** reflow controller. It kept running against the shared DOM tree, which already held the new document, until `render()` replaced it at step 11.

## Root Causes
### 1. The previous page's frame loop ran through the next page's load
**File:** `src/browser/engine/page-renderer.ts`
**Problem:** `initReflowController` is called only at the end of `render()`. Until then the left page's controller, its transition engine and its DOM-change listener stayed live. Every DOM change a script made therefore requested a frame on the new document:
- an incremental restyle;
- a layout;
- a paint;
- `onFrameRendered`, which drives a full raster.

The render pipeline restyles, lays out and paints after scripts anyway.
**Fix:** `stopFrameLoop()` runs right after `buildFromHtml`. It stops the reflow controller, the transition engine, the animation runtime and the mutation listener, as on a first load. `dispose()` uses the same helper.
```ts
const doc = domTree.buildFromHtml(htmlDoc);
this.lastDocument = doc;
this.stopFrameLoop();
```

### 2. Each dirty element rebuilt the whole document's selector tree
**Problem:** `recalcStylesIncremental` called `buildSingleStyleable(el)` per dirty element. Each call walked up to `<html>` and built `StyleableElement` wrappers for the entire document, so restyling k elements cost k full walks (16.5% of the profile). It also made the incremental pass look 3–8 ms per element.
**Fix:** One `WeakMap` per pass is shared by every dirty element. An element already built is returned from it.

## On the OnePlus Pad (debug APK, `install -r`)
| Site | before | after |
|---|---|---|
| CNN (after another page) | scripts 26,672–36,537 ms, style2 13–60 ms, ready 48.1–58.8 s | scripts 2,383–2,487, style2 5,861–6,135, **ready 24.4–28.0 s** |
| GitHub | style2 1,237, ready 28.9 s | style2 733, ready 27.3 s |
| BBC | scripts 4,818, ready 13.9 s | scripts 1,217, **ready 7.6 s** |
| MDN | — | ready 4.6 s |

PSS stayed at 230–248 MB. CNN's style2 is now the real full pass (its scripts mark 3,795 elements). Before, that restyle was done piecemeal by the stray frames inside the script phase.

Offline (node), GitHub's incremental style2 went from 1,346 ms to 704 ms with the shared tree.

## Files Modified
| File | Change |
|---|---|
| `src/browser/engine/page-renderer.ts` | `stopFrameLoop()` after the new document is built (and in `dispose`); `buildSingleStyleable(el, nodes)` shares one tree per incremental pass |

## Files Created
| File | Purpose |
|---|---|
| `tests/frame-loop-during-load-227.test.ts` | the previous controller is disposed before the next page's scripts are fetched; two dirty siblings get wrappers from the same tree (both fail with the source reverted) |

## Test Results
```
npx vitest run tests/frame-loop-during-load-227.test.ts → 2 passed (2 failed with page-renderer.ts reverted)
npx tsc --noEmit -p .  → exit 0
npx vitest run         → 377 files, 11,696 tests passed
OnePlus Pad (unlocked): minified debug APK installed; BBC → CNN → GitHub → CNN → BBC → MDN as above
```

## Next
- CNN's style2 (6 s): its scripts mark 3,795 elements, likely by changing an ancestor's class. Restyling only elements whose matched rules depend on that change would cut it.
- GitHub's first style pass (9.5–10 s on the Pad) and css (4–5.5 s) are now its largest phases.
- Text-shadow rasterization (`applyTextShadowToPixels`, 9% of CNN's profile) is the biggest paint cost.
