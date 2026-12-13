# To-Do (12-11 List, Items 1–2): Reader Mode Merged onto the Live Branch, Verified on the Pad; 13-Site Emulator Re-Sweep

**Date:** 2026-12-13
**Session:** "complete the to do list": the last two open items in `doc/analytics-todos.js`
**Status:** Completed

---

## Summary
- **Item 1:** `claude/android-reader-mode` is merged onto a new branch, `claude/live-reader-mode-merge` (`bbc2789`), cut from the live branch `claude/ecstatic-fermi-f08bd5` @ `2db231c`. Reader mode works on the OnePlus Pad.
- **Item 2:** the 13-site re-sweep ran on the emulator with that build. Results are below.

The live branch ref itself was not moved. Its worktree holds another session's uncommitted edits, made the same morning (07:00–07:12) to 5 files: `page-renderer.ts`, `intersection-observer.ts`, `layout-engine.ts` and two tests. Git cannot fast-forward a branch that is checked out elsewhere without leaving that worktree out of step with its own HEAD. Once that session commits, the merge branch lands on the live branch with one `git merge`.

## Merge
`git switch -c claude/live-reader-mode-merge claude/ecstatic-fermi-f08bd5`, then `git merge --no-ff claude/android-reader-mode`. Four files conflicted; in each, both sides were kept.

| File | Conflict | Resolution |
|------|----------|------------|
| `src/app/android-native-bridge.ts` | live added `savePage` (Saved pages); the branch added `toggleReader` at the same place, in the contract and in the implementation | both kept |
| `android/.../ui/BrowserScreen.kt` | overflow menu: "Save page" (live) and "Reader mode" (branch) | both entries; Save page first |
| `doc/README.md`, `doc/analytics.html` | index rows | both kept; the reader-mode row placed by date (12-03). Its analytics entry said `tests:11541`, the suite size; corrected to `tests:6`, the ReaderMode tests it rewrote |

## Files Modified
| File | Change |
|------|--------|
| `src/app/android-native-bridge.ts`, `android/app/src/main/java/com/nova/browser/ui/BrowserScreen.kt` | merge resolution (above) |
| `doc/README.md`, `doc/analytics.html` | merge resolution; this doc's row and entry |
| `E:\nova_1\doc\analytics-todos.js` | items 2026-12-11-1 and -2 marked done (main checkout, not committed) |

## Files Created
| File | Purpose |
|------|--------|
| `doc/2026-12-13-nova-todo-reader-mode-merge-emulator-sweep.md` | this change log |

## Test Results
```
npx tsc --noEmit -p .                      19 errors, all service-worker idb (0 outside it)
npx vitest run tests/navigation-controls.test.ts
      Tests  88 passed (88)
npx vitest run
 Test Files  1 failed | 381 passed (382)
      Tests  1 failed | 11610 passed (11611)
   FAIL tests/search-performance.test.ts > … keeps every kind of index query within the index budget
npx vitest run tests/search-performance.test.ts   (twice, alone)
      Tests  16 passed (16)
      Tests  16 passed (16)
cd android && ./gradlew :app:assembleDebug :app:testDebugUnitTest   → exit 0
```
The one failure is a timing budget. It passes on its own, so it was load during the full run; nothing in the merge touches search.

## Pad: Reader mode (OnePlus Pad, debug APK from `bbc2789`)
| Check | Result |
|-------|--------|
| Article (`en.wikipedia.org/wiki/Moon`): menu | "Reader mode" shown, with "Save page" also present, so both merge sides are live |
| Toggle on | clean article view: title, "90 min read", body text with links, reader serif type, dark colours |
| Toggle off | original page back; 0 bridge fetches between toggle and restore, so no refetch |
| Non-article page | not checked on the device: another session reinstalled the app at 07:44:09 and was driving the Pad (a `monkey` run that wasn't mine, pages I didn't open). Covered by the ReaderMode unit tests (`isReaderable` returns null) |

Seen in passing: Wikipedia's "Article / Talk" tabs survive extraction as a 2-item list at the top of the reader view.

## Emulator: 13-site re-sweep
NovaEmu (Android 14, x86_64, swiftshader), debug APK from `bbc2789` (live + reader mode). Script: `sweep.sh` (logcat cleared, `mem-same-tab.mjs --loads 1 --settle 15 --timeout 200`, then NovaEngine logcat). The emulator was started headless. Its saved snapshot hung (adb stayed "offline" for 15 min at 181 MB); a cold boot with `-no-snapshot -gpu swiftshader_indirect` came up in 55 s.

| Site | Ready | Script errors | Fetches | Note |
|------|-------|---------------|---------|------|
| apple.com | 20.4 s | 0 | 23 | was "not ready in 150 s" before the Apple fixes; 13.1 s after them on 12-06 |
| bbc.com | 100.4 s | 0 (2 blocked: Optimizely, tinypass) | 91 | run 1: the tool's WebSocket timed out (page busy); layout 23,026 ms in one pass |
| google.com | 92.0 s | 0 | 21 | `frame 82,758 ms`; the xjs timeout fix (6173397) is on todo-fixes, not live |
| bing.com | 21.4 s | 0 | 43 | |
| duckduckgo.com | 11.8 s | 0 | 18 | |
| yahoo.com | 11.2 s | 0 | 48 | |
| en.wikipedia.org | 11.5 s | 0 | 70 | |
| news.ycombinator.com | 11.2 s | 0 | 5 | |
| microsoft.com | 10.9 s | 3 | 156 | `$ is not a function`, `reading 'call'`, `reading 'get'`: the /echo errors fixed on todo-fixes (64b6b93), not yet on live |
| theguardian.com | 11.4 s | 0 | 24 | |
| developer.mozilla.org | 32.2 s | 0 | 56 | |
| github.com | 14.3 s | 0 | 63 | |
| edition.cnn.com | 37.6 s | 0 | 25 | |

**Findings**
- Apple stays fixed on the live code: 0 errors, ready 20.4 s.
- BBC no longer takes 172 s, but 100 s is still slow, and the time goes to layout (23 s in one pass), not scripts.
- Microsoft's 3 errors and Google's 92 s are the live branch lacking `claude/todo-fixes` (64b6b93, 6173397): the live branch is 8 commits behind it.

## Follow-ups
- Move the live branch: when the other session has committed in `ecstatic-fermi-f08bd5`, run `git merge refs/heads/claude/live-reader-mode-merge` there, then merge `claude/todo-fixes`.
- BBC: layout takes 23 s on the emulator.
