# Memory Leaks Fixed: GPU Buffers and Replaced Pages' Scripts

**Date:** 2026-11-22
**Session:** Fix the memory leak found in the full test sweep (root cause #1 of 2026-11-22-full-test-sweep-open-root-causes.md)
**Status:** Completed

---

## Summary
Nova's memory grew with every page until pages stopped loading. On the OnePlus Pad, alternating Wikipedia and BBC in one tab took the app from 234 MB to 3.6 GB. Measurement found one GPU leak and four ways an old page's scripts stayed reachable. All five are fixed.

| Measurement | Before | After |
|---|---|---|
| Pad, app GPU memory (GL mtrack) after Wikipedia | 844–867 MB | **22 MB**, flat over 6 loads |
| Pad, app PSS after 6 Wikipedia↔BBC loads | 1.1–3.6 GB | **~235 MB**, flat |
| Offline, Bing page rendered 8× (JS heap after GC) | +18 MB per load (95→219 MB) | **113–114 MB**, flat |
| Windows app, JS heap after GC, 6th load | 316 MB (394 MB on the 2nd fix only), rising | **187 MB**; 10 loads stay between 90 and 236 MB, no trend |
| Emulator, renderer JS heap after 8 loads + GC | ~500 MB on the Pad after 6 loads | **172 MB** |

## Root Causes

### 1. GPU work whose output was thrown away (the GL memory)
**File:** `src/browser/rendering/gpu/gpu-rasterizer.ts`
**Problem:** `enableGpuAcceleration` is on, and WebGPU is available in Android's WebView, so the paint engine used `GpuRasterizer`. Its synchronous `rasterize()`, the only path the engine calls, encoded every frame on the GPU, copied it to staging buffers, and then returned the software fallback's pixels. The GPU result was never read. The per-frame and page-sized GPU buffers took about 800 MB on the Pad. An experiment build with the flag off showed GL at 43–80 MB instead of 843 MB.
**Fix:** the sync path draws in software only. `rasterizeAsync()` (real GPU readback) is unchanged.
```ts
rasterize(commands: readonly PaintCommand[]): ImageData {
  return this.softwareFallback.rasterize(commands);
}
```

### 2. Full-page rasterizers replaced without `dispose()`
**File:** `src/browser/rendering/paint-engine.ts`
**Problem:** a page taller than the viewport is drawn into a rasterizer as tall as the page. A new one was made whenever the height changed, and `resize`/`updateConfig` replaced the main one, all without `dispose()`. A `GpuRasterizer`'s GPU buffers are only freed by `dispose()`.
**Fix:** the tall rasterizer is always software (its pixels came from software anyway), and `replaceRasterizer()` disposes the old one.

### 3. Each page's MutationObserver hook stayed on the shared DomTree
**Files:** `src/browser/js/index.ts`, `src/browser/js/values.ts`, `src/browser/engine/page-renderer.ts`
**Problem:** `createGlobalEnv` registers `domTree.onMutation(...)` for MutationObserver. The DomTree lives for the whole session and the listener was never removed. Heap snapshots show `DomTree.changeListeners → closure → windowObj → the page's whole global scope`, so every page ever shown stayed in memory: about 18 MB per Bing load.
**Fix:** the root `Environment` gets `dispose()`, which runs the page's cleanups. `PageRenderer` calls it when the next page's scripts start, in `stopPageScripts()`, and in `dispose()`.

### 4. History listeners on the tab's navigation controller
**File:** `src/browser/js/history-bindings.ts`
**Problem:** `wireHistoryEvents` subscribed each page's `window` to `navigationCommitted`/`hashChanged` and never unsubscribed. Old pages stayed reachable from the controller (snapshot path `bus.channels → Set → closure → window`) and still received popstate.
**Fix:** it returns an unsubscribe function, which `createGlobalEnv` adds to the page's cleanups.

### 5. Page polyfills on shared built-in prototypes
**Files:** `src/browser/js/values.ts`, `fetch-api.ts`, `typed-arrays.ts`, `dom-bindings.ts`, `index.ts`
**Problem:** `Object.prototype`, `Array.prototype`, the DOM interface prototypes, and the Headers/Response/Request and typed-array prototypes are module-level objects shared by every page. A page's polyfills (`Array.prototype.x = function…`) stayed on them, keeping that page's scope and DOM alive. They also leaked into the next page.
**Fix:** these prototypes are registered with `sharedPrototype()`. Each page snapshots them when its global scope is set up (`snapshotSharedPrototypes()`) and restores them on dispose.

### 6. The DevTools console kept live page objects
**File:** `src/browser/js/index.ts`
**Problem:** page `console.*` arguments went to the engine's DevTools console, which keeps its last 2,000 entries along with their live `args`. One `console.log(someObject)` kept that page's DOM and scripts alive. The entry's text is formatted on arrival, and nothing reads `args`.
**Fix:** `consoleText(args)` gives the sink primitives and text only.

## Method
- On the Pad: `dumpsys meminfo` (the growth was in GL mtrack) and CDP `Runtime.getHeapUsage`, `Memory.getDOMCounters` and `HeapProfiler.collectGarbage`.
- An experiment build with `hardwareAcceleration: false` isolated the GPU path. It was reverted; the real fix is in `GpuRasterizer`.
- Heap snapshots: offline (Node, the Bing page rendered 6×) and from the Windows app (Playwright CDP, Wikipedia↔BBC). They were diffed by constructor and traced from GC roots to the leaked `Environment` objects with scratch tools. The Pad snapshot came out corrupted because `android/scripts/cdp-client.mjs` drops fragmented WebSocket frames (scratch copy patched; the tool itself is unchanged and noted as a harness gap).

## Files Modified
| File | Change |
|---|---|
| `src/browser/rendering/gpu/gpu-rasterizer.ts` | sync `rasterize()` no longer does GPU work |
| `src/browser/rendering/paint-engine.ts` | tall rasterizer in software; `replaceRasterizer()` disposes |
| `src/browser/js/values.ts` | `Environment.dispose`; `sharedPrototype` / `snapshotSharedPrototypes` |
| `src/browser/js/index.ts` | page cleanups (mutation listener, history, prototypes); `consoleText` for the sink |
| `src/browser/js/history-bindings.ts` | `wireHistoryEvents` returns an unsubscribe |
| `src/browser/js/fetch-api.ts`, `typed-arrays.ts`, `dom-bindings.ts` | prototypes registered as shared |
| `src/browser/engine/page-renderer.ts` | disposes the previous page's scope on replace, stop and dispose |

## Files Created
| File | Purpose |
|---|---|
| `tests/memory-leaks-224.test.ts` | 7 tests: tall page in software, replaced GPU rasterizer disposed, sync rasterize uses no GPU, one DomTree listener per page, prototypes restored and not visible to the next page, controller listeners removed, console sink gets text |

## Test Results
```
npx vitest run tests/memory-leaks-224.test.ts → 7 passed (each fix's tests fail with it reverted: 2, 1, 3 failures)
npx tsc --noEmit -p .                         → exit 0
npx vitest run                                → 371 files, 11,654 tests passed
  (one run hit the known timing flake in tests/compat-mode-219.test.ts; it passed alone, 12/12, and in the final full run)
npx playwright test --config=playwright-electron.config.cjs → 21 passed
device-smoke-test.mjs --serial emulator-5554  → All checks passed
```

## Verification
- Pad after fixes 1–2: GL 22 MB and PSS about 235 MB over 6 Wikipedia↔BBC loads. Earlier runs reached 844 MB GL and 3.6 GB PSS.
- Fixes 3–6 were verified on the Windows app (10 loads, no trend) and the emulator (8 loads, 172 MB after GC). The Pad had gone to sleep and locked by then; it was not unlocked.
- Not changed: the per-page `logs` array in `createGlobalEnv` is never read. It is freed with the page now, but a long-lived page that logs a lot still grows it; it can be deleted later.
