# XMLHttpRequest Constructor, document.fonts, Template-Regex Lexing, Script Named in Parse Errors

**Date:** 2026-11-24
**Session:** Next solutions from the 2026-11-22 sweep (root causes #4, #5 and #7)
**Status:** Completed

---

## Summary
Four engine fixes from the open root-cause list:
- **XMLHttpRequest:** `new XMLHttpRequest()` now builds a working object. Before, every page's XHR was broken, not only Google's.
- **`document.fonts`:** now exists.
- **Lexer:** a regex directly after `${` in a template literal now lexes as a regex. This was CNN's parse error.
- **Error messages:** parse errors name the script they came from.

Correction (same day): an earlier version said rendering Google offline gave 0 script errors. That run used happy-dom's `fetch`, which returned an empty page, so it proved nothing. The two Google fixes are verified by unit tests through the real interpreter.

## Root Causes

### 1. `new XMLHttpRequest()` returned an empty object (sweep #4, cause corrected)
**File:** `src/browser/js/xhr.ts`
**Problem:** the sweep blamed a missing `addEventListener`, but `xhr-bindings.ts` does add one. The real bug was in the constructor: `callable` and `nativeFn` were stored as JS *properties* (`ctor.properties.set('callable', …)`), which the interpreter never reads. So `new XMLHttpRequest()` did not run the factory and returned an object with no `open`, `send` or `addEventListener`. The unit tests called the factory directly, which bypassed the interpreter and hid the bug.
**Fix:** `ctor.callable = true; ctor.nativeFn = () => …`, the pattern `Headers` uses. Instances link to a shared prototype, so `instanceof XMLHttpRequest` works. `tests/xhr.test.ts` now calls `ctor.nativeFn`.

### 2. `document.fonts` missing (sweep #5)
**File:** `src/browser/js/index.ts`
**Problem:** Google calls `document.fonts.load("10pt Noto Color Emoji")`, which failed with "reading 'load'".
**Fix:** a minimal, always-loaded FontFaceSet. `status` is `'loaded'`, `ready` and `load()` are resolved promises, `check()` returns true, and `add`, `delete`, `has`, `clear`, `forEach` and the event methods exist. Nova lays out text with its own fonts, so there is nothing to wait for.

### 3. Regex after `${` lexed as division (sweep #7)
**File:** `src/browser/js/lexer.ts`
**Problem:** the error was "Expected RParen, got Identifier (subscribe)". CNN's code is `` `/${/subscribe/i.test(e.innerText)?"subscription":"watch"}` ``. In `isRegexContext()`, a template head or middle token (ending in `${`) was not a token after which a regex may start.
**Fix:** `TemplateHead` and `TemplateMiddle` added to the regex-context list.

### 4. Parse errors named no script (sweep #7 diagnostic gap)
**File:** `src/browser/engine/page-renderer.ts`
**Problem:** `errorAt()` only added `(at url:line:col)` when the error had a `line`. Parse errors carry their position in the message only, so the log named no script, and CNN's error could not be located.
**Fix:** without a position, the message now ends with `(in <url>)` or `(in an inline script)`. This is how the CNN script was found this session.

## Files Modified
| File | Change |
|---|---|
| `src/browser/js/xhr.ts` | constructor is a real callable; shared prototype |
| `src/browser/js/index.ts` | `document.fonts` |
| `src/browser/js/lexer.ts` | regex allowed after `${` |
| `src/browser/engine/page-renderer.ts` | errors without a position name the script |
| `tests/xhr.test.ts` | helpers call `ctor.nativeFn` |

## Files Created
| File | Purpose |
|---|---|
| `tests/page-apis-225.test.ts` | 5 tests through the real interpreter: XHR (`new X` and `new X()`, methods, events, `instanceof`, separate instances), `document.fonts`, a parse error naming its script URL, regex after `${` |

## Test Results
```
npx vitest run tests/page-apis-225.test.ts → 5 passed (the first 4 fail with xhr.ts/index.ts/page-renderer.ts reverted)
npx vitest run tests/xhr.test.ts tests/same-origin-policy.test.ts tests/web-apis.test.ts → 198 passed
npx tsc --noEmit -p .  → exit 0
npx vitest run         → 372 files, 11,661 tests passed
Offline render of Google: not valid (happy-dom fetch returned an empty page; see 2026-11-24-nova-es-modules.md)
Offline render of https://edition.cnn.com/ → the parse error now reads "… at line 290:2465 (in an inline script)";
  running each inline script found it in script #12, and the lexer fix covers it
```

## Not Done
- **ES modules** (sweep #2: GitHub, MDN, Apple) is a larger feature. A plan is proposed separately for approval.
- No device was attached; this round is verified with unit tests and offline renders only.
