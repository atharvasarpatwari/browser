# Nova Android: Function Expressions Named `set`, Property Reads on Numbers (Wikipedia, Yahoo)

**Date:** 2026-11-21
**Session:** "keep improving the nova app and update analytics.html and test on device" (follows `2026-11-21-nova-android-yahoo-parser-gaps.md`)
**Status:** Completed. Committed with tests; the full suite, the APK build and the emulator test ran in the end-to-end pass that followed (`2026-11-21-end-to-end-test-pass-windows-android.md`).

---

## Summary
Two engine fixes, found from the emulator's remaining script errors:
- Wikipedia's 967 KB module bundle failed to parse.
- Yahoo's last error was a host TypeError from inside the interpreter.

## Root Causes
### 1. A function expression named `set` did not parse (Wikipedia)
**File:** `src/browser/js/parser.ts`
**Problem:**
- `parseFunctionExpression` took a name only for an `Identifier` token. `get`, `set`, `of`, `static` and the like are keyword tokens.
- Mustache's `set: function set(key, value) {…}` in Wikipedia's bundle (`ext.centralNotice…`) failed with "Expected LParen, got Set".
- That stopped the whole bundle. This was the "1 error in ext.centralNotice" recorded since 2026-11-20.

**Fix:** any identifier-name token before `(` is the function's name (as function declarations already allowed).

### 2. Reading a property of a number threw a host error (Yahoo)
**File:** `src/browser/js/interpreter.ts`
**Problem:**
- `evalMember` handled strings and objects. A number or boolean went down the object path, whose `'type' in obj` threw V8's "Cannot use 'in' operator to search for 'type' in 1".
- `getPropertyValue` (used by other paths) already handled numbers and booleans.

**Fix:** non-object primitives go to `getPropertyValue`.

## Found, not fixed
- **Yahoo, offline: "TypeError: Incorrect invocation"** now shows behind that error. Traced with an instrumented copy of the script:
  - It is thrown by core-js's `anInstance` check in Yahoo's `polyfills-….js` (the blocking polyfill bundle, 112 KB).
  - The object passed in has a prototype carrying `constructor`, core-js's polyfilled `Symbol(Symbol.toStringTag)_1`/`Symbol(Symbol.iterator)_1`, `values`/`keys`/`entries`, and the proposal methods `deleteAll`/`emplace`.
  - The expected prototype is Nova's native `Map.prototype` (`get|set|has|delete|clear|size|…`).
  - So core-js has replaced Nova's `Symbol` (its feature checks fail) and decorates a Map prototype that is not the one Nova's native `Map` instances use.
  - Ruled out with small cases, all correct in Nova:
    - `X.prototype.isPrototypeOf(new X())`;
    - core-js's `uncurryThis` (`Function.prototype.bind.bind(call, call)`);
    - reassigning `C.prototype` (before or after reads, through `(f = …).prototype = c`, `defineProperty`);
    - native `Map.prototype` identity.
  - Next step: run core-js's Symbol and collection feature checks in Nova to see which fail, and fix the built-in rather than the polyfill path.
- All 93 saved site scripts (DuckDuckGo, Bing, Yahoo, Microsoft, Wikipedia) parse with this parser.

## Files Modified
| File | Change |
|------|--------|
| `src/browser/js/parser.ts` | function expressions take keyword-named names |
| `src/browser/js/interpreter.ts` | member reads on numbers/booleans use `getPropertyValue` |

## Files Created
| File | Purpose |
|------|--------|
| `tests/wiki-yahoo-js-221.test.ts` | 2 cases: `function set/get/of/static` expressions; property reads on numbers and booleans |
| `doc/2026-11-21-nova-android-function-names-primitive-members.md` | this change log |

## Test Results
```
npx tsc --noEmit -p .                                   -> exit 0
npx vitest run (6 JS test files incl. the new one)      -> 6 files, 91 tests passed
Wikipedia bundle (967 KB) through Nova's parser         -> before: "Expected LParen, got Set" at 901:300; after: parses
93 saved site scripts through Nova's parser             -> all parse
Yahoo offline probe                                     -> "'type' in 1" gone; "TypeError: Incorrect invocation" remains
Full suite (in the end-to-end pass)                     -> Test Files 365 passed (365); Tests 11620 passed (11620)
Emulator, en.m.wikipedia.org                            -> 0 script errors (was 1: "Expected LParen, got Set")
Emulator, www.yahoo.com                                 -> 1 error, "TypeError: Incorrect invocation" (core-js, open)
```
