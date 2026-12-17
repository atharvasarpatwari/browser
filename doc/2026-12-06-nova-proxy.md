# Proxy in Nova's JS Interpreter: `new Proxy`, `Proxy.revocable`, 10 Traps

**Date:** 2026-12-06
**Session:** Implement the `Proxy` global, route its traps through the interpreter's own paths, make `Reflect` the traps' default
**Status:** Completed

---

## Summary

`typeof Proxy` was `"undefined"` in page scripts, so Piano's SDK on bbc.com refused to run ("Load full version of piano SDK"), and Vue 3, MobX and Immer could not start. Nova now has `new Proxy(target, handler)` and `Proxy.revocable`. The `get`, `set`, `has`, `deleteProperty`, `ownKeys`, `getOwnPropertyDescriptor`, `defineProperty`, `getPrototypeOf`, `apply` and `construct` traps go through the interpreter's own paths for reads, writes, `in`, `delete`, key listing, calls and `new`. `Reflect.get/set/has/deleteProperty/ownKeys` now do what the traps' default behaviour needs: receivers, inherited setters, array length, Object.prototype members and symbol keys.

Branch `claude/confident-raman-c768d6`, cut from `claude/ecstatic-fermi-f08bd5` (807077a).

## Design

- **A proxy is a marked object.** `createProxy` (values.ts) returns an object carrying `__proxy: { target, handler }`; `revoke()` nulls both. Its `type` mirrors the target's, so `Array.isArray(p)` and `Object.prototype.toString.call(p)` see an array.
- **Function proxies are native functions.** A callable target (closure, class, callable host object) gets a `createNativeFunction` proxy whose body asks the `apply` trap. Every call path reaches it: direct calls, method calls, `call`/`apply`/`bind`, `Reflect.apply`, and callbacks from built-ins (`[5].map(p)`). `typeof p` is `"function"`.
- **One trap lookup.** `proxyTrap(o, name)` walks nested proxies to the first one whose handler has the trap (looked up with `[[Get]]`, so inherited traps from a handler class work). It throws a TypeError on a revoked proxy. Without a trap, it returns the innermost target for the ordinary operation. Each routed path reads as "trap ? call it : do the ordinary thing on the target".
- **Paths without traps see the target.** Built-ins that read `properties` or `prototype` directly (Array.prototype methods, JSON.stringify, Object.assign/values/entries, object spread, iteration) get the target's map through accessors on the proxy. That is how a trapless proxy behaves. The data stays correct, but those paths don't fire traps (see Known gaps).

### Where each trap is asked

| Trap | Paths |
|------|-------|
| `get` | `p.k`, `p[k]`, `p?.k`, member calls, destructuring (`var {a} = p`), the read half of `p.k op= v` and `p.k++`, `Reflect.get` |
| `set` | `p.k = v`, `p.k op= v`, `p.k++` / `--`, `Reflect.set` |
| `has` | `k in p` (also when the proxy is on the object's prototype chain), `Reflect.has` |
| `deleteProperty` | `delete p.k`, `Reflect.deleteProperty` |
| `ownKeys` | `Object.keys`, `for…in`, `Object.getOwnPropertyNames`, `Reflect.ownKeys` |
| `getOwnPropertyDescriptor` | `Object.getOwnPropertyDescriptor`, `Reflect.getOwnPropertyDescriptor`, the enumerable filter of `Object.keys` / `for…in`, the receiver check of `[[Set]]` |
| `defineProperty` | `Object.defineProperty` (a falsish answer throws a TypeError), `Reflect.defineProperty`, and `p.k = v` when there is no `set` trap (§10.1.9.2) |
| `getPrototypeOf` | `Object.getPrototypeOf`, `Reflect.getPrototypeOf` |
| `apply` | every call of a function proxy |
| `construct` | `new p(…)` (new.target is the proxy; a non-object answer throws), `Reflect.construct` |

## Root Causes

### 1. No `Proxy` global
**Files:** `src/browser/js/values.ts`, `src/browser/js/index.ts`, `src/browser/js/interpreter.ts`
**Problem:** There was no Proxy at all. Piano's SDK checks `"undefined" == typeof Proxy` first. On failure it loads `piano.es5.js` and throws "Load full version of piano SDK".
**Fix:** `createProxy` plus the trap helpers in values.ts. The global in index.ts:
```ts
const proxyCtor = createNativeFunction('Proxy', (_t, a) => createProxy(a[0], a[1]));
statics(proxyCtor, { revocable: nativeFn('revocable', (_t, a) => { /* { proxy, revoke } */ }) });
env.setLocal('Proxy', proxyCtor);
```
The interpreter's paths each gained a short guard, for example in `getPropertyValue`:
```ts
const px = proxySlots(o) && proxyTrap(o, 'get');
if (px) {
  if (px.trap) return callJSFunction(px.trap, px.handler!, [px.target, propertyKeyValue(key), obj]);
  return 'closure' in o ? functionMethod(o as unknown as JSFunction, key) ?? this.getPropertyValue(px.target, key) : reflectGet(px.target, key, obj);
}
```
And at the top of `construct()`:
```ts
const px = proxySlots(ctor) && proxyTrap(ctor as JSObject, 'construct');
if (px) {
  if (!px.trap) return this.construct(px.target, args);
  const made = callJSFunction(px.trap, px.handler!, [px.target, createArray(args), ctor]);
  if (!made || typeof made !== 'object') throw new TypeError("'construct' on proxy: trap returned non-object");
  return made;
}
```

### 2. `Reflect.set` ignored the receiver, inherited setters and array length
**File:** `src/browser/js/index.ts` (now `reflectSet` in `values.ts`)
**Problem:** Vue's `set` trap ends in `Reflect.set(target, key, value, receiver)`. The old version only looked at the target's own property and always ran setters on the target. It never asked a proxy receiver, and `Reflect.set(arr, 'length', 0)` or an index past the end left the array's elements and length wrong.
**Fix:** `reflectSet` follows OrdinarySet (§10.1.9.2). The first setter on the chain runs on `receiver`; a getter-only or read-only property refuses. Otherwise the value becomes the receiver's own property: through its `getOwnPropertyDescriptor`/`defineProperty` traps when the receiver is a proxy, and growing or truncating arrays.

### 3. `Reflect.get` stopped short of Object.prototype
**Problem:** Nova's objects don't link to Object.prototype; member access falls back to it, but `Reflect.get({}, 'hasOwnProperty')` gave undefined. That breaks the usual forwarding trap `get: (t, k, r) => Reflect.get(t, k, r)` for `p.hasOwnProperty(…)`.
**Fix:** `reflectGet` (proxy-aware, getters on the receiver) ends with `objectPrototypeMember(key)`, as `getPropertyValue` does.

### 4. `Reflect.ownKeys` gave symbol keys as strings; `Reflect.deleteProperty` keyed symbols by description
**Problem:** `Reflect.ownKeys(o)` returned `"Symbol(k)#3"` strings, not the symbols. Vue's `ownKeys` trap returns it as is. `Reflect.deleteProperty` used `toString(key)`, so a symbol key deleted nothing.
**Fix:** `ownPropertyKeys(o).map(propertyKeyValue)`, and `deleteProperty(o, toPropertyKey(key))`.

## Files Modified

| File | Change |
|------|--------|
| `src/browser/js/values.ts` | Proxy section at the end: `ProxySlots`, `proxySlots`, `propertyKeyValue`, `proxyTrap`, `createProxy` (+ `proxyCall`), `reflectGet`, `reflectSet`, `hasProperty`, `deleteProperty`, `ownPropertyKeys`, `getOwnProperty`, `enumerableOwnKeys` |
| `src/browser/js/interpreter.ts` | Proxy guards in `forInKeys`, `delete` (now the shared `deleteProperty`), `evalUpdate`, `in`, `evalAssignment` (`=` and compound), `construct`, `evalMember`, `getPropertyValue`, object destructuring |
| `src/browser/js/index.ts` | `Proxy` + `Proxy.revocable`; proxy-aware `Object.keys`, `getOwnPropertyNames`, `getOwnPropertyDescriptor`, `defineProperty`, `getPrototypeOf`; `Reflect.ownKeys/has/get/set/deleteProperty` on the shared helpers (local `chainGet` removed) |
| `doc/README.md` | Index row |
| `doc/analytics.html` | DOCS entry; static fallbacks re-synced |

## Files Created

| File | Purpose |
|------|---------|
| `tests/proxy-234.test.ts` | 21 tests: the global and revocation, each trap through each path, nested proxies, Reflect defaults, a Vue-3-style reactive store, Piano's patterns |
| `doc/2026-12-06-nova-proxy.md` | This change log |

## Known Gaps

- **Built-ins don't fire traps.** `reactiveArray.push(x)` and `Object.assign(reactiveState, data)` update the target, but the proxy's `set` trap never sees them, so a Vue `v-for` list won't re-render on `push`. `JSON.stringify(p)`, spread and `Object.values/entries` read the target without `get`/`ownKeys`. Upgrade path: a trap-routing `properties` map on the proxy for these built-ins.
- Trap invariants (§10.5: non-configurable properties, non-extensible targets) are not checked. `Proxy(t, h)` without `new` is accepted, and `Proxy.prototype` reads as an object.
- `setPrototypeOf`, `isExtensible` and `preventExtensions` traps are never asked (Nova has no extensibility model). `instanceof` walks the target's chain without the `getPrototypeOf` trap. A proxy in the middle of a prototype chain is read without its `get` trap (only `in` asks it).
- **Pre-existing, found while testing, not fixed here:** `var a = []; a[2] = 1; a.length` is `0`. The ordinary `evalAssignment` path never grows an array on an index write past the end. Writes through `Reflect.set` and proxies do now.

## Test Results

```
npx vitest run tests/proxy-234.test.ts
  Tests  21 passed (21)

npx tsc --noEmit -p .
  19 errors, all in src/browser/service-worker (background-sync 6, cache-strategies 1, push-notifications 2, registration 10): the known 'idb' ones

npx vitest run
  Test Files  3 failed | 374 passed (377)
       Tests  3 failed | 11552 passed | 9 skipped (11564)
    Duration  905.47s
  FAIL tests/mdn-icons-percent-heights-183.test.ts > MDN "HTML" reference (saved 2026) > has no bars over the article and no ballooned header toggle
       TypeError: Cannot read properties of null (reading 'height')
  FAIL tests/compat-mode-219.test.ts > CompatController > steps aside while a menu of the window is open
       expected "vi.fn()" to be called 1 times, but got 0 times
  FAIL tests/search-performance.test.ts > gates (Hook timed out in 300000ms)
       and > typing renders the dropdown within a frame (expected 19.85 to be less than 16)
```

None of the three is caused by this change:

- **mdn-icons-percent-heights-183** also fails on the base. With the three `src/browser/js` files reset to 807077a, `npx vitest run tests/mdn-icons-percent-heights-183.test.ts` gives the same `1 failed | 10 passed`. It is pre-existing.
- **compat-mode-219** is a timing flake under full-suite load. On its own it passes: `npx vitest run tests/mdn-icons-percent-heights-183.test.ts tests/compat-mode-219.test.ts` gives `1 failed | 22 passed`, and the one failure is the MDN test.
- **search-performance** has time budgets, and the full suite starved it of CPU (426 s in that run). It imports only the address bar, the benchmark runner and the search archive, nothing from `src/browser/js`. Run on its own, `npx vitest run tests/search-performance.test.ts` gives `Tests 16 passed (16)` in 99.02 s, including the 9 tests that the timed-out `beforeAll` skipped in the full run.

With those three explained, the suite passes. The Proxy work added 21 tests, all passing.

## Verification Steps

1. **New tests:** `tests/proxy-234.test.ts`, 21/21. They cover the global and revocation; each trap through each path in the table above; nested proxies; the Reflect defaults; a Vue-3-style reactive store (effects re-run on set, getters tracked through the receiver, `++`/`+=`, key iteration, `in`, `delete`, arrays growing and shrinking); and Piano's own patterns (its feature test, a tsyringe-style delayed proxy forwarding all traps to `Reflect`, the chainable no-op proxy, the apply-trapped `resolve`).
2. **Live, Piano's SDK** (`https://cdn.tinypass.com/api/tinypass.min.js`, 514,772 bytes, downloaded with curl). It was run through `runJS` in a temporary harness (DomTree, NavigationController at `https://www.bbc.com/news`), then the harness was deleted:

   | Run | Result |
   |-----|--------|
   | As served | `Error: Load full version of piano SDK`, injects `piano.es5.js`. Still fails, now only on the SDK's next check, `Element.prototype.closest` (a separate task). |
   | With an `Element.prototype.closest` stub | SDK runs to the end with no error; `window.pn.container` (its Proxy-based DI container) and `window.tp.push` exist |
   | Same stub, `Proxy = undefined` (the old engine) | `Error: Load full version of piano SDK` again |

   Proxy was the blocker in front of `closest`. Once `closest` exists, the SDK loads.
3. Merge check against `claude/todo-fixes` (8172e14, same files). The import lines and the `getPrototypeOf`/getter lines it changed were left alone: new imports are separate statements, and new guards sit at least one unchanged line away from its hunks. `doc/README.md` and `doc/analytics.html` will conflict: both add a row at the top and re-sync the same fallback numbers.
