# To-Do Check (12-11 List): MDN CRLF Test Confirmed on the Live Branch; To-Do Feed Can Mark Tasks Done

**Date:** 2026-12-11
**Session:** "read the todo section and try to complete them and if completed alter it as completed"
**Status:** Completed (1 of 6 done; 5 blocked, reasons below)

---

## Summary
The 12-11 list in `doc/analytics-todos.js` had six tasks:
- **Task 6 is done.** `mdn-icons-percent-heights-183` passes on the live branch with a fresh CRLF checkout, and fails without the tokenizer fix.
- **Tasks 1–5 could not be done.** Each needs a device that wasn't attached, or the live branch's worktree, which holds another session's uncommitted work.

Marking a task done did not stick before this change: feed entries always arrived unticked, and tasks already in the list never updated. A feed entry can now carry `"done": true`. Task 6 is marked that way.

## Tasks
| # | Task | Result |
|---|------|--------|
| 1 | Merge `claude/android-reader-mode` into the live branch, verify Reader mode on a device | **Blocked.** The live branch (`claude/ecstatic-fermi-f08bd5`) is checked out in `.claude/worktrees/ecstatic-fermi-f08bd5`. Its uncommitted changes come from another session (`resource-loader.ts`, its test, and docs). A merge would have to be committed on top of that work. No device was attached for the check either. |
| 2 | Finish the 13-site emulator re-sweep after the Apple fixes | **Blocked.** It needs root cause 3 from the Apple doc (the request timeout counting blocked time). That fix is still uncommitted in the live worktree, and its doc says "the sweep with fix 3 has not been run". The `NovaEmu` AVD exists but was not started. |
| 3 | On the Pad: script-error counts on 7 sites | **Blocked.** `adb devices` listed nothing. |
| 4 | On the Pad: `mem-same-tab.mjs` | **Blocked.** No device. |
| 5 | On the Pad: CNN/GitHub/BBC timings | **Blocked.** No device. |
| 6 | Confirm `mdn-icons-percent-heights-183` on the live branch with a CRLF checkout | **Done.** See Verification. Marked `"done": true` in the feed. |

## Root Causes
### 1. A to-do could not be marked done from the feed
**File:** `doc/analytics.html` (`mergeAutoTodos`)
**Problem:** Feed tasks were added with `done:false`, and a key already in the `_auto_seen` list was skipped. So there was no way to mark a task done in the feed: a completed item stayed unticked in the page.
**Fix:** `"done": true` on a feed entry ticks a new task as it is added. It also ticks an already-listed task with the same text. It only ever sets done, never clears it, so a task you ticked by hand stays ticked.
```js
if(seen.includes(t.key)){ if(t.done===true) for(const x of todos) if(x.text===t.text&&!x.done){x.done=true;added++;} continue; }
todos.push({id:todoIdSeq++,text:t.text,image:null,done:t.done===true,priority:t.priority||'medium'});
```

## Files Modified
| File | Change |
|------|--------|
| `doc/analytics.html` | `mergeAutoTodos` honours `"done": true`. Also applied to `E:\nova_1\doc\analytics.html`, the copy the page loads its feed beside. |
| `E:\nova_1\doc\analytics-todos.js` (main checkout, not committed: it is written nightly) | Task `2026-12-11-6`: `"done": true` plus a short note |

## Files Created
| File | Purpose |
|------|--------|
| `doc/2026-12-11-nova-todo-check-crlf-live-and-done-flags.md` | This change log |

## Test Results
```
Live branch, fresh detached worktree at b6f9c30 (core.autocrlf=true):
  git ls-files --eol tests/fixtures/mdn-html-2026/index.html → i/lf w/crlf (2,251 CRs)
  npx vitest run tests/mdn-icons-percent-heights-183.test.ts  → 11 passed
  with `this.input = input;` (CRLF line removed)              → 1 failed | 10 passed
  worktree removed; E:\nova_1\node_modules intact

mergeAutoTodos, evaluated from the page in Node with stubbed storage:
  seen + done:true   → ticked;   seen + no flag → unchanged
  new + done:true    → added ticked;   new + no flag → added unticked
  nothing to change  → no save
Inline scripts of both analytics.html copies pass node --check.
```

## Verification Steps
- **Item 6.** The check ran in a throwaway detached worktree under `E:\nova_1\.claude\`, so Node resolved `E:\nova_1\node_modules` with no junction. It was removed with `git worktree remove` afterwards.
- **Browser check.** The browser pane cannot open local files, so the page logic was tested in Node instead.
- **Untouched.** The live branch's worktree and its uncommitted changes were not touched.
