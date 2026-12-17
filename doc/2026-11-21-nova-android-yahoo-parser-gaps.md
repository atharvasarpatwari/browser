# Nova Android: Yahoo's Chunks Parse — `?.` Before a Digit, Keyword Keys With Defaults, `for await` (Tested on the Emulator)

**Date:** 2026-11-21
**Session:** "keep improving the nova app and update analytics.html and test on device" (follows `2026-11-21-nova-android-class-expressions-document-write.md`)
**Status:** Completed. The engine fixes are in the Android build and were tested on the emulator; the Pad was not connected.

---

## Summary
Yahoo's phone page showed 9 script errors on the emulator, all parse errors in its Next.js chunks. A parse error stops every module in that chunk. The saved Yahoo scripts (35) were parsed with Nova's parser: 8 failed, the same with the parser before and after the previous round. There were three gaps in the lexer and parser:
- `x?.1:1`
- a keyword or string key with a default in destructuring
- `for await`

After the fixes all 35 parse. The fixes are in the shared engine, so they apply on Android and Windows alike.

## Root Causes
### 1. `?.` before a digit was read as optional chaining
**File:** `src/browser/js/lexer.ts`
**Problem:**
- The lexer turned every `?.` into the optional-chaining token.
- In `"prod"===env?.1:1`, that is a conditional followed by the number `.1`. The spec excludes `?.` followed by a decimal digit from optional chaining.
- The result was "Expected RParen, got Colon" in 4 chunks.

**Fix:** `?.` becomes optional chaining only when no digit follows.
```ts
if (this.peek(1) === '.' && !/[0-9]/.test(this.peek(2) ?? '')) { /* QuestionDot */ }
```

### 2. Keyword and string keys in a destructuring pattern lost their default
**File:** `src/browser/js/parser.ts`
**Problem:**
- `parseObjectPattern` handled an identifier key fully (`key: target = default`, shorthand).
- Any other key (`async`, `default`, `"a-b"`, `7`) went to a second branch. That branch parsed `key: target` and stopped, so `= default` was left over.
- Yahoo's `let{async:t=!0,…}` failed with "Expected Colon, got Bang".
- `{schema:{default:{publisher:{name:a=""}={}}={}}={}}` failed with "Expected Colon, got LBrace".

**Fix:** one path for every non-computed key. It reads the key with the existing `parsePropertyKey()` (identifiers, keywords, strings, numbers), then handles `: target`, shorthand, and `= default` the same way for all of them.

### 3. `for await` did not parse
**Files:** `src/browser/js/parser.ts`, `src/browser/js/interpreter.ts`, `src/browser/js/values.ts`
**Problem:**
- `for await (const x of stream)` failed with "Expected LParen, got Await" (2 chunks, one of them Yahoo's 72 KB main bundle).
- The AST already had an `await` flag on `ForOfStatement`, but it was always `false`.

**Fix:**
- The parser accepts `await` after `for` and sets the flag.
- In an async function's resumable executor, the loop awaits each step:
  - it uses `[Symbol.asyncIterator]().next()` when the value has one (new `asyncIteratorNext` in `values.ts`);
  - otherwise it awaits each value of the ordinary iterator (§14.7.5.6).
- `hasSuspend` counts a `for await` as a suspension point, so an async function whose only `await` is the loop's still runs resumably.
```ts
const next = asyncIteratorNext(right);
const r = (yield { kind: 'await', value: next() }) as JSValue; // per step
```

## Tested on the emulator (NovaEmu)
| Page | Result |
|---|---|
| www.yahoo.com | 1 script error (9 before): only the older `'type' in 1` remains. Header, search, ad slot, "For You" and the feed-view switch draw; stories are still placeholders. Ready 37,972 ms (20,856 ms before): the 8 chunks that used to stop at a syntax error now run |
| www.bing.com | 0 errors, ready 3,795 ms |
| duckduckgo.com | 0 errors, ready 6,895 ms |

Nova was force-stopped on the emulator between runs. With 11+ tabs of live pages open, the emulator's CPU load made two timing tests (search-performance, compat-mode menu) fail in the full suite; both pass alone and in a full re-run with Nova stopped.

## Not changed (recorded)
- **Async generators** still run as plain generators (their `await`s act as `yield`s), so `for await` over an async generator sees wrong values. Proper async generators are a separate change.
- **Yahoo: "Cannot use 'in' operator to search for 'type' in 1".** A React context provider gets `value` = 1. It was present before these changes (the first build of the previous round had it).
- **Yahoo offline:** the page's 3 s script budget runs out in the offline probe (13 scripts skipped).

## Files Modified
| File | Change |
|------|--------|
| `src/browser/js/lexer.ts` | `?.` followed by a digit is `?` and a number |
| `src/browser/js/parser.ts` | object patterns: one path for every key, with defaults; `for await` |
| `src/browser/js/interpreter.ts` | `for await` in async functions; `hasSuspend` counts it |
| `src/browser/js/values.ts` | `asyncIteratorNext` |

## Files Created
| File | Purpose |
|------|--------|
| `tests/yahoo-parse-221.test.ts` | 4 cases: `?.` before a digit (and optional chaining still works); keyword, nested-default, string and number keys with defaults; `for await` over promises; `for await` with `[Symbol.asyncIterator]` and `break` |
| `doc/2026-11-21-nova-android-yahoo-parser-gaps.md` | this change log |

## Test Results
```
npx tsc --noEmit -p .                            -> exit 0
npx vitest run tests/yahoo-parse-221.test.ts     -> 4 passed
  lexer/parser/interpreter/values at HEAD        -> 4 failed
Yahoo's 35 saved scripts through Nova's parser   -> before: 8 fail; after: all parse
npx vitest run (emulator busy, 11+ live tabs)    -> 2 failed (timing: search-performance keystroke, compat-mode menu) | 11616 passed
  those 2 files alone                           -> 28 passed
npx vitest run (Nova stopped on the emulator)   -> Test Files 364 passed (364); Tests 11618 passed (11618)
gradlew :app:testDebugUnitTest :app:assembleDebug -> exit 0

Emulator NovaEmu, [nova-timing] ready and NovaEngine script errors:
  www.yahoo.com   37,972 ms, 1 error   (previous build: 20,856 ms, 9 errors)
  www.bing.com     3,795 ms, 0 errors
  duckduckgo.com   6,895 ms, 0 errors
```
