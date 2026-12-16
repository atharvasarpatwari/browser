# PR #13: Merge main, Resolve Conflicts

**Date:** 2026-12-16
**Session:** Clarify git conflicts across open PRs; resolve PR #13 (`claude/ecstatic-fermi-f08bd5`)
**Status:** Completed

---

## Summary
PR #13 showed `CONFLICTING` against `main` (7 commits on main it lacked). Merged `origin/main` into the branch and resolved the three conflicted files: two doc indexes plus one duplicated test.

## Root Causes
### 1. Doc-index edits on both sides
**Files:** `doc/README.md`, `doc/analytics.html`
**Problem:** Every session prepends its change log row to the README table and a `DOCS` entry to analytics.html. Both branches did this on the same lines, so they conflicted.
**Fix:** Kept rows from both sides with no duplicates, newest first. Main's `e2eData` already contained everything the branch had, plus the 2026-12-16 exe build row, so main's copy was taken. The static KPI and stat seeds were recomputed from the merged `DOCS` list (the page recomputes them at runtime anyway).

### 2. Same XSS regression test written twice
**File:** `tests/research-page.test.ts`
**Problem:** The ordered-list stored-XSS fix landed on both lines independently (main `92d961b`; branch had its own). Each added a test at the same spot with different input and assertions.
**Fix:** One test. It uses the branch's input (it also checks that markdown still renders) and checks both main's and the branch's conditions:
```ts
const reportEl = container.querySelector('.research-report')!;
expect(reportEl.querySelector('img')).toBeNull();
expect(reportEl.textContent).toContain('<img src=x onerror="window.__xss=1">');
expect(reportEl.innerHTML).toContain('<strong>bold</strong>');
```

## Other open PRs conflicting with main (not touched)
#15 `claude/todo-fixes`, #14 `claude/bold-haslett-4179a8`, #10 `claude/sleepy-roentgen-7a8d8e`: same doc-index conflicts (#15 also has this test). #5 `worktree-nova-ui-nova-classes`: docs + settings-page + e2e specs. #1 `claude/ponytail-folder-browser-8b310d`: 25+ files, very stale.

## Files Modified
| File | Change |
|------|--------|
| doc/README.md | Union of both index tables + this doc |
| doc/analytics.html | Union of DOCS, main's e2eData, recomputed seeds + this doc |
| tests/research-page.test.ts | Deduplicated XSS test |

## Files Created
| File | Purpose |
|------|--------|
| doc/2026-12-16-pr13-merge-main-conflicts.md | This change log |

## Test Results
```
npx vitest run tests/research-page.test.ts
 Test Files  1 passed (1)
      Tests  7 passed (7)

npx tsc --noEmit  -> 19 errors, all in src/browser/service-worker/
  (identical count on origin/main 3e5b22f: pre-existing, fixed by PR #17)
```

## Verification
- `git diff --name-only --diff-filter=U` empty; no conflict markers in the three files.
- No duplicate `file:` keys in analytics.html DOCS; README has one row per doc.
- Scanned all 37 worktrees for in-progress merges/rebases or conflict markers: none.
- Merge done on a detached HEAD in the git-conflict-clarify worktree (other worktrees are write-protected from this session); the `ecstatic-fermi-f08bd5` worktree was left clean and can fast-forward.
