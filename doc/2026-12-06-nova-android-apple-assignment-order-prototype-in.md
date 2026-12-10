# Android: Apple's Homepage Scripts Run (Assignment Order, `'prototype' in` Arrow Functions); Three Branches Merged

**Date:** 2026-12-06
**Session:** "improvise the android app" → chosen: "Fix broken pages (Recommended)": fix the script errors that stop real sites working on Android, shipped in the Android app and checked on the emulator
**Status:** Completed

---

## Summary
First, three finished branches from other sessions were merged into the live branch: MDN/Google/CNN/Microsoft fixes, `Proxy`, and DOM methods on the interface prototypes. A sweep of 13 sites on the emulator then left Apple's homepage as the broken one: not ready after 150 s, 3 script errors, and the script budget used up.

Two interpreter bugs caused it:
- assignments evaluated the right side before the target;
- `'prototype' in fn` was true for every function. Preact uses that test to tell class components from function components, so an arrow-function component threw.

With both fixed, Apple loads on the emulator in 13.1 s with 0 errors.

## Merged into the live branch
| Commit | Branch | Brings |
|--------|--------|--------|
| `345d166` | `claude/todo-fixes` | MDN, Google, CNN and Microsoft script errors (`2026-12-06-nova-offline-site-fixes-google-cnn-microsoft.md`) |
| `f6eab8e` | `claude/confident-raman-c768d6` | `Proxy` / `Proxy.revocable`, 10 traps (`2026-12-06-nova-proxy.md`) |
| `05e4054` | `claude/dom-interface-prototypes` | DOM methods on the interface prototypes (`2026-12-06-nova-dom-interface-prototype-methods.md`) |
| `cf5fe1d` | (cleanup) | the union merges had duplicated `const GEN_TIME` and the stat/KPI lines in `doc/analytics.html` (a script error). One copy kept, stats recomputed from `DOCS` |

## Emulator sweep (NovaEmu, Android 14, debug APK)
| Site | Before (todo-fixes merge only) | Merges + fix 1 | Merges + fixes 1 and 2 |
|------|------|------|------|
| www.apple.com | not ready in 150 s, 3 errors, script budget used up (3 scripts skipped) | ready 12.7 s, 0 errors | ready 13.1 s, 0 errors |
| www.bbc.com | ready 10.6 s, 1 error (Piano SDK needs `Proxy`) | ready 172.3 s, 0 errors | 13-site re-sweep was still running when this was written |
| www.google.com | a 5000 ms timeout on its `xjs` script | ready 21.8 s, 0 errors | (same re-sweep) |
| Bing, DuckDuckGo, Yahoo, Wikipedia, HN, Microsoft, Guardian | 10.3, 11.0, 10.7, 11.7, 11.6, 27.1, 11.3 s; 0 errors each | — | (same re-sweep) |
| MDN, GitHub, CNN | 0 errors after the todo-fixes merge (MDN was 22) | — | (same re-sweep) |

## Root Causes
### 1. Assignments evaluated the right side before the target
**File:** `src/browser/js/interpreter.ts` (`evalAssignment`)

**Problem:** `evalAssignment` started with `const right = this.evalExpr(expr.right, env)`, then evaluated the target. The spec order is: the target's object, then its key, then (for `op=`) its current value, then the right side.

Apple's localeswitcher (`localeswitcher.built.js:1:30592`) does:
```js
(e=e||{}).renderer=e.renderer||a
```
Nova read `e.renderer` while `e` was still `undefined`, so it threw "Cannot read properties of undefined (reading 'renderer')".

The same order bug had two more effects:
- `x += (x = 5, 1)` gave 6 instead of 2, because the current value was read after the right side.
- `||=`, `&&=` and `??=` always evaluated their right side and always assigned, so a setter ran when it should not have.

**Fix:** the right side is evaluated in each branch, after the target. Logical assignments stop early when the current value already decides:
```ts
/** `a ||= b`, `a &&= b`, `a ??= b` when `a` already decides: nothing is assigned and `b` is not evaluated. */
function logicalAssignmentDone(op: string, current: JSValue): boolean {
  if (op === '||=') return toBoolean(current);
  if (op === '&&=') return !toBoolean(current);
  return op === '??=' && current !== null && current !== undefined;
}
// member target: object → key → (`=`) right side → set
//                          or (`op=`) current value → logicalAssignmentDone? → right side → set
const obj = this.evalExpr(expr.left.object, env) as JSObject;
if (typeof obj !== 'object' || obj === null) {
  if (expr.left.computed) this.evalExpr(expr.left.property, env);
  return this.evalExpr(expr.right, env);
}
…
if (logicalAssignmentDone(expr.operator, current)) return current;
const right = this.evalExpr(expr.right, env);
```
Destructuring targets still take the right side first, as the spec does.

### 2. `'prototype' in fn` was true for every function
**File:** `src/browser/js/interpreter.ts` (`in` operator, the two `.prototype` reads)

**Problem:**
- The `in` operator answered `true` for `length`, `name`, `prototype`, `call`, `apply` and `bind` on any function, arrow functions included, although an arrow's `.prototype` read gave `undefined`.
- Async functions had a `.prototype` object, which they should not.

Preact's `diff` (inside Apple's `globalheader.umd.js`) picks how to build a component with this check:
```js
"prototype"in H&&H.prototype.render ? t.__c=l=new H(T,S) : (t.__c=l=new _e(T,S), l.constructor=H, l.render=qn)
```
The header has arrow-function components (`const Yt=({children:e})=>…`, `const Qa=({id:e,title:t})=>…`). For those, Nova threw "Cannot read properties of undefined (reading 'render')". Preact's `_catchError` rethrew it (`globalheader.umd.js:1:10088`), and the header rendered nothing.

**Fix:**
```ts
/** Whether a function has a `prototype`: arrow and async functions do not (async generators do). … */
function hasPrototypeProperty(fn: JSFunction): boolean {
  return !fn.isArrow && (!fn.async || fn.generator);
}
// `in`:
if (!('closure' in (right as object))) return false;
return key === 'prototype' ? hasPrototypeProperty(right as unknown as JSFunction) : ['length', 'name', 'call', 'apply', 'bind'].includes(key);
// both `.prototype` reads: `key === 'prototype' && hasPrototypeProperty(fn)` (was `&& !fn.isArrow`)
```
An assigned `f.prototype = …` on an arrow still counts, because it is an own property. `ponytail:` object-literal methods and bound functions have no `prototype` either, but the interpreter does not tell them apart from `function` (noted in the code).

**Offline proof.** Apple's real HTML (scripts removed) was loaded into Nova's `DomTree`, and only `globalheader.umd.js` was run with the interpreter:
- with the fix: no error, and `#globalnav` grows from 178 to 356 nodes;
- with only the old `in` line put back: "Cannot read properties of undefined (reading 'render')", and still 178 nodes.

## Not traced
- **Apple's third error.** Before the fixes, Apple also logged `reading 'includes'` "at line 237:72523" while `endless-entertainment-gallery.built.js` ran. That file is one line long, so the position points into the page's inline scripts. The error did not come back after the fixes; its cause was not identified.
- **Header error missing from one run.** The emulator run with fix 1 but not fix 2 did not log the header's `render` error, although the offline run shows the header still fails without fix 2. Why that page load did not reach the arrow components is not known.
- **BBC's slow ready.** In that same run BBC took 172.3 s to be ready (10.6 s the run before), with 0 errors. The emulator then crashed with a segfault during a follow-up load and was restarted. The sweep above is the re-check.

## Files Modified
| File | Change |
|------|--------|
| `src/browser/js/interpreter.ts` | `evalAssignment` evaluates the target before the right side; `logicalAssignmentDone` short-circuits `\|\|=` / `&&=` / `??=`; `hasPrototypeProperty` for `in` and both `.prototype` reads |

## Files Created
| File | Purpose |
|------|--------|
| `tests/apple-interpreter-235.test.ts` | 6 tests: target before right side (Apple pattern, call order), compound reads the current value first, logical assignments skip the right side and the setter, right side still evaluated for a non-object target; `'prototype' in` for arrow/async/function/class/generators/assigned prototype, Preact's class-or-function check. 5 fail with the source reverted (the 6th guards unchanged behaviour) |
| `doc/2026-12-06-nova-android-apple-assignment-order-prototype-in.md` | This change log |

## Test Results
```
npx vitest run tests/apple-interpreter-235.test.ts → 6 passed
  with src/browser/js/interpreter.ts from HEAD (both fixes removed) → 5 failed, 1 passed (the guard)
npx tsc --noEmit -p . → 0 errors outside src/browser/service-worker (the known idb errors)
npx vitest run → Test Files 381 passed (381); Tests 11599 passed (11599)
  (happy-dom "AbortError" stack traces at window teardown: known log noise, exit code 0)

Offline (npx jiti, scratch script): Apple's HTML without scripts + globalheader.umd.js
  fixed interpreter      → no error, #globalnav 178 → 356 nodes
  old `in` line restored → TypeError: Cannot read properties of undefined (reading 'render'), 178 nodes

npx vite build; node android/scripts/copy-web.mjs; gradlew :app:assembleDebug → app-debug.apk 16,752,192 B
adb -s emulator-5554 install -r → Success
mem-same-tab.mjs --loads 1 --settle 15 --url https://www.apple.com/ → ready 13.1 s; logcat engine:ERROR/Uncaught → 0
```
