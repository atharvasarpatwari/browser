# Style Speed-up: ::before/::after Only Cascade When a Rule Sets `content`; Lone Pseudo-Element Selectors Fixed

**Date:** 2026-11-26
**Session:** "next": GitHub took 59 s to be ready on the OnePlus Pad
**Status:** Completed (style ~9 s faster on GitHub; scripts are now its main cost)

---

## Summary
GitHub's load on the Pad broke down as follows (Nova's own `[render]` log):

| Phase | Time |
|---|---|
| html | 0.1 s |
| css | 4.2 s |
| style | 14.5 s |
| layout | 1.3 s |
| scripts | 22.3 s |
| style2 (after scripts) | 13.4 s |
| layout2 | 1.0 s |

An offline CPU profile of the same render (Node, real HTML/CSS/JS) showed about 60% of the time in style computation. 30% was computing `::before`/`::after` styles: every element ran two full pseudo-element cascades, almost always to find that no box exists. With a pseudo-element index, GitHub's style passes on the Pad dropped to 9.8 s + 9.1 s, about 9 s less. Offline the whole render went from 59 s to 41.5 s. The profile also exposed an older selector-parsing bug that dropped or misapplied pseudo-element rules.

## Root Causes

### 1. Two full pseudo-element cascades per element
**File:** `src/browser/rendering/css5/cascade.ts` (`computePseudoElementStyles`, `ruleIndexFor`)
**Problem:** a `::before`/`::after` box exists only if `content` is set; its initial value `normal` generates none. But the cascade ran whenever any candidate rule targeted the pseudo-element. GitHub, like most CSS resets, has `*,*::before,*::after{box-sizing:border-box}`, which makes every element a candidate. Rules such as `.prc-components-Invisible-bKOcl :after{content:…}` end in a universal compound and are candidates for every element too.
**Fix:** the rule index keeps a second, small index of pseudo-element rules that set `content` (or `all`), per pseudo, bucketed by id, class and tag. The full cascade runs only when one of those rules actually matches the element. The result is the same: with no matching rule setting `content`, the cascade yields `normal`, which means no box.

### 2. A lone pseudo-element compound was dropped
**File:** `src/browser/rendering/css5/parser.ts` (`buildCompoundFromTokens`)
**Problem:** a compound made only of a pseudo-element (`::after`, or `:before` after a combinator) returned null. Two consequences:
- **`.inv ::after{content:…}`:** the rule lost its right side and was applied to `.inv` itself, so the wrong element was styled and the intended box was missing.
- **A top-level `:after{…}` / `::before{…}`:** the rule was dropped.

GitHub's CSS has several such rules.
**Fix:** a lone pseudo-element is a valid compound, with an implied `*`.

## Measurements

### OnePlus Pad, GitHub (`[render]` phases)
| | style | style2 | scripts | ready |
|---|---|---|---|---|
| before (2026-11-26, same morning) | 14,541 ms | 13,377 ms | 22,301 ms | 60.3 s |
| after | 9,768 ms | 9,076 ms | 27,636 ms | 58.1 s |

Style is about 9 s faster. Ready time hardly moved because scripts took about 5 s longer in this run: they now run more of GitHub's bundle, and network timing varies. **Scripts (27.6 s) are now GitHub's main cost.** Other sites after the change, with stylesheets cached: MDN ready in 1.3–1.7 s, Wikipedia 3.0–4.0 s, BBC 9.6 s (1 known error). An earlier MDN run at 13.5 s was stylesheet download time.

### Offline CPU profile, GitHub render (Node)
| | total | computePseudoElementStyles (inclusive) |
|---|---|---|
| before | 59.1 s | 30.4% |
| content-rule early exit | 47.1 s | 12.7% |
| + content-rule index | 41.5 s | 6.9% |

## Files Modified
| File | Change |
|---|---|
| `src/browser/rendering/css5/cascade.ts` | `bucketRules` helper; `contentCandidates` index; the pseudo-element cascade runs only when a matching rule sets `content` |
| `src/browser/rendering/css5/parser.ts` | a lone pseudo-element is a compound |
| `tests/generated-content-144.test.ts` | +2 tests: universal reset makes no boxes; a descendant `:after` with content boxes only matching elements; `content:none` overrides; the descendant rule no longer styles its ancestor; a top-level `:after` rule is kept (the parser test fails without the fix) |

## Test Results
```
npx vitest run tests/generated-content-144.test.ts → 11 passed (2 fail with parser.ts reverted)
CSS suites (pseudo/cascade/css5/before/counter/marker/selector) → 15 files, 667 passed
npx tsc --noEmit -p .  → exit 0
npx vitest run         → 374 files, 11,688 tests passed
OnePlus Pad: debug APK built and installed (install -r); GitHub 58.1 s ready, 0 script errors
```
