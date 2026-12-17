# Nova Android: `document.body` Null on `<body id>`, Root Element Viewport Size, Platform Pointer (Tested on the Emulator)

**Date:** 2026-11-20
**Session:** "keep improving the nova app and update analytics.html and test on device" (follows `2026-11-20-nova-windows-2.16.7-bing-layout-details.md`)
**Status:** Completed. The engine fixes are in the Android build and tested on the emulator; the Pad was not connected.

---

## Summary
Today's Windows engine fixes had not been tried on Android. The Pad was not connected, so the emulator (NovaEmu, 1080×2400 phone) was used.
- It crashed three times (exit 139, in the emulator process) until it was started headless with Vulkan off: `-no-window -gpu swiftshader_indirect -feature -Vulkan`.

Bing's phone page drew a black page with a white block for its menu icon. Its scripts stopped on `Cannot read properties of null (reading 'clientWidth')`. That led to three engine fixes, which apply on every platform:
- `document.body` and `document.head` were null when the tag had an id.
- The root element's `clientWidth` and `clientHeight` were 0.
- CSS and `matchMedia` disagreed about the pointer.

On the emulator, Bing now loads with no script errors, ready in 11.2 s (25.9 s before).

## Root Causes
### 1. `<body id="…">` left `document.body` null
**File:** `src/browser/rendering/dom-tree.ts`
**Problem:**
- `findDomElement(children, 'body')` was called without an id. It then tested `id === null || el.attributes.get('id') === id`. With `id` undefined, that only matched an element with no id attribute.
- Bing's phone page has `<body id="bpage">`, so `document.body` was null, even from a script running after parsing (readyState `complete`, one `<body>` in the tree).
- `_d.body.clientWidth` threw. The same happens for any `<head>`/`<body>` with an id.

**Fix:** a missing id means any id (`id: string | null = null`).

### 2. `documentElement.clientWidth` / `clientHeight` were 0
**Files:** `src/browser/js/dom-bindings.ts`, `src/browser/js/index.ts`
**Problem:** the root element has no layout box of its own, so its client size was 0. CSSOM View defines the root element's client size as the viewport's. `document.documentElement.clientWidth` is the usual way scripts read the viewport width.
**Fix:** `createGlobalEnv` hands the page viewport to the DOM bindings (`setRootViewport`). The root `<html>` element's `clientWidth`/`clientHeight` return it.

### 3. CSS said "mouse" and matchMedia said "touch", on every platform
**Files:** `src/browser/rendering/color-scheme.ts`, `src/browser/rendering/css5/cascade.ts`, `src/browser/js/index.ts`, `src/app/main.ts`
**Problem:**
- The CSS evaluator always matched `hover: hover` and `pointer: fine`. `matchMedia` always matched `hover: none` and `pointer: coarse`.
- So on Windows, scripts thought there was no mouse, and on Android, CSS thought there was one.

**Fix:**
- A platform pointer setting, `setPrimaryPointer('fine' | 'coarse')`, sits next to the colour-scheme setting. The app sets `coarse` in the Android shell; it defaults to `fine`.
- `pointer`, `any-pointer`, `hover` and `any-hover`, and boolean `(hover)`, follow it in both evaluators.

## Tested on the emulator (NovaEmu)
| Page | Result |
|---|---|
| bing.com (phone page) | before: `…(reading 'clientWidth')`, then the 3 s script budget used up and 2 scripts skipped, ready 25.9 s; after: 0 script errors, ready 11.2 s |
| yahoo.com | lays out (header, search, ad slot); stories still placeholders |
| en.m.wikipedia.org | ready 40.3 s; 1 error in a banner module (`ext.centralNotice`) |
| duckduckgo.com | ready 10.1 s, renders; 278 script errors (Next.js chunks failing in a loop). The same with the previous build (256): not from these changes |

## Not changed (recorded)
- **Bing's phone picture:** `#img_cont` ships with inline `opacity: 0; display: none` and is revealed by a script Bing loads on demand. That script was not found in the page or its first-level bundles. On the emulator the 3 s script budget also cut scripts short. The black page remains.
- **Bing's phone menu icon:** a CSS background SVG of three bars draws as one white block.
- **DuckDuckGo:** the repeated chunk errors (`expression is not a function`, `… reading 'parentElement'`).
- **The emulator** needs `-no-window -feature -Vulkan` on this PC. It crashed three times otherwise.
- **The Windows installer** was not rebuilt this round. These engine fixes reach it with the next build.

## Files Modified
| File | Change |
|------|--------|
| `src/browser/rendering/dom-tree.ts` | `findDomElement`: no id = any id (body/head with an id found) |
| `src/browser/js/dom-bindings.ts` | `setRootViewport`; the root element's client size is the viewport's |
| `src/browser/js/index.ts` | hands the viewport to the bindings; `matchMedia` pointer/hover from the platform |
| `src/browser/rendering/color-scheme.ts` | `setPrimaryPointer` / `getPrimaryPointer` |
| `src/browser/rendering/css5/cascade.ts` | `pointer` / `hover` media features from the platform (and boolean `(hover)`) |
| `src/app/main.ts` | touch pointer in the Android shell |

## Files Created
| File | Purpose |
|------|--------|
| `tests/page-globals-221.test.ts` | 4 cases through `PageRenderer`: `<body id>`/`<head id>` found; `documentElement.clientWidth/Height` = viewport; mouse (Windows) and touch (Android) give the same answers in CSS and matchMedia |
| `doc/2026-11-20-nova-android-body-id-root-viewport-pointer.md` | this change log |

## Test Results
```
npx tsc --noEmit -p .                            -> exit 0
npx vitest run tests/page-globals-221.test.ts    -> 4 passed
  dom-tree.ts, dom-bindings.ts, cascade.ts, js/index.ts at HEAD -> 4 failed
npx vitest run                                   -> Test Files 362 passed (362); Tests 11606 passed (11606)
gradlew :app:testDebugUnitTest :app:assembleDebug -> exit 0

Emulator NovaEmu (headless, swiftshader, Vulkan off), [nova-timing] ready and NovaEngine script errors:
  www.bing.com         11,154 ms, 0 errors        (previous build: 25,927 ms; clientWidth error; script budget used up)
  en.m.wikipedia.org   40,299 ms, 1 error (ext.centralNotice)
  duckduckgo.com       10,144 ms, 278 errors      (previous build, same emulator: 9,466 ms, 256 errors)
Emulator crashes (exit 139) with the window or with Vulkan: 3, before starting it with -no-window -feature -Vulkan.
```
