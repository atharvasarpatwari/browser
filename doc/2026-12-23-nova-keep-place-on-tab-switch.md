# Switching Tabs and Going Back Keep the Reader's Place

**Date:** 2026-12-23
**Session:** Fix the scroll offset that was lost on a tab switch and on pages that call `history.replaceState`
**Status:** Completed

---

## Summary
A page opened at the top when the reader came back to its tab, and when they went Back to it after it had called `history.replaceState`, which many sites do while they load. The offset is stored under the history entry's id, and both cases gave the entry a new one. The entry now keeps its id. Such a page also finishes its load now, so its tab gets the page's title instead of the host name.

Because a changed address now reaches the tab, two holes had to be closed as well. `pushState` and `replaceState` refuse the address of another site (VULN-05), and a script that has called `history.back()` can no longer change the page it went back to.

## Before and After
Measured in the running app (`npm run dev`) on test pages 6,000 px tall, with the same scripted steps on both versions:

| Case | Before | After |
|------|--------|-------|
| Tab 1 left at 1000, tab 2 with the same address at 400, then back to each | 0 and 0 | 1000 and 400 |
| Tab 2 closed, tab 1 shown again | 0 | 1000 |
| Back to a page left at 1000, after those tab switches | 0 | 1000 |
| Back to a page left at 800 that calls `replaceState` while it loads, with a new address or the same one | 0 | 800 |
| That page's tab title | `news.example` | The page's title |
| Tab switch on a page left at 600 that changed its address after its load | Opened a second time under the old address, at 0 | 600, still one entry |
| Forward to a page left at 700, then reload | 700, 700 | 700, 700 |

## Root Causes
### 1. A tab that is shown again got a new history entry
**Files:** `src/ui/components/navigation-bridge.ts`, `src/browser/navigation/navigation-controller.ts`
**Problem:** `syncFromActiveTab` loads the tab's page again with `NavigationType.Replace`, and `navigateTo` gave every Replace a new id. `location.replace(otherUrl)` is a Replace too, and there the new id is right: that page must start at the top.

**Fix:** The tab switch passes the id of the entry it shows again. Every tab has its own entries, so two tabs with the same address keep separate offsets.
```ts
void this.nav.navigateTo({ url: tab.url, type: NavigationType.Replace, userInitiated: false, entryId: currentEntry.id });
// navigateTo
id: request.entryId ?? nextId(),
```

### 2. `history.replaceState` changed the entry's id
**File:** `src/browser/navigation/navigation-controller.ts`
**Problem:** The offset was lost, and so was the end of the load: `completeNavigation(session.entry.id)` refuses an id that is not the current entry's. Nothing relied on the changed id. `_pendingEntryId` holds the old one, and `popstate` only checks that there was an entry.

**Fix:** `id: current.id`, as `commitRedirectedUrl` does for a redirect.

### 3. The tab never heard of the new address
**File:** `src/browser/navigation/navigation-controller.ts`
**Problem:** When a page called `replaceState` after its load, its tab kept the old address. On a tab switch, the tab and its history disagreed, so the old address was opened as a new entry, at the top.

**Fix:** `replaceState` sends the event that a redirect sends. `NavigationBridge` already updates the tab, the address bar and the lock from it.
```ts
if (updated.url !== current.url) this.bus.emit({ kind: 'urlRedirected', url: updated.url, entry: updated });
```
The desktop address bar therefore follows `replaceState`, as in other browsers. A search page that rewrites its address shows that address instead of the typed words.

### 4. A page could take the address of another site (VULN-05)
**File:** `src/browser/navigation/navigation-controller.ts`
**Problem:** `pushState` and `replaceState` accepted any address. Fix 2 alone would have made that visible: `replaceState('https://bank.test/login')` during the load put the bank's address in the tab. Checking only in `replaceState` was not enough either, because `pushState` to the bank first made the bank the current site.

**Fix:** Both now resolve the address in one place, which refuses another origin.
```ts
if (parsedUrl.origin !== current.parsedUrl.origin) {
  throw new DOMException(`'${parsedUrl.href}' is not on the origin of '${current.url}'`, 'SecurityError');
}
```

### 5. A script could change the page it went back to
**Files:** `src/browser/js/history-bindings.ts`, `src/browser/js/index.ts`
**Problem:** `history.back()`, `forward()` and `go()` take effect at once, while the script that called them runs on. (Other browsers go back after the script.) `history.back(); history.replaceState(null, "", "/changed")` therefore changed the previous page's entry, and that page can be another site's. With fix 3, the app showed `bank.example`'s page under `https://bank.example/changed`, an address that `evil.example` had chosen.

**Fix:** A page's `pushState` and `replaceState` do nothing once the page has been left. The engine disposes the page's environment at that moment, still within the `history.back()` call (`stopPageScripts()`), so the guard needs no event of its own.
```ts
let left = false;
env.onDispose(() => { left = true; });
```
Timers and callbacks need no guard, because `stopPageScripts()` ends them too.

`NavigationFetcher` needed no change. It saves the offset as the reader scrolls, under the entry on screen, and that id now stays valid.

## Files Modified
| File | Change |
|------|--------|
| `src/browser/navigation/navigation-controller.ts` | `NavigationRequest.entryId`; `replaceState` keeps the id and reports a new address; `stateUrl()` replaces the same code in `pushState` and `replaceState` and refuses other origins |
| `src/browser/js/history-bindings.ts`, `src/browser/js/index.ts` | A page's `pushState` and `replaceState` do nothing once it has been left |
| `src/ui/components/navigation-bridge.ts` | A tab switch passes the id of the entry it shows again |
| `tests/navigation-fetcher-scroll.test.ts` | 8 new cases; `browse()` now also has the real tab manager, navigation bridge, address bar and toolbar |
| `tests/history-api.test.ts` | 1 new case: `history.back()` followed by `replaceState` and `pushState` |
| `tests/page-scripts-stop-192.test.ts` | An existing case now also checks that the engine stops the page's scripts within `back()`, which the guard relies on |
| `tests/security-attacks.test.ts` | VULN-05 and VULN-05b are plain `it` cases now; 05b also checks the `SecurityError` |
| `doc/2026-12-19-security-attack-catalog.md` | VULN-05 marked fixed |
| `doc/README.md`, `doc/analytics.html` | This log registered |

## Files Created
| File | Purpose |
|------|---------|
| `doc/2026-12-23-nova-keep-place-on-tab-switch.md` | This change log |

## Test Results
On the final code (8d02288), with main merged in (fcbb397, PRs #27 and #28):
```
npx vitest run --shard=1/2 --maxWorkers=1 --exclude tests/search-performance.test.ts   (and --shard=2/2)
 Test Files  196 passed (196)
      Tests  5512 passed (5512)
 Test Files  197 passed (197)
      Tests  6551 passed | 85 expected fail (6636)
npx vitest run tests/search-performance.test.ts      → 16 passed
npx vitest run tests/crawler-web-index-port.test.ts  → 6 passed
Together: 395 files, 12,170 tests: 12,085 passed, 85 expected failures, 0 failed

npx tsc --noEmit -p .                       → exit 0
npx eslint <the 8 changed .ts files>        → 0 errors; 26 warnings, none on a changed line
```
The new and changed tests against main's source:
```
npx vitest run tests/navigation-fetcher-scroll.test.ts tests/history-api.test.ts tests/security-attacks.test.ts tests/page-scripts-stop-192.test.ts
 Test Files  3 failed | 1 passed (4)
      Tests  9 failed | 364 passed | 85 expected fail (458)
```
Two files ran on their own. `search-performance` has speed limits that need a quiet computer, and in the first half, the process for `crawler-web-index-port` didn't start in time.

An earlier full run failed 3 of its 12,170 tests. `memory-leaks-224` found that the first version of the guard (root cause 5) left a listener on the navigation controller when a page was disposed. The guard now uses the page's own cleanup. The other two were the speed limits in `search-performance`.

## Verification Steps
- The new and changed tests against main's source: 6 of the 8 new scroll cases, the `history.back()` case and both VULN-05 cases fail. The other two scroll cases pass on both versions. They guard against side effects of the fix: `location.replace` keeping the old page's place, and another site's address in the tab.
- The table above, in the running app on both versions, and once more after merging main. Tab switches, Back and the wheel were also done with real clicks.
- In the app with the fix:
  - A page scrolled to 700 during its load, left for another tab and shown again: at 700 from its first bitmap, at the end of its load and after a reload.
  - `location.replace("https://news.example/other")` from 900: the other page starts at 0.
  - A page that asks for `https://bank.example/` with `replaceState`, `pushState` and `replaceState` again: a `SecurityError` each time, and the address bar keeps the page's own address. Its own address is still accepted.
  - `evil.example` calls `history.back()` and then `replaceState("/changed")` or `pushState("/pushed")`: `bank.example`'s page is shown under its own address.
- Nothing was checked on a phone or tablet. Android runs the same engine and takes the address from the tab.

## Earlier Findings
This settles "Back forgets the place on pages that change their own address" in `2026-12-22-nova-scroll-during-load.md`, "Found, Not Fixed", except for hash changes. Those still give the entry a new id and belong to the separate task for `#section` links. A hash jump while the page loads also leaves that load unfinished, so the tab keeps the host name as its title (seen in the app).

## Found, Not Fixed
All of these are older than this change.
- **A page can read the cookies of the site before it. This is a security hole, and more serious than this bug.** `document.cookie` uses the address of the current history entry, and `history.back()` changes that entry at once (see root cause 5). Seen in the running app on both versions: the reader goes from `bank.example` to `evil.example`, whose script calls `history.back()`, reads `bank_session=SECRET` from `document.cookie` and sends it to its own server. HttpOnly cookies are not affected. In a script run against the real `NavigationController` and page bindings, the page could also set a cookie for that site. A `popstate` listener can read them too, because it runs right after the jump, so putting off `history.back()` until the script has ended would not be enough. The page's own address has to stay fixed once it has been left.
- **Pages that call `pushState` still lose the reader's place.** This is how single-page apps change pages. The tab and the address bar don't hear of the new address. A tab switch opens the old address again, at the top, and Back to a page the app had pushed opens at 0 instead of 600 (both seen in the app). If a page calls `pushState` while it loads, that load never ends, and the tab keeps the host name as its title. `pushState` would have to report the new entry as `replaceState` now does, and `NavigationFetcher` would have to move the page on screen to it.
- **Most ways for a script to go to another address do nothing.** Only `location.href`, `assign()` and `replace()` with a full address work. Relative addresses such as `location.href = "/other"` are ignored (seen in the app, on both versions), and so are `window.location = "…"`, `document.location = "…"`, `location.search = "…"` and `location.pathname = "…"` (seen in a script run against the real `NavigationController`). A page's `fetch("/api")` doesn't reach the site either, because the address is passed on without resolving it. By the code, `XMLHttpRequest` does the same (not tried).
- **A tab switch loads the page again, and `history.state` is empty then.** The result page of a submitted form is loaded without the form's data. From reading the code, not tried.
