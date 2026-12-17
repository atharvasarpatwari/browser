# To-Do Check (12-11 List): Pad Script Errors, Memory and Timings; MDN CRLF Test on the Live Branch; To-Do Feed Can Mark Tasks Done

**Date:** 2026-12-11
**Session:** "read the todo section and try to complete them and if completed alter it as completed" (then "now its connected": the Pad)
**Status:** Completed (4 of 6 done; 2 blocked, reasons below)

---

## Summary
The 12-11 list in `doc/analytics-todos.js` had six tasks:
- **Task 6 is done.** `mdn-icons-percent-heights-183` passes on the live branch with a fresh CRLF checkout, and fails without the tokenizer fix.
- **Tasks 3–5 are done.** The Pad was connected partway through. A fresh debug APK was built and installed, then three checks ran on it: script-error counts on 7 sites, the same-tab memory check, and the CNN/GitHub/BBC timings.
- **Tasks 1 and 2 could not be done.** Both need the live branch's worktree, which holds another session's uncommitted work.

Marking a task done did not stick before this change: feed entries always arrived unticked, and tasks already in the list never updated. A feed entry can now carry `"done": true`. Tasks 3–6 are marked that way, each with a one-line result note.

## Tasks
| # | Task | Result |
|---|------|--------|
| 1 | Merge `claude/android-reader-mode` into the live branch, verify Reader mode on a device | **Blocked.** The live branch (`claude/ecstatic-fermi-f08bd5`) is checked out in `.claude/worktrees/ecstatic-fermi-f08bd5`. Its uncommitted changes come from another session (`resource-loader.ts`, its test, and docs). A merge would have to be committed on top of that work. The Pad is connected now, but the merge has to come first. |
| 2 | Finish the 13-site emulator re-sweep after the Apple fixes | **Blocked.** It needs root cause 3 from the Apple doc (the request timeout counting blocked time). That fix is still uncommitted in the live worktree, and its doc says "the sweep with fix 3 has not been run". |
| 3 | On the Pad: script-error counts on 7 sites | **Done.** GitHub, MDN, Bing 0; BBC 0 (its one error line is the ad blocker blocking `tinypass.min.js`); Google 1; CNN 2; Microsoft 15. See Pad Results. |
| 4 | On the Pad: `mem-same-tab.mjs` | **Done, pass.** PSS 227–235 MB over 6 loads (expected ~235 MB), GL 22 MB flat. |
| 5 | On the Pad: CNN/GitHub/BBC timings | **Done.** 4 loads each; see Pad Results. CNN's second style pass was fast in 2 loads and 6.7–8.0 s in the other 2. |
| 6 | Confirm `mdn-icons-percent-heights-183` on the live branch with a CRLF checkout | **Done.** See Test Results. |

## Pad Results
**Device and build.**
- Device: OnePlus Pad (OPD2305, serial IZ9HSSBUYHG6G6AU), Android 14.
- Build: debug APK (`com.nova.browser.debug`, 16.2 MB) from `claude/todo-fixes` at `9d7f6c3`, with rebuilt web bundles. It has the 12-06 site fixes, Proxy and the DOM-prototype methods, but not the live branch's local Apple commit `b6f9c30`.

**How each site was measured.**
- Sites were loaded one at a time in the same tab with `android/scripts/mem-same-tab.mjs --loads 1 --settle 15 --timeout 180`.
- Logcat was cleared before each load, then the `NovaEngine` lines were saved.
- Errors are `[engine:ERROR]` lines. Script errors are the subset that are `[ScriptEngine] Error…` or `Uncaught`.

### Task 3: script errors
| Site | Ready | Script errors | Error lines |
|------|-------|---------------|-------------|
| github.com | 21.1 s | 0 | — |
| developer.mozilla.org/en-US/docs/Web/HTML | 10.8 s | 0 | — |
| www.bing.com | 10.5 s | 0 | — |
| www.bbc.com | 19.6 s | 0 | 1: the ad blocker blocked `cdn.tinypass.com/api/tinypass.min.js`, so Piano does not load |
| www.google.com | 10.4 s | 1 | `xjs` inserted script: "Script execution timed out after 5000ms" |
| edition.cnn.com | 20.8 s | 2 | `Intl.Segmenter is not a constructor`; `zion-web-client.min.js`: reading 'olson' of undefined; also Optimizely blocked as a tracker (not a script error) |
| www.microsoft.com/en-us | 10.3 s | 15 | See below |

Microsoft served the Pad a different page from the offline run, built from `/echo/etc.clientlibs/…` bundles. Its errors include:
- a parse error, "Expected RParen, got Identifier ("target")"
- 5× `$ is not a function`
- "Cannot call a class as a function"
- "Invalid flags supplied to RegExp constructor 'undefined'"
- Clarity's "Argument must be a TypedArray"

The errors on Google, CNN and Microsoft did not appear in the offline runs. Two reasons: Microsoft serves a different page to the Pad, and the Pad is slower (Google's 5 s script budget). They are left for a follow-up.

### Task 4: memory, same tab
`node android/scripts/mem-same-tab.mjs --adb <adb> --serial IZ9HSSBUYHG6G6AU --package com.nova.browser.debug`

| Load | Page | Ready | PSS | GL |
|------|------|-------|-----|----|
| start | — | — | 222 MB | 22 MB |
| 1 | Wikipedia | 10.3 s | 235 MB | 22 MB |
| 2 | BBC | 21.2 s | 233 MB | 22 MB |
| 3 | Wikipedia | 10.1 s | 227 MB | 22 MB |
| 4 | BBC | 20.1 s | 229 MB | 22 MB |
| 5 | Wikipedia | 10.3 s | 228 MB | 22 MB |
| 6 | BBC | 17.6 s | 229 MB | 22 MB |

Pass: PSS stays near ~235 MB (min 227, max 235, last − first −6 MB), and GL stays near ~22 MB.

### Task 5: timings (4 loads each: the task 3 load plus 3 rounds)
| Site | Ready | Key phases from `[render]` (ms) |
|------|-------|---------------------------------|
| CNN | 20.8, 21.8, 22.1, 22.1 s | style 8,954–9,942; layout 2,763–4,435; scripts 1,984–2,537; **style2 38 and 82 in two loads, 6,733 and 8,012 in the other two**; layout2 1,870–3,772 |
| GitHub | 21.1, 23.7, 29.7, 27.6 s | css 5,224–7,315; style 10,133–11,929; scripts 3,994–6,212; layout 2,553–2,946; style2 790–2,312 |
| BBC | 19.6, 23.4, 20.1, 17.2 s | layout 3,008–4,279; layout2 2,963–4,051; scripts 1,549–2,823; style 507–584 |

Notes:
- **CNN's second style pass**, after scripts, varied between loads. Offline, the 11-29 invalidation work took it from 4.3 s to 83 ms. On the Pad it was fast in 2 of 4 loads and 6.7–8.0 s in the other 2. A likely cause is that the consent class is applied in some loads and not others.
- **GitHub's first style pass** took 10–12 s, the largest single phase of the three sites.
- **GitHub round 3** reached ready, but its `[render]` line was not logged within the settle time.
- **GitHub round 1's one error** was CNN's late `zion` error, logged after the run had moved on.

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
| `android/app/src/main/assets/**` | Rebuilt web bundles (`npx vite build` + `node android/scripts/copy-web.mjs`), as installed on the Pad |
| `E:\nova_1\doc\analytics-todos.js` (main checkout, not committed: it is written nightly) | Tasks `2026-12-11-3` to `-6`: `"done": true` plus a one-line result note each |

## Files Created
| File | Purpose |
|------|--------|
| `doc/2026-12-11-nova-todo-check-crlf-live-and-done-flags.md` | This change log |

## Test Results
```
Task 6, live branch, fresh detached worktree at b6f9c30 (core.autocrlf=true):
  git ls-files --eol tests/fixtures/mdn-html-2026/index.html → i/lf w/crlf (2,251 CRs)
  npx vitest run tests/mdn-icons-percent-heights-183.test.ts  → 11 passed
  with `this.input = input;` (CRLF line removed)              → 1 failed | 10 passed
  worktree removed; E:\nova_1\node_modules intact

Pad build:
  npx vite build && node android/scripts/copy-web.mjs && gradlew.bat :app:assembleDebug → app-debug.apk (16.2 MB)
  adb -s IZ9HSSBUYHG6G6AU install -r app-debug.apk → Success (2.16-debug)

mergeAutoTodos, evaluated from the page in Node with stubbed storage:
  seen + done:true   → ticked;   seen + no flag → unchanged
  new + done:true    → added ticked;   new + no flag → added unticked
  nothing to change  → no save
Inline scripts of both analytics.html copies pass node --check; the feed passes node --check
(tasks 3-6 load as done, 1-2 as open).
```

## Verification Steps
- **Task 6.** The check ran in a throwaway detached worktree under `E:\nova_1\.claude\`, so Node resolved `E:\nova_1\node_modules` with no junction. It was removed with `git worktree remove` afterwards.
- **Pad runs.** All Pad numbers come from logcat and `dumpsys meminfo` on the device, via the commands above. The release app (`com.nova.browser`) was not touched.
- **Browser check.** The browser pane cannot open local files, so the page logic was tested in Node instead.
- **Untouched.** The live branch's worktree and its uncommitted changes were not touched.
