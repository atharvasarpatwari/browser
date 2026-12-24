# A Web Page Can Scroll Itself: #section Links, scrollTo() and scrollIntoView()

**Date:** 2026-12-23
**Session:** Let links to a `#fragment` and page scripts scroll the page
**Status:** Completed

---

## Summary
A web page could not scroll itself in Nova. A tap on a `#section` link did nothing, `/page#section` opened at the top, and `scrollTo()`, `scrollBy()`, `scroll()` and `scrollIntoView()` were empty functions. They all work now. A jump within the page adds a history entry, as in other browsers, so Back returns to the link. Back, Forward and reload still go to where the reader was, not to the fragment.

`scrollY` and `scroll` events are both left out on purpose, see Decisions.

## Before and After
| Case | Before | After |
|------|--------|-------|
| A tap on `<a href="#section">` | Nothing | The page goes there. Nothing is loaded; the address bar and the tab show the new address |
| Back after such a jump | A script's jump replaced the entry, so Back left the page | Where the link was tapped |
| `/page#section`, with images above the section that arrive late | At the top | At the section from the first bitmap, and still there once the images are in |
| `<a name="x">`, `#caf%C3%A9`, `#`, `#top` | Nothing | Work. A name the page does not have leaves it where it is |
| "Back to top" buttons, scripted tables of contents | Nothing | Work |
| A menu that locks the page and closes when its `#` link is tapped | Only closes | Closes, and the page goes to the section |
| Reload of, or Back to, a page whose images come after its load | As far down as the page went when its load ended | Where the reader was, once the images are in |
| A redirect from `/old#section` | The fragment was lost | It is kept, unless the redirect has its own |
| A redirect to `/new#section`, as share links do | At the top | At the section, also when the page comes from the cache |
| A second visit to a page that was redirected, within five minutes or as long as the server allows | Under the address that was asked for, and as that site | Under the address it was redirected to |

## Root Causes
### 1. Links to a fragment were skipped
**File:** `src/ui/pages/browser-window.ts` (`activateElement`)
**Problem:** It returned `'none'` for every `href` that starts with `#`.

**Fix:** Such a link is followed like any other. One exception is `href="#"` on a button that works by an inline `onclick`. Nova does not run inline handlers, so following the link would only take the reader to the top. The parser notes the attribute where it drops it (`onclickRemoved`).
```ts
if (!href || /^javascript:/i.test(href)) return 'none';
if (href === '#' && link.onclickRemoved) return 'none';
```

### 2. Nothing looked the target up
**Files:** `src/browser/rendering/scroll-target.ts` (new), `src/ui/components/navigation-fetcher.ts`
**Problem:** `placePage` put a new history entry at `scrolls.get(id) ?? 0`.

**Fix:** `fragmentTarget()` finds the element the way HTML describes it: by `id`, then `<a name>`, first as written, then percent-decoded. `offsetTo()` says how far the page scrolls for it, below the room the page keeps for its header (`scroll-padding-top`, `scroll-margin-top`). That takes the place of "top", at the first bitmap and at the end of the load.

Images can arrive after the load has ended, and what a click changes is laid out in the next frame only. So the page has a goal, and each repaint goes there again until the reader or a script scrolls the page:
```ts
interface Goal {
  /** Its offset in the page as laid out now. Null: it has no place there. */
  readonly find: (scroll: PageScroll) => number | null;
  /** The page stays at it, or comes to it, while images and scripts change the layout, until something scrolls the page. */
  readonly follow: boolean;
}
```
While an open menu or dialog locks the page (one screen high, or `body { position: fixed }`), the goal waits until that closes.

Two smaller things stood in the way: an empty inline element such as `<a name="x"></a>` was placed below its line instead of at the text cursor (`layout-engine.ts`), and a redirect dropped the fragment (`resource-loader.ts`).

### 3. A jump replaced the history entry
**Files:** `src/browser/navigation/navigation-controller.ts`, `src/browser/engine/browser-engine.ts`, `src/ui/components/navigation-bridge.ts`
**Problem:** `handleHashChange` put a new entry in the place of the old one. Back left the page, and the reader's place was lost with the entry's id. A jump or `history.pushState()` during the load also left that load unfinished, because `completeNavigation()` refuses an id that is no longer the current entry's.

**Fix:** A jump adds an entry. Back and Forward between two entries of the page that is open only move within it. The `hashChanged` event now carries the entry: the engine completes the load under it, the tab and the address bar show it, and the page goes there. `pushState()` sends a new event, `entryPushed`, for the same reason.
```ts
if (request.type === NavigationType.Replace || entry.url === current.url) this.stack.replace(entry);
else this.stack.push(entry);
```
A jump stays in the page only while that page is loading or loaded. After Stop or an error the address is loaded again.

### 4. The scroll functions were empty
**Files:** `src/browser/js/index.ts`, `src/browser/js/dom-bindings.ts`
**Problem:** `scrollTo`, `scrollBy`, `scroll` and `scrollIntoView` returned without doing anything.

**Fix:** They ask the `PageScroller`, which `NavigationFetcher` is. That covers the window's functions, those of the root element, its `scrollTop`, and `scrollIntoView()` of every element with its `block` option. The page moves through `scrollPageTo` in `browser-window.ts`, so the scrollbar, find highlights, video player and saved places follow.
```ts
export interface PageScroller {
  /** `to` gets the offset the page is at. */
  scrollTo(document: DomDocument, to: (y: number) => number): void;
  scrollIntoView(document: DomDocument, el: DomElement, block: ScrollBlock): void;
}
```

### 5. `location` understood whole addresses only
**File:** `src/browser/js/history-bindings.ts`
**Problem:** `location.href = '#x'` and other relative addresses did nothing. `location.hash = 'x'` without the `#` went to `/pagex`. `hashchange` listeners ran in the middle of the script that jumped, and a jump sent no `popstate`.

**Fix:** Addresses are resolved against the page. `popstate`, then `hashchange`, run as tasks of their own on the page's event loop.

### 6. A saved place was lost when the images came after the load
**File:** `src/ui/components/navigation-fetcher.ts`
**Problem:** Found by the check in the app. The offset was set at the first bitmap and at the end of the load, and the page can be too short both times.

**Fix:** The saved place is a goal too, like a fragment. It also stays stored in full while the page is too short for it.
```ts
const saved = (y: number): Goal => ({ find: () => y, follow: true });
```

### 7. A redirect's own fragment did not reach the page
**File:** `src/browser/engine/browser-engine.ts`
**Problem:** Found in a review of this change. After the download, `commitRedirectedUrl()` puts a new entry object with the same id into the history. The load kept the old object, and the page was put at the fragment of that one's address. `/a/12345`, redirected to `/new#s`, opened at the top.

**Fix:** The load takes the current entry over. A jump during the download goes before the redirect's own fragment: a reader taps `/guide#install`, then `/guide#usage`, while the server still sends `/guide` on to `/guide/`.
```ts
session.finalUrl = session.entry.url === url ? raw.url : raw.url.split('#', 1)[0] + session.entry.parsedUrl.hash;
this.navController.commitRedirectedUrl(session.finalUrl);
session.entry = this.navController.getCurrentEntry() ?? session.entry; // the page opens at its #fragment
```
A load that was left before its download ended could still commit its redirect. That changed the address of the page after it. It stops now before that.

### 8. The page cache forgot redirects
**Files:** `src/browser/networking/cache-manager.ts`, `src/browser/networking/resource-loader.ts`
**Problem:** A redirected page was kept under the address that was asked for, without the one it had come from. A second visit from the cache showed it under the first address, at the top, and its relative links went wrong. **Its scripts also ran as the site that had redirected and could read that site's cookies.** Seen in the app with the old code: `bank.test/out` leads to `other.test`, and on the second visit that page ran as `bank.test` and read its cookie.

**Fix:** An entry's `url` is where the response came from. Its `key` is what was asked for, and entries are removed by that.
```ts
key: url,
url: data.url,
```

### 9. A place at a fragment was lost once a script changed the address
**File:** `src/ui/components/navigation-fetcher.ts`
**Problem:** Found while merging `main`, where a history entry now survives the page's own `history.replaceState()`. The place of a page that nothing has scrolled is not stored, because its fragment says where it is. Some pages take the fragment out of their address after a jump, or put one in. After a tab switch or Back, such a page opened at the top, or at the other fragment.

**Fix:** The place is stored as soon as the address no longer has the fragment that the page was opened with.
```ts
if (!now || now.id !== this.shownEntryId || now.parsedUrl.hash === opened.parsedUrl.hash) return;
if (this.scrolls.get(now.id) === undefined) this.scrolls.set(now.id, this.shownAt);
```

## Decisions
- **A jump adds a history entry**, as in Chrome. A script's jump does so only in answer to the reader: one entry for each tap, within five seconds. Otherwise it replaces the entry. A slideshow that sets `location.hash` would keep the reader from getting back out of the page.
- **`scrollY` and `scroll` events are left out, both.** A real `scrollY` needs the events. It also needs a `getBoundingClientRect()` relative to the screen (it is relative to the page now), and a limit on how often listeners run, since each change they make costs a full layout. `scrollY`, `pageYOffset` and the root element's `scrollTop` still read 0.
- **They read `-0`**, which compares and prints as 0. Dialogs read the offset when they open and scroll back to it when they close. The `-0` tells that from a script that goes to the top, so the page stays where it is.
- **Some scripts are not listened to:** those of an iframe, those of a page the reader is leaving, and those of a page that is loading to return to a saved place, unless the reader has just tapped it. Many pages scroll to their top as they load.

## Merged with main (2026-12-24)
`main` had received the fix for places lost on a tab switch in the meantime (PR #30, `2026-12-23-nova-keep-place-on-tab-switch.md`). Four files conflicted, and both sides were kept in each: `navigation-controller.ts` (a new field each in `NavigationRequest`), `tests/navigation-fetcher-scroll.test.ts` (imports), `doc/README.md` and `doc/analytics.html`. The two changes meet in these places:
- A tab that is shown again loads its page under the same history entry. A fragment in its address is not taken for a jump within the page on screen, because that one is another tab's.
- `replaceState()` during the load does not move the page. It goes to the fragment it was opened with.
- `replaceState()` sends the event that a redirect sends. The load therefore takes the new entry over right after a redirect (root cause 7), not from that event.
- The place at a fragment holds when a script changes the address: root cause 9.

## Files Modified
| File | Change |
|------|--------|
| `src/ui/components/navigation-fetcher.ts` | Goals: fragment, saved place, script. It scrolls the page for scripts, and keeps offsets per entry across jumps and address changes |
| `src/ui/pages/browser-window.ts` | `#` links are followed; links resolve against the history entry; a jump does not draw the page's content anew; the video under a tap is looked up where it was before the click |
| `src/ui/components/navigation-bridge.ts` | A jump shows in the tab and the address bar |
| `src/browser/navigation/navigation-controller.ts` | Jumps add an entry; Back, Forward and `go()` within the page; the `entryPushed` event |
| `src/browser/engine/browser-engine.ts` | The page's load ends under its current entry, also after a redirect; form results are found from every `#` entry of the result; the reader's taps are noted |
| `src/browser/js/history-bindings.ts` | Relative addresses, `location.hash`, event order, one history entry for each tap |
| `src/browser/js/dom-bindings.ts`, `src/browser/js/index.ts` | The scroll functions, `scrollTop`, `document.scrollingElement` |
| `src/browser/networking/resource-loader.ts` | A redirect keeps the fragment |
| `src/browser/networking/cache-manager.ts` | A cached page keeps the address it was redirected to |
| `src/browser/rendering/layout-engine.ts` | The place of an empty inline element |
| `src/browser/rendering/dom-tree.ts`, `html5/dom.ts`, `html5/mutation-observer.ts` | `onclickRemoved` |
| `src/browser/rendering/form-controls.ts` | `descendants()` is exported |
| `tests/navigation-fetcher-scroll.test.ts` | 26 new cases, on the real controller and engine; one on the real renderer too |
| `tests/navigation-controller.test.ts`, `tests/history-api.test.ts` | 8 and 7 new cases |
| `tests/page-tap-activation.test.ts` | 4 new cases; the one that expected `'none'` for `#top` changed |
| `tests/script-activation.test.ts`, `tests/navigation-bridge.test.ts` | 2 and 1 new cases |
| `tests/resource-loader.test.ts`, `tests/cache-manager.test.ts` | 3 and 1 new cases |
| `tests/layout-positioning-174.test.ts` | 1 new case |
| `tests/form-post.test.ts` | An existing case checks more |
| `tests/builtin-pages-engine.test.ts`, `tests/search-integration.test.ts` | The fake paint engine returns `setTo`, as the real one does; the first one's fake controller has `getCurrentEntry()` |
| `doc/README.md`, `doc/analytics.html` | This log registered |

## Files Created
| File | Purpose |
|------|---------|
| `src/browser/rendering/scroll-target.ts` | Finds a fragment's element, and how far the page scrolls to an element |
| `doc/2026-12-23-nova-page-scrolls-itself.md` | This change log |

## Test Results
```
On GitHub, for the pull request: 78289bc merged into main (c89385c)
  npx vitest run, on Windows, Linux and macOS          → 395 files, 12,223 tests: 12,138 passed | 85 expected fail (all three)
  npx tsc --noEmit                                     → exit 0
  npx eslint src/ tests/                               → 0 errors, 813 warnings (815 on main)
  npm run build:web, Electron e2e                      → pass

Here
  npx vitest run --shard=1/6 … 6/6, before the merge   → 395 files, 12,207 tests: 12,120 passed | 87 expected fail
  npx vitest run --shard=1/6 … 4/6, merged             → 264 files, 7,983 tests: all pass (5/6 and 6/6 ran on GitHub only)
  npx tsc --noEmit -p . --incremental, merged          → exit 0

The ten test files with new or changed cases:
  with main's source (c89385c)                         → Tests  52 failed | 290 passed (342)
  with the change (part of the full run)               → all pass
```
53 cases are new. 49 of them fail on `main`'s source; the other four guard what must not change. The remaining three failures are older cases that changed with the behaviour.

`tests/dom-apis-174.test.ts` needed a second run here, by itself: other test runs kept the computer busy, and its page was not ready in time.

## Verification Steps
- The app in a desktop browser with a stand-in for the Android bridge, so that clicks take the tap route:
  - A made-up page with a fixed header and two images without dimensions that arrive 1.5 to 4 s late: `id`, `<a name>`, a percent-encoded name, a section its own click opens, a script's smooth `scrollIntoView()`, a missing name, a cancelled click, `#`, an inline `onclick`, a "back to top" button, a dialog that scrolls back. Then Back, Forward and reload.
  - Menus that lock the page, opened at 300. With `overflow: hidden`: a link in the menu went to its section. With `body { position: fixed }`: 300 again after closing it, the section after a link, and 300 again after Back.
  - The MDN page recorded in `tests/fixtures`: its table of contents tapped at 500 went to "How to" (2679), Back to 500, Forward to 2679.
  - Wikipedia's live article on tea: a jump to a section without loading anything. Wikimedia then refused automated requests (429), so the rest used recorded pages.
  - Redirects with real 302 answers: a share link to `/new#usage`, twice, the second time without a request; `/old#install` to `/new#usage`; two links to `/guide` tapped one after the other during its slow redirect to `/guide/`, then Back; and from one site to another, where the page reports the site and the cookies it sees.
- The same set-up on the merged code, with two tabs:
  - A page that takes `#usage` out of its address while it loads, and one opened at `#install`: each in its place again after every tab switch.
  - A page that takes `#usage` out after a tap on the link: still at "Usage" after Back from another page and after a tab switch. One more Back: at the top, where the link was tapped.
  - `/old#install` to `/new#usage`, and the redirect from one site to another twice. The second visit made no request, ran as the site the page came from, and saw no cookie of the first.
- The first check found two holes that the tests had not: root cause 6, and that pages without an `<html>` tag had no targets (Nova has no such element then; the `<body>` now stands in for it). Both have a test.
- The first full test run found a leak in this change: a closed page's `location` went on listening to the navigation controller (`tests/memory-leaks-224.test.ts`). It now stops when the page is disposed. The numbers above are from the final code.
- Not checked on a phone or tablet. The Android web bundle is not rebuilt.

## Known Limits
- A page is painted to 16,384 px at most, so a section further down is out of reach, for a link as for the reader (`2026-10-07-page-scroll-engine.md`).
- `behavior: 'smooth'` jumps at once. Boxes that scroll within the page don't: the page goes to the box.
- The page also follows a target that the reader's own tap has moved, for example by opening something above it.
- A script that adds to `scrollY`, or goes to the top itself before it scrolls "back", ends up near the top, since `scrollY` reads 0.
- After Stop, the next `#` link loads the page again, even if part of it is on screen.

## Found, Not Fixed
All of these are older than this change.
- **Very long pages never appear.** `renderStackingContext` (`formatting/stacking.ts`) passes all paint commands of a stacking context as the arguments of one `push(...)`. Too many of them raise `RangeError: Maximum call stack size exceeded`, and the window shows the page's address instead of the page. Seen on Wikipedia's article on coffee and on a made-up page of 100,000 words, with and without a fragment.
- **`requestAnimationFrame` callbacks don't run.** `schedulePagePump()` in `page-renderer.ts` asks `EventLoop.timeUntilNext()`, which knows timers only. Buttons that scroll step by step in animation frames therefore still do nothing.
- **A page without an `<html>` tag has no such element.** `document.documentElement` is its `<head>`, and `html { … }` rules don't apply. The parser should add it.
- `documentElement.scrollHeight` is the height of the screen, not of the page.
- `window.location = '…'` overwrites the object instead of going there.
- Back to a `pushState()` entry with another path loads the page again, and `pushState()` does not change the address the tab shows.
- `focus()` does not scroll to its field, and an open text field stays in place when the page scrolls under it.
- After Stop, before the new page is on screen, links of the old page resolve against the new address.
