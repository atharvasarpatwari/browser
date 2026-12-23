# A New Page Starts at the Top, and Keeps What the Reader Scrolls During Its Load

**Date:** 2026-12-22
**Session:** Fix the scroll offset that a new page took over from the previous one until its load ended
**Status:** Completed

---

## Summary
Following a link from halfway down a page showed the next one scrolled down. It jumped to the top when its load ended, and whatever the reader had scrolled until then was lost. The offset now changes together with the page on screen, at the new page's first bitmap. Back, Forward and reload return to their place from that bitmap on, and scrolling during the load is kept.

## Before and After
Measured with the real engine, renderer and paint engine. Three things the task took for granted (in bold) were not so before the fix:

| Case | Before | After |
|------|--------|-------|
| Link from 1200 | First at 1200, then 0 at the end of the load | 0 from the first bitmap |
| Reader scrolls the new page to 700 during its load | 0 at the end | 700 |
| Back to a page left at 1200 | At the offset of the page being left, 1200 only at the end | 1200 from the first bitmap |
| **Forward** to a page left at 300 | 0 | 300 |
| **Reload** at 1200 | 1200 during the load, then 0 | 1200 |
| Back to a page left during its load at 700 | 0, and Back to the page before it (left at 1200) went to 700 | 700, then 1200 |
| Back to a page that is too short at first (left at 3000) | 3000 at the end | As far down as it goes, 3000 at the end |
| Reader scrolls to 700 during the load, and a dialog locks the page to one screen when it ends | 0 once the dialog is closed | 700 |
| **Links to a `#fragment`** | Never reach their target | Unchanged, see Found, Not Fixed |

## Root Causes
### 1. The offset was only changed at the end of the load
**File:** `src/ui/components/navigation-fetcher.ts`
**Problem:** The paint engine has one offset for whatever it painted last. It was set on `pageLoadReady` only, but a page with scripts is on screen long before that, through `pageRepainted`.

Comparing the session's entry with `shownEntryId` does not tell when the new page appears. Every repaint carries the new session from the start of the load, also those of the previous page, which is often still on screen: Back and Forward show no "Loading …", and after a tap on a link the frame that every tap asks for draws the page again. Comparing entries would have sent that page to the top.

**Fix:** `PaintEngine.getScroll()` now also returns the document painted last. If that is not the page on screen, this is the new page's first bitmap. It is put where the reader had it, or at the top. The end of the load does that once more unless the page is there already, because it may have been too short until then.
```ts
const { document, setTo } = this.paintEngine.getScroll();
if (document !== this.shownDocument) {
  this.placePage(e.session.entry.id);
  this.engine.notifyPageRepainted(); // the scrollbar listens before this class: it has read the previous offset
  break;
}
```

### 2. The offset was saved too early, and under the wrong entry
**File:** `src/ui/components/navigation-fetcher.ts`
**Problem:** It was read on `navigationStarted`. Back and Forward don't send that event, so nothing was saved for Forward. A page left during its load was not `shownEntryId` yet, so its offset went to the page before it.

**Fix:** It is saved whenever the reader scrolls, under the entry on screen. That also covers scrolling the old page while the next one downloads. `getScroll().setTo` is where `setScroll` last put the page. It tells a scroll from a page that only got shorter, so an offset the page can't reach yet is not overwritten.
```ts
if (setTo !== this.shownAt) { // the reader scrolled
  this.shownAt = setTo;
  this.scrolls.set(this.shownEntryId, setTo);
}
```

### 3. A reload is a new history entry
**File:** `src/ui/components/navigation-fetcher.ts`
**Problem:** `NavigationController.reload()` gives the entry a new id. Nothing was saved under it, so the end of the load put the page at 0.

**Fix:** The new entry takes over the offset of the one it replaces, and the page on screen if it belongs to that one. Reloading a page that has not appeared yet therefore doesn't give it the previous page's offset.
```ts
case 'navigationCommitted':
  if (e.entry.type === NavigationType.Reload && !this.scrolls.has(e.entry.id)) {
    this.scrolls.set(e.entry.id, this.scrolls.get(this.committedEntryId) ?? 0);
    if (this.shownEntryId === this.committedEntryId) this.shownEntryId = e.entry.id;
  }
  this.committedEntryId = e.entry.id;
  break;
```

### 4. A flick went on in the next page
**File:** `src/ui/components/page-scroll/page-scroll-controller.ts`
**Problem:** A flick on the old page while waiting kept scrolling the new one, by 2,127 px in the test. The jump to the top at the end of the load used to hide it.

**Fix:** The flick ends when something else has moved the page.
```ts
if (Math.abs(this.flingVelocity) < FLING_MIN || !canvas || before !== y) { this.flingVelocity = 0; return; }
```

### 5. A video of the old page scrolled the new one
**File:** `src/ui/pages/browser-window.ts` (`openVideoPlayer`, new in PR #26)
**Problem:** A navigation closes the player. But the old page can still be tapped while the next one downloads, and a video started then stayed open over the new page. The player scrolls the page to its video when that is out of view, so the new page went to where the old video had been.

**Fix:** The player also closes when another page is on screen.
```ts
const page = this.paintEngine?.getScroll().document; // when the player opens
// on every repaint:
if (!host.isConnected || !canvas || !box || this.paintEngine?.getScroll().document !== page) { close(); return; }
```

## Files Modified
| File | Change |
|------|--------|
| `src/ui/components/navigation-fetcher.ts` | Offset set at a page's first bitmap and again at the end of its load; saved as the reader scrolls; a reload takes over its entry's offset |
| `src/browser/rendering/paint-engine.ts` | `PageScroll` has `document` (painted last) and `setTo` (where `setScroll` last put the page) |
| `src/ui/components/page-scroll/page-scroll-controller.ts` | A flick ends when the page is moved by something else |
| `src/ui/pages/browser-window.ts` | The video player closes when another page is on screen |
| `tests/navigation-fetcher-scroll.test.ts` | 9 new cases: 8 on the real controller and engine, 1 on the real renderer too. The old fake now reports scrolls the way the window does |
| `tests/page-scroll-engine.test.ts` | 1 new case: `document` and `setTo` |
| `tests/page-scroll-controller.test.ts` | 1 new case: the flick |
| `tests/page-tap-activation.test.ts` | 1 new case: the old page's video |
| `doc/README.md`, `doc/analytics.html` | This log registered |

## Files Created
| File | Purpose |
|------|---------|
| `doc/2026-12-22-nova-scroll-during-load.md` | This change log |

## Test Results
```
npx vitest run --shard=1/2 --maxWorkers=1   → Test Files  198 passed (198);  Tests  5514 passed (5514)
npx vitest run --shard=2/2 --maxWorkers=1   → Test Files  197 passed (197);  Tests  6540 passed | 87 expected fail (6627)
                                              together 395 files, 12,141 tests: main's 12,130 and the 11 new ones
npx tsc --noEmit -p .                       → exit 0
npx eslint <the changed .ts files>          → 0 errors, and the same 10 unused-name warnings as on main

npx vitest run tests/navigation-fetcher-scroll.test.ts tests/page-scroll-engine.test.ts \
               tests/page-scroll-controller.test.ts tests/page-tap-activation.test.ts
  with main's source (be9c1e6)              → Tests  12 failed | 52 passed (64)
  with the fix                              → Tests  64 passed (64)
```

## Verification Steps
- The 11 new cases against `main`'s source: all fail. The twelfth failure is an old case that follows the video one in the same file and finds the player it left open.
- Eight scenarios on the real engine, renderer and paint engine, before and after: the table above.
- The app in a desktop browser with a stand-in for the Android bridge, on local pages whose script arrives 6 to 15 s late:
  - Original source: page B appears at 1200, the reader scrolls to 1900, and the end of the load puts it at 0.
  - With the fix: B appears at 0, the reader scrolls to 700, and it stays there. The scrollbar agrees.
  - Back, Forward, reload with scrolling during the load, a page too short at first, and a flick that is still running when the next page appears.
  - A video started 2.9 s into a load that ended at 15.2 s played on through the end. Neither it nor the page (at 1200) moved.
  - Back, with the old page's video started during the download: it closed when page B appeared, and B was at its 300 from the first bitmap on.
- Nothing was checked on a phone or tablet. The video was a silent WAV file, so repeat that check with a real video on the device.

## Merged with Main on 2026-12-23
PR #27 (the page height counts what sticks out of html and body) reached `main` first (`9819e8c`). As text only `doc/analytics.html` conflicted: both entries kept, the totals recomputed.

In behaviour the two met in one place. Since PR #27, a page pinned to the viewport can be scrolled, a dialog with `overflow: hidden` locks it to one screen, and it is back where it was when the dialog closes. If such a dialog was open when the load ended, `placePage` put the page at its offset once more, got 0 back because one screen can't scroll, and the place was lost. It now leaves a page alone that is already there:
```ts
if (document !== this.shownDocument || setTo !== at) this.shownAt = this.paintEngine.setScroll(at);
```
One new case for it, which fails without that line's condition (0 instead of 700).
```
npx tsc --noEmit -p .                                             → exit 0
npx vitest run <the 108 test files that import the changed code>  → 2,090 tests: 2003 passed | 87 expected fail
```
On the first pass 48 cases of `tests/dom-apis-174.test.ts` failed: three other full test runs were using every core, its page's scripts took 6.2 s, and it reads their results after a fixed time. Run again by itself, all 68 pass. The full suite on the merged code runs in CI.

## Tap to Play
PR #26 reached `main` during this session, so this branch sits on it (`be9c1e6`). This settles the item "A new page keeps the old page's scroll offset until its load ends" in `2026-12-22-nova-tap-to-play-video.md`, "Found, Not Fixed".

## Found, Not Fixed
All of these are older than this change.
- **A page can't scroll itself, so links to a `#fragment` don't work.** A tap on `#section` does nothing: `activateElement` in `browser-window.ts` skips such links. `/page#section` opens at the top, because nothing looks the target up. For scripts, `scrollTo`, `scrollBy` and `scrollIntoView` do nothing and `scrollY` is always 0 (`src/browser/js/index.ts`, `dom-bindings.ts`).
- **Back forgets the place on pages that change their own address.** `history.replaceState`, a hash change and switching tabs all replace the history entry under a new id (`navigation-controller.ts`), and the offset is stored by id. Many sites call `replaceState` while they load.
- **An old page can paint over the new one.** Already described in the video log, and fixed separately (`2026-12-22-nova-left-page-picture.md`, not merged yet). The probe shows it as well: `/b`, left during its load, was painted over `/c` when its script arrived.
- **No scrollbar at first when "Loading …" was on screen.** The scrollbar is drawn before the page's canvas exists. It appears with the first scroll or at the end of the load.
