# Research Report Renderer: Ordered-List Stored XSS Fixed

**Date:** 2026-12-15
**Session:** Close gap-audit item 6.4 on `main` (unescaped ordered-list branch in `research-page.ts`)
**Status:** Completed

---

## Summary
The research page's markdown renderer wrote ordered-list item text straight into `innerHTML`. Report text comes from fetched pages and model output, so `1. <img src=x onerror=…>` ran script. The branch now goes through `inlineMarkdown()` (escape first, then bold/italic/code/link) like every other branch. One regression test added.

## Root Causes
### 1. Ordered-list branch skipped `inlineMarkdown()`
**File:** `src/ui/pages/research-page.ts` (`renderMarkdown`, ordered-list branch)
**Problem:** the regex capture went into the HTML unescaped, and the result is assigned to `reportEl.innerHTML`:
```ts
out.push(`<p style="margin:8px 0;">${num[1]}</p>`);
```
**Fix:**
```ts
out.push(`<p style="margin:8px 0;">${this.inlineMarkdown(num[1])}</p>`);
```

### Audit of the other branches
| Branch | Path to HTML | Status |
|---|---|---|
| Fenced code | `escapeHtml(codeBuffer.join('\n'))` | safe |
| Headings `#`–`####` | `inlineMarkdown(text)` | safe |
| Unordered list `-*+` | `inlineMarkdown(...)` | safe |
| Ordered list `1.` | raw `num[1]` | **fixed** |
| Paragraph (also catches quotes, tables) | `inlineMarkdown(line)` | safe |
| Links (inside `inlineMarkdown`) | label already escaped; only `https?://` URLs; `&`/`"` escaped in `data-url`; `href="#"` | safe |

There is no separate quote, table or image branch; those lines fall through to the escaped paragraph path. The escaping already lives in one shared place (`inlineMarkdown` → `escapeHtml`), and the ordered-list branch was the only one that bypassed it. So the fix is one call, not a new shared helper.

Note: the 2026-11-29 update to the gap audit says 6.4 was already fixed on the engine branch (`claude/ecstatic-fermi-f08bd5`, via PR #13). This commit fixes it on a branch cut from `main`. Both make the same one-line change, so merging them should not conflict.

## Files Modified
| File | Change |
|------|--------|
| `src/ui/pages/research-page.ts` | Ordered-list item text routed through `inlineMarkdown()` |
| `tests/research-page.test.ts` | +1 test: `escapes ordered-list items in the report (stored XSS)` |
| `doc/README.md` | Index row |
| `doc/analytics.html` | DOCS entry |

## Files Created
| File | Purpose |
|------|--------|
| `doc/2026-12-15-research-report-ordered-list-xss.md` | This change log |

## Test Results
```
> npx vitest run tests/research-page.test.ts
 Test Files  1 passed (1)
      Tests  7 passed (7)

# with the research-page.ts fix reverted (test kept):
     × escapes ordered-list items in the report (stored XSS)
      Tests  1 failed | 6 passed (7)

> npx tsc --noEmit
exit 2, 19 errors, all pre-existing in src/browser/service-worker/
  (registration.ts 10, background-sync.ts 6, push-notifications.ts 2, cache-strategies.ts 1)
none in research-page.ts or the test
```
The service-worker tsc errors on `main` were already recorded in the 2026-11-29 update to the gap audit.

## Verification
- The test emits a `complete` state whose report is `1. <img src=x onerror=alert(1)>`. It checks that `.research-report` contains no `<img>` element and that its `textContent` holds the literal markup.
- I reverted only the source fix, keeping the test, and confirmed the test fails. Then I restored the fix.
