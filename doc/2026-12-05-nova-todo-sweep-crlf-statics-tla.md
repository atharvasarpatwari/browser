# To-Do Sweep: CRLF Tag Parsing, Inherited Class Statics (MDN Lit), Module Top-Level Await; Bing Not Reproducible

**Date:** 2026-12-05
**Session:** "automate and try to fix all the issues in to do sections" (the 2026-12-06 list in `doc/analytics-todos.js`)
**Status:** Completed (3 code items fixed; Bing not reproducible offline; 4 Pad items blocked, no device attached)

---

## Summary
The to-do list had seven items: four "On the Pad" checks and three engine items. `adb devices` listed no device, so the four Pad items could not run. The three engine items:

| # | Item | Result |
|---|------|--------|
| 2 | `tests/mdn-icons-percent-heights-183` fails on engine base 6ca8fe8 (passed 12-01) | **Fixed.** Not a source regression: the fixture was checked out with CRLF line endings, and the HTML tokenizer did not treat `\r` as whitespace inside tags. Fixed in the tokenizer, so real pages served with CRLF also parse correctly. |
| 5 | MDN: Lit elements read `.keys` / `.get` of undefined (2:9609, 2:3816) | **Fixed.** Class statics were not inherited (`class B extends A` could not read A's statics), so Lit's `this.constructor.elementProperties` was undefined. With that fixed, MDN's next failure was the module's top-level `await`, which leaked an internal suspend object. That is fixed too. Live MDN now renders offline with 0 script errors (before: 30). |
| 6 | Bing: `_w.BM` / `sj_be` script order | **Not reproducible.** None of five current bing.com variants (5 user agents) contains the device's `VuUi…js` bundle or `_w.BM`. All five run in Nova offline with 0 script errors, and `sj_be`, `_w`, `sj_evt` and `_G` are defined. They stay clean with delayed script loads (400 ms, and 1,200 ms for the main bundle), so script order holds. Needs a recheck on the Pad. |

## Root Causes

### 1. `\r` inside a tag was not whitespace (CRLF pages and checkouts mis-parsed)
**File:** `src/browser/rendering/html5-tokenizer.ts`
**Problem:** The spec's input-stream preprocessing turns CRLF and lone CR into LF before tokenizing, and the tokenizer's states check only `\t \n \f space`. Nova skipped the preprocessing. So `<link\r\n rel=…/>` was misread, and every following `<link>` nested inside the previous one. MDN's `<header>` (with `mdn-toggle-sidebar`) ended up inside `<head>` and got no layout box, so the test failed with "reading 'height'" of null.

The test passed on 12-01 because that session's copy of `tests/fixtures/mdn-html-2026/index.html` had LF line endings. This machine has `core.autocrlf=true` and the repo has no `.gitattributes`, so a fresh checkout or worktree gets CRLF (`git ls-files --eol` → `i/lf w/crlf`). Bisecting with `src` from each commit back to e65007e^ failed every time: no source commit caused it.

**Fix:**
```ts
tokenize(input: string): Token[] {
  this.input = input.replace(/\r\n?/g, '\n');
```

### 2. Class statics were not inherited (MDN's Lit components)
**Files:** `src/browser/js/values.ts`, `interpreter.ts`, `dom-bindings.ts`, `index.ts`
**Problem:** A class object's `prototype` field is its instances' prototype, so member lookups on a class walked the instance chain and never the parent class. So:
- `class B extends A {}` with `A.m = …`, `static m`, a static method or a static getter: `B.m` was undefined.
- `Object.getPrototypeOf(B)` returned `B.prototype` instead of A.

Lit's `ReactiveElement` keeps `elementProperties` (assigned on the base class) and `__attributeToPropertyMap` this way. Every MDN component constructor therefore threw "reading 'keys'" (`this.constructor.elementProperties.keys()`), and attribute changes threw "reading 'get'". `customElements.define` also read `observedAttributes` (Lit's static getter on the base) through the same lookup, so `finalize()` never ran. `super.x` in a static method resolved against the parent's *instance* prototype ("super.f is not a function").

**Fix:**
- `classParent(cls)` (the `extends` target) and `inheritedStatic(cls, key)` (walks the parent classes' own members).
- These are used in `evalMember`, in `getPropertyValue` (method calls), in `lookupMember` (`observedAttributes`, `customElements`) and in `Object.getPrototypeOf`. Getters get the original class as `this`.
- Static methods and static field initializers get their own scope, where `super` is the parent class.

### 3. Module top-level `await` escaped as a raw suspend signal
**Files:** `src/browser/js/interpreter.ts`, `modules.ts`, `src/browser/engine/page-renderer.ts`
**Problem:** `evaluateModule` ran statements with the non-resumable executor. MDN's webpack async entry ends with `var s = e(e.s = 33779); await s;`, so the await threw the interpreter's internal `{type, promise, continuation}` object. The page reported "Error executing module script: [object Object]".
**Fix:**
- A module body with a top-level await runs through the resumable executor that async functions already use (`runModuleAsync`). The rest of the body resumes when the awaited value settles; `export const x = await …` works.
- `evaluateModule` returns a promise for such a body, and the loader keeps it as `rec.done`.
- `runScript` does not wait for it: as in browsers, the page goes on. A later rejection goes to a new `onLateError` callback, which the page renderer logs like any other module error.
- `import()` waits for the module to finish.
- An early version awaited the promise in `runScript`, and the MDN render hung on a promise that never settles offline. That is why it is non-blocking.
- Marked `ponytail:`: a module importing one with top-level await does not wait for it; `export default await …` is not resumable.

## Not Fixed
- **Pad items 1, 3, 4, 7** (reader mode, `mem-same-tab.mjs`, script-error counts, CNN/GitHub/BBC timings): no device was attached (`adb devices` was empty).
- **Bing (item 6):** not reproducible, see the summary. One harness note: a `PageRenderer` without a `NavigationController` has no `location`, which gives false Bing errors ("reading 'pathname'" / "reading 'hostname'"). Those are not app bugs: with the controller wired, as in the app, they are gone.

## Files Modified
| File | Change |
|------|--------|
| `src/browser/rendering/html5-tokenizer.ts` | CRLF / CR → LF before tokenizing |
| `src/browser/js/values.ts` | `classParent`, `inheritedStatic` |
| `src/browser/js/interpreter.ts` | inherited statics in `evalMember` / `getPropertyValue`; static `super` scope; `evaluateModule` returns a promise for top-level await; `runModuleAsync` |
| `src/browser/js/dom-bindings.ts` | `lookupMember` reads inherited statics (`observedAttributes`) |
| `src/browser/js/index.ts` | `Object.getPrototypeOf(class)` is the parent class |
| `src/browser/js/modules.ts` | `ModuleRecord.done`; `fail()` helper; `runScript(…, onLateError)`; `import()` waits for top-level await |
| `src/browser/engine/page-renderer.ts` | module scripts (parsed and inserted) report late errors |
| `tests/html-parser.test.ts` | CRLF / CR inside tags |
| `tests/es-modules-225.test.ts` | top-level await: resumes, script does not wait, `import()` waits, late error reported |

## Files Created
| File | Purpose |
|------|--------|
| `tests/class-statics-lit-232.test.ts` | inherited statics + `getPrototypeOf`; static/instance `super`; Lit `ReactiveElement` pattern through `customElements` (3 tests) |
| `doc/2026-12-05-nova-todo-sweep-crlf-statics-tla.md` | This change log |

## Test Results
```
npx vitest run tests/mdn-icons-percent-heights-183.test.ts   → before: 1 failed | 10 passed; after: 11 passed
npx vitest run tests/html-parser.test.ts                     → 47 passed
npx vitest run tests/class-statics-lit-232.test.ts           → 3 passed
npx vitest run tests/es-modules-225.test.ts                  → 16 passed
New tests with their source reverted (git diff saved, checkout, re-apply):
  CRLF + class statics → 4 failed; top-level await → 2 failed
npx tsc --noEmit -p .  → only the 19 known src/browser/service-worker 'idb' errors (unchanged)
npx vitest run         → Test Files 377 passed (377); Tests 11549 passed (11549); 362 s
                         (base 6ca8fe8 had 1 failed | 11541 passed: the CRLF fixture test)
analytics.html         → DOCS 474 entries, 0 duplicates, matches doc/*.md both ways; inline scripts pass node --check;
                         headless Chromium: KPIs 474 / 80,050 / 1,201 / 3,031, new row shown, 0 console errors
```

## Verification Steps
Live pages were fetched with an Android WebView user agent and rendered offline in Node through `PageRenderer` + `NavigationController`, using real scripts. The scratch harness was not committed.

| Page | Before | After |
|------|--------|-------|
| developer.mozilla.org/en-US/docs/Web/HTML (28 scripts) | 29× `Error constructing <mdn-…>: reading 'keys' (2:9609)`, 1× `reading 'get' (2:3816)`; then `[object Object]` (top-level await) | 0 errors |
| bing.com, 5 variants (WebView, Android Chrome, plain Nova, desktop UAs) | n/a (device bundle no longer served) | 0 errors; `sj_be`/`_w`/`sj_evt`/`_G` defined; also with 400/1,200 ms script delays |

MDN's "before" positions match the device's (2:9609, 2:3816). A 5 s "Script execution timed out" seen once on MDN came from my harness: a cold cache spent the budget on `curl`. A warm-cache rerun at the default budget was clean.
