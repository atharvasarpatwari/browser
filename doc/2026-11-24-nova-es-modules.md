# ES Modules: import/export, import(), import.meta, Module Scripts

**Date:** 2026-11-24
**Session:** Sweep root cause #2: GitHub, MDN and Apple ship ES-module bundles, and Nova skipped their `import` lines
**Status:** Completed (engine and page integration; live-site results below)

---

## Summary
Nova now runs ES modules:
- `<script type="module">`, external and inline;
- `import` and `export` in all their forms, between files fetched from the network;
- import cycles, with live bindings;
- `import()`, `import.meta.url` and `<script type="importmap">`.

`nomodule` fallback scripts are skipped, as in browsers.

Before this, `import{__webpack_require__ as i}from"./wp-runtime.js"` parsed as a stray expression, `i` stayed undefined and the file was never fetched. GitHub's `i.C(o)`, MDN's `e.C(t)` and Apple's "Cannot access 'g' before initialization" all came from that.

## Root Cause
**Files:** `src/browser/js/parser.ts`, `src/browser/engine/page-renderer.ts`
**Problem:**
- The parser had no import/export grammar. `import …` and `export …` fell through to expression parsing and were ignored at run time.
- The page renderer ran `type="module"` scripts as classic scripts ("Modules still run as classic scripts").
- No module loader existed.

## Design
1. **Parser.** Adds `ImportDeclaration`, `ExportNamedDeclaration`, `ExportDefaultDeclaration`, `ExportAllDeclaration`, `ImportExpression` and `ImportMeta`. Names may be keywords or strings, and import attributes (`with {…}`) are skipped. `export default function/class` becomes a declaration named after its own name, or `default`, so it is hoisted.
2. **Live bindings.** `Environment.link(name, read)` adds an import binding that reads the exporting module every time and cannot be assigned. Reading a binding whose module has not run yet throws "Cannot access … before initialization", as in browsers.
3. **Loader** (`src/browser/js/modules.ts`, `ModuleLoader`):
   - **Fetch:** each module is fetched and parsed once (records are keyed by URL, at most 600 per page). The graph is loaded breadth-first, so a cycle cannot deadlock.
   - **Resolve:** specifiers resolve against the importing module. Inline modules resolve against the page, and import maps apply. A bare specifier without a map is a TypeError, as in browsers.
   - **Instantiate, for the whole graph before anything runs:** imports become live links, functions are created, and let/const/class names enter their dead zone. A module in a cycle can therefore call another's functions before that module has run.
   - **Evaluate:** dependencies first, each module once. A failure is remembered and re-thrown to later importers.
   - **Exports:** local, re-export (`export {a as b} from`), `export *` (searched by name, `default` excluded) and `export * as ns`. Namespace objects have live getters.
   - **`import()`** returns a promise of the namespace and resolves relative to the calling module. **`import.meta.url`** is the module's address, or the page's for an inline module.
4. **Interpreter:**
   - `instantiateModule` and `evaluateModule` run a module body in its own scope. That scope is a function scope (`var` stays in the module, and `this` is undefined).
   - In a classic script, import/export statements are still tolerated as before.
5. **Page renderer:**
   - Module scripts run after the defer scripts, in document order, within the page script budget.
   - Their files go through the same security, CSP and blocker checks as external scripts.
   - Module scripts that pages insert later also go through the loader.
   - `nomodule` scripts are skipped. They are also marked as handled so the inserted-script pass does not run them later.

## Files Modified
| File | Change |
|---|---|
| `src/browser/js/ast.ts` | module AST nodes |
| `src/browser/js/parser.ts` | import/export declarations, `import()`, `import.meta` |
| `src/browser/js/values.ts` | `Environment.link` (live import bindings), `moduleUrl`, `moduleLoader` |
| `src/browser/js/interpreter.ts` | `instantiateModule`, `evaluateModule`, `import()` and `import.meta` evaluation, export statements |
| `src/browser/engine/page-renderer.ts` | module scripts through the loader; import maps; `nomodule` skipped; module errors name their file |
| `src/browser/rendering/frame-scheduler.ts` | a frame requested by a frame waits 16 ms without requestAnimationFrame |

## Files Created
| File | Purpose |
|---|---|
| `src/browser/js/modules.ts` | `ModuleLoader` |
| `tests/es-modules-225.test.ts` | 12 tests: named, default and namespace imports; re-exports and `export *`; run-once order; live bindings; `var`/`this` scope; import assignment rejected; cycle with hoisted function and TDZ; webpack `__webpack_require__` pattern; `import.meta`; inline modules; `import()`; import maps and bare specifiers; a page with module + nomodule + classic scripts |

## Test Results
```
npx vitest run tests/es-modules-225.test.ts → 14 passed (incl. class `as`, numeric keys)
npx tsc --noEmit -p .  → exit 0
npx vitest run         → 374 files, 11,676 tests passed
npx playwright test --config=playwright-electron.config.cjs → 18 passed. The 3 tests that read the OS clipboard fail on this
  machine right now with or without these changes: PowerShell Set-Clipboard also fails ("Requested Clipboard operation did not succeed").
```

## Live Sites
Rendered offline in Node with each page's real HTML and scripts (`// @vitest-environment node`). Under the default happy-dom environment, `fetch` applies CORS and returned empty bodies, which also made the earlier "Google offline: 0 errors" result meaningless. No Android device was attached this session.

| Site | Before (Pad, 2026-11-22) | Now |
|---|---|---|
| MDN | `e.C is not a function` (`index.js:296`) | **0 script errors**; 5 JS files fetched |
| GitHub | 3 × `reading 'C'` (core, marketing, landing) | All 30 modules of the graph load, parse and evaluate. Webpack now finds module 376000. The remaining error is `location.hash` on `undefined`, an artifact of the offline harness, which has no navigation controller, so there is no `location`. |
| Apple | `Cannot access 'g'/'a' before initialization` (modules) | The module dead-zone errors are gone. Left: `s is not a function` (main.built.js) and `reading 'href'` (gallery), plus the classic-script errors from before (`render`, `renderer`, `pathname`). |

### Further root causes found while bringing GitHub up
1. **A class named with a contextual keyword** (`parser.ts`): three.js, inside GitHub's bundle, declares `class as{…}`, which failed with "Expected LBrace, got As". Contextual keywords (`as`, `from`, `of`, `get`, `set`, `static`, `async`) are now accepted as class names.
2. **Numeric property keys kept their raw text** (`parser.ts`): `{376e3(e,t,a){…}}` defined the key "376e3", but `require(376e3)` looks up "376000". Webpack/rspack's runtime failed with "reading 'call'". Keys are now canonical numbers: "376000", `0x10` gives "16", `1.50` gives "1.5", `1_000` gives "1000". This applies to objects, classes and patterns.
3. **Frames chained as microtasks forever** (`frame-scheduler.ts`): without `requestAnimationFrame` (Node, tests), a frame requested by a running frame, such as an animation keeping the loop alive, was queued as a microtask. Nothing else could run, and rendering GitHub never returned; an inspector watchdog showed `processFrame → paintIncremental → findStackingContext` on the stack each time. Such frames now wait 16 ms. Inside the app, `requestAnimationFrame` exists, so app behaviour is unchanged.
4. **Errors blamed the wrong file** (`modules.ts`, `page-renderer.ts`): a parse error in a dependency was reported against the entry script. Module parse errors now name their own file, and runtime errors add the failing line and column.
5. **The interpreter's time limit in modules** (`interpreter.ts`): `evaluateModule` now starts the per-script clock, as `run()` does.

## Notes
- Top-level `await` in a module is not supported (rare in production bundles).
- `import()` is now handled by the loader in classic scripts too. Before, it parsed as a plain call to a function named `import`.
