# Nova Android: core-js No Longer Replaces Nova's Built-ins; DuckDuckGo's Logo Drawn

**Date:** 2026-11-22
**Session:** "keep improving the nova app and update analytics.html and test on device" (follows `2026-11-21-end-to-end-test-pass-windows-android.md`)
**Status:** Completed. Tested on the OnePlus Pad (before the fixes; it was locked afterwards) and on the emulator (after).

---

## Summary
The Pad was connected at the start of this round. A sweep of eight sites on it found:
- core-js's "TypeError: Incorrect invocation" on Yahoo, and three times on BBC;
- DuckDuckGo's duck logo still missing.

**core-js.** Yahoo's polyfill bundle was run on its own in Nova and peeled one error at a time. Seven gaps in Nova's built-ins, each fixed:
1. `Symbol.prototype` was missing.
2. `Object.defineProperty` wiped the attributes a descriptor left out.
3. The `in` operator ignored the prototype chain.
4. Regex literals were built through whatever `RegExp` was in scope.
5. `Object.prototype.toString` ignored built-in kinds and `Symbol.toStringTag`, and `String(obj)` never called it.
6. A string primitive's methods were bound to that one string.
7. Headers, Request and Response had no `prototype`.

These made core-js judge Nova's built-ins broken, replace them, and then stop part-way. The bundle now runs to the end, and Yahoo, DuckDuckGo and Bing run with 0 script errors offline.

**DuckDuckGo's logo** is an SVG with `width: auto; height: 124px` in a flex column. It was laid out 0 px wide, because a replaced element measured 0 when sized to fit its content.

## Root Causes
### 1. A replaced element measured 0 wide in shrink-to-fit layout (DuckDuckGo's logo)
**File:** `src/browser/rendering/layout-engine.ts`
**Problem:**
- `.hero { display: flex; flex-direction: column; align-items: center }` holds the logo SVG (`viewBox="0 0 184 148"`, `width: auto; height: 124px`).
- A column item that does not stretch is given its content width by `measureContentWidth`. An SVG's children are never laid out, so it measured 0.
- Its box became 206,113,**0**,124, and the SVG painter skips a 0-wide box. The space was there, empty.
- The same applied to an `<img>` and to every other shrink-to-fit caller (floats, positioned boxes, `fit-content`).

**Fix:** `measureContentWidth` returns the intrinsic width (`resolveIntrinsicSize`: CSS size, attributes, or the viewBox ratio) for img, svg, video, canvas, iframe, embed and object. The logo is now 154×124 (124 × 184/148) and centred.

### 2. `Symbol.prototype` was undefined (core-js replaced Symbol)
**File:** `src/browser/js/index.ts`
**Problem:** core-js tests `Object(Symbol()) instanceof Symbol`. With no `Symbol.prototype` the test failed, so core-js installed its own `Symbol`. Its string keys (`Symbol(Symbol.iterator)_1`) are not ones Nova's iteration or collections know, so core-js then wrapped Map, Set and others as well.
**Fix:** `Symbol.prototype` is the prototype every symbol already had. ponytail: symbols are objects here, so `Symbol() instanceof Symbol` is true too.

### 3. `Object.defineProperty` rebuilt the property from the descriptor alone
**File:** `src/browser/js/index.ts`
**Problem:**
- `defineProperty(o, 'a', { writable: false })` set `o.a` to undefined, and `{ enumerable: false }` did the same; an accessor redefined this way lost its getter.
- core-js assigns its Map wrapper `Constructor.prototype = Map.prototype`, then calls `defineProperty(Constructor, 'prototype', { writable: false })`. That wiped it, so `new Map()` built instances from a fresh prototype, and core-js's own check threw "Incorrect invocation".
- Babel's `_createClass` makes the same call. Its classes kept working only because `new` falls back to a cached prototype object.

**Fix:** ECMA-262 §10.1.6.3. Attributes the descriptor leaves out keep their current values. Switching between a data property and an accessor drops the other kind's fields. New properties keep the defaults (false / undefined).

### 4. The `in` operator read only own properties, and crashed on functions
**File:** `src/browser/js/interpreter.ts`
**Problem:**
- `key in obj` was `obj.properties.has(key)`. Inherited keys (`'has' in Map.prototype`, `'toString' in obj`) were false.
- A function without a property map yet threw the host's "Cannot read properties of undefined (reading 'has')". core-js stopped there.

**Fix:** walk the prototype chain. A function also has its built-in `length`, `name`, `prototype`, `call`, `apply` and `bind`.

### 5. Regex literals went through whatever `RegExp` named
**Files:** `src/browser/js/interpreter.ts`, `src/browser/js/values.ts`, `src/browser/js/index.ts`
**Problem:** a regex literal was built with `env.get('RegExp')`. Once core-js replaced the global `RegExp` with its JS wrapper, which has no native constructor, every regex literal evaluated to its source string. `/()??/.exec("")` became "expression.exec is not a function". A local variable named `RegExp` broke literals the same way.
**Fix:** the root environment keeps the built-in RegExp (`regExpIntrinsic`), and literals use it.

### 6. `Object.prototype.toString` and `String(obj)` (core-js's classof)
**File:** `src/browser/js/values.ts`
**Problem:**
- `Object.prototype.toString` said "[object Object]" for everything but arrays and functions: RegExp, Date, Map, Set and Symbol included. It also ignored `Symbol.toStringTag`.
- `String(obj)` did not reach `Object.prototype.toString` at all when the object's own chain lacked `toString`. `toPrimitive` stopped at the chain, whereas member access falls back to Object.prototype.
- So core-js's check `String(o) === '[object z]'` failed, and it replaced `Object.prototype.toString` with one that said "[object ]". Its RegExp getters (`sticky`, `dotAll`) then threw "Incompatible receiver, RegExp required".

**Fix:**
- `Symbol.toStringTag` first, then the built-in kind from Nova's type tag (RegExp, Date, Map, Set, WeakMap, WeakSet, Symbol, ArrayBuffer, DataView, WeakRef, FinalizationRegistry).
- `toPrimitive` falls back to Object.prototype's `toString` / `valueOf`.

### 7. A string primitive's methods were bound to that one string
**Files:** `src/browser/js/interpreter.ts`, `src/browser/js/values.ts`, `src/browser/js/index.ts`
**Problem:**
- `"".slice` was a new function that always sliced `""`, so core-js's `uncurryThis("".slice)(s, 8, -1)` returned `""` and its classof named every object `''`.
- Methods core-js adds to `String.prototype` were missing on strings, `"x".constructor` was undefined, and `"".slice !== String.prototype.slice`.

**Fix:** a string's members come from the built-in `String.prototype` (kept on the root environment); its methods take `this`. The bound methods remain the fallback.

### 8. Headers, Request and Response had no `prototype`
**Files:** `src/browser/js/fetch-api.ts`, `src/browser/js/values.ts`
**Problem:**
- core-js's fetch wrapper does `uncurryThis(Headers.prototype.has)` and `Request.prototype.constructor = …`. Both threw "Cannot read properties of undefined".
- Instances were not `instanceof Headers`; `instanceof` also rejected host classes built as callable objects.

**Fix:**
- The three classes have prototypes, and their instances link to them.
- `Headers.prototype` methods run on any Headers instance.
- `instanceof` accepts callable host classes, as `typeof` already did.

## Tested
OnePlus Pad (Android, 1720×2408), build from 2026-11-21, before these fixes ([nova-timing] ready, script errors):

| Site | Ready | Errors |
|---|---|---|
| duckduckgo.com | 2,630 ms | 0 (logo missing) |
| www.bing.com | 2,705 ms | 2 ("e is not a function", "reading 'BM'") |
| www.yahoo.com | 6,235 ms | 1 ("Incorrect invocation") |
| en.m.wikipedia.org | 16,454 ms | 0 |
| www.reddit.com | — | (compatibility mode) |
| news.ycombinator.com | 4,621 ms | 0 |
| github.com | 30,227 ms | 3 ("reading 'C'") |
| www.bbc.com | 11,793 ms | 4 (3× "Incorrect invocation", 1 "Couldn't find a style target"; tinypass blocked by the ad blocker) |

After the fixes the Pad was locked: it showed the lock screen, and later went to sleep, once the new build was installed. It was not unlocked. The new build was tested on the emulator (NovaEmu, phone page) instead:

| Site | Ready | Errors |
|---|---|---|
| duckduckgo.com | 25,373 ms | 0; **the duck logo and wordmark draw** |
| www.yahoo.com | 23,451 ms | 0 ("Incorrect invocation" gone); the 3 s script budget skipped 38 scripts on this slow emulator |
| www.bbc.com | 34,654 ms | 0 (3× "Incorrect invocation" and the style-target error gone); the budget skipped 48 scripts |
| www.bing.com | 9,262 ms | 0 (phone page) |
| github.com | 115,292 ms | 3, the same "reading 'C'" errors (not core-js) |

On the emulator the script budget cut Yahoo and BBC short, so not all of their scripts ran. The core-js bundles, which run first, did run, and so did the scripts that had failed before. The Pad (fast) needs a rerun once it is unlocked.

## Not changed (recorded)
- **Symbol keys still collide by description:** `o[Symbol('k')]` and `o[Symbol('k')]` are the same property. Symbol keys are stored as the string `Symbol(k)`.
- **`Object.getOwnPropertySymbols`** still returns `[]`.
- **`Array.from`** does not close an iterator when the callback throws.
- **`new Map(iterable)`** ignores custom iterables.
- **Bing's desktop page** (on the Pad) has 2 script errors and **GitHub** 3; not investigated this round.
- **BBC's "Couldn't find a style target"** (style-loader) is not investigated.

## Files Modified
| File | Change |
|------|--------|
| `src/browser/rendering/layout-engine.ts` | `measureContentWidth`: a replaced element measures as its intrinsic width |
| `src/browser/js/index.ts` | `Symbol.prototype`; `defineProperty` keeps omitted attributes; built-in RegExp and String.prototype kept on the root environment |
| `src/browser/js/interpreter.ts` | `in` walks the chain; regex literals use the built-in RegExp; string members from String.prototype |
| `src/browser/js/values.ts` | `Environment.regExpIntrinsic` / `stringPrototype`; `Object.prototype.toString` kinds and `Symbol.toStringTag`; `toPrimitive` falls back to Object.prototype; `instanceof` accepts callable host classes |
| `src/browser/js/fetch-api.ts` | Headers / Request / Response prototypes; Headers prototype methods |

## Files Created
| File | Purpose |
|------|--------|
| `tests/replaced-measure-222.test.ts` | 3 cases: the DuckDuckGo logo pattern (svg, auto width, CSS height, viewBox, centred column) 154×124; an img centred in a column; a float around an svg icon |
| `tests/corejs-builtins-222.test.ts` | 8 cases: defineProperty partial descriptors; Babel `_createClass`; `in`; Symbol.prototype; regex literals with RegExp replaced; Object.prototype.toString / String(); string members; Headers / Request / Response prototypes |
| `doc/2026-11-22-nova-android-corejs-builtins-ddg-logo.md` | this change log |

## Test Results
```
npx tsc --noEmit -p .                               -> exit 0
npx vitest run tests/replaced-measure-222.test.ts   -> 3 passed (2 fail with layout-engine.ts at HEAD; the float case passed before)
npx vitest run tests/corejs-builtins-222.test.ts    -> 8 passed (7 fail with the four js files at HEAD; _createClass passed before)
npx vitest run                                      -> Test Files 367 passed (367); Tests 11633 passed (11633)
gradlew :app:testDebugUnitTest :app:assembleDebug   -> exit 0

Yahoo's core-js bundle (polyfills-….js, 112 KB) run alone in Nova:
  before: "Incorrect invocation"
  then, as each fix landed: "reading 'has'" (in) → "expression.exec is not a function" (regex literal)
    → "Incompatible receiver, RegExp required" (toString / string members) → "reading 'has'" (Headers.prototype) → ok

Offline probes (saved pages with their real scripts, 412 px phone viewport):
  www.yahoo.com    1 error ("Incorrect invocation") → 0 errors
  duckduckgo.com   0 errors; logo box 206,113,0,124 → 129,113,154,124, sent to the SVG decoder at 405×326
  www.bing.com     0 errors

Emulator NovaEmu, [nova-timing] ready and NovaEngine script errors (new build):
  duckduckgo.com   25,373 ms, 0 errors, logo drawn
  www.yahoo.com    23,451 ms, 0 errors (Pad, old build: 1)   — budget skipped 38 scripts
  www.bbc.com      34,654 ms, 0 errors (Pad, old build: 4)   — budget skipped 48 scripts
  www.bing.com      9,262 ms, 0 errors
  github.com      115,292 ms, 3 errors (unchanged)
```
