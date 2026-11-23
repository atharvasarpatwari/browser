# Memory Follow-up: Page Cleanup Registry, BroadcastChannel, Animations, console.assert, CDP Client

**Date:** 2026-11-23
**Session:** Follow-up to 2026-11-22-nova-android-memory-leaks-gpu-and-page-scripts.md ("improvise it")
**Status:** Completed

---

## Summary
- **Cleanup registry:** a page's cleanup is now a small registry on its global scope (`Environment.onDispose`), so any binding can register what must go with the page.
- **Two more retainers removed:** BroadcastChannel channels and the element-animation registry, both module-level state that outlived pages.
- **Console:** the never-read per-page `logs` array is gone. `console.assert`, `debug`, `trace`, `dir` and `table` now reach the DevTools console.
- **CDP client:** the device tool behind the corrupted Pad heap snapshot now reassembles fragmented WebSocket messages.
- **Verified:** the Windows app no longer grows. BBC's heap after load 4 and load 10 differs by about 10 KB.

## Root Causes

### 1. BroadcastChannel registry kept replaced pages
**File:** `src/browser/js/web-apis.ts`
**Problem:** `broadcastChannels` is a module-level `Map<name, Set<channel>>`. A page's channels were only removed by `close()`, so a replaced page's channel, its `onmessage` closure and its whole script world stayed. It also kept receiving messages from later pages.
**Fix:** `createBroadcastChannelConstructor(onDispose)` tracks the page's channels and closes them when the page is disposed.

### 2. Element-animation registry outlived the page
**File:** `src/browser/js/dom-bindings.ts`
**Problem:** `elementAnimations` (domId → Animation[], filled by `element.animate()`) was never cleared, so old pages' animations and elements stayed.
**Fix:** `clearElementAnimations()` is registered as a page cleanup.

### 3. Per-page console list nothing read; assertions invisible
**File:** `src/browser/js/index.ts`
**Problem:** every `console.*` call also pushed its arguments into a `logs` array that nothing read. It grew for as long as the page lived. `console.assert` and `debug`/`trace`/`dir`/`table` went only there, so failed assertions never showed in DevTools.
**Fix:** the array is removed. `assert` sends "Assertion failed: …" to the DevTools console as an error, and `debug`/`trace`/`dir`/`table` are sent as `log`, as text (see `consoleText`).

### 4. CDP client dropped fragmented frames and early bytes
**File:** `android/scripts/cdp-client.mjs`
**Problem:** continuation frames (opcode 0x0) were ignored, so a long message, such as a heap-snapshot chunk, was cut. The Pad snapshot of 2026-11-22 had a short edge array and lost its strings section. Bytes that arrived with the handshake (`upgrade` event `head`) were also dropped.
**Fix:** fragments are joined until FIN, and the handshake's `head` seeds the buffer.

### Refactor: `Environment.onDispose(fn)` / `dispose()`
**File:** `src/browser/js/values.ts`. This replaces the `dispose` field and the local `disposers` array in `createGlobalEnv`. The mutation listener, history listeners, shared-prototype restore, animation registry and BroadcastChannel all register through it. `PageRenderer` calls `dispose()` as before.

## Files Modified
| File | Change |
|---|---|
| `src/browser/js/values.ts` | `Environment.onDispose` / `dispose()` |
| `src/browser/js/index.ts` | cleanups through `env.onDispose`; `logs` removed; assert/debug/trace/dir/table go to the DevTools console; animation registry cleared |
| `src/browser/js/web-apis.ts` | BroadcastChannel closes a disposed page's channels |
| `src/browser/js/dom-bindings.ts` | `clearElementAnimations()` |
| `android/scripts/cdp-client.mjs` | fragmented messages and handshake `head` |
| `tests/memory-leaks-224.test.ts` | +2 tests (channel closed after dispose; assert reaches the console) |

## Test Results
```
npx vitest run tests/memory-leaks-224.test.ts tests/history-api.test.ts → 74 passed
  (the 2 new tests fail with web-apis.ts/index.ts reverted)
npx tsc --noEmit -p .   → exit 0
npx vitest run          → 371 files, 11,656 tests passed
npx playwright test --config=playwright-electron.config.cjs → 21 passed
scratch ws-frag-check.mjs (a server sending a fragmented message plus one in the handshake packet) → FRAGMENTS OK
```

### Windows app, Wikipedia↔BBC ×5, JS heap after forced GC (MB)
```
92 175 238 174 96 146 91 176 238 175
```
Heap snapshots after load 4 (BBC, 174 MB) and load 10 (BBC, 175 MB) differ by about 10 KB, so no growth. The swings are page content: Wikipedia sometimes still holds the previous BBC page for one load (238 vs 91), which is bounded.

## Not Done
- No Android device was attached this session: the Pad was disconnected and the emulator had exited. The APK was not rebuilt or measured on a device for these follow-up changes. The Android-side numbers are in the 2026-11-22 doc.
