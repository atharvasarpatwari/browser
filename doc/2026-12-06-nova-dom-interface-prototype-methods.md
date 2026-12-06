# DOM Methods on the Interface Prototypes (Element.prototype.closest for bbc.com's Piano SDK)

**Date:** 2026-12-06
**Session:** Expose element methods on Nova's DOM interface prototypes so feature checks and `.call` / `.apply` work
**Status:** Completed

---

## Summary

`Element.prototype`, `HTMLElement.prototype` and `Node.prototype` owned only `attachShadow` / `attachInternals` and `constructor`: every DOM method lived on each element's wrapper. So `if (!Element.prototype.closest)` failed (bbc.com's Piano SDK, `cdn.tinypass.com/api/tinypass.min.js`, then refuses to run) and `Element.prototype.matches.call(el, sel)` threw. The interface prototypes now carry the methods; each one calls the receiver's own method, so elements, polyfills on the prototypes and `instanceof` behave as before. `document.contains` was added alongside, since `Node.prototype.contains` now makes it look available.

## Root Causes

### 1. Element methods existed only on each wrapper

**File:** `src/browser/js/dom-bindings.ts`

**Problem:** `wrapElement`, `defineTreeApis` and `defineElementExtras` define every method (`closest`, `matches`, `getAttribute`, `querySelector`, `addEventListener`, `remove`, `append`, `contains` …) as an own property of the element's wrapper: a closure over its `DomElement` and `DomTree`. The interface prototypes from `interfacePrototype()` (made for `instanceof` and polyfills) had none of them, so feature checks on the prototypes failed and `Element.prototype.x.call(...)` was `undefined.call`.

**Fix:** a table of the interfaces' methods, and `interfacePrototype()` installs one native method per name when it creates the prototype. The method calls the receiver's own one; a receiver without it is an illegal invocation, as in browsers:

```ts
const INTERFACE_METHODS: Record<string, string[]> = {
  EventTarget: ['addEventListener', 'removeEventListener', 'dispatchEvent'],
  Node: ['appendChild', 'removeChild', 'insertBefore', 'replaceChild', 'cloneNode', 'contains', 'hasChildNodes', 'compareDocumentPosition', 'normalize'],
  Element: ['getAttribute', 'setAttribute', /* … */ 'closest', 'matches', 'querySelector', 'querySelectorAll', /* … */ 'remove', 'replaceWith'],
  HTMLElement: ['click', 'focus', 'blur'],
  CharacterData: ['remove'],
  HTMLFormElement: ['submit', 'requestSubmit', 'reset', ...VALIDITY],
  HTMLInputElement: VALIDITY, HTMLSelectElement: VALIDITY, HTMLTextAreaElement: VALIDITY, HTMLButtonElement: VALIDITY,
  HTMLCanvasElement: ['getContext', 'toDataURL', 'toBlob'],
  HTMLDialogElement: ['show', 'showModal', 'close'],
};
function interfaceMethod(name: string): JSFunction {
  const method: JSFunction = createNativeFunction(name, (self, args) => {
    const own = self && typeof self === 'object' ? (self as JSObject).properties?.get(name)?.value : undefined;
    if (!own || typeof own !== 'object' || (own as JSFunction).type !== 'closure' || own === method) {
      throw new TypeError(`Failed to execute '${name}': Illegal invocation`);
    }
    return callJSFunction(own as JSFunction, self, args);
  });
  return method;
}
// in interfacePrototype(), when the prototype is made:
for (const m of INTERFACE_METHODS[name] ?? []) proto.properties.set(m, { value: interfaceMethod(m), writable: true, enumerable: false, configurable: true });
```

Because they are installed when the prototype is made, they are in the shared-prototype snapshot every page takes (`snapshotSharedPrototypes`), so a page that replaces or deletes one gets it back when the page is disposed.

### 2. document.contains was missing

**File:** `src/browser/js/dom-bindings.ts` (`createDocumentBinding`)

**Problem:** with `Node.prototype.contains` defined, `document.contains` resolves to it, but the document has no own `contains`, so it would throw "Illegal invocation". Code such as `document.contains ? document.contains(el) : document.body.contains(el)` used to take the fallback and would now throw.

**Fix:** `document.contains(node)`: true for the document itself and for any node whose parent chain reaches it.

## Design Decisions

- **Delegate, don't move.** Each wrapper keeps its closures, and the prototype method calls them. Moving the methods off the instances would also have let prototype patches (zone.js, custom-element overrides of built-in names) take effect, but about ten internal call sites read methods as own properties (`obj.properties.get('dispatchEvent')` in `dom-bindings.ts`, `web-apis.ts`, `index.ts`), and polyfills assigned to the prototypes would start replacing the engine's methods. Not needed for this task.
- **Spec placement, limited to names every wrapper of that interface has.** Element-level names come from `wrapElement`; form, canvas, dialog and control methods are defined for every element of that tag. `DocumentFragment` and `Document` prototypes get none (the fragment and document objects keep their own).
- **Non-enumerable**, like the existing `attachShadow`, so `for…in` over an element does not list a name twice.

## Known Limits

- Elements keep their own methods, so a prototype patch of an existing name (zone.js wrapping `EventTarget.prototype.addEventListener`, a custom element class overriding `focus()`) still does not reach elements. `super.getAttribute(...)` from a custom element now works.
- Text nodes and the document inherit `Node` / `EventTarget` methods they do not implement (text: `addEventListener`, `appendChild`, `contains`, `cloneNode` …; document: `appendChild`, `cloneNode`, `hasChildNodes` …). Calling one throws "Illegal invocation" instead of "is not a function", but a check such as `if (textNode.addEventListener)` now passes.
- The prototype method calls the receiver's *current* own method: an instance override that calls the prototype's (`el.focus = function () { HTMLElement.prototype.focus.call(this) }`) recurses. Marked with a `ponytail:` comment; keep each wrapper's original methods if a page needs it.
- `el.closest === Element.prototype.closest` is false (true in browsers).

## Files Modified

| File | Change |
|------|--------|
| `src/browser/js/dom-bindings.ts` | `INTERFACE_METHODS` table and `interfaceMethod()`; `interfacePrototype()` installs them on each new prototype; `document.contains` |
| `tests/web-api-baseline.test.ts` | New block "DOM methods on the interface prototypes" (7 tests) next to the existing "DOM interfaces" block |
| `doc/README.md` | Index row |
| `doc/analytics.html` | DOCS entry; static fallback stats re-synced |

## Files Created

| File | Purpose |
|------|---------|
| `doc/2026-12-06-nova-dom-interface-prototype-methods.md` | This change log |

The tests went into an existing file: creating a new test file (`tests/dom-interface-prototypes-234.test.ts`) was refused by the Claude Code auto-mode permission check, and the user chose the existing file.

## Test Results

```
$ node E:/nova_1/node_modules/typescript/bin/tsc --noEmit -p .
19 errors, all in src/browser/service-worker (the known 'idb' ones); 0 elsewhere

$ node E:/nova_1/node_modules/vitest/vitest.mjs run tests/web-api-baseline.test.ts
 Test Files  1 passed (1)
      Tests  18 passed (18)        (11 existing + 7 new)

# Negative check: dom-bindings.ts reverted to HEAD (restored afterwards from a `git stash create` snapshot)
$ node E:/nova_1/node_modules/vitest/vitest.mjs run tests/web-api-baseline.test.ts tests/mdn-icons-percent-heights-183.test.ts
 Test Files  2 failed (2)
      Tests  8 failed | 21 passed (29)   (all 7 new tests fail; mdn-icons fails without the change too, see below)

# Full suite, first run (source change in, new tests not yet collected)
 Test Files  1 failed | 375 passed (376)
      Tests  1 failed | 11542 passed (11543)
 FAIL tests/mdn-icons-percent-heights-183.test.ts > … no ballooned header toggle
      TypeError: Cannot read properties of null (reading 'height')

# Full suite, final run (MDN fixture re-checked-out with LF line endings)
$ node E:/nova_1/node_modules/vitest/vitest.mjs run
 Test Files  376 passed (376)
      Tests  11550 passed (11550)       (11,543 before + 7 new)
   Duration  891.92s
```

The `mdn-icons-percent-heights-183` failure is not from this change: it fails the same way with `dom-bindings.ts` reverted. This machine has `core.autocrlf=true`, so the worktree checked `tests/fixtures/mdn-html-2026/` out with CRLF (`git ls-files --eol` → `i/lf w/crlf`), and this base has no CRLF normalization in the HTML tokenizer (`claude/todo-fixes` 8172e14 adds it). For the final run the fixture was re-checked-out as stored (`git -c core.autocrlf=false checkout`, after `touch` so git rewrites the files); no tracked content changed.

## Verification Steps

1. Before the tests existed as a file, the same checks ran inline (jiti, script on stdin): 21 of 21 passed: feature detection (17 prototype methods, the Piano SDK's check, guarded polyfills), `.call` / `.apply` on another node (element, node, event-target, `HTMLElement.click`, `CharacterData.remove`), illegal invocation for `{}` / `null` / a text node, polyfill assignments not breaking elements, prototypes restored when the page's env is disposed, `instanceof`, a custom element's `super.getAttribute`, `document.contains`.
2. `doc/analytics.html`: DOCS has 475 entries, one per `doc/*.md` (no duplicates, none missing); the static fallbacks match what the page computes (475 docs, 99 days, 80,072 tests, 1,201 root causes, 3,026 files); the 3 inline scripts parse; a headless Chromium load (Playwright) shows those KPIs, the new row, and 0 console or page errors.
3. `git merge-tree` against `claude/todo-fixes` (8172e14, which adds `element.attributes` in `defineTreeApis` and `document.removeEventListener`): `dom-bindings.ts` merges cleanly. `doc/README.md` and `doc/analytics.html` conflict, as they already do between `claude/ecstatic-fermi-f08bd5` and `claude/todo-fixes`.
