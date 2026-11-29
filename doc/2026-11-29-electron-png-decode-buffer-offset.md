# Electron PNG Decode — Buffer Polyfill Dropped byteOffset/length

**Date:** 2026-11-29
**Session:** Fix PNG decode failing in the Electron build under `contextIsolation`.
**Status:** Completed

---

## Summary

PNG images rendered as the engine's purple checker placeholder in the packaged
Electron app (observed in `doc/2026-10-17-electron-e2e-selectors.md`). The
suspected cause was the `pngjs`/`zlib` shim vs `contextIsolation`, but that was
already fixed in `3930751`. The remaining bug was in the page-world **Buffer
polyfill**: `BufferShim.from(arrayBuffer, byteOffset, length)` ignored the
`byteOffset`/`length` arguments and wrapped the whole `ArrayBuffer`. Image bytes
arriving as a subarray view (non-zero `byteOffset`, which the socket-proxy
receive buffers produce) were decoded from the wrong start → PNG signature
check failed → swallowed by `catch {}` in the decoder → placeholder.

## Root Cause

### Buffer polyfill ignored the Node `Buffer.from(arrayBuffer[, byteOffset[, length]])` signature
**File:** `src/browser/buffer-polyfill.ts`
**Problem:** The decoder does
`Buffer.from(bytes.buffer, bytes.byteOffset, bytes.byteLength)`
(`src/browser/image/decoder.ts:90`). Under `contextIsolation` there is no Node
`Buffer`, so the page-world `BufferShim` polyfill is used. Its `from()` handled
the `ArrayBuffer` case as:
```ts
if (value instanceof ArrayBuffer) {
  return new BufferShim(new Uint8Array(value));   // offset/length dropped
}
```
When `bytes` is a view into a larger buffer, this starts at byte 0 of the whole
`ArrayBuffer` and uses its full length — so the bytes handed to `pngjs` are
shifted and the wrong length. The PNG magic (`89 50 4E 47`) is no longer at
offset 0, `pngjs` throws, and `decode()`'s `catch {}` returns `null` → the
rasterizer draws its checker placeholder. (Trivial decode tests passed only
because `fs.readFileSync` buffers happen to sit at `byteOffset` 0.)

**Fix:** honor the Node signature — share the memory from `byteOffset`:
```ts
if (value instanceof ArrayBuffer) {
  const byteOffset = typeof encodingOrMap === 'number' ? encodingOrMap : 0;
  const length = typeof thisArg === 'number' ? thisArg : value.byteLength - byteOffset;
  return new BufferShim(new Uint8Array(value, byteOffset, length));
}
```
Added the matching `from(value: ArrayBuffer, byteOffset?, length?)` overload.
This is the shared root-cause fix: every caller passing a view's
`.buffer`/`.byteOffset`/`.byteLength` is repaired at once, not just the decoder.

## Files Modified
| File | Change |
|------|--------|
| `src/browser/buffer-polyfill.ts` | `from()` honors `byteOffset`/`length` for `ArrayBuffer` input; added overload |
| `tests/buffer-polyfill.test.ts` | Regression test for `from(arrayBuffer, byteOffset, length)` |

## Files Created
| File | Purpose |
|------|--------|
| `doc/2026-11-29-electron-png-decode-buffer-offset.md` | This change log |

## Verification

- `npx vitest run tests/buffer-polyfill.test.ts` → **18 passed** (new offset test included).
- `npx tsc --noEmit` → `buffer-polyfill.ts` clean. (19 pre-existing errors remain,
  all in `src/browser/service-worker/*` — unrelated to this change.)
- Renderer built (`npm run build:web`) and the Electron fidelity-audit run with
  `contextIsolation` enabled (NOT disabled as the fix):

```
AUDIT_FIXTURE=images npx playwright test --config=playwright-electron.config.cjs fidelity-audit
[fidelity] images: rendered load=768ms 1920x1080 nonWhite=0.005 clusters=6 \
  top=#383838x285856 #000000x3624 #002800x1688 #380000x1687 #000038x1687 #383000x1687 console=0 page=0
  1 passed (14.4s)
```
All four checker quadrants (`#380000` red, `#002800` green, `#000038` blue,
`#383000` yellow) now surface — previously the fixture showed only the checker
placeholder and failed on `images fixture must show checker quadrant #380000`.
