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

## Follow-up: PRs #14, #10, #15 resolved the same way
Each was merged with `origin/main` (3e5b22f) on a detached HEAD and pushed to its own branch:

| PR | Branch | Merge commit | Conflicts resolved |
|----|--------|--------------|--------------------|
| #14 | `claude/bold-haslett-4179a8` | d96949b | README, analytics.html |
| #10 | `claude/sleepy-roentgen-7a8d8e` | a8b189e | analytics.html |
| #15 | `claude/todo-fixes` | 21df801 | README, analytics.html, research-page test (same fix as above), `2026-12-06-nova-windows-smoke-test.md` (main's newer status line; only line that differed) |

Analytics `DOCS` hunks keep main's order and append branch-only entries (the page sorts at runtime), so the diff against main shows only each branch's own entries. Duplicate rows are removed by filename in both indexes.

### PR #5 `worktree-nova-ui-nova-classes`, merge commit 660e48e
The branch renamed chrome classes to `nova-*`. Main had refactored the same code and added tests that use the old markup.
- `src/ui/pages/settings-page.ts`: kept main's `renderExtra` hook (the menu preview moved into the section definition). Carried the branch's token styling and `nova-btn` classes into it. Queries `.nova-settings-content`; `renderExtra` renders into the section element.
- `tests/e2e/electron-smoke.spec.ts`, `fidelity-audit.spec.ts`: took main's versions. The branch only renamed class selectors, and main's helpers and role-based locators already match the branch's markup.
- Semantic conflicts (no text conflict, but tests failed after the merge): main's tests used `.settings-page` (now `.nova-settings`), and `.nova-context-menu > div` (rows are now `<button>`s). Updated `tests/search-integration.test.ts`, `tests/e2e/search-electron.spec.ts`, `tests/context-menu.test.ts`.
- `src/ui/components/context-menu/context-menu.ts`: `row.disabled = !!item.disabled;`. Main's version blocked disabled items with inline `pointer-events:none`; the branch moved that to CSS, so without the stylesheet a disabled item could still be clicked.

### PR #1 `claude/ponytail-folder-browser-8b310d`: closed as superseded
Its fix (pngjs shims `buffer.cts`, `stream.cts`, `zlib.cts`) is byte-identical on main. The branch is 84 commits behind main and conflicts in 48 files, including 4 files main deleted as dead code. Closed with an explanatory comment; the branch was not deleted.

### PR #6 `claude/search-engine-requirements-ddef79`, merge commit 1b3dec8
One commit adds an in-app web crawler. Main added a secure-store service at the same spots.
- `electron/main.cjs`: both services are required, initialized and disposed.
- `electron/preload.cjs`: both `crawlerBridge` and `secureStorageBridge` are kept (the conflict had split their shared closing lines).
- `package-lock.json`: main's lock regenerated with `npm install --package-lock-only --ignore-scripts`; the only addition is `node-sqlite3-wasm`.

## CI: why every PR was red (2026-12-17)
Main itself fails CI (`CI Gate` failure on 3e5b22f), so every branch inherits it:
1. **typecheck + vitest:** 19 tsc errors in the dead `src/browser/service-worker/` (phantom `idb` dependency). PR #17 deletes it (so does PR #14).
2. **electron e2e:** `dropdown rows copy their link and remove history entries` failed on every main-based Windows CI run but never locally (16/16 green). Cause: `HistoryService` saves a visit with a fire-and-forget IndexedDB write (`void this.addVisit(...)`), and on the slower runner the omnibox query ran before it landed. Fix on PR #17 (commit 3ea5740): retype until the history row shows.
```ts
await expect(async () => {
  await typeInOmnibox(page, 'quasar');
  await expect(row).toBeVisible({ timeout: 2_000 });
}).toPass({ timeout: 30_000 });
```
Once PR #17 lands on main, merging main into the other PRs clears both failures.

## PR #17 merged; main re-merged into every open PR (2026-12-17)
PR #17 merged into main as 37c7c32. Its macOS job never ran: GitHub had no runner available ("not acquired by Runner … capacity constraints"). Every other check passed.

| PR | Commit | Extra resolution |
|----|--------|------------------|
| #14 | 8d9f724 | analytics.html only |
| #10 | 218b273 | analytics.html only |
| #5 | d5b0709 | analytics.html only |
| #6 | f94822c | analytics.html only |
| #13 | abf24c8 | see below |
| #15 | 0f73bb7 | same as #13 |

**#13 / #15 code conflicts.** Main (de8b3bd) and these branches fixed the same omnibox bug two ways: an archive row hid a page's removable history row. The branches let a history row take the archive row's place. Main drops an archive row whenever any history, bookmark or tab row offers the same page. Took main's (more general) loop in `omnibox.ts` and its test in `omnibox-async.test.ts`, and kept the branches' other omnibox exports (`samePageKey`, `shownAddress`, `internalPageTitle`, `novaSearchWords`). A first pass took main's whole file and lost those exports (9 tsc errors, 244 failing tests). Redone hunk-only.
`history-api`, `ipc`, `ipc-advanced` tests: kept the branches' versions (main's side only pruned imports and reworded comments).
**Lint:** two errors in branch-only code that CI lint would fail on. `interpreter.ts` aliases `this` inside a generator (a generator can't be an arrow function), so it gets an eslint-disable with the reason. `lexer.ts` had a comment between case labels; it now carries the "falls through" marker.

**#15 e2e (downloads).** `a download link saves the file in the Downloads folder…` failed on #15 only, before and after today's merges, and reproduced locally: `report.bin` was drawn as a text page. #15 is stacked on #13's branch but was cut before #13's Windows-download fix, where `PageLoader` hands an attachment response to Chromium's downloader via `nativeDownloads().start()`. #15 still had the older `handedOffRecently()` path. Fix: merged #13's branch into #15 (2cc1187); only the doc indexes conflicted.



## All PRs merged into main (2026-12-17)
Order and merge commits: #14 (no hash recorded), #10 b799ecb, #5 e39dc9a, #6 ab63f82, #13 d1c0f2a, #15 f8830ce, #18 a598fa9. Before each merge, if the PR conflicted with the new main, main was merged into it first; that took only the doc indexes for #10, #5, #6, #15 and #18.

**#13 against main with #5 and #6 in it** (a16fc4f):
- `src/ui/pages/search-page.ts`: #13 redesigned the page (tabs, paging, `ns-` classes); #6 added a crawled-results section in the old style. Kept #13's page and ported the section onto it: `webIndexSection(webIndex, now)` renders crawled hits through `result()`, which gained a `label` ('Visited' / 'Crawled'). The section shows on the All tab before "Search elsewhere". Dropped main's old `hit()`, which used the `STYLE` table #13 removed.
- `src/ui/pages/settings-page.ts`: both imports. `electron/preload.cjs`: exposes app, downloads, compat and crawler bridges.
- `tests/search-integration.test.ts`: the ☰ menu tests now select `.nova-context-menu > *`. #5 made menu rows `<button>`s, and the stale `> div` selector also left a menu open, which broke the next right-click test.

**PR #18** (opened separately while this ran) found the real cause of the e2e dropdown failure. The address bar hid its dropdown 150 ms after any blur, even when the input had focus again, so rows typed right after Enter got wiped. The fix skips that hide while the input is focused. The async-history explanation recorded above was at best partial; the retry added in 3ea5740 is harmless and stays.

## Files Modified
| File | Change |
|------|--------|
| doc/README.md | Union of both index tables + this doc |
| doc/analytics.html | Union of DOCS, main's e2eData, recomputed seeds + this doc |
| tests/research-page.test.ts | Deduplicated XSS test |
| (PR #5) src/ui/pages/settings-page.ts, src/ui/components/context-menu/context-menu.ts, tests/search-integration.test.ts, tests/context-menu.test.ts, tests/e2e/search-electron.spec.ts | See PR #5 section |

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

PR #14 merge:  npx tsc --noEmit -> 0 errors (branch deletes service-worker)
PR #10 merge:  npx tsc --noEmit -> 0 errors outside src/browser/service-worker/
PR #15 merge:  vitest tests/research-page.test.ts 7/7 passed; tsc 0 errors outside service-worker
PR #5 merge:   npx vitest run -> Test Files 261 passed (261), Tests 10257 passed (10257)
               (before test updates: 6 failed in search-integration, 3 in context-menu)
               tsc 0 errors outside service-worker
PR #17 e2e:    local full config 16/16; CI electron e2e pass after 3ea5740
PR #6 merge:   node --check electron/*.cjs ok; tsc 0 errors outside service-worker
               except crawler-db.ts: node-sqlite3-wasm not in the shared local
               node_modules (CI installs it); 184/184 tests in the 6 files that load
PR #13 re-merge: npx vitest run -> 382 files, 11614/11614 passed; tsc 0 errors;
               eslint src/ tests/ --max-warnings 1000 -> exit 0
PR #15 re-merge: npx vitest run -> 383 files, 11617/11617 passed; tsc 0; lint exit 0
main a598fa9:  CI run 50003653461 success: vite build, typecheck + vitest on ubuntu,
               windows and macOS, electron e2e
PR #13 final:  vitest 11648 passed; only failures are the 3 crawler files that
               need node-sqlite3-wasm (not in the shared local node_modules); CI all green
PR #15 + #13:  playwright electron e2e 21/21 (was 1 failed: downloads); vitest 385 files
               11638/11638; tsc 0; lint exit 0
```

## Verification
- `git diff --name-only --diff-filter=U` empty; no conflict markers in the three files.
- No duplicate `file:` keys in analytics.html DOCS; README has one row per doc.
- Scanned all 37 worktrees for in-progress merges/rebases or conflict markers: none.
- Merge done on a detached HEAD in the git-conflict-clarify worktree (other worktrees are write-protected from this session); the `ecstatic-fermi-f08bd5` worktree was left clean and can fast-forward.
