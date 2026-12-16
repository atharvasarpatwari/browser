# Images a Script Sets or Inserts After Load; NPR's DOM APIs

**Date:** 2026-12-12
**Session:** "improvise the android app" → chosen: "Finish fixing NPR (Recommended)"
**Status:** In Progress (unit-tested; the OnePlus Pad disconnected from adb before the device check)

---

## Summary
- **Blank photos:** NPR's photos stayed blank in the Android app. Images were loaded by a single scan after the first layout, so an `<img>` whose `src` a script sets later was never loaded. NPR sets every photo's `src` that way. An `<img>` a script inserts later was never requested at all.
- **Missing DOM APIs:** NPR's scripts also stopped on `document.createEvent(…).initEvent` and `document.createAttribute`. Both are added, with `initCustomEvent` and `Element#setAttributeNode`.

## Root Causes
### 1. Images were loaded by one scan after the first layout
**Files:** `src/browser/rendering/lazy-loader.ts`, `src/browser/engine/page-renderer.ts`

**Problem:** `LazyLoader.scanForLazyElements(doc)` ran once, in step 7 of `render()`.
- **NPR's photos:** the markup is `<img data-original=… loading="lazy">`, with no `src`. NPR's "lazyOnLoad" script copies `data-original` into `src` after load.
- **At the scan** the image had no `src`, so it was marked `error`. Nothing reset it when `src` changed. An image that had loaded a placeholder kept the placeholder in the same way.
- **Inserted images:** an `<img>` inserted after the scan was never loaded. Only one off the page was, through `loadOffPageImage`.

The WebP files themselves were fine. All 120 of NPR's photos, taken from the page's own saved copy, decode with `@stacksjs/ts-webp` in Node: 83 VP8X, 19 VP8 and 18 VP8L.

**Fix:** the page's mutation listener, which is set up after the scan in `initReflowController`, now also handles images:
```ts
const lazy = this.lazyLoader;
if (lazy && change.added?.nodeType === 'element') lazy.scanForLazyElements(change.added as DomElement);
else if (lazy && change.type === 'attributes' && change.attributeName === 'src' && change.target.nodeType === 'element'
  && (change.target as DomElement).tagName.toLowerCase() === 'img' && domTree.isConnected(change.target as DomElement)) {
  lazy.reload(change.target as DomElement);
}
```
`LazyLoader.reload(el)` resets the image's loading state. It then observes the image (if it has `loading="lazy"`) or loads it straight away. A load whose `src` has changed in the meantime is dropped, so it can't overwrite the newer image:
```ts
const stale = (): boolean => (el.attributes.get('src') ?? el.attributes.get('data-src') ?? '') !== src;
```

### 2. `initEvent`, `initCustomEvent`, `createAttribute`, `setAttributeNode` missing
**File:** `src/browser/js/dom-bindings.ts`

**Problem:** NPR logged "b.initEvent is not a function" from an onload handler and "d.createAttribute is not a function" from an inline script.

**Fix:**
- **`createEvent`:** events from `document.createEvent()` get `initEvent(type, bubbles, cancelable)` and `initCustomEvent(…, detail)`. The event's starting type is still `createEvent`'s argument, because two history-api tests rely on it; `initEvent` replaces it.
- **`createAttribute(name)`:** returns an Attr object with name, localName, nodeName, a writable `value`, and `nodeType` 2.
- **`Element#setAttributeNode(attr)`:** goes through the element's own `setAttribute`, so the handler and URL-scheme checks still apply. It is also listed on `Element.prototype`.

## Not fixed (NPR)
- **`Assignment to constant variable 't'`:** comes from NPR's ad-bidding manager, a 95 KB script from ay.delivery with its settings embedded. Not traced.
- **`Argument must be a TypedArray` and `reading 'open'`:** come from inline scripts. NPR's HTML can't be fetched outside the app (Akamai answers 403 to curl), and saved snapshots drop scripts.
- **Tab never stops loading:** not yet investigated. Possibly the `javascript:` iframe ("Fetch API cannot load javascript:…").

## Files Modified
| File | Change |
|------|--------|
| `src/browser/rendering/lazy-loader.ts` | `reload(el)`; results of a request whose `src` changed are dropped |
| `src/browser/engine/page-renderer.ts` | The page's mutation listener scans inserted nodes and reloads a connected `<img>` whose `src` changes |
| `src/browser/js/dom-bindings.ts` | `createEvent` → `initEvent` / `initCustomEvent`; `document.createAttribute`; `Element#setAttributeNode` |
| `tests/bing-scripts-221.test.ts` | 2 new tests: images set or inserted after load; NPR's DOM APIs |

## Files Created
| File | Purpose |
|------|--------|
| `doc/2026-12-12-nova-images-set-after-load-and-npr-dom-apis.md` | This change log |

## Test Results
```
npx vitest run tests/bing-scripts-221.test.ts tests/history-api.test.ts   → 72 passed
  bing-scripts-221 with lazy-loader.ts + page-renderer.ts from HEAD       → 1 failed (photo.webp never fetched), 5 passed
  "APIs NPR's scripts use" with dom-bindings.ts from HEAD                 → 1 failed ("e.initEvent is not a function")
npx tsc --noEmit -p .                                                     → 0 errors outside service-worker
npx vitest run                                                            → 382 files, 11,612 tests passed
vite build + copy-web + gradlew :app:assembleDebug                        → app-debug.apk 16,754,970 B
```

## Device Verification
Pending: `adb devices` lists no device. The OnePlus Pad disconnected before the APK was installed.
