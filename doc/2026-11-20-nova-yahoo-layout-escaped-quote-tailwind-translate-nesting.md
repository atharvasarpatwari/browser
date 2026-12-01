# Nova: Yahoo's Broken Layout: an Escaped Quote Swallowed Half the Stylesheet, Tailwind Translates Never Moved, Nested `@media` Was Dropped

**Date:** 2026-11-20
**Session:** "keep improving the nova app and update analytics.html and test on device" (follows `2026-11-20-nova-yahoo-freeze-selector-parser-loop.md`)
**Status:** Completed. Found off-device at the OnePlus Pad's viewport; verified on the Pad.

---

## Summary
Once Yahoo stopped freezing, it drew wrongly on the OnePlus Pad: a white strip down the left third and mostly empty dark content. Rendering Yahoo's saved page off-device at the Pad's viewport (1070×620 CSS px, dpr 2.25) showed three engine bugs, all fixed here: Nova read only 2,476 of the big stylesheet's 4,745 top-level rules, no Tailwind v3 `translate-*` class moved anything, and `@media` nested inside a style rule was dropped. On the Pad, Yahoo now shows its desktop header (logo, search box, Home/News/Finance/Sports/More, Mail) with no white strip, and it was ready in 5.8–9.1 s, against 79 s before (5 runs). The re-run of the other sites found NYTimes serving a DataDome bot check (403, blank page). That check now opens in compatibility mode, like Cloudflare's since 2026-11-19.

## Root Causes
### 1. An escaped quote in a class name opened a "string" that swallowed the rest of the stylesheet
**File:** `src/browser/rendering/css5/parser.ts`
**Problem:** Yahoo's 573 KB stylesheet has Tailwind classes such as `.bg-\[url\(\'https\:\/\/s\.yimg\.com\/…\'\)\]`. Outside a string, `\'` is an escaped character of the name (CSS Syntax §4.3.7). Every text scanner in the robust parser (nesting flattener, block splitter, rule reader) took the `'` for a string start. The closing `\'` was escaped too, so the "string" ran on and swallowed the rest of the file. Nova kept 2,476 of 4,745 top-level rules and 9 of 64 `@media` blocks. Among the lost rules were every `md:` and `lg:` rule (`md:hidden`, `lg:hidden`, `md:flex`, …). The tablet therefore got Yahoo's phone header, its hidden phone bars, and its side menu's wrapper.
**Fix:** before scanning, an escaped quote, brace or semicolon outside a string is rewritten as its hex escape (`\'` → `\27 `). This is the same character to CSS, and no scanner mistakes it for a delimiter. Doing it once at the entry point covers all 15 scanners; patching each would have been a larger diff.
```ts
function hexEscapeDelimiters(css: string): string {
  if (!/\\['"{};]/.test(css)) return css;
  …
  if (ch === '\\' && i + 1 < css.length) {
    out += !quote && `'"{};`.includes(next) ? `\\${next.charCodeAt(0).toString(16)} ` : ch + next;
```
After the fix: 4,740 top-level rules, all 64 `@media`.

### 2. Tailwind v3's translate chain was not "only translations", so it never moved the box
**File:** `src/browser/rendering/layout-engine.ts`
**Problem:** `applyStaticTranslation` moves a box only when its transform is made of translations alone (rotation, scale and skew are not drawn). Tailwind v3 writes every `translate-*` class as `translate(var(--tw-translate-x),var(--tw-translate-y)) rotate(var(--tw-rotate)) skewX(…) skewY(…) scaleX(…) scaleY(…)`. With the default variables this computes to `translate(-100%,0) rotate(0) skewX(0) skewY(0) scaleX(1) scaleY(1)`, which was rejected, so nothing moved. Yahoo's slide-out menu (`fixed left-0 w-[320px] bg-white -translate-x-full`) stayed open over the left of the page. The same applies to every Tailwind v3 site's `-translate-x-1/2` centring and its slide-in panels.
**Fix:** identity functions (`rotate(0)`, `skewX(0deg)`, `scaleX(1)`, `scale(1, 1)`, …) are removed before the check. A real rotation or scale still blocks the shortcut, as before.
```ts
const IDENTITY_TRANSFORM_FN = /\b(?:rotate[xyz]?|skew[xy]?)\(\s*[-+]?0*\.?0*(?:deg|rad|grad|turn)?…\)|\bscale[xyz]?\(\s*1(?:\.0*)?…\)/gi;
const transform = style.get('transform')?.replace(IDENTITY_TRANSFORM_FN, '').trim();
```

### 3. CSS nesting: nested `@media` joined into the selector; selector lists joined as text
**File:** `src/browser/rendering/css5/parser.ts`
**Problem:** the nesting flattener treated `@media (min-width:640px)` inside a style rule as a nested selector. It produced `.p @media (min-width:640px)`, which since yesterday's fix is dropped (before that, it looped forever). The flattener also joined selector lists as plain text: `.a, .b { .c {} }` became `.a, .b .c`, which styled every `.a` itself, and `.p { .x, .y {} }` became `.p .x, .y`.
**Fix:** a nested at-rule wraps its parent (CSS Nesting §3.2): `.p { @media (q) { … } }` is emitted as `@media (q) { .p { … } }`, and the at-rule's own parse flattens whatever is inside it. Lists on either side multiply out (`.a .c, .b .c`), with `&` substituted per item.

### 4. NYTimes' DataDome bot check drew a blank page in the engine
**File:** `src/ui/components/compat-controller.ts`
**Problem:** in the site re-run, NYTimes answered Nova with `403` plus an interstitial from `geo.captcha-delivery.com` (DataDome), and the engine drew it blank in 0.6 s. `isBotChallenge` knew only Cloudflare's `cf-mitigated: challenge`.
**Fix:** DataDome marks its block/captcha responses with `x-dd-b` (here `x-dd-b: 2`), so that header also counts as a bot check. Its everyday headers (`x-datadome: protected`, `server: DataDome`) are on normal pages too, so they do not count.
```ts
if ((n === 'cf-mitigated' && /challenge/i.test(value)) || n === 'x-dd-b') return true;
```
On the Pad, NYTimes now opens in compatibility mode with the real front page (6 trackers blocked). Its cookie banner was left for the user.

## How it was found
- The Pad screenshot after yesterday's fix showed a white strip down the left third and dark, mostly empty content.
- Rendering the saved Yahoo page and its 9 real stylesheets through `PageRenderer` at 1070×620, then dumping the box tree, showed:
  - the white strip was `nav#expanded-sidebar-nav-uh`: fixed, 320 px wide, white, and not translated off screen;
  - phone-only elements (`md:hidden`) were still shown.
- `md:hidden` was missing from the parsed rules. Counting them showed parsing stopped right after `.bg-[linear-gradient(…)]`, and the next rule is the escaped-quote class.
- The menu's computed transform was right, but layout refused the chain because of the identity functions.

## Not changed (recorded)
- **Percentages in the animated-transform paint path** (`parseTransform` resolves `translate(-100%)` as −100 px with no reference box). Only transitions and animations use it, and static transforms go through layout, which resolves percentages correctly.
- **`stripComments`** is a plain regex that would also cut a `/*` inside a string. No site seen is affected.
- **Specificity of nested rules** under a list parent: each item keeps its own specificity instead of `:is()`'s maximum.
- **Yahoo's stories stay placeholders.** The lead story and the "For You" cards are grey skeletons, and the right column is empty. Yahoo fills them from its scripts after load, which is a script problem separate from the CSS.
- **Microsoft draws a blank white page** although the Pad gets the real homepage, with many script errors (`$ is not a function`, `Cannot call a class as a function`, `Expected RParen, got Identifier ("target")`). It is the same with yesterday's engine (an APK built with `parser.ts` and `layout-engine.ts` at HEAD), so this is not a regression.
- **Test-path note:** calling `novaNative.navigate` from CDP while a compatibility page is on screen leaves that page up. The app's own path (address bar, links from other apps) closes it first (`BrowserViewModel.navigate`), so users are not affected. Timings below opened sites through Android's open-link path when needed.
- **Slow sites:** Netflix 37 s, CNN 34 s, Apple 20 s on the Pad.

## Files Modified
| File | Change |
|------|--------|
| `src/browser/rendering/css5/parser.ts` | `hexEscapeDelimiters` before scanning; a nested at-rule wraps its parent rule; nesting selector lists multiply out |
| `src/browser/rendering/layout-engine.ts` | `IDENTITY_TRANSFORM_FN` stripped before the "only translations" check |
| `src/ui/components/compat-controller.ts` | `isBotChallenge` also spots DataDome's `x-dd-b` |
| `tests/compat-mode-219.test.ts` | DataDome case: block response detected, everyday DataDome headers not |

## Files Created
| File | Purpose |
|------|--------|
| `tests/yahoo-css-220.test.ts` | 12 cases through `PageRenderer`: escaped quote/brace/semicolon (Yahoo's class, then `md:hidden` applies), Tailwind translate chain moves a fixed 320 px menu to x = −320 (real rotate/scale still blocked), nested `@media`/`@supports`, rule inside a nested `@media`, selector lists |
| `doc/2026-11-20-nova-yahoo-layout-escaped-quote-tailwind-translate-nesting.md` | this change log |

## Test Results
```
npx vitest run tests/yahoo-css-220.test.ts      -> 12 passed
  parser.ts nesting change reverted           -> 6 of the 7 nesting cases fail
  hexEscapeDelimiters call removed            -> both "rules after an escaped quote" cases fail
  IDENTITY_TRANSFORM_FN strip removed         -> "slide-out menu sits off screen" fails (x = 0, not -320)
npx vitest run tests/compat-mode-219.test.ts    -> 12 passed (new DataDome case)
npx tsc --noEmit -p .                           -> exit 0
npx vitest run (before the DataDome change)     -> Test Files 358 passed (358); Tests 11577 passed (11577)
npx vitest run (final)                          -> Test Files 358 passed (358); Tests 11578 passed (11578)
vite build; copy-web; gradlew :app:assembleDebug -> exit 0 (Gradle's own exit code; the earlier `| tail` form hid it)

Off-device, Yahoo's saved page + 9 real stylesheets at 1070x620, dpr 2.25 (temporary probes, deleted):
  top-level rules of the 573 KB sheet: 2,476 -> 4,740 of 4,745; @media blocks 9 -> 64
  header: phone layout (md:hidden bar shown, sidebar nav at x 0..320) -> desktop (logo, 366 px search, nav)
  at 800 px the menu's transform computes to translate(-100%,0) rotate(0) skewX(0)... and layout now moves it to x = -320

OnePlus Pad Go (debug build), [nova-timing] ready:
  yahoo.com          6,944 / 5,883 / 9,124 / 5,823 / 7,572 ms (79,314 ms on 2026-11-20 before this change);
                     desktop header, no white strip; stories still placeholders (scripts)
  cnn.com           33,661 ms   (37,724)
  nytimes.com        DataDome 403 -> blank in the engine; after the fix: compatibility mode, real front page
  bing.com           2,004 ms   (3,627)
  duckduckgo.com     5,010 ms   (2,637)
  apple.com         20,427 ms   (21,907)
  microsoft.com     10,201 ms   blank white page, same with yesterday's engine (A/B APK)
  netflix.com       36,685 ms   (41,389)
```
