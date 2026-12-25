# Photos That Load or Change While a Page Is Still Loading (NPR's Photos)

**Date:** 2026-12-23
**Session:** NPR's story photos could stay missing or blurry for good on the OnePlus Pad (bug 4 of the 2.18 test)
**Status:** Completed. NPR was checked on the tablet on 2026-12-25: after each of four cold starts all 45 pictures down the page were there, none softer than NPR's own files.

---

## Summary
Once a page is drawn, Nova waits for its embedded frames, icons and CSS pictures. Until all of them had answered, nothing followed the page's changes. On NPR that took 10 s, and by then its photos had loaded and its script had swapped them for sharper ones. Nova now follows the page from its first full drawing on.

## Root Cause
### Changes were followed only after the waits
**File:** `src/browser/engine/page-renderer.ts`, `render()`
**Problem:** `initReflowController(doc)` starts everything that reacts to a finished page: redraws, new sizes for pictures that load, requests for pictures that scripts add or swap, styles that scripts add. It was the last step, after three waits:
```ts
const iframeCount = await this.renderIframeChildren(doc, result.url); // one after the other
const svgCount = await renderInlineSvgs(…);
const cssImageCount = await loadCssImages(…);
if (iframeCount > 0 || svgCount > 0 || cssImageCount > 0) {
  paintEngine.paint(doc);
  domTree.clearMutations();   // and what scripts had changed meanwhile was thrown away
}
this.initReflowController(doc);
```

What happened during the waits was lost:

| During the waits | Result |
|---|---|
| A photo loads | Not laid out again. NPR's `width: 100%` photos stayed 0 px tall |
| A script swaps a photo | The new one was never requested. In the log of a cold start on the Pad, NPR's photos were requested at 100 and 300 px only; the script picks up to 1000 px |
| A script adds a photo | It kept the size of its placeholder |
| A script adds a style | It had no effect |

**Fix:** The call moved up, before the waits and after the first full drawing. The recorded changes are no longer thrown away.
```ts
domTree.clearMutations();     // those of the first full drawing
this.initReflowController(doc);
const iframeCount = await …   // the waits
```
Scripts still run before it. That order was chosen on purpose (CNN's scripts took 10 to 20 s longer with redraws in between) and has not changed.

## In a Real Browser
Development build in the app's built-in browser, with a made-up page: a photo as wide as the page, a script that swaps it after 1.5 s, and an embedded frame that answers after 8 s.

| | Before | After |
|--|--------|-------|
| Photo on screen | 8.3 s | 1.1 s |
| Sharper photo | Never requested | On screen at 2.1 s |
| Embedded frame | 8.3 s | 8.3 s |

## Merging With Other Branches
Two local branches change the same lines:
- `claude/agitated-shirley-fefccc` (8b97ca0) fixes the first row of the table above by remembering such photos (`early`). With this change `early` always stays empty and can go.
- `claude/quizzical-satoshi-464790` adds `if (this.lastDocument !== doc) return;` after each wait. Keep both.

## Found, Not Fixed
- Embedded frames are fetched one after the other, and icons and CSS pictures only after the last of them. A slow frame therefore still delays the page's icons.

## Files Modified
| File | Change |
|------|--------|
| `src/browser/engine/page-renderer.ts` | `render()`: changes are followed before the waits |
| `tests/bing-scripts-221.test.ts` | 1 test: a photo that loads, a photo that is swapped and a style that is added during a wait |
| `doc/README.md`, `doc/analytics.html` | This doc registered |

## Files Created
| File | Purpose |
|------|--------|
| `doc/2026-12-23-nova-changes-during-load.md` | This change log |

## Test Results
```
npx vitest run tests/bing-scripts-221.test.ts   -> 11 passed
  with the old order: the new test fails on all three points (photo 0 px tall, swapped photo not requested, style not applied)
full suite (npx vitest run, three parts)        -> 395 files, 12,163 tests, all pass
  rtc-api "two peer connections …" timed out on the busy PC and passed on its own; it uses none of the changed code
  tab-context was missing from the report (its worker had not started) and was run on its own: 25 passed
npx tsc --noEmit -p .                           -> 0 errors
```
The suite also covers `2026-12-23-nova-fullscreen-video.md`, which is one commit earlier on the same branch.
