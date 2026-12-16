# BBC "Couldn't find a style target": document.querySelector Searched From <body>

**Date:** 2026-12-01
**Session:** "BBC: find the 'Couldn't find a style target' bootstrap lookup failure (doc 2026-11-25-nova-android-pad-smoke-after-modules)"
**Status:** Completed (offline). Not yet re-run on the Pad.

---

## Summary
BBC's ad bootstrap, `https://gn-web-assets.api.bbc.com/ngas/latest/dotcom-bootstrap.js` (a `type="module"` script), injects its CSS with webpack's style-loader, configured with `insert: "head"`. style-loader looks the target up with `document.querySelector("head")` and throws "Couldn't find a style target…" when that returns null. In Nova it always returned null: `document.querySelector` searched only from `<body>`, so nothing in `<head>`, and not `<html>` itself, could match.

## Root Causes
### 1. `DomTree.querySelector` started at `<body>`
**File:** `src/browser/rendering/dom-tree.ts`
**Problem:** `querySelector` used `bodyElement ?? htmlElement` as its root. `querySelectorAll` had already been moved to `<html>` for the same reason (its comment mentions `meta[name=…]`, `title`, `link`), but `querySelector` was not. Measured offline:

| Query | `document.querySelector` | `document.querySelectorAll(...).length` |
|---|---|---|
| `head` | null | 1 |
| `title` | null | 1 |
| `html` | null | 1 |
| `html > head` | null | 1 |
| `body`, `p` | found | 1 |

The bug was not specific to modules: a classic script got null as well.

**Fix:**
```ts
querySelector(selector: string): DomElement | null {
  const root = this.document?.htmlElement ?? this.document?.bodyElement;   // was bodyElement ?? htmlElement
```
Its only caller is the `document.querySelector` binding (`src/browser/js/dom-bindings.ts`).

## How It Was Traced
1. The message is webpack style-loader's (`insertBySelector`). In BBC's bundle the style-loader options are `Vo.insert = jo().bind(null, "head")`, so the lookup is `document.querySelector("head")`.
2. A throwaway probe built a document with a `<head>` and ran `querySelector('head')` in a classic script and inside a module: both gave `null`, while `document.head` was correct.
3. The table above isolated the cause to the root `DomTree.querySelector` searches from.

## Files Modified
| File | Change |
|------|--------|
| `src/browser/rendering/dom-tree.ts` | `querySelector` searches from `<html>` |

## Files Created
| File | Purpose |
|------|--------|
| `tests/document-queryselector-head-230.test.ts` | `head`, `title`, `meta[name]`, `html`, `p` found; style-loader's insert into `head` works (fails with the fix reverted) |
| `doc/2026-12-01-nova-document-queryselector-head.md` | This change log |

## Test Results
```
npx vitest run tests/document-queryselector-head-230.test.ts → 1 passed; with dom-tree.ts reverted → 1 failed
npx tsc --noEmit -p .  → 0 errors outside src/browser/service-worker (the known idb errors)
npx vitest run         → 375 files, 11,539 tests passed
```

## Next
- Re-run BBC on the Pad: the bootstrap's CSS should now be inserted and the error gone. The 3-second script budget (sweep #10, 59 skipped scripts) is separate.
