# Image Decoder: Stale Checkerboard Comment

**Date:** 2026-12-21
**Session:** Fix the stale comment in `src/browser/image/decoder.ts` (open item from the 2.17 handoff).
**Status:** Completed

---

## Summary
The decoder's file comment said unknown or unsupported image types "produce a synthetic fallback (checkerboard)". They don't. `decode()` returns `null` for them, and the caller draws nothing. The only checkerboard is in `lazy-loader.ts`, and it runs only in tests. The comment now describes the real order: platform codecs first, then pngjs / jpeg-js / WebP, then null. Comments only; no behaviour change.

## Root Causes
### 1. Comment outlived the code it described
**File:** `src/browser/image/decoder.ts`
**Problem:** The header described a PNG/JPEG-only decoder with a checkerboard fallback. The platform-codec path (`decodeWithPlatform`) and WebP decoding were added later. Unknown types return `null` (`if (!SUPPORTED_MIME_TYPES.has(mime)) return null;`).
**Fix:**
```ts
 * The platform's own codecs are tried first (createImageBitmap + OffscreenCanvas:
 * every format the WebView knows, SVG included). Where there are none (Node, tests),
 * `pngjs`, `jpeg-js` and the WebP decoder handle PNG, JPEG and WebP.
 * Any other type, or bytes that fail to decode, return null: the caller draws nothing.
```
The `decode()` `@param buffer` line ("PNG or JPEG") was updated the same way.

## Files Modified
| File | Change |
|------|--------|
| `src/browser/image/decoder.ts` | File header and `decode()` parameter comment |
| `doc/README.md`, `doc/analytics.html` | This doc registered |

## Files Created
| File | Purpose |
|------|--------|
| `doc/2026-12-21-decoder-stale-comment.md` | This change log |

## Test Results
```
npx tsc --noEmit -p .              → 0 errors
npx vitest run tests/ -t "decod"   → Test Files 28 passed; Tests 75 passed (comments only)
```
