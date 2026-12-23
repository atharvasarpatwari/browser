# A Busy Window Is Not a Hung One

**Date:** 2026-12-23
**Session:** Stop the desktop app from starting over when a page keeps its window busy
**Status:** Completed

---

## Summary
A page that kept the desktop window busy for a few seconds could make the whole browser start over: the watchdog in `electron/main.cjs` took a single late answer for a hung window. It now takes six missed answers in a row, about 30 s.

Checking that a window which is really stuck still recovers showed that it never had. `reload()` waits for the stuck thread, and when the window's process died, the app quit. Both recover now.

## Root Causes
### 1. One late answer counted as a hung window
**File:** `electron/main.cjs`, `probeRenderer()` and `runWatchdog()`
**Problem:** Every 5 s the main process asks the window for a sign of life. An answer later than 2 s led straight to `mainWindow.reload()`. Nova lays out pages and runs their scripts on the window's own thread, so a heavy page is enough. Commit 1aeab83 had stopped this for a window that is still starting and listed this case as open.
**Fix:** Missed answers are counted, and only the sixth in a row counts as hung:
```js
} else if (aliveSincePageLoad && ++missedProbes < HUNG_AFTER_MISSES) {
  writeHealthLog(`BUSY reason=${probe.reason} missed=${missedProbes} (no reload)`)
```
- Every answer sets the count back to 0, also one that comes after the 2 s: that thread is slow, not hung.
- Six misses take 27 to 32 s, as long as the other path: Chromium's `unresponsive` event (after 15 s) plus 15 s here.
- The event alone would not do. Chromium only sends it once the user's input goes unanswered.
- Misses are counted rather than seconds, so a computer waking from sleep does not make the window look hung.
- A window that has not answered since it loaded still gets its 60 s from 1aeab83.

### 2. `reload()` cannot bring back a hung window
**File:** `electron/main.cjs`, `runWatchdog()` and the `unresponsive` handler
**Problem:** The new page needs the thread that is stuck. In an endless loop it was still the same dead window 60 s and two reloads later. The only windows a `reload()` ever replaced were those that had become free again, the busy ones.
**Fix:** `webContents.forcefullyCrashRenderer()` ends the process, and the `render-process-gone` handler loads the window in a new one.

### 3. When the window's process died, the app quit
**File:** `electron/main.cjs`, `render-process-gone` handler
**Problem:** The handler reloaded inside the event. Before 41.8, Electron ends the main process then (exit code 0x80000003, [electron/electron#51900](https://github.com/electron/electron/pull/51900)). The app uses 41.7.1.
**Fix:** The reload runs right after the event, in `setImmediate()`.

## Files Modified
| File | Change |
|------|--------|
| `electron/main.cjs` | The three fixes |
| `tests/crash-recovery.test.ts` | 5 cases that run `electron/main.cjs` on a fake Electron with fake timers |
| `doc/README.md`, `doc/analytics.html` | This log |

## Files Created
| File | Purpose |
|------|---------|
| `doc/2026-12-23-desktop-busy-window.md` | This change log |

## Test Results
```
npx vitest run tests/crash-recovery.test.ts
  with the fix    → 93 passed
  without the fix → 4 failed | 89 passed
npx tsc --noEmit -p .   → 0 errors
npx vitest run --shard=1/2 and 2/2, side by side with --maxWorkers=2
  395 files, 12,076 passed, 87 expected failures, 3 failed (12,166)
npx vitest run tests/search-performance.test.ts, alone
  16 passed
```
The 3 failures were time budgets in `tests/search-performance.test.ts`, measured while other programs kept the computer at 100% load. The file does not use anything changed here.

The new case that passes either way guards the 60 s for a window that is still starting. Each part of the fix was also undone on its own, and each time a case failed.

## Verification
The real desktop app (`electron/main.cjs`, its preload and a production web bundle) was run with its window kept hidden and a throwaway profile, so nothing appeared on the desktop and the clipboard was not touched. The e2e suite was not run on this computer.

| Window's thread | Before | After |
|-----------------|--------|-------|
| Busy for 10 s | Reload after 2 s, a new window at the end. In one of two runs the window's process then crashed and the app quit | 2 missed answers, same window |
| Busy for 20 s, mouse moving | Not run | `unresponsive` after 16 s, `responsive` after 20 s, same window |
| Ten tasks of 4 s in a row | Not run | Late answers, same window |
| Endless loop | Same dead window after 60 s and two reloads | New process, answers again after 31 to 35 s, stays up |
| Endless loop, only the `unresponsive` path | Not run | New process, answers again after 35 to 36 s, stays up |
| Process killed | App quits | New process, answers again after 6 to 8 s, stays up |
| A page with a runaway script (Nova stops those after 5 s) | The browser started over and asked the site again | Page shown, site asked once |

Windows went into standby during one of these runs: about 20 s of sleep counted as a single missed answer.

`doc/analytics.html` was loaded in a headless browser: no errors, its fixed numbers match the computed ones, and its search finds this log. Its entries match the files in `doc/` one to one (534).

## Known Limits
- Work of more than about 30 s without a break still ends the window. No program can tell that from an endless loop.
- The app opens its tabs again after such a restart, so a page that gets it stuck can do so again.
