# Nova Android: Each Symbol Is Its Own Property Key (Yahoo on the Pad); Script Errors Name Their Position

**Date:** 2026-11-22
**Session:** "keep improving the nova app and update analytics.html and test on device" (follows `2026-11-22-nova-android-corejs-builtins-ddg-logo.md`)
**Status:** Completed. Tested on the OnePlus Pad.

---

## Summary
The Pad was unlocked this round, so last round's build was checked on it first. On the tablet pages core-js still failed:
- Yahoo: 1 "Incorrect invocation";
- BBC: 1.

Two engine changes:
- **Symbol keys.** Symbol property keys were the symbol's description, so `Symbol('k')` and another `Symbol('k')` were one property. Each symbol now has its own key. `Object.getOwnPropertySymbols` works, and `Object.keys`, `entries`, `values`, `getOwnPropertyNames` and `JSON.stringify` skip symbol keys. With this, Yahoo on the Pad has 0 script errors, and BBC's core-js error is gone.
- **Error positions.** A script error now says where it happened: `… (at <script>:line:column)`. On the device there was no way to find a failure in a 100 KB minified bundle; this showed at once where Bing's errors are.

## Root Causes
### 1. Symbols with the same description shared a property key
**Files:** `src/browser/js/values.ts`, `src/browser/js/interpreter.ts`, `src/browser/js/index.ts`
**Problem:**
- Every property key went through `toString(key)`, which gives a symbol's description ("Symbol(k)"). So `o[a] = 1; o[b] = 2` with `a = Symbol('k')`, `b = Symbol('k')` left one property holding 2.
- core-js (now trusting Nova's Symbol since last round) keys its internal state with symbols such as `Symbol('state')`. Two such symbols collided, and on the tablet page its Map wrapper check failed: "Incorrect invocation".
- Symbol keys also showed up in `Object.keys` and `JSON.stringify` (`{"Symbol(k)":2}`), and `Object.getOwnPropertySymbols` always returned `[]`.

**Fix:**
- `toPropertyKey(v)`:
  - a plain `Symbol(desc)` gets the key `Symbol(desc)#id`, unique per symbol;
  - well-known and `Symbol.for` symbols keep `Symbol(name)`, which the engine's built-ins already use (`Symbol(iterator)`).
- It is used for every computed key in the interpreter (member reads, writes, calls, `delete`, `++`, object literals, class members, `in`), and in `defineProperty`, `getOwnPropertyDescriptor`, `hasOwnProperty`, `Object.hasOwn` and `Reflect.*`.
- A key-to-symbol map serves `getOwnPropertySymbols`. String-key listings skip keys starting with `Symbol(`, as `for…in` already did.

### 2. Script errors had no position
**Files:** `src/browser/js/interpreter.ts`, `src/browser/js/index.ts`, `src/browser/engine/page-renderer.ts`
**Problem:**
- `runJS` returned only the message. Last round each device-only failure needed a rebuild with temporary probes, or an instrumented copy of the page's script, to locate.
- A page's own `throw` (core-js's "Incorrect invocation") could not be traced at all on the device.

**Fix:**
- The interpreter keeps the location of the statement it ran last (`lastLoc`), and `runJS` puts it on the error.
- The renderer logs `Error executing … script: <message> (at <url or inline>:line:column)`.

## Tested on the OnePlus Pad
| Site | Last round's build | This build |
|---|---|---|
| www.yahoo.com | 6,615 ms, 1 error ("Incorrect invocation") | 6,508 ms, **0 errors** |
| www.bbc.com | 37,791 ms, 1 error ("Incorrect invocation"); budget skipped 57 scripts | 10,201 ms, 1 error ("Couldn't find a style target"; core-js error gone) |
| www.bing.com | 5,559 ms, 2 errors | 5,638 ms, 2 errors, now with positions |
| github.com | 28,086 ms, 3 errors | not rerun |
| duckduckgo.com | 4,745 ms, 0 errors (logo drawn) | — |

**Bing's errors, located:**
- `e is not a function (at https://www.bing.com/rp/VuUiPkhxyhkJ6kGLssrxts3Uwf0.js:1:240)`: that script calls Bing's `sj_be`, defined by another script that had not run.
- `Cannot read properties of undefined (reading 'BM') (at inline:4:6076)`.

The Pad's Bing page fetched offline with the same user agent runs with no errors: Bing varies its HTML. Not reproduced; recorded.

## Not changed (recorded)
- **Bing on the Pad:** the two errors above.
- **BBC:** "Couldn't find a style target" (its style-loader's `insert` target).
- **GitHub:** 3 "reading 'C'" errors.
- **Array.from / new Map(iterable):** the iterator gaps from last round are still open.
- **Line numbers:** the reported line of an inline script can be one off (Bing's 4:6076 points past the end of that script's line 4); columns are right within a line.

## Files Modified
| File | Change |
|------|--------|
| `src/browser/js/values.ts` | `toPropertyKey`, `SYMBOL_BY_KEY`, `isSymbolKey`; `hasOwnProperty` takes a symbol |
| `src/browser/js/interpreter.ts` | computed keys and `in` through `toPropertyKey`; `lastLoc` |
| `src/browser/js/index.ts` | symbols get their key and are registered; Object/Reflect statics take symbol keys; keys/values/entries/getOwnPropertyNames/JSON skip symbol keys; `getOwnPropertySymbols`; `runJS` puts the position on the error |
| `src/browser/engine/page-renderer.ts` | script error logs end with `(at <script>:line:column)` |

## Files Created
| File | Purpose |
|------|--------|
| `tests/symbol-keys-223.test.ts` | 5 cases: same-description symbols are two properties; well-known and registered symbols; getOwnPropertySymbols vs keys/names/JSON/entries; defineProperty with symbols; error line for a TypeError and a page `throw` |
| `doc/2026-11-22-nova-android-symbol-keys-yahoo-desktop.md` | this change log |

## Test Results
```
npx tsc --noEmit -p .                              -> exit 0
npx vitest run tests/symbol-keys-223.test.ts       -> 5 passed
npx vitest run (4 JS files incl. corejs-builtins)  -> 47 passed
npx vitest run                                     -> Test Files 368 passed (368); Tests 11638 passed (11638)
gradlew :app:assembleDebug                         -> exit 0

Offline probes (saved pages with their real scripts):
  www.yahoo.com, tablet page with the Pad's user agent, 1720 px   -> 0 errors
  www.bing.com, tablet page with the Pad's user agent, 1720 px    -> 0 errors (the device's Bing errors not reproduced)

OnePlus Pad, [nova-timing] ready and NovaEngine script errors: see the table above.
```
