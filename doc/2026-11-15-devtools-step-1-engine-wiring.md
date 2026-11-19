# DevTools Step 1: The Engine Owns a DevTools Instance (Elements and Console Fed)

**Date:** 2026-11-15
**Session:** "go ahead with step 1" of the plan to add Nova's DevTools inspector to Android (step 1: wire the engine)
**Status:** Completed (engine wiring and tests). No user-visible UI yet: steps 2 (`nova://devtools` page) and 3 (Android menu entry) are next.

---

## Summary
Nova's DevTools module (9 panels) was library code, constructed only in tests. The engine now creates one `DevTools` instance. Its Console panel receives every page `console.log/info/warn/error` call, and its Elements panel reads the renderer's current document. Nothing is shown to the user yet.

## Root Cause (why nothing could be inspected)
### 1. The page console dropped its output; DevTools was never constructed
**Files:** `src/browser/js/index.ts` (page `console` object), `src/browser/engine/browser-engine.ts`
**Problem:** the page's `console.log/info/warn/error` pushed into a local array that nothing read. `new DevTools(...)` appeared only in tests, so the Elements and Console panels had no input in the app.
**Fix:** a module-level sink (`setPageConsoleSink`) that the four console methods also call; the engine sets it in its constructor to forward into `devtools.console`. The engine constructs `DevTools` with a root provider that asks the renderer for its document.

```ts
// src/browser/js/index.ts
let pageConsoleSink: ((level, args) => void) | null = null;
// in log/info/warn/error:  logs.push(...args); pageConsoleSink?.('log', args);

// src/browser/engine/browser-engine.ts (constructor)
this.devtools = new DevTools(() => (this.renderer.getDocument?.() ?? null) as unknown as DOMNodeLike | null);
setPageConsoleSink((level, args) => this.devtools.console[level](...args));
```

`PageRenderer.getDocument()` returns `this.deps.domTree.getDocument()`, and `IPageRenderer` gets an optional `getDocument?()`.

## Design notes
- The sink is module-level because there is one engine per app. Two engines in one process (tests) share it; the last one constructed receives page console output.
- The `as unknown as DOMNodeLike` cast: `DomDocument` is not structurally `DOMNodeLike` (the DevTools type is a narrow view). A proper adapter belongs in step 2, when the panel actually reads the tree.
- Still not wired: Network, Performance, Memory, Sources, Storage, Security, Accessibility panels. Their inputs (network events, storage, security state) need their own hooks.

## Files Modified
| File | Change |
|------|--------|
| `src/browser/js/index.ts` | `PageConsoleLevel`, `setPageConsoleSink`; `log/info/warn/error` call the sink |
| `src/browser/engine/browser-engine.ts` | `IPageRenderer.getDocument?`; `readonly devtools: DevTools` created and wired in the constructor |
| `src/browser/engine/page-renderer.ts` | `getDocument()` |

## Files Created
| File | Purpose |
|------|--------|
| `tests/devtools-wiring-214.test.ts` | page console levels and arguments reach the sink; engine forwards page console errors to `devtools.console`; the Elements root is the renderer's document |
| `doc/2026-11-15-devtools-step-1-engine-wiring.md` | this change log |

## Test Results
```
npx vitest run tests/devtools-wiring-214.test.ts   -> Tests 3 passed (3)
npx tsc --noEmit -p .                               -> exit 0
npx vitest run                                      -> Test Files 352 passed (352); Tests 11510 passed (11510)
```

## Verification steps
- Type check and full suite (above).
- No device run: step 1 adds no UI, and the console and document inputs are only visible through the step 2 page. A device check belongs with that step.
