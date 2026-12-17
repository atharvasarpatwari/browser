# Nova Android: Bot-Check Pages Open in Compatibility Mode (Stack Overflow), and the Remaining-Sites Re-run

**Date:** 2026-11-19
**Session:** "keep improving the nova app and update analytics.html and test on device"
**Status:** Completed for Stack Overflow. Yahoo freezes the engine (recorded, next). Tested on the Android emulator (the OnePlus Pad was not connected).

---

## Summary
The 9 major sites not re-run since the stale-page fix were run on the emulator. Stack Overflow's blank page turned out to be Cloudflare's bot check ("Just a moment…"), which needs a full browser engine. Such pages now open in compatibility mode, where the check runs as in any browser; Stack Overflow then loads. Yahoo freezes the engine's thread and blocks everything after it.

## Re-run (emulator, debug build, typed one after another)
| Site | Result |
|---|---|
| stackoverflow.com | `ready` in 2.5 s but **blank** → Cloudflare challenge (fixed below; now loads in compatibility mode) |
| cnn.com | no `ready` within 90 s |
| nytimes.com | `ready` in 45 s |
| yahoo.com | stuck on "Loading yahoo.com…"; the WebView's JavaScript stopped answering (CDP timed out) |
| bing.com, duckduckgo.com, apple.com, microsoft.com, netflix.com | **not tested**: the engine was still frozen by Yahoo |

## Root Cause
### 1. Cloudflare's bot check was drawn by Nova's engine, which cannot run it
**Found with:** the new Developer tools (Elements: `body > div.main-wrapper > div.main-content > noscript, script`), then `curl`: HTTP 403, `<title>Just a moment...</title>`, `challenge-platform`, and the header **`Cf-Mitigated: challenge`**.
**Problem:** the check is a script built for a full browser engine; Nova's interpreter cannot complete it, so the page stayed blank.
**Fix:** a response marked `cf-mitigated: challenge` marks its tab (`needsCompat` in the tab state), and the Android shell opens that tab's page in compatibility mode, as it does for its listed sites; there the system WebView runs the check like any browser (nothing is faked or skipped). Back out of it steps past the challenge page, as for listed sites. The Windows app opens its compatibility view the same way.

```ts
// src/ui/components/compat-controller.ts
function isBotChallenge(headers: ReadonlyMap<string, string>): boolean {
  for (const [name, value] of headers) if (name.toLowerCase() === 'cf-mitigated' && /challenge/i.test(value)) return true;
  return false;
}
// browser-window.ts: on the engine's pageLoadFetched, mark / unmark the active tab; snapshot tab field `needsCompat`
```
```kotlin
// BrowserViewModel.applySnapshot
if (active != null && !incognito.value && !compatActive && (needsCompat(active.url) || active.needsCompat) && …) openCompat(active.url)
```

## Files Modified
| File | Change |
|------|--------|
| `src/ui/components/compat-controller.ts` | `isBotChallenge` |
| `src/ui/pages/browser-window.ts` | `pageLoadFetched` → `challengedTabs`; `needsCompat` in the tab snapshot; Windows opens its view |
| `android/app/src/main/java/com/nova/browser/model/Tab.kt` | `needsCompat` |
| `android/app/src/main/java/com/nova/browser/BrowserViewModel.kt` | parses it; opens compatibility mode for it; Back steps past it |
| `tests/compat-mode-219.test.ts` | header detection |
| `tests/search-integration.test.ts` | a challenge response marks the tab; the next ordinary page clears it |

## Files Created
| File | Purpose |
|------|--------|
| `doc/2026-11-19-nova-android-bot-check-pages-compat-site-rerun.md` | this change log |

## Test Results
```
npx tsc --noEmit -p .                         -> exit 0
npx vitest run tests/compat-mode-219.test.ts tests/search-integration.test.ts -> 156 passed
npx vitest run                                -> Test Files 356 passed (356); Tests 11560 passed (11560)
gradlew :app:testDebugUnitTest :app:assembleDebug -> exit 0

Android emulator (NovaEmu), debug build:
  stackoverflow.com typed → compatibility mode opened by itself; Cloudflare "Performing security verification…
  Verifying..." ran in the system WebView (not touched) and passed; Stack Overflow's Newest Questions page loaded,
  6 requests blocked.
```

## Not done (recorded)
- **Yahoo freezes the engine** (its JavaScript thread stops answering, later navigations cannot start): the most serious open problem; needs an offline reproduction to find the hot loop. Next.
- CNN (no `ready` in 90 s) and NYTimes (45 s) are slow; Bing, DuckDuckGo, Apple, Microsoft, Netflix still to re-run (after the Yahoo fix).
- Only Cloudflare's header is recognised; other bot-check services are not.
- Not checked on the OnePlus Pad (not connected).
