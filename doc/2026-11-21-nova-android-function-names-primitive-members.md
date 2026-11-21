# Nova Android: Function Expressions Named `set`, Property Reads on Numbers (Wikipedia, Yahoo)

**Date:** 2026-11-21
**Session:** "keep improving the nova app and update analytics.html and test on device" (follows `2026-11-21-nova-android-yahoo-parser-gaps.md`)
**Status:** In Progress. The fixes are committed with tests; the full suite, the APK build and the emulator test were not run (usage limit).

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
- Yahoo, offline: behind that error, an inline script now fails with "TypeError: Incorrect invocation". The text is in neither the page nor the engine source, so it is probably a host built-in called detached. Next step: find which.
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
Full suite, APK build, emulator                         -> not run (usage limit)
```
