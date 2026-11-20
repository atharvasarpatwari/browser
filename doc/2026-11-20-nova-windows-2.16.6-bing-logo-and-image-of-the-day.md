# Nova for Windows 2.16.6: Bing's Logo and Image of the Day

**Date:** 2026-11-20
**Session:** "fix the bing logo and background picture too" (follows `2026-11-20-nova-windows-2.16.5-window-buttons-address-bar-full-width-pages.md`)
**Status:** Completed. 2.16.6 built, installed on this PC (2.16.5 removed) and tested.

---

## Summary
In the Windows app, Bing showed neither its logo nor its picture of the day. The installed app's console and offline renders of Bing's real page showed six causes. One was in the Windows app's security policy, and five were engine gaps that affect many sites:
- inline SVG refused;
- missing APIs that stopped Bing's start-up script;
- `replaceChild` missing;
- script-made images never loading;
- stylesheets added after load ignored, along with the images they name.

The installed 2.16.6 shows Bing's four-square logo, its search-box icons and the day's picture (a whale's tail at sunset).

## Root Causes
### 1. The logo: the Windows app's CSP refused `blob:` images, so no inline SVG was drawn
**File:** `electron/main.cjs`
**Problem:**
- The engine rasterizes inline `<svg>` by loading the markup as a `blob:` URL in an `<img>`. The app's response CSP had `img-src 'self' data: https: http:`.
- The installed app's console showed `Loading the image 'blob:file:///…' violates the following Content Security Policy directive`, five times on Bing.
- Every inline SVG on Windows (logos, icons) stayed blank.

**Fix:** `img-src 'self' data: blob: https: http:`. `blob:` URLs are created by the app's own renderer.

### 2. Bing's start-up script threw on three missing APIs
**Files:** `src/browser/js/web-apis.ts`, `src/browser/js/index.ts`
**Problem:**
- `PerformanceObserver.supportedEntryTypes` was undefined. Bing's image-of-the-day script calls `.indexOf("element")` on it first, so it stopped before setting its 2 s fallback.
- `performance.timing` was undefined (`navigationStart`).
- `Date#toGMTString` was missing, and so was `toUTCString`.

**Fix:**
- `supportedEntryTypes = ['mark', 'measure']`, the entry types Nova records.
- `performance.timeOrigin`, `performance.timing` (Navigation Timing L1; every timestamp is the page start, `ponytail:`) and `performance.navigation`.
- `toUTCString`, with `toGMTString` as its Annex B alias.

### 3. `Node#replaceChild` did not exist
**File:** `src/browser/js/dom-bindings.ts`
**Problem:** a Bing error handler swapping a failed image for a fallback threw `p.replaceChild is not a function`.
**Fix:** `replaceChild(new, old)` inserts `new` before `old`, then removes `old`, and returns `old`. Fragments expand, as with `insertBefore`.

### 4. Off-page images were never fetched, and no image told the page's listeners it had loaded
**File:** `src/browser/engine/page-renderer.ts`
**Problem:**
- Bing tests AVIF support with `new Image()` and a data URL, then loads the picture with `new Image()`, waiting for `onload` (it has no `decode()`).
- An `<img>` that is not in the document was never fetched and fired nothing, so the chain stalled. A probe page logged no events and no request.
- Images on the page were drawn by the lazy loader, but `load`/`error` never reached the page's listeners.

**Fix:**
- A DOM-change listener, installed before the page's scripts run, catches a script setting `src` on an off-page `<img>`. The image is fetched and decoded through the CSS image path, then `load` or `error` fires, unless its src has changed since or the page is gone.
- The lazy loader's `load`/`error` is now also dispatched to the page.

### 5. Stylesheets added after load were ignored, and so were the images they name
**File:** `src/browser/engine/page-renderer.ts`
**Problem:**
- `<style>` elements were re-read once, right after the start-up scripts. Bing adds `<style id="iotd-lite-bg">#img_cont, #hp_top_cover { background-image: url(…) !important }` only after the picture loads, more than 2 s later, and it never applied.
- CSS `url()` images were loaded only once, at first render.

**Fix:**
- The renderer's DOM-change listener flags a `<style>` added, removed or edited after load.
- The next frame's incremental restyle re-reads the rules (`rulesFromDomStyles`), restyles the page, and runs the CSS image pass again for what the new rules name.
- `ponytail:` a `<link rel=stylesheet>` added after load, and background images that only appear after a class change, are not covered yet.

### 6. (Found on the way) Bing sends a "shell" page without client hints
Without `sec-ch-ua`, Bing returns a 26 KB shell without `#img_cont`. With client hints, it returns the 59 KB full page. The Windows engine fetches through Chromium, which already sends the hints (checked with a local echo server), so no change was needed. The offline probe was rerun with the full page.

## Not changed (recorded)
- **Bing's search box** sits about 56 px left of centre. Its `fit-content` width is measured wider than the form inside it.
- **Bing's top band** (`#hp_top_cover`, 194 px) shows a faint seam against the rest of the picture.
- **The "…" more menu** wraps under "Images".
- **IndexedDB** `open()` never fires success or error (Bing falls back after 2 s). `img.decode()` is missing (Bing falls back to `onload`).
- **Android:** the engine changes (2–5) apply there too. The Pad was not connected.

## Files Modified
| File | Change |
|------|--------|
| `electron/main.cjs` | CSP `img-src` allows `blob:` (inline SVG) |
| `src/browser/js/web-apis.ts` | `PerformanceObserver.supportedEntryTypes`; `performance.timeOrigin` / `timing` / `navigation` |
| `src/browser/js/index.ts` | `Date#toUTCString`, `toGMTString` |
| `src/browser/js/dom-bindings.ts` | `Node#replaceChild` |
| `src/browser/engine/page-renderer.ts` | off-page `<img>` loads and fires load/error; on-page image load/error reach the page; `<style>` changes after load re-read the rules and reload CSS images; `pageUrl` kept |
| `package.json` | 2.16.5 → 2.16.6 |

## Files Created
| File | Purpose |
|------|--------|
| `tests/bing-scripts-221.test.ts` | 5 cases through `PageRenderer`: a `<style>` added after load applies and its image is fetched; an off-page image fires load, a missing one error; `supportedEntryTypes` / `performance.timing`; `toGMTString` / `toUTCString`; `replaceChild` |
| `doc/2026-11-20-nova-windows-2.16.6-bing-logo-and-image-of-the-day.md` | this change log |
| `Nova Browser Setup 2.16.6.exe` (worktree root, untracked) | the installer |

## Test Results
```
npx tsc --noEmit -p .                              -> exit 0
npx vitest run tests/bing-scripts-221.test.ts      -> 5 passed
  page-renderer.ts, web-apis.ts, index.ts, dom-bindings.ts at HEAD -> 5 failed
npx vitest run                                     -> 360 passed, 1 failed (tests/search-performance.test.ts "gates",
                                                      a timing benchmark run while electron-builder was packaging);
                                                      Tests 11587 passed, 9 skipped
npx vitest run tests/search-performance.test.ts    -> 16 passed (alone)
electron-builder --win --dir / nsis --prepackaged  -> Nova Browser Setup 2.16.6.exe 97,894,365 bytes

Installed app console on bing.com, before -> after:
  [ScriptEngine] ... (reading 'indexOf') / expression.toGMTString is not a function / (reading 'navigationStart') -> none
  5 x "Loading the image 'blob:file:///…' violates ... img-src"                                              -> none
  "Uncaught error in a error listener: p.replaceChild is not a function" (seen mid-way)                     -> none
Offline probe, Bing's full page: style#iotd-lite-bg created; #hp_top_cover background-image
  url("/th?id=OHR.Megaptera_EN-IN2800635615_1920x1080.webp") (was none)
Installed 2.16.6 (Playwright, fresh profile): logo, search-box icons and the image of the day on bing.com;
  window/new tab/Nova Search/full width/YouTube compatibility/download checks as in 2.16.5, all unchanged.
```
