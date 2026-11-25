# DOM and Web APIs GitHub's Module Bundle Needed: ownerDocument, document.nodeType, customElements, reportError, CSSStyleSheet

**Date:** 2026-11-25
**Session:** "next": follow GitHub's now-running module bundle (2026-11-24 ES modules) through its next failures
**Status:** Completed (GitHub's chain stops next at custom-element construction, recorded below)

---

## Summary
With ES modules working, GitHub's `core` bundle runs far enough to hit missing DOM and Web APIs, one at a time. Each was traced with an offline render of github.com (Node, real HTML and scripts, now with a real `NavigationController`, so `location` exists). This round adds:
- `ownerDocument` on every node;
- `document.nodeType`/`nodeName`, `document.ownerDocument` and `document.defaultView`;
- class-based `customElements.define` and a real `whenDefined()` promise;
- `reportError`;
- constructable `CSSStyleSheet` and `document.adoptedStyleSheets`.

It also stops module errors from repeating their position once per importer.

## Root Causes

### 1. `customElements.define(name, class)` threw
**File:** `src/browser/js/web-apis.ts`
**Problem:** `define` accepted only Nova's native `'function'` objects, so a `class` (what every component library passes) threw "Custom element constructor must be a function". `whenDefined()` returned an object with no `then`.
**Fix:** classes and closures are accepted, and a name can be defined only once. `whenDefined()` returns a real promise that settles when the name is defined; it gets the event loop through `bindWebAPIs(env, doc, eventLoop)`.

### 2. No `ownerDocument` on any node; `document` had no `defaultView`
**Files:** `src/browser/js/dom-bindings.ts`, `src/browser/js/index.ts`
**Problem:** `node.ownerDocument` was undefined on elements and text nodes, and `document.defaultView` was undefined. React, Turbo and most libraries read them.
**Fix:**
- Elements and text nodes get `ownerDocument`: the document the tree places them in. A node not inserted yet, or one from another tree, gets the page's document.
- `document.ownerDocument` is null.
- `document.defaultView` is `window`.

### 3. `document.nodeType` / `nodeName` missing
**File:** `src/browser/js/dom-bindings.ts`
**Problem:** GitHub's selector-observer does `this.ownerDocument = 9===e.nodeType ? e : e.ownerDocument`. With no `nodeType` it took `document.ownerDocument` (null) and failed on `.readyState`.
**Fix:** `document.nodeType` is 9 and `nodeName` is `#document`.

### 4. `reportError` missing
**File:** `src/browser/js/index.ts`
**Problem:** GitHub's catch blocks call `reportError(e)`. The call itself threw "reportError is not a function" and stopped the bundle, hiding the real error.
**Fix:** `reportError` logs to the DevTools console and the engine log, and does not throw. The error it then surfaced was #5.

### 5. `new CSSStyleSheet()` not a constructor
**File:** `src/browser/js/index.ts`
**Problem:** web components build their styles with constructable stylesheets.
**Fix:** `CSSStyleSheet` supports `replaceSync`, `replace` (a promise), `insertRule`, `deleteRule` and `cssRules`, and `document.adoptedStyleSheets` is an array. *ponytail:* the rules are stored, not yet applied to rendering.

### 6. Module errors repeated their position
**Files:** `src/browser/js/modules.ts`, `src/browser/engine/page-renderer.ts`
**Problem:** the same error object is re-thrown by every module that imports the failed one, and each appended "(at line …, running …)" again.
**Fix:** the position is added once.

## Next Root Cause (not fixed: a feature)
**Custom elements are never constructed.** `document.createElement("turbo-frame")` returns a plain element. The registered class constructor (`class FrameElement extends HTMLElement { constructor(){ super(); this.delegate = … } }`) never runs, and parsed elements are never upgraded either. Turbo's `createElement("turbo-frame").delegate` is undefined, so GitHub's `core` stops at "reading 'requestErrored'" of null. Supporting this needs element construction through the class (`super()` returning the element wrapper), upgrade of existing elements on `define`, and the `connectedCallback` and `attributeChangedCallback` lifecycle.

Also open from this run:
- "MutationObserver callback failed: Cannot access 't' before initialization" on GitHub (probably a knock-on effect of the failure above).
- **Apple:** `s is not a function` and "reading 'href'". The engine's error position does not say which file a function was defined in, and several of Apple's scripts have code at that column, so the failing script is not identified yet.

## Files Modified
| File | Change |
|---|---|
| `src/browser/js/web-apis.ts` | customElements: classes accepted, single definition, real `whenDefined` promise; `bindWebAPIs` takes the event loop |
| `src/browser/js/dom-bindings.ts` | `ownerDocument` on elements and text nodes; `document.nodeType`, `nodeName` and `ownerDocument` |
| `src/browser/js/index.ts` | `document.defaultView`, `document.adoptedStyleSheets`, `CSSStyleSheet`, `reportError`; event loop passed to `bindWebAPIs` |
| `src/browser/js/modules.ts`, `src/browser/engine/page-renderer.ts` | module error position added once |
| `tests/page-apis-225.test.ts` | +3 tests (customElements, ownerDocument/defaultView/nodeType, CSSStyleSheet/adoptedStyleSheets/reportError) |

## Test Results
```
npx vitest run tests/page-apis-225.test.ts → 8 passed
npx tsc --noEmit -p .  → exit 0
npx vitest run         → 373 files, 11,678 tests passed
npx playwright test --config=playwright-electron.config.cjs --grep-invert "<3 clipboard tests>" → 18 passed
  (the OS clipboard is still locked on this machine: Set-Clipboard fails, so the 3 clipboard tests cannot pass)
Offline render of github.com: core gets past customElements, ownerDocument, nodeType, reportError and CSSStyleSheet,
  then stops at custom-element construction (above)
```
No Android device was attached.
