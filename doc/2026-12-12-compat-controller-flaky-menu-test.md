# Flaky "steps aside while a menu of the window is open" Test (happy-dom MutationObserver WeakRef)

**Date:** 2026-12-12
**Session:** Find and fix the intermittent failure in tests/compat-mode-219.test.ts > CompatController
**Status:** Completed

---

## Summary
`await vi.waitFor(() => expect(bridge.show).toHaveBeenCalledTimes(1))` after `menu.remove()` sometimes saw 0 calls (2 of 7 runs alone, once in a full run). The cause is happy-dom, not the controller: happy-dom keeps a MutationObserver's per-node listener only through a `WeakRef`, so a garbage collection between the menu opening and closing silently drops the removal record. The test now gives happy-dom a strong `WeakRef` while the observer is created, and forces a GC when started with `--expose-gc`.

## Root Causes
### 1. happy-dom 20.10.6 holds the observer's listener only weakly
**File:** `node_modules/happy-dom/lib/mutation-observer/MutationObserverListener.js` (dependency, not modified)
**Problem:** `MutationObserverListener` builds
```js
this.mutationListener = { options, callback: new WeakRef((record) => this.report(record)) };
```
That arrow function is referenced only by the `WeakRef`. `Node.js` checks `mutationListener.callback.deref()` before reporting and before passing the listener on to appended subtree nodes. After a GC, `deref()` is `undefined` and every later mutation is dropped. This happens even though the `MutationObserver` (held by `CompatController.overlays`) is still alive. Whether the test failed depended only on whether V8 collected garbage between `appendChild(menu)` and `menu.remove()`. The `getClientRects` stub and `vi.waitFor`'s 1 s timeout weren't involved: the record never arrives, so any timeout would fail.

Standalone repro (plain happy-dom, `node --expose-gc`):
```
before gc 1                       // appendChild reported
after gc 1 observer alive true    // remove() after gc(): not reported
```
Adding a `gc()` call before `menu.remove()` in the unfixed test made it fail every time.

**Fix (test only):** `src/ui/components/compat-controller.ts` is correct. Chromium's MutationObserver keeps the observer's registrations alive while the observer is reachable. In `tests/compat-mode-219.test.ts`:
```ts
vi.stubGlobal('WeakRef', class<T> { constructor(private readonly v: T) {} deref(): T { return this.v; } });
try { await compat.onNavigationStarted('https://www.youtube.com/'); } finally { vi.unstubAllGlobals(); }
...
(globalThis as { gc?: () => void }).gc?.();   // forces the old failure under NODE_OPTIONS=--expose-gc; no-op otherwise
menu.remove();
```
The stub is in place only while the controller creates its observer, which is when happy-dom creates the `WeakRef`. Appended nodes reuse that same listener object.

## Files Modified
| File | Change |
|------|--------|
| tests/compat-mode-219.test.ts | Strong `WeakRef` while the overlay observer is made; forced GC before `menu.remove()` when `gc` is exposed |
| doc/README.md | Index row |
| doc/analytics.html | DOCS entry |

## Files Created
| File | Purpose |
|------|--------|
| doc/2026-12-12-compat-controller-flaky-menu-test.md | This change log |

## Test Results
```
# unfixed test + gc() before menu.remove()
NODE_OPTIONS=--expose-gc npx vitest run tests/compat-mode-219.test.ts   ->  Tests 1 failed | 11 passed (12)

# fixed test, forced GC
NODE_OPTIONS=--expose-gc npx vitest run tests/compat-mode-219.test.ts   ->  Tests 12 passed (12)

# fixed test, 20 consecutive runs
for i in $(seq 1 20); do npx vitest run tests/compat-mode-219.test.ts; done   ->  pass=20 fail=0 (12 passed each)

# full suite, regression check
npx vitest run   ->  Test Files 382 passed (382) | Tests 11610 passed (11610) | 394.5 s
```

## Verification
- Read happy-dom's MutationObserver, MutationObserverListener and Node sources to find the `WeakRef`-only reference.
- Reproduced the dropped record outside vitest with plain happy-dom and `node --expose-gc`.
- Reproduced the test failure every time by forcing a GC, then confirmed the fix under that forced GC and in 20 normal runs.
- Other MutationObserver-based tests under happy-dom have the same exposure. Watch for this pattern if another one turns flaky.
