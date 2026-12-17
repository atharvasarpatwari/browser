# Array Index Writes Grow `length`; CRLF HTML Normalized Before Tokenizing

**Date:** 2026-12-10
**Session:** Two follow-ups from the Proxy session (`doc/2026-12-06-nova-proxy.md`): the array-length gap it found, and the MDN test that failed in its full-suite run
**Status:** Completed

---

## Summary

`var a = []; a[2] = 1; a.length` gave 0 in page scripts. An index write past the end now grows the array, as in every browser. Separately, `tests/mdn-icons-percent-heights-183.test.ts` failed on Windows checkouts because the HTML tokenizer treated CR as text. A CRLF page with whitespace before `<!doctype>` built an implied `<head>`/`<body>` around the real `<html>`, so nothing in the page was laid out. Input is now preprocessed per the HTML spec (CRLF and lone CR become LF).

Branch `claude/confident-raman-c768d6`, on top of the Proxy commit 95c1689.

## Root Causes

### 1. Index writes never touched `length`
**Files:** `src/browser/js/interpreter.ts`, `src/browser/js/values.ts`
**Problem:** The member branch of `evalAssignment` (`=` and every `op=`) and `evalUpdate` (`a[i]++`) set the key in the array's `properties` map and stopped there. `arr[arr.length] = x`, filling by index, and `a[i] ||= v` all left `length` behind. `push`, `map` and `join` read `length`, so they then ignored the new items. Only `Reflect.set` and proxy writes grew arrays (added in 95c1689).
**Fix:** One shared helper, used by the three interpreter write paths and by `reflectSet`:
```ts
/** An index write at or past an array's `length` grows it (§10.4.2.1): `a = []; a[2] = 1` makes length 3. */
export function growArrayLength(o: JSObject, key: string): void {
  if (o.type !== 'array' || (o as { __type_override?: unknown }).__type_override || !/^(0|[1-9]\d*)$/.test(key)) return;
  const d = o.properties.get('length');
  const i = Number(key);
  if (i < 4294967295 && i >= Number(d?.value ?? 0)) o.properties.set('length', d ? { ...d, value: i + 1 } : { value: i + 1, writable: true, enumerable: false, configurable: false });
}
```
Only canonical indices count: `"01"`, `-1`, `1.5` and `foo` stay plain properties. Typed arrays keep their fixed length. `a.length = n` already truncated.

### 2. CR was text to the HTML tokenizer
**File:** `src/browser/rendering/html5-tokenizer.ts`
**Problem:** The saved MDN fixture starts with `\r\n      <!doctype html>`. On a checkout with `core.autocrlf=true` it has CRLF line endings. The HTML spec's whitespace set (tab, LF, FF, space) leaves out CR, because input preprocessing (§13.2.3.5) is supposed to remove every CR first. Nova skipped that step. In the "initial" mode the CR was a character token, so the tree builder made an implied `<html><head></head><body>` and put the page's own `<html>` inside `<body>`. Its `<head>` content followed, and the rest of the page sat under display:none `<head>`/`<link>` elements. Only `<html>` and `<body>` got layout boxes, so the test found `mdn-toggle-sidebar` with `layoutBox === null` ("Cannot read properties of null (reading 'height')"). Real servers send CRLF pages too, so this was a live bug as well as a test failure.
**Fix:**
```ts
tokenize(input: string): Token[] {
  // Input stream preprocessing (§13.2.3.5): CRLF and lone CR become LF. …
  this.input  = input.replace(/\r\n?/g, '\n');
```
Every HTML parse (`HtmlParser.parse`, `parseFragment`) goes through `tokenize`.

**How it was found:** `git bisect run` between 5a596e0 (the commit that added the test) and 807077a blamed 5ff9021, but the "good" end had been assumed, not tested. Tested on this checkout, 5a596e0 fails too, so the bisect was meaningless. With an LF copy of the fixture the test passed 11/11. The parse tree of the CRLF file showed `head, body` at the top with `html` inside `body`. The test passed when it was written because that checkout had LF endings.

## Files Modified

| File | Change |
|------|--------|
| `src/browser/js/values.ts` | `growArrayLength`; `reflectSet` uses it |
| `src/browser/js/interpreter.ts` | `growArrayLength` after the index writes in `evalAssignment` (`=`, `op=`) and `evalUpdate` |
| `src/browser/rendering/html5-tokenizer.ts` | CRLF / CR → LF before tokenizing |
| `tests/mdn-icons-percent-heights-183.test.ts` | A CRLF / CR parse-tree test that doesn't depend on how the fixture is checked out |
| `doc/README.md` | Index row |
| `doc/analytics.html` | DOCS entry; static fallbacks re-synced |

## Files Created

| File | Purpose |
|------|---------|
| `tests/array-index-length-235.test.ts` | 4 tests: `=` past the end and holes, `op=` / `||=` / `++`, non-index keys and in-range writes, built-ins on the grown array and `length = n` |
| `doc/2026-12-10-nova-array-length-html-crlf.md` | This change log |

## Test Results

```
npx vitest run tests/array-index-length-235.test.ts tests/proxy-234.test.ts
  Tests  25 passed (25)

npx vitest run tests/mdn-icons-percent-heights-183.test.ts   (before the tokenizer fix, CRLF fixture)
  Tests  1 failed | 10 passed (11)
npx vitest run tests/mdn-icons-percent-heights-183.test.ts tests/array-index-length-235.test.ts   (after)
  Tests  16 passed (16)

npx tsc --noEmit -p .
  19 errors, all in src/browser/service-worker (the known 'idb' ones)

npx vitest run
  Test Files  378 passed (378)
       Tests  11569 passed (11569)
    Duration  461.39s
```

## Verification Steps

1. Parse tree of the real fixture through `HtmlParser` (tsx script): with CRLF before the fix `head, body > html > head > meta…`; after it `html > head > meta, meta, title, script, link…`, the same as the LF copy.
2. The MDN test with the fixture converted to LF on the old code: 11/11, confirming line endings as the only trigger.
3. The bisect worktree (`E:/nova_1/.claude/worktrees/bisect-mdn-183`) was removed after checking that its `node_modules` was a plain folder, not a junction.
