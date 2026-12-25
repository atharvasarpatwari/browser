# Tables Where Chrome Puts Them

**Date:** 2026-12-25
**Session:** Placing and sizing tables as Chrome does
**Status:** Completed

---

## Summary
A table without a width wasn't centred by `margin: 0 auto`, one with `position: absolute` lost its rows, some tables in flexboxes took the whole line, and text directly in `display: table` didn't show. These faults, listed on 2026-12-24, and three more are fixed, together with what they led to: how columns share the width of a table, how rows share its height, and where captions go. Of 209 small test pages 44 looked as in Chrome before, and 197 do now. On a recorded Wikipedia search page 787 of 951 words are where Chrome has them (within 4 px); it was 2.

It was made on `claude/android-sharp-pages` (94ce30f). After that branch was merged (PR #33) it moved onto `main` (9fac8ed), which also has the picture sizes of PR #32, and everything below was checked again there. It has not been on the tablet yet.

## Root Causes
### 1. Auto margins were worked out before the width was known
**File:** `src/browser/rendering/layout-engine.ts`, `layoutNode()`
**Problem:** A table without a width took the whole line at first, so nothing was left for its auto margins. Its columns made it narrower later, but it stayed at the left.
**Fix:** The margins are worked out again when the columns have their widths. The table moves with everything in it, also with boxes that get their position later:
```ts
const shift = leftMargin(box.width) - usedMarginLeft;
this.translateContent(node, shift, 0);
```
In a grid, auto margins counted twice (`formatting/grid-context.ts`): in the layout of the item, and again in its cell.

### 2. Positioned tables were laid out as a line of text
**File:** `layout-engine.ts`, `layoutPositionedElements()`
**Problem:** Boxes with `position: absolute` or `fixed` have their own layout. It knew flexboxes, grids and blocks, but no tables, so all cells followed each other in one line.
**Fix:** Tables go through `layoutTableContainer()` there too. They are as wide as their cells, also between two insets (`left: 0; right: 0`), and never narrower than their longest word. The room for any positioned box now starts at its `left` or `right`: one at `left: 20px` could stick out of its container by 20 px.

### 3. In a flexbox a table was measured as a block
**File:** `layout-engine.ts`, `measureContentWidth()`
**Problem:** To learn how wide an item wants to be, Nova laid out the parts of a table as blocks. A caption, or a cell that Nova adds itself, fills any line, so such a table asked for the whole line.
**Fix:** A table is measured as a table. As a flex item it is never narrower than its words, and in a column flexbox it is as wide as the column. The height of an item in a column is measured with its percentages (`measureHeight()`): a `width: 20%` paragraph got the height of its text on the whole line, and the next item was drawn over the rest. PR #32 fixed the same for pictures, and its code stayed.

### 4. Layout added cells that painting didn't know
**File:** `src/browser/rendering/dom-tree.ts`, `boxChildren()`
**Problem:** Layout made up a cell for text directly in `display: table`, but painting never saw it. Children of a `display: table-row` that are not cells were left out by both.
**Fix:** `boxChildren()`, the one list of children for layout and painting, puts them into an `::anonymous` cell, as it did for flexboxes and grids. Cells and rows outside of a table get a table around them in the same way:
```ts
const WRAPPER = new Map([
  ...['flex', 'inline-flex', 'grid', 'inline-grid'].map((d) => [d, 'block']),
  ...['table', 'inline-table', 'table-row-group', …, 'table-row'].map((d) => [d, 'table-cell']),
  ...['block', 'list-item', 'flow-root', 'inline-block', 'table-cell', 'table-caption'].map((d) => [d, 'table']),
]);
```
Such a box is no element of the page, so a tap on its text is now for the table or flexbox around it (`getElementAtPoint()`). Scripts got the made-up box as the target of the click, for flexboxes since they have one. Find in page and text selection had a list of children of their own (`find-page-source.ts`), so such text was shown but never found. They use `boxChildren()` too.

### 5. The width and height of a cell included its padding
**File:** `src/browser/rendering/formatting/table-context.ts`, `size()`
**Problem:** A cell with `width: 100px; padding: 10px` was 100 px wide, 20 px less than in Chrome.
**Fix:** With `box-sizing: content-box` padding and border are added. The columns also follow the `min-width` and `max-width` of their cells, which they ignored. In pages without a doctype the height still includes the padding, as in Chrome.

### 6. After bold text a table stayed in the paragraph
**File:** `src/browser/rendering/html5/modes/body.ts`, `tree-builder.ts`, `formatting.ts`, `modes/table.ts`
**Problem:** `<table>` did take the open `<p>` off the list of open elements, but not what was open in it. In `<p><b>text<table>` the table went into the `<b>`, and so into the paragraph. It also closed the paragraph in pages without a doctype, where the table belongs into it.
**Fix:** Closing a paragraph closes everything in it, and `<table>` does so only with a doctype:
```ts
if (ctx.document.doctype && ctx.isInButtonScope('p')) ctx.closePElement();
closePElement(): void { this.popCurrentNodeUntil('p'); }
```
The bold text goes on after the table. `reconstruct()` was there for this, but it started after the element it had to open again, so it never opened any. A `</p>` without an open paragraph now makes an empty one, as the HTML standard says.

### 7. Columns shared the width in another way than in Chrome
**File:** `formatting/table-context.ts`, `shareWidth()`
**Problem:** A specified width was the least a column could have, so two cells of 500 px ran off a page of 600. In a table without a width, percentages were taken of the whole line: one cell with `width: 50%` made the table 333 px wide instead of 63. Of a cell over several columns only the longest word counted.
**Fix:** Each column gets its longest word first, then its percentage, then its specified width, then its longest line. The step that goes past the width of the table is taken in part. What is left goes to columns without a width, else to those with one, in proportion. `<col>` elements are columns even without cells.

### 8. Rows didn't share the height of their table
**File:** `formatting/table-context.ts`, `layoutCells()`
**Problem:** With `height` on the table its rows stayed as they were. A percentage in the height of a cell was taken of the table's width, so `height: 50%` made a row of 300 px. Empty rows with a height had none (the 5 px between the entries on Hacker News), and a cell over several rows made only the last one taller.
**Fix:** The rows take what their percentages ask for and share the rest in proportion. A cell over several rows ends with its row group, and `rowspan="0"` goes on to that end: a cell of the `<thead>` used to push the first row of the body one column to the right.

### 9. Captions were inside the border of their table
**File:** `layout-engine.ts`, `layoutTableContainer()`
**Problem:** A caption was drawn between the border and the first row. It was as wide as the columns, so in a narrow table its words ran out at the side.
**Fix:** It is above or below the border now, and the table is at least as wide as the longest word of its caption.

### 10. Of the text around a block only the last part was shown
**File:** `layout-engine.ts`, `layoutBlockChildren()`
**Problem:** In `one<div>two</div>three` each run of text replaced the one before, so "one" was never drawn.
**Fix:** The runs are put together.

### 11. Spaces between words
**File:** `src/browser/rendering/formatting/inline-context.ts`
**Problem:** A space that didn't fit in its line was dropped. The words beside it then counted as one, and `<a>one</a> <a>two</a>` moved to the next line as "onetwo". A no-break space counted as nothing, so a cell or paragraph with only `&nbsp;` had no height.
**Fix:** The space hangs at the end of its line. Only spaces that collapse count as empty.

### 12. Tables took over what they shouldn't
**File:** `src/browser/rendering/css5/cascade.ts`, `property-definitions.ts`
**Problem:** A table in a cell of another one inherited `table-layout: fixed` and `border-collapse: collapse`. In a `<center>` the text in the cells was centred too.
**Fix:** `table-layout` isn't inherited and counts only with a width. Each `<table>` starts with separate borders and without a text indent. Collapsed tables have no padding.

### 13. A row group without rows kept its background
**File:** `layout-engine.ts`, `layoutTableContainer()`
**Problem:** When a script removed or hid the last row of a `<tbody>`, the group kept its old box, and its background stayed on the page.
**Fix:** Every row group starts each layout with an empty box.

### 14. A field as wide as its cell made the table as wide as the page
**File:** `layout-engine.ts`, `layoutInlineBlockElement()`
**Problem:** `<input style="width: 100%">` counted as all the room there was while the width around it was measured. A login form in a table without a width filled the page, and so did floats and flex items around such a field.
**Fix:** While it is measured, a percentage counts as the field's own width, or less where there is less room:
```ts
innerWidth = this.cyclicPercentage(specWidth) ? Math.min(intrinsic.width, room) : intrinsic.width;
```

## Decisions
- **Chrome decides, not the wording of the standard.** All expected sizes were measured in Chromium. The tests use blocks of a fixed size, so no font plays a part.
- **A line may be 1/64 px too long** before a word moves to the next one, and widths are rounded up to 1/64 px. Chrome does the same. Without it, cells that just fit their text wrapped now and then.
- **Only the first 400 cells of a table are measured**, as before. Later ones don't count for the widths of the columns.
- **Percentages widen a table without a width, but not in a flexbox, grid or cell.** There Chrome asks a table for its size without them. So the size of a table also depends on what it is in, and `measureOnce()` has that in its key: a kept size would otherwise stay when a script turns the element around it into a flexbox. A popup counts as in its containing block, not in the flexbox it is written in.

## Compared with Chrome
| Check | `main` before | Now |
|---|---|---|
| The six faults of the task, a page for each | 1 of 6 | 6 of 6 |
| Small test pages, every box and word within about 2 px | 44 of 209 | 197 of 209 |
| Random tables, every box within 2 px | 83 of 800 | 680 of 800 |
| Pages with pictures, videos and form fields in or beside a table (the 5 px under a picture left out) | 38 of 63 | 58 of 63 |
| Wikipedia search page, words within 4 px of their place in Chrome (page 424 / 928 px wide) | 2 / 2 | 787 of 951 / 787 of 950 |
| Wikipedia article, the same | 64 / 181 | 177 of 3,582 / 228 of 3,600 |

- No page and no random table that matched Chrome before differs from it now. No recorded page lost words.
- **Two pages have a number that went down.** At phone width the footer of Hacker News is 1,950 px down the page, where Chrome has it at 1,797 (before: 1,853). The space between the entries is right now, and no longer makes up for lines that are too tall. On MDN at phone width one line breaks in another place, which moves 14 words.
- **Changes after the layout:** 1,200 random tables were changed up to three times each (text, sizes, `display`, floats, positions, removed elements), and on 55 pages the pictures finished loading one by one. After each change all boxes and paint commands were those of a new page. Before, 538 of 700 random tables passed the same check.

## Speed
On the PC, median of five runs, `main` before / now. Only the comparison counts:

| Page | First layout | After one change |
|---|---|---|
| 1,000 rows of 5 cells | 904 / 969 ms | 278 / 275 ms |
| 60 rows of 6 cells | 216 / 218 ms | 29 / 34 ms |
| Tables in tables, 3 deep | 465 / 433 ms | 70 / 45 ms |
| Tables in tables, 5 deep | 99 / 107 ms | 15 / 14 ms |
| 40 cards in flexboxes, each with a table | 231 / 249 ms | 23 / 30 ms |

## Found, Not Fixed
- **Tables:** cells of a row don't line up at their first line of text (`vertical-align: baseline`). A table that is stretched in a flexbox row doesn't stretch its rows. With collapsed borders Chrome has the cells half a line further in. `visibility: collapse` on rows, the `height` of a `<tbody>`, the second value of `border-spacing` and percentages in the padding of a cell don't count. An `inline-table` flows with the text around it.
- **Pages without a doctype:** lines are 20 px tall where Chrome has 18 px, and tables take over the font size and weight around them.
- **Pictures and fields:** `<img align="left">` isn't a float, so the text of old pages doesn't run around it. A text field without a width is about 20 px narrower than in Chrome.
- **Lines:** raised, lowered or `inline-block` content doesn't make its line taller, and a picture has no room under it (5 px in Chrome). A block in a link (`<a><div></div></a>`) takes a line of text even when it is smaller, such as the arrows on Hacker News.
- **Flexboxes:** a `flex: 1` item beside a wide one can get 0 px, where Chrome keeps its longest word.
- **Widths by content:** a block whose lines wrap is as wide as its longest line, where Chrome takes all the room. `max-content` ends at the container.
- **Parser:** a link that is still open around a heading (`<a><h2></a>`) isn't closed the way the standard says.

## Files Modified
| File | Change |
|------|--------|
| `src/browser/rendering/layout-engine.ts` | Tables: margins, positions, measuring, captions, row groups. Text around blocks. Taps on text in anonymous boxes. Fields with a width in percent |
| `src/browser/rendering/formatting/table-context.ts` | Widths of columns and heights of rows as in Chrome |
| `src/browser/rendering/dom-tree.ts` | Anonymous cells and tables in `boxChildren()`. What gets a new box is painted again, anonymous boxes too |
| `src/browser/rendering/formatting/inline-context.ts` | Hanging spaces, no-break spaces, 1/64 px |
| `src/browser/rendering/formatting/grid-context.ts` | Auto margins count once |
| `src/browser/rendering/positioning.ts` | A comment: a table isn't stretched between two insets either |
| `src/browser/navigation-controls/find-page-source.ts` | Find in page and text selection look into anonymous boxes |
| `src/browser/rendering/css5/cascade.ts`, `css5/property-definitions.ts` | What a table starts with; `table-layout` isn't inherited |
| `src/browser/rendering/html5/tree-builder.ts`, `html5/formatting.ts`, `html5/modes/body.ts`, `html5/modes/table.ts` | Closing a paragraph; bold text and links that go on after a table |
| `tests/tables-170.test.ts` | 49 new tests: 41 pages with the boxes that Chrome gives them, 6 for changes and taps, 2 for the parser |
| `tests/inline-text-168.test.ts` | 5 new tests: text around blocks and in tables, spaces |
| `tests/find-page-source.test.ts` | 5 new tests: text directly in flexboxes, grids, tables and rows; generated text stays out |
| `tests/css5-property-definitions.test.ts` | It expected `table-layout` to be inherited |
| `tests/html5-error-recovery.test.ts` | One page got a doctype: its table closes the paragraph |
| `tests/layout-enhanced.test.ts` | An option that no longer exists |
| `doc/README.md`, `doc/analytics.html` | This doc registered |

## Files Created
| File | Purpose |
|------|--------|
| `doc/2026-12-25-nova-table-placement.md` | This change log |

## Test Results
On `main` (9fac8ed) with this change:
```
npx vitest run --shard=1/2 --maxWorkers=2    198 files,  5,759 tests, all pass
npx vitest run --shard=2/2 --maxWorkers=2    197 files,  6,692 tests, all pass (85 of them are expected to fail and do)
                                             395 files, 12,451 tests (12,392 before, 59 new)
npx tsc --noEmit                             0 errors
npx eslint (the 19 changed .ts files)        0 errors, 37 warnings, none new
```
Of the 59 new tests 55 fail on the code of `main` without this change; the others hold what already worked.
