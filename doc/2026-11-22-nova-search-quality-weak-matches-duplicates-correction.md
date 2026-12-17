# Nova Search: Weak Matches Dropped, One Site's Duplicate Shown Once, "Showing results for" on Typos (Tested on the Pad)

**Date:** 2026-11-22
**Session:** "test nova search engine and improvise it not the bing" (follows `2026-11-22-nova-android-iterator-closing-map-iterables.md`)
**Status:** Completed. Tested on the OnePlus Pad against its real index (19 pages).

---

## Summary
Nova's own search engine (`nova://search`, BM25 over the full text of pages visited on the device) was tested on the Pad. Eight queries were driven over CDP and the results page was read back.

What worked:
- The right page came first for every query.
- A typo ("wikipeda") still found Wikipedia.
- Nonsense ("zzqxv") got the "did not match" page with "Search elsewhere".
- Each search took about 0.01 s.

Three faults, all fixed:
- **Noise.** "bbc news" listed 11 pages: BBC, then Yahoo, GitHub, X, Hacker News, Apple, Netflix and others. They matched "news" only loosely; the stemmer makes it "new", as in Apple's "New Music Daily". A question ("what is the free encyclopedia") listed every page with "free".
- **Duplicates.** microsoft.com and microsoft.com/en-in, with the same title, were listed twice.
- **Silent corrections.** A typo was corrected without saying so.

## Root Causes
### 1. Pages matching one word of a multi-word query were listed
**File:** `src/browser/search/nova-results.ts`
**Problem:** the archive ranks pages that match more query words first, but it kept every page matching any word. With a small personal index, the tail was mostly unrelated pages.
**Fix:** `relevant()`. When the best page matches every query word, a page needs at least two thirds of the words to be listed. Nothing is dropped for one-word queries, or when no page has every word. ponytail: a fixed share; a score gap could adapt per query.

### 2. One site's page under two addresses was listed twice
**File:** `src/browser/search/nova-results.ts`
**Problem:** results were deduplicated by canonical address and by `samePageKey` (same path, different query string). microsoft.com and www.microsoft.com/en-in have different paths and the same title.
**Fix:** a third key, site (without `www.`) plus exact title, for pages with a real title.

### 3. A corrected typo was not shown
**Files:** `src/browser/search/nova-results.ts`, `src/ui/pages/search-page.ts`
**Problem:** the archive matches a word one typo away ("wikipeda" → Wikipedia), but the page did not say so; the results looked unrelated to what was typed.
**Fix:**
- `correctedQuery()` replaces each query word that the top results do not contain with a word one edit away that they do contain.
- Stop words are never corrected. The first version turned "what" into "that"; this was caught on the Pad and fixed.
- The results page shows "Showing results for **wikipedia**".

## Not changed (recorded)
- **The stemmer** still turns "news" into "new". Indexes already saved on devices were built with it, so changing it would hide those pages until they are re-indexed. The cut-off removes the noise it caused.
- **The index holds only what was visited:** 19 pages on the Pad. The backfill adds history and bookmarks, at up to 300 per session.

## Tested on the OnePlus Pad
| Query | Before | After |
|---|---|---|
| wikipedia | 1 (Wikipedia) | 1 |
| bbc news | 11 (BBC first, then Yahoo, GitHub, X, HN, Wikipedia, Microsoft ×2, Netflix, Apple, …) | **1 (BBC)** |
| github | 3 (GitHub, HN, Ad Blocker Test) | 3 |
| wikipeda | 1, no notice | 1, **"Showing results for wikipedia"** |
| bbc nwes | — | 1, **"Showing results for bbc news"** |
| what is the free encyclopedia | 7 (Wikipedia, Yahoo, GitHub, Apple, …) | **1 (Wikipedia)**, no correction |
| microsoft | Microsoft listed twice | **once**, plus Bing |
| zzqxv | "did not match" page | same |

## Files Modified
| File | Change |
|------|--------|
| `src/browser/search/nova-results.ts` | `relevant()` cut-off; site+title duplicate key; `correctedQuery()` (skips stop words) |
| `src/ui/pages/search-page.ts` | "Showing results for …" line |

## Files Created
| File | Purpose |
|------|--------|
| `tests/nova-search-quality-222.test.ts` | 6 cases: "bbc news" lists BBC only; a question keeps its full match; no cut-off for one word or partial best; one site's two addresses once; corrections for "wikipeda" and "bbc nwes", none when spelt right or for stop words |
| `doc/2026-11-22-nova-search-quality-weak-matches-duplicates-correction.md` | this change log |

## Test Results
```
npx tsc --noEmit -p .                                   -> exit 0
npx vitest run tests/nova-search-quality-222.test.ts tests/nova-results-217.test.ts -> 14 passed
npx vitest run                                          -> Test Files 370 passed (370); Tests 11647 passed (11647)
gradlew :app:assembleDebug                              -> exit 0
OnePlus Pad, queries over CDP (scratchpad nova-search-test.mjs): see the table above.
```
