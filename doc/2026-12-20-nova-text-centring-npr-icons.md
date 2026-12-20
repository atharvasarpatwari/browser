# Text Centred in Its Line, NPR's Donate Button, Sprite Icons and Audio Buttons

**Date:** 2026-12-20
**Session:** Android 2.17 round, phase 3 (fix more broken pages), plus the phase 2 tablet check
**Status:** Completed

---

## Summary

Text now sits in the middle of its line height (half-leading), and a line is as tall as its highest top to its lowest bottom. NPR's Donate button is wide enough for its label. Inline SVG icons that point at a sprite elsewhere in the page are drawn. Flex rows and grids lay their content out within their `min-height`, and a grid item's percentage height resolves against its grid area. The changes were checked on the OnePlus Pad. A ten-site sweep found more problems, listed below and not fixed.

## Phase 2 check: BBC's empty ad slot (commit 558fc0f)

On the tablet (debug build from 558fc0f), bbc.com/news no longer shows the grey 278 px block under the menu; the space is blank.

## Root Causes

### 1. Text sat at the top of its line (no half-leading)
**File:** `src/browser/rendering/formatting/inline-context.ts`
**Problem:** A text run's baseline was `0.8 × font-size` below the top of its line box, whatever the line height. With `line-height: 48px` and 12 px text the baseline was at 10 px instead of about 28 px. This caused Google's tabs and NPR's Donate label to hug the top of their boxes; ordinary `line-height: 1.5` text was 4.5 px high.
**Fix:** CSS 2.2 §10.8.1: the glyphs (ascent 0.8 em + descent 0.2 em) are centred in the line height.
```ts
baselineOffset: (lineHeight - fontSize) / 2 + fontSize * 0.8,
```
Replaced elements and inline-blocks (`src/browser/rendering/layout-engine.ts`) get the same half-leading in their baseline, so an image or a button keeps its place beside the line's text.

### 2. A line was as tall as its tallest box
**Files:** `src/browser/rendering/formatting/inline-context.ts`, `src/browser/rendering/formatting/types.ts`
**Problem:** The line height was the largest box height. A box hanging further below the baseline than the rest (an inline-block beside tall-line text) ran into the next line. Centred text made this more likely.
**Fix:** CSS 2.2 §10.8: a line is as tall as its highest top to its lowest bottom. `LineBox.below` tracks the deepest box below the baseline. A new `fitBaseline()` updates it from `addBox`, `pushTextSegment` and `carryNoBreakTail`, which each had their own copy of the old rule.
```ts
line.baseline = Math.max(line.baseline, box.baselineOffset);
line.below = Math.max(line.below ?? -Infinity, h - box.baselineOffset);
line.height = Math.max(line.height, line.baseline + line.below);
```

### 3. Find-in-page and selection highlights followed the old baseline
**File:** `src/browser/navigation-controls/find-in-page.ts`
**Problem:** The highlight started 0.8 em above the baseline (`ASCENT`). That matched the line only while text sat at the top.
**Fix:** `ASCENT = 0.9`. A 1.2 em box centred on the glyphs exactly covers a normal-height line again. Page selection shares the constant.

### 4. NPR's Donate button was squeezed: a filling box lost its right margin when measured
**File:** `src/browser/rendering/layout-engine.ts` (`contentExtent`)
**Problem:** NPR's button is `display: flex; margin: 0 15px` inside `#navigation__station-donate-mount`, a non-shrinking flex item. When that item was measured, a box that fills its line counted its right padding and border but not its right margin. The item came out 15 px short. The button got 41 px for a 55 px "DONATE", which ran past the red background.
The phase 2 doc guessed `text-transform` was the cause. An offline repro with NPR's CSS and a device measurement of "DONATE" (53.5 px, same as drawn) ruled that out.
**Fix:**
```ts
return (right > 0 ? right + b.paddingRight + b.borderRight : b.x + b.paddingLeft + b.borderLeft + b.paddingRight + b.borderRight) + mr;
```

### 5. Icons from an SVG sprite were blank
**File:** `src/browser/rendering/inline-svg.ts`
**Problem:** Each inline `<svg>` is drawn as a standalone SVG image. A `<use href="#icon">` pointing at a `<symbol>` in another `<svg>` on the page (an icon sprite) had nothing to draw. This blanked NPR's play, playlist, heart, envelope, person and section icons. A standalone document also needs `xmlns:xlink` declared to parse `xlink:href`.
**Fix:** `externalRefs()` collects the elements outside the svg that its `<use>`s point at, and those they point at in turn. They are written into a `<defs>` at the top of the image. `xmlns:xlink` is added to the root when the markup uses `xlink:`. (ponytail: one page walk per such reference; index ids if sprite-heavy pages get slow.)

### 6. A flex row ignored its min-height when placing its items
**File:** `src/browser/rendering/layout-engine.ts` (`layoutFlexContainer`)
**Problem:** An auto-height flex row placed its items in a line as tall as its content, then grew to `min-height`. A `display: flex; align-items: center; min-height: 30px` button centred its label in its 21 px line, which left it at the top of the 30 px button.
**Fix:** CSS Flexbox §9.4 steps 8 and 15: after the items are laid out, the lines' height is clamped by `min-height` / `max-height` (`clampContentHeight`). When that changes it, the second positioning pass uses the clamped height as the container's cross size. NPR's audio buttons, the target, turned out to be grids (a later rule makes them `display: inline-grid`), so they needed fix 7. This rule is kept because it is the spec and has its own test.

### 7. A grid ignored its min-height for its rows, and a percentage height in a grid item was auto
**Files:** `src/browser/rendering/formatting/grid-context.ts`, `src/browser/rendering/layout-engine.ts` (`layoutGridContainer`)
**Problem:** From NPR's CSS, its audio buttons are `display: inline-grid; min-height: 30px`, holding a `display: flex; align-items: center; height: 100%` span. The auto row kept its 21 px content height, so the row did not fill the button. The span's `height: 100%` resolved against the button's auto height, which made it auto, so it was neither 100% nor stretched.
**Still open:** on the tablet, "▶ 7:34" and "+ PLAYLIST" still sit at the top of their boxes after fixes 6 and 7. The real markup must differ from this reconstruction, and NPR's HTML can't be fetched for an offline repro (Akamai). Both fixes follow the spec, have their own tests and are kept.
**Fix:** CSS Grid §11.8: when the height is indefinite but a min-height is definite, auto rows stretch to fill the min-height (`GridFormattingContextOptions.minHeight`). CSS Grid §6.1: a grid item's percentage height resolves against its grid area. It is set for that layout like the stretch sizes, then restored:
```ts
if (origStyle && rawH && /^[\d.]+%$/.test(rawH.trim())) origStyle.set('height', `${item.areaHeight * parseFloat(rawH) / 100}px`);
```

## Sweep findings, not fixed (ten sites on the tablet)

| Site | What the tablet shows | Notes |
|------|------|------|
| CNN | Top ~400 px blank, no "ready" within 45 s | Heavy script; needs its own look |
| The Guardian | Logo drawn under the section menu; "News" heading split "Ne / ws" | Grid/flex sizing in the header and section column |
| NYTimes | Black page, clipped headline | Script errors in its vendor bundle, script budget used up |
| GitHub | Menu items spread across the width; hero empty | Script error in `core-*.js` ("reading 'prototype'") |
| Reuters | Shown in compatibility mode (system WebView) | Not on the built-in list, so it was switched on from the app's menu; left alone |
| Amazon, Reddit | Compatibility mode by design (`CompatSites`) | Not engine pages |
| Stack Overflow | Went to compatibility mode after its Cloudflare challenge | The sweep's "Stack Overflow" shot was the system WebView |
| Hacker News | Fine | |
| NPR | Lead and teaser photos sometimes slow to appear; audio button labels high | Known leftovers |

The sweep script navigates inside the engine page. Once a compatibility view is up, it stays in front, so a sweep must avoid compat sites. Leave the view from the address bar.

## Files Modified
| File | Change |
|------|--------|
| `src/browser/rendering/formatting/inline-context.ts` | Half-leading in text baselines; `fitBaseline()` for top-to-bottom line height |
| `src/browser/rendering/formatting/types.ts` | `LineBox.below` |
| `src/browser/rendering/layout-engine.ts` | Half-leading for replaced and inline-block baselines; filling boxes keep their right margin when measured; flex rows place lines in their min/max height; grids pass their min-height and resolve items' percentage heights against the grid area |
| `src/browser/rendering/formatting/grid-context.ts` | `minHeight` option: auto rows stretch to it when the height is auto |
| `src/browser/rendering/inline-svg.ts` | Sprite symbols copied into the image's `<defs>`; `xmlns:xlink` when needed |
| `src/browser/navigation-controls/find-in-page.ts` | Highlight `ASCENT` 0.8 → 0.9 |
| `tests/inline-text-168.test.ts` | 3 cases: tall line-height, flex box line-height, inline-block below the baseline |
| `tests/grid-layout-176.test.ts` | 4 cases: block flex box keeps its right margin; flex row centres in its min-height; auto row stretches to the grid min-height; grid min-height reaches a 100%-tall flex item |
| `tests/inline-svg-143.test.ts` | 1 case: `<use>` of a symbol elsewhere in the page |
| `tests/find-in-page.test.ts`, `tests/page-selection.test.ts` | Expected highlight tops for the new offset |
| `tests/generated-content-144.test.ts` | `::before` bullet compared by baseline with the item's text, not by box top |

## Files Created
| File | Purpose |
|------|---------|
| `doc/2026-12-20-nova-text-centring-npr-icons.md` | This change log |

## Test Results
Each new case failed before its fix:
```
inline-text-168:  × tall line-height centres the text (abc@0,10), × flex box with its line-height centres bare text (abc@0,11),
                  × inline-block below the baseline grows the line
grid-layout-176:  × block flex box keeps its right margin in a shrink-to-fit item, × flex row centres its items in its min-height,
                  × auto row stretches to the grid min-height, × grid min-height reaches a 100%-tall flex item
inline-svg-143:   × a <use> of a symbol elsewhere in the page brings the symbol into the image
```
Full suite (`npx vitest run`, idle machine): `Test Files 392 passed (392)`, `Tests 11721 passed (11721)`.
`npx tsc --noEmit -p .`: no errors outside `src/browser/service-worker/*`.

## Verification
Debug build on the OnePlus Pad (`adb install -r`, data kept):
- NPR: the Donate label fits its red button, centred, with its heart. The header, section and audio icons are drawn, including ▶ and + PLAYLIST.
- Google: the ALL / IMAGES tabs are level with the menu icon; "Sign in" is centred in its button.
- Wikipedia "Moon" and BBC News: no regressions.
- NPR audio buttons: label still at the top of the button (see fix 7, still open).
- Stack Overflow, Amazon, Reddit and Reuters were shown by the system WebView (compatibility mode), so they are not engine checks.
