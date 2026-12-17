# Pad Script Errors Fixed: Microsoft's /echo Page, CNN (Named Function Expressions, Constructor Throws, new.target, jQuery Needs)

**Date:** 2026-12-11
**Session:** "Yes, fix them": the new script errors the 12-11 Pad run found on Microsoft, CNN and Google (doc 2026-12-11-nova-todo-check-crlf-live-and-done-flags)
**Status:** Completed

---

## Summary
The Pad run found these script errors:
- **Microsoft: 15.** The Pad gets Microsoft's new `/echo/etc.clientlibs` page.
- **CNN: 2.**
- **Google: 1.**

Each failing script was downloaded and run through Nova's interpreter, one cause at a time.

**Fixed: eleven engine gaps.** Two of them were serious interpreter bugs, and both had been silently breaking pages:
- **A named function expression couldn't see its own name.** `var G = function q(){ return q }` gave `undefined`.
- **A `throw` inside a constructor was swallowed.** `new F()` returned an object as if nothing had happened.

Results:
- **Microsoft's script chain** (polyfills → jQuery 3.5.1 → telemetry → httpclient → dynamic-price) now runs clean in a probe.
- **CNN's** two failing scripts run clean.
- **Google's error** is intermittent and is not caused by a missing feature (see Not Fixed).

## Root Causes
### 1. A named function expression's own name was unbound
**File:** `src/browser/js/interpreter.ts` (`evalFunctionExpr`)
**Problem:** Nothing bound `q` inside `function q(){}` when the function is an expression. This broke Babel's class check `if (!(this instanceof r)) throw new TypeError("Cannot call a class as a function")`, used by Microsoft's reimagine-telemetry, and any recursion through the name.
**Fix:** The function's closure is a scope of its own that holds the name (§15.2.5):
```ts
const scope = new Environment(env);
const fn = makeFunction(expr.id.name, expr.params, expr.body, scope, ...);
scope.setLocal(expr.id.name, fn); // ponytail: a mutable binding; assigning to the name inside should be ignored
```

### 2. A throw inside a constructor was swallowed
**File:** `src/browser/js/interpreter.ts` (`construct`, and the `super()` call)
**Problem:** The constructor body's completion was checked only for `return`. A `ThrowSignal` was dropped, so `new F()` returned the half-built instance. This hid errors in all three paths: a function constructor, a class constructor, and a parent class constructor run by `super()`.
**Fix:** `if (isThrowSignal(result)) throw new JSError(result.value);` in each of the three paths.

### 3. `new.target` was a parse error
**Files:** `parser.ts`, `ast.ts`, `interpreter.ts`
**Problem:** "Expected RParen, got Identifier ("target")" in Microsoft's `clientlib-reimagine-csp` (`if (new.target === ProcessHandlerBase)`).
**Fix:** The parser builds a `NewTarget` node. The evaluator reads `__newTarget`, which is bound as follows:
- `construct` binds it to the function or class.
- `super()` passes it on to the parent constructor.
- A plain non-arrow call binds it to `undefined`, so an outer constructor's value doesn't leak in.
- Arrow functions bind nothing, so they see the enclosing one.

### 4. A function as another function's prototype crashed property lookup
**File:** `interpreter.ts` (member lookup, three prototype walks)
**Problem:** core-js reads `p[t]` on targets whose chain contains a function without a `properties` map. The result was the host error "Cannot read properties of undefined (reading 'get')", which stopped Microsoft's polyfills.
**Fix:** `proto.properties?.get(key)` / `?.has(key)`.

### 5. `fn.toString` wasn't a value
**Files:** `interpreter.ts` (`functionMethod`), `index.ts` (`Function.prototype`)
**Problem:** Functions don't reach `Function.prototype` in member lookup, and only calls were special-cased. jQuery runs `fnToString = hasOwn.toString; fnToString.call(Object)` at load, so it got "reading 'call'" of undefined and `$` never existed. That alone accounted for 6 of Microsoft's 15 errors ("$ is not a function").
**Fix:** `functionMethod` returns a `toString` that prints `function <name>() { [native code] }` for its `this`. `Function.prototype.toString` uses the same function.
```ts
if (key === 'toString') return createNativeFunction('toString', (t) => { … `function ${name}() { [native code] }` });
```
ponytail: no source text is kept, so every function prints as native. jQuery only compares two such strings.

### 6. `document.implementation` was missing
**File:** `dom-bindings.ts`
**Problem:**
- Picturefill (Microsoft's polyfills) reads `implementation.hasFeature`.
- jQuery runs `support.createHTMLDocument` at load and uses it again for `$.parseHTML`.

**Fix:**
- `hasFeature` always returns true, as the DOM spec says.
- `createHTMLDocument(title)` returns a detached `<html><head><body>`. Its object inherits this document's methods (`createElement`, …).

### 7. `RegExp(x, undefined)` threw, and `RegExp(re)` lost its source
**File:** `index.ts` (RegExp constructor)
**Problem:**
- `new RegExp("a", undefined)` threw "Invalid flags supplied to RegExp constructor 'undefined'" (Microsoft's dynamic-price lit bundle).
- `new RegExp(/a/g)` used `String(re)` as the pattern.

**Fix:**
- Undefined flags mean the source regexp's flags, or none.
- A regexp argument contributes its `source`.
- A missing pattern is `(?:)`.

### 8. `URLSearchParams.forEach` iterated a snapshot
**File:** `index.ts`
**Problem:** core-js's check for a working native URL deletes an entry while iterating and expects `a1c3`. Nova gave `a1b2c3`, so core-js replaced `URL` with its own polyfill. That polyfill then failed on "Invalid scheme", which surfaced in clientlib-httpclient once constructor throws stopped being swallowed (cause 2).
**Fix:** `forEach` walks the live list by index. ponytail: it re-spreads the list at each step, so it is O(n²) on huge query strings.

### 9. `crypto.getRandomValues` rejected Nova's own typed arrays
**File:** `web-apis.ts`
**Problem:** Clarity (on Microsoft's page) failed with "Argument must be a TypedArray": Nova's `Uint32Array` keeps its data in `__nativeView`, which the function didn't check.
**Fix:** Fill the host view with `globalThis.crypto.getRandomValues(view)`.

### 10. `Intl.Segmenter` was missing
**File:** `index.ts` (`createIntl`)
**Problem:** CNN: "Intl.Segmenter is not a constructor".
**Fix:** Wraps the host's `Intl.Segmenter`. `segment()` returns the segments as an array (it iterates like the spec's Segments object), with a `containing(index)` method.

### 11. The right side of an assignment ran before its target (CNN's zion)
**File:** `interpreter.ts` (`evalAssignment`)
**Problem:** zion's jstz code does `(g={determine…}).olson=g.olson||{}`. The right side read `g` before the target had assigned it, giving "reading 'olson'" of undefined. This was already fixed on the live branch in local commit `b6f9c30`, which `claude/todo-fixes` didn't have.
**Fix:** That commit's interpreter change and its test (`tests/apple-interpreter-235.test.ts`) were applied here with `git show b6f9c30 -- … | git apply`. It also brings `'prototype' in fn` being false for arrow and async functions.

## Not Fixed
- **Google `xjs` "reading 'length'" / 5 s timeout.** It is intermittent offline on the committed base too: 3 errors in 1 of 3 base runs, with script time varying from 5.2 to 7.1 s. It depends on timing against the 3 s page and 5 s per-script budgets, not on a missing feature. On the Pad the script runs out its 5 s budget.
- **Microsoft `script.jsx` parse error (offline only).** The server still returns an HTML error page for it.
- **Microsoft CSP `getPageLocale` and oneds `getAttribute` of null.** These appear only in the probe, which has no real page around the scripts. They need the full `/echo` page to check, which the offline harness doesn't get (it is served the old page).

## Files Modified
| File | Change |
|------|--------|
| `src/browser/js/interpreter.ts` | Function-expression self-name scope; constructor throws re-thrown (3 paths); `NewTarget` evaluation and `__newTarget` bindings; `toString` in `functionMethod`; `properties?.` in prototype walks; b6f9c30's assignment order, logical-assignment short-circuit and `'prototype' in` changes |
| `src/browser/js/parser.ts` | `new.target` |
| `src/browser/js/ast.ts` | `NewTarget` node |
| `src/browser/js/index.ts` | RegExp argument handling; `Function.prototype.toString`; live `URLSearchParams.forEach`; `Intl.Segmenter` |
| `src/browser/js/dom-bindings.ts` | `document.implementation` (`hasFeature`, `createHTMLDocument`) |
| `src/browser/js/web-apis.ts` | `getRandomValues` fills `__nativeView` |
| `android/app/src/main/assets/**` | Rebuilt web bundles |

## Files Created
| File | Purpose |
|------|--------|
| `tests/pad-site-fixes-236.test.ts` | 10 tests for causes 1–10 |
| `tests/apple-interpreter-235.test.ts` | From b6f9c30 (cause 11): 6 tests |
| `doc/2026-12-11-nova-pad-site-errors-microsoft-cnn.md` | This change log |

## Test Results
```
npx vitest run tests/pad-site-fixes-236.test.ts tests/apple-interpreter-235.test.ts → 16 passed
Negative check (src/browser/js reverted to HEAD, tests kept): pad-site-fixes-236 → 9 failed | 1 passed; restored → 10 passed
npx tsc --noEmit -p .  → 19 errors, all the known service-worker 'idb' ones
npx vitest run         → Test Files 382 passed (382), Tests 11608 passed (11608)

Probe (scripts downloaded with the Pad's UA, run in order in one Nova env with a NavigationController):
  clientlib-polyfills           reading 'get'          → runs
  clientlib-jquery              reading 'call'         → runs; jQuery, $, isPlainObject, parseHTML work
  clientlib-reimagine-telemetry Cannot call a class    → runs
  clientlib-httpclient          reading 'href'/scheme  → runs
  dynamic-price                 RegExp flags           → runs
  clientlib-reimagine-csp       new.target parse error → parses (then needs page state: getPageLocale)
  custom-oneds (Clarity)        TypedArray             → past it (then needs page DOM)
  CNN zion-web-client           reading 'olson'        → runs

Offline harness, Google ×3 on the committed base 8bf445c: 0 / 0 / 3 'length' errors (flaky before this change)
```

## Pad Recheck
Debug APK with these fixes (`com.nova.browser.debug`), OnePlus Pad, Android 14. Same method as the 12-11 to-do doc: `mem-same-tab.mjs --loads 1 --settle 15 --timeout 180`, logcat cleared before each load, `[engine:ERROR]` lines counted. The sweep now also counts bridge fetches per load, so a paused app can't pass as "0 errors".

| Site | Before (12-11 run) | Round 1 | Round 2 |
|------|--------------------|---------|---------|
| www.microsoft.com/en-us | 15 script errors | **0** (183 fetches, ready 10.4 s) | **0** (ready 13.1 s) |
| edition.cnn.com | 2 script errors | 1: `TypeError: undefined is not a function!` (inline:803) | **0** |
| www.google.com | 1 (xjs 5 s timeout) | 1 (same timeout) | 1 (same timeout) |

Optimizely (CNN) is still blocked as a tracker, which is not a script error.

- **CNN's round-1 error** came from a different inline script and showed up in one load of two. It is new in this run. A real browser would show it too if it really throws there, but it may be an error that the old constructor-throw swallowing used to hide. Not investigated further.
- **The first rerun was invalid.** The Pad had slept behind its secure lock screen and the app was paused: Microsoft never loaded, and CNN and Google logged nothing. It was rerun after the Pad was unlocked.
