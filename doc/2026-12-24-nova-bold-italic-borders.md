# Bold and Italic Text, One-Sided Borders, Table Rows

**Date:** 2026-12-24
**Session:** "Show bold and italic text and one-sided borders"
**Status:** Completed. Seen on the tablet on 2026-12-25: NPR's photo credits, the red line under "News" on BBC, footnotes and table lines on Wikipedia.

---

## Summary
`<b>`, `<em>` and similar tags looked like plain text, no text was ever italic, and `border-bottom: 1px solid` drew nothing. All three work now and look as in Chrome. Comparing pages with Chrome showed more flaws in the same places, fixed here too: corners where two colours meet, highlights and links that go on in the next line, lines and stripes of table rows, `font: inherit`, and lines of text that hold nothing. The two worst finds: a table written with line breaks between its tags showed only its first row, and superscripts and subscripts were invisible on every site that uses normalize.css or Bootstrap.

## Root Causes
### 1. Text tags had no default style
**File:** `src/browser/rendering/css5/cascade.ts`, `getUserAgentDefaults()`
**Problem:** `<b>`, `<strong>`, `<i>`, `<em>`, `<cite>`, `<dfn>`, `<var>`, `<address>`, `<u>`, `<ins>`, `<s>`, `<strike>`, `<del>`, `<mark>` and `<big>` had no rules, so they only stood out where a page's own CSS said so.
**Fix:** The rules from the HTML standard. `<var>` is italic, no longer monospace.

### 2. `font-style` was never used
**File:** `src/browser/rendering/formatting/text-measure.ts`, `layout-engine.ts`, `list-markers.ts`, `form-controls.ts`
**Problem:** Text was measured and painted with `weight size family`. The computed `font-style` was read by nobody.
**Fix:** `fontStyleAndWeight()` gives `italic 700`, and that one string goes to both the measuring and the painting. They must agree: text wider than its measured place is squeezed into it.
```ts
return /^(italic|oblique)\b/i.test(style?.get('font-style') ?? '') ? `italic ${weight}` : weight;
```
Nova loads no web fonts, so there is no separate italic file to choose.

### 3. `border-top`, `border-right`, `border-bottom` and `border-left` were not split up
**File:** `src/browser/rendering/css5/cascade.ts`, `expandShorthands()`
**Problem:** `border` was split into width, style and colour, and so were `border-inline` and `border-block`. The four plain sides were kept as one value that nobody reads.
**Fix:** They go through the same code. `inherit` and the other keywords now apply to all three parts, and `.25rem` counts as a width (it was taken for a colour).

### 4. Corners where two colours meet
**File:** `src/browser/rendering/paint-engine.ts`, `canvas-painter.ts`, `rasterizer.ts`
**Problem:** The four sides were four straight strips. A menu arrow (a box without a size, with one coloured and three see-through sides) came out as a bar, and a round border in two colours in one colour.
**Fix:** Such a border is one ring for each colour. Each side ends at the diagonal between the outer and the inner corner.

### 5. An inline box that wraps was one block
**File:** `src/browser/rendering/layout-engine.ts`, `populateTextRuns()`; `paint-engine.ts`
**Problem:** A highlight, link or frame that goes on in the next line got one box around all its lines. Its background covered the words beside it, its border ran around everything, and a tap on the text beside a link opened the link.
**Fix:** The box also keeps one piece for each line (`LayoutBox.pieces`). It is painted piece by piece, with side lines and round corners only where it begins and ends, and only its own lines take taps.

### 6. Border widths in `rem` and `em`
**File:** `src/browser/rendering/css5/computed-value-resolver.ts`
**Problem:** The number was kept as written and read as px, so a `.25rem` line was a quarter of a pixel thick.
**Fix:** Border, outline and column-rule widths are computed to px, with the code `font-size` already had.

### 7. Table rows and collapsed borders
**File:** `src/browser/rendering/layout-engine.ts`, `collapseBorders()`; `formatting/table-context.ts`
**Problem:** Rows and row groups had no box, so `tr { border-bottom: 1px solid }` and striped rows were never painted. A row group kept a box from an earlier measurement and would have drawn its lines at the top left of the page. With `border-collapse: collapse` every cell drew its own border, so all lines between cells were doubled. Margins on cells, which CSS ignores, moved them out of their row.
**Fix:** With collapsed borders each edge has one line, the widest that the cells beside it, their rows, their row groups or the table ask for. Rows and row groups have boxes, and their backgrounds are painted behind their cells.

### 8. Tables written with line breaks lost all rows but the first
**File:** `src/browser/rendering/html5/tree-builder.ts`, `reprocessInTable()`; `html5/modes/table.ts`
**Problem:** The parser handles a line break after `</td>` by the rules for "in table". It switched to that mode instead, and stayed there. The `</tr>` that followed was ignored, and the next `<tr>` went into the open row, where nothing shows it. A `<script>` between two cells had the same effect.
```html
<tr>
  <td>a</td>
</tr>     <!-- ignored -->
<tr>      <!-- became a child of the first row -->
```
**Fix:** The mode is put back after the token, as `reprocessInBody()` already did. Scripts, styles and templates in a table stay where they are.

### 9. `font: inherit` meant "normal, 16 px"
**File:** `src/browser/rendering/css5/cascade.ts`, `expandFontShorthand()`
**Problem:** The keyword was not known, so the parts kept their starting values. Headings and fields that take their font from around them were not bold and had the wrong size ("Contents" on Wikipedia).
**Fix:** The keyword goes to all six parts.

### 10. Lines without content took up room
**File:** `src/browser/rendering/formatting/inline-context.ts`, `finalize()`; `layout-engine.ts`
**Problem:** An empty `<a></a>` between two blocks, a `<br>` at the end and the last newline of a `<pre>` each added an empty line. Wikipedia's header sat 21 px too low, which would have shown a line that is meant to be hidden above the screen.
**Fix:** A last line without text, boxes or padding has no height (CSS 2.2 §9.4.2).

### 11. Superscripts on sites with normalize.css were invisible
**File:** `src/browser/rendering/layout-engine.ts`, `populateTextRuns()`
**Problem:** normalize.css and Bootstrap give `<sup>` and `<sub>` a line height of 0. The box of a piece of text was kept inside its line, so it had no height, and boxes without height are not painted: "E = mc²" read "E = mc".
**Fix:** The box has the height of the font, whatever the line height (CSS 2.2 §10.6.1). The limit is gone.

### 12. `position: relative` did nothing inside a line
**File:** `src/browser/rendering/layout-engine.ts`, `relativeShift()`
**Problem:** Only blocks, flex items and grid items were moved. The same style sheets raise `<sup>` that way, and many sites move icons and badges by a pixel or two.
**Fix:** Text, pictures and inline-blocks move by their own offsets and by those of the inline boxes around them. Not while a box is only measured: an offset to the left made a button too narrow, and its text wrapped.

## Decisions
- **Rows are painted cell by cell.** The spacing between cells shows the table, and a cell over two rows keeps the colour of the first, as in Chrome.
- **A table without cells of its own** (`display: table` around a block) draws its collapsed frame itself: the cell made up for it is never painted. **Rows and row groups never clip** what sticks out of them, as in Chrome. My first version had both wrong.
- **Dotted lines** have gaps as wide as the dots (they were twice as wide).
- **Left out of collapsed borders** (noted in the code): `border-style: hidden`, the order of line styles at equal widths, borders of `<col>`, and different lines along one cell that spans several others.

## Found, Not Fixed
- `double` borders are drawn as one solid line, dots are square, and `<q>` gets no quotation marks.
- A picture in a line of text gets no room for its top and bottom border. Separate task.
- Tables: `margin: 0 auto` doesn't centre one without a width; one with `position: absolute` loses its rows; as flex items some are much too wide; text directly in `display: table` doesn't show. Separate task.
- Google's search box has its microphone and camera icons in the middle, not at the right end. MDN's "Blog" link breaks inside the word.

## Files Modified
| File | Change |
|------|--------|
| `src/browser/rendering/css5/cascade.ts` | Default styles; one-sided borders; `font: inherit` |
| `src/browser/rendering/css5/computed-value-resolver.ts` | `lengthToPx()`; border widths in px |
| `src/browser/rendering/html5/tree-builder.ts`, `html5/modes/table.ts` | Line breaks and scripts in tables |
| `src/browser/rendering/formatting/text-measure.ts` | `fontStyleAndWeight()` |
| `src/browser/rendering/formatting/inline-context.ts` | A last line without content has no height |
| `src/browser/rendering/formatting/table-context.ts` | Rows know their element, group and position |
| `src/browser/rendering/layout-engine.ts` | Italic in measuring; pieces of wrapped boxes; row boxes; `collapseBorders()`; height of text boxes; `relativeShift()` |
| `src/browser/rendering/clip.ts` | Rows don't clip |
| `src/browser/rendering/dom-tree.ts` | `LayoutBox.pieces`, `LayoutBox.borders` |
| `src/browser/rendering/paint-engine.ts` | Painting piece by piece; borders as rings |
| `src/browser/rendering/canvas-painter.ts`, `rasterizer.ts` | Rings of single sides |
| `src/browser/rendering/form-controls.ts`, `list-markers.ts` | Italic text in fields and list numbers |
| `tests/cascade-values-175.test.ts`, `inline-text-168.test.ts`, `tables-170.test.ts`, `rounded-corners-radios.test.ts`, `page-scroll-engine.test.ts` | 37 new tests |

## Files Created
| File | Purpose |
|------|---------|
| `doc/2026-12-24-nova-bold-italic-borders.md` | This document |

## Test Results
```
full suite (npx vitest run --shard=n/3, three parts at once) -> 395 files, 12,281 of 12,281 tests pass
the first 31 new tests on the source before this change     -> 27 fail; the other 4 guard what was right already
the 6 tests of root causes 11 and 12 and the table frame    -> without those fixes 5 fail; the sixth guards the measuring
npx tsc --noEmit -p .                                       -> no errors
npx eslint <changed files>                                  -> 0 errors; as many warnings as before
debug app (gradlew :app:assembleDebug)                      -> built, installed on the tablet
```

**Compared with Chrome** at the tablet's density (2.25), before and after: two pages with every text tag and every kind of border, one with tables, and six recorded pages (Wikipedia, Python tutorial, MDN, W3C, IANA, Google). On Wikipedia all text and lines above the article's sections are now within a pixel or two of Chrome. Differences that are left were there before.

**Speed:** a table of 1,000 rows and 6,000 cells with collapsed borders takes about 0.1 s longer to lay out (0.43 to 0.53 s on the PC). Other pages take as long as before.
