# Custom Elements, Reflect.construct, attachShadow, Loop-Scope TDZ Fix: GitHub's Core Bundle Runs

**Date:** 2026-11-25
**Session:** "next": custom elements (the root cause recorded in 2026-11-25-nova-dom-apis-for-github-bundle.md), then GitHub's following failures
**Status:** Completed (GitHub's `core` and `marketing-essentials` bundles run without errors offline; `landing-pages` has one left)

---

## Summary
Custom elements are now built from their class:
- `createElement` constructs a defined name, and `define()` upgrades matching elements already in the page;
- elements inserted later (`innerHTML`, `appendChild`) are upgraded;
- `connectedCallback`, `disconnectedCallback` and `attributeChangedCallback` (with `observedAttributes`) run.

Bringing GitHub's bundle through also needed:
- `Reflect.construct`, for GitHub's custom-elements native shim and Babel subclasses;
- `attachShadow` and `attachInternals` on the Element prototypes, for GitHub's command polyfill;
- `document.domain` / `URL` / `documentURI` and `document.location`;
- error objects that carry where they were first thrown.

It also fixed a real scoping bug: a `for (const e of …)` loop put an outer `e` in its dead zone. With these, GitHub's `core` and `marketing-essentials` bundles run with no errors in the offline render. Before this session, `core` stopped at its first custom element.

## Root Causes

### 1. Custom elements were never constructed (the recorded root cause)
**Files:** `src/browser/js/dom-bindings.ts`, `web-apis.ts`, `index.ts`, `interpreter.ts`, `values.ts`
**Problem:** `customElements.define` only stored the class. `document.createElement("turbo-frame").delegate` was undefined because Turbo's constructor never ran, and no component's callbacks ever fired.
**Fix:**
- `Interpreter.construct(ctor, args)` is split out of `evalNew` and exposed to host code as `constructJS` (through the global caller).
- While an element is being constructed, `HTMLElement`'s native constructor returns that element's wrapper. `super()` then adopts its DOM properties onto the instance, and the element's JS object becomes the instance.
- `define()` upgrades existing elements and connects them if they are in the document.
- A per-page DomTree listener upgrades inserted elements and runs connected, disconnected and attributeChanged callbacks. It is removed with the page.

### 2. `Reflect.construct` missing
**File:** `src/browser/js/index.ts`
**Problem:** GitHub loads the custom-elements "native shim", which replaces `HTMLElement` with `function(){ return Reflect.construct(HTMLElement, [], this.constructor) }`. It failed with "Reflect.construct is not a function". It had been left out on purpose, so Babel classes would take their fallback path.
**Fix:** `Reflect.construct(target, args, newTarget)` builds through the interpreter and gives the result `newTarget.prototype`. Babel's `_isNativeReflectConstruct` + `_createSuper` path is tested. The baseline test that expected it to be absent now expects a function.

### 3. `attachShadow` / `attachInternals` missing from the prototypes
**File:** `src/browser/js/dom-bindings.ts`
**Problem:** GitHub's command/invoker polyfill saves `HTMLElement.prototype.attachShadow` and calls `i.call(this, …)`. It was undefined, so every component that attached a shadow root failed with "reading 'call'".
**Fix:** `Element.prototype.attachShadow` returns a fragment-backed root with `host`, `mode`, `nodeType` 11 and `adoptedStyleSheets`, and sets `shadowRoot` when the mode is open. `HTMLElement.prototype.attachInternals` returns a form-internals stub. *ponytail:* the shadow tree is scriptable but not rendered; the light DOM shows instead.

### 4. A loop head's `let`/`const` shadowed an outer name early
**File:** `src/browser/js/interpreter.ts` (`hoistLetConst`)
**Problem:** a block's hoisting also declared the variables of `for`, `for-in` and `for-of` heads in the enclosing scope, in their dead zone. So `function(e){ e.a; for (const e of …) … }` threw "Cannot access 'e' before initialization" on the parameter. GitHub's `core` and its MutationObserver callbacks failed this way.
**Fix:** loop-head bindings are no longer hoisted into the enclosing scope; the loop has its own scope.

### 5. `document.domain`, `document.URL`, `document.documentURI`, `document.location` missing
**Files:** `src/browser/js/dom-bindings.ts`, `index.ts`
**Problem:** GitHub's cookie helper threw "Unable to get document domain". Its marketing script read `document.location.search`.
**Fix:** these are derived from the page address; `document.location` is the same object as `window.location`.

### 6. Errors reported the re-throw's position
**Files:** `src/browser/js/interpreter.ts`, `modules.ts`, `dom-bindings.ts`
**Problem:** webpack's `require` catches and re-throws, so errors were reported at the runtime's `throw`.
**Fix:**
- Host errors converted to page Error objects get `lineNumber` / `columnNumber` (as in Firefox), and the module loader reports that position.
- Custom-element construction and callback errors also report a position.

## Still Open
- **GitHub `landing-pages`:** "e is not a function". Positions are per statement and do not name the file a function was defined in, so the source is ambiguous between chunks. The next diagnostic step is to record each function's source file.
- **Apple:** `s is not a function` (main.built.js) and "reading 'href'" (gallery), the same diagnostic limit.
- **Shadow trees** are not rendered, and **adoptedStyleSheets** are not applied.

## Files Modified
| File | Change |
|---|---|
| `src/browser/js/dom-bindings.ts` | custom-element registry, construction, upgrade and reactions; `attachShadow`/`attachInternals`; `document.domain`/`URL`/`documentURI`; error positions |
| `src/browser/js/web-apis.ts` | `define` registers and upgrades |
| `src/browser/js/index.ts` | `HTMLElement` and other interface constructors hand over the pending element; `Reflect.construct`; reactions installed per page; `document.location` |
| `src/browser/js/interpreter.ts` | public `construct()`; error objects get `lineNumber`/`columnNumber`; loop-head hoisting removed |
| `src/browser/js/values.ts` | `constructJS`; `JSFunctionCaller.construct` |
| `src/browser/js/modules.ts` | reports the first-thrown position |
| `tests/web-api-baseline.test.ts` | `Reflect.construct` now exists |
| `tests/page-apis-225.test.ts` | `document.domain` |

## Files Created
| File | Purpose |
|---|---|
| `tests/custom-elements-226.test.ts` | 7 tests: `createElement` constructs (Turbo's delegate pattern); upgrade on define with attributeChanged and connected; inserted elements upgraded and removal disconnects; the native shim plus wrapped `attachShadow`; `Reflect.construct`; loop-head scoping; Babel `_createSuper` |

## Test Results
```
npx vitest run tests/custom-elements-226.test.ts → 7 passed
npx tsc --noEmit -p .  → exit 0
npx vitest run         → 374 files, 11,686 tests passed
npx playwright test --config=playwright-electron.config.cjs → 21 passed (the OS clipboard is free again: 18 + 3 clipboard tests)
Offline render of github.com (Node, real scripts, NavigationController):
  start of session: core stopped at createElement("turbo-frame").delegate
  now: core and marketing-essentials run with no errors; 26 custom-element tags; landing-pages "e is not a function"
```
No Android device was attached.
