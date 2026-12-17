# Research Report: Ordered-List Lines Rendered Unescaped (Stored XSS)

**Date:** 2026-11-15
**Session:** Fix stored XSS in the research report renderer (doc `2026-11-04-project-gap-audit` section 6.4)
**Status:** Completed

---

## Summary
The research report renderer escaped bullet-list and paragraph text but not ordered-list (`1. `) lines, which were inserted into `innerHTML` raw. A report containing HTML in a numbered item ran that markup in the app.

## Root Causes (bug fix)
### 1. Ordered-list path skipped inline escaping
**File:** `src/ui/pages/research-page.ts` (`renderMarkdown`, ordered-list branch, ~line 440)
**Problem:** `num[1]` (the raw text after `N. `) was interpolated straight into `<p>`. Bullet items (`<li>`) and paragraphs go through `inlineMarkdown()`, which calls `escapeHtml()` first.
**Fix:** route the text through `inlineMarkdown()`, like the other branches.

```ts
- out.push(`<p style="margin:8px 0;">${num[1]}</p>`);
+ out.push(`<p style="margin:8px 0;">${this.inlineMarkdown(num[1])}</p>`);
```

## Files Modified
| File | Change |
|------|--------|
| `src/ui/pages/research-page.ts` | ordered-list text goes through `inlineMarkdown()` (escaped) |
| `tests/research-page.test.ts` | new test: ordered-list HTML is escaped, bold still renders |

## Files Created
| File | Purpose |
|------|--------|
| `doc/2026-11-15-research-report-ordered-list-xss.md` | this change log |

## Test Results
```
npx vitest run tests/research-page.test.ts  -> Test Files 1 passed (1); Tests 7 passed (7)
npx tsc --noEmit -p .                        -> exit 0
```
The regression test was not run against the reverted line in this session; it asserts no `<img>` element is created and `&lt;img` appears in the output.

## Verification steps
- Read the renderer branches (`<li>`, `<p>`, heading) to confirm which ones escape; only the ordered-list branch did not.
- Ran the research page test file and the type check (both pass).
