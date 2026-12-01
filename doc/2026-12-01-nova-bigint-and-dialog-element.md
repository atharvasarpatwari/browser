# BigInt, HTMLDialogElement and AbortSignal

**Date:** 2026-12-01
**Session:** "add HTMLDialogElement and BigInt" (follow-up to `2026-12-01-nova-emulator-site-check-modules-xhr.md`)
**Status:** Completed

---

## Summary
The emulator site check found two missing globals:
- Google's `xjs` failed with `BigInt is not a function`.
- MDN's module bundle threw on `"closedBy" in HTMLDialogElement.prototype`.

Adding the `BigInt` global exposed that BigInt didn't work at all:
- `10n` parsed to an object;
- every operator converted BigInts to Numbers;
- `String(1n)` was `"1n"`.

All three are fixed, and `HTMLDialogElement` exists with `show`/`showModal`/`close`/`open`/`returnValue`. With BigInt working, Google's same code failed one step later on `AbortSignal.any` (`AbortSignal` was not defined), so `AbortSignal` was added too.

## Root Causes
### 1. `10n` was never parsed as a BigInt
**File:** `src/browser/js/parser.ts`
**Problem:** the lexer made a `BigInt` token, but `parsePrefix` had no case for it, so the literal came out as an object (`typeof 10n` was `"object"`).
**Fix:** `case TokenType.BigInt` → `{ type: 'Literal', value: BigInt(raw without "n") }` (hex/octal/binary included).

### 2. BigInt arithmetic used Numbers
**File:** `src/browser/js/interpreter.ts`
**Problem:** binary, compound-assignment, unary and update operators all used `toNumber`:
- `10n * 3n` was the Number 30;
- `7n / 2n` was 3.5;
- `2n ** 64n` lost precision;
- `-5n` was a Number.

**Fix:** `bigintArith(op, a, b)` applies the host operator when either operand is a BigInt. The host then throws the spec's `TypeError` for BigInt mixed with Number, and `RangeError` for `/ 0n`; the interpreter already turns host errors into page errors. It is used by `evalBinary` (after ToPrimitive for `+`) and both compound-assignment switches. Unary `-`/`~` and `++`/`--` keep BigInts. BigInt primitives get `toString(radix)`, `valueOf` and `toLocaleString`.

### 3. `String(1n)` was `"1n"`
**File:** `src/browser/js/values.ts`
**Problem:** `toString` appended console notation.
**Fix:** `val.toString()`.

### 4. No `BigInt` global
**File:** `src/browser/js/index.ts`
**Fix:** `BigInt(value)` converts through ToPrimitive and the host `BigInt`, so `RangeError` (1.5), `SyntaxError` ("x") and `TypeError` follow the host. Also added `BigInt.asIntN` and `asUintN`.

### 5. No `HTMLDialogElement`
**File:** `src/browser/js/dom-bindings.ts`
**Fix:**
- `dialog → HTMLDialogElement` in the tag-to-interface map, which gives the global, its prototype and `instanceof`.
- On the element: `show()`/`showModal()` set `open`; `close(rv)` removes it, sets `returnValue` and fires `close`; `open` and `returnValue` are accessors.
- Marked `ponytail:`: no top layer, `::backdrop`, inertness or Esc. `showModal()` shows the dialog like `show()`.

### 6. No `AbortSignal` global
**File:** `src/browser/js/fetch-api.ts` (registered in `index.ts` and `worker.ts`)
**Problem:** only `AbortController` existed, so `AbortSignal.any(...)` threw "Cannot read properties of undefined (reading 'any')".
**Fix:**
- `AbortSignal` is a callable that throws "Illegal constructor", with statics built on fresh controllers:
  - `abort(reason)`;
  - `timeout(ms)` (event-loop timer, `TimeoutError`);
  - `any(signals)`: already aborted → aborted with that reason; otherwise the result follows each source through a new host-side `followers` list on the signal state.
- `controller.abort(reason)` now keeps its reason.
- Marked `ponytail:`: signals are not linked to the `AbortSignal` prototype, so `instanceof AbortSignal` is false.

## Files Modified
| File | Change |
|------|--------|
| `src/browser/js/parser.ts` | BigInt literal |
| `src/browser/js/interpreter.ts` | `bigintArith`; unary/update/compound BigInt; BigInt primitive methods |
| `src/browser/js/values.ts` | `toString(bigint)` without `n` |
| `src/browser/js/index.ts` | `BigInt` global, `asIntN`/`asUintN` |
| `src/browser/js/dom-bindings.ts` | `HTMLDialogElement`; dialog methods and accessors |
| `src/browser/js/fetch-api.ts` | `createAbortSignalClass`; `abort(reason)`; signal `followers` |
| `src/browser/js/worker.ts` | `AbortSignal` in workers |

## Files Created
| File | Purpose |
|------|--------|
| `tests/bigint-dialog-231.test.ts` | BigInt literals/operators/conversions/errors; dialog interface, open/close, `close` event; AbortSignal abort/any/timeout (4 tests; each fails with its source reverted) |
| `doc/2026-12-01-nova-bigint-and-dialog-element.md` | This change log |

## Test Results
```
npx vitest run tests/bigint-dialog-231.test.ts → 4 passed; BigInt/dialog tests with their 5 source files reverted → 3 failed
npx tsc --noEmit -p .  → 0 errors outside src/browser/service-worker (the known idb errors)
  AbortSignal test with fetch-api/index/worker reverted → 1 failed
npx vitest run         → 376 files, 11,543 tests passed

Emulator (rebuilt debug APK, android/scripts/mem-same-tab.mjs one site at a time):
| Site   | Before (site check) | After BigInt + dialog | After + AbortSignal |
|--------|---------------------|-----------------------|---------------------|
| MDN    | 1 error (HTMLDialogElement), ready 142 s | 0 in its window (1 logged late), ready 14.1 s | 22 errors, ready 22.6 s (see Remaining) |
| Google | 1 error (BigInt)    | 1 error (`reading 'any'`) | 1 error (`reading 'values'`) |
```

## Remaining (the pages now run further and reach the next gaps)
- **MDN:** with its main module running, its Lit custom elements fail in construction: `<mdn-dropdown>`, `<mdn-search-button>`, `<mdn-user-menu>`, `<mdn-switch>`, `<mdn-placement-top>` read `.keys` of undefined (line 2:9609 of an imported chunk). The module also reads `.get` of undefined (line 2:3816). Before, the module stopped at its first line and never defined these elements, so the higher count is code that now runs. The "0 errors" MDN run was not clean: its `.get` error (line 2:3816) was logged after the settle window and turned up in the next load's (Google's) log. So the elements' construction errors are probably not new with AbortSignal; the longer settle in the last run (20 s against 15 s) caught them.
- **Google:** the same `xjs` spot now reads `.values` of undefined (`inline:4:406`).
- Each is a separate missing API; tracing them needs the chunks the device actually receives. My curl gets a different variant of both pages.
