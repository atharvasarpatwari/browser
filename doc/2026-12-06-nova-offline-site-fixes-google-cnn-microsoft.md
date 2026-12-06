# Offline Site Sweep: Google, CNN, Microsoft Script Errors Fixed (Destructuring Assignment, CSS, element.attributes, Stale querySelector, …); BBC Needs Proxy

**Date:** 2026-12-06
**Session:** "next" after the 12-05 to-do sweep: render live sites offline through Nova with their real scripts and fix the engine gaps they hit
**Status:** Completed (Google, CNN: 0 script errors; Microsoft: jQuery 1.9.1 loads, its one remaining error is a server error page; BBC: needs `Proxy`, not done)

---

## Summary
Four home pages were fetched with an Android WebView user agent. Each was rendered offline in Node through `PageRenderer` + `NavigationController`, running the page's real scripts. The script errors came from eight engine gaps, all now fixed:

| Page | Before | After |
|------|--------|-------|
| google.com | "reading 'values'" (xjs 331:47), then "reading 'supports'" | **0 errors** |
| edition.cnn.com | OneTrust stub: "reading 'hasAttribute'" of null; consent manager: "t.removeEventListener is not a function" | **0 errors**. The consent stub now goes on to load its SDK (5 scripts fetched, before: 2). |
| microsoft.com/en-us | jQuery 1.9.1: "reading 'onsubmit'" of undefined → "$ is not a function"; `script.jsx` parse error | **jQuery 1.9.1 loads**. Left: `script.jsx`, which the server answered with an HTML error page (any browser fails to parse that). |
| bbc.com | Piano: "Load full version of piano SDK" | Unchanged. Nova has no `Proxy`; see Not Fixed. |

This work sits on top of the uncommitted 12-05 changes on the same branch (`claude/todo-fixes`; see `2026-12-05-nova-todo-sweep-crlf-statics-tla.md`).

## Root Causes

### 1. Destructuring assignment assigned nothing (Google)
**File:** `src/browser/js/interpreter.ts`
**Problem:** Line 830 of xjs runs `({g:_.ei,h:_.Gta,e:_.Hta}=_.zta("__gr",()=>({g:new Map,h:{},e:new Set})));`.

The parser keeps the left side of `=` as an object or array literal. `evalAssignment` handled only names and members, and for any other left side it returned the right-hand value without assigning. So `_.ei` stayed undefined, and `_.ei.values()` threw. None of these forms assigned anything:
- `({a: o.x} = v)`
- `[o.x, o.y] = v`
- `({x, y} = v)`
- defaults
- rest

**Fix:** a new `assignTarget(target, value, env)`:

| Target | Handling |
|--------|----------|
| Object literal | Each key is read through the member path, so getters, the prototype chain, host objects and strings work. Reading from null or undefined throws. |
| Array literal | Takes the values of any iterable. |
| `= default` | Used when the value is `undefined`. |
| `...rest` | For objects: an object spread minus the named keys. For arrays: the remaining items. |
| Nested patterns | Handled recursively. |
| Names and members | Go through the existing `=` path (setters, array `length`, typed arrays). |

The expression's value is the right-hand side. After an `await`, the resumable executor swaps the awaited value in and runs the same code.
```ts
if (expr.left.type === 'ObjectExpression' || expr.left.type === 'ArrayExpression') {
  this.assignTarget(expr.left, right, env);
  return right;
}
```

### 2. A pattern or member target in a `for` head did not parse
**Files:** `src/browser/js/parser.ts`, `interpreter.ts`, `ast.ts`, `bytecode-compiler.ts`
**Problem:** A `for` head accepted only a declaration or a bare name. Anything else failed with "Expected Semicolon, got Of":
- `for ([k, v] of m)`
- `for ({a: o.k} of xs)`
- `for (o.k of xs)`
- `for (o.k in obj)`

`bindLoopTarget` also had a `ponytail:` note saying member targets were not bound.
**Fix:**
- In the `for (;;)` path, an expression followed by `of` becomes a for-of with that target. An `x in obj` binary followed by `)` becomes a for-in.
- `bindLoopTarget` assigns through `assignTarget`, and the note is removed.
- `{ x = 1 }` shorthand defaults now parse in object literals.
- The `ForIn`/`ForOf` `left` type was widened. The opt-in bytecode compiler only got a cast; it already assumed a name.

### 3. No `CSS` global (Google)
**Files:** `src/browser/js/index.ts`, `src/browser/rendering/css-parser.ts`
**Problem:** xjs feature-tests scroll timelines with `CSS.supports(...)`, which threw "reading 'supports'" of undefined.
**Fix:** `window.CSS` now has two methods:
- **`supports`**: one or two arguments, backed by `evaluateSupportsCondition`, the evaluator stylesheet `@supports` already uses.
- **`escape`**: the selector serializer's `escapeIdent`, now exported. Without `escape`, pages that check `window.CSS` and then call `CSS.escape` would break.

### 4. `element.attributes` was undefined (Microsoft, jQuery 1.9.1)
**File:** `src/browser/js/dom-bindings.ts`
**Problem:** jQuery 1.9.1's support test runs `t[f+"Bubbles"] = c in window || d.attributes[c].expando === !1`. With no `attributes`, jQuery's setup threw "reading 'onsubmit'" of undefined, `$` was never defined, and every jQuery-dependent script on the page failed with it.
**Fix:** an `attributes` getter in `defineTreeApis`, next to `children` and `childNodes`. It returns a NamedNodeMap-like array with:
- Attr objects (`name`, `value`, `localName`, `nodeName`, `nodeValue`, `specified`, `ownerElement`)
- access by name, case-insensitive `getNamedItem`, and `item`
- `length` and iteration

Marked `ponytail:`. It is a snapshot taken at each read, and writes to `Attr.value` do not reach the element.

### 5. Window had no `on*` handler properties
**File:** `src/browser/js/index.ts`
**Problem:** `'onsubmit' in window`, `'onload' in window` and `'onhashchange' in window` were all false. Pages feature-detect with `in`. jQuery then falls back to reading the `on*` attribute it just set. Nova's `setAttribute` drops `on*` attributes (a security policy, unchanged here), so that fallback read `undefined` too.
**Fix:** window now has the GlobalEventHandlers and WindowEventHandlers properties, set to `null`.
- They are plain data properties, which is how dispatch already reads `on<type>`.
- Existing ones are kept.
- Touch handlers are left out, so `'ontouchstart' in window` (the usual touch-device test) does not change.
- `focusin` and `focusout` are included although Chrome's window lacks them. Nova fires them natively (`el.focus()`) and strips `on*` attributes, so jQuery 1.9–1.12 then uses native focusin instead of crashing on `div.attributes.onfocusin.expando`.

### 6. An empty `;` body was `null` (Microsoft, jQuery 1.9.1's `isPlainObject`)
**File:** `src/browser/js/parser.ts`
**Problem:** `parseStatement()` returns `null` for `;`, and the 11 body positions used `parseStatement()!`. So all of these crashed the interpreter with "reading 'loc'" or "reading 'type'" of null:
- `var r; for (r in e); return …`
- `for (x of xs);`
- `if (x);`
- `label: ;`

**Fix:** `parseBody()` returns `parseStatement() ?? { type: 'EmptyStatement' }`, which `exec` already handles. It is used for every loop, `if`, `with` and label body.

### 7. querySelector used a stale selector tree (CNN, OneTrust)
**File:** `src/browser/rendering/dom-tree.ts`
**Problem:** The selector engine walks `SelectableDomNode` adapters. These are cached per element, and each resolved its `parent` and `children` once and kept them. After any query had walked `<head>`, a script added there later was invisible to `querySelector`, `querySelectorAll` and `closest`, and removed nodes could still match.

CNN inserts OneTrust's `otSDKStub.js` into `<head>`. The stub runs `document.querySelector("script[src*='otSDKStub']")` to find its own tag and got `null`, although `document.currentScript` was that very element with `parentNode` HEAD.
**Fix:**
- `parent` is read live.
- `children` is re-read when the element's array was replaced (`el.children = […]` in `textContent`/`innerHTML`), or when `record()` reports a `childList` change for that element (insert, append, remove).
- Only the changed parent's list is rebuilt; the adapters stay cached.
```ts
if (change?.type === 'childList') this.selectableCache.get(change.target as DomElement)?.childrenChanged();
```

### 8. `document.removeEventListener` was missing; `{capture: true}` was ignored on removal (CNN)
**File:** `src/browser/js/dom-bindings.ts`
**Problem:** The document had `addEventListener` and `dispatchEvent` but no `removeEventListener`. CNN's consent manager (`t.removeEventListener("readystatechange", s, !1)` with `t` the document) threw. The element version read only a boolean third argument, so `removeEventListener(t, f, {capture: true})` left the listener in place.
**Fix:** a shared `removeDomListener(node, args)` that uses `listenerOptions` (boolean or `{capture}`), for both the document and elements.

## Not Fixed / Notes
- **BBC.** Piano's SDK checks for `Proxy`, `Promise`, `Object.assign`, `Array.prototype.includes` and `Element.prototype.closest`. When a check fails, it injects its ES5 build and throws "Load full version of piano SDK" on purpose. Nova fails two checks:
  - There is no `Proxy` at all (`typeof Proxy` is `"undefined"`).
  - `Element.prototype` has no DOM methods; they live on each element wrapper.

  Both are larger changes: Proxy traps in every property path, and prototype-level DOM methods. They are proposed as a follow-up.
- **Microsoft `script.jsx`.** The server returned an HTML error page for it, so the parse error ("Expected LBrace, got Equal") is expected.
- **Performance warnings.**
  - Google: "Page script budget (3000 ms) used up; skipped 1 script(s)".
  - CNN: its 2.4 MB inline script takes about 1.4 s.
- **Exceptions pages catch themselves.** Three exceptions on CNN were not investigated:
  - Optimizely's circular module require (`e(3759).get`)
  - two minified `t(...)` calls
- **`on*` attribute sanitizer.** It is unchanged: `setAttribute('onclick', …)`, `innerHTML` and the mutation observer still drop `on*` attributes. Browsers with CSP keep the attribute and only skip running it. Changing this is a security decision, so it was left alone.
- **Destructuring evaluation order.** For a member target such as `({a: f().x} = v)`, the target's object is evaluated after the value is read; the spec evaluates it before.

## Files Modified
| File | Change |
|------|--------|
| `src/browser/js/interpreter.ts` | `assignTarget`. `evalAssignment` destructures object/array-literal targets. `bindLoopTarget` uses `assignTarget`. |
| `src/browser/js/parser.ts` | `for (<target> of/in …)` heads; `{x = 1}` shorthand defaults; `parseBody()` (`;` → EmptyStatement) |
| `src/browser/js/ast.ts` | `ForInStatement` / `ForOfStatement` `left` may be any target expression |
| `src/browser/js/bytecode-compiler.ts` | Cast for the widened `left` (behaviour unchanged) |
| `src/browser/js/index.ts` | `CSS.supports` / `CSS.escape`; window `on*` handler properties |
| `src/browser/js/dom-bindings.ts` | `element.attributes`; `document.removeEventListener`; `removeDomListener` (honours `{capture}`) |
| `src/browser/rendering/dom-tree.ts` | `SelectableDomNode`: live `parent`, children re-read after child-list changes |
| `src/browser/rendering/css-parser.ts` | Export `escapeIdent` |

## Files Created
| File | Purpose |
|------|--------|
| `tests/offline-site-fixes-233.test.ts` | 10 tests: destructuring assignment (4), `CSS` (1), jQuery 1.x support checks (2), empty bodies (1), querySelector after DOM changes (1), `removeEventListener` (1) |
| `doc/2026-12-06-nova-offline-site-fixes-google-cnn-microsoft.md` | This change log |

## Test Results
```
npx vitest run tests/offline-site-fixes-233.test.ts  → 10 passed
  Same tests on HEAD's src (all 12 modified src files backed up with tar, git checkout, run, untar;
  `git diff -- src` byte-identical before/after)                     → 10 failed
npx tsc --noEmit -p .  → only the 19 known src/browser/service-worker 'idb' errors (unchanged)
npx vitest run         → Test Files 378 passed (378); Tests 11559 passed (11559); 292 s
                         (12-05: 377 files / 11549 tests; +1 file / +10 tests)
analytics.html         → DOCS 475 entries, 0 duplicates, matches doc/*.md both ways; inline scripts pass node --check;
                         fallbacks synced: 475 docs / 100 days / 80,060 tests / 1,209 root causes / 3,041 files
```
Probes run during the session and then deleted:
- `CSS.supports`: grid, flex, sticky and the `and`/`not` form were true; `animation-timeline: scroll()`, `-webkit-touch-callout: none` and `view-timeline: --foo` were false.
- jQuery 1.9.1 loaded directly with `runJS` printed `function 1.9.1`. Before: "reading 'onsubmit'", then "reading 'loc'".
- Empty bodies: eight forms, including `if (1);` and `while`, gave the expected values.

## Verification Steps
**Setup.** Each page was fetched with curl using an Android WebView user agent and cached. It was then rendered offline through `PageRenderer` + `NavigationController` with its real scripts, using a scratch vitest harness that was not committed. Each site ran once to warm the cache and again to measure. The final runs below are with all fixes in and no full suite running in parallel.

| Page (scripts fetched) | First run | Final run |
|------------------------|-----------|-----------|
| google.com (2) | "reading 'values'" (xjs). After fix 1: "reading 'supports'" | 0 errors; warning: script budget 3000 ms, 1 script skipped |
| edition.cnn.com (2 → 5) | OneTrust "reading 'hasAttribute'" of null; "t.removeEventListener is not a function" | 0 errors; warning: 2.4 MB inline script 1.3 s |
| microsoft.com/en-us (4) | `script.jsx` parse error; jQuery "reading 'onsubmit'"; "$ is not a function". After fixes 4–5: jQuery "reading 'loc'" | `script.jsx` parse error only (HTML error page) |
| bbc.com (61) | Piano "Load full version of piano SDK" | Same (needs `Proxy`); no new errors |

**How each error was traced:**
- **CNN OneTrust.** The harness served a one-line probe in place of `otSDKStub.js`. At that moment, `document.currentScript` was the stub's own element (in HEAD, with the right `src`), yet `querySelector("script[src*='otSDKStub']")` was false and `head.querySelectorAll('script[src]')` listed only the older script. That pointed at the cached selector tree.
- **CNN consent.** A temporary log at the "is not a function" throw printed the call's own location (line 29, col 5211) and the receiver, `#document`, whose keys had no `removeEventListener`. The log was removed afterwards.
