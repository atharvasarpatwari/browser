# Pad: CNN "undefined is not a function!" and Google xjs Timeout Fixed

**Date:** 2026-12-11
**Session:** Fix the two script problems left after 64b6b93: CNN's intermittent core-js error and Google's xjs 5 s timeout
**Status:** Completed

---

## Summary
Fixed the two Pad script problems that 64b6b93 left behind, plus two Microsoft errors the Pad recheck exposed (causes 7–8).

- **CNN:** the error came from core-js 2 calling `ctx(Function.call, fn)`. Built-in constructors (`Function`, `Object`, `Array`…) had no `call`, `apply` or `bind`.
- **Google:** the "timeout" was really an endless loop. `String.prototype.indexOf` ignored its start position, so Google's URL-parameter scan never moved forward.

Fixing that exposed two more missing pieces on Google:
- `document.styleSheets` did not exist.
- Selector lists such as `"style, link"` matched only their first selector.

Two hot spots, found by profiling `xjs`, are also gone: each array got its own copies of about 40 methods, and each string-method call rebuilt the whole method table. Offline, Google's main `xjs` now runs in 3.0–3.1 s (it was 4–5.9 s), and its follow-up chunk finishes instead of hitting the cap.

## Root Causes

### 1. Built-in constructors had no call/apply/bind
**File:** `src/browser/js/interpreter.ts`, `src/browser/js/values.ts`, `src/browser/js/index.ts`

**Problem:** CNN's inline module 852 (core-js 2) runs `$export`, which calls `ctx(Function.call, out)`. In Nova, `Function.call` was `undefined`, because only closures had `call`, `apply` and `bind`; callable built-in objects fell through to Object.prototype. core-js's `aFunction` check then threw `TypeError(undefined + ' is not a function!')`.

A second problem stopped `Function.call` working even once it existed:
- `callJSFunction` handed callable objects (they carry `nativeFn` but no `isNative` flag) to the closure path, which crashed with "reading 'forEach'".
- A `call` or `apply` taken off one function and rebound (`Function.call.bind([].slice)`) still called the original function instead of its `this`.

**Fix:**
```ts
function calleeMethod(o: JSObject, key: string): JSFunction | null {
  return o.callable && (key === 'call' || key === 'apply' || key === 'bind' || key === 'toString') ? functionMethod(o as unknown as JSFunction, key) : null;
}
// both property-lookup fallbacks:
return calleeMethod(o, key) ?? objectPrototypeMember(key);

// functionMethod: call/apply use `this` when it is a function
const target = (t: JSValue): JSFunction => (t && typeof t === 'object' && ('closure' in t || (t as JSObject).callable) ? t as unknown as JSFunction : fn);

// values.ts callJSFunction
if ((fn.isNative || (fn as unknown as JSObject).callable) && fn.nativeFn) {
```
`Function.prototype.call`/`apply` in `index.ts` now accept any callable `this`, not only for `toString`.

### 2. indexOf/lastIndexOf/includes/startsWith/endsWith dropped the position argument
**File:** `src/browser/js/interpreter.ts` (`stringMethods`)

**Problem:** Google's `cka` scans a URL with `for (; (b = a.indexOf(c, b)) >= 0 && b < d;) { …; b += e + 1 }`. Nova's `indexOf` ignored `b`, so it kept returning the first match and the loop never ended. With a 60 s cap the chunk still ran into the cap (60,298 ms), which proved an endless loop rather than slow code. A temporary stack dump at the timeout pointed to `cka` ← `_.Pd` ← `_.Ng` in the 257 KB chunk.

**Fix:**
```ts
const pos = (v: JSValue): number | undefined => (v === undefined ? undefined : toNumber(v));
indexOf: (_t, a) => (obj as string).indexOf(toString(a[0]), pos(a[1])),
// same for lastIndexOf, includes, startsWith, endsWith
```

### 3. document.styleSheets was missing
**File:** `src/browser/js/dom-bindings.ts`

**Problem:** Google's `_F_installCss` reads `document.styleSheets.length` before and after adding a `<style>`. It threw "Cannot read properties of undefined (reading 'length')" (3 times per load offline). This was the flaky error noted in the previous change log.

**Fix:** added a live `document.styleSheets` getter. It returns one sheet object for each `<style>` and each `<link rel~=stylesheet>`, with `ownerNode`, `href`, `media`, `type` and `disabled`. `cssRules` is empty for now (a ponytail note in the code marks the limit).

### 4. Selector lists matched only their first selector
**File:** `src/browser/rendering/css5/selector.ts`

**Problem:** `parseSelectorString` passed the whole list to `parseSelector`, which stops at the first comma. So `querySelectorAll('h1, p')` found only the `h1`s, and `em.matches('span, em')` was false. This also hid every `<link>` from `document.styleSheets`.

**Fix:** `splitSelectorList` splits on commas at the top level only (it respects `()`, `[]` and quotes). Each part is parsed; one invalid part makes the whole list invalid. The `:is()`/`nth-child(of …)` parser uses the same splitter instead of `split(',')`.

### 5. Every array copied ~40 method functions (performance)
**File:** `src/browser/js/values.ts`

**Problem:** `createArray` gave each array its own fresh copy of every `arrayNativeMethods` function, although arrays already link to `ARRAY_PROTOTYPE`. This was the top self-time entry in a CPU profile of Google: `attachArrayMethods` 1.6 s, plus GC. It also made `[].hasOwnProperty('map')` true.

**Fix:** removed `attachArrayMethods`. Arrays use `Array.prototype` only. The full suite passes without the copies.

### 6. Each String.prototype call rebuilt the string-method table (performance)
**File:** `src/browser/js/interpreter.ts`, called from the `String.prototype` wrapper in `index.ts`

**Problem:** `stringMethods(toString(t))[name](t, a)` built a table of about 45 closures for every single call (0.7 s self time on Google).

**Fix:** a one-entry memo keyed by the string, so a loop over one string reuses the table. A ponytail note in the code says a `this`-based table would also cover calls that alternate between strings.

### 7. A function's lazy `prototype` was not an own property
**File:** `src/browser/js/values.ts` (`Object.prototype.hasOwnProperty`)

**Problem:** this bug predates the session. Nova creates `F.prototype` lazily and caches it outside `properties`, so `Object.prototype.hasOwnProperty.call(F, 'prototype')` was false for a plain function. The fixes above let Microsoft's 1DS script (`custom-oneds…min.js`) run further than before, and there dynamicproto-js threw `DynamicProto: theClass is an invalid class definition.` on both Pad loads.

**Fix:** `own()` reports a lazy `prototype` on closures (not arrows or natives) as an own, non-enumerable data property:
```ts
if (d || k !== 'prototype' || !('closure' in o) || (o as JSFunction).isArrow || (o as JSFunction).isNative) return d;
return { value: functionPrototypeObject(o as JSFunction), writable: true, enumerable: false, configurable: false };
```

### 8. A regex right after an if/for/while condition lexed as division
**File:** `src/browser/js/lexer.ts`

**Problem:** Microsoft's `storeassistant.universalstore.min.js` (2.7 MB) contains `else if(o<128)/[!#### Also
-;=?-Z_a-z~]/.test(…)`. The lexer always treated `/` after `)` as division, so parsing failed with `Expected RBracket, got Tilde`.

**Fix:** a paren stack records whether each `(` followed `if`/`while`/`for`/`with`. When the matching `)` closes such a condition, the next `/` starts a regex. Every `lastTokenType` update now goes through `track()`. After the fix, Nova parses the whole file.

### Also
`runInsertedScripts` (`page-renderer.ts`) now logs `Slow inserted script …: N ms` like blocking scripts do. That is how the 257 KB chunk was spotted.

## Not Fixed
- Google, 1 of 2 Pad loads before the last rebuild: `TypeError: _.Ou is not a function`. Google had shipped a new xjs build that day (`6JTKFn375U8`). It did not reproduce in 3 offline runs of that build or in 2 later Pad loads, so it looks like a load-order race between inserted chunks.
- Microsoft, 1 of 2 Pad loads: `Cannot read properties of null (reading 'toLowerCase')` in `custom-oneds…min.js:1:85078`. It is the next step in the same 1DS script, reached only now that cause 7 is fixed.
- `html.parentNode` returns `null` where browsers give `document`. Seen while probing; nothing here depends on it.
- Google's main `xjs` still takes about 3 s offline, and the 3 s page budget still skips one late script.

## Files Modified
| File | Change |
|------|--------|
| `src/browser/js/interpreter.ts` | `calleeMethod` for callable objects; call/apply use `this`; string search positions; `stringMethods` memo |
| `src/browser/js/values.ts` | `callJSFunction` runs callable objects natively; removed per-array method copies; `hasOwnProperty` sees a lazy `prototype` |
| `src/browser/js/index.ts` | `Function.prototype.call/apply` accept any callable `this` |
| `src/browser/js/dom-bindings.ts` | `document.styleSheets` |
| `src/browser/rendering/css5/selector.ts` | full selector lists (`splitSelectorList`) |
| `src/browser/engine/page-renderer.ts` | slow inserted-script warning |
| `src/browser/js/lexer.ts` | regex after an if/for/while condition |
| `doc/README.md`, `doc/analytics.html` | index entries |

## Files Created
| File | Purpose |
|------|--------|
| `tests/pad-cnn-google-237.test.ts` | 9 tests: hasOwnProperty(prototype), regex after a condition, constructor call/apply/bind, rebound call, string positions, string memo, styleSheets, array prototype methods, selector lists |
| `doc/2026-12-11-nova-pad-cnn-error-google-timeout.md` | this change log |

## Test Results
```
npx vitest run tests/pad-cnn-google-237.test.ts
      Tests  9 passed (9)   (7 before causes 7–8 were added)

# negative check: git apply -R of the fix, same command
      Tests  6 failed | 1 passed (7)      (the passing one guards the new memo)

npx tsc --noEmit -p .        19 errors, all the known service-worker idb ones

npx vitest run
 Test Files  384 passed (384)
      Tests  11618 passed (11618)   (final run, all 8 causes)
```
In an earlier full run, with only the array copies removed, `compat-mode-219 › steps aside while a menu…` failed once (1079 ms under load). It passed 12/12 twice when run on its own, so it is a timing flake.

Offline harness (`SITE_CACHE=… SITE_URL=… npx vitest run tests/zz-site-offline.test.ts`, a scratch file):

| Site | Before | After |
|------|--------|-------|
| CNN (2 runs) | `TypeError: undefined is not a function! (at inline:803:10944)` in 2 of 3 runs | 0 errors |
| Google (2 runs) | xjs chunk `TimeoutError … 5000ms` (after the styleSheets fix); before that, 3× `reading 'length'` | 0 errors; main xjs 3.0–3.1 s (was 4.0–5.9 s) |

## Verification
- Probe (`NavigationController` + `runJS`): `Function.call`/`Object.apply`/`Array.bind` are functions; `Function.call.bind([].slice)([1,2,3],1)` gives `2,3`; string positions match V8 (`4,1,false,true,true,1,2,2`).
- CPU profile of the Google load (`node:inspector` Profiler in the harness) before and after: `attachArrayMethods` and the `stringMethods` wrapper are gone from the top self-time list.
- Pad: rebuilt debug APK, `sweep.sh`, two rounds. Before each round: checked the Pad was awake and unlocked, and launched the app. Checked that each load made bridge fetches.

| Site | Round 1 | Round 2 |
|------|---------|---------|
| CNN | 0 script errors (Optimizely blocked as a tracker), ready 21.7 s | 0, ready 18.2 s |
| Google | 0 script errors, xjs 2,526 ms, no timeout | 0, xjs 1,837 ms |
| Microsoft | 1 (`null.toLowerCase`, see Not Fixed), ready 16.4 s | 0, ready 12.3 s |

The build before causes 7–8 gave Microsoft 2 errors in both rounds (DynamicProto, storeassistant parse) and Google one `_.Ou` error in round 1.
