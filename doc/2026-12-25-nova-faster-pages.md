# Faster Pages: Nothing Is Worked Out Again Unless It Changed

**Date:** 2026-12-25
**Session:** Tablet checks for "Sharp, fast pages", and what they turned up
**Status:** Completed

---

## Summary
On the tablet the new drawing is sharp and fast. Pages still took long to appear, though, and NPR's first scroll stopped for 0.7 to 0.8 s whenever photos arrived. Profiles showed why: at every change Nova measured, styled and sorted the whole page again. Sizes, styles, text widths and the painting order are now kept until something they depend on changes, and a photo has its height before it arrives. The Guardian is ready after 5 to 10 s (22 to 25 this morning), CNN after 30 s (52), NPR after 28 s (45), BBC after 6 s (7 to 10).

## Root Causes
### 1. Every size was measured again at every change
**File:** `src/browser/rendering/layout-engine.ts`
**Problem:** Flex and grid containers lay out their items several times to learn their sizes. Widths were remembered for one layout only. Heights were not remembered at all, so each level of nesting multiplied the work: in a test page with nested grids one text was measured 1,706 times. On NPR, measuring was 5.5 of the 6.6 s that layouts after a change took.
**Fix:** `measureOnce()` keeps sizes per element. `forgetChanged()` drops those of every element that changed, and of everything around it, before the next layout. The test page now needs fewer than 60 measurements, and a single one after a change elsewhere.

### 2. A photo was 0 px tall until it arrived
**File:** `src/browser/rendering/layout-engine.ts`, `aspectRatioOf()`
**Problem:** NPR puts each photo into a wrapper with a fixed shape (`aspect-ratio`). The photo itself had no height until it was loaded, so each arrival laid out the whole page.
**Fix:** A picture as wide as such a wrapper gets the wrapper's shape at once. Its arrival is only a repaint.

### 3. Selectors walked up the page for every element
**File:** `src/browser/rendering/css5/selector.ts`, `cascade.ts`
**Problem:** To test `.a .b .c`, Nova compared the names with every ancestor of the element, 6.5 s on NPR.
**Fix:** `ancestorsExist()` first asks whether those tags, ids and classes occur above the element at all. Mostly they don't.

### 4. All styles were copied at every redraw
**File:** `src/browser/rendering/css-transitions.ts`
**Problem:** To notice a change that starts a transition, the style of every element was copied at every redraw (2.8 s on NPR).
**Fix:** A changed style is always a new `Map`, so keeping the map itself is enough.

### 5. The same words were measured again and again
**File:** `src/browser/rendering/formatting/text-measure.ts`
**Fix:** `CanvasTextMeasurer` keeps widths by font and text (2.5 s on NPR), at most 50,000.

### 6. Photos were read back from the graphics chip
**File:** `src/browser/image/decoder.ts`
**Problem:** 44 ms for each photo.
**Fix:** `getContext('2d', { willReadFrequently: true })` keeps the canvas in memory.

### 7. Each arriving photo had the painting order worked out again
**File:** `src/browser/rendering/paint-engine.ts`
**Problem:** `paintIncremental()` rebuilt the painting order, the page's height and the list of its elements every time.
**Fix:** `survey()` does that only when something was laid out or restyled, or while an animation runs.

### 8. The list for taps never stopped growing
**File:** `src/browser/rendering/layout-engine.ts`, `layoutIncremental()`
**Problem:** Each redraw added all boxes of the page to the list that finds the element under a finger, and kept the old ones: 51,554 entries after 60 changes on Hacker News.
**Fix:** The list starts anew with each layout: 819 entries.

### 9. Two drawing faults found on the way
- **Tables shared their cells' widths.** Cells that Nova adds itself have the same names in every table (`anon-cell-0`), and widths were remembered by name. They now belong to the element.
- **A text that a script emptied stayed on the page.** `paintIncremental()` skipped elements without a size and kept their old commands.

## On the Tablet
OnePlus Pad, debug app. "Before" is the last build before this project (2026-12-23); "morning" is the new drawing without the fixes above.

| Ready after (two cold starts each) | Before | Morning | Now |
|---|---|---|---|
| BBC News | 30.7 / 12.6 s | 6.8 / 9.5 s | 5.5 / 6.1 s |
| The Guardian | 31.9 / 31.9 s | 24.7 / 21.6 s | 9.6 / 5.2 s |
| CNN | 51.3 / 57.4 s | 52.4 / 52.2 s | 31.0 / 29.6 s |
| NPR | 27.8 / 37.4 s without its photos, 68–74 s with them | 45.0 / 44.7 s | 28.0 / 27.7 s, with its photos |

| Check | Before | Now |
|---|---|---|
| Hard edges in page text (the toolbar has 33.9 %) | 0 % | Hacker News 23.8 %, BBC 26.7 %, Wikipedia 25.2 %; Chrome on the PC: 22.7 % |
| Painting per redraw on NPR | about 1,100 ms | 10.5 ms, 25 ms at most |
| One scroll step (95 of 100 are faster) | – | Hacker News 10 ms, NPR 11.5 ms, Wikipedia 10 ms: 60 frames a second |
| Redraw for one arriving photo on NPR | 0.66 s (morning) | 0.04 to 0.05 s |
| First scroll down NPR while its photos arrive, 60 steps | A stop of 0.7 to 0.8 s for every group of photos (morning) | 4 to 6 stops of 0.3 s, 1.1 to 1.5 s in all |
| NPR's photos after a cold start (4 starts) | – | 45 pictures down the page, all there, none softer than NPR's own files |
| Page process with The Guardian open | 710 MB (morning) | 571 MB |
| Memory over 6 loads, BBC and The Guardian in turn | – | Level: 467 to 476 MB of objects from the second load on |
| Home key and back | – | Page still there, with its photos |
| Fullscreen video: pause and play, leaving with Back | – | The film goes on after both |
| Page process crashes in fullscreen | – | The page is back after 4 s, complete after 8 s |
| A long page: Wikipedia's "Coffee" with six sections open, 30,948 px | Ended at 16,384 px, or didn't appear at all | Scrolls to its end; bold, italics, footnotes and table lines look right |

## How the Kept Values Were Checked
- **Random changes:** seven recorded pages, 60 changes each (text, styles, classes, pictures, removed elements). After each one, every box, every kept size and every paint command was compared with those of a new engine. No difference in 419 changes.
- **Broken on purpose:** each condition that decides whether a value may be kept was taken out in turn, and a test failed each time but one: the element's own height, which flex and grid layout set for a moment. It stays in as a safeguard.
- **Drawings:** eleven pages drawn before and after the change, 0.000 % of the pixels differ.

## Merged with Main (pull requests 31 and 32)
Pull request 32 gives pictures, videos and form fields their real size and changes the same measuring code. Main's new code came in as it is. Two rules had to be added to the kept sizes, and one part of it was not needed here:

- **A height is measured in two ways.** While the width of a box is still being worked out, a percentage width inside it counts as `auto`; after that it is real. The height kept from the first way was used for the second: a 400 px wide video with a text below it, in a floated box, got room for 150 px instead of 200, and the text lay over it. `measureHeight()` now keeps the two apart.
- **A picture's size now also depends on its parent** (`align-items`, `justify-items`, `flex-direction`). A change drops the kept sizes of what changed and of what is around it, not of what is inside it. Pictures, videos and frames are therefore measured anew each time; they have no content to lay out.
- **Pictures that load early.** Pull request 32 collects them in `page-renderer.ts` and lays them out once the page follows changes. On this branch the page does that before its first wait, so the list is gone. Its new condition (a picture that nothing but its file sizes) stays.

**Checked with four engines side by side:** before both changes, with only one of them, with only the other, and merged. 17 pages (15 recorded ones) at 424 and 928 px, 23,746 boxes. Where one side changed a box, the merged engine gives that side's result; where both did, the changes add up. The exceptions on the recorded pages are rows of IANA's tables that only this branch keeps, and two svg icons (MDN, Python docs) and the menu items beside one of them, which now have pull request 32's size, the one nearer to Chrome's. Against Chrome, no recorded page got worse than with this branch alone, except for one invisible box on W3C's home page: a picture that has not loaded, 0 px tall in every version.

A picture with a top border still moves the text beside it down by that border: Nova puts text at a picture's top edge, not at its bottom (known limit of pull request 32).

### The desktop test that failed on GitHub
"A long page scrolls … Back restores the place" failed once: 30 s after Back the page was not there. It is not from this branch. A page load can hang when the socket's `connect` message overtakes the reply that opens the socket; the request is then never sent. The cause was found on 2026-12-23 and is fixed on `claude/nice-pare-30f85a` (`a2902c0`), which is not in main. The step was repeated in the real app with a hidden window, on two processor cores:

| | Page loads | Hung for 15 s | Of these, requests that reached the site |
|---|---|---|---|
| This branch | 472 | 7 | 0 |
| This branch with that fix | 840 | 0 | – |

## Known Limits
- On NPR's first scroll, three podcast tiles without a fixed shape still need a layout as their pictures arrive: a short stop of about 0.3 s each.
- While a heavy page is still loading, scrolling can stop for seconds. On CNN it was up to 7.8 s at a time and 15 s in all: ten passes over the styles of the whole page (0.5 s each), its scripts (3.3 s) and two layouts (2.4 s).
- A change still styles and lays out the whole page, only with the kept sizes. Skipping unchanged parts is what CNN would need, and a larger job of its own.
- A flexbox with `flex-direction: column` takes the whole line where Chrome makes it as wide as its content. Older than this change; suggested as a separate task.
- `contentExtent()` can read a box from an earlier layout. In an earlier round of random changes, a table row turned into an inline block got a wrong width that way. The old code gives the same.
- Leaving The Guardian frees only part of its memory. 150 to 200 MB stay, for two visits; after that it is level. This morning's build does the same.

## Files Modified
| File | Change |
|------|--------|
| `src/browser/rendering/layout-engine.ts` | Kept sizes; a photo's shape from its wrapper; list for taps |
| `src/browser/rendering/paint-engine.ts` | `survey()` only when needed; commands of emptied elements dropped |
| `src/browser/rendering/css5/selector.ts`, `css5/cascade.ts` | `ancestorsExist()` |
| `src/browser/rendering/css-transitions.ts` | Keeps style maps instead of copies |
| `src/browser/rendering/formatting/text-measure.ts` | Keeps text widths |
| `src/browser/image/decoder.ts` | Decodes in memory |
| `tests/reflow-repaint.test.ts` | 17 tests: kept sizes, list for taps, painting order |
| `tests/video-default-size-239.test.ts` | 16 tests: a full-width video above a text, in boxes that are as wide as their content (merge with pull request 32) |
| `tests/bing-scripts-221.test.ts`, `tests/tables-170.test.ts`, `tests/selectors-cascade-166.test.ts`, `tests/text-measure.test.ts`, `tests/animation-track-b.test.ts` | One test each |
| `tests/image-decoder-native.test.ts` | One assertion |
| `doc/2026-12-24-nova-sharp-pages.md`, `doc/2026-12-24-nova-bold-italic-borders.md`, `doc/2026-12-23-nova-fullscreen-video.md`, `doc/2026-12-23-nova-changes-during-load.md` | Results of the tablet checks |
| `doc/README.md`, `doc/analytics.html` | This doc registered |

## Files Created
| File | Purpose |
|------|--------|
| `doc/2026-12-25-nova-faster-pages.md` | This change log |

## Test Results
```
full suite (npx vitest run, three parts)          -> 395 files, 12,302 tests, all pass (21 new)
new tests without their change                    -> each fails
random changes (7 recorded pages, 419 changes)    -> 0 differences in boxes, kept sizes and paint commands
page drawings before and after (11 pages, 2.25)   -> 0.000 % of the pixels differ
Electron, hidden window (6 tests)                 -> pass
npx tsc --noEmit -p .                             -> 0 errors
npx eslint <changed files>                        -> 0 errors, no new warnings
npx vite build; gradlew :app:assembleDebug        -> built, installed on the tablet for the checks above
```

With main merged in (not on the tablet again):
```
full suite (npx vitest run, three parts)          -> 395 files, 12,392 tests: 12,363 pass, 29 ran out of time (see below)
kept heights without "measured or real" apart     -> 6 tests fail
pictures' heights kept like all others            -> 1 test fails
measureLayout() without its "false"               -> 20 tests fail
random changes (9 pages, 1,018 changes)           -> 0 differences in boxes and paint commands
Electron, hidden window (6 tests)                 -> pass, "Back restores the place" too
npx tsc --noEmit -p .                             -> 0 errors
npx eslint <the 4 changed files>                  -> 0 errors, 11 warnings, as many as on either side
npx vite build                                    -> built
```

- **The 29 tests:** up to eight test runs shared the four cores. `device-findings-137` (one speed limit) and `dom-apis-174` (19 tests that read their results after 0.8 s) pass alone, 11 of 11 and 68 of 68. The set-up of the speed tests in `search-performance` needed more than its five minutes both times, so 9 of them never ran. The merge doesn't touch the search code; GitHub's checks have to show them green before the merge into main.
- **Random changes:** they now also change `align-items` and `justify-items`, and pictures arrive as in the app. A picture that is marked as loaded with only a repaint keeps its old size; the app asks for a new layout in that case (`onAnyLoad` in `page-renderer.ts`). On Hacker News one kept width was wrong for 22 changes, with no effect on any box; this branch before the merge gives the same (see Known Limits, `contentExtent()`).
