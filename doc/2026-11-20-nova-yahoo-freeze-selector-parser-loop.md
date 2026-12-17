# Nova: Yahoo Froze the Whole Browser — the Selector Parser Looped Forever on a Colon

**Date:** 2026-11-20
**Session:** "keep improving the nova app and update analytics.html and test on device" (follows `2026-11-19-nova-android-yahoo-freeze-investigation.md`)
**Status:** Completed. Reproduced on the OnePlus Pad and off-device; fixed and verified on the Pad.

---

## Summary
yahoo.com froze Nova on the OnePlus Pad (the app's JavaScript stopped answering; every later navigation failed; restarting reopened Yahoo and froze again). The earlier emulator investigation could not tell it from an overloaded emulator. On the Pad the engine's log stopped right after a 573 KB stylesheet arrived; rendering Yahoo off-device with that stylesheet hung the same way, and pausing it under Node's inspector showed the selector parser looping forever.

## Root Cause
### 1. `consumeCompoundSelector` never advanced past an unreadable colon
**File:** `src/browser/rendering/css5/parser.ts`
**Problem:** in the `:` branch, a colon followed by another colon, a name or a function is consumed; anything else fell through to `continue` without moving `pos`, so the loop read the same colon forever. Yahoo's stylesheet nests `@media` inside style rules (CSS nesting); the main parser's flattener turned
```css
#nca-homepage [class*="stream-"] .videocube.syndicateditem { … @media (min-width:640px) { … } }
```
into the selector text `*#nca-homepage *[class*="stream-"] *.videocube.syndicateditem media min-width:640px`, a colon before a number. Three such rules froze the engine's thread inside `applyComputedStyles → buildCss5Stylesheet → parseSelector`.
**How it was found:** Pad logcat (last line `resolve#4 … textLen=573528`, the stylesheet), an off-device render with Yahoo's real stylesheets (heartbeat stopped), then `Debugger.pause` under `vitest --inspect`: all three pauses in `consumeCompoundSelector` (`parseSelector ← buildCss5Stylesheet ← applyComputedStyles ← render`); a temporary log in the new branch printed the three selectors.
**Fix:** an unreadable colon makes the selector invalid (the CSS spec drops the rule): the parser stops at once and `parseSelector` returns `null`, which every caller already treats as "skip".
```ts
} else {
  this.invalidSelector = true;
  this.pos = this.tokens.length;
  break;
}
// parseSelector: return this.invalidSelector ? null : selector;
```

## Not changed (recorded)
- **Nested `@media` inside style rules** is still flattened into the selector by the main CSS parser; those rules are now dropped instead of applied (Yahoo's three rules are layout tweaks for wide screens). Supporting CSS nesting with `@media` is a separate feature.
- **Session restore** reopening a page that froze the app (noted in the investigation) is not guarded; with this fix Yahoo no longer freezes.
- **Yahoo's layout on the Pad** is wrong once it loads: a white strip down the left third and mostly empty dark content (logo, search box, "Advertisement"). A rendering problem, separate from the freeze.
- **Slow sites:** Yahoo 79 s, Netflix 41 s, CNN 38 s, NYTimes 33 s, Apple 22 s on the Pad.

## Files Modified
| File | Change |
|------|--------|
| `src/browser/rendering/css5/parser.ts` | `invalidSelector`: an unreadable colon ends the selector, `parseSelector` returns `null` |

## Files Created
| File | Purpose |
|------|--------|
| `tests/css5-selector-colon-219.test.ts` | Yahoo's flattened selector and other colon cases return `null` (and return at all); ordinary pseudo-classes still parse; hangs with the fix reverted |
| `doc/2026-11-20-nova-yahoo-freeze-selector-parser-loop.md` | this change log |

## Test Results
```
npx vitest run tests/css5-selector-colon-219.test.ts   -> 5 passed
  with src/browser/rendering/css5/parser.ts reverted to HEAD -> hangs (timeout 60 s, exit 124)
Off-device Yahoo render (temporary probe, deleted), Yahoo's 9 real stylesheets incl. the 573 KB one:
  before: never finished (heartbeat stopped; killed after 10 min)
  after:  RENDER DONE 7114 ms (style 1199 · scripts 4052 · style2 971 ms)
npx tsc --noEmit -p .                         -> exit 0
npx vitest run                                -> Test Files 357 passed (357); Tests 11565 passed (11565)
gradlew :app:testDebugUnitTest :app:assembleDebug -> exit 0

OnePlus Pad Go, debug build, [nova-timing] ready per site (typed one after another; before = the 2026-11-19 runs):
  yahoo.com          79,314 ms   (before: froze the app; nothing after it could load)
  cnn.com            37,724 ms   (before: no ready in 90 s on the emulator)
  nytimes.com        32,912 ms   (before: 45 s on the emulator)
  bing.com            3,627 ms
  duckduckgo.com      2,637 ms
  apple.com          21,907 ms
  microsoft.com       6,668 ms   (re-run alone: the first run's CDP call reached Stack Overflow's compatibility WebView)
  netflix.com        41,389 ms
  stackoverflow.com  compatibility mode (Cloudflare check), as fixed on 2026-11-19
Before the fix, on the same Pad: yahoo.com no ready in 90 s, the app's JavaScript unreachable, the other 8 sites
could not be opened; restarting Nova reopened Yahoo and froze again.
```
