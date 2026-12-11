# Nova Search: One Page Under Several Query Strings Showed Once per Visit (Bing)

**Date:** 2026-11-20
**Session:** "keep improving the nova app and update analytics.html and test on device" (follows `2026-11-20-nova-android-nova-search-default.md`)
**Status:** Completed. Verified on the OnePlus Pad.

---

## Summary
On the Pad, the Nova Search results for "nova browser engine" listed Bing twice. The archive and the result merge are both keyed by address including the query string. Bing redirects its home page to `www.bing.com/?toWww=1&redig=<random>` with a new value on every visit, so each visit became another index entry and another result. Now the same address up to the query, with the same title, counts as one page: the newer visit replaces the older one in the index, and the results list shows each page once, including duplicates stored before.

## Root Cause
### 1. Pages were told apart by their full address, query string included
**Files:** `src/browser/search/bm25-index.ts`, `src/browser/search/nova-results.ts`, `src/browser/omnibox/omnibox.ts`
**Problem:**
- `Bm25Index.upsert` replaced only the entry with the same `canonicalUrl` (host without `www.`, path, query).
- `mergeResults` used the same key.
- Result: `?toWww=1&redig=D38D…` and `?toWww=1&redig=757F…` were two pages. The Pad's links, read over CDP, showed both.

**Fix:** `samePageKey(url, title)` = canonical address without the query, plus the lower-cased title. It is null when there is no title, so untitled pages on one path are never merged.
- `upsert` removes live entries with the same key. Titles are compared first, so the scan stays cheap.
- `mergeResults` skips a result whose address or page key it has already shown.

Pages whose query picks different content keep their own titles ("cats - Search", "dogs - Search") and stay separate.
```ts
function samePageKey(url: string, title: string): string | null {
  const t = title.trim().toLowerCase();
  return t ? `${canonicalUrl(url).split('?')[0]}|${t}` : null;
}
```
`ponytail:` pages that share a path and a title (a shop's `?id=` pages all titled "Shop") count as one; key on content if that shows up.

## Not changed (recorded)
- **The index count** ("15 pages in your Nova index") still includes the duplicate stored before this fix, until the next Bing visit replaces it. Results already show it once.
- **Address-bar suggestions on Android** still do not include Nova index hits (Kotlin `AddressSuggestions`).

## Files Modified
| File | Change |
|------|--------|
| `src/browser/omnibox/omnibox.ts` | `samePageKey` (exported next to `canonicalUrl`) |
| `src/browser/search/bm25-index.ts` | `upsert` replaces older entries of the same page |
| `src/browser/search/nova-results.ts` | `mergeResults` shows each page once by address or page key |

## Files Created
| File | Purpose |
|------|--------|
| `tests/same-page-221.test.ts` | Bing's two `redig` visits are one index entry and one result (also from history); different titles and untitled pages on one path stay separate; key rules |
| `doc/2026-11-20-nova-search-same-page-once.md` | this change log |

## Test Results
```
npx tsc --noEmit -p .                                -> exit 0
npx vitest run tests/same-page-221.test.ts tests/nova-results-217.test.ts tests/bm25-index.test.ts
  tests/bm25-persisted.test.ts tests/bm25-equivalence.test.ts tests/search-archive.test.ts -> 88 passed
  with bm25-index.ts and nova-results.ts at HEAD    -> 2 of the 4 new cases fail (index replacement, result merge)
npx vitest run                                       -> Test Files 359 passed (359); Tests 11582 passed (11582)
vite build; copy-web; gradlew :app:assembleDebug     -> exit 0

OnePlus Pad Go, typed "nova browser engine" in the address bar:
  before: About 5 results; links bing.com/?toWww=1&redig=D38D9E8D…, bing.com/?toWww=1&redig=757F50D3…, github.com, duckduckgo.com, adblock.turtlecute.org
  after:  About 4 results; links bing.com/?toWww=1&redig=D38D9E8D…, github.com, duckduckgo.com, adblock.turtlecute.org
```
