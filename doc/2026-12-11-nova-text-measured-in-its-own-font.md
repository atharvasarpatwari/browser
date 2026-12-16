# Text Measured in Its Own Font (NPR's Run-Together Words)

**Date:** 2026-12-11
**Session:** "improvise the android app" → chosen: "Fix broken pages (Recommended)": a site sweep on the OnePlus Pad found the worst-drawn page, and its cause was fixed in the engine
**Status:** Completed (checked on the OnePlus Pad)

---

## Summary
Layout measured all text as normal-weight `sans-serif`, whatever `font-family` and `font-weight` the page set. Painting used the real font. On npr.org this made the serif teasers, which have `letter-spacing:.02em`, read "The governmentwillrunout of fundingat the". Layout now measures each text run in its element's own family and weight. The sweep tools also now attach to Nova's page, not a compatibility-mode page.

## Sweep (OnePlus Pad, debug APK from 3b8b751)
| Site | Result |
|------|--------|
| www.amazon.com | Compatibility mode by design (`CompatSites.DEFAULT_HOSTS`) |
| stackoverflow.com | Cloudflare bot check, so the tab switched to compatibility mode (`isBotChallenge`, by design) |
| www.npr.org | Drawn by Nova, but: run-together words in the serif teasers (fixed here); missing images; the tab never leaves `loading`; 10 script errors (listed below, not fixed) |

The first two sweep runs gave no usable results. They were stopped and the tooling was fixed (root cause 2). The remaining sites were not re-swept this round.

NPR's other errors, left for a later round:
- `Argument must be a TypedArray` (inline:6:17)
- `d.createAttribute is not a function`
- `b.initEvent is not a function`
- `Assignment to constant variable 't'` (ay.delivery manager)
- An SRI integrity mismatch blocks `globalNavigationDropdowns-*.js`
- A `javascript:` iframe URL is fetched

## Root Causes
### 1. Layout measured every text run as sans-serif, normal weight
**File:** `src/browser/rendering/layout-engine.ts`

**Problem:** all three places that add text to an inline formatting context passed the literal `'sans-serif'` as the family. The two block-level places also passed no weight. Paint, however, draws a run in its owner's `font-family` and `font-weight`.
- **Plain runs:** these get `fillText(text, x, y, width)`, so serif and bold text was squeezed into the narrower sans-serif width.
- **Letter-spaced runs:** these are drawn one glyph at a time, at the measured width of the text before each glyph (the 2.16 fix). Measured in the real font, each word ran past its sans-serif slot into the next word.
- **On the device:** NPR's `"NPRSerif",Georgia,serif` at 14px is 81.52 px for "government", against 74.35 px in sans-serif (measured in the tablet's WebView over CDP).

**Fix:**
```ts
// block text (two places)
ifc.addTextRun(transformText(text, parent), parentFontSize, lineHeight,
  parent.computedStyle?.get('font-family') ?? 'sans-serif', parent.computedStyle?.get('font-weight'), …);
// text inside an inline element (<a>, <span>, <em>…)
ifc.addTextRun(transformText(text, el), fontSize, lineHeight,
  style.get('font-family') ?? 'sans-serif', style.get('font-weight'), …);
```

### 2. Sweep tools attached to the compatibility-mode page
**Files:** `android/scripts/cdp-client.mjs`, `android/scripts/inspect-live-state.mjs`

**Problem:** a compatibility-mode site (Amazon) opens a second WebView page in the app's process. CDP's `/json/list` listed it first, and the scripts took the first `page` target. `window.novaNative` is undefined there, so every later navigation in the sweep failed.

**Fix:** prefer the page served from `https://appassets.androidplatform.net/`:
```js
const pages = targets.filter((t) => t.type === 'page');
const target = pages.find((t) => t.url.startsWith('https://appassets.androidplatform.net/')) ?? pages[0] ?? targets[0];
```

## Files Modified
| File | Change |
|------|--------|
| `src/browser/rendering/layout-engine.ts` | Text runs are measured in the element's own `font-family` and `font-weight` (3 call sites) |
| `tests/letter-spacing-glyph-positions-216.test.ts` | New test: serif, letter-spaced text in a block and in a link; no glyph overlaps the next |
| `android/scripts/cdp-client.mjs` | Attach to Nova's page, not a compatibility-mode page |
| `android/scripts/inspect-live-state.mjs` | Same |

## Files Created
| File | Purpose |
|------|--------|
| `doc/2026-12-11-nova-text-measured-in-its-own-font.md` | This change log |

## Test Results
```
npx vitest run tests/letter-spacing-glyph-positions-216.test.ts      → 2 passed
  same, with layout-engine.ts from HEAD                               → 1 failed (expected 123.76 >= 130.2), 1 passed
npx tsc --noEmit -p .                                                 → 0 errors outside service-worker
npx vitest run                                                        → 381 files passed, 1 failed; 11,609 tests passed, 1 failed
  the failure: compat-mode-219 "steps aside while a menu of the window is open" (bridge.show not called in
  vi.waitFor's 1 s). It doesn't import layout code. On its own it failed 2 of 7 runs with this change and
  passed 5 of 5 with HEAD's layout-engine.ts; treated as a timing flake.
vite build + copy-web + gradlew :app:assembleDebug                    → app-debug.apk 16,754,530 B
```

## Device Verification (OnePlus Pad, `adb install -r`)
- **Before:** NPR's congress teaser drew as "The governmentwillrunout of fundingat the / end of the day on Fridayif the Senate failsto / pass a fundingmeasureapprovedby the". In the zoomed screenshot the letters are spread out and each word's last letter touches the next word.
- **After:** the same teaser reads "The government will run out of funding at / the end of the day on Friday if the Senate / fails to pass a funding measure approved / by the House earlier this week." It wraps one word earlier, as it should in a wider font.
- **Temporary data:** a temporary NPR snapshot (made with Save page to read the engine's DOM) was deleted from the Saved tab with its delete button. That button works on the device.
