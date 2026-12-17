# Nova Android: Nova Search Is the Search Engine (Indexing On, Backfill, Search Words in the Address Bar)

**Date:** 2026-11-20
**Session:** "its still using google search engine but i want nova search engine" (follows `2026-11-20-nova-yahoo-layout-escaped-quote-tailwind-translate-nesting.md`)
**Status:** Completed. Verified on the OnePlus Pad.

---

## Summary
Searches typed in the Android app went to Google. The Settings list offered only Google, DuckDuckGo, Bing and Brave, with Google as the default. Nova's own search page (`nova://search`, built for the Windows app) already rendered inside the Android WebView, but nothing sent searches to it, and page indexing was deliberately off on Android.

What changed:
- "Nova Search" is now the first option in Settings and the default.
- Existing installs switch to it once.
- Indexing is on by default, and existing history and bookmarks are indexed in the background.
- The address bar shows the search words instead of `nova://search?q=…`.

The user chose "On + backfill" and "Switch to Nova once" when asked.

Nova Search finds only what Nova has indexed (pages visited or saved on the device). It is not a web-wide search. The results page keeps its "Search elsewhere" row (DuckDuckGo, Google, Bing, Ask Nova AI).

## Changes
### 1. "Nova Search" engine option, default, one-time switch
**File:** `android/app/src/main/java/com/nova/browser/Settings.kt`
- `SearchEngine.NOVA("Nova Search", "nova://search?q=%s")`, first in the list.
- Unknown or missing stored ids now fall back to it instead of Google.
- `NovaSettings` init: once (`novaSearchSwitchDone`), the stored engine becomes `NOVA`. A choice made in Settings after that sticks.
```kotlin
if (!prefs.getBoolean(KEY_NOVA_SEARCH_SWITCH, false)) {
    prefs.edit().putString(KEY_SEARCH_ENGINE, SearchEngine.NOVA.name).putBoolean(KEY_NOVA_SEARCH_SWITCH, true).apply()
}
```
A typed query resolves to `nova://search?q=<encoded>` (`UrlInputResolver`, unchanged). Kotlin's `navigate` hands it to the engine (not a compatibility site), and `BrowserWindowPage.renderSearchPanel` draws the results.

### 2. Indexing on by default everywhere
**Files:** `src/ui/components/search-subsystem.ts`, `src/ui/pages/search-page.ts`, `src/ui/pages/settings-page.ts`, `src/ui/pages/browser-window.ts`
- `archiveEnabledByDefault()` returned false when `NovaStateBridge` was present, which kept Android opt-in. It is replaced by `ARCHIVE_ON_BY_DEFAULT = true`.
- The user's own setting still wins.
- Turning indexing off and "Clear archive" are under "Search settings" on the results page.

### 3. History and bookmarks backfill inside the Android app
**Files:** `src/ui/pages/browser-window.ts`, `src/ui/pages/search-integration.ts`
- `fetchDocument` was `undefined` under `hideChromeUI` (the Android shell), out of concern for the fetch bridge's queue. That queue has 8 slots (`NovaFetchBridge`, `newFixedThreadPool(8)`). The backfill takes at most one: one document at a time, with a 1.5 s gap and a cap of 300 per session. So the gate is gone.
- The automatic start (20 s after the archive loads) is skipped on mobile data or with Data Saver on (`navigator.connection.type === 'cellular' || saveData`). Turning indexing on from the results page still starts it.
- `ponytail:` the connection is checked at start only.

### 4. The address bar shows the search words
**File:** `android/app/src/main/java/com/nova/browser/ui/components/BottomChrome.kt`
- `novaSearchQuery(url)` decodes `q` from a `nova://search?` address and returns null for anything else, or when the address is malformed.
- On a Nova Search page, the bar shows "🔍 weather today" instead of "ⓘ nova://search?q=weather%20today". The search icon replaces "Not secure".
- Tapping the bar opens those words for editing, already selected.

## Not changed (recorded)
- **Duplicate results:** Bing appeared twice (the same page indexed under two addresses, e.g. with and without `?toWww=1&redig=…`). Addresses could be normalized before indexing.
- **Address-bar suggestions** (Kotlin `AddressSuggestions`) do not include Nova index hits yet. They offer history, bookmarks and "Search for …".
- **Kotlin's home page** has no first-run notice about indexing. The desktop notice is DOM on the web home page. The results page states the index size and backfill progress, and has the off switch.

## Files Modified
| File | Change |
|------|--------|
| `android/app/src/main/java/com/nova/browser/Settings.kt` | `NOVA` engine, default, one-time switch |
| `android/app/src/main/java/com/nova/browser/ui/components/BottomChrome.kt` | `novaSearchQuery`: search words shown and edited instead of the address |
| `android/app/src/test/java/com/nova/browser/SettingsTest.kt` | default is Nova; Nova search address; one-time switch then choice sticks (map-backed SharedPreferences); search words decoding |
| `src/ui/components/search-subsystem.ts` | `ARCHIVE_ON_BY_DEFAULT = true` replaces the Android opt-out |
| `src/ui/pages/search-page.ts`, `src/ui/pages/settings-page.ts` | use `ARCHIVE_ON_BY_DEFAULT` |
| `src/ui/pages/browser-window.ts` | `fetchDocument` no longer desktop-only; comments |
| `src/ui/pages/search-integration.ts` | `onMeteredConnection()`: no automatic backfill start on mobile data / Data Saver |
| `tests/search-integration.test.ts`, `tests/search-page.test.ts` | the Android-shell cases now expect indexing on |

## Files Created
| File | Purpose |
|------|--------|
| `doc/2026-11-20-nova-android-nova-search-default.md` | this change log |

## Test Results
```
npx tsc --noEmit -p .                                   -> exit 0
npx vitest run tests/search-integration.test.ts tests/search-page.test.ts -> 175 passed
  (before updating them: the two "off inside the Android shell" cases failed, as intended by the change)
npx vitest run                                          -> Test Files 358 passed (358); Tests 11578 passed (11578)
gradlew :app:testDebugUnitTest :app:assembleDebug       -> exit 0; Kotlin unit tests 54, failures 0
  SettingsTest 6 passed (first run: my malformed-escape case used %E0, which Java decodes to U+FFFD; changed to %zz)

OnePlus Pad Go (debug build):
  shared_prefs/nova.xml after the update: searchEngine=NOVA, novaSearchSwitchDone=true (was Google)
  nova://search?q=yahoo: "Nothing is indexed yet" -> 30 s later "Adding your history and bookmarks to the index: 6 of 31",
    "3 pages in your Nova index", Yahoo result with a text snippet
  typed "weather today" in the address bar -> Nova Search: "About 6 results · 10 pages in your Nova index",
    BBC / Yahoo / Microsoft with snippets; backfill 17 of 31
  typed "nova browser engine" -> "About 5 results (0.01 seconds) · 15 pages in your Nova index";
    address bar shows "🔍 Nova browser engine"; tapping it opens those words selected
```
