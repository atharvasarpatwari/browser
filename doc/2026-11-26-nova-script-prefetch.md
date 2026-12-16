# Script Prefetch: Scripts and Module Imports Requested as Soon as the HTML Is Parsed

**Date:** 2026-11-26
**Session:** "next": GitHub's scripts phase (27.6 s on the OnePlus Pad, after the style speed-up)
**Status:** Completed (GitHub scripts 27.6 s → 4.0 s; ready 58 s → 38 s first load, 25.7 s second)

---

## Summary
Offline, with every file cached, GitHub's scripts ran in a second or two, so the device's 27.6 s was waiting on the network. A logcat timeline of the Pad showed GitHub's entry scripts were first requested **28.7 s** into the load. Script downloads began only when script execution began: after the stylesheets were fetched (14.7 s in that run), the style was computed, and the first layout and paint. Module dependencies were requested later still, one import level at a time. A browser's preload scanner requests them at once.

Nova now starts every allowed script download right after the HTML is parsed (`prefetchScripts`). For module scripts it also follows their static `import`s, through a quick scan and the page's import map, so the whole module graph downloads while the CSS loads and the style is computed. The script phase and the module loader take the files from that cache, so each file is fetched once.

## Root Cause
**File:** `src/browser/engine/page-renderer.ts`
**Problem:** `executeAllScripts` built its `downloads` map, the first request for any script, only after `render()` had finished the html, css, style, layout, paint and frame phases. The module loader fetched each import level only after the previous one had arrived and been parsed.
**Fix:**
- `prefetchScripts(baseUrl)` runs right after the `html` phase.
- It requests each allowed external script once, skipping `nomodule` and data blocks.
- For module scripts, inline ones included, it scans static imports, resolves them against the module or the import map, and fetches them recursively (up to 8 levels deep and 400 files).
- `executeAllScripts` and the module loader's `fetchSource` read from that cache first.
- Address checks (security layer, CSP `script-src`, blockers) moved into one `scriptUrlFor()` used by the prefetch and the script phase.
- `readImportMap()` became a shared helper.

## Measurements (OnePlus Pad, `[render]` phases)
| GitHub | css | style | scripts | style2 | ready |
|---|---|---|---|---|---|
| 2026-11-26 morning (before both fixes) | 4,210 | 14,541 | 22,301 | 13,377 | 60.3 s |
| after the style speed-up | 4,083 | 9,768 | 27,636 | 9,076 | 58.1 s |
| **after prefetch, first load** | 4,319 | 10,008 | **3,959** | 9,641 | **38.1 s** |
| **after prefetch, second load** | 4,310 | 8,798 | **5,792** | 2 | **25.7 s** |

GitHub had 0 script errors. Other sites: BBC 9.0 s (1 known error); MDN 14.9 s on the first load after restart, of which 9.7 s is the "css" phase, stylesheet download time seen before (1.3–1.7 s once cached).

## Files Modified
| File | Change |
|---|---|
| `src/browser/engine/page-renderer.ts` | `prefetchScripts` (after the html phase), `scriptUrlFor`, `readImportMap`, `staticImportSpecifiers`; the script phase and module loader use the prefetch cache |

## Files Created
| File | Purpose |
|---|---|
| `tests/script-prefetch-226.test.ts` | with a slow stylesheet, the classic script, the module script, its relative import and its import-map import are all requested before the stylesheet arrives, once each, and the page still runs (fails without the change) |

## Test Results
```
npx vitest run tests/script-prefetch-226.test.ts → 1 passed (fails with page-renderer.ts reverted)
npx tsc --noEmit -p .  → exit 0
npx vitest run         → 375 files, 11,689 tests passed
OnePlus Pad (unlocked): debug APK installed (install -r); GitHub 38.1 s / 25.7 s ready, 0 script errors
```

## Next
- **GitHub's remaining time:** style (8.8–10 s) and style2 (9.6 s on a first load), plus about 4 s of CSS. The cascade itself (`computeComputedStyles`) and garbage collection lead the profile.
- **style2:** a full restyle after scripts when they touch the root; worth checking why it is sometimes 9.6 s and sometimes 2 ms.
