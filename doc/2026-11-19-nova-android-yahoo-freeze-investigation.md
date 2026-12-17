# Nova Android: Yahoo "Freeze" Investigation (Emulator)

**Date:** 2026-11-19
**Session:** "keep improving the nova app and update analytics.html and test on device" (follows `2026-11-19-nova-android-bot-check-pages-compat-site-rerun.md`)
**Status:** Investigation only; no code changed. Inconclusive on the emulator; needs the OnePlus Pad (not connected).

---

## Summary
On the emulator, yahoo.com left Nova on "Loading www.yahoo.com…" with the engine's thread unreachable. Offline, the same page renders in 2 s. On the emulator the stuck thread is busy in native work, not in script, and the emulator itself was overloaded. The freeze is not shown to happen on real hardware, so no engine change was made.

## What was measured
| Step | Result |
|---|---|
| Offline render of Yahoo's saved page (490 KB, 54 scripts) through `PageRenderer`, inline scripts only | 1.6 s (`scripts 799 ms`); no stall in 15 s |
| Same with Yahoo's 34 real external scripts served from disk | 2.0 s (`scripts 1615 ms`); one script fails to parse (`Expected RParen, got Colon` at 1:7382, harmless); no stall in 60 s (1 s heartbeat) |
| Emulator, CDP `Profiler.start` → open Yahoo → `Profiler.stop` | `stop` did not return in 5 minutes: the engine thread never became free |
| Emulator, CDP `Debugger.enable` / `Debugger.pause` (they interrupt even an endless JavaScript loop) | no answer in 2 minutes: the thread is not running JavaScript |
| `top` | WebView renderer 59% CPU, app process 49% |
| Java stacks (`kill -3`, `/data/anr/trace_00`) | `main` drawing a frame (`ThreadedRenderer.syncAndDrawFrame`); `JavaBridge` idle: no page→app call in progress, no deadlock |
| Emulator load | load average 4.9–6.2 on a 2-core i3; GPU in software (`swiftshader_indirect`); NYTimes 45 s and CNN > 90 s in the same run |

## Reading
The renderer is stuck in long native work (most likely painting or decoding on a software GPU under heavy load), not in Nova's script interpreter (whose 5 s cap and the 3 s page budget would end runaway scripts). On the Pad's 1.96 run Yahoo did not freeze (it showed the then-current stale-page bug). This is consistent with an emulator limit; it is not shown to be a Nova bug.

## Found on the way (recorded, not changed)
- **Session restore reopens a page that hung:** after a force-stop, Nova reopened Yahoo at start-up and hung again. If a page ever truly hangs on a device, the user cannot recover without clearing data. Worth a "don't auto-reload the last page if the app was killed while loading it" guard once a real hang is confirmed.
- One of Yahoo's scripts hits an interpreter parse error (`Expected RParen, got Colon`).

## Next
Re-run Yahoo, CNN, NYTimes, Bing, DuckDuckGo, Apple, Microsoft and Netflix on the OnePlus Pad.

## Files Modified / Created
| File | Change |
|------|--------|
| `doc/2026-11-19-nova-android-yahoo-freeze-investigation.md` | this record (a temporary offline probe test was used and deleted) |

## Test Results
```
npx vitest run tests/zz-yahoo-probe.test.ts (temporary, deleted)  -> 1 passed: render 1567 ms (inline only), 1991-2029 ms (with real scripts), no stall in 60 s
No source changed; the unit suite is as in the previous round (356 files, 11,560 tests).
```
