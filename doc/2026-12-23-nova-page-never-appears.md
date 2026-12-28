# A Page That Never Appears: the Lost `connect`

**Date:** 2026-12-23
**Session:** Find out why the Electron e2e job sometimes waits 45 s for a page that never shows
**Status:** Completed

---

## Summary
Now and then a page stayed on "Loading …" in the desktop app and ended as "Page Load Failed: The site took too long to respond." after 15 s, although the site was fine. The request had never been sent. The socket reported that it was connected a moment before the page code was ready to hear it, and the note kept for that case was thrown away. It is handed over now.

The `e2e` job in CI also keeps its screenshots, page snapshots and traces when it fails.

## Root Causes
### 1. A `connect` that came early was kept but never handed over
**File:** `src/browser/networking/socket-proxy.ts`
**Problem:** The desktop app's sockets live in the main process. The page asks for one (`open-tcp`), gets a reply, then waits for a `connect` push before it writes the request. Electron does not keep the two in order (measured below), so the push can arrive first. `SocketHandle` keeps such an early event for whoever subscribes later, but checked its payload to see whether there was one. Only `error` has a payload, so an early `connect`, `secureConnect`, `end` or `close` was never delivered:
```ts
const pending = this.pendingOneShot.get(evt);
if (pending !== undefined) {        // always false for connect
```
Nothing was written to the socket, and the loader gave up after its 15 s limit.
**Fix:** Ask whether the event is there, not what it carries:
```ts
if (this.pendingOneShot.has(evt)) {
  const pending = this.pendingOneShot.get(evt);
```
Every load, stylesheet, script and image of the desktop app goes through this, and so do the SOCKS and HTTP proxy connections. Android and the plain browser build use `fetch` and never had it.

The older test "preserves the versioned connect event for late subscribers" did not catch it: in-process, the push always comes after the reply, so its subscriber is not late.

## Files Modified
| File | Change |
|------|--------|
| `src/browser/networking/socket-proxy.ts` | `onEvent()` hands over an early event that has no payload |
| `tests/socket-proxy.test.ts` | 2 cases: `connect` (http) and `secureConnect` (https) before the `open-tcp` reply |
| `.github/workflows/ci.yml` | The `e2e` job uploads `test-results/` when it fails (kept 30 days) |
| `doc/README.md`, `doc/analytics.html` | This log |

## Files Created
| File | Purpose |
|------|---------|
| `doc/2026-12-23-nova-page-never-appears.md` | This change log |

## Test Results
```
npx vitest run tests/socket-proxy.test.ts
  without the fix → 2 failed | 8 passed (both: "Connection to 127.0.0.1 timed out after 2000ms")
npx vitest run tests/socket-proxy.test.ts tests/socks-connection.test.ts tests/networking-http-proxy.test.ts tests/dgram-proxy.test.ts
  with the fix    → 4 files, 58 passed
npx tsc --noEmit -p .   → 0 errors
npx vitest run --shard=1/3, 2/3 and 3/3, side by side with --maxWorkers=1
  on main fcbb397 (with pull requests 27 and 28): 395 files, 12,076 passed, 87 expected failures (12,163), 0 failed
```

## Verification
The real desktop app (`electron/main.cjs`, its preload and a production web bundle) was run with its window kept hidden and a throwaway profile, so nothing appeared on the desktop and the clipboard was not touched. The e2e suite itself was not run on this computer.

**The push does overtake the reply.** Sockets opened one after another over the app's own bridge:

| Page thread | Sockets | `connect` before the reply |
|-------------|---------|----------------------------|
| Idle | 9,606 | 116 |
| Busy for 1–10 ms after each request | 3,033 | 25 |

**What that does to a page.** Tiny local pages opened through the address bar. "Unforced" runs change nothing about the order. Those pinned to one or two CPUs imitate a crowded CI machine, and their pages have 12 small stylesheets each, for more sockets per load:

| Run | Before: loads, stuck | After: loads, stuck | Early `connect`, before / after |
|-----|----------------------|---------------------|---------------------------------|
| Unforced, one CPU | 147, **1** | 355, 0 | 1 / 7 |
| Unforced, two CPUs | 10, **2** (stopped there) | 418, 0 | 2 / 100 |
| Reply held back until the push was out | 1, **1** (stopped there) | 40, 0 | 1 / 39 |
| Unforced, all CPUs | 1,629, 0 | not run | 0 / – |

- "Stuck" means not shown within 4 s. Before the fix, the sockets with an early `connect` were exactly the ones never written to.
- In the three unforced cases the socket was a stylesheet's, so the page did come up, after 15 s.
- In the forced case it was the page's own, and the app did what the failed tests reported: no canvas after 45 s, with the right address in the address bar. It showed "Loading 127.0.0.1..." for 15 s, then the error page. The site never got a request.

**The two CI failures** (runs 50003532158 and 51136349417) left no trace, so the link is inferred: the same symptom and the same timing, stuck about 2 s into the test until its 45 s ran out. If a page fails to appear again, the uploaded trace will show whether it is something else.

### Other suspects
- **A reused connection hanging:** ruled out. The app opens a new one for every request (`Connection: close`).
- **A load without a time limit:** ruled out. Every request has one, 15 s (`ResourceLoader`). The error page it ends on has no canvas either.
- **The watchdog below:** ruled out for the two CI failures. Their pages were stuck about 3 s before its first check.
- **An aborted load, two navigations at once, the double sync on a tab change, a drawing failure:** not disproved, but not needed. In 1,787 loads before the fix, the only stuck ones had an early `connect`.

## Found, Not Fixed
- **The watchdog reloads the whole window when a page keeps it busy.** `electron/main.cjs` asks the window every 5 s whether it is alive and reloads it after a single answer later than 2 s. Pages run on the same thread, so a long script or layout is enough. Checked in the hidden app: 7.5 s of work on the page thread, then `UNRESPONSIVE reason=timeout` in the health log, and the window started over.
