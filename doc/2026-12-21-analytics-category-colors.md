# Analytics Dashboard: Distinct Category Colors

**Date:** 2026-12-21
**Session:** Category Distribution donut showed black/grey slices
**Status:** Completed

---

## Summary
Every category now has its own color in `doc/analytics.html`, so the Category Distribution donut, the legend and the per-category charts can be told apart.

## Root Causes
### 1. Most categories had no color
**File:** doc/analytics.html
**Problem:** `CAT_COLORS` listed 10 categories; the data has 21. Charts do `CAT_COLORS[k]+'dd'`, which gives `"undefineddd"`, so Chart.js drew those slices black (Android, the largest at 111 docs, included) and the legend fell back to grey. UI/HTML5 and Plan/JavaScript also shared colors.
**Fix:** A full 20-entry map with distinct hex colors, plus a hex fallback for any future category:
```js
DOCS.forEach(d=>{if(!CAT_COLORS[d.category]){const spare=[...];...CAT_COLORS[d.category]=spare[x]}});
```

### 2. Duplicate category spelling
**Problem:** One entry used `BUG FIX` and another `Bug Fix`, giving two slices.
**Fix:** Renamed the entry to `Bug Fix`.

## Files Modified
| File | Change |
|------|--------|
| doc/analytics.html | CAT_COLORS map + fallback; `BUG FIX` → `Bug Fix`; DOCS entry; fallback stats |
| doc/README.md | Index entry |

## Files Created
| File | Purpose |
|------|--------|
| doc/2026-12-21-analytics-category-colors.md | This change log |

## Test Results
```
categories 20 invalid [] distinct colors 20
SYNTAX_OK   (node --check on extracted inline script)
```

## Verification Steps
- Node: eval DOCS + CAT_COLORS, confirm every category maps to a valid 6-digit hex and all 20 are distinct.
- `node --check` on the inline script. Not loaded in a browser (the preview pane can't run local-file scripts).
